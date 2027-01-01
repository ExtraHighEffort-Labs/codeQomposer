import {
  CommandId,
  isDelegatedAppThread,
  isListedThreadLineage,
  isSwarmOpen,
  MessageId,
  type ThreadId,
  type TicketBoards,
  type TicketBoardsInput,
  type TicketCloseInput,
  type TicketDiffInput,
  type TicketEditInput,
  TicketError,
  type TicketIntegrateInput,
  type TicketRecord,
  type TicketResumeInput,
  type TicketReview,
  type TicketReviewerInput,
  type TicketShareInput,
  type TicketSpecAccessInput,
  type TicketState,
  type TicketSteerInput,
  type TicketSubscribeInput,
  type TicketTaskCancelInput,
  type TicketTaskEditInput,
  type TicketTransferInput,
  type TicketWalkthroughInput,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { assertCheckoutIdle } from "../git/sharedCheckoutGuard.ts";
import { isLiveLead } from "../mcp/ticketAccess.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { pickShared, type ProjectBoards, TicketStore } from "../workflows/TicketStore.ts";
import { swarmClosed, walkthroughTickets } from "../workflows/ticketState.ts";
import { dropLeadMessages, stopSwarmAgents } from "./TicketClose.ts";
import {
  assertNotLaunched,
  childBusy,
  ownsChild,
  reconcileFirst,
  recoveryIssue,
  stoppedChild,
} from "./TicketDispatch.ts";
import { makeTicketDiff } from "./TicketDiff.ts";
import { reconcileMessage } from "./TicketHistory.ts";
import { checkSubmission, integrateWorktree } from "./TicketIntegration.ts";
import { clearLeftoverSwarm } from "./TicketLeftover.ts";
import { updateResume } from "./TicketMessaging.ts";
import { checkChild } from "./TicketOrchestrationService.ts";
import { repliesIncludedOnSteer } from "./TicketPrompt.ts";
import { finishedReview } from "./TicketReviewer.ts";
import { requireReviewer } from "./TicketReviewerRole.ts";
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
  const roles = yield* RoleStore;
  const readDiff = yield* makeTicketDiff;
  const buildWalkthrough = yield* makeTicketWalkthrough;
  const random = yield* SecureRandom.SecureRandom;
  const git = yield* GitVcsDriver;
  const projectService = yield* ProjectService;
  const services = yield* Effect.context<
    | Effect.Services<ReturnType<typeof assertCheckoutIdle>>
    | Effect.Services<ReturnType<typeof integrateWorktree>>
  >();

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

  /** The board of a change, which a closed Swarm no longer takes. */
  const changeable = Effect.fn("TicketControl.changeable")(function* (threadId: ThreadId) {
    const board = yield* current(threadId);
    if (board.closedAt !== undefined) return yield* swarmClosed();
    return board;
  });

  const clearLeftover = (threadId: ThreadId) =>
    clearLeftoverSwarm(
      store,
      threadId,
      threads.getThreadRecords(threadId, ["runs"]).pipe(
        Effect.map(({ runs }) => runs),
        Effect.mapError(unavailable),
      ),
    );

  // Restart recovery can settle a child without a ticket mutation or a connected client.
  const reconcile = Effect.fn("TicketControl.reconcile")(function* (threadId: ThreadId) {
    // The composer offers a new Swarm only once the chat's board is gone or finished.
    yield* clearLeftover(threadId);
    let board = yield* store.read(threadId);
    if (!board?.spec || board.closedAt !== undefined) return;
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
    newTurn = false,
  ) {
    const target = ticket ? yield* child(board, ticket.id) : null;
    const threadId = target?.threadId ?? (yield* scope(board.threadId, board)).lead.id;
    const fresh = yield* random.uuidV4().pipe(Effect.orDie);
    let id = `ticket-control:${once ?? fresh}`;
    if (once !== undefined) {
      const first = id;
      for (let retry = 1; ; retry++) {
        const status = yield* threads
          .receiptStatus(CommandId.make(id))
          .pipe(Effect.mapError(unavailable));
        if (status === null) break;
        if (status === "accepted") return;
        id = `${first}:retry-${retry}`;
      }
    }
    yield* threads
      .sendToThread({
        projectId: board.projectId,
        threadId,
        commandId: CommandId.make(id),
        messageId: MessageId.make(id),
        createdBy: "user",
        creationSource: "web",
        mode: newTurn || target?.cwd === null ? "queue" : "auto",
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
    const board = yield* changeable(threadId);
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
    const board = yield* changeable(threadId);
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
    const board = yield* changeable(threadId);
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

  /** Another merge moves the branch the other waiting tasks were checked against. */
  const recheckOthers = Effect.fn("TicketControl.recheckOthers")(function* (
    board: TicketState,
    merged: string,
  ) {
    const { lead } = yield* scope(board.threadId, board);
    let state = board;
    for (const ticket of board.tickets) {
      const { integration } = ticket;
      if (
        ticket.id === merged ||
        ticket.status !== "reviewing" ||
        ticket.isolation !== "worktree" ||
        !integration ||
        integration.mergedSha
      )
        continue;
      const target = yield* child(state, ticket.id).pipe(Effect.orElseSucceed(() => null));
      if (!target) continue;
      const { integration: next } = yield* checkSubmission({
        threads,
        git,
        projects: projectService,
        board: state,
        ticket,
        lead,
        child: target.shell,
      });
      if (next?.headSha !== integration.headSha) continue;
      state = yield* store.apply(
        board.threadId,
        { type: "integration", ticketId: ticket.id, integration: next },
        state.revision,
      );
    }
    return state;
  });

  // Only a person reaches this. A Lead tool would merge without the approval its commands need.
  const integrate = Effect.fn("TicketControl.integrate")(function* ({
    threadId,
    ticketId,
    expectedVersion,
    headSha,
    leadSha,
  }: TicketIntegrateInput) {
    const board = yield* changeable(threadId);
    // A role that shares the board can edit its spec, but only its Lead owns this checkout.
    if (board.threadId !== threadId) return yield* unavailable();
    const { spec } = board;
    if (spec?.version !== expectedVersion) {
      return yield* new TicketError({ message: "Review the latest spec before merging." });
    }
    if (board.reconciliation) return yield* reconcileFirst(spec.version);
    const ticket = board.tickets.find((item) => item.id === ticketId);
    const { shell } = yield* child(board, ticketId);
    if (
      ticket?.status !== "reviewing" ||
      !ticket.submittedRunId ||
      ticket.submittedRunId !== shell.latestRunId ||
      shell.status !== "completed" ||
      childBusy(shell)
    ) {
      return yield* new TicketError({
        message: "Wait for this task's agent to finish and submit its work, then merge it.",
      });
    }
    if (
      ticket.review?.submittedRunId === ticket.submittedRunId &&
      ticket.review.verdict === "changes_requested"
    ) {
      return yield* new TicketError({ message: "The reviewer asked for changes to this work." });
    }
    yield* checkChild({ threads }, board, ticket, shell, "verify");
    const { lead } = yield* scope(threadId, board);
    const assertIdle = Effect.fn("TicketControl.assertLeadIdle")(function* (cwd: string) {
      const latest = (yield* scope(threadId, board)).lead;
      if (latest.activeRunId || latest.worktreePath !== lead.worktreePath) {
        return yield* new TicketError({
          message: "The Lead is still working. Nothing was merged. Try again when it stops.",
        });
      }
      yield* assertCheckoutIdle("ticket.integrate", cwd).pipe(
        Effect.mapError(({ detail }) => new TicketError({ message: detail })),
        Effect.provide(services),
      );
    });
    const { integration, refusal } = yield* integrateWorktree({
      threads,
      git,
      projects: projectService,
      board,
      ticket,
      lead,
      child: shell,
      headSha,
      leadSha,
      assertIdle,
    }).pipe(Effect.provide(services));
    const save = store.apply(
      threadId,
      { type: "integration", ticketId, integration },
      board.revision,
    );
    if (refusal !== undefined) {
      yield* save.pipe(Effect.ignore);
      return yield* new TicketError({ message: refusal });
    }
    const commit = integration.mergedSha ?? integration.leadSha;
    const saved = yield* save.pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not record merged task", { cause })),
      Effect.mapError(
        () =>
          new TicketError({
            message: `${ticketId} is merged, but the board could not record it. Merge it again to finish.`,
          }),
      ),
    );
    const checked = yield* recheckOthers(saved, ticketId).pipe(
      Effect.catch(() => store.read(threadId)),
      Effect.orElseSucceed(() => saved),
    );
    yield* send(
      saved,
      null,
      `${ticketId} is in your branch at ${commit}. Do not merge it again. Run its checks on this commit, then ${board.reviewer ? "call ticket_review and " : ""}call ticket_verify.`,
      `${board.runId}:${ticketId}:merged:${headSha}`,
    ).pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not notify Lead after merge", { cause })),
      Effect.mapError(
        () =>
          new TicketError({
            message: `${ticketId} is merged, but the Lead could not be told. Ask it to check and verify ${ticketId}.`,
          }),
      ),
    );
    return checked ?? saved;
  }, Effect.uninterruptible);

  const reviewer = Effect.fn("TicketControl.reviewer")(function* (input: TicketReviewerInput) {
    // A person can decide before the spec, while the Lead is still planning.
    const board = yield* store.read(input.threadId);
    if (!board) return yield* unavailable();
    yield* scope(input.threadId, board);
    const roleId = input.reviewer?.roleId;
    if (roleId) yield* requireReviewer(roles, board.projectId, roleId);
    return yield* store.apply(
      input.threadId,
      { type: "reviewer", reviewer: input.reviewer },
      board.revision,
    );
  }, Effect.uninterruptible);

  const liveProject = Effect.fn("TicketControl.liveProject")(function* (
    projectId: TicketBoardsInput["projectId"],
  ) {
    const project = yield* projects.get(projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project) || project.value.archivedAt !== null) return yield* unavailable();
  });

  const summarize = Effect.fn("TicketControl.summarize")(function* (
    projectId: TicketBoardsInput["projectId"],
    listed: ProjectBoards,
  ) {
    yield* liveProject(projectId);
    const leftover = yield* Effect.filter(
      listed.boards.filter((board) => isSwarmOpen(board) && !board.spec),
      ({ threadId }) => clearLeftover(threadId).pipe(Effect.map((cleared) => cleared !== null)),
    );
    const summaries = (yield* Effect.forEach(
      listed.boards.filter((board) => !leftover.includes(board)),
      (board) =>
        threads.getThreadShell(board.threadId).pipe(
          Effect.mapError(unavailable),
          Effect.map((lead) =>
            !lead || lead.deletedAt !== null
              ? []
              : [
                  {
                    threadId: board.threadId,
                    title: lead.title,
                    available: isLiveLead(board, lead),
                    open: isSwarmOpen(board),
                    specVersion: board.spec?.version ?? null,
                    createdAt: board.createdAt,
                  },
                ],
          ),
        ),
      { concurrency: 4 },
    )).flat();
    const leads = new Map(
      summaries.map((board) => [board.threadId, board.available ? "live" : "closed"] as const),
    );
    return {
      projectId,
      current: pickShared(listed, leads)?.threadId ?? null,
      boards: summaries,
    } satisfies TicketBoards;
  });

  // Closing, renaming or moving a Lead changes no board, so its thread events refresh the list too.
  const boards = ({ projectId }: TicketBoardsInput) => {
    const leadEvents = threads.streamDomainEvents.pipe(
      Stream.filter(
        ({ type }) =>
          type === "thread.archived" ||
          type === "thread.unarchived" ||
          type === "thread.deleted" ||
          type === "thread.metadata-updated",
      ),
      Stream.mapError(unavailable),
      Stream.mapEffect(() => store.listBoards(projectId)),
    );
    return Stream.merge(store.boards(projectId), leadEvents).pipe(
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.mapEffect((listed) => summarize(projectId, listed)),
      Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
    );
  };

  const readBoard = Effect.fn("TicketControl.readBoard")(function* (threadId: ThreadId) {
    const board = yield* store.read(threadId);
    if (!board) return yield* unavailable();
    yield* scope(threadId, board);
    return board;
  });

  /** A chat a person can bring into the Swarm: a regular one, open in the same project. */
  const teammate = Effect.fn("TicketControl.teammate")(function* (
    board: TicketState,
    threadId: ThreadId,
  ) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (
      threadId === board.threadId ||
      !isLiveLead(board, shell) ||
      isDelegatedAppThread(shell) ||
      shell.linkOrigin ||
      !isListedThreadLineage(shell.lineage)
    ) {
      return yield* new TicketError({ message: "Choose an open chat in this project." });
    }
    // These chats never get Swarm tools, so access here would look on and do nothing.
    if (shell.interactionMode === "plan" || shell.design?.mode === "design") {
      return yield* new TicketError({
        message: "Turn off Plan or Design mode in that chat first.",
      });
    }
    const role = yield* roles
      .forThread({ projectId: board.projectId, threadId })
      .pipe(Effect.mapError(({ message }) => new TicketError({ message })));
    if (role?.permissionMode === "read-only") {
      return yield* new TicketError({
        message: "That chat's role is read-only. Choose another chat or change the role's access.",
      });
    }
  });

  const share = Effect.fn("TicketControl.share")(function* (input: TicketShareInput) {
    const { projectId, threadId, expectedCurrent } = input;
    yield* readBoard(threadId);
    const listed = yield* store.listBoards(projectId);
    const { current } = yield* summarize(projectId, listed);
    if (current !== threadId && current !== expectedCurrent) {
      return yield* new TicketError({
        message: "The project now shares another Swarm. Check it and retry.",
      });
    }
    return yield* store.share(projectId, threadId, listed.chosen);
  }, Effect.uninterruptible);

  const specAccess = Effect.fn("TicketControl.specAccess")(function* ({
    threadId,
    writerThreadId,
    allowed,
  }: TicketSpecAccessInput) {
    const board = yield* readBoard(threadId);
    if (allowed) {
      if (board.closedAt !== undefined) return yield* swarmClosed();
      yield* teammate(board, writerThreadId);
      const listed = yield* store.listBoards(board.projectId);
      const { current } = yield* summarize(board.projectId, listed);
      // A board from before sharing is shown as shared, so granting access makes it the choice.
      if (current === threadId && listed.chosen !== threadId) {
        yield* store.share(board.projectId, threadId, listed.chosen);
      }
    }
    return yield* store.specAccess(threadId, writerThreadId, allowed);
  }, Effect.uninterruptible);

  const transfer = Effect.fn("TicketControl.transfer")(function* ({
    threadId,
    toThreadId,
    expectedRevision,
  }: TicketTransferInput) {
    const board = yield* readBoard(threadId);
    if (board.closedAt !== undefined) return yield* swarmClosed();
    yield* teammate(board, toThreadId);
    // A worker can exist just before the board records it, and it would lose its Lead.
    for (const { id } of board.tickets) yield* assertNotLaunched(threads, board, id);
    const moved = yield* store.transfer(threadId, toThreadId, expectedRevision);
    const { reconciliation: _settled, ...previous } = board;
    yield* updateResume(threads, previous, false);
    if (!moved.spec || moved.paused || !isSwarmOpen(moved)) return moved;
    yield* send(
      moved,
      null,
      `You lead this Swarm now. I moved it here from another chat. ${nextStep(moved)}`,
      `${moved.runId}:lead:${moved.revision}`,
      // A running turn keeps the tools it started with, so the new Lead needs a turn of its own.
      true,
    ).pipe(
      Effect.tapError((error) => Effect.logWarning("Swarm transfer notice failed", error)),
      Effect.mapError(
        () =>
          new TicketError({
            message: "This chat leads the Swarm now, but it could not be told. Send it a message.",
          }),
      ),
    );
    return moved;
  }, Effect.uninterruptible);

  /**
   * Agents stop before the board closes, so a failed stop leaves an open Swarm to close again.
   * Late tool calls wait for the Lead's lock and then find the board closed.
   */
  const close = Effect.fn("TicketControl.close")(function* ({ threadId, runId }: TicketCloseInput) {
    const board = yield* readBoard(threadId);
    if (board.runId !== runId) {
      return yield* new TicketError({
        message: "This chat has started another Swarm since. Check it, then close it if you want.",
      });
    }
    if (board.closedAt !== undefined) return board;
    const request = yield* random.uuidV4().pipe(Effect.orDie);
    const agents = yield* stopSwarmAgents(threads, board, `ticket-close:${request}`);
    const closed = yield* store.apply(threadId, { type: "close", runId });
    yield* dropLeadMessages(threads, threadId, agents, `ticket-close:${request}`);
    return closed;
  }, Effect.uninterruptible);

  const resume = Effect.fn("TicketControl.resume")(function* ({
    threadId,
    expectedVersion,
  }: TicketResumeInput) {
    const board = yield* changeable(threadId);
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
    const board = yield* changeable(threadId);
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
    integrate: (input: TicketIntegrateInput) =>
      store.withLeadLock(input.threadId, integrate(input)),
    reviewer: (input: TicketReviewerInput) => store.withLeadLock(input.threadId, reviewer(input)),
    boards,
    share: (input: TicketShareInput) =>
      // A spec editor holds the shared board's lock while it saves, so its access cannot end midway.
      store.withLeadLock(input.expectedCurrent ?? input.threadId, share(input)),
    specAccess: (input: TicketSpecAccessInput) =>
      store.withLeadLock(input.threadId, specAccess(input)),
    transfer: (input: TicketTransferInput) => store.withLeadLock(input.threadId, transfer(input)),
    close: (input: TicketCloseInput) => store.withLeadLock(input.threadId, close(input)),
    resume: (input: TicketResumeInput) => store.withLeadLock(input.threadId, resume(input)),
    steer: (input: TicketSteerInput) => store.withLeadLock(input.threadId, steer(input)),
    diff,
    walkthrough,
  };
});
