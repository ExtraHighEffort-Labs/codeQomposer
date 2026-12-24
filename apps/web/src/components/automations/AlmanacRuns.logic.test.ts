import {
  EnvironmentId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
  type ScheduledTaskRunSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildStopPreserveKind,
  buildVoyageModel,
  canExecuteStopConfirm,
  canOpenThread,
  classifyRunStatus,
  classifyStepStatus,
  computeRunDurationMs,
  evidenceMatchesSelection,
  formatDurationMs,
  formatRunTimestamp,
  isStopConfirmActive,
  readSkipIfRunning,
  runIdentityKey,
  selectDisplayedRun,
} from "./AlmanacRuns.logic";
import type { AlmanacTask } from "./AlmanacTypes";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const TASK_ID = ScheduledTaskId.make("task-1");
const OTHER_TASK_ID = ScheduledTaskId.make("task-2");
const PROJECT_ID = ProjectId.make("proj-1");
const THREAD_1 = ThreadId.make("thread-1");
const THREAD_2 = ThreadId.make("thread-2");
const RUN_42 = RunId.make("run-42");
const RUN_41 = RunId.make("run-41");

const NOW_MS = Date.parse("2027-01-13T12:13:00.000Z");

function makeRun(overrides: Partial<ScheduledTaskRunSummary> = {}): ScheduledTaskRunSummary {
  return {
    taskId: TASK_ID,
    threadId: THREAD_1,
    runId: RUN_42,
    status: "running",
    startedAt: "2027-01-13T12:00:00.000Z",
    completedAt: null,
    approvalCount: 0,
    number: 42,
    ...overrides,
  };
}

function makeTask(
  overrides: Partial<AlmanacTask> = {},
  taskOverrides: Partial<ScheduledTask> = {},
): AlmanacTask {
  const baseTask: ScheduledTask = {
    id: TASK_ID,
    title: "Morning check",
    prompt: "Run checks.",
    sendMode: "queue",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "07:00", weekdays: [1, 2, 3, 4, 5] },
    projectId: PROJECT_ID,
    threadId: null,
    workspaceStrategy: { type: "root" },
    modelSelection: {
      instanceId: "inst-1" as ScheduledTask["modelSelection"]["instanceId"],
      model: "model-1",
    },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    nextRunAt: "2027-01-14T12:00:00.000Z",
    lastRunAt: "2027-01-13T12:00:00.000Z",
    lastRunStatus: "running",
    lastRunError: null,
    runCount: 1,
    ...taskOverrides,
  };
  return {
    key: `${ENV_A}:${baseTask.id}`,
    task: baseTask,
    environmentId: ENV_A,
    machine: "Desktop",
    project: "Harbor",
    agent: "Agent",
    timeZone: "America/New_York",
    stamp: "np",
    status: "running",
    scheduleLabel: "Weekdays at 7:00",
    runs: [],
    latest: null,
    canEdit: true,
    canRun: true,
    ...overrides,
  };
}

describe("AlmanacRuns.logic", () => {
  it("classifies active, finished, approval, and unknown statuses honestly", () => {
    expect(classifyRunStatus("running", 0)).toEqual({
      tone: "run",
      phase: "active",
      kind: "running",
    });
    expect(classifyRunStatus("running", 1)).toEqual({
      tone: "wait",
      phase: "active",
      kind: "approval",
    });
    expect(classifyRunStatus("completed")).toEqual({
      tone: "ok",
      phase: "finished",
      kind: "completed",
    });
    expect(classifyRunStatus("cancelled")).toEqual({
      tone: "mute",
      phase: "finished",
      kind: "stopped",
    });
    expect(classifyRunStatus("unexpected_state")).toEqual({
      tone: "mute",
      phase: "unknown",
      kind: "unknown",
    });
    expect(classifyStepStatus("timed_out")).toBe("fail");
    expect(classifyStepStatus("queued")).toBe("todo");
    expect(classifyStepStatus("approved")).toBe("note");
  });

  it("ignores stale cross-task runs and prefers fresher summaries from selected.runs", () => {
    const staleOtherRun = makeRun({ taskId: OTHER_TASK_ID, runId: RUN_41, number: 41 });
    const latestRun = makeRun({ status: "completed", completedAt: "2027-01-13T12:10:00.000Z" });
    const task = makeTask({ runs: [latestRun], latest: latestRun });

    expect(evidenceMatchesSelection(task, staleOtherRun)).toBe(false);
    expect(selectDisplayedRun(task, staleOtherRun)).toBe(latestRun);

    const oldSnapshot = makeRun({ status: "running", completedAt: null });
    expect(selectDisplayedRun(task, oldSnapshot)).toBe(latestRun);
    expect(canOpenThread(makeTask({ runs: [], latest: null }, { threadId: null }), null)).toBe(
      false,
    );
    expect(canOpenThread(makeTask({ runs: [], latest: null }, { threadId: THREAD_1 }), null)).toBe(
      true,
    );
  });

  it("guards inline stop confirmation against run switches, ineligible states, and double submit", () => {
    const taskA = makeTask();
    const taskB = makeTask({ key: `${ENV_B}:${TASK_ID}`, environmentId: ENV_B });
    const run42 = makeRun();
    const run41 = makeRun({ runId: RUN_41, threadId: THREAD_2, number: 41 });

    const key42A = runIdentityKey(taskA, run42)!;
    const key42B = runIdentityKey(taskB, run42)!;
    const key41A = runIdentityKey(taskA, run41)!;
    expect(key42A).not.toBe(key42B);
    expect(key42A).not.toBe(key41A);

    const baseGuard = {
      currentRunKey: key42A,
      runStatus: "running",
      canStop: true,
      evidenceMatches: true,
      evidenceLoading: false,
      evidenceError: null,
      evidenceBusy: false,
      busy: false,
    };
    const armed = { key: key42A, nonce: 7 };

    expect(isStopConfirmActive({ ...baseGuard, armed })).toBe(true);
    expect(
      canExecuteStopConfirm({
        ...baseGuard,
        armed,
        expectedKey: key42A,
        expectedNonce: 7,
        submittedNonce: null,
      }),
    ).toBe(true);
    expect(
      canExecuteStopConfirm({
        ...baseGuard,
        armed,
        expectedKey: key42A,
        expectedNonce: 7,
        submittedNonce: 7,
      }),
    ).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, currentRunKey: key41A, armed })).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, currentRunKey: key42B, armed })).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, runStatus: "completed", armed })).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, canStop: false, armed })).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, evidenceLoading: true, armed })).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, evidenceError: "offline", armed })).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, evidenceBusy: true, armed })).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, busy: true, armed })).toBe(false);
    expect(isStopConfirmActive({ ...baseGuard, evidenceMatches: false, armed })).toBe(false);
  });

  it("reads skipIfRunning strictly as opt-in on fixed_time schedules", () => {
    expect(readSkipIfRunning({ type: "fixed_time", timeOfDay: "07:00" })).toBe(false);
    expect(
      readSkipIfRunning({
        type: "fixed_time",
        timeOfDay: "07:00",
        skipIfRunning: false,
      } as ScheduledTask["schedule"]),
    ).toBe(false);
    expect(
      readSkipIfRunning({
        type: "fixed_time",
        timeOfDay: "07:00",
        skipIfRunning: true,
      } as ScheduledTask["schedule"]),
    ).toBe(true);
    expect(readSkipIfRunning({ type: "interval", everyMs: 60_000 })).toBe(false);
  });

  it("formats durations and timestamps without negative or invalid values", () => {
    expect(formatDurationMs(-500, "compact")).toBeNull();
    expect(formatDurationMs(Number.NaN, "label")).toBeNull();
    expect(formatDurationMs(800, "compact")).toBe("<1s");
    expect(formatDurationMs(484_000, "compact")).toBe("8m 4s");
    expect(formatDurationMs(780_000, "label")).toBe("13 min");

    const activeRun = makeRun({ startedAt: "2027-01-13T12:00:00.000Z", completedAt: null });
    expect(computeRunDurationMs(activeRun, NOW_MS)).toBe(780_000);
    expect(computeRunDurationMs(activeRun, NOW_MS - 3_600_000)).toBeNull();

    const finishedRun = makeRun({
      status: "completed",
      startedAt: "2027-01-13T12:00:00.000Z",
      completedAt: "2027-01-13T12:14:00.000Z",
    });
    expect(computeRunDurationMs(finishedRun, NOW_MS)).toBe(840_000);
    expect(
      computeRunDurationMs(
        makeRun({
          status: "completed",
          startedAt: "2027-01-13T12:14:00.000Z",
          completedAt: "2027-01-13T12:00:00.000Z",
        }),
        NOW_MS,
      ),
    ).toBeNull();

    const ny = formatRunTimestamp("2027-01-13T12:00:00.000Z", NOW_MS, "America/New_York");
    expect(ny?.isToday).toBe(true);
    expect(ny?.clock).toContain("7:00");
    expect(formatRunTimestamp("not-a-date", NOW_MS, "America/New_York")).toBeNull();
    expect(formatRunTimestamp("2027-01-13T12:00:00.000Z", NOW_MS, "Bad/Zone")?.isToday).toBe(true);
  });

  it("reports schedule preservation accurately across task modes", () => {
    expect(buildStopPreserveKind(makeTask({}, { enabled: false }))).toBe("paused");
    expect(
      buildStopPreserveKind(makeTask({}, { schedule: { type: "webhook", signature: null } })),
    ).toBe("webhook");
    expect(
      buildStopPreserveKind(
        makeTask({}, { schedule: { type: "once", runAt: "2027-01-14T12:00:00.000Z" } }),
      ),
    ).toBe("once");
    expect(buildStopPreserveKind(makeTask({}, { nextRunAt: "2027-01-14T12:00:00.000Z" }))).toBe(
      "scheduled_next",
    );
    expect(buildStopPreserveKind(makeTask({}, { nextRunAt: null }))).toBe("schedule_unchanged");
  });

  it("builds honest coastal voyage models with no fake buoys and preserves failures when overflowing", () => {
    const idle = buildVoyageModel({
      run: null,
      steps: [],
      hasApproval: false,
      evidenceLoading: false,
      evidenceError: null,
      nowMs: NOW_MS,
      timeZone: "America/New_York",
    });
    expect(idle.mode).toBe("idle");
    expect(idle.buoys).toEqual([]);
    expect(idle.lighthouseLit).toBe(false);

    const completedNoSteps = buildVoyageModel({
      run: makeRun({ status: "completed", completedAt: "2027-01-13T12:10:00.000Z" }),
      steps: [],
      hasApproval: false,
      evidenceLoading: false,
      evidenceError: null,
      nowMs: NOW_MS,
      timeZone: "America/New_York",
    });
    expect(completedNoSteps.mode).toBe("completed");
    expect(completedNoSteps.buoys).toEqual([]);
    expect(completedNoSteps.boatX).toBeGreaterThan(700);

    const unavailable = buildVoyageModel({
      run: makeRun({ status: "running" }),
      steps: [],
      hasApproval: false,
      evidenceLoading: false,
      evidenceError: "Connection lost",
      nowMs: NOW_MS,
      timeZone: "America/New_York",
    });
    expect(unavailable.buoys).toEqual([]);
    expect(unavailable.milestones.some((m) => m.kind === "unavailable")).toBe(true);

    const manySteps = Array.from({ length: 15 }, (_, index) => ({
      title: `Step ${index + 1}`,
      output: null,
      status: index === 7 ? "failed" : index < 7 ? "completed" : "pending",
      at: null,
      durationMs: null,
    }));
    const overflow = buildVoyageModel({
      run: makeRun({ status: "failed", completedAt: "2027-01-13T12:10:00.000Z" }),
      steps: manySteps,
      hasApproval: false,
      evidenceLoading: false,
      evidenceError: null,
      nowMs: NOW_MS,
      timeZone: "America/New_York",
    });
    expect(overflow.totalSteps).toBe(15);
    expect(overflow.buoys).toHaveLength(10);
    expect(overflow.overflowCount).toBe(5);
    expect(overflow.buoys.some((buoy) => buoy.state === "fail")).toBe(true);

    const interrupted = buildVoyageModel({
      run: makeRun({ status: "interrupted" }),
      steps: [
        {
          title: "File change approval",
          output: null,
          status: "expired",
          at: null,
          durationMs: null,
        },
      ],
      hasApproval: false,
      evidenceLoading: false,
      evidenceError: null,
      nowMs: NOW_MS,
      timeZone: "America/New_York",
    });
    expect(interrupted.milestones.some((m) => m.kind === "approval")).toBe(false);

    const approved = buildVoyageModel({
      run: makeRun({ status: "running" }),
      steps: [
        { title: "Checks", output: null, status: "completed", at: null, durationMs: null },
        {
          title: "Permission",
          output: null,
          status: "completed",
          approved: true,
          at: null,
          durationMs: null,
        },
        { title: "Phone suite", output: null, status: "running", at: null, durationMs: null },
      ],
      hasApproval: false,
      evidenceLoading: false,
      evidenceError: null,
      nowMs: NOW_MS,
      timeZone: "America/New_York",
    });
    expect(approved.lighthouseLit).toBe(true);
    expect(approved.milestones.some((m) => m.kind === "approval")).toBe(true);
  });
});
