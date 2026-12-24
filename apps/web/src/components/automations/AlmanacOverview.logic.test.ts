import { describe, expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
  type ScheduledTaskRunSummary,
} from "@t3tools/contracts";

import {
  buildAgendaMeta,
  buildHeroContent,
  buildRibbonModel,
  buildTimelineSteps,
  formatDurationLabel,
  formatRunCardHeading,
  hasOpenableThread,
  parseIsoMs,
  pickSecondaryPin,
  resolveOverviewRunStatus,
  resolveValidTimeZone,
  sortOtherTasks,
} from "./AlmanacOverview.logic";
import {
  automationStatus,
  almanacSelection,
  automationFilters,
  scheduledTaskDestination,
} from "./Almanac.logic";
import type { AlmanacEvidence, AlmanacTask } from "./AlmanacTypes";

const ENV_A = EnvironmentId.make("env-desktop");
const ENV_B = EnvironmentId.make("env-studio");
const PROJECT_A = ProjectId.make("proj-alpha");

function makeRun(overrides: Partial<ScheduledTaskRunSummary> = {}): ScheduledTaskRunSummary {
  return {
    taskId: ScheduledTaskId.make("task-1"),
    threadId: ThreadId.make("thread-1"),
    runId: "run-1" as ScheduledTaskRunSummary["runId"],
    status: "running",
    startedAt: "2026-01-13T12:00:00.000Z",
    completedAt: null,
    approvalCount: 0,
    number: 7,
    ...overrides,
  };
}

function makeTask(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: ScheduledTaskId.make("task-1"),
    title: "Check checkout flow",
    prompt: "Run checks.",
    sendMode: "queue",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "07:00", weekdays: [1, 2, 3, 4, 5] },
    projectId: PROJECT_A,
    threadId: ThreadId.make("thread-1"),
    threadMode: "continue",
    workspaceStrategy: { type: "worktree", baseRef: "main" },
    modelSelection: {
      instanceId: ProviderInstanceId.make("claude-work"),
      model: "claude-sonnet-4-5",
    },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    nextRunAt: "2026-01-14T12:00:00.000Z",
    lastRunAt: "2026-01-13T12:00:00.000Z",
    lastRunStatus: "running",
    lastRunError: null,
    runCount: 7,
    ...overrides,
  };
}

function makeRow(overrides: Partial<AlmanacTask> = {}): AlmanacTask {
  const latest = overrides.latest === undefined ? makeRun() : overrides.latest;
  const task = overrides.task ?? makeTask();
  return {
    key: `${ENV_A}:${task.id}`,
    task,
    environmentId: ENV_A,
    machine: "Desktop",
    project: "Harbor App",
    agent: "Claude",
    timeZone: "America/New_York",
    stamp: "np",
    status: "running",
    scheduleLabel: "Weekdays at 7:00 AM",
    runs: latest ? [latest] : [],
    latest,
    canEdit: true,
    canRun: true,
    ...overrides,
  };
}

function makeEvidence(overrides: Partial<AlmanacEvidence> = {}): AlmanacEvidence {
  return {
    loading: false,
    error: null,
    approval: null,
    steps: [],
    result: null,
    canStop: false,
    busy: false,
    decide: vi.fn(),
    stop: vi.fn(),
    ...overrides,
  };
}

describe("AlmanacOverview.logic", () => {
  it("keeps the selected run on its own machine and refuses stale links", () => {
    const row = makeRow({ environmentId: ENV_B, latest: makeRun() });
    const tasks = [makeRow({ environmentId: ENV_A }), row];
    const search = { environmentId: ENV_B, task: row.task.id, view: "runs" as const };
    expect(almanacSelection(tasks, search)?.selected).toBe(row);
    expect(almanacSelection(tasks, { ...search, run: "missing" })).toBeNull();
    expect(almanacSelection(tasks.slice(0, 1), search)).toBeNull();
    const scope = { project: "shared", checkout: "studio", machine: ENV_B };
    const link = scheduledTaskDestination({ ...scope, environmentId: ENV_B, taskId: row.task.id });
    expect(link.editor).toBe("edit");
    expect(
      almanacSelection(tasks, { task: link.task, environmentId: link.machine })?.selected,
    ).toBe(row);
    expect(automationFilters(link)).toEqual(scope);
    const fromChat = scheduledTaskDestination({ environmentId: ENV_B, taskId: row.task.id });
    expect(automationFilters(fromChat).machine).toBe(ENV_B);
    expect(automationFilters({ task: row.task.id, machine: ENV_B }).machine).toBeUndefined();
    expect(automationFilters(scheduledTaskDestination(scope))).toEqual(scope);
    expect(
      automationFilters(
        scheduledTaskDestination({ ...scope, environmentId: ENV_A, taskId: row.task.id }),
      ),
    ).toEqual(scope);
  });

  it("distinguishes successful launch from completion, including a later failed dispatch", () => {
    expect(automationStatus(makeTask({ lastRunStatus: "succeeded" }), null)).toBe("ready");
    expect(
      automationStatus(
        makeTask({ lastRunStatus: "failed", lastRunAt: "2026-01-14T12:00:00Z" }),
        makeRun({ status: "succeeded" }),
      ),
    ).toBe("failed");
  });

  it("resolves run status from pending approvals and raw projection statuses without leaking paused task state", () => {
    const pausedRow = makeRow({ status: "paused", task: makeTask({ enabled: false }) });
    const passedRun = makeRun({ status: "succeeded", completedAt: "2026-01-13T12:12:00.000Z" });
    const waitingRun = makeRun({ status: "in_progress", approvalCount: 1 });
    const interruptedRun = makeRun({ status: "interrupted" });

    expect(resolveOverviewRunStatus(pausedRow, passedRun, null)).toBe("passed");
    expect(resolveOverviewRunStatus(pausedRow, waitingRun, null)).toBe("waiting");
    expect(resolveOverviewRunStatus(pausedRow, interruptedRun, null)).toBe("stopped");
    expect(
      resolveOverviewRunStatus(pausedRow, makeRun({ status: "completed" }), {
        id: "ap-1",
        title: "Approve test",
        detail: "npm test",
        at: null,
        canDecide: true,
      }),
    ).toBe("waiting");
    expect(resolveOverviewRunStatus(pausedRow, null, null)).toBe("paused");
  });

  it("handles invalid dates, invalid time zones, and negative durations safely", () => {
    expect(parseIsoMs("not-a-date")).toBeNull();
    expect(parseIsoMs(null)).toBeNull();
    expect(resolveValidTimeZone("Mars/Olympus")).toBeUndefined();
    expect(resolveValidTimeZone("America/New_York")).toBe("America/New_York");
    expect(formatDurationLabel(-5_000)).toBeNull();
    expect(formatDurationLabel(Number.NaN)).toBeNull();
    expect(formatDurationLabel(45_000)).toBe("45s");
    expect(formatDurationLabel(12 * 60_000)).toBe("12 min");
    expect(formatDurationLabel(65 * 60_000)).toBe("1 hr 5 min");
  });

  it("builds chronological steps without duplicating approval or leaking latest errors onto older passed runs", () => {
    const nowMs = Date.parse("2026-01-13T12:12:00.000Z");
    const latestRun = makeRun({
      runId: "run-7" as ScheduledTaskRunSummary["runId"],
      status: "running",
      number: 7,
      approvalCount: 1,
    });
    const row = makeRow({
      status: "waiting",
      latest: latestRun,
      task: makeTask({ lastRunError: "disk full" }),
    });
    const approvalSteps = buildTimelineSteps({
      row,
      activeRun: latestRun,
      status: "waiting",
      evidence: makeEvidence({
        steps: [
          {
            title: "Command approval",
            approvalId: "ap-1",
            output: "Waiting",
            status: "waiting",
            at: "2026-01-13T12:11:00.000Z",
            durationMs: null,
          },
        ],
        approval: {
          id: "ap-1",
          title: "Run mobile suite",
          detail: "vp run test:mobile",
          at: "2026-01-13T12:11:00.000Z",
          canDecide: true,
        },
      }),
      nowMs,
      showZone: false,
      locale: "en-US",
    });

    expect(approvalSteps.filter((step) => step.kind === "wait")).toHaveLength(1);
    expect(approvalSteps.find((step) => step.kind === "wait")?.action).toBe("review");
    expect(approvalSteps.at(-1)?.id).toBe("next-run");

    const olderRun = makeRun({
      runId: "run-6" as ScheduledTaskRunSummary["runId"],
      status: "succeeded",
      number: 6,
      startedAt: "2026-01-12T12:00:00.000Z",
      completedAt: "2026-01-12T12:10:00.000Z",
    });
    const olderSteps = buildTimelineSteps({
      row,
      activeRun: olderRun,
      status: "passed",
      evidence: makeEvidence(),
      nowMs,
      showZone: false,
      locale: "en-US",
    });

    expect(olderSteps.some((step) => step.subtitle.includes("disk full"))).toBe(false);
    expect(olderSteps.some((step) => step.id === "passed-summary")).toBe(true);
    const finishedWithFailure = buildHeroContent({
      selected: row,
      activeRun: olderRun,
      status: "passed",
      evidence: makeEvidence({
        result: "I will edit the file.",
        steps: [
          { title: "Changed files", output: null, status: "failed", at: null, durationMs: null },
        ],
      }),
      otherTasks: [],
      nowMs,
      showZone: false,
      locale: "en-US",
    });
    expect(finishedWithFailure.lede).toContain("failed");
    expect(finishedWithFailure.lede).not.toContain("I will edit the file.");
  });

  it("shows empty history, paused state, policy blocks, and unbound new threads accurately", () => {
    const nowMs = Date.parse("2026-01-13T12:12:00.000Z");
    const unboundTask = makeTask({
      threadId: null,
      threadMode: "new_thread",
      lastRunAt: null,
      lastRunStatus: "never",
      runCount: 0,
      nextRunAt: "2026-01-14T12:00:00.000Z",
    });
    const emptyRow = makeRow({
      task: unboundTask,
      latest: null,
      runs: [],
      status: "ready",
    });

    expect(hasOpenableThread(emptyRow, null)).toBe(false);
    expect(hasOpenableThread(emptyRow, makeRun())).toBe(true);
    expect(formatRunCardHeading(null, "ready", nowMs, "en-US", "America/New_York").title).toBe(
      "No runs yet",
    );

    const hero = buildHeroContent({
      selected: emptyRow,
      activeRun: null,
      status: "ready",
      evidence: makeEvidence(),
      otherTasks: [],
      nowMs,
      showZone: false,
      locale: "en-US",
    });
    expect(hero.lede).toContain("fresh thread");
    expect(hero.secondaryPin).toBeNull();

    const blockedRow = makeRow({
      task: makeTask({ blockedByPolicy: "Webhooks disabled by workspace policy." }),
      latest: null,
      runs: [],
      status: "paused",
    });
    const blockedSteps = buildTimelineSteps({
      row: blockedRow,
      activeRun: null,
      status: "paused",
      evidence: makeEvidence(),
      nowMs,
      showZone: false,
      locale: "en-US",
    });
    expect(blockedSteps[0]?.kind).toBe("fail");
    expect(blockedSteps[0]?.subtitle).toBe("Webhooks disabled by workspace policy.");
  });

  it("surfaces another machine pin within equal priority and omits duplicate runs on the ribbon", () => {
    const sameMachine = makeRow({
      key: `${ENV_A}:task-2`,
      machine: "Desktop",
      status: "running",
      task: makeTask({ id: ScheduledTaskId.make("task-2"), title: "Same machine job" }),
    });
    const otherMachine = makeRow({
      key: `${ENV_B}:task-3`,
      environmentId: ENV_B,
      machine: "Studio",
      timeZone: "America/Los_Angeles",
      status: "running",
      task: makeTask({ id: ScheduledTaskId.make("task-3"), title: "Studio refresh" }),
    });
    const pausedRow = makeRow({
      key: `${ENV_A}:task-4`,
      machine: "Desktop",
      status: "paused",
      task: makeTask({
        id: ScheduledTaskId.make("task-4"),
        enabled: false,
        title: "Weekly digest",
      }),
      latest: null,
      runs: [],
    });
    const sorted = sortOtherTasks([pausedRow, sameMachine, otherMachine], "selected-key");
    expect(pickSecondaryPin(sorted, "Desktop")?.key).toBe(otherMachine.key);

    const morningNow = Date.parse("2026-01-13T12:12:00.000Z"); // 7:12 AM EST
    const duplicateRun = makeRun({
      runId: "dup-run" as ScheduledTaskRunSummary["runId"],
      startedAt: "2026-01-13T12:00:00.000Z",
    });
    const morningRow = makeRow({
      latest: duplicateRun,
      runs: [duplicateRun, duplicateRun],
      task: makeTask({ nextRunAt: "2026-01-13T13:30:00.000Z" }), // 8:30 AM EST
    });
    const morningRibbon = buildRibbonModel({
      tasks: [morningRow],
      nowMs: morningNow,
      viewerTimeZone: "America/New_York",
      showZone: true,
      locale: "en-US",
    });
    expect(morningRibbon.endHour).toBe(9);
    expect(morningRibbon.nowLabelFlipped).toBe(false);
    expect(morningRibbon.markers).toHaveLength(2);
    expect(morningRibbon.markers.map((marker) => marker.tone)).toEqual(["run", "next"]);

    const lateNow = Date.parse("2026-01-14T03:00:00.000Z"); // 10:00 PM EST on Jan 13
    const lateRibbon = buildRibbonModel({
      tasks: [morningRow],
      nowMs: lateNow,
      viewerTimeZone: "America/New_York",
      showZone: false,
      locale: "en-US",
    });
    expect(lateRibbon.endHour).toBe(24);
    expect(lateRibbon.nowLabelFlipped).toBe(true);
  });

  it("formats agenda metadata without duplicating the run timestamp", () => {
    const nowMs = Date.parse("2026-01-13T12:12:00.000Z");
    const passedRow = makeRow({
      status: "passed",
      project: "Harbor App",
      latest: makeRun({
        status: "succeeded",
        startedAt: "2026-01-13T11:48:00.000Z",
        completedAt: "2026-01-13T11:54:00.000Z",
      }),
    });
    const meta = buildAgendaMeta({
      row: passedRow,
      nowMs,
      viewerTimeZone: "America/New_York",
      showZone: false,
      locale: "en-US",
    });
    expect(meta.when).toBe("6:48 AM");
    expect(meta.subtitle).toBe("Desktop · Harbor App");
  });
});
