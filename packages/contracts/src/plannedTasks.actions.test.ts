import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  PlannedTaskAttention,
  plannedDecidedAction,
  plannedTaskActions,
  plannedTaskAttention,
  plannedTaskWork,
} from "./plannedTasks.ts";
import { ThreadId } from "./baseSchemas.ts";

const threadId = ThreadId.make("thread");
const decided = (decision: "accepted" | "needs_work", runStatus: string) => ({
  revision: 1,
  tasks: [{ id: "task" }],
  approvals: [
    {
      id: "approval",
      taskId: "task",
      status: runStatus === "completed" ? "completed" : "needs_reconciliation",
      runId: "run",
      runStatus,
      submitted: { runId: "run", attemptId: "attempt" },
      review: { runId: "run", attemptId: "attempt", decision },
    },
  ],
});

const waiting = {
  revision: 3,
  tasks: [{ id: "alone" }, { id: "turn" }, { id: "busy" }],
  approvals: [
    ...["alone", "turn"].map((taskId) => ({
      id: `approval-${taskId}`,
      taskId,
      status: "approved",
      runId: null,
      runStatus: null,
      submitted: null,
    })),
    {
      id: "approval-busy",
      taskId: "busy",
      status: "submitted",
      runId: "run",
      runStatus: "running",
      submitted: { runId: "run", attemptId: "attempt" },
    },
  ],
};

it("asks to revise or check a decided result only while that is still open", () => {
  const needsWork = decided("needs_work", "completed");
  assert.strictEqual(plannedDecidedAction(needsWork, "task", false), "revise");
  assert.isNull(plannedDecidedAction(needsWork, "task", true));
  assert.isNull(plannedDecidedAction(decided("accepted", "completed"), "task", false));
  assert.strictEqual(
    plannedDecidedAction(decided("accepted", "interrupted"), "task", true),
    "check",
  );
  assert.deepEqual(
    plannedTaskActions(threadId, needsWork, false).map(({ taskId, action, state }) => [
      taskId,
      action,
      state,
    ]),
    [["task", "revise", "needs_work"]],
  );
});

it("decodes an answer with no actions, and one with a key this version does not know", () => {
  const decode = Schema.decodeUnknownSync(PlannedTaskAttention);
  assert.notProperty(decode({ items: [] }), "actions");
  const actions = plannedTaskActions(threadId, decided("needs_work", "completed"), false);
  assert.deepEqual(decode({ items: [], actions, later: [] }), { items: [], actions });
  const work = plannedTaskWork(threadId, { ...waiting, batchHeld: new Set(["approval-turn"]) });
  assert.deepEqual(decode({ items: [], work }), { items: [], work });
});

it("says an approved task waits for its owner's Start unless an open batch holds it", () => {
  const starts = (batchHeld?: ReadonlySet<string>) =>
    plannedTaskWork(threadId, batchHeld ? { ...waiting, batchHeld } : waiting).map((entry) => [
      entry.taskId,
      entry.state,
      "awaitsStart" in entry ? entry.awaitsStart : "unknown",
    ]);
  // A server that does not pass its open batch's approvals says nothing either way.
  assert.deepEqual(starts(), [
    ["alone", "queued", "unknown"],
    ["turn", "queued", "unknown"],
    ["busy", "running", "unknown"],
  ]);
  assert.deepEqual(starts(new Set(["approval-turn"])), [
    ["alone", "queued", true],
    ["turn", "queued", false],
    ["busy", "running", "unknown"],
  ]);
  // Neither asks for approval: the Start is the owner's next step, not a fresh approval.
  assert.deepEqual(plannedTaskAttention(threadId, waiting), []);
});

it("does not ask to approve a task an earlier Needs work result still holds", () => {
  const plan = (why: "needs_work" | "changed") => ({
    revision: 2,
    tasks: [{ id: "task" }],
    approvals: [],
    transition: { carried: [], remaining: [{ taskId: "task", why }] },
  });
  const asked = (why: "needs_work" | "changed") =>
    plannedTaskAttention(threadId, plan(why)).map(({ kind, taskId }) => [kind, taskId]);
  assert.deepEqual(asked("needs_work"), []);
  assert.deepEqual(asked("changed"), [["approve", "task"]]);
  assert.isNull(plannedDecidedAction(plan("needs_work"), "task", false));
});

it("covers the plannedDecidedAction decision table across open and blocked states", () => {
  const attempt = (
    overrides: Partial<{
      id: string;
      taskId: string;
      status: string;
      runId: string | null;
      runStatus: string | null;
      submitted: { runId: string; attemptId: string } | null;
      review: { runId: string; attemptId: string; decision: "accepted" | "needs_work" } | null;
    }> = {},
  ) => ({
    id: "approval",
    taskId: "task",
    status: "completed",
    runId: "run",
    runStatus: "completed",
    submitted: { runId: "run", attemptId: "attempt" },
    review: null,
    ...overrides,
  });

  const cases: ReadonlyArray<{
    name: string;
    plan: {
      tasks: ReadonlyArray<{
        id: string;
        followUp?: { of: { taskId: string } };
      }>;
      approvals: ReturnType<typeof attempt>[];
      resolvedTaskIds?: string[];
    };
    batchOpen: boolean;
    expected: "revise" | "check" | null;
  }> = [
    {
      name: "undecided (no attempt)",
      plan: { tasks: [{ id: "task" }], approvals: [] },
      batchOpen: false,
      expected: null,
    },
    {
      name: "undecided (completed, no review)",
      plan: { tasks: [{ id: "task" }], approvals: [attempt({ review: null })] },
      batchOpen: false,
      expected: null,
    },
    {
      name: "undecided (interrupted, no review)",
      plan: {
        tasks: [{ id: "task" }],
        approvals: [
          attempt({ status: "needs_reconciliation", runStatus: "interrupted", review: null }),
        ],
      },
      batchOpen: false,
      expected: null,
    },
    {
      name: "decided + interrupted (accepted, no batch)",
      plan: {
        tasks: [{ id: "task" }],
        approvals: [
          attempt({
            status: "needs_reconciliation",
            runStatus: "interrupted",
            review: { runId: "run", attemptId: "attempt", decision: "accepted" },
          }),
        ],
      },
      batchOpen: false,
      expected: "check",
    },
    {
      name: "decided + interrupted (needs_work, batchOpen)",
      plan: {
        tasks: [{ id: "task" }],
        approvals: [
          attempt({
            status: "needs_reconciliation",
            runStatus: "interrupted",
            review: { runId: "run", attemptId: "attempt", decision: "needs_work" },
          }),
        ],
      },
      batchOpen: true,
      expected: "check",
    },
    {
      name: "decided + failed (accepted)",
      plan: {
        tasks: [{ id: "task" }],
        approvals: [
          attempt({
            status: "needs_reconciliation",
            runStatus: "failed",
            review: { runId: "run", attemptId: "attempt", decision: "accepted" },
          }),
        ],
      },
      batchOpen: false,
      expected: "check",
    },
    {
      name: "needs_work completed (actionable)",
      plan: {
        tasks: [{ id: "task" }],
        approvals: [
          attempt({
            review: { runId: "run", attemptId: "attempt", decision: "needs_work" },
          }),
        ],
      },
      batchOpen: false,
      expected: "revise",
    },
    {
      name: "needs_work completed + batchOpen",
      plan: {
        tasks: [{ id: "task" }],
        approvals: [
          attempt({
            review: { runId: "run", attemptId: "attempt", decision: "needs_work" },
          }),
        ],
      },
      batchOpen: true,
      expected: null,
    },
    {
      name: "needs_work completed + follow-up",
      plan: {
        tasks: [{ id: "task" }, { id: "task.a", followUp: { of: { taskId: "task" } } }],
        approvals: [
          attempt({
            review: { runId: "run", attemptId: "attempt", decision: "needs_work" },
          }),
        ],
      },
      batchOpen: false,
      expected: null,
    },
    {
      name: "needs_work completed + resolved",
      plan: {
        tasks: [{ id: "task" }],
        approvals: [
          attempt({
            review: { runId: "run", attemptId: "attempt", decision: "needs_work" },
          }),
        ],
        resolvedTaskIds: ["task"],
      },
      batchOpen: false,
      expected: null,
    },
    {
      name: "accepted completed",
      plan: {
        tasks: [{ id: "task" }],
        approvals: [
          attempt({
            review: { runId: "run", attemptId: "attempt", decision: "accepted" },
          }),
        ],
      },
      batchOpen: false,
      expected: null,
    },
  ];

  for (const row of cases) {
    assert.strictEqual(
      plannedDecidedAction(row.plan, "task", row.batchOpen),
      row.expected,
      row.name,
    );
  }
});

it("covers Q2 transition rows for plannedTaskAttention and plannedDecidedAction", () => {
  const of = {
    taskId: "A",
    revision: 1,
    approvalId: "approval-A",
    runId: "run-A",
    attemptId: "attempt-A",
  };
  const carriedA = {
    taskId: "A",
    revision: 1,
    approvalId: "approval-A",
    runId: "run-A",
    attemptId: "attempt-A",
    state: "accepted" as const,
  };

  // A in remaining as needs_work: no approve for A; other unapproved task C still asked.
  assert.deepEqual(
    plannedTaskAttention(threadId, {
      revision: 2,
      tasks: [{ id: "A" }, { id: "C" }],
      approvals: [],
      transition: { carried: [], remaining: [{ taskId: "A", why: "needs_work" }] },
    }).map(({ kind, taskId, count }) => [kind, taskId, count]),
    [["approve", "C", 1]],
  );

  // Same input with why: "changed" (revised J07 shape): approve A.
  assert.deepEqual(
    plannedTaskAttention(threadId, {
      revision: 2,
      tasks: [{ id: "A" }, { id: "C" }],
      approvals: [],
      transition: { carried: [], remaining: [{ taskId: "A", why: "changed" }] },
    }).map(({ kind, taskId, count }) => [kind, taskId, count]),
    [["approve", "A", 2]],
  );

  // Same input with remaining omitted: approve A, as before Q2.
  assert.deepEqual(
    plannedTaskAttention(threadId, {
      revision: 2,
      tasks: [{ id: "A" }],
      approvals: [],
      transition: { carried: [] },
    }).map(({ kind, taskId, count }) => [kind, taskId, count]),
    [["approve", "A", 1]],
  );

  // A in carried (accepted): unchanged (no approve for A).
  assert.deepEqual(
    plannedTaskAttention(threadId, {
      revision: 2,
      tasks: [{ id: "A" }],
      approvals: [],
      transition: { carried: [carriedA], remaining: [] },
    }),
    [],
  );

  // A with follow-up A.1: approve A.1, not A.
  assert.deepEqual(
    plannedTaskAttention(threadId, {
      revision: 2,
      tasks: [{ id: "A" }, { id: "A.1", followUp: { of } }],
      approvals: [],
      transition: {
        carried: [],
        remaining: [
          { taskId: "A", why: "needs_work" },
          { taskId: "A.1", why: "follow_up" },
        ],
      },
    }).map(({ kind, taskId, count }) => [kind, taskId, count]),
    [["approve", "A.1", 1]],
  );

  // Resolved A: no approve for A.
  assert.deepEqual(
    plannedTaskAttention(threadId, {
      revision: 2,
      tasks: [{ id: "A" }],
      approvals: [],
      transition: { carried: [], remaining: [] },
      resolvedTaskIds: ["A"],
    }),
    [],
  );

  // Carried Needs-work A has no latest-revision attempt, so plannedDecidedAction returns null.
  assert.isNull(
    plannedDecidedAction(
      {
        tasks: [{ id: "A" }],
        approvals: [],
      },
      "A",
      false,
    ),
  );
});
