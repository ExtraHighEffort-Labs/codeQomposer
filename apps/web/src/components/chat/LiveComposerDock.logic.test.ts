import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  MessageId,
  NodeId,
  RunAttemptId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  makeStreamingTimelineFixture,
  makeThreadFixture,
  makeThreadProjectionFixture,
} from "../../test-fixtures";
import {
  commandSummary,
  dockDetails,
  LIVE_DOCK_LOG_LIMIT,
  liveDockActivity,
  liveDockLog,
  liveDockWork,
  stepSegments,
} from "./LiveComposerDock.logic";

const { threadId, runId, historyRunId, base, time } = makeStreamingTimelineFixture();
const shell = makeThreadFixture({ id: threadId });

const run: OrchestrationV2Run = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: shell.providerInstanceId,
  modelSelection: shell.modelSelection,
  providerThreadId: null,
  userMessageId: MessageId.make("live-user"),
  rootNodeId: NodeId.make("root"),
  activeAttemptId: null,
  status: "running",
  requestedAt: shell.source.createdAt,
  startedAt: shell.source.createdAt,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
};

function projectionOf(items: OrchestrationV2TurnItem[], overrides: Partial<ThreadStructure> = {}) {
  const projection = makeThreadProjectionFixture();
  return {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runs: [run],
    visibleTurnItems: items.map((item, position) => ({
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    })),
    ...overrides,
  };
}

type Command = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
type Extra = Partial<Omit<Command, "type" | "input">>;
const at = (second: number) => DateTime.makeUnsafe(time(second));
const command = (id: string, input: string, extra: Extra = {}): OrchestrationV2TurnItem => ({
  ...base(id, runId, 10),
  type: "command_execution",
  input,
  exitCode: 0,
  ...extra,
});
const read = (id: string, extra: Extra = {}): OrchestrationV2TurnItem => ({
  ...base(id, runId, 10),
  type: "dynamic_tool",
  toolName: "read_file",
  input: { path: `/home/me/${id}.env` },
  ...extra,
});
const running = { status: "running", completedAt: null } as const;

it.each([
  ["npm run lint", "npm run lint", true],
  ["bash -lc 'npm run lint 2>&1'", "npm run lint", true],
  ["cd apps/web && CI=1 pnpm exec vitest run src/a.test.ts", "pnpm exec vitest …", true],
  ["./node_modules/.bin/vitest run", "vitest …", true],
  ["npm run lint && npm test", "npm run lint …", true],
  // The exit code of these is not the check's.
  ["npm run lint 2>&1 | tail -20", "npm run lint …", false],
  ["npm run lint || true", "npm run lint …", false],
  ["npm run lint; echo done", "npm run lint …", false],
  ["git status", "git status", false],
  // Anything past the job can be a secret, also where it looks like a plain word.
  ["API_KEY=sk1 curl -H 'Authorization: Bearer sk1' https://shop.test", "curl …", false],
  ["aws configure set aws_secret_access_key sk1", "aws …", false],
  ["cargo login sk1", "cargo login …", false],
  ["git clone https://me:sk1@shop.test/repo", "git clone …", false],
  ["npm config set token sk1", "npm config …", false],
  ["sudo npm run deploy sk1", "npm …", false],
])("sums up %s", (input, text, decisive) => {
  expect(commandSummary(input)).toEqual({ text, decisive });
});

it("takes the last command from the run's own attempt", () => {
  const [first, second] = [RunAttemptId.make("first"), RunAttemptId.make("second")];
  const attempt = (id: typeof first, node: string) =>
    ({ id, runId, rootNodeId: NodeId.make(node) }) as ThreadStructure["attempts"][number];
  const projection = projectionOf(
    [
      command("current", "npm run lint", { nodeId: NodeId.make("b") }),
      command("retried", "npm test", { nodeId: NodeId.make("a") }),
      command("refused", "npm run build", { toolNonExecutionKind: "declined" }),
      command("setup", "Preparing workspace"),
      command("other-run", "npm run typecheck", { runId: historyRunId }),
    ],
    {
      runs: [{ ...run, activeAttemptId: second }],
      attempts: [attempt(first, "a"), attempt(second, "b")],
    },
  );
  const work = liveDockWork(projection, runId, "showAll");
  expect(work.command).toEqual({ text: "npm run lint", state: "passed", verified: true });
  expect(work.rows.map(({ item }) => item.id)).toEqual(["current"]);
  expect(liveDockWork(projection, historyRunId, "showAll")).toEqual({
    rows: [],
    command: null,
    stoppable: null,
  });
});

it("says a check passed only when its exit code proves it", () => {
  const last = (input: string, extra: Extra = {}) =>
    liveDockWork(projectionOf([command("last", input, extra)]), runId, "showAll").command;
  expect(last("npm run lint")).toMatchObject({ state: "passed", verified: true });
  expect(last("npm run lint | tail")).toMatchObject({ state: "passed", verified: false });
  expect(last("npm run lint", { exitCode: undefined })).toMatchObject({ verified: false });
  expect(last("npm run lint", { exitCode: 1 })).toMatchObject({ state: "failed", verified: false });
  expect(last("npm run lint", running)).toMatchObject({ state: "running", verified: false });
});

it("leaves out what Settings hides instead of showing an older command as the last", () => {
  const projection = projectionOf([
    command("failed", "npm test", { exitCode: 1 }),
    command("passed", "npm run lint"),
  ]);
  const ids = (visibility: "hideSuccessful" | "hideAll") =>
    liveDockWork(projection, runId, visibility).rows.map(({ item }) => item.id);
  expect(liveDockWork(projection, runId, "hideSuccessful").command).toBeNull();
  expect(ids("hideSuccessful")).toEqual(["failed"]);
  expect(ids("hideAll")).toEqual([]);
  const hidden = liveDockWork(projection, runId, "hideAll");
  expect(dockDetails(hidden.rows, null, 2)).toMatchObject({ checks: 0, failures: [] });
});

it("names what the newest item is doing until the next one starts", () => {
  const doing = (item: OrchestrationV2TurnItem, visibility: "showAll" | "hideAll" = "showAll") =>
    liveDockActivity(projectionOf([read("before"), item]), runId, visibility);
  expect(doing(command("lint", "npm run lint -- sk1", running))).toBe("Running npm run lint …");
  expect(doing(command("lint", "npm run lint -- sk1", running), "hideAll")).toBeNull();
  // The dock shows this one's result next to the title.
  expect(doing(command("lint", "npm run lint"))).toBeNull();
  expect(doing(read("now"))).toBe("Reading files");
  expect(doing(read("now", { status: "failed" }))).toBeNull();
});

it("logs like steps in a row as one line, without their paths", () => {
  const { rows } = liveDockWork(
    projectionOf([
      read("one", { startedAt: at(10), completedAt: at(11) }),
      read("two", { startedAt: at(10), completedAt: at(14) }),
      read("gone", { status: "failed" }),
      command("lint", "npm run lint -- sk1", { startedAt: at(20), completedAt: at(32) }),
      command("test", "npm test", { startedAt: at(32), completedAt: at(40) }),
      read("three", running),
    ]),
    runId,
    "showAll",
  );
  const log = liveDockLog(rows);
  expect(log.rows).toMatchObject([
    { id: "one", label: "Read 2 files", state: "passed", elapsedMs: 4_000 },
    { id: "gone", label: "Read 1 file", state: "failed" },
    { id: "lint", label: "Ran npm run lint …", state: "passed", elapsedMs: 12_000 },
    { id: "test", label: "Ran npm test", state: "passed", elapsedMs: 8_000 },
    { id: "three", label: "Reading files", state: "running", elapsedMs: null },
  ]);
  expect(log.earlier).toBe(0);
});

it("keeps a long log to its newest steps and counts the rest", () => {
  const items = Array.from({ length: LIVE_DOCK_LOG_LIMIT + 3 }, (_, index) =>
    command(`command-${index}`, "npm test"),
  );
  const log = liveDockLog(liveDockWork(projectionOf(items), runId, "showAll").rows);
  expect(log.earlier).toBe(3);
  expect(log.rows[0]?.id).toBe("command-3");
  const work = liveDockWork(
    projectionOf([command("first", "npm test", { exitCode: 1 }), ...items]),
    runId,
    "showAll",
  );
  const recent = dockDetails(work.rows, "activity", 2);
  expect(recent.failures.map((row) => row.item.id)).toEqual(["first"]);
  expect(recent.earlier).toBe(items.length - 1);
  expect(dockDetails(work.rows, "activity", work.rows.length).failures).toEqual([]);
});

it("orders finished actions by completion and keeps hidden failures reachable in Activity", () => {
  const edit = (id: string, second: number): OrchestrationV2TurnItem => ({
    ...base(id, runId, second),
    type: "file_change",
    fileName: "view.ts",
  });
  const { rows } = liveDockWork(
    projectionOf([
      command("late", "npm test", { completedAt: at(25) }),
      command("failed", "npm run lint", { exitCode: 1 }),
      command("unverified", "npm test | tail"),
      edit("first", 15),
      edit("second", 18),
      command("running", "vp test", running),
    ]),
    runId,
    "showAll",
  );
  const ids = (list: typeof rows) => list.map((row) => row.item.id);
  const recent = dockDetails(rows, "activity", 2);
  expect(ids(recent.visible)).toEqual(["second", "late", "running"]);
  expect(ids(recent.failures)).toEqual(["failed"]);
  expect(recent.earlier).toBe(3);
  const files = dockDetails(rows, "files", 100);
  expect(files.files).toBe(1);
  expect(ids(files.visible)).toEqual(["first", "second"]);
  expect(files.failures).toEqual([]);
  const checks = dockDetails(rows, "checks", 100);
  expect(checks).toMatchObject({ checks: 4, passed: 1, failedCheck: true, failures: [] });
  expect(ids(checks.visible)).toEqual(["late", "failed", "unverified", "running"]);
  expect(dockDetails(rows, null, 2).failures).toEqual([]);
  // The closed dock counts every failure, including those its open list would show as recent.
  expect(dockDetails(rows, "activity", rows.length)).toMatchObject({ failures: [], failed: 1 });
});

it("lists a first command while it still runs, and offers to stop it whatever Settings hides", () => {
  const projection = projectionOf([
    command("ended", "npm test", { cancellable: true }),
    command("sleep", "Start-Sleep 60", { ...running, cancellable: true }),
    command("locked", "git fetch", running),
  ]);
  const work = liveDockWork(projection, runId, "hideAll");
  expect(work.rows).toEqual([]);
  expect(work.stoppable?.item.id).toBe("sleep");

  const first = liveDockWork(
    projectionOf([command("sleep", "Start-Sleep 60", running)]),
    runId,
    "showAll",
  );
  const details = dockDetails(first.rows, "activity", 2);
  expect(details.visible.map((row) => row.item.id)).toEqual(["sleep"]);
  expect(details.earlier).toBe(0);
});

it("marks each step, and a long plan as one bar", () => {
  const marks = (...plan: Parameters<typeof stepSegments>) =>
    stepSegments(...plan).map(({ state, size }) => `${state}:${size}`);
  expect(marks(1, 3, true)).toEqual(["done:1", "now:1", "next:1"]);
  expect(marks(1, 3, false)).toEqual(["done:1", "next:1", "next:1"]);
  expect(marks(5, 20, true)).toEqual(["done:5", "now:1", "next:14"]);
  expect(marks(20, 20, false)).toEqual(["done:20"]);
});
