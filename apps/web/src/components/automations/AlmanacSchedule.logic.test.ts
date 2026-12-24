import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildAlmanacUpsertInput,
  buildCopyToMachineInput,
  canSwitchEnvironmentSilently,
  describeRepeats,
  describeSkippedDays,
  fixedScheduleFromDraft,
  hasAlmanacScheduleChanges,
  isValidIanaTimeZone,
  listIanaTimeZones,
  nextFixedTimeRuns,
  taskToAlmanacDraft,
  toggleDraftWeekday,
  validateAlmanacScheduleDraft,
} from "./AlmanacSchedule.logic";

const projectId = ProjectId.make("proj-1");
const otherProjectId = ProjectId.make("proj-2");
const taskId = ScheduledTaskId.make("task-1");
const threadId = ThreadId.make("thread-1");
const instanceId = ProviderInstanceId.make("inst-claude");
const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function makeTask(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: taskId,
    title: "Morning checkout",
    prompt: "Run the checkout flow checks.",
    enabled: true,
    schedule: {
      type: "fixed_time",
      timeOfDay: "07:00",
      weekdays: [1, 2, 3, 4, 5],
      timeZone: "America/New_York",
      skipIfRunning: true,
    },
    projectId,
    threadId: null,
    threadMode: "new_thread",
    sendMode: "queue",
    workspaceStrategy: {
      type: "worktree",
      baseRef: "main",
      startFromOrigin: true,
    },
    modelSelection: {
      instanceId,
      model: "claude-sonnet-4-5",
      options: [{ id: "effort", value: "high" }],
    } as ScheduledTask["modelSelection"],
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2027-01-01T12:00:00.000Z",
    updatedAt: "2027-01-01T12:00:00.000Z",
    nextRunAt: "2027-01-14T12:00:00.000Z",
    lastRunAt: "2027-01-13T12:00:00.000Z",
    lastRunStatus: "succeeded",
    lastRunError: null,
    runCount: 42,
    ...overrides,
  };
}

describe("isValidIanaTimeZone & listIanaTimeZones", () => {
  it("accepts named IANA zones and rejects numeric offsets or unknown names", () => {
    expect(isValidIanaTimeZone("America/New_York")).toBe(true);
    expect(isValidIanaTimeZone("Etc/UTC")).toBe(true);
    expect(isValidIanaTimeZone("Europe/London")).toBe(true);
    expect(isValidIanaTimeZone("")).toBe(false);
    expect(isValidIanaTimeZone("+05:00")).toBe(false);
    expect(isValidIanaTimeZone("-04:00")).toBe(false);
    expect(isValidIanaTimeZone("Mars/Phobos")).toBe(false);
    const listed = listIanaTimeZones(["America/New_York", "Not/AZone"]);
    expect(listed).toContain("America/New_York");
    expect(listed).not.toContain("Not/AZone");
  });
});

describe("nextFixedTimeRuns DST awareness", () => {
  it("skips weekends and shifts UTC offset across spring forward", () => {
    // Friday 2027-03-12 06:00 EST (11:00 UTC); US springs forward Sunday 2027-03-14.
    const runs = nextFixedTimeRuns(
      {
        timeOfDay: "07:00",
        weekdays: [1, 2, 3, 4, 5],
        timeZone: "America/New_York",
        machineTimeZone: "Etc/UTC",
        fromMs: Date.parse("2027-03-12T11:00:00.000Z"),
        firstRunNumber: 43,
      },
      "en-US",
    );
    expect(runs).toHaveLength(3);
    expect(runs.map((run) => run.number)).toEqual([43, 44, 45]);
    expect(runs[0]).toMatchObject({
      dateKey: "2027-03-12",
      iso: "2027-03-12T12:00:00.000Z",
      zoneAbbr: "EST",
      dstAdjustment: "none",
    });
    expect(runs[1]).toMatchObject({
      dateKey: "2027-03-15",
      iso: "2027-03-15T11:00:00.000Z",
      zoneAbbr: "EDT",
      dstAdjustment: "none",
    });
    expect(runs[2]).toMatchObject({
      dateKey: "2027-03-16",
      iso: "2027-03-16T11:00:00.000Z",
      zoneAbbr: "EDT",
      dstAdjustment: "none",
    });
  });

  it("flags spring-forward gap times and fall-back overlap times accurately", () => {
    // 2027-03-14 02:30 does not exist in America/New_York.
    const springGap = nextFixedTimeRuns(
      {
        timeOfDay: "02:30",
        weekdays: [0],
        timeZone: "America/New_York",
        machineTimeZone: "Etc/UTC",
        fromMs: Date.parse("2027-03-13T12:00:00.000Z"),
        firstRunNumber: 1,
        count: 1,
      },
      "en-US",
    );
    expect(springGap[0]?.dateKey).toBe("2027-03-14");
    expect(springGap[0]?.dstAdjustment).toBe("spring_forward");

    // 2027-11-07 01:30 repeats in America/New_York (EDT then EST).
    const fallOverlap = nextFixedTimeRuns(
      {
        timeOfDay: "01:30",
        weekdays: [0],
        timeZone: "America/New_York",
        machineTimeZone: "Etc/UTC",
        fromMs: Date.parse("2027-11-06T12:00:00.000Z"),
        firstRunNumber: 1,
        count: 1,
      },
      "en-US",
    );
    expect(fallOverlap[0]?.dateKey).toBe("2027-11-07");
    expect(fallOverlap[0]?.dstAdjustment).toBe("fall_back");
  });

  it("falls back to machineTimeZone when schedule timeZone is undefined", () => {
    const runs = nextFixedTimeRuns(
      {
        timeOfDay: "09:00",
        weekdays: undefined,
        timeZone: undefined,
        machineTimeZone: "America/Los_Angeles",
        fromMs: Date.parse("2027-01-13T18:00:00.000Z"),
        firstRunNumber: 10,
        count: 1,
      },
      "en-US",
    );
    expect(runs[0]).toMatchObject({
      dateKey: "2027-01-14",
      iso: "2027-01-14T17:00:00.000Z",
      zoneAbbr: "PST",
      number: 10,
    });
  });
});

describe("draft conversion, weekdays, validation and dirty tracking", () => {
  it("pads unpadded hours, keeps at least one weekday, and omits default fields on save", () => {
    const task = makeTask({
      schedule: { type: "fixed_time", timeOfDay: "9:05" },
    });
    const draft = taskToAlmanacDraft(task);
    expect(draft.timeOfDay).toBe("09:05");
    expect(draft.timeZone).toBe("");
    expect(draft.skipIfRunning).toBe(false);
    expect(describeRepeats(draft.weekdays, undefined, "en-US")).toBe("Every day");
    expect(describeSkippedDays(draft.weekdays, undefined, "en-US")).toBe("Runs every day");
    expect(fixedScheduleFromDraft(draft)).toEqual({
      type: "fixed_time",
      timeOfDay: "09:05",
    });

    const single = toggleDraftWeekday(new Set([1]), 1);
    expect([...single]).toEqual([1]);

    const weekdaysOnly = new Set([1, 2, 3, 4, 5]);
    expect(describeRepeats(weekdaysOnly, undefined, "en-US")).toBe("Every weekday");
    expect(describeSkippedDays(weekdaysOnly, undefined, "en-US")).toBe(
      "Saturday and Sunday are skipped",
    );
  });

  it("detects changes across timeZone, skipIfRunning and execution fields", () => {
    const base = taskToAlmanacDraft(makeTask());
    expect(hasAlmanacScheduleChanges(base, base)).toBe(false);
    expect(hasAlmanacScheduleChanges({ ...base, timeZone: "" }, base)).toBe(true);
    expect(hasAlmanacScheduleChanges({ ...base, skipIfRunning: false }, base)).toBe(true);
    expect(hasAlmanacScheduleChanges({ ...base, interactionMode: "plan" }, base)).toBe(true);
  });

  it("validates invalid time, zone, blank prompt and missing checkout path without requiring model when bound", () => {
    const draft = {
      ...taskToAlmanacDraft(makeTask({ threadId })),
      prompt: "   ",
      timeOfDay: "25:00",
      timeZone: "Not/Real",
      workspaceMode: "existing_worktree" as const,
      existingWorktreePath: "  ",
    };
    const errors = validateAlmanacScheduleDraft(draft, {
      projectKnown: true,
      modelKnown: false,
      bound: true,
    });
    expect(errors.has("prompt")).toBe(true);
    expect(errors.has("timeOfDay")).toBe(true);
    expect(errors.has("timeZone")).toBe(true);
    expect(errors.has("checkout")).toBe(true);
    expect(errors.has("model")).toBe(false);
  });
});

describe("guarded upsert and cross-machine copy inputs", () => {
  it("preserves stored model options and workspace when bound, and unbinds explicitly only when cleared", () => {
    const boundTask = makeTask({
      threadId,
      threadMode: "continue",
      workspaceStrategy: { type: "root" },
    });
    const boundDraft = taskToAlmanacDraft(boundTask);
    const schedule = fixedScheduleFromDraft(boundDraft)!;
    const savedBound = buildAlmanacUpsertInput({
      taskId,
      draft: { ...boundDraft, workspaceMode: "worktree", baseRef: "other" },
      schedule,
      enabled: false,
      projectId,
      activeSelection: { instanceId, model: "other-model" },
      worktreeBaseRef: "other",
      storedWorkspaceStrategy: boundTask.workspaceStrategy,
      hasCheckoutError: false,
      offersThreadModes: true,
      managedPolicy: undefined,
    });
    expect(savedBound.requireExisting).toBe(true);
    expect(savedBound.enabled).toBe(false);
    expect(savedBound.threadId).toBe(threadId);
    expect(savedBound.unbindThread).toBeUndefined();
    expect(savedBound.workspaceStrategy).toEqual({ type: "root" });
    expect(savedBound.modelSelection).toEqual(boundTask.modelSelection);

    const savedUnbound = buildAlmanacUpsertInput({
      taskId,
      draft: { ...boundDraft, threadId: "", threadMode: "new_thread" },
      schedule,
      enabled: true,
      projectId,
      activeSelection: { instanceId, model: "claude-sonnet-4-5" },
      worktreeBaseRef: "main",
      storedWorkspaceStrategy: boundTask.workspaceStrategy,
      hasCheckoutError: false,
      offersThreadModes: true,
      managedPolicy: undefined,
    });
    expect(savedUnbound.threadId).toBeNull();
    expect(savedUnbound.unbindThread).toBe(true);
    expect(savedUnbound.modelSelection).toEqual(boundTask.modelSelection);
  });

  it("never moves silently across machines and builds a clean unbound copy", () => {
    expect(canSwitchEnvironmentSilently(envA, envA)).toBe(true);
    expect(canSwitchEnvironmentSilently(envA, envB)).toBe(false);

    const draft = taskToAlmanacDraft(
      makeTask({
        threadId,
        workspaceStrategy: { type: "existing_worktree", worktreePath: "C:/only-on-env-a" },
      }),
    );
    const schedule = fixedScheduleFromDraft(draft)!;
    const copyInput = buildCopyToMachineInput({
      draft,
      gateScript: "test -f ready",
      schedule,
      startPaused: true,
      destinationProjectId: otherProjectId,
      destinationModelSelection: { instanceId, model: "dest-model" },
      destinationWorktreeBaseRef: "develop",
      destinationOffersThreadModes: true,
      destinationManagedPolicy: undefined,
    });
    expect(copyInput.id).toBeUndefined();
    expect(copyInput.requireExisting).toBeUndefined();
    expect(copyInput.threadId).toBeNull();
    expect(copyInput.unbindThread).toBeUndefined();
    expect(copyInput.enabled).toBe(false);
    expect(copyInput.projectId).toBe(otherProjectId);
    expect(copyInput.threadMode).toBe("new_thread");
    expect(copyInput.workspaceStrategy).toEqual({
      type: "worktree",
      baseRef: "develop",
      startFromOrigin: true,
    });
    expect(copyInput.modelSelection).toEqual({ instanceId, model: "dest-model" });
    expect(copyInput.gateScript).toBe("test -f ready");
  });
});
