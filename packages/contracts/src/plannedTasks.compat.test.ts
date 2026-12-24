import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { NonNegativeInt, PositiveInt } from "./baseSchemas.ts";
import {
  BatchAllowance,
  CompletionEvidence,
  HOST_BATCH_CONTROLLER,
  PlannedBatch,
  PlannedBatchAttentionItem,
  PlannedTaskRequest,
  PlannedTaskSettings,
  PlannedTaskSnapshot,
  RESTARTED_BATCH_REASON,
} from "./plannedTasks.ts";

// The evidence schema of the build before check identities (ca9a227aff), frozen. A rollback to that
// build decodes whatever this build stored, so every field added since must be ignorable by it.
const PreviousCompletionEvidence = Schema.Struct({
  sequence: PositiveInt,
  index: NonNegativeInt,
  runId: Schema.String,
  attemptId: Schema.String,
  checkpointId: Schema.NullOr(Schema.String),
  check: Schema.Struct({
    id: Schema.String,
    kind: Schema.Literals(["command", "manual"]),
    text: Schema.String,
    timeoutSeconds: PositiveInt,
  }),
  cwd: Schema.String,
  actor: Schema.String,
  status: Schema.Literals([
    "running",
    "passed",
    "failed",
    "interrupted",
    "workspace_changed",
    "not_run",
  ]),
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Number),
  output: Schema.String,
  truncated: Schema.Boolean,
  tree: Schema.NullOr(Schema.String),
  before: Schema.String,
  after: Schema.String,
});

const decodeEvidence = Schema.decodeUnknownSync(CompletionEvidence);
const encodeEvidence = Schema.encodeUnknownSync(Schema.fromJsonString(CompletionEvidence));
const decodePrevious = Schema.decodeUnknownSync(Schema.fromJsonString(PreviousCompletionEvidence));

it("keeps check evidence readable by the previous build", () => {
  const evidence = decodeEvidence({
    sequence: 1,
    index: 0,
    runId: "run",
    attemptId: "attempt",
    checkpointId: "checkpoint",
    check: { id: "build", kind: "command", text: "npm.cmd run build", timeoutSeconds: 60 },
    cwd: "C:\\scratch",
    actor: "automatic",
    status: "workspace_changed",
    startedAt: "2026-12-01T00:00:00.000Z",
    finishedAt: "2026-12-01T00:00:01.000Z",
    exitCode: null,
    output: "",
    truncated: false,
    tree: "abc",
    before: "Changed",
    after: "Unverified",
    identity: { kind: "snapshot", id: "abc", rules: { source: "default", digest: "d" }, files: 3 },
    baseline: "current",
    attemptIdentity: null,
    reason: { code: "workspace_changed", detail: "1 changed: app.js" },
    next: { action: "install_dependencies", command: "npm.cmd install", cwd: "C:\\scratch" },
    related: [{ itemId: "item", input: "npm.cmd run build", exitCode: 0, why: "Not counted." }],
  });
  const stored = encodeEvidence(evidence);
  const previous = decodePrevious(stored);
  assert.strictEqual(previous.status, "workspace_changed");
  assert.strictEqual(previous.check.text, "npm.cmd run build");
});

// The build before background batches (538029ab7c): its start request, frozen, and its batch,
// attention and snapshot schemas, which are this build's without the keys background batches added.
const PreviousStartBatch = Schema.Struct({
  operation: Schema.Literal("startBatch"),
  confirmedCheckDirectory: Schema.optionalKey(Schema.String),
  threadId: Schema.String,
  batchId: Schema.String,
  controller: Schema.String,
  revision: PositiveInt,
  settings: PlannedTaskSettings,
  taskIds: Schema.Array(Schema.String),
  allowance: Schema.optionalKey(BatchAllowance),
});
const PreviousBatch = PlannedBatch.mapFields(Struct.omit(["background"]));
const PreviousBatchAttention = PlannedBatchAttentionItem.mapFields(Struct.omit(["background"]));
const PreviousSnapshot = PlannedTaskSnapshot.mapFields((fields) => ({
  ...Struct.omit(fields, ["supportsBackgroundBatches"]),
  batch: Schema.optionalKey(Schema.NullOr(PreviousBatch)),
}));
const decodePreviousStart = Schema.decodeUnknownSync(PreviousStartBatch);
const decodePreviousBatch = Schema.decodeUnknownSync(PreviousBatch);
const decodePreviousAttention = Schema.decodeUnknownSync(PreviousBatchAttention);
const decodePreviousSnapshot = Schema.decodeUnknownSync(PreviousSnapshot);
const decodeRequest = Schema.decodeUnknownSync(PlannedTaskRequest);
const decodeBatch = Schema.decodeUnknownSync(PlannedBatch);
const decodeAttention = Schema.decodeSync(PlannedBatchAttentionItem);
const decodeSnapshot = Schema.decodeUnknownSync(PlannedTaskSnapshot);

const settings = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "C:\\scratch",
  projectId: "project:compat",
  branch: null,
  worktreePath: null,
  modelSelection: { instanceId: "codex", model: "test-model" },
};
const startRequest = {
  operation: "startBatch",
  confirmedCheckDirectory: "C:\\scratch",
  threadId: "thread:compat",
  batchId: "batch:compat",
  controller: "window:compat",
  revision: 1,
  settings,
  taskIds: ["A", "B"],
  allowance: { requestLimit: 2, quotaPercent: null },
};
const batch = {
  id: "batch:compat",
  revision: 1,
  state: "running",
  reason: null,
  claimed: 1,
  settings,
  items: [
    { taskId: "A", approvalId: "harness-task:a" },
    { taskId: "B", approvalId: "harness-task:b" },
  ],
};
const attention = {
  threadId: "thread:compat",
  batchId: "batch:compat",
  revision: 1,
  latestRevision: 1,
  claimed: 1,
  total: 2,
  reason: RESTARTED_BATCH_REASON,
};
const snapshot = {
  revision: 1,
  plan: "Ship the archive filter.",
  tasks: [
    { id: "A", instructions: "Add the filter model." },
    { id: "B", instructions: "Show the filter." },
  ],
  approvals: [],
};

it("an older build reads what a background batch sends, without the new keys", () => {
  const request = decodePreviousStart({ ...startRequest, background: true });
  assert.notProperty(request, "background");
  assert.strictEqual(request.controller, "window:compat");
  const previousBatch = decodePreviousBatch({ ...batch, background: true });
  assert.notProperty(previousBatch, "background");
  assert.strictEqual(previousBatch.claimed, 1);
  assert.notProperty(decodePreviousAttention({ ...attention, background: true }), "background");
  const plan = decodePreviousSnapshot({
    ...snapshot,
    supportsBackgroundBatches: true,
    batch: { ...batch, background: true },
  });
  assert.notProperty(plan, "supportsBackgroundBatches");
  assert.notProperty(plan.batch, "background");
});

it("this build reads what an older build sends, with no background key", () => {
  const request = decodeRequest(startRequest);
  assert.strictEqual(request.operation, "startBatch");
  assert.notProperty(request, "background");
  const workflow = decodeRequest({
    ...startRequest,
    operation: "startWorkflow",
    reviewer: settings.modelSelection,
  });
  assert.notProperty(workflow, "background");
  assert.notProperty(decodeBatch(batch), "background");
  assert.notProperty(decodeAttention(attention), "background");
  const plan = decodeSnapshot({ ...snapshot, batch });
  assert.notProperty(plan, "supportsBackgroundBatches");
  assert.notProperty(plan.batch, "background");
  // A background start keeps its key, which only `true` opts into.
  assert.propertyVal(decodeRequest({ ...startRequest, background: true }), "background", true);
});

it("this build reads an older client's approval as sent, and the settings shown when a client sends them", () => {
  const approve = {
    operation: "approve",
    confirmedCheckDirectory: "C:\\scratch",
    allowExternalConnectors: false,
    modelSelection: settings.modelSelection,
    threadId: "thread:compat",
    revision: 1,
    taskId: "A",
  };
  assert.deepStrictEqual<unknown>(decodeRequest(approve), approve);
  const shown = { ...approve, expectedSettings: { ...settings, allowExternalConnectors: false } };
  assert.deepStrictEqual<unknown>(decodeRequest(shown), shown);
  assert.notProperty(decodeSnapshot(snapshot), "supportsExpectedSettings");
  assert.propertyVal(
    decodeSnapshot({ ...snapshot, supportsExpectedSettings: true }),
    "supportsExpectedSettings",
    true,
  );
});

it("no request can name the host's own controller", () => {
  for (const named of [HOST_BATCH_CONTROLLER, ` ${HOST_BATCH_CONTROLLER} `])
    for (const request of [
      { ...startRequest, controller: named, background: true },
      {
        operation: "advanceBatch",
        threadId: "thread:compat",
        batchId: "batch:compat",
        controller: named,
        claimed: 1,
      },
    ])
      assert.throws(() => decodeRequest(request), /a controller other than the host's/);
});
