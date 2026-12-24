import { assert, it } from "@effect/vitest";

import { attentionNeverStarted, plannedAttemptNeverStarted } from "./plannedTasks.ts";

it("reads never started only from an attempt that provably was not submitted", () => {
  const attempt = {
    id: "attempt",
    taskId: "task",
    status: "needs_reconciliation",
    runId: null,
    runStatus: null,
    submitted: null,
  };
  assert.isTrue(plannedAttemptNeverStarted(attempt));
  assert.isFalse(
    plannedAttemptNeverStarted({ ...attempt, submitted: { runId: "run", attemptId: "a" } }),
  );
  assert.isFalse(plannedAttemptNeverStarted({ ...attempt, status: "held" }));

  const item = { kind: "blocked", status: "needs_reconciliation", attemptId: null } as const;
  assert.isTrue(attentionNeverStarted(item));
  assert.isFalse(attentionNeverStarted({ ...item, attemptId: "a" }));
  // An older server sends no attemptId.
  assert.isFalse(attentionNeverStarted({ kind: "blocked", status: "needs_reconciliation" }));
});

it("treats needs_reconciliation with submitted null as never started across mapped statuses", () => {
  const base = {
    id: "attempt",
    taskId: "task",
    runId: null as string | null,
    runStatus: null as string | null,
    submitted: null as { runId: string; attemptId: string } | null,
  };
  const submitted = { runId: "run-1", attemptId: "attempt-1" };

  // Server SQL maps earlier-boot approved, admitting, queued, and raw uncertain approvals to needs_reconciliation.
  // Recover-r2 / approved -> needs_reconciliation (no run).
  assert.isTrue(plannedAttemptNeverStarted({ ...base, status: "needs_reconciliation" }));
  // J04-dev / admitting or queued with a failed/interrupted/cancelled run -> needs_reconciliation.
  for (const runStatus of ["failed", "interrupted", "cancelled"]) {
    assert.isTrue(
      plannedAttemptNeverStarted({
        ...base,
        status: "needs_reconciliation",
        runId: "run-1",
        runStatus,
      }),
    );
  }
  // If runStatus itself carries needs_reconciliation when status falls through plannedAttemptStatus:
  assert.isTrue(
    plannedAttemptNeverStarted({
      ...base,
      status: "submitting",
      runId: "run-1",
      runStatus: "needs_reconciliation",
    }),
  );

  // Unmapped live statuses are not never-started reconciliation attempts.
  for (const status of ["approved", "admitting", "queued", "uncertain"]) {
    assert.isFalse(plannedAttemptNeverStarted({ ...base, status }));
  }

  // Once submitted is recorded, the attempt may have reached the agent (even on needs_reconciliation).
  assert.isFalse(
    plannedAttemptNeverStarted({ ...base, status: "needs_reconciliation", submitted }),
  );
  assert.isFalse(
    plannedAttemptNeverStarted({
      ...base,
      status: "needs_reconciliation",
      runId: "run-1",
      runStatus: "interrupted",
      submitted,
    }),
  );

  // Held, completed, and failed attempts are not never-started reconciliation attempts.
  assert.isFalse(plannedAttemptNeverStarted({ ...base, status: "held" }));
  assert.isFalse(
    plannedAttemptNeverStarted({
      ...base,
      status: "submitted",
      runId: "run-1",
      runStatus: "completed",
      submitted,
    }),
  );
  assert.isFalse(plannedAttemptNeverStarted({ ...base, status: "completed" }));
  assert.isFalse(
    plannedAttemptNeverStarted({
      ...base,
      status: "submitted",
      runId: "run-1",
      runStatus: "failed",
      submitted,
    }),
  );
  assert.isFalse(plannedAttemptNeverStarted({ ...base, status: "failed" }));
});

it("reads attentionNeverStarted only for blocked needs_reconciliation with strict null attemptId", () => {
  assert.isTrue(
    attentionNeverStarted({ kind: "blocked", status: "needs_reconciliation", attemptId: null }),
  );
  // Older servers omit attemptId.
  assert.isFalse(attentionNeverStarted({ kind: "blocked", status: "needs_reconciliation" }));
  assert.isFalse(
    attentionNeverStarted({
      kind: "blocked",
      status: "needs_reconciliation",
      attemptId: undefined,
    }),
  );
  // Submitted attempts set attemptId.
  assert.isFalse(
    attentionNeverStarted({
      kind: "blocked",
      status: "needs_reconciliation",
      attemptId: "attempt-1",
    }),
  );
  // Other kinds and statuses are never treated as never-started blocked items.
  assert.isFalse(
    attentionNeverStarted({ kind: "approve", status: "needs_reconciliation", attemptId: null }),
  );
  assert.isFalse(attentionNeverStarted({ kind: "approve", status: null, attemptId: null }));
  assert.isFalse(
    attentionNeverStarted({ kind: "review", status: "needs_reconciliation", attemptId: null }),
  );
  assert.isFalse(attentionNeverStarted({ kind: "review", status: "completed", attemptId: null }));
  for (const status of ["held", "failed", "interrupted", "cancelled", "completed", null]) {
    assert.isFalse(attentionNeverStarted({ kind: "blocked", status, attemptId: null }));
  }
});
