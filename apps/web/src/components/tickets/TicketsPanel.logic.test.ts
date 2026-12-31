import {
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type TicketRecord,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type TaskDraft,
  type TaskValues,
  cancelBlockers,
  createSteerDrafts,
  dependentTickets,
  isCurrentReview,
  mergeState,
  openTaskDraft,
  readyForReview,
  reviewerStatus,
  rebaseTaskDraft,
  reopenedTickets,
  specEdit,
  steerDraftKey,
  taskConflicts,
  taskEdit,
  taskProblems,
  ticketSync,
} from "./TicketsPanel.logic";

describe("Steer drafts", () => {
  it("retains a task's unsent text and pending send across visits without crossing boards", () => {
    const drafts = createSteerDrafts();
    const key = (task = "T-1", lead = "lead", env = "local", run = "run") =>
      steerDraftKey(
        {
          threadRef: { environmentId: EnvironmentId.make(env), threadId: ThreadId.make(lead) },
          projectId: ProjectId.make("project"),
          board: { runId: RunId.make(run) },
        },
        task,
      );
    const text = "  Verify the receipt  ";
    drafts.edit(key(), text);
    drafts.edit(key("T-2"), "Check the totals");
    expect(drafts.store.getState().get(key())?.text).toBe(text);
    expect(drafts.store.getState().has(key("T-1", "other"))).toBe(false);
    expect(drafts.store.getState().has(key("T-1", "lead", "remote"))).toBe(false);
    expect(drafts.store.getState().has(key("T-1", "lead", "local", "next"))).toBe(false);

    const first = drafts.beginSend(key())!;
    expect(first.message).toBe(text.trim());
    expect(drafts.store.getState().get(key())?.sending).toBe(true);
    expect(drafts.beginSend(key())).toBeNull();
    first.finish(false);
    expect(drafts.store.getState().get(key())?.text).toBe(text);

    const retry = drafts.beginSend(key())!;
    drafts.edit(key(), "New message");
    retry.finish(true);
    expect(drafts.store.getState().get(key())?.text).toBe("New message");
    drafts.beginSend(key())!.finish(true);
    expect(drafts.store.getState().has(key())).toBe(false);
    expect(drafts.store.getState().get(key("T-2"))?.text).toBe("Check the totals");
  });
});

describe("Tickets review", () => {
  const verified = {
    status: "verified",
    specVersion: 2,
    evidence: "Tests passed",
    isolation: "shared",
    checklist: [{ text: "Verify the new flow", done: true }],
  } as const;

  type Board = Parameters<typeof readyForReview>[0];
  const ready = (version: number, tickets: Board["tickets"], rest: Partial<Board> = {}) =>
    readyForReview({ spec: { version }, tickets, ...rest });

  it("offers a merge only for the latest submission with passing checks", () => {
    const at = "2026-12-30T10:00:00.000Z";
    const integration = {
      checkedAt: at,
      headSha: "a",
      leadSha: "b",
      conflicts: [],
      outsideScope: [],
      overlaps: [],
      checks: [{ command: "vp test", passed: true }],
    };
    const submitted = {
      status: "reviewing",
      isolation: "worktree",
      submittedAt: at,
      integration,
    } as const;
    const current = { spec: { version: 2 } };
    expect(mergeState(current, submitted)).toMatchObject({ type: "ready", expectedVersion: 2 });
    expect(
      mergeState(current, { ...submitted, integration: { ...integration, checks: [] } }),
    ).toEqual({ type: "unchecked" });
    const failing = [{ command: "vp lint", passed: false }, ...integration.checks];
    expect(
      mergeState(current, { ...submitted, integration: { ...integration, checks: failing } }),
    ).toEqual({ type: "failed", command: "vp lint" });
    expect(mergeState(current, { ...submitted, submittedAt: "2026-12-30T11:00:00.000Z" })).toEqual({
      type: "manual",
    });
    expect(mergeState({ ...current, reconciliation: { fromVersion: 1 } }, submitted)).toBeNull();
  });

  it("requires current server verification across shared and isolated tickets", () => {
    const isolated = { ...verified, isolation: "worktree", worktree: "other" } as const;
    expect(ready(2, [])).toBe(false);
    expect(ready(2, [verified, isolated])).toBe(true);
    expect(ready(3, [verified])).toBe(false);
    expect(ready(2, [verified, { ...isolated, status: "blocked" }])).toBe(false);
    expect(ready(2, [{ ...verified, evidence: "" }])).toBe(false);
    expect(ready(2, [{ ...verified, checklist: [{ text: "Check", done: false }] }])).toBe(false);
  });

  it("counts receipts and unaffected results, but never cancelled or unreconciled work", () => {
    const { evidence: _evidence, ...bare } = verified;
    const receipt = {
      ...bare,
      verification: {
        headSha: "abc1234",
        submittedRunId: RunId.make("run"),
        verifiedAt: "2026-12-27T10:00:00.000Z",
        checks: [],
        files: [],
      },
    };
    const cancelled = { ...bare, status: "cancelled" } as const;
    expect(ready(2, [bare])).toBe(false);
    expect(ready(2, [receipt, cancelled])).toBe(true);
    expect(ready(2, [cancelled])).toBe(false);
    expect(ready(3, [{ ...receipt, unaffectedAtSpecVersion: 3 }])).toBe(true);
    expect(ready(3, [{ ...receipt, specVersion: 3, verifiedSpecVersion: 2 }])).toBe(false);
    expect(ready(2, [receipt], { reconciliation: { fromVersion: 1 } })).toBe(false);
    expect(ready(2, [receipt], { spec: null })).toBe(false);
  });

  it("shows a pending spec check before older rework, then the lead's answer", () => {
    const rework = { specVersion: 2, reason: "Totals changed", review: true, sent: false };
    const task = { status: "working", specVersion: 2, rework } as const;
    const board = (version: number, checking: boolean): Board => ({
      spec: { version },
      tickets: [],
      ...(checking ? { reconciliation: { fromVersion: 1 } } : {}),
    });
    expect(ticketSync(board(3, true), task)).toEqual({ type: "checking", version: 3 });
    expect(ticketSync(board(2, false), task)).toEqual({
      type: "review",
      version: 2,
      reason: "Totals changed",
    });
    expect(
      ticketSync(board(2, false), { ...task, rework: { ...rework, review: false } }),
    ).toMatchObject({ type: "updating", sent: false });
    expect(
      ticketSync(board(3, false), {
        status: "verified",
        specVersion: 2,
        unaffectedAtSpecVersion: 3,
        unaffectedReason: "Only the footer changed",
      }),
    ).toEqual({ type: "unaffected", version: 3, reason: "Only the footer changed" });
    expect(ticketSync(board(3, true), { ...task, status: "cancelled" })).toBeNull();
  });

  it("separates reviewer attempts, live work and verdicts for the current commit", () => {
    const submittedRunId = RunId.make("run-2");
    const review = {
      submittedRunId,
      specVersion: 2,
      threadId: ThreadId.make("review"),
      taskId: NodeId.make("review"),
      requestedAt: "2026-12-27T00:00:00.000Z",
      headSha: "abc",
    };
    const pending = { submittedRunId };
    const launched = { ...pending, review };
    const clean = { isRepo: true, headSha: "abc", hasWorkingTreeChanges: false };
    const dirty = { ...clean, hasWorkingTreeChanges: true };
    expect(reviewerStatus(2, pending, clean)).toBe("lead");
    expect(reviewerStatus(2, pending, dirty)).toBe("commit");
    expect(reviewerStatus(2, pending, { ...clean, headSha: undefined })).toBe("commit");
    expect(reviewerStatus(2, { ...pending, reviewIssue: "commit" }, null)).toBe("commit");
    expect(reviewerStatus(2, { ...pending, reviewIssue: "commit" }, clean)).toBe("lead");
    expect(reviewerStatus(2, { ...pending, reviewIssue: "unavailable" }, clean)).toBe(
      "unavailable",
    );
    expect(reviewerStatus(2, launched, clean)).toBe("requested");
    expect(reviewerStatus(2, launched, clean, "running")).toBe("running");
    expect(reviewerStatus(2, launched, clean, "interrupted")).toBe("stopped");
    expect(reviewerStatus(2, launched, clean, "failed")).toBe("failed");
    expect(reviewerStatus(2, launched, clean, "completed")).toBe("finished");
    expect(reviewerStatus(3, launched, clean, "running")).toBe("stale");
    const passed = { ...pending, review: { ...review, verdict: "pass" } } as const;
    expect(reviewerStatus(2, passed, clean)).toBe("pass");
    expect(reviewerStatus(2, passed, { ...clean, headSha: "def" })).toBe("stale");
    expect(reviewerStatus(2, { ...passed, submittedRunId: RunId.make("new") }, clean)).toBe(
      "stale",
    );
  });

  it("treats a review as current only for this submission and spec version", () => {
    const submittedRunId = RunId.make("run-2");
    const review = { submittedRunId, specVersion: 2 };
    expect(isCurrentReview(2, { submittedRunId }, review)).toBe(true);
    expect(isCurrentReview(3, { submittedRunId }, review)).toBe(false);
    expect(isCurrentReview(2, { submittedRunId: RunId.make("run-3") }, review)).toBe(false);
    expect(isCurrentReview(2, {}, review)).toBe(false);
  });
});

describe("Task edits", () => {
  const task = (patch: Partial<TicketRecord> = {}): TicketRecord => ({
    id: "T-1",
    title: "Checkout",
    task: "Update the label",
    checklist: [
      { text: "Label reads Add to crate", done: true },
      { text: "Tests pass", done: false },
    ],
    dependsOn: [],
    scope: ["src/checkout"],
    mode: "code",
    isolation: "worktree",
    status: "queued",
    specVersion: 1,
    fixes: 0,
    ...patch,
  });
  const withValues = (draft: TaskDraft, values: Partial<TaskValues>): TaskDraft => ({
    ...draft,
    values: { ...draft.values, ...values },
  });

  it("sends only real changes and leaves start settings out once the agent has started", () => {
    const draft = openTaskDraft(task({ planVersion: 4 }));
    expect(draft.planVersion).toBe(4);
    expect(taskEdit(draft, false)).toBeNull();
    expect(taskEdit(withValues(draft, { title: " Checkout " }), false)).toBeNull();

    const target = { providerInstanceId: ProviderInstanceId.make("codex"), model: "gpt" };
    const changed = withValues(draft, {
      title: "Checkout label",
      checklist: [...draft.values.checklist, { key: 2, text: " " }, { key: 3, text: " Ship it " }],
      scope: "src\\checkout\\**\nsrc/cart/\nsrc/cart",
      isolation: "shared",
      target,
    });
    const always = {
      title: "Checkout label",
      checklist: ["Label reads Add to crate", "Tests pass", "Ship it"],
      scope: ["src/checkout", "src/cart"],
    };
    expect(taskEdit(changed, false)).toEqual({ ...always, isolation: "shared", target });
    expect(taskEdit(changed, true)).toEqual(always);
    expect(
      taskEdit(withValues(openTaskDraft(task({ target })), { target: null, scope: "" }), false),
    ).toEqual({ target: null, scope: [] });
  });

  it("moves a draft onto a newer task without losing typed text or undoing newer fields", () => {
    const draft = withValues(openTaskDraft(task()), { title: "My title", task: "My brief" });
    const latest = task({ planVersion: 2, task: "The lead's brief", dependsOn: ["T-3"] });
    expect(taskConflicts(draft, latest)).toEqual(["task"]);
    const rebased = rebaseTaskDraft({ ...draft, error: "This task changed." }, latest);
    expect(rebased.planVersion).toBe(2);
    expect(rebased.error).toBeUndefined();
    expect(taskEdit(rebased, false)).toEqual({ title: "My title", task: "My brief" });
    expect(rebased.values.dependsOn).toEqual(["T-3"]);
  });

  it("flags blank required fields and paths outside the repository", () => {
    const { values } = openTaskDraft(task());
    const none = { title: false, task: false, checklist: false, scope: false };
    expect(taskProblems(values)).toEqual(none);
    expect(
      taskProblems({ ...values, title: " ", task: "", checklist: [{ key: 0, text: " " }] }),
    ).toEqual({ title: true, task: true, checklist: true, scope: false });
    for (const scope of ["../other", "C:\\work", "/etc", "src/*.ts"]) {
      expect(taskProblems({ ...values, scope })).toEqual({ ...none, scope: true });
    }
  });

  it("names the finished work an edit reopens and the tasks that block a cancel", () => {
    const childThreadId = ThreadId.make("child");
    const started = task({ childThreadId, status: "verified" });
    const working = task({ id: "T-2", childThreadId, status: "working", dependsOn: ["T-3"] });
    const direct = task({ id: "T-3", childThreadId, status: "reviewing", dependsOn: ["T-1"] });
    const dropped = task({ id: "T-4", status: "cancelled", dependsOn: ["T-1"] });
    const tickets = [started, working, direct, dropped];
    const ids = (list: readonly TicketRecord[]) => list.map((ticket) => ticket.id);
    expect(ids(dependentTickets(tickets, "T-1"))).toEqual(["T-2", "T-3"]);
    for (const edit of [{ task: "New brief" }, { scope: ["src"] }]) {
      expect(ids(reopenedTickets(tickets, started, edit))).toEqual(["T-1", "T-3"]);
    }
    expect(reopenedTickets(tickets, started, { title: "New" })).toEqual([]);

    expect(cancelBlockers(tickets, started)).toBeNull();
    const queued = task();
    expect(cancelBlockers([queued, working, direct, dropped], queued)).toEqual(["T-3"]);
    expect(cancelBlockers([queued, dropped], queued)).toEqual([]);
  });
});

describe("Living spec", () => {
  it("requires explicit reconciliation before an older draft can replace a remote edit", () => {
    const local = { version: 1, content: "Local edits" };
    const remote = { version: 2, content: "Changes from the lead" };
    expect(specEdit(local, remote)).toBeNull();
    expect(specEdit(remote, remote)).toBeNull();
    expect(specEdit({ ...local, version: 2 }, remote)).toEqual({
      content: local.content,
      expectedVersion: 2,
    });
  });
});
