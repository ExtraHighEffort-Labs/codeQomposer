import {
  isDelegatedAppThread,
  type OrchestrationV2ThreadShell,
  type ThreadId,
  type TicketAction,
  TicketError,
  type TicketRecord,
  type TicketState,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ThreadWorkService from "../mcp/ThreadWorkService.ts";
import { type Caller, isLiveCallerShell } from "../mcp/threadAccess.ts";
import { isActiveRun } from "../orchestration-v2/CommandPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import { childBusy, makeDispatch, ownsChild, recoveryIssue } from "./TicketDispatch.ts";
import { makeMessaging } from "./TicketMessaging.ts";

export class TicketOrchestrationService extends Context.Service<
  TicketOrchestrationService,
  {
    readonly execute: (
      caller: Caller,
      action: TicketAction,
    ) => Effect.Effect<TicketState, TicketError>;
  }
>()("t3/tickets/TicketOrchestrationService") {}

const denied = () =>
  new TicketError({ message: "Use the active lead or its assigned ticket thread." });
const unavailable = () => new TicketError({ message: "Could not check the delegated run." });
const waiting = () =>
  new TicketError({
    message:
      "Wait for the child completion notification, then retry ticket_verify. The review is saved.",
  });
const staleReview = () =>
  new TicketError({
    message:
      "The submitting run failed or changed. Request a fresh submission with ticket_update (fix).",
  });

const checkChild = Effect.fn("Tickets.checkChild")(function* (
  context: Caller,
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
        message: "Wait for the child checkpoint to finish saving, then retry ticket_verify.",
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
  const { bind, dispatch } = yield* makeDispatch;
  const { relay, reply, sync } = yield* makeMessaging;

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
    if (!spec || spec.publishedSpecVersion === spec.version) return board;
    const failed = () =>
      new TicketError({ message: "The spec is saved. Retry ticket_sync_spec to publish it." });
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
    return yield* store.apply(board.threadId, {
      type: "artifact",
      expectedVersion: spec.version,
      artifactId: reference.artifactId,
      artifactVersion: reference.version,
    });
  }, Effect.uninterruptible);

  const checkIntegration = Effect.fn("Tickets.checkIntegration")(function* (
    lead: OrchestrationV2ThreadShell,
    child: OrchestrationV2ThreadShell,
    ticket: TicketRecord,
  ) {
    if (ticket.isolation !== "worktree") return;
    const pending = () =>
      new TicketError({
        message:
          "Isolated work is still outstanding. Confirm integration in the lead checkout before verification.",
      });
    const cwd = child.worktreePath;
    if (!cwd || cwd !== ticket.worktree) return yield* pending();
    const status = yield* git
      .statusDetailsLocal(cwd, {
        fullStatCheck: true,
        includeDivergence: false,
        includeBranchChanges: false,
        includeNumstat: false,
      })
      .pipe(Effect.mapError(pending));
    if (!status.isRepo || status.hasWorkingTreeChanges || !status.headSha) return yield* pending();
    const leadPath =
      lead.worktreePath ??
      Option.getOrUndefined(yield* projects.getById(lead.projectId).pipe(Effect.mapError(pending)))
        ?.workspaceRoot;
    if (!leadPath || leadPath === cwd) return yield* pending();
    const result = yield* git
      .execute({
        operation: "ticket.verify",
        cwd: leadPath,
        args: ["merge-base", "--is-ancestor", status.headSha, "HEAD"],
      })
      .pipe(Effect.mapError(pending));
    if (result.exitCode !== 0) return yield* pending();
  });

  const handle = Effect.fn("Tickets.handle")(function* (
    context: Caller,
    action: TicketAction,
    leadId: ThreadId,
  ) {
    const { caller, scope } = context;
    if (!caller || !scope.thread) return yield* denied();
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
    let board = yield* store.read(leadId);
    if (!board || board.projectId !== shell.projectId) return yield* denied();
    if (scope.thread.subagent) {
      if (
        !scope.capabilities.has("ticket-child") ||
        (action.type !== "ticket_progress" &&
          action.type !== "ticket_message_lead" &&
          action.type !== "ticket_submit_for_review")
      )
        return yield* denied();
      const ticketId = shell.lineage.ticket?.ticketId;
      let ticket = board.tickets.find((t) => t.id === ticketId);
      if (!ticket) return yield* denied();
      if (
        (!ticket.childThreadId && ticket.status === "queued") ||
        (ticket.childThreadId && !ticket.worktree && shell.worktreePath)
      ) {
        board = yield* bind(context, board, ticket, shell);
        ticket = board.tickets.find((t) => t.id === ticketId);
      }
      if (!ticket || !ticketId) return yield* denied();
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
      const next = yield* store.apply(
        leadId,
        {
          type: "submit",
          ticketId,
          specVersion: action.specVersion,
          runId: shell.activeRunId,
          summary: action.summary,
        },
        board.revision,
      );
      return yield* relay(context, next, ticket, `Ready for independent review. ${action.summary}`);
    }

    if (
      shell.id !== leadId ||
      isDelegatedAppThread(shell) ||
      !scope.capabilities.has("tickets") ||
      action.type === "ticket_progress" ||
      action.type === "ticket_message_lead" ||
      action.type === "ticket_submit_for_review"
    )
      return yield* denied();
    if (action.type === "spec_write" || action.type === "spec_update") {
      const updated = yield* store.apply(
        leadId,
        {
          type: "spec",
          content: action.content,
          ...(action.type === "spec_write"
            ? { expectedVersion: 0, tickets: action.tickets }
            : { expectedVersion: action.expectedVersion }),
        },
        board.revision,
      );
      const published = yield* publish(context, updated);
      const synced =
        action.type === "spec_update" && updated.spec?.version !== board.spec?.version
          ? yield* sync(context, published)
          : published;
      return synced.paused ? synced : yield* dispatch(context, synced);
    }
    board = yield* publish(context, board);
    switch (action.type) {
      case "ticket_create": {
        const created = yield* store.apply(
          leadId,
          { type: "create", ticket: action.ticket },
          board.revision,
        );
        return created.paused ? created : yield* dispatch(context, created);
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
        let ticket = board.tickets.find((t) => t.id === action.ticketId);
        if (
          !ticket?.childThreadId ||
          ticket.status !== "reviewing" ||
          action.specVersion !== board.spec?.version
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
        if (!ticket.worktree && child.worktreePath) {
          board = yield* bind(context, board, ticket, child);
          ticket = board.tickets.find((t) => t.id === action.ticketId);
          if (!ticket) return yield* denied();
        }
        yield* checkIntegration(shell, child, ticket);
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
        yield* checkReview(board, ticket, latest);
        const verified = yield* store.apply(
          leadId,
          {
            type: "verify",
            ticketId: ticket.id,
            specVersion: action.specVersion,
            evidence: action.evidence,
          },
          board.revision,
        );
        return yield* dispatch(context, verified);
      }
    }
  });

  const execute = Effect.fn("TicketOrchestrationService.execute")(function* (
    context: Caller,
    action: TicketAction,
  ) {
    const { caller, scope } = context;
    if (
      !caller ||
      scope.client ||
      scope.thread?.threadId !== caller.id ||
      !scope.capabilities.has("orchestration")
    )
      return yield* denied();
    const leadId = scope.thread.subagent ? caller.lineage.parentThreadId : caller.id;
    if (!leadId) return yield* denied();
    return yield* store.withLeadLock(leadId, handle(context, action, leadId));
  });
  return TicketOrchestrationService.of({ execute });
});

export const layer = Layer.effect(TicketOrchestrationService, make);
