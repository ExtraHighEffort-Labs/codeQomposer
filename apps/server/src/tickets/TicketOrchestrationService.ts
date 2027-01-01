import {
  type CommandId,
  isDelegatedAppThread,
  isListedThreadLineage,
  MessageId,
  type OrchestrationV2ThreadShell,
  type TicketAction,
  type TicketEdit,
  TicketError,
  type TicketReadInput,
  type TicketReadResult,
  type TicketRecord,
  type TicketState,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeSpecMirror } from "../knowledge/KnowledgeSpecMirror.ts";
import * as ThreadWorkService from "../mcp/ThreadWorkService.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import { type Caller, isLiveCallerShell } from "../mcp/threadAccess.ts";
import { isLiveLead } from "../mcp/ticketAccess.ts";
import { isActiveRun } from "../orchestration-v2/CommandPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import { swarmClosed } from "../workflows/ticketState.ts";
import { cleanTicketHead } from "./TicketCommandCapture.ts";
import {
  assertNotLaunched,
  childBusy,
  makeDispatch,
  ownsChild,
  reconcileFirst,
  recoveryIssue,
} from "./TicketDispatch.ts";
import { listTicketChecks, verifyTicketEvidence } from "./TicketEvidence.ts";
import { readTicketView, reconcileMessage } from "./TicketHistory.ts";
import { checkSubmission, leadCheckout, ticketFiles } from "./TicketIntegration.ts";
import { makeMessaging, updateResume } from "./TicketMessaging.ts";
import { makeReviewer } from "./TicketReviewer.ts";

export class TicketOrchestrationService extends Context.Service<
  TicketOrchestrationService,
  {
    readonly execute: (
      caller: Caller,
      action: TicketAction,
    ) => Effect.Effect<TicketState, TicketError>;
    /** One page of the board for its Lead, or of its own task for a worker. */
    readonly read: (
      caller: Caller,
      input: TicketReadInput,
    ) => Effect.Effect<TicketReadResult, TicketError>;
  }
>()("t3/tickets/TicketOrchestrationService") {}

const denied = () =>
  new TicketError({ message: "Use the active lead or its assigned ticket thread." });
const unavailable = () => new TicketError({ message: "Could not check the delegated run." });
const waiting = () =>
  new TicketError({
    message: "Wait for the child completion notification, then retry. The submission is saved.",
  });
const staleReview = () =>
  new TicketError({
    message:
      "The submitting run failed or changed. Request a fresh submission with ticket_update (fix).",
  });

type WorkerAction = Extract<
  TicketAction,
  { type: "ticket_progress" | "ticket_message_lead" | "ticket_submit_for_review" }
>;
const isWorkerAction = (action: TicketAction): action is WorkerAction =>
  action.type === "ticket_progress" ||
  action.type === "ticket_message_lead" ||
  action.type === "ticket_submit_for_review";

const editsSpec = ({ scope }: Caller) =>
  scope.capabilities.has("ticket-spec") &&
  !scope.capabilities.has("tickets") &&
  !scope.thread?.subagent;

/** The Lead whose own board a thread credential belongs to. */
function leadOf({ caller, scope }: Caller) {
  if (
    !caller ||
    scope.client ||
    scope.thread?.threadId !== caller.id ||
    !scope.capabilities.has("orchestration")
  )
    return null;
  return scope.thread.subagent ? caller.lineage.parentThreadId : caller.id;
}

export const checkChild = Effect.fn("Tickets.checkChild")(function* (
  context: Pick<Caller, "threads">,
  board: TicketState,
  ticket: TicketRecord,
  child: OrchestrationV2ThreadShell,
  phase: "work" | "submit" | "verify",
) {
  if (!ownsChild(board, ticket, child) || !ticket.taskId) return yield* denied();
  const verifying = phase === "verify";
  const runId = verifying ? ticket.submittedRunId : child.activeRunId;
  if (!runId) return yield* denied();
  const designReview = ticket.mode === "design" && phase !== "work";
  const { runs } = yield* context.threads
    .getThreadRecords(child.id, ["runs"], designReview ? {} : { runIds: [runId] })
    .pipe(Effect.mapError(unavailable));
  const current = runs.find((run) => run.id === runId);
  if (!current || current.providerInstanceId !== child.providerInstanceId) return yield* denied();
  if (verifying && current.status !== "completed") return yield* staleReview();
  if (!verifying && !isActiveRun(current)) return yield* denied();
  // A follow-up after a completed task keeps the original fork but gets a new task.
  const taskId = current.delegatedTaskId ?? ticket.taskId;
  const parent = yield* context.threads
    .getThreadRecords(board.threadId, ["subagents"], {
      subagentIds: [taskId],
    })
    .pipe(Effect.mapError(unavailable));
  const task = parent.subagents.find((item) => item.id === taskId);
  if (
    parent.thread.projectId !== board.projectId ||
    parent.thread.deletedAt !== null ||
    parent.thread.archivedAt !== null ||
    task?.origin !== "app_owned" ||
    task.threadId !== board.threadId ||
    task.childThreadId !== child.id
  )
    return yield* denied();
  if (verifying) {
    if (task.status === "failed" || task.status === "interrupted" || task.status === "cancelled") {
      return yield* staleReview();
    }
    if (
      task.status !== "completed" ||
      (yield* context.threads
        .delegatedTaskResultPending(child.id, current.delegatedTaskId)
        .pipe(Effect.mapError(unavailable)))
    )
      return yield* waiting();
    if (
      yield* context.threads
        .hasUnsettledCheckpointCapture(child.id)
        .pipe(Effect.mapError(unavailable))
    ) {
      return yield* new TicketError({
        message: "Wait for the child checkpoint to finish saving, then retry.",
      });
    }
  }
  if (designReview) {
    const lastDesign = runs.filter((run) => run.design).sort((a, b) => b.ordinal - a.ordinal)[0];
    const implemented =
      lastDesign?.design?.mode === "code" &&
      lastDesign.design.referenceSnapshotId &&
      (lastDesign.status === "completed" || (!verifying && lastDesign.id === child.activeRunId));
    if (!implemented || child.design?.mode !== "code") {
      return yield* new TicketError({
        message: "Approve the design and implement its snapshot before review.",
      });
    }
  }
});

const make = Effect.gen(function* () {
  const store = yield* TicketStore.TicketStore;
  const work = yield* ThreadWorkService.ThreadWorkService;
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const { adopt, bind, dispatch, settleDelivered } = yield* makeDispatch;
  const { relay, reply, sync } = yield* makeMessaging;
  const reviewer = yield* makeReviewer;
  const mirrorSpec = yield* makeSpecMirror;

  const checkReview = Effect.fn("Tickets.checkReview")(function* (
    board: TicketState,
    ticket: TicketRecord,
    child: OrchestrationV2ThreadShell,
  ) {
    if (!ownsChild(board, ticket, child)) return yield* denied();
    const issue = recoveryIssue(ticket, child);
    if (issue) {
      yield* store.apply(
        board.threadId,
        { type: "recover", ticketId: ticket.id, issue },
        board.revision,
      );
      return yield* new TicketError({ message: issue });
    }
    if (childBusy(child)) return yield* waiting();
    if (
      !ticket.submittedRunId ||
      ticket.submittedRunId !== child.latestRunId ||
      child.status !== "completed"
    ) {
      return yield* staleReview();
    }
  });

  const publish = Effect.fn("Tickets.publish")(function* (context: Caller, board: TicketState) {
    const spec = board.spec;
    if (!spec) return board;
    if (spec.publishedSpecVersion === spec.version) {
      // Every Lead call passes here, which retries a copy that failed earlier.
      yield* mirrorSpec(board);
      return board;
    }
    const failed = () =>
      new TicketError({
        message: "The spec is saved, but not published. Your next Swarm call retries it.",
      });
    const data = {
      title: `Spec v${spec.version}`,
      format: "markdown" as const,
      body: spec.content,
    };
    // A crash can leave the artifact ahead of its board receipt, even across later edits.
    const latest = spec.artifactId
      ? (yield* context.threads
          .getThreadRecords(board.threadId, ["turnItems"], {
            turnItemTypes: ["system_notice"],
            publishedWork: { artifactId: spec.artifactId },
          })
          .pipe(Effect.mapError(failed))).turnItems[0]
      : undefined;
    const previous = latest?.type === "system_notice" ? latest.work : undefined;
    if (
      spec.artifactId &&
      (previous?.kind !== "artifact" ||
        previous.artifactId !== spec.artifactId ||
        previous.version < (spec.artifactVersion ?? 1))
    )
      return yield* failed();
    const reference =
      previous &&
      previous.title === data.title &&
      previous.format === data.format &&
      previous.body === data.body
        ? previous
        : (yield* work
            .publish(context, {
              kind: "artifact",
              data,
              ...(previous && {
                edit: { artifactId: previous.artifactId, expectedVersion: previous.version },
              }),
            })
            .pipe(Effect.mapError(failed))).reference;
    const published = yield* store.apply(board.threadId, {
      type: "artifact",
      expectedVersion: spec.version,
      artifactId: reference.artifactId,
      artifactVersion: reference.version,
    });
    yield* mirrorSpec(published);
    return published;
  }, Effect.uninterruptible);

  const checkIntegration = Effect.fn("Tickets.checkIntegration")(function* (
    lead: OrchestrationV2ThreadShell,
    child: OrchestrationV2ThreadShell,
    ticket: TicketRecord,
  ) {
    if (ticket.isolation !== "worktree") return undefined;
    const pending = () =>
      new TicketError({
        message:
          "Isolated work is still outstanding. Confirm integration in the lead checkout before verification.",
      });
    const cwd = child.worktreePath;
    if (!cwd || cwd !== ticket.worktree) return yield* pending();
    const headSha = yield* cleanTicketHead(git, cwd);
    if (!headSha) return yield* pending();
    const leadPath = yield* leadCheckout({ projects, lead }).pipe(Effect.mapError(pending));
    if (leadPath === cwd) return yield* pending();
    const result = yield* git
      .execute({
        operation: "ticket.verify",
        cwd: leadPath,
        args: ["merge-base", "--is-ancestor", headSha, "HEAD"],
      })
      .pipe(Effect.mapError(pending));
    if (result.exitCode !== 0) return yield* pending();
    return headSha;
  });

  /** A finished submission against the current spec, with its idle child. */
  const submission = Effect.fn("Tickets.submission")(function* (
    context: Caller,
    board: TicketState,
    { ticketId, specVersion }: { readonly ticketId: string; readonly specVersion: number },
  ) {
    if (board.spec && board.reconciliation) return yield* reconcileFirst(board.spec.version);
    const ticket = board.tickets.find((t) => t.id === ticketId);
    if (
      !ticket?.childThreadId ||
      ticket.status !== "reviewing" ||
      specVersion !== board.spec?.version
    ) {
      return yield* new TicketError({
        message: "Wait for a review submission against the current spec.",
      });
    }
    const child = yield* context.threads
      .getThreadShell(ticket.childThreadId)
      .pipe(Effect.mapError(unavailable));
    if (!child) return yield* denied();
    yield* checkReview(board, ticket, child);
    yield* checkChild(context, board, ticket, child, "verify");
    return { ticket, child };
  });

  /** Starts what the last change released. A paused or unreconciled board waits. */
  const advance = (context: Caller, board: TicketState) =>
    board.paused || board.reconciliation ? Effect.succeed(board) : dispatch(context, board);

  /** A worker keeps the place and model it started with, even before the board records it. */
  const checkPlacement = (
    context: Caller,
    board: TicketState,
    ticketId: string,
    { mode, isolation, target }: TicketEdit,
  ) =>
    mode === undefined && isolation === undefined && target === undefined
      ? Effect.void
      : assertNotLaunched(context.threads, board, ticketId);

  /** A worker whose report was refused during reconciliation has stopped, and only this wakes it. */
  const wakeUnaffected = Effect.fn("Tickets.wakeUnaffected")(function* (
    context: Caller,
    board: TicketState,
  ) {
    const version = board.spec?.version;
    if (board.paused || version === undefined) return board;
    let state = board;
    for (const ticket of board.tickets) {
      if (
        !ticket.childThreadId ||
        ticket.status !== "working" ||
        ticket.unaffectedAtSpecVersion !== version ||
        ticket.rework?.sent === false
      )
        continue;
      const child = yield* context.threads
        .getThreadShell(ticket.childThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (child?.status !== "completed" || childBusy(child)) continue;
      const text = `The spec change does not affect your task: ${ticket.unaffectedReason ?? "its brief still holds."}\nFinish it and report with specVersion ${version}.`;
      state = yield* relay(context, state, ticket, text);
    }
    return state;
  });

  const boardLead = Effect.fn("Tickets.boardLead")(function* (context: Caller) {
    const own = leadOf(context);
    if (!own || !context.caller || !editsSpec(context)) return own;
    return (yield* store.editable(context.caller.projectId, own))?.threadId ?? null;
  });

  const open = Effect.fn("Tickets.open")(function* (context: Caller, leadId: ThreadId) {
    const { caller, scope } = context;
    if (!leadOf(context) || !caller || !scope.thread) return yield* denied();
    const shell = yield* context.threads.getThreadShell(caller.id).pipe(Effect.mapError(denied));
    if (
      !shell ||
      !isLiveCallerShell(shell, scope.thread.providerInstanceId) ||
      shell.id !== caller.id ||
      (shell.handoff && shell.handoff.state !== "failed") ||
      !shell.activeRunId ||
      shell.activeRunId !== caller.activeRunId ||
      shell.deletedAt !== null ||
      shell.projectId !== caller.projectId
    )
      return yield* denied();
    const board = yield* store.read(leadId);
    if (!board || board.projectId !== shell.projectId) return yield* denied();
    if (scope.thread.subagent) {
      const ticket = board.tickets.find((t) => t.id === shell.lineage.ticket?.ticketId);
      if (!ticket || !scope.capabilities.has("ticket-child")) return yield* denied();
      return { board, shell, runId: shell.activeRunId, ticket, lead: undefined };
    }
    if (editsSpec(context)) {
      // Read again under the Lead's lock, because a person can end this access or share another board.
      const editable = yield* store.editable(board.projectId, shell.id);
      if (
        editable?.threadId !== leadId ||
        isDelegatedAppThread(shell) ||
        !isListedThreadLineage(shell.lineage)
      )
        return yield* denied();
      const lead = yield* context.threads.getThreadShell(leadId).pipe(Effect.mapError(denied));
      if (!isLiveLead(board, lead)) {
        return yield* new TicketError({
          message: "The chat leading this Swarm is closed. Ask the user to reopen it.",
        });
      }
      return { board, shell, runId: shell.activeRunId, ticket: undefined, lead };
    }
    if (isDelegatedAppThread(shell) || !scope.capabilities.has("tickets")) return yield* denied();
    return { board, shell, runId: shell.activeRunId, ticket: undefined, lead: undefined };
  });

  /** Saves a spec from a chat that does not lead. The Lead publishes it and does everything else. */
  const editSpec = Effect.fn("Tickets.editSpec")(function* (
    context: Caller,
    board: TicketState,
    lead: OrchestrationV2ThreadShell,
    action: TicketAction,
  ) {
    if (action.type !== "spec_write" && action.type !== "spec_update") return yield* denied();
    const { content } = action;
    const expectedVersion = action.type === "spec_write" ? 0 : action.expectedVersion;
    const before =
      action.type === "spec_write" ? (board.previousSpecVersion ?? 0) : expectedVersion;
    // The same edit again only finishes a message to the Lead that was lost.
    const saved = board.spec?.version === before + 1 && board.spec.content === content;
    const updated = saved
      ? board
      : yield* store.apply(
          board.threadId,
          {
            type: "spec",
            content,
            expectedVersion,
            ...(action.type === "spec_write" && { tickets: action.tickets }),
          },
          board.revision,
        );
    const { spec, reconciliation, paused } = updated;
    if (!spec || (updated.revision === board.revision && !saved)) return updated;
    yield* updateResume(context.threads, updated, lead.activeRunId !== null);
    const next = paused
      ? "Dispatch stays paused until the user resumes."
      : "Check it, then call ticket_dispatch.";
    // Fixed wording. The editing chat's own words reach the Lead only as spec text.
    const text = reconciliation
      ? `Another chat the user lets edit this spec changed it.\n${paused ? `${next}\n` : ""}${yield* reconcileMessage(store, updated)}`
      : `Another chat the user lets edit this spec saved Spec v${spec.version}. ${next}`;
    let commandId: CommandId;
    for (let attempt = 1; ; attempt++) {
      commandId = OrchestratorMcpService.stableCommandId({
        scope: context.scope,
        operation: "ticket-spec",
        requestKey: `${updated.runId}:${spec.version}:${attempt}`,
      });
      const status = yield* context.threads
        .receiptStatus(commandId)
        .pipe(Effect.mapError(unavailable));
      if (status === null) break;
      // A refused send replays its refusal, so only an accepted one means the Lead was told.
      if (status === "accepted") return updated;
    }
    yield* context.threads
      .sendToThread({
        commandId,
        messageId: MessageId.make(`message:${commandId}`),
        projectId: updated.projectId,
        threadId: updated.threadId,
        ...(context.caller && { senderThreadId: context.caller.id }),
        createdBy: "agent",
        creationSource: "mcp",
        attachments: [],
        text,
        mode: "auto",
      })
      .pipe(
        Effect.tapError((error) => Effect.logWarning("Swarm spec notice failed", error._tag)),
        Effect.mapError(
          () =>
            new TicketError({
              message: "Saved, but the Lead could not be told. Repeat this exact call once.",
            }),
        ),
      );
    return updated;
  }, Effect.uninterruptible);

  const handle = Effect.fn("Tickets.handle")(function* (
    context: Caller,
    leadId: ThreadId,
    action: TicketAction,
  ) {
    const { shell, runId, ...opened } = yield* open(context, leadId);
    if (opened.board.closedAt !== undefined) return yield* swarmClosed();
    if (opened.lead) return yield* editSpec(context, opened.board, opened.lead, action);
    if (isWorkerAction(action)) {
      if (!opened.ticket) return yield* denied();
      const ticketId = opened.ticket.id;
      let board = yield* settleDelivered(context, opened.board);
      let ticket = board.tickets.find((t) => t.id === ticketId);
      if (
        ticket &&
        ((!ticket.childThreadId && ticket.status === "queued") ||
          (ticket.childThreadId && !ticket.worktree && shell.worktreePath))
      ) {
        board = yield* bind(context, board, ticket, shell);
        ticket = board.tickets.find((t) => t.id === ticketId);
      }
      if (!ticket) return yield* denied();
      const phase = action.type === "ticket_submit_for_review" ? "submit" : "work";
      yield* checkChild(context, board, ticket, shell, phase);
      if (action.type === "ticket_progress") {
        const next = yield* store.apply(
          leadId,
          {
            type: "progress",
            ticketId,
            specVersion: action.specVersion,
            completed: action.completed,
            ...(action.message && { message: action.message }),
          },
          board.revision,
        );
        return action.message ? yield* relay(context, next, ticket, action.message) : next;
      }
      if (action.type === "ticket_message_lead") {
        const next = yield* store.apply(
          leadId,
          {
            type: "message",
            ticketId,
            from: "child",
            text: action.message,
          },
          board.revision,
        );
        return yield* relay(context, next, ticket, action.message);
      }
      const submitted = yield* store.apply(
        leadId,
        {
          type: "submit",
          ticketId,
          specVersion: action.specVersion,
          runId,
          summary: action.summary,
        },
        board.revision,
      );
      const lead = yield* context.threads
        .getThreadShell(leadId)
        .pipe(Effect.orElseSucceed(() => null));
      const { note, integration } = lead
        ? yield* checkSubmission({
            threads: context.threads,
            git,
            projects,
            board: submitted,
            ticket,
            lead,
            child: shell,
          })
        : { note: "", integration: undefined };
      const checked = integration
        ? yield* store
            .apply(leadId, { type: "integration", ticketId, integration }, submitted.revision)
            .pipe(Effect.orElseSucceed(() => submitted))
        : submitted;
      const report = [
        `Submitted. ${action.summary}`,
        ...(checked.tickets.some(
          (t) =>
            t.dependsOn.includes(ticketId) && (t.status === "queued" || t.rework?.sent === false),
        )
          ? [
              `Integrate, check and verify ${ticketId} now. Its dependent tasks are queued until it passes.`,
            ]
          : []),
        note,
        checked.reviewer
          ? "Run the checks on clean HEAD first. Then call ticket_review so the reviewer sees the results. A pass is required for ticket_verify."
          : "",
      ];
      return yield* relay(context, checked, ticket, report.filter(Boolean).join("\n"));
    }

    if (opened.ticket) return yield* denied();
    let board = yield* settleDelivered(context, opened.board);
    if (action.type === "spec_write") {
      const { content, tickets } = action;
      const written = yield* store.apply(
        leadId,
        { type: "spec", content, expectedVersion: 0, tickets },
        board.revision,
      );
      return yield* advance(context, yield* publish(context, written));
    }
    if (action.type === "spec_update") {
      const { content, expectedVersion } = action;
      // The same edit again only finishes what a crash cut short.
      const saved = board.spec?.version === expectedVersion + 1 && board.spec.content === content;
      const updated = saved
        ? board
        : yield* store.apply(leadId, { type: "spec", content, expectedVersion }, board.revision);
      yield* updateResume(context.threads, updated, true);
      return yield* publish(context, updated);
    }
    board = yield* publish(context, board);
    switch (action.type) {
      case "ticket_create": {
        const created = yield* store.apply(
          leadId,
          { type: "create", ticket: action.ticket },
          board.revision,
        );
        return yield* advance(context, created);
      }
      case "ticket_edit": {
        const { type: _type, ticketId, planVersion, ...edit } = action;
        const adopted = yield* adopt(context, board);
        yield* checkPlacement(context, adopted, ticketId, edit);
        const edited = yield* store.apply(
          leadId,
          { type: "edit", ticketId, edit, ...(planVersion !== undefined && { planVersion }) },
          adopted.revision,
        );
        return yield* advance(context, edited);
      }
      case "ticket_cancel": {
        const { ticketId, reason } = action;
        yield* assertNotLaunched(context.threads, board, ticketId);
        const cancelled = yield* store.apply(
          leadId,
          { type: "cancel", ticketId, ...(reason !== undefined && { reason }) },
          board.revision,
        );
        yield* updateResume(context.threads, cancelled, true);
        return yield* advance(context, cancelled);
      }
      case "ticket_reconcile": {
        const { specVersion, tickets } = action;
        const adopted = yield* adopt(context, board);
        for (const { ticketId, edit } of tickets) {
          if (edit) yield* checkPlacement(context, adopted, ticketId, edit);
        }
        const reconciled = yield* store.apply(
          leadId,
          { type: "reconcile", specVersion, tickets },
          adopted.revision,
        );
        yield* updateResume(context.threads, reconciled, true);
        return yield* wakeUnaffected(context, yield* advance(context, reconciled));
      }
      case "ticket_review": {
        const { ticket, child } = yield* submission(context, board, action);
        const worktreeHead = yield* checkIntegration(shell, child, ticket);
        return yield* reviewer.request(
          context,
          board,
          ticket,
          shell,
          child,
          action.target,
          worktreeHead,
        );
      }
      case "ticket_dispatch":
        return yield* dispatch(context, board, action.ticketId);
      case "ticket_sync_spec":
        return yield* sync(context, board, action.ticketId);
      case "ticket_reply":
        return yield* reply(
          context,
          board,
          [action.ticketId, ...(action.siblings ?? [])],
          action.message,
        );
      case "ticket_update": {
        const { ticketId, message } = action;
        if (action.action === "block") {
          return yield* store.apply(
            leadId,
            { type: "block", ticketId, issue: message },
            board.revision,
          );
        }
        const next = yield* store.apply(leadId, { type: "fix", ticketId, message }, board.revision);
        const ticket = next.tickets.find((t) => t.id === ticketId);
        if (!ticket || ticket.status === "blocked") return next;
        return yield* relay(context, next, ticket, `Fix requested. ${message}`);
      }
      case "ticket_verify": {
        const { child, ...submitted } = yield* submission(context, board, action);
        let { ticket } = submitted;
        if (!ticket.worktree && child.worktreePath) {
          board = yield* bind(context, board, ticket, child);
          ticket = board.tickets.find((t) => t.id === action.ticketId) ?? ticket;
        }
        const integrated = yield* checkIntegration(shell, child, ticket);
        const verification = yield* verifyTicketEvidence({
          context,
          board,
          ticket,
          child,
          lead: shell,
          action,
          git,
          projects,
        });
        const { board: reviewed, review } = yield* reviewer.requirePass(
          context,
          board,
          ticket,
          verification.headSha,
        );
        // A follow-up can start outside Tickets while the lead checks Git or delegated work.
        const latest = yield* context.threads
          .getThreadShell(child.id)
          .pipe(Effect.mapError(unavailable));
        if (
          !latest ||
          latest.providerInstanceId !== child.providerInstanceId ||
          latest.design?.mode !== child.design?.mode ||
          latest.worktreePath !== child.worktreePath
        )
          return yield* denied();
        yield* checkReview(reviewed, ticket, latest);
        // Neither checkout is locked, so both must still hold the commits checked above.
        const leadPath = yield* leadCheckout({ projects, lead: shell });
        if (
          (yield* checkIntegration(shell, latest, ticket)) !== integrated ||
          (yield* cleanTicketHead(git, leadPath)) !== verification.headSha
        ) {
          return yield* new TicketError({
            message:
              "A checkout changed during verification, so nothing was recorded. Run the checks again on the integrated commit.",
          });
        }
        const verified = yield* store.apply(
          leadId,
          {
            type: "verify",
            ticketId: ticket.id,
            specVersion: action.specVersion,
            verification: { ...verification, ...(review && { review }) },
            ...(action.evidence !== undefined && { evidence: action.evidence }),
          },
          reviewed.revision,
        );
        return yield* dispatch(context, verified);
      }
    }
  });

  const execute = Effect.fn("TicketOrchestrationService.execute")(function* (
    context: Caller,
    action: TicketAction,
  ) {
    const leadId = yield* boardLead(context);
    if (!leadId) return yield* denied();
    return yield* store.withLeadLock(leadId, handle(context, leadId, action));
  });

  const read = Effect.fn("TicketOrchestrationService.read")(function* (
    context: Caller,
    input: TicketReadInput,
  ) {
    const leadId = yield* boardLead(context);
    if (!leadId) return yield* denied();
    const { board, shell, ticket: own, lead: sharedLead } = yield* open(context, leadId);
    if (own?.childThreadId && own.childThreadId !== shell.id) return yield* denied();
    const lead = own
      ? yield* context.threads.getThreadShell(board.threadId).pipe(Effect.mapError(denied))
      : (sharedLead ?? shell);
    if (!lead) return yield* denied();
    const { threads } = context;
    return yield* readTicketView({
      store,
      board,
      ...(own && { own }),
      input,
      checks: (ticket) => listTicketChecks({ context, board, ticket, lead, git, projects }),
      changes: (ticket) =>
        ticketFiles({ threads, git, projects, ticket, lead }).pipe(
          Effect.map((files) => ({
            files,
            ...(ticket.integration && { integration: ticket.integration }),
          })),
        ),
    });
  });
  return TicketOrchestrationService.of({ execute, read });
});

export const layer = Layer.effect(TicketOrchestrationService, make);
