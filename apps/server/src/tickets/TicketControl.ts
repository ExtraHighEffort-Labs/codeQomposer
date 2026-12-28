import {
  CommandId,
  isDelegatedAppThread,
  MessageId,
  type ThreadId,
  type TicketDiffInput,
  type TicketEditInput,
  TicketError,
  type TicketRecord,
  type TicketResumeInput,
  type TicketReview,
  type TicketReviewerInput,
  type TicketState,
  type TicketSteerInput,
  type TicketSubscribeInput,
  type TicketTaskCancelInput,
  type TicketTaskEditInput,
  type TicketWalkthroughInput,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { TicketStore } from "../workflows/TicketStore.ts";
import { walkthroughTickets } from "../workflows/ticketState.ts";
import { assertNotLaunched, ownsChild, recoveryIssue, stoppedChild } from "./TicketDispatch.ts";
import { makeTicketDiff } from "./TicketDiff.ts";
import { reconcileMessage } from "./TicketHistory.ts";
import { updateResume } from "./TicketMessaging.ts";
import { repliesIncludedOnSteer } from "./TicketPrompt.ts";
import { finishedReview } from "./TicketReviewer.ts";
import { makeTicketWalkthrough } from "./TicketWalkthrough.ts";

const unavailable = () =>
  new TicketError({ message: "This ticket board or thread is no longer available." });

const pausedNotice = "Dispatch stays paused until I resume.";

/** What the Lead has to do next, in the order the board allows it. */
const nextStep = ({ paused, reconciliation, spec }: TicketState) =>
  [
    ...(reconciliation ? [`First settle Spec v${spec?.version} with ticket_reconcile.`] : []),
    paused
      ? pausedNotice
      : "Call ticket_dispatch to deliver saved changes and start eligible tasks.",
  ].join(" ");

export const makeTicketControl = Effect.gen(function* () {
  const store = yield* TicketStore;
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectStoreV2;
  const readDiff = yield* makeTicketDiff;
  const buildWalkthrough = yield* makeTicketWalkthrough;
  const random = yield* SecureRandom.SecureRandom;

  const scope = Effect.fn("TicketControl.scope")(function* (
    threadId: ThreadId,
    board: TicketState,
  ) {
    const lead = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (
      !lead ||
      lead.deletedAt !== null ||
      lead.archivedAt !== null ||
      (lead.handoff && lead.handoff.state !== "failed") ||
      lead.id !== threadId ||
      board.threadId !== threadId ||
      lead.projectId !== board.projectId ||
      isDelegatedAppThread(lead)
    ) {
      return yield* unavailable();
    }
    const project = yield* projects.get(lead.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project) || project.value.archivedAt !== null) return yield* unavailable();
    return { lead, root: project.value.workspaceRoot };
  });

  const current = Effect.fn("TicketControl.current")(function* (threadId: ThreadId) {
    const board = yield* store.read(threadId);
    if (!board?.spec) return yield* unavailable();
    yield* scope(threadId, board);
    return board;
  });

  // Restart recovery can settle a child without a ticket mutation or a connected client.
  const reconcile = Effect.fn("TicketControl.reconcile")(function* (threadId: ThreadId) {
    let board = yield* store.read(threadId);
    if (!board?.spec) return;
    const { lead } = yield* scope(threadId, board);
    for (const ticket of board.tickets) {
      if (!ticket.childThreadId || ticket.status === "blocked" || ticket.status === "verified") {
        continue;
      }
      const target = yield* threads
        .getThreadShell(ticket.childThreadId)
        .pipe(Effect.mapError(unavailable));
      if (
        !target ||
        !ownsChild(board, ticket, target) ||
        target.lineage.rootThreadId !== lead.lineage.rootThreadId
      ) {
        continue;
      }
      const issue = recoveryIssue(ticket, target);
      if (issue) {
        board = yield* store.apply(
          threadId,
          { type: "recover", ticketId: ticket.id, issue },
          board.revision,
        );
        continue;
      }
      if (ticket.status !== "reviewing") continue;
      const review: TicketReview | undefined = yield* finishedReview(threads, board, ticket).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (review) {
        board = yield* store.apply(
          threadId,
          { type: "review", ticketId: ticket.id, review },
          board.revision,
        );
      }
    }
  });

  const child = Effect.fn("TicketControl.child")(function* (board: TicketState, ticketId: string) {
    const ticket = board.tickets.find((item) => item.id === ticketId);
    if (!ticket?.childThreadId || !ticket.taskId) return yield* unavailable();
    const { lead, root } = yield* scope(board.threadId, board);
    const target = yield* threads
      .getThreadShell(ticket.childThreadId)
      .pipe(Effect.mapError(unavailable));
    if (
      !target ||
      !ownsChild(board, ticket, target) ||
      target.lineage.rootThreadId !== lead.lineage.rootThreadId
    ) {
      return yield* unavailable();
    }
    if (ticket.isolation === "shared") {
      if (target.worktreePath !== lead.worktreePath) return yield* unavailable();
      return { threadId: target.id, cwd: target.worktreePath ?? root, shell: target };
    }
    // A child can receive queued messages before it has a checkout to inspect.
    if (!target.worktreePath && target.status === "preparing") {
      return { threadId: target.id, cwd: null, shell: target };
    }
    if (!target.worktreePath || target.worktreePath === lead.worktreePath)
      return yield* unavailable();
    return { threadId: target.id, cwd: target.worktreePath, shell: target };
  });

  const send = Effect.fn("TicketControl.send")(function* (
    board: TicketState,
    ticket: TicketRecord | null,
    text: string,
    once?: string,
  ) {
    const target = ticket ? yield* child(board, ticket.id) : null;
    const threadId = target?.threadId ?? (yield* scope(board.threadId, board)).lead.id;
    const fresh = yield* random.uuidV4().pipe(Effect.orDie);
    let id = `ticket-control:${once ?? fresh}`;
    if (once !== undefined && (yield* threads.hasReceipt(CommandId.make(id)))) {
      if (yield* threads.hasAcceptedReceipt(CommandId.make(id))) return;
      // A refused send keeps its receipt, so the same ID would only fail again.
      id = `${id}:${fresh}`;
    }
    yield* threads
      .sendToThread({
        projectId: board.projectId,
        threadId,
        commandId: CommandId.make(id),
        messageId: MessageId.make(id),
        createdBy: "user",
        creationSource: "web",
        mode: target?.cwd === null ? "queue" : "auto",
        attachments: [],
        text,
      })
      .pipe(Effect.mapError(unavailable));
  });

  const notify = Effect.fn("TicketControl.notify")(function* (
    board: TicketState,
    lead: string,
    targets: readonly TicketRecord[],
    text: string,
  ) {
    const failed = yield* Effect.forEach(
      [null, ...targets],
      (ticket) =>
        send(board, ticket, ticket ? `[${ticket.id}] ${text}` : lead).pipe(
          Effect.as(""),
          Effect.orElseSucceed(() => ticket?.id ?? "Lead"),
        ),
      { concurrency: 4 },
    );
    const names = failed.filter(Boolean);
    if (names.length) {
      return yield* new TicketError({
        message: `Saved. Could not notify ${names.join(", ")}. Check those threads before continuing.`,
      });
    }
    return board;
  });

  /** Tells the Lead once per key, so repeating a saved change only finishes a lost message. */
  const wake = Effect.fn("TicketControl.wake")(function* (
    board: TicketState,
    key: string,
    text: string,
  ) {
    yield* send(board, null, text, `${board.runId}:${key}`).pipe(
      Effect.tapError((error) => Effect.logWarning("Swarm Lead notification failed", error._tag)),
      Effect.mapError(
        () =>
          new TicketError({
            message: "Saved, but the Lead could not be notified. Make the same change again.",
          }),
      ),
    );
    return board;
  });

  const remind = Effect.fn("TicketControl.remind")(function* (board: TicketState) {
    const { lead } = yield* scope(board.threadId, board);
    yield* updateResume(threads, board, lead.activeRunId !== null);
  });

  const edit = Effect.fn("TicketControl.edit")(function* (input: TicketEditInput) {
    const { threadId, expectedVersion, content } = input;
    const board = yield* current(threadId);
    const repeated = board.spec?.version === expectedVersion + 1 && board.spec.content === content;
    const saved = repeated
      ? board
      : yield* store.apply(threadId, { type: "spec", expectedVersion, content }, board.revision);
    const { spec, reconciliation, paused } = saved;
    if (!spec || (saved.revision === board.revision && !repeated && !reconciliation)) return saved;
    yield* remind(saved);
    const text = reconciliation
      ? `${paused ? `${pausedNotice}\n` : ""}${yield* reconcileMessage(store, saved)}`
      : `I edited the spec. It is now v${spec.version}. ${nextStep(saved)}`;
    return yield* wake(saved, `spec:${spec.version}`, text);
  }, Effect.uninterruptible);

  // The change stays on the board as undelivered until the Lead's dispatch sends it to the child.
  const taskEdit = Effect.fn("TicketControl.taskEdit")(function* (input: TicketTaskEditInput) {
    const { threadId, ticketId, planVersion, edit } = input;
    const board = yield* current(threadId);
    yield* assertNotLaunched(threads, board, ticketId);
    const saved = yield* store.apply(
      threadId,
      { type: "edit", ticketId, planVersion, edit },
      board.revision,
    );
    const task = saved.tickets.find((t) => t.id === ticketId);
    const version = task?.planVersion ?? 1;
    const undelivered = version === planVersion + 1 || task?.rework?.sent === false;
    if (saved.revision === board.revision && !undelivered) return saved;
    return yield* wake(
      saved,
      `${ticketId}:plan:${version}`,
      `I edited ${ticketId}. ${nextStep(saved)}`,
    );
  }, Effect.uninterruptible);

  const taskCancel = Effect.fn("TicketControl.taskCancel")(function* ({
    threadId,
    ticketId,
    planVersion,
  }: TicketTaskCancelInput) {
    const board = yield* current(threadId);
    yield* assertNotLaunched(threads, board, ticketId);
    const saved = yield* store.apply(
      threadId,
      { type: "cancel", ticketId, planVersion },
      board.revision,
    );
    yield* remind(saved);
    return yield* wake(
      saved,
      `${ticketId}:cancelled`,
      `I cancelled ${ticketId}. ${nextStep(saved)}`,
    );
  }, Effect.uninterruptible);

  const reviewer = Effect.fn("TicketControl.reviewer")(function* (input: TicketReviewerInput) {
    const board = yield* current(input.threadId);
    return yield* store.apply(
      input.threadId,
      { type: "reviewer", reviewer: input.reviewer },
      board.revision,
    );
  }, Effect.uninterruptible);

  const resume = Effect.fn("TicketControl.resume")(function* ({
    threadId,
    expectedVersion,
  }: TicketResumeInput) {
    const board = yield* current(threadId);
    if (board.spec?.version !== expectedVersion) {
      return yield* new TicketError({ message: "Review the latest spec before resuming." });
    }
    if (board.autoDispatch) return board;
    const saved = yield* store.apply(threadId, { type: "resume" }, board.revision);
    return yield* wake(
      saved,
      "resume",
      `I resumed dispatch for Spec v${expectedVersion}. ${nextStep(saved)}`,
    );
  }, Effect.uninterruptible);

  // Steer releases the held queue after starting a new run. A duplicate Lead relay would
  // then run last and invalidate that run's submission. The new prompt includes recent replies.
  const retireHeldReplies = Effect.fn("TicketControl.retireHeldReplies")(function* (
    board: TicketState,
    ticketId: string,
    target: ThreadId,
  ) {
    const recent = repliesIncludedOnSteer(board, ticketId);
    if (!recent.length) return;
    const { runs } = yield* threads
      .getThreadRecords(target, ["runs"], { runStatuses: ["queued"] })
      .pipe(Effect.mapError(unavailable));
    const held = runs.filter((run) => run.queueHeld);
    if (!held.length) return;
    const { messages } = yield* threads
      .getThreadRecords(target, ["messages"], { messageIds: held.map((run) => run.userMessageId) })
      .pipe(Effect.mapError(unavailable));
    for (const run of held) {
      const message = messages.find((m) => m.id === run.userMessageId);
      if (
        message?.senderThreadId !== board.threadId ||
        message.createdBy !== "agent" ||
        message.creationSource !== "mcp" ||
        message.attachments.length ||
        !recent.some(
          (m) =>
            m.id.startsWith("message-") &&
            message.id.endsWith(
              encodeURIComponent(`ticket:message:${ticketId}:${m.id.slice("message-".length)}`),
            ) &&
            message.text === `[${ticketId} · Spec v${board.spec?.version} · Lead] ${m.text}`,
        )
      )
        continue;
      yield* threads
        .dispatch({
          type: "queued-run.cancel",
          threadId: target,
          commandId: CommandId.make(`ticket-recovery:${yield* random.uuidV4().pipe(Effect.orDie)}`),
          runId: run.id,
        })
        .pipe(Effect.mapError(unavailable));
    }
  });

  const steer = Effect.fn("TicketControl.steer")(function* ({
    threadId,
    ticketId,
    message,
  }: TicketSteerInput) {
    const board = yield* current(threadId);
    const { shell } = yield* child(board, ticketId);
    if (
      shell.handoffBlocked &&
      stoppedChild(shell) &&
      board.tickets.some((t) => t.id === ticketId && t.status !== "verified")
    ) {
      yield* retireHeldReplies(board, ticketId, shell.id);
    }
    const saved = yield* store.apply(
      threadId,
      { type: "message", from: "human", ticketId, text: message },
      board.revision,
    );
    return yield* notify(
      saved,
      `Copy of my message to ${ticketId}:\n${message}`,
      saved.tickets.filter((t) => t.id === ticketId),
      message,
    );
  }, Effect.uninterruptible);

  const diff = Effect.fn("TicketControl.diff")(function* ({ threadId, ticketId }: TicketDiffInput) {
    const board = yield* current(threadId);
    const target = yield* child(board, ticketId);
    if (target.cwd === null) {
      return yield* new TicketError({ message: "The ticket worktree is still being prepared." });
    }
    const result = yield* readDiff(target.threadId, target.cwd);
    // A checkout can move while Git is preparing the preview.
    const latest = yield* child(yield* current(threadId), ticketId);
    if (latest.cwd !== target.cwd || latest.threadId !== target.threadId)
      return yield* unavailable();
    return result;
  });

  const currentSpec = Effect.fn("TicketControl.currentSpec")(function* ({
    threadId,
    expectedVersion,
  }: TicketWalkthroughInput) {
    const board = yield* current(threadId);
    const { spec } = board;
    if (spec?.version !== expectedVersion) {
      return yield* new TicketError({
        message: "The spec changed. Review the latest version, then ask for the walkthrough again.",
      });
    }
    return { ...board, spec };
  });

  const walkthrough = Effect.fn("TicketControl.walkthrough")(function* (
    input: TicketWalkthroughInput,
  ) {
    const { threadId, ticketId } = input;
    // A refresh replaces outdated work only, because the same records give the same walkthrough.
    const usable = store
      .walkthrough(threadId, ticketId)
      .pipe(Effect.map((saved) => (saved && !(input.refresh && saved.stale) ? saved : null)));
    yield* currentSpec(input);
    const saved = yield* usable;
    if (saved) return saved;
    // Every other request for it waits here, on any connection, and then takes the saved copy.
    return yield* store.withWalkthroughLock(
      threadId,
      ticketId,
      Effect.gen(function* () {
        const board = yield* currentSpec(input);
        const finished = yield* usable;
        if (finished) return finished;
        const tickets = yield* walkthroughTickets(board, ticketId);
        const { lead, root } = yield* scope(threadId, board);
        const { walkthrough: built, complete } = yield* buildWalkthrough(
          board,
          tickets,
          ticketId,
          lead,
          lead.worktreePath ?? root,
        );
        if (!complete) return built;
        // Git can take seconds, so only saving holds the Lead's lock.
        return yield* store.withLeadLock(
          threadId,
          Effect.gen(function* () {
            yield* current(threadId);
            yield* store.saveWalkthrough(built, board.tickets);
            return built;
          }),
        );
      }),
    );
  });

  return {
    changes: ({ threadId }: TicketSubscribeInput) =>
      Stream.unwrap(
        store.withLeadLock(threadId, reconcile(threadId)).pipe(Effect.as(store.changes(threadId))),
      ).pipe(Stream.tap((board) => (board ? scope(threadId, board) : Effect.void))),
    edit: (input: TicketEditInput) => store.withLeadLock(input.threadId, edit(input)),
    taskEdit: (input: TicketTaskEditInput) => store.withLeadLock(input.threadId, taskEdit(input)),
    taskCancel: (input: TicketTaskCancelInput) =>
      store.withLeadLock(input.threadId, taskCancel(input)),
    reviewer: (input: TicketReviewerInput) => store.withLeadLock(input.threadId, reviewer(input)),
    resume: (input: TicketResumeInput) => store.withLeadLock(input.threadId, resume(input)),
    steer: (input: TicketSteerInput) => store.withLeadLock(input.threadId, steer(input)),
    diff,
    walkthrough,
  };
});
