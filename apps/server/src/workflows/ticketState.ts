import {
  type NodeId,
  type RunId,
  TICKET_FIX_LIMIT,
  type ThreadId,
  TicketError,
  type TicketMessage,
  TicketPlan,
  type TicketRecord,
  type TicketSpec,
  type TicketState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export type TicketMutation =
  | {
      readonly type: "spec";
      readonly content: string;
      readonly expectedVersion: number;
      readonly tickets?: readonly TicketPlan[];
      readonly artifactId?: string;
      readonly artifactVersion?: number;
    }
  | {
      readonly type: "artifact";
      readonly expectedVersion: number;
      readonly artifactId: string;
      readonly artifactVersion: number;
    }
  | { readonly type: "create"; readonly ticket: TicketPlan }
  | { readonly type: "resume" }
  | { readonly type: "prepare"; readonly ticketId: string; readonly specVersion: number }
  | {
      readonly type: "bind";
      readonly ticketId: string;
      readonly specVersion: number;
      readonly taskId: NodeId;
      readonly childThreadId: ThreadId;
      readonly worktree?: string;
    }
  | {
      readonly type: "progress";
      readonly ticketId: string;
      readonly specVersion: number;
      readonly completed: readonly number[];
      readonly message?: string;
    }
  | {
      readonly type: "message";
      readonly ticketId: string;
      readonly from: TicketMessage["from"];
      readonly text: string;
    }
  | {
      readonly type: "submit";
      readonly ticketId: string;
      readonly specVersion: number;
      readonly runId: RunId;
      readonly summary: string;
    }
  | {
      readonly type: "verify";
      readonly ticketId: string;
      readonly evidence: string;
      readonly specVersion: number;
    }
  | { readonly type: "fix"; readonly ticketId: string; readonly message: string }
  | { readonly type: "recover"; readonly ticketId: string; readonly issue: string }
  | { readonly type: "block"; readonly ticketId: string; readonly issue: string };

const historyLimit = 200;
const validPlan = Schema.is(TicketPlan);

function pending(ticket: TicketRecord): TicketRecord {
  const {
    evidence: _evidence,
    summary: _summary,
    submittedRunId: _submittedRunId,
    issue: _issue,
    ...rest
  } = ticket;
  return {
    ...rest,
    status: ticket.childThreadId ? "working" : "queued",
    checklist: ticket.checklist.map(({ text }) => ({ text, done: false })),
  };
}

export function isLocalTicketTarget(board: TicketState, target: TicketPlan["target"]) {
  return (
    target?.environmentId === undefined &&
    (target?.projectId === undefined || target.projectId === board.projectId)
  );
}

const addPlans = Effect.fn("TicketStore.addPlans")(function* (
  state: TicketState,
  plans: readonly TicketPlan[],
  specVersion: number,
): Effect.fn.Return<readonly TicketRecord[], TicketError> {
  const result = [...state.tickets];
  for (const plan of plans) {
    if (!isLocalTicketTarget(state, plan.target)) {
      return yield* new TicketError({
        message: "Tickets must run in the lead's project and environment.",
      });
    }
    if (!validPlan(plan)) {
      return yield* new TicketError({
        message: "Check the ticket title, task, acceptance checklist and target.",
      });
    }
    const dependsOn = plan.dependsOn ?? [];
    if (new Set(dependsOn).size !== dependsOn.length) {
      return yield* new TicketError({ message: "List each dependency only once." });
    }
    result.push({
      id: `T-${result.length + 1}`,
      title: plan.title,
      task: plan.task,
      checklist: plan.checklist.map((text) => ({ text, done: false })),
      dependsOn,
      mode: plan.mode ?? "code",
      isolation: plan.isolation ?? "worktree",
      ...(plan.target && { target: plan.target }),
      status: "queued",
      specVersion,
      fixes: 0,
    });
  }
  const remaining = new Set(result.map((ticket) => ticket.id));
  if (result.some((ticket) => ticket.dependsOn.some((id) => !remaining.has(id)))) {
    return yield* new TicketError({ message: "Use a dependency ID from this board." });
  }
  while (remaining.size) {
    const before = remaining.size;
    for (const ticket of result) {
      if (ticket.dependsOn.every((id) => !remaining.has(id))) remaining.delete(ticket.id);
    }
    if (remaining.size === before) {
      return yield* new TicketError({ message: "Remove the circular ticket dependency." });
    }
  }
  return result;
});

export const reduceTicketState = Effect.fn("TicketStore.reduce")(function* (
  state: TicketState,
  action: TicketMutation,
  now: string,
): Effect.fn.Return<TicketState, TicketError> {
  const next = { ...state, revision: state.revision + 1, updatedAt: now };
  const spec = state.spec;
  if (action.type === "spec" || action.type === "artifact") {
    if (action.expectedVersion !== (spec?.version ?? 0)) {
      return yield* new TicketError({
        message: "The spec changed. Read the latest version and retry.",
      });
    }
    const { artifactId, artifactVersion } = action;
    const editing = action.type === "spec" && action.content !== spec?.content;
    if (action.type === "artifact" && !spec) {
      return yield* new TicketError({ message: "Write the spec before attaching an artifact." });
    }
    if (
      (artifactId === undefined) !== (artifactVersion === undefined) ||
      (artifactId !== undefined &&
        (!artifactId.trim() || (spec?.artifactId && artifactId !== spec.artifactId))) ||
      (artifactVersion !== undefined && artifactVersion < (spec?.artifactVersion ?? 1)) ||
      (artifactVersion !== undefined &&
        artifactVersion === spec?.artifactVersion &&
        (editing || spec.publishedSpecVersion !== spec.version))
    ) {
      return yield* new TicketError({
        message: "Check the spec artifact ID and latest published version.",
      });
    }
    const version = (spec?.version ?? 0) + Number(editing);
    const content = action.type === "spec" ? action.content : spec?.content;
    if (!content?.trim()) return yield* new TicketError({ message: "Write a non-empty spec." });
    const updated: TicketSpec = {
      ...spec,
      content,
      version,
      ...(artifactId !== undefined &&
        artifactVersion !== undefined && {
          artifactId,
          artifactVersion,
          publishedSpecVersion: version,
        }),
    };
    if (action.type === "spec" && action.tickets !== undefined) {
      if (state.tickets.length) {
        return yield* new TicketError({
          message: "Use ticket creation to extend an existing plan.",
        });
      }
      const tickets = yield* addPlans(state, action.tickets, version);
      return { ...next, spec: updated, tickets };
    }
    if (!editing) {
      return updated.publishedSpecVersion === spec?.publishedSpecVersion &&
        updated.artifactVersion === spec?.artifactVersion
        ? state
        : { ...next, spec: updated };
    }
    return {
      ...next,
      spec: updated,
      tickets: state.tickets.map((ticket) => {
        const reset = pending(ticket);
        return {
          ...reset,
          ...(!ticket.childThreadId && { specVersion: version }),
          ...(ticket.status === "blocked" && {
            status: ticket.status,
            ...(ticket.issue && { issue: ticket.issue }),
          }),
        };
      }),
    };
  }
  if (!spec) return yield* new TicketError({ message: "Write the spec first." });
  if (action.type === "resume") return state.paused ? { ...next, paused: false } : state;
  if (action.type === "create") {
    const tickets = yield* addPlans(state, [action.ticket], spec.version);
    return { ...next, tickets };
  }

  const ticket = state.tickets.find((item) => item.id === action.ticketId);
  if (!ticket) return yield* new TicketError({ message: "Choose a ticket on this board." });
  const update = (
    record: TicketRecord,
    from?: TicketMessage["from"],
    text?: string,
  ): TicketState => {
    const messages =
      from && text
        ? [
            ...state.messages,
            { id: `message-${next.revision}`, ticketId: ticket.id, from, text, createdAt: now },
          ].slice(-historyLimit)
        : state.messages;
    return {
      ...next,
      messages,
      tickets: state.tickets.map((item) => (item === ticket ? record : item)),
    };
  };
  const working = ticket.status === "working" || ticket.status === "talking_to_lead";
  const requestFix = (message: string) => {
    if (ticket.fixes >= TICKET_FIX_LIMIT) {
      const issue = "Fix limit reached. A human must steer this ticket before work can continue.";
      return update({ ...ticket, status: "blocked", issue }, "lead", issue);
    }
    return update({ ...pending(ticket), fixes: ticket.fixes + 1 }, "lead", message);
  };
  if (action.type === "block" || action.type === "recover") {
    if (!action.issue.trim() || ticket.status === "verified") {
      return yield* new TicketError({ message: "Specify the blocker for an unfinished ticket." });
    }
    if (action.type === "recover") {
      return update({ ...pending(ticket), status: "blocked", issue: action.issue });
    }
    return update({ ...ticket, status: "blocked", issue: action.issue }, "lead", action.issue);
  }
  if (action.type === "message") {
    if (!ticket.childThreadId || !action.text.trim() || ticket.status === "verified") {
      return yield* new TicketError({ message: "Send a non-empty message to an active child." });
    }
    if (ticket.status === "blocked" && action.from !== "human") {
      return yield* new TicketError({ message: "This ticket needs human input." });
    }
    if (action.from === "lead" && ticket.status === "reviewing") return requestFix(action.text);
    if (action.from === "human" && !working) {
      return update(pending(ticket), action.from, action.text);
    }
    if (action.from === "child" && !working) {
      return yield* new TicketError({ message: "The ticket is awaiting review." });
    }
    const status = action.from === "child" ? "talking_to_lead" : "working";
    return update({ ...ticket, status }, action.from, action.text);
  }
  if (state.paused) return yield* new TicketError({ message: "Resume the paused board first." });
  if (
    ticket.dependsOn.some(
      (id) =>
        !state.tickets.some(
          (item) =>
            item.id === id && item.status === "verified" && item.specVersion === spec.version,
        ),
    )
  ) {
    return yield* new TicketError({
      message: "Verify this ticket's dependencies against the current spec first.",
    });
  }
  if (action.type === "prepare") {
    if (ticket.childThreadId || action.specVersion !== spec.version) {
      return yield* new TicketError({ message: "Dispatch an unbound ticket on the latest spec." });
    }
    return ticket.dispatchedSpecVersion === action.specVersion
      ? state
      : update({ ...ticket, dispatchedSpecVersion: action.specVersion });
  }
  if (action.type === "bind") {
    const { taskId, childThreadId, worktree } = action;
    if (ticket.childThreadId) {
      if (
        ticket.childThreadId !== childThreadId ||
        ticket.taskId !== taskId ||
        (worktree && ticket.worktree && worktree !== ticket.worktree)
      ) {
        return yield* new TicketError({
          message: "This ticket already has a different child or worktree.",
        });
      }
      return worktree && !ticket.worktree ? update({ ...ticket, worktree }) : state;
    }
    if (
      childThreadId === state.threadId ||
      action.specVersion !== spec.version ||
      (ticket.status !== "queued" && ticket.status !== "blocked")
    ) {
      return yield* new TicketError({ message: "Bind a new child on the latest spec." });
    }
    return update({
      ...pending(ticket),
      taskId,
      childThreadId,
      ...(worktree && { worktree }),
      status: "working",
      dispatchedSpecVersion: ticket.dispatchedSpecVersion ?? action.specVersion,
      specVersion: action.specVersion,
    });
  }
  if (!ticket.childThreadId || !ticket.taskId)
    return yield* new TicketError({ message: "Dispatch this ticket first." });
  if (
    (action.type === "progress" || action.type === "submit") &&
    action.specVersion !== spec.version
  ) {
    return yield* new TicketError({
      message: "The spec changed. Check your work against the latest spec before reporting.",
    });
  }
  if (action.type === "progress") {
    if (
      !working ||
      action.completed.some(
        (index) => !Number.isInteger(index) || index < 0 || index >= ticket.checklist.length,
      )
    ) {
      return yield* new TicketError({
        message: "Use valid checklist indexes on a working ticket.",
      });
    }
    const completed = new Set(action.completed);
    const checklist = ticket.checklist.map((item, i) => ({
      ...item,
      done: item.done || completed.has(i),
    }));
    return update(
      { ...ticket, checklist, specVersion: action.specVersion },
      "child",
      action.message,
    );
  }
  if (ticket.specVersion !== spec.version || !ticket.checklist.every((item) => item.done)) {
    return yield* new TicketError({
      message: "Complete the checklist against the latest spec before review.",
    });
  }
  if (action.type === "submit") {
    if (!working || !action.runId || !action.summary.trim()) {
      return yield* new TicketError({ message: "Submit a working ticket with a review summary." });
    }
    return update(
      { ...ticket, status: "reviewing", summary: action.summary, submittedRunId: action.runId },
      "child",
      action.summary,
    );
  }
  if (ticket.status !== "reviewing") {
    return yield* new TicketError({
      message: "Wait for the child to submit this ticket for review.",
    });
  }
  if (action.type === "verify") {
    if (action.specVersion !== spec.version || !action.evidence.trim()) {
      return yield* new TicketError({
        message: "Provide verification evidence for the current spec version.",
      });
    }
    return update(
      { ...ticket, status: "verified", evidence: action.evidence },
      "lead",
      action.evidence,
    );
  }
  if (!action.message.trim())
    return yield* new TicketError({ message: "Describe the requested fix." });
  return requestFix(action.message);
});
