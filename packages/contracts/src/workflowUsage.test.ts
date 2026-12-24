import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { plannedTaskReferencePrompt } from "./plannedTasks.ts";
import { buildWorkflowUsage, summarizeUsage, UsageRequestRecord } from "./workflowUsage.ts";

const record = (overrides: Partial<UsageRequestRecord>): UsageRequestRecord => ({
  id: "r",
  kind: "implementation",
  origin: "application",
  operation: "native_turn",
  threadId: "thread:a",
  projectId: "project:a",
  taskId: "A",
  revision: 1,
  approvalId: "harness-task:a",
  runId: "run",
  attemptId: "attempt",
  provider: "codex",
  model: "gpt",
  outcome: "completed",
  result: "succeeded",
  usageStatus: "complete",
  requestedAt: "2026-11-27T09:59:59.000Z",
  startedAt: "2026-11-27T10:00:00.000Z",
  completedAt: "2026-11-27T10:00:02.500Z",
  queueMs: 1000,
  executionMs: 2500,
  inputTokens: 100,
  cachedInputTokens: 40,
  cacheWriteTokens: 5,
  outputTokens: 10,
  reasoningTokens: 3,
  internalTurns: 2,
  otherInputTokens: null,
  otherOutputTokens: null,
  delivery: null,
  serverSteers: 0,
  ...overrides,
});

describe("summarizeUsage", () => {
  it("sums reported counters and keeps unknown separate from zero", () => {
    const totals = summarizeUsage([
      record({ id: "1" }),
      record({ id: "2", inputTokens: null, outputTokens: 0, usageStatus: "partial" }),
      record({ id: "3", usageStatus: "unavailable", inputTokens: null, outputTokens: null }),
    ]);
    expect(totals.requests).toBe(3);
    expect(totals.inputTokens).toEqual({ total: 100, reported: 1, missing: 2 });
    expect(totals.outputTokens).toEqual({ total: 10, reported: 2, missing: 1 });
    expect(totals.status).toEqual({ complete: 1, partial: 1, unavailable: 1, pending: 0 });
    expect(totals.results).toEqual({ succeeded: 3, failed: 0, interrupted: 0, pending: 0 });
    expect(totals.executionMs).toEqual({ total: 7500, reported: 3, missing: 0 });
    expect(totals.queueMs).toEqual({ total: 3000, reported: 3, missing: 0 });
  });

  it("reports nothing as known when no request reported a counter", () => {
    expect(summarizeUsage([record({ cacheWriteTokens: null })]).cacheWriteTokens).toEqual({
      total: null,
      reported: 0,
      missing: 1,
    });
    expect(summarizeUsage([]).inputTokens).toEqual({ total: null, reported: 0, missing: 0 });
  });

  it("never counts a pending request's partial counters", () => {
    const totals = summarizeUsage([
      record({
        usageStatus: "pending",
        result: "pending",
        completedAt: null,
        executionMs: null,
        serverSteers: 1,
      }),
    ]);
    expect(totals.results.pending).toBe(1);
    expect(totals.serverSteers).toBe(1);
    expect(totals.inputTokens).toEqual({ total: null, reported: 0, missing: 1 });
    expect(totals.executionMs).toEqual({ total: null, reported: 0, missing: 1 });
    expect(totals.status.pending).toBe(1);
  });
});

describe("origins", () => {
  it("counts only application requests as requests", () => {
    const totals = summarizeUsage([
      record({ id: "1" }),
      record({ id: "2", origin: "providerNative" }),
      record({ id: "3", origin: "localControl" }),
    ]);
    expect(totals.requests).toBe(1);
    expect(totals.providerNativeTurns).toBe(1);
    expect(totals.localControlCommands).toBe(1);
  });
});

describe("cache lifetime and decision time of a request", () => {
  const decode = Schema.decodeUnknownSync(UsageRequestRecord);
  const facts = {
    cacheTtlMs: 300_000,
    cacheExpiresAt: "2026-11-27T10:05:00.000Z",
    decidedAt: "2026-11-27T10:07:00.000Z",
  };

  it("keeps them as a server reported them, including not reported", () => {
    expect(decode({ ...record({}), ...facts })).toMatchObject(facts);
    const unreported = { cacheTtlMs: null, cacheExpiresAt: null, decidedAt: null };
    expect(decode({ ...record({}), ...unreported })).toMatchObject(unreported);
  });

  it("reads a record written without them and never fills them in", () => {
    const decoded = decode(record({}));
    for (const key of Object.keys(facts)) expect(decoded).not.toHaveProperty(key);
  });
});

describe("buildWorkflowUsage", () => {
  it("measures wall clock from the first request to the last settled one", () => {
    const usage = buildWorkflowUsage({
      scope: { kind: "unattributed" },
      environmentId: "environment:a",
      generatedAt: "2026-11-27T11:00:00.000Z",
      threads: [],
      tasks: [],
      records: [
        record({ id: "1", kind: "helper", threadId: null, projectId: null }),
        record({ id: "2", kind: "helper", completedAt: "2026-11-27T10:00:09.000Z" }),
      ],
    });
    expect(usage.version).toBe(3);
    expect(usage.wallClockMs).toBe(10_000);
    expect(usage.unattributedHelpers).toBe(1);
    expect(usage.byKind.helper.requests).toBe(2);
  });
});

describe("plannedTaskReferencePrompt", () => {
  it("names the revision and the task that carried the full plan", () => {
    const text = plannedTaskReferencePrompt({
      revision: 3,
      taskId: "B",
      instructions: "Do B.",
      deliveredWithTaskId: "A",
    });
    expect(text).toContain("Plan revision 3 is unchanged.");
    expect(text).toContain("with task A.");
    expect(text.endsWith("Task B\nDo B.")).toBe(true);
  });
});
