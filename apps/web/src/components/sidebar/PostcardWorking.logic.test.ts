import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  PlanId,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import {
  makeStreamingTimelineFixture,
  makeThreadFixture,
  makeThreadProjectionFixture,
} from "../../test-fixtures";
import {
  createHeldThreadAtom,
  runElapsed,
  workingActivity,
  workingStatus,
} from "./PostcardWorking.logic";

const { threadId, runId, historyRunId, base } = makeStreamingTimelineFixture();
const shell = makeThreadFixture({ id: threadId });

type Runtime = NonNullable<EnvironmentThreadShell["runtime"]>;

function thread(
  status: Runtime["status"],
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    ...shell,
    runtime: {
      status,
      activeRunId: status === "idle" ? null : runId,
      providerInstanceId: shell.providerInstanceId,
      providerName: null,
      lastError: null,
      updatedAt: shell.updatedAt,
    },
    ...overrides,
  };
}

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

function detail(...items: OrchestrationV2TurnItem[]) {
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
  };
}

const live = { ...base("live", runId, 9), status: "running" as const, completedAt: null };
const command = (input: string): OrchestrationV2TurnItem => ({
  ...live,
  type: "command_execution",
  input,
});

it("shows the plan step the agent is on and counts the finished ones", () => {
  const plan: OrchestrationV2TurnItem = {
    ...base("plan", runId, 8),
    type: "todo_list",
    planId: PlanId.make("plan"),
    steps: [
      { id: "1", text: "Read the old page", status: "completed" },
      { id: "2", text: "Build the **spring** `collection`\npage", status: "running" },
      { id: "3", text: "Check it on a phone", status: "pending" },
    ],
  };
  expect(workingActivity(thread("running"), detail(plan, command("git status")))).toEqual({
    label: "Build the spring collection page",
    completed: 1,
    total: 3,
  });
});

it.each<[string, OrchestrationV2TurnItem]>([
  ["Running curl", command("API_KEY=sk-1 curl -H 'Authorization: Bearer sk-2' https://shop.test")],
  ["Running checks", command("pnpm test -- src/checkout.test.ts")],
  ["Editing files", { ...live, type: "file_change", fileName: "/home/me/.env" }],
  ["Searching the web", { ...live, type: "web_search", patterns: ["acme merger"] }],
  ["Reading files", { ...live, type: "dynamic_tool", toolName: "read_file", input: "/home/me" }],
  ["Thinking", { ...live, type: "reasoning", text: "The password is", streaming: true }],
  [
    "Writing a reply",
    {
      ...live,
      type: "assistant_message",
      messageId: MessageId.make("reply"),
      text: "The password is",
      streaming: true,
    },
  ],
])("names the kind of step without what it holds: %s", (label, item) => {
  expect(workingActivity(thread("running"), detail(item))).toEqual({
    label,
    completed: 0,
    total: 0,
  });
});

it("keeps a finished step until the next one, but not one that failed or ran before", () => {
  const working = thread("running");
  const finished = { ...command("git status"), status: "completed" as const };
  expect(workingActivity(working, detail(finished)).label).toBe("Running git");
  expect(workingActivity(working, detail({ ...finished, status: "failed" })).label).toBe("Working");
  expect(workingActivity(working, detail({ ...finished, runId: historyRunId })).label).toBe(
    "Working",
  );
});

it("says what holds a run up without naming it, whatever its last step was", () => {
  const held = thread("idle", {
    pendingBackgroundTasks: [
      { taskId: "deploy", kind: "command", awaited: true, description: "deploy --token=sk-1" },
    ],
  });
  expect(workingStatus(held)).toBe("Waiting on a command");
  expect(workingActivity(held, detail(command("git status"))).label).toBe("Waiting on a command");
  expect(workingStatus(thread("preparing"))).toBe("Setting up");
  // The dev server it left running is not what it waits for.
  const onThread = thread("running", {
    blockedOnThreadWait: true,
    pendingBackgroundTasks: [{ taskId: "server", kind: "command", description: "pnpm dev" }],
  });
  expect(workingStatus(onThread)).toBe("Waiting");
  expect(workingStatus(thread("running", { pendingGuestMessageCount: 1 }))).toBe("Working");
});

it("pads the elapsed time and never counts below zero", () => {
  expect(runElapsed(-3_000)).toBe("0s");
  expect(runElapsed(59_999)).toBe("59s");
  expect(runElapsed(68_000)).toBe("1m 08s");
  expect(runElapsed(3_725_000)).toBe("1h 02m");
});

it("opens no conversation the app does not already hold", () => {
  const ref = { environmentId: EnvironmentId.make("desktop"), threadId: ThreadId.make("links") };
  const registry = AtomRegistry.make();
  const detailAtom = Atom.make("detail").pipe(Atom.setIdleTTL(0));
  const heldAtom = Atom.make<ReadonlyMap<EnvironmentId, ReadonlyMap<ThreadId, null>>>(new Map());
  const row = createHeldThreadAtom({ heldAtom, detailAtom: () => detailAtom })(threadKey(ref));
  const seen: Array<string | null> = [];
  registry.subscribe(row, (value) => seen.push(value), { immediate: true });
  expect(registry.getNodes().has(detailAtom)).toBe(false);

  registry.set(heldAtom, new Map([[ref.environmentId, new Map([[ref.threadId, null]])]]));
  registry.set(heldAtom, new Map());
  expect(seen).toEqual([null, "detail", null]);
});
