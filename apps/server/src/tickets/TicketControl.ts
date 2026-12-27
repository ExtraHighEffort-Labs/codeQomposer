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
  type TicketState,
  type TicketSteerInput,
  type TicketSubscribeInput,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { TicketStore } from "../workflows/TicketStore.ts";
import { ownsChild, recoveryIssue, stoppedChild } from "./TicketDispatch.ts";
import { makeTicketDiff } from "./TicketDiff.ts";
import { repliesIncludedOnSteer } from "./TicketPrompt.ts";

const unavailable = () =>
  new TicketError({ message: "This ticket board or thread is no longer available." });

export const makeTicketControl = Effect.gen(function* () {
  const store = yield* TicketStore;
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectStoreV2;
  const readDiff = yield* makeTicketDiff;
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
  ) {
    const target = ticket ? yield* child(board, ticket.id) : null;
    const threadId = target?.threadId ?? (yield* scope(board.threadId, board)).lead.id;
    const id = yield* random.uuidV4().pipe(Effect.orDie);
    yield* threads
      .sendToThread({
        projectId: board.projectId,
        threadId,
        commandId: CommandId.make(`ticket-control:${id}`),
        messageId: MessageId.make(`ticket-control:${id}`),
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

  const edit = Effect.fn("TicketControl.edit")(function* (input: TicketEditInput) {
    const { threadId, expectedVersion, content } = input;
    const board = yield* current(threadId);
    const saved = yield* store.apply(
      threadId,
      { type: "spec", expectedVersion, content },
      board.revision,
    );
    if (!saved.spec || saved.revision === board.revision) return saved;
    const text = `I edited Spec v${saved.spec.version}. Check your work against this version.\n${saved.spec.content}`;
    const instruction = saved.paused
      ? "Call ticket_sync_spec to publish the change. Dispatch stays paused until I resume."
      : "Active tickets are being notified. Call ticket_dispatch to publish the change and start eligible tickets.";
    const targets = saved.tickets.filter((t) => t.childThreadId && t.status !== "blocked");
    return yield* notify(saved, `${instruction}\n${text}`, targets, text);
  }, Effect.uninterruptible);

  const resume = Effect.fn("TicketControl.resume")(function* ({
    threadId,
    expectedVersion,
  }: TicketResumeInput) {
    const board = yield* current(threadId);
    if (board.spec?.version !== expectedVersion) {
      return yield* new TicketError({ message: "Review the latest spec before resuming." });
    }
    if (!board.paused) return board;
    const saved = yield* store.apply(threadId, { type: "resume" }, board.revision);
    return yield* notify(
      saved,
      `I resumed dispatch for Spec v${expectedVersion}. Call ticket_dispatch for eligible tickets.`,
      [],
      "",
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

  return {
    changes: ({ threadId }: TicketSubscribeInput) =>
      Stream.unwrap(
        store.withLeadLock(threadId, reconcile(threadId)).pipe(Effect.as(store.changes(threadId))),
      ).pipe(Stream.tap((board) => (board ? scope(threadId, board) : Effect.void))),
    edit: (input: TicketEditInput) => store.withLeadLock(input.threadId, edit(input)),
    resume: (input: TicketResumeInput) => store.withLeadLock(input.threadId, resume(input)),
    steer: (input: TicketSteerInput) => store.withLeadLock(input.threadId, steer(input)),
    diff,
  };
});
