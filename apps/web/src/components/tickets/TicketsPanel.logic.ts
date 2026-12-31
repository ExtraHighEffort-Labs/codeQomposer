import {
  isTicketSettled,
  needsReconciliation,
  type OrchestrationV2ShellThreadStatus,
  type OrchestrationV2Subagent,
  type ProjectId,
  type ScopedThreadRef,
  type TicketEdit,
  type TicketRecord,
  type TicketReview,
  type TicketSpec,
  type TicketState,
  ticketScopePath,
  type VcsStatusLocalResult,
} from "@t3tools/contracts";
import { createStore } from "zustand/vanilla";

export interface TicketTarget {
  /** The Lead's chat, which every board command names. */
  readonly threadRef: ScopedThreadRef;
  /** The chat whose panel shows a board that another chat leads. */
  readonly viewerRef?: ScopedThreadRef | undefined;
  readonly projectId: ProjectId;
  readonly draft?: boolean;
}

export interface BoardProps extends TicketTarget {
  readonly board: TicketState;
}

export interface DetailProps extends BoardProps {
  readonly ticket: TicketRecord;
}

export type TaskTab = "chat" | "checklist" | "diff";

export function steerDraftKey(
  { threadRef, projectId, board }: TicketTarget & { readonly board: Pick<TicketState, "runId"> },
  ticketId: TicketRecord["id"],
) {
  return JSON.stringify([
    threadRef.environmentId,
    projectId,
    threadRef.threadId,
    board.runId,
    ticketId,
  ]);
}

interface SteerDraft {
  readonly text: string;
  readonly sending: boolean;
}

export function createSteerDrafts() {
  const store = createStore<ReadonlyMap<string, SteerDraft>>(() => new Map());

  function update(key: string, draft: SteerDraft | null) {
    const next = new Map(store.getState());
    if (draft) next.set(key, draft);
    else next.delete(key);
    store.setState(next, true);
  }

  function edit(key: string, text: string) {
    update(key, text ? { text, sending: false } : null);
  }

  function beginSend(key: string) {
    const draft = store.getState().get(key);
    if (!draft || draft.sending || !draft.text.trim()) return null;
    const pending = { ...draft, sending: true };
    update(key, pending);
    return {
      message: draft.text.trim(),
      finish(success: boolean) {
        if (store.getState().get(key) === pending) update(key, success ? null : draft);
      },
    };
  }

  return { store, edit, beginSend };
}

type Receipt = Pick<
  TicketRecord,
  | "status"
  | "specVersion"
  | "verifiedSpecVersion"
  | "unaffectedAtSpecVersion"
  | "checklist"
  | "evidence"
  | "verification"
>;

interface SpecBoard extends Pick<TicketState, "reconciliation"> {
  readonly spec: Pick<TicketSpec, "version"> | null;
}

export function liveTickets<T extends Pick<TicketRecord, "status">>(tickets: readonly T[]) {
  return tickets.filter((ticket) => ticket.status !== "cancelled");
}

export function isVerified(version: number, ticket: Receipt) {
  // Boards verified before receipts existed carry only the lead's evidence text.
  return (
    isTicketSettled(version, ticket) &&
    Boolean(ticket.verification || ticket.evidence?.trim()) &&
    ticket.checklist.every((item) => item.done)
  );
}

export function readyForReview(board: SpecBoard & { readonly tickets: readonly Receipt[] }) {
  // The server checks worktree integration before accepting a verification receipt.
  const { spec } = board;
  const live = liveTickets(board.tickets);
  return (
    spec !== null &&
    !board.reconciliation &&
    live.length > 0 &&
    live.every((ticket) => isVerified(spec.version, ticket))
  );
}

/** What a spec or plan change still asks of a task. A pending spec check hides older rework. */
export function ticketSync(
  board: SpecBoard,
  ticket: Pick<
    TicketRecord,
    "status" | "specVersion" | "unaffectedAtSpecVersion" | "unaffectedReason" | "rework"
  >,
) {
  const version = board.spec?.version ?? 0;
  const { rework } = ticket;
  if (ticket.status === "cancelled") return null;
  if (board.reconciliation && needsReconciliation(version, ticket)) {
    return { type: "checking", version } as const;
  }
  if (rework?.review) {
    return { type: "review", version: rework.specVersion, reason: rework.reason } as const;
  }
  if (rework && ticket.status !== "reviewing") {
    return { type: "updating", sent: rework.sent, reason: rework.reason } as const;
  }
  if (ticket.unaffectedAtSpecVersion === version) {
    return { type: "unaffected", version, reason: ticket.unaffectedReason ?? "" } as const;
  }
  return null;
}

export function isCurrentReview(
  version: number,
  ticket: Pick<TicketRecord, "submittedRunId">,
  review: Pick<TicketReview, "submittedRunId" | "specVersion">,
) {
  return review.submittedRunId === ticket.submittedRunId && review.specVersion === version;
}

export function reviewerStatus(
  version: number,
  ticket: Pick<TicketRecord, "submittedRunId" | "review" | "reviewIssue">,
  checkout: Pick<VcsStatusLocalResult, "isRepo" | "headSha" | "hasWorkingTreeChanges"> | null,
  activity?: OrchestrationV2Subagent["status"] | OrchestrationV2ShellThreadStatus,
) {
  const { review, reviewIssue } = ticket;
  if (reviewIssue === "unavailable" || checkout?.isRepo === false) return "unavailable";
  if (review && !isCurrentReview(version, ticket, review)) return "stale";
  if (review && checkout?.headSha && review.headSha !== checkout.headSha) return "stale";
  if (
    (!review && checkout && (!checkout.headSha || checkout.hasWorkingTreeChanges)) ||
    (reviewIssue === "commit" && (!checkout?.headSha || checkout.hasWorkingTreeChanges))
  ) {
    return "commit";
  }
  if (!review) return "lead";
  if (review.verdict === "pass" || review.verdict === "changes_requested") return review.verdict;
  if (activity === "failed") return "failed";
  if (activity === "cancelled" || activity === "interrupted" || activity === "rolled_back") {
    return "stopped";
  }
  if (review.verdict === "inconclusive") return "inconclusive";
  if (activity === "completed") return "finished";
  if (activity === "pending" || activity === "queued") return "queued";
  if (activity === "waiting") return "waiting";
  return activity === "running" ? "running" : "requested";
}

type LinkedTicket = Pick<TicketRecord, "id" | "status" | "dependsOn" | "childThreadId">;

export function dependentTickets<T extends LinkedTicket>(tickets: readonly T[], id: string) {
  const found = new Set([id]);
  let size = 0;
  // An edit can point a task at a later one, so one pass in board order can miss a link.
  while (size !== found.size) {
    size = found.size;
    for (const ticket of liveTickets(tickets)) {
      if (ticket.dependsOn.some((dependency) => found.has(dependency))) found.add(ticket.id);
    }
  }
  return tickets.filter((ticket) => ticket.id !== id && found.has(ticket.id));
}

/** The tasks that keep this one from being cancelled, or null once it has started or ended. */
export function cancelBlockers(tickets: readonly LinkedTicket[], ticket: LinkedTicket) {
  if (ticket.childThreadId || (ticket.status !== "queued" && ticket.status !== "blocked")) {
    return null;
  }
  return liveTickets(tickets)
    .filter((other) => other.dependsOn.includes(ticket.id))
    .map((other) => other.id);
}

/**
 * Where a submitted worktree stands with the Lead's branch, or null when there is nothing to merge.
 * The server checks all of it again.
 */
export function mergeState(
  board: SpecBoard,
  ticket: Pick<TicketRecord, "status" | "isolation" | "integration" | "submittedAt">,
) {
  const { integration, submittedAt } = ticket;
  if (
    !board.spec ||
    board.reconciliation ||
    ticket.status !== "reviewing" ||
    ticket.isolation !== "worktree"
  ) {
    return null;
  }
  if (!integration || Date.parse(integration.checkedAt) < Date.parse(submittedAt ?? "")) {
    return { type: "manual" } as const;
  }
  const { headSha, leadSha, mergedSha, conflicts, outsideScope, overlaps, checks } = integration;
  if (mergedSha) return { type: "merged", commit: mergedSha } as const;
  if (conflicts.length || outsideScope.length || overlaps.length) {
    return { type: "manual" } as const;
  }
  const failed = checks?.find(({ passed }) => !passed);
  if (failed) return { type: "failed", command: failed.command } as const;
  if (!checks?.length) return { type: "unchecked" } as const;
  return {
    type: "ready",
    expectedVersion: board.spec.version,
    headSha,
    leadSha,
    checks: checks.map(({ command }) => command),
  } as const;
}

/** The tasks whose submitted or verified work an edit sends back to their agents. */
export function reopenedTickets<T extends LinkedTicket>(
  tickets: readonly T[],
  ticket: T,
  edit: TicketEdit,
) {
  if (
    !ticket.childThreadId ||
    (edit.task === undefined &&
      edit.checklist === undefined &&
      edit.dependsOn === undefined &&
      edit.scope === undefined)
  ) {
    return [];
  }
  return [ticket, ...dependentTickets(tickets, ticket.id)].filter(
    ({ status }) => status === "reviewing" || status === "verified",
  );
}

export type SpecDraft = Pick<TicketSpec, "version" | "content">;

export function specEdit(draft: SpecDraft, current: SpecDraft) {
  if (
    draft.version !== current.version ||
    draft.content === current.content ||
    !draft.content.trim()
  )
    return null;
  return { content: draft.content, expectedVersion: draft.version };
}

export type ModelTarget = NonNullable<TicketRecord["target"]>;

export interface TaskValues {
  readonly title: string;
  readonly task: string;
  readonly checklist: readonly { readonly key: number; readonly text: string }[];
  readonly dependsOn: TicketRecord["dependsOn"];
  /** One path per line, as typed. */
  readonly scope: string;
  readonly mode: TicketRecord["mode"];
  readonly isolation: TicketRecord["isolation"];
  readonly target: ModelTarget | null;
}

type TaskPlan = Required<TicketEdit>;
type TaskField = keyof TaskPlan;

export interface TaskDraft {
  readonly planVersion: number;
  /** The plan this draft started from. Only fields that differ from it are sent. */
  readonly base: TaskPlan;
  readonly values: TaskValues;
  readonly saving?: boolean;
  readonly error?: string;
}

const taskFields: readonly TaskField[] = [
  "title",
  "task",
  "checklist",
  "dependsOn",
  "scope",
  "mode",
  "isolation",
  "target",
];
const startFields: readonly TaskField[] = ["mode", "isolation", "target"];

function taskValues(ticket: TicketRecord): TaskValues {
  return {
    title: ticket.title,
    task: ticket.task,
    checklist: ticket.checklist.map(({ text }, key) => ({ key, text })),
    dependsOn: ticket.dependsOn,
    scope: (ticket.scope ?? []).join("\n"),
    mode: ticket.mode,
    isolation: ticket.isolation,
    target: ticket.target ?? null,
  };
}

function taskPlan(values: TaskValues): TaskPlan {
  const paths = values.scope.split("\n").flatMap((line) => {
    const path = line.trim();
    return path ? [ticketScopePath(path) ?? path] : [];
  });
  return {
    title: values.title.trim(),
    task: values.task.trim(),
    checklist: values.checklist.map((item) => item.text.trim()).filter(Boolean),
    dependsOn: values.dependsOn.toSorted(),
    scope: Array.from(new Set(paths)),
    mode: values.mode,
    isolation: values.isolation,
    target: values.target,
  };
}

function changedFields(from: TaskPlan, to: TaskPlan) {
  return taskFields.filter((field) => JSON.stringify(from[field]) !== JSON.stringify(to[field]));
}

export function planVersionOf(ticket: Pick<TicketRecord, "planVersion">) {
  return ticket.planVersion ?? 1;
}

export function openTaskDraft(ticket: TicketRecord): TaskDraft {
  const values = taskValues(ticket);
  return { planVersion: planVersionOf(ticket), base: taskPlan(values), values };
}

/** Moves a draft onto the latest task: fields the user left alone take their latest value. */
export function rebaseTaskDraft(draft: TaskDraft, ticket: TicketRecord): TaskDraft {
  const latest = openTaskDraft(ticket);
  const edited = changedFields(draft.base, taskPlan(draft.values));
  const pick = <Field extends TaskField>(field: Field): TaskValues[Field] =>
    (edited.includes(field) ? draft : latest).values[field];
  return {
    ...latest,
    values: {
      title: pick("title"),
      task: pick("task"),
      checklist: pick("checklist"),
      dependsOn: pick("dependsOn"),
      scope: pick("scope"),
      mode: pick("mode"),
      isolation: pick("isolation"),
      target: pick("target"),
    },
  };
}

/** The fields both the user and someone else changed since the draft was opened. */
export function taskConflicts(draft: TaskDraft, ticket: TicketRecord) {
  const mine = taskPlan(draft.values);
  const latest = openTaskDraft(ticket).base;
  const theirs = changedFields(draft.base, latest);
  const disputed = changedFields(mine, latest);
  return changedFields(draft.base, mine).filter(
    (field) => theirs.includes(field) && disputed.includes(field),
  );
}

export function taskEdit(
  { base, values }: Pick<TaskDraft, "base" | "values">,
  started: boolean,
): TicketEdit | null {
  const plan = taskPlan(values);
  const changed = changedFields(base, plan).filter(
    (field) => !started || !startFields.includes(field),
  );
  if (!changed.length) return null;
  return {
    ...(changed.includes("title") ? { title: plan.title } : {}),
    ...(changed.includes("task") ? { task: plan.task } : {}),
    ...(changed.includes("checklist") ? { checklist: plan.checklist } : {}),
    ...(changed.includes("dependsOn") ? { dependsOn: plan.dependsOn } : {}),
    ...(changed.includes("scope") ? { scope: plan.scope } : {}),
    ...(changed.includes("mode") ? { mode: plan.mode } : {}),
    ...(changed.includes("isolation") ? { isolation: plan.isolation } : {}),
    ...(changed.includes("target") ? { target: plan.target } : {}),
  };
}

export function taskProblems(values: TaskValues) {
  const { title, task, checklist, scope } = taskPlan(values);
  return {
    title: !title,
    task: !task,
    checklist: checklist.length === 0,
    scope:
      scope.length > 24 ||
      scope.some((path) => path.length > 400 || ticketScopePath(path) === null),
  };
}
