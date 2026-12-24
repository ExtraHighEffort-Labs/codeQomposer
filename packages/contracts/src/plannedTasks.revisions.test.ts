import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  PlannedTaskRequest,
  PlannedTaskSnapshot,
  TaskReviewAssessment,
  findingCategory,
  followUpHolder,
  plannedTaskAttention,
  plannedTaskWork,
  resolvedByFollowUp,
  revisionTransition,
  sameTaskContent,
  taskReviewOutputSchema,
  type EarlierTaskAttempt,
} from "./plannedTasks.ts";

const task = (id: string, instructions = `Do ${id}`, extra: object = {}) => ({
  id,
  instructions,
  ...extra,
});
const attempt = (
  taskId: string,
  revision: number,
  decision: "accepted" | "needs_work" | null,
  runStatus: string | null = "completed",
): EarlierTaskAttempt => ({
  taskId,
  revision,
  approvalId: `approval-${taskId}-${revision}`,
  runId: `run-${taskId}-${revision}`,
  attemptId: `attempt-${taskId}-${revision}`,
  runStatus,
  decision,
});
const check = { id: "c1", kind: "command", text: "npm test", timeoutSeconds: 60 } as const;

it("keeps unchanged completed work and lists what still needs a fresh approval", () => {
  const first = [
    task("a"),
    task("b"),
    task("c"),
    task("d"),
    task("e"),
    task("h", "Old text"),
    task("k", "Checked", { checks: [check] }),
  ];
  const latest = [
    task("a"),
    task("b"),
    task("c"),
    task("d"),
    task("e"),
    task("f"),
    task("h", "New text"),
    task("k", "Checked", { checks: [{ ...check, text: "npm run test" }] }),
    task("g", "Follow up", {
      followUp: {
        kind: "fix",
        of: { taskId: "a", revision: 1, approvalId: "x", runId: "r", attemptId: "t" },
      },
    }),
  ];
  const transition = revisionTransition({
    revision: 2,
    tasks: latest,
    attempted: new Set(),
    earlier: [
      attempt("a", 1, "accepted"),
      attempt("b", 1, null),
      attempt("c", 1, "needs_work"),
      attempt("d", 1, null, "failed"),
      attempt("e", 1, null, "running"),
      attempt("h", 1, "accepted"),
      attempt("k", 1, "accepted"),
    ],
    tasksOf: () => first,
    batch: null,
  });
  assert.deepStrictEqual(
    transition?.carried.map((c) => [c.taskId, c.revision, c.state]),
    [
      ["a", 1, "accepted"],
      ["b", 1, "needs_review"],
      ["e", 1, "running"],
    ],
  );
  assert.deepStrictEqual(
    transition?.remaining.map((r) => [r.taskId, r.why]),
    [
      ["c", "needs_work"],
      ["d", "not_finished"],
      ["f", "new"],
      ["h", "changed"],
      // A check whose terms changed is a changed task: nothing approved is reused for it.
      ["k", "changed"],
      ["g", "follow_up"],
    ],
  );
  assert.isNull(transition?.batch);
});

it("names the older revision's open batch and ignores one on the current revision", () => {
  const batch = (revision: number) =>
    ({
      id: "batch-1",
      revision,
      state: "paused",
      reason: "Stopped.",
      claimed: 1,
      settings: {} as never,
      items: [
        { taskId: "a", approvalId: "x" },
        { taskId: "b", approvalId: "y" },
      ],
    }) as never;
  const base = {
    revision: 2,
    tasks: [task("a"), task("b")],
    attempted: new Set<string>(),
    earlier: [attempt("a", 1, "accepted")],
    tasksOf: () => [task("a"), task("b")],
  };
  const stale = revisionTransition({ ...base, batch: batch(1) });
  assert.deepStrictEqual(stale?.batch, {
    id: "batch-1",
    revision: 1,
    state: "paused",
    reason: "Stopped.",
    claimed: 1,
    total: 2,
  });
  assert.isNull(revisionTransition({ ...base, batch: batch(2) })?.batch);
  // Nothing earlier and nothing open: there is no transition to offer.
  assert.isUndefined(revisionTransition({ ...base, earlier: [], batch: null }));
});

it("tasks with an attempt in the latest revision stand on their own", () => {
  const transition = revisionTransition({
    revision: 2,
    tasks: [task("a"), task("b")],
    attempted: new Set(["a"]),
    earlier: [attempt("a", 1, "accepted")],
    tasksOf: () => [task("a"), task("b")],
    batch: null,
  });
  assert.deepStrictEqual(transition?.carried, []);
  assert.deepStrictEqual(
    transition?.remaining.map((r) => r.taskId),
    ["b"],
  );
});

it("a Needs work task is resolved only when every linked follow-up is accepted", () => {
  const link = (kind: "fix" | "verification", of: string) => ({
    kind,
    of: { taskId: of, revision: 1, approvalId: "x", runId: "r", attemptId: "t" },
  });
  const tasks = [
    task("origin"),
    task("fix", "Fix", { followUp: link("fix", "origin") }),
    task("verify", "Verify", { followUp: link("verification", "origin") }),
    task("alone"),
  ];
  const standing = (m: Record<string, "accepted" | "needs_work">) => (id: string) =>
    m[id] ?? "other";
  assert.deepStrictEqual(
    resolvedByFollowUp(tasks, standing({ origin: "needs_work", fix: "accepted" })),
    [],
  );
  assert.deepStrictEqual(
    resolvedByFollowUp(
      tasks,
      standing({ origin: "needs_work", fix: "accepted", verify: "accepted" }),
    ),
    ["origin"],
  );
  // Review items add to that: each must be cited or dismissed, and covering them all does not
  // stand in for a follow-up still waiting.
  const item = (index: number, dismissed = false) => ({
    reviewId: "review-1",
    kind: "finding" as const,
    index,
    dismissed,
  });
  const citing = [
    tasks[0]!,
    task("fix", "Fix", {
      followUp: {
        ...link("fix", "origin"),
        review: { id: "review-1", findings: [0], unverified: [] },
      },
    }),
    task("verify", "Verify", { followUp: link("verification", "origin") }),
  ];
  const all = standing({ origin: "needs_work", fix: "accepted", verify: "accepted" });
  assert.deepStrictEqual(
    resolvedByFollowUp(citing, all, () => [item(0), item(1)]),
    [],
  );
  assert.deepStrictEqual(
    resolvedByFollowUp(citing, all, () => [item(0), item(1, true)]),
    ["origin"],
  );
  assert.deepStrictEqual(
    resolvedByFollowUp(citing, standing({ origin: "needs_work", fix: "accepted" }), () => [
      item(0),
    ]),
    [],
  );
  // No follow-up, no resolution. An accepted task is not Needs work.
  assert.deepStrictEqual(resolvedByFollowUp(tasks, standing({ alone: "needs_work" })), []);
  assert.deepStrictEqual(
    resolvedByFollowUp(tasks, standing({ origin: "accepted", fix: "accepted" })),
    [],
  );
  // A follow-up that needed work itself is answered by its own follow-up first.
  const chain = [...tasks, task("fix2", "Fix again", { followUp: link("fix", "fix") })];
  assert.deepStrictEqual(
    resolvedByFollowUp(
      chain,
      standing({ origin: "needs_work", fix: "needs_work", fix2: "accepted", verify: "accepted" }),
    ).toSorted(),
    ["fix", "origin"],
  );
});

it("a chain of four corrections resolves as one, or names the correction that left something", () => {
  const ids = ["a", "a1", "a2", "a3", "a4"];
  // Each correction cites finding 0 of the one before it, and finding 1 unless `skipped` says not.
  const chain = (skipped: string | null) =>
    ids.map((id, index) => {
      const of = ids[index - 1];
      const followUp = of && {
        kind: "fix",
        of: { taskId: of, revision: 1, approvalId: "x", runId: "r", attemptId: "t" },
        review: { id: `review-${of}`, findings: of === skipped ? [0] : [0, 1], unverified: [] },
      };
      return task(id, `Do ${id}`, followUp ? { followUp } : {});
    });
  const outcome = (id: string) => (id === "a4" ? "accepted" : "needs_work");
  const items = (dismissed: boolean) => (id: string) =>
    [0, 1].map((index) => ({
      reviewId: `review-${id}`,
      kind: "finding" as const,
      index,
      dismissed: dismissed && index === 1,
    }));
  assert.deepStrictEqual(resolvedByFollowUp(chain(null), outcome, items(false)).toSorted(), [
    "a",
    "a1",
    "a2",
    "a3",
  ]);
  // The item a2 left holds a2 and everything it answers; a3 is settled.
  assert.deepStrictEqual(resolvedByFollowUp(chain("a2"), outcome, items(false)), ["a3"]);
  assert.deepStrictEqual(followUpHolder(chain("a2"), outcome, items(false), "a"), {
    taskId: "a2",
    outstanding: 1,
  });
  assert.strictEqual(resolvedByFollowUp(chain("a2"), outcome, items(true)).length, 4);
  // A correction nothing accepted yet is the one to act on, with its own open items.
  assert.deepStrictEqual(
    followUpHolder(chain(null).slice(0, 4), () => "needs_work", items(false), "a"),
    { taskId: "a3", outstanding: 2 },
  );
});

it("attention does not ask again for what an earlier revision answered", () => {
  const plan = {
    revision: 2,
    tasks: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
    approvals: [],
    transition: {
      carried: [
        {
          taskId: "a",
          revision: 1,
          approvalId: "ap-a",
          runId: "run-a",
          attemptId: "at-a",
          state: "accepted" as const,
        },
        {
          taskId: "b",
          revision: 1,
          approvalId: "ap-b",
          runId: "run-b",
          attemptId: "at-b",
          state: "needs_review" as const,
        },
      ],
    },
    resolvedTaskIds: ["c"],
  };
  const items = plannedTaskAttention("thread-1" as never, plan);
  assert.deepStrictEqual(
    items.map((i) => [i.kind, i.taskId, i.revision, i.count]),
    [
      ["approve", "d", 2, 1],
      ["review", "b", 1, 1],
    ],
  );
  assert.deepStrictEqual(plannedTaskWork("thread-1" as never, plan), []);
});

it("attention never offers to approve a task its corrective task answers, and shows it once that is accepted", () => {
  const of = {
    taskId: "filter",
    revision: 1,
    approvalId: "ap-filter",
    runId: "run-f",
    attemptId: "at-f",
  };
  const finished = (taskId: string, decision: "accepted" | null) => ({
    id: `ap-${taskId}-2`,
    taskId,
    status: "completed",
    runId: `run-${taskId}`,
    runStatus: "completed",
    submitted: { runId: `run-${taskId}`, attemptId: `at-${taskId}` },
    review: decision ? { runId: `run-${taskId}`, attemptId: `at-${taskId}`, decision } : null,
  });
  const plan = (fix: ReturnType<typeof finished> | null) => ({
    revision: 2,
    tasks: [{ id: "filter" }, { id: "filter-fix", followUp: { of } }, { id: "storage" }],
    approvals: fix ? [fix] : [],
  });
  const shown = (items: ReturnType<typeof plannedTaskAttention>) =>
    items.map((i) => [i.kind, i.taskId, i.revision, i.approvalId, i.reviewFindings]);
  // Dispatched, running or waiting for its decision: the original waits on it, never "approve".
  assert.deepStrictEqual(shown(plannedTaskAttention("thread-1" as never, plan(null))), [
    ["approve", "filter-fix", 2, null, undefined],
  ]);
  assert.deepStrictEqual(
    shown(plannedTaskAttention("thread-1" as never, plan(finished("filter-fix", null)))),
    [
      ["approve", "storage", 2, null, undefined],
      ["review", "filter-fix", 2, "ap-filter-fix-2", undefined],
    ],
  );
  // Accepted, with findings left: the original's own result waits for the person.
  assert.deepStrictEqual(
    shown(plannedTaskAttention("thread-1" as never, plan(finished("filter-fix", "accepted")))),
    [
      ["approve", "storage", 2, null, undefined],
      ["review", "filter", 1, "ap-filter", true],
    ],
  );
  // Resolved: nothing more is asked of it.
  assert.deepStrictEqual(
    shown(
      plannedTaskAttention("thread-1" as never, {
        ...plan(finished("filter-fix", "accepted")),
        resolvedTaskIds: ["filter"],
      }),
    ),
    [["approve", "storage", 2, null, undefined]],
  );
});

it("a plan with follow-ups and categorized findings still opens in the build before this change", () => {
  // The task and finding shapes as ca9a227aff decodes them: unknown fields are ignored.
  const Before = Schema.Struct({
    id: Schema.String,
    instructions: Schema.String,
    revises: Schema.optionalKey(Schema.Struct({ revision: Schema.Number })),
  });
  const Finding = Schema.Struct({
    observation: Schema.String,
    references: Schema.Array(Schema.String),
  });
  const decodeTask = Schema.decodeUnknownSync(Before);
  const decodeFinding = Schema.decodeUnknownSync(Finding);
  const followUp = {
    kind: "verification",
    of: { taskId: "a", revision: 1, approvalId: "x", runId: "r", attemptId: "t" },
    review: { id: "review-1", findings: [0], unverified: [] },
    checks: [0],
  };
  assert.deepStrictEqual(decodeTask({ ...task("a2"), followUp }), task("a2"));
  assert.deepStrictEqual(
    decodeFinding({ observation: "Not shown.", references: ["C1"], category: "verification_gap" }),
    { observation: "Not shown.", references: ["C1"] },
  );
});

const decodeAssessment = Schema.decodeUnknownEffect(TaskReviewAssessment);
const decodeRequest = Schema.decodeUnknownSync(PlannedTaskRequest);
const isTasks = Schema.is(PlannedTaskSnapshot.fields.tasks);
const decodeRequested = Schema.decodeUnknownEffect(taskReviewOutputSchema(["R1"]));

it.effect("the current schema reads findings and snapshots saved before categories", () =>
  Effect.gen(function* () {
    const assessment = yield* decodeAssessment({
      findings: [
        { observation: "Old finding.", references: ["R1"] },
        { observation: "New finding.", references: ["C1"], category: "verification_gap" },
      ],
      unverified: [],
    });
    assert.deepStrictEqual(assessment.findings.map(findingCategory), [
      "defect",
      "verification_gap",
    ]);
    // The reviewer is asked for a category on every finding.
    const rejected = yield* Effect.exit(
      decodeRequested({
        findings: [{ observation: "No category.", references: ["R1"] }],
        unverified: [],
      }),
    );
    assert.strictEqual(rejected._tag, "Failure");
    // Requests of the new operations name what they act on.
    const operation = decodeRequest({
      operation: "transitionRevision",
      threadId: "thread-1",
      batchId: null,
      revision: 2,
    });
    assert.strictEqual(operation.operation, "transitionRevision");
    assert.isTrue(
      isTasks([
        { id: "a", instructions: "Do a" },
        { id: "b", instructions: "Do b" },
      ]),
    );
  }),
);

it("two tasks are the same work only when instructions and every check term match", () => {
  assert.isTrue(sameTaskContent(task("a"), task("a")));
  assert.isFalse(sameTaskContent(task("a"), task("a", "Other")));
  assert.isFalse(
    sameTaskContent(task("a", "x", { checks: [check] }), task("a", "x", { checks: [] })),
  );
  assert.isFalse(
    sameTaskContent(
      task("a", "x", { checks: [check] }),
      task("a", "x", { checks: [{ ...check, timeoutSeconds: 30 }] }),
    ),
  );
});
