import {
  MessageId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  type TicketState,
} from "@t3tools/contracts";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import { expect, it } from "vite-plus/test";

import {
  designActivity,
  designAvailable,
  designBuildState,
  designDraftProgress,
} from "./designDraft.logic";

const runId = RunId.make("run:1");
const providerTurnId = ProviderTurnId.make("turn:1");
const step = (
  status: string,
  input: unknown,
  toolName = "mcp__t3-code__design_write_artifact",
) => ({
  item: {
    type: "dynamic_tool",
    runId,
    providerTurnId,
    status,
    toolName,
    input,
  } as ThreadStructureTurnItem,
});

const implement = {
  id: runId,
  status: "completed",
  design: { mode: "code", referenceSnapshotId: "d2" },
} as OrchestrationV2Run;
const built = {
  ...implement,
  id: RunId.make("run:0"),
  design: { mode: "code", referenceSnapshotId: "d1" },
} as const;
const checks = { taskId: "checks", kind: "command", runId, awaited: true } as const;
const wake = {
  ...implement,
  id: RunId.make("run:2"),
  userMessageId: MessageId.make("message:2"),
};
const later = { id: wake.id, status: "completed" } as OrchestrationV2Run;

it("hides Design when it is off, except in a chat that already designs or has a design", () => {
  const off = { enabled: false, stored: undefined, runs: [{}], state: null };
  const page = { file: "index.html", bytes: 1 } as const;
  expect(designAvailable({ ...off, enabled: true })).toBe(true);
  expect(designAvailable(off)).toBe(false);
  // Swarm tasks are created with a mode of their own and no design.
  const task = { ...off, stored: { mode: "code" }, state: { files: [], snapshots: [] } } as const;
  expect(designAvailable(task)).toBe(false);
  expect(designAvailable({ ...off, stored: { mode: "design" } })).toBe(true);
  expect(designAvailable({ ...off, runs: [{ design: { mode: "design" } }, {}] })).toBe(true);
  expect(designAvailable({ ...task, state: { files: [page], snapshots: [] } })).toBe(true);
});

it("keeps review and the built marker on hold only for the implementation's awaited work", () => {
  const projection = { runs: [built, implement], messages: [], turnItems: [] };
  expect(designBuildState(projection, [checks], null)).toMatchObject({
    build: { finished: false, running: false, stopped: false },
    pending: true,
    builtSnapshotId: "d1",
  });
  const detached = { kind: "command", taskId: "dev", runId } as const;
  const other = { ...projection, runs: [...projection.runs, later] };
  expect(designBuildState(other, [checks], null)?.build.finished).toBe(false);
  const row = {
    type: "command_execution",
    nativeItemRef: { nativeId: checks.taskId },
    runId,
  } as ThreadStructureTurnItem;
  const unowned = { kind: "command", taskId: checks.taskId, awaited: true } as const;
  expect(designBuildState({ ...other, turnItems: [row] }, [unowned], null)?.pending).toBe(true);
  expect(designBuildState(other, [detached, { ...checks, runId: later.id }], null)).toMatchObject({
    build: { finished: true, running: false },
    pending: false,
    builtSnapshotId: "d2",
  });
  const stop = {
    type: "run_interrupt_request",
    runId,
    status: "completed",
  } as ThreadStructureTurnItem;
  expect(designBuildState({ ...projection, turnItems: [stop] }, [], null)).toMatchObject({
    build: { finished: false, stopped: true },
    builtSnapshotId: "d1",
  });
});

it("reports a Swarm's design as built only once its own board is done", () => {
  const swarm = {
    ...implement,
    design: { mode: "code", referenceSnapshotId: "d2", swarm: true },
  } as OrchestrationV2Run;
  const spec = { version: 1 } as TicketState["spec"];
  const task = (status: string) =>
    ({ id: status, status, specVersion: 1 }) as TicketState["tickets"][number];
  const done = { runId, spec, tickets: [task("verified"), task("cancelled")] };
  const state = (
    board: Parameters<typeof designBuildState>[3],
    runs: OrchestrationV2Run[] = [built, swarm],
  ) => designBuildState({ runs, messages: [], turnItems: [] }, [], null, board);

  for (const board of [
    null,
    { ...done, spec: null, tickets: [] },
    { ...done, tickets: [task("verified"), task("queued")] },
    { ...done, reconciliation: { fromVersion: 1 } },
    { ...done, tickets: [task("cancelled")] },
    { ...done, closedAt: "2026-12-30T00:00:00.000Z" },
  ]) {
    expect(state(board)).toMatchObject({
      build: { finished: false, stopped: false },
      builtSnapshotId: "d1",
    });
  }
  expect(state(done)).toMatchObject({ build: { finished: true }, builtSnapshotId: "d2" });
  // The Lead's later turns can carry the design too.
  expect(state(done, [swarm, { ...swarm, id: wake.id }])?.build).toMatchObject({
    runId: wake.id,
    finished: true,
  });
  // A finished board from a later Swarm says nothing about this one.
  expect(state({ ...done, runId: later.id }, [swarm, later])?.build.finished).toBe(false);
  // A direct build never waits for a Swarm.
  expect(state({ ...done, spec: null, tickets: [] }, [implement])?.build.finished).toBe(true);
});

it("follows the provider wake and protects the previous build if the wake fails", () => {
  const message = {
    id: wake.userMessageId,
    creationSource: "provider",
    notification: { source: { kind: "background_task" }, outcome: "updated" },
  } as OrchestrationV2ConversationMessage;
  const state = (status: OrchestrationV2Run["status"]) =>
    designBuildState(
      { runs: [built, implement, { ...wake, status }], messages: [message], turnItems: [] },
      [],
      status === "running" ? wake.id : null,
    );
  expect(state("queued")?.build).toMatchObject({ finished: false, running: false });
  expect(state("running")?.build).toMatchObject({ finished: false, running: true });
  expect(state("waiting")?.build).toMatchObject({ finished: false, running: false });
  for (const status of ["failed", "interrupted", "cancelled"] as const) {
    expect(state(status)).toMatchObject({
      build: { finished: false, running: false, stopped: true },
      pending: false,
      builtSnapshotId: "d1",
    });
  }
  expect(state("completed")).toMatchObject({
    build: { runId: wake.id, finished: true },
    builtSnapshotId: "d2",
  });
  // A monitor can inherit the same design from the provider without continuing the build.
  const monitor = {
    ...message,
    notification: { source: { kind: "monitor" }, outcome: "updated", summary: "Progress" },
  } as const;
  const update = { ...wake, status: "running" } as const;
  const progress = { runs: [implement, update], messages: [monitor], turnItems: [] };
  expect(designBuildState(progress, [checks], update.id)?.build).toMatchObject({
    runId,
    running: false,
    finished: false,
  });
  expect(designBuildState(progress, [], update.id)?.build.finished).toBe(true);
  for (const outcome of ["failed", "cancelled"] as const) {
    const report = {
      ...message,
      notification: { source: { kind: "command" }, sourceRunId: runId, outcome, summary: "Check" },
    } as const;
    const reply = { ...later, userMessageId: report.id };
    const projection = { runs: [built, implement, reply], messages: [report], turnItems: [] };
    expect(designBuildState(projection, [], null)).toMatchObject({
      build: { finished: false, stopped: true },
      builtSnapshotId: "d1",
    });
  }
});

it("requires successful recovery of awaited checks lost on restart", () => {
  const lost = { kind: "shell", label: "typecheck", runId, awaited: true } as const;
  const interrupted = { ...implement, restartCancelledBackgroundWork: [lost] };
  const state = (...runs: OrchestrationV2Run[]) =>
    designBuildState({ runs: [built, ...runs], messages: [], turnItems: [] }, [], null);
  expect(state(interrupted)?.build.finished).toBe(false);
  const detached = { kind: "shell", label: "dev" } as const;
  const unrelated = { ...implement, restartCancelledBackgroundWork: [detached] };
  expect(state(unrelated)?.build.finished).toBe(true);
  const resumed = { ...wake, restartContinuationOfRunId: runId };
  expect(state(interrupted, { ...resumed, status: "starting" })?.builtSnapshotId).toBe("d1");
  expect(state(interrupted, resumed)?.build.finished).toBe(true);
  expect(state(implement, { ...wake, status: "failed" })?.builtSnapshotId).toBe("d2");
  const note = { ...later, restartCancelledBackgroundWork: [lost] };
  expect(state(implement, note)?.builtSnapshotId).toBe("d1");
  const recovery = {
    ...later,
    id: RunId.make("run:3"),
    restartContinuationOfRunId: note.id,
  };
  expect(state(implement, note, recovery)?.builtSnapshotId).toBe("d2");
});

it("clears design work on a question, a stopped turn or a restarted attempt", () => {
  const activeAttemptId = RunAttemptId.make("attempt:1");
  const run = {
    id: runId,
    status: "running",
    activeAttemptId,
    design: { mode: "design" },
  } as const;
  const turn = {
    id: providerTurnId,
    runAttemptId: activeAttemptId,
    ordinal: 1,
    status: "running",
  } as OrchestrationV2ProviderTurn;
  const live = {
    providerTurns: [turn],
    runtimeRequests: [],
    turnItems: [step("running", {}).item],
  };
  expect(designActivity(run, live).designing).toBe(true);
  expect(designActivity(run, undefined).running).toBeNull();
  const asking = {
    ...live,
    runtimeRequests: [{ kind: "user_input", status: "pending" } as OrchestrationV2RuntimeRequest],
  };
  expect(designActivity(run, asking).running).toBeNull();
  const otherWork = [
    step("completed", {}).item,
    step("running", {}, "mcp__mobbin__search_screens").item,
  ];
  expect(designActivity(run, { ...live, turnItems: otherWork }).designing).toBe(false);
  expect(
    designActivity(run, { ...live, providerTurns: [{ ...turn, status: "completed" }] }).running,
  ).toBeNull();
  const restart = { ...run, activeAttemptId: RunAttemptId.make("attempt:2") };
  const next = {
    ...turn,
    id: ProviderTurnId.make("turn:2"),
    runAttemptId: restart.activeAttemptId,
  };
  expect(designActivity(restart, { ...live, providerTurns: [turn, next] }).designing).toBe(false);
  const build = { ...run, design: { mode: "code", referenceSnapshotId: "d1" } } as const;
  expect(designActivity(build, live)).toEqual({ running: "code", designing: false });
  expect(designActivity(build, asking).running).toBeNull();
  for (const status of [
    "starting",
    "waiting",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
  ] as const) {
    expect(designActivity({ ...run, status }, live).running).toBeNull();
  }
});

it("tells the style, a page still being written and a page that was drawn apart", () => {
  const read = step("completed", { file_path: "README.md" }, "Read");
  const style = step("completed", { file: "tokens.css" });
  expect(designDraftProgress([read, style], runId)).toEqual({
    now: null,
    readProject: true,
    wrotePage: false,
    opened: false,
  });
  const open = step("completed", {}, "mcp__t3-code__design_open");
  expect(designDraftProgress([open], runId).opened).toBe(true);
  expect(designDraftProgress([open], RunId.make("run:2")).opened).toBe(false);
  // A long page reaches the client cut short, as text.
  const page = { summary: '{"file":"index.html","content":"<!doctype…', truncated: true };
  expect(designDraftProgress([style, step("running", page)], runId).now).toBe("page");
  // Drawn and cleared again must not read as a turn that drew nothing.
  expect(designDraftProgress([step("completed", page)], runId).wrotePage).toBe(true);
  expect(designDraftProgress([step("failed", page)], runId).wrotePage).toBe(false);
  expect(designDraftProgress([read], RunId.make("run:2")).readProject).toBe(false);
});
