import {
  EnvironmentId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ScheduledTaskWebhookDeliveryId,
  ThreadId,
  type ScheduledTask,
  type ScheduledTaskRunSummary,
  type ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  MAX_EARLIER_ITEMS,
  canDecideApproval,
  canRetryTask,
  deriveAlmanacInboxModel,
  describeSkippedOutcome,
  formatInboxTime,
  isCommandDetail,
  updateAlmanacPreference,
  type AlmanacInboxInputProps,
} from "./AlmanacInbox.logic";
import type {
  AlmanacApproval,
  AlmanacEvidence,
  AlmanacPreferences,
  AlmanacTask,
} from "./AlmanacTypes";

const NOW = Date.parse("2027-01-13T12:12:00.000Z");

const DEFAULT_PREFS: AlmanacPreferences = {
  approval: { inbox: true, notify: true },
  failure: { inbox: true, notify: true },
  finished: { inbox: true, notify: false },
  skipped: { inbox: false, notify: false },
};

function makeRun(
  taskId: string,
  runId: string,
  number: number,
  overrides: Partial<ScheduledTaskRunSummary> = {},
): ScheduledTaskRunSummary {
  return {
    taskId: ScheduledTaskId.make(taskId),
    threadId: ThreadId.make(`thread-${runId}`),
    runId: RunId.make(runId),
    status: "completed",
    startedAt: "2027-01-13T11:40:00.000Z",
    completedAt: "2027-01-13T11:48:00.000Z",
    approvalCount: 0,
    number,
    ...overrides,
  };
}

function makeTaskRow(
  id: string,
  title: string,
  overrides: {
    readonly status?: AlmanacTask["status"];
    readonly runs?: readonly ScheduledTaskRunSummary[];
    readonly latest?: ScheduledTaskRunSummary | null;
    readonly canEdit?: boolean;
    readonly canRun?: boolean;
    readonly lastRunStatus?: ScheduledTask["lastRunStatus"];
    readonly lastRunError?: string | null;
    readonly lastRunAt?: string | null;
    readonly blockedByPolicy?: string;
    readonly threadId?: ThreadId | null;
    readonly timeZone?: string;
  } = {},
): AlmanacTask {
  const taskId = ScheduledTaskId.make(id);
  const runs = overrides.runs ?? [];
  const latest = overrides.latest !== undefined ? overrides.latest : (runs[0] ?? null);
  const task: ScheduledTask = {
    id: taskId,
    title,
    prompt: "Run the task.",
    sendMode: "queue",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "07:00", weekdays: [1, 2, 3, 4, 5] },
    projectId: ProjectId.make("proj-1"),
    threadId: overrides.threadId ?? null,
    workspaceStrategy: { type: "root" },
    modelSelection: {
      instanceId: "default",
      model: "test-model",
    } as ScheduledTask["modelSelection"],
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web" as ScheduledTask["creationSource"],
    createdAt: "2027-01-01T12:00:00.000Z",
    updatedAt: "2027-01-13T12:00:00.000Z",
    nextRunAt: "2027-01-14T12:00:00.000Z",
    lastRunAt: overrides.lastRunAt ?? latest?.startedAt ?? null,
    lastRunStatus: overrides.lastRunStatus ?? "succeeded",
    lastRunError: overrides.lastRunError ?? null,
    runCount: runs.length,
    ...(overrides.blockedByPolicy !== undefined
      ? { blockedByPolicy: overrides.blockedByPolicy }
      : {}),
  };
  return {
    key: `env-1:${id}`,
    task,
    environmentId: EnvironmentId.make("env-1"),
    machine: "Desktop",
    project: "Project A",
    agent: "Agent",
    timeZone: overrides.timeZone ?? "UTC",
    stamp: "np",
    status: overrides.status ?? "ready",
    scheduleLabel: "Weekdays at 7:00 AM",
    runs,
    latest,
    canEdit: overrides.canEdit ?? true,
    canRun: overrides.canRun ?? true,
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
    decide: () => {},
    stop: () => {},
    ...overrides,
  };
}

function makeProps(overrides: Partial<AlmanacInboxInputProps> = {}): AlmanacInboxInputProps {
  const defaultRow = makeTaskRow("t1", "Morning check", { status: "ready" });
  return {
    tasks: overrides.tasks ?? [defaultRow],
    machines: [],
    viewer: "Laptop",
    now: NOW,
    view: "inbox",
    selected: overrides.selected ?? defaultRow,
    run: null,
    deliveries: [],
    evidence: makeEvidence(),
    busy: false,
    open: () => {},
    onNew: () => {},
    onAdvanced: () => {},
    onToggle: () => {},
    onRun: () => {},
    onThread: () => {},
    refresh: () => {},
    skipped: [],
    preferences: DEFAULT_PREFS,
    onPreferences: () => {},
    ...overrides,
  };
}

function makeDelivery(
  taskId: string,
  id: string,
  outcome: ScheduledTaskWebhookDeliverySummary["outcome"],
  overrides: Partial<ScheduledTaskWebhookDeliverySummary> = {},
): ScheduledTaskWebhookDeliverySummary {
  return {
    id: ScheduledTaskWebhookDeliveryId.make(id),
    taskId: ScheduledTaskId.make(taskId),
    receivedAt: "2027-01-13T11:28:00.000Z",
    method: "POST",
    contentType: "application/json",
    bodyBytes: 128,
    outcome,
    signatureVerified: true,
    missingFields: [],
    error: null,
    ...overrides,
  };
}

describe("deriveAlmanacInboxModel", () => {
  it("prioritizes selected evidence.approval as focal, excludes it from earlier, and summarizes steps", () => {
    const approvalRun = makeRun("t1", "r42", 42, {
      status: "waiting",
      approvalCount: 1,
      completedAt: null,
      startedAt: "2027-01-13T12:11:00.000Z",
    });
    const failedRun = makeRun("t2", "r10", 10, {
      status: "failed",
      startedAt: "2027-01-13T07:05:00.000Z",
      completedAt: "2027-01-13T07:10:00.000Z",
    });
    const passedRun = makeRun("t3", "r84", 84, {
      status: "completed",
      startedAt: "2027-01-13T11:42:00.000Z",
      completedAt: "2027-01-13T11:48:00.000Z",
    });
    const selected = makeTaskRow("t1", "Morning checkout", {
      status: "waiting",
      runs: [approvalRun],
    });
    const failed = makeTaskRow("t2", "Nightly backup", {
      status: "failed",
      runs: [failedRun],
      lastRunStatus: "failed",
      lastRunError: "Disk full",
    });
    const passed = makeTaskRow("t3", "Review PRs", {
      status: "passed",
      runs: [passedRun],
    });
    const approval: AlmanacApproval = {
      id: "appr-1",
      title: "Allow phone tests?",
      detail: "vp run test:mobile",
      at: "2027-01-13T12:11:00.000Z",
      canDecide: true,
    };

    const model = deriveAlmanacInboxModel(
      makeProps({
        tasks: [selected, failed, passed],
        selected,
        run: approvalRun,
        evidence: makeEvidence({
          approval,
          steps: [
            { title: "s1", output: null, status: "completed", at: null, durationMs: null },
            { title: "s2", output: null, status: "passed", at: null, durationMs: null },
            { title: "s3", output: null, status: "running", at: null, durationMs: null },
          ],
        }),
      }),
    );

    expect(model.focal.kind).toBe("approval");
    expect(model.earlier.map((item) => item.row.task.id)).toEqual(["t3", "t2"]);
    expect(model.todayEarlierCount).toBe(2);
    expect(model.needsYouCount).toBe(2);
    expect(model.stepSummary).toEqual({
      passed: 2,
      total: 3,
      ticks: ["done", "done", "pending"],
    });

    const hidden = makeProps({
      tasks: [selected, failed, passed],
      selected,
      run: approvalRun,
      evidence: makeEvidence({ approval }),
      skipped: [{ row: selected, delivery: makeDelivery("t1", "d1", "filtered") }],
      preferences: {
        ...DEFAULT_PREFS,
        approval: { inbox: false, notify: true },
        failure: { inbox: false, notify: false },
        finished: { inbox: false, notify: false },
      },
    });
    expect(deriveAlmanacInboxModel(hidden)).toMatchObject({
      focal: { kind: "empty" },
      earlier: [],
      hiddenByPreferencesCount: 4,
      needsYouCount: 0,
      anyNotifyEnabled: true,
    });
    expect(canDecideApproval(hidden)).toBe(false);
    expect(
      deriveAlmanacInboxModel({
        ...hidden,
        preferences: updateAlmanacPreference(hidden.preferences, "failure", "inbox", true),
      }),
    ).toMatchObject({
      focal: { kind: "failure", row: failed },
      earlier: [],
      hiddenByPreferencesCount: 3,
      needsYouCount: 1,
    });
  });

  it("falls back to approval_unavailable, failure, done, and empty without fabricating data", () => {
    const waiting = makeTaskRow("t1", "Waiting task", {
      status: "waiting",
      runs: [makeRun("t1", "r1", 1, { status: "waiting", approvalCount: 1, completedAt: null })],
    });
    expect(
      deriveAlmanacInboxModel(makeProps({ tasks: [waiting], selected: waiting })).focal.kind,
    ).toBe("approval_unavailable");

    const idle = makeTaskRow("t0", "Idle task", { status: "ready" });
    const failed = makeTaskRow("t2", "Broken task", {
      status: "failed",
      runs: [makeRun("t2", "r2", 2, { status: "failed" })],
      lastRunStatus: "failed",
      lastRunError: "Exit 1",
    });
    const passed = makeTaskRow("t3", "Done task", {
      status: "passed",
      runs: [makeRun("t3", "r3", 3, { status: "completed" })],
    });

    const failureFallback = deriveAlmanacInboxModel(
      makeProps({ tasks: [idle, failed, passed], selected: idle }),
    );
    expect(failureFallback.focal.kind).toBe("failure");
    if (failureFallback.focal.kind === "failure") {
      expect(failureFallback.focal.row.task.id).toBe("t2");
      expect(failureFallback.focal.detail).toBe("Exit 1");
    }

    const doneFallback = deriveAlmanacInboxModel(
      makeProps({
        tasks: [idle, failed, passed],
        selected: idle,
        preferences: { ...DEFAULT_PREFS, failure: { inbox: false, notify: false } },
      }),
    );
    expect(doneFallback.focal.kind).toBe("done");
    expect(doneFallback.stepSummary).toBeNull();

    const emptyModel = deriveAlmanacInboxModel(
      makeProps({
        tasks: [idle],
        selected: idle,
      }),
    );
    expect(emptyModel.focal.kind).toBe("empty");
    expect(emptyModel.needsYouCount).toBe(0);

    for (const [row, notice] of [
      [waiting, "approval"],
      [failed, "failure"],
      [passed, "finished"],
    ] as const) {
      for (const run of [null, row.latest]) {
        const hidden = deriveAlmanacInboxModel(
          makeProps({
            tasks: [row],
            selected: row,
            run,
            preferences: updateAlmanacPreference(DEFAULT_PREFS, notice, "inbox", false),
          }),
        );
        expect(hidden.focal.kind).toBe("empty");
        expect(hidden.needsYouCount).toBe(0);
        expect(hidden.hiddenByPreferencesCount).toBe(1);
      }
    }
  });

  it("shows loading or error state instead of false empty when evidence is pending or failed", () => {
    const idle = makeTaskRow("t1", "Task", { status: "ready" });
    expect(
      deriveAlmanacInboxModel(
        makeProps({ tasks: [idle], selected: idle, evidence: makeEvidence({ loading: true }) }),
      ).focal.kind,
    ).toBe("loading");
    expect(
      deriveAlmanacInboxModel(
        makeProps({
          tasks: [idle],
          selected: idle,
          evidence: makeEvidence({ error: "Network offline" }),
        }),
      ).focal.kind,
    ).toBe("error");
  });

  it("filters skipped deliveries by preference, deduplicates them, and counts hidden items", () => {
    const selected = makeTaskRow("t1", "Webhook task", { status: "ready" });
    const delivery = makeDelivery("t1", "d1", "filtered", {
      error: "Draft ignored",
    });

    const hiddenModel = deriveAlmanacInboxModel(
      makeProps({
        tasks: [selected],
        selected,
        skipped: [
          { row: selected, delivery },
          { row: selected, delivery },
        ],
        preferences: { ...DEFAULT_PREFS, skipped: { inbox: false, notify: false } },
      }),
    );
    expect(hiddenModel.earlier).toHaveLength(0);
    expect(hiddenModel.hiddenByPreferencesCount).toBe(1);

    const shownModel = deriveAlmanacInboxModel(
      makeProps({
        tasks: [selected],
        selected,
        skipped: [
          { row: selected, delivery },
          { row: selected, delivery },
        ],
        preferences: { ...DEFAULT_PREFS, skipped: { inbox: true, notify: false } },
      }),
    );
    expect(shownModel.earlier).toHaveLength(1);
    expect(shownModel.earlier[0]?.kind).toBe("skipped");
    expect(shownModel.needsYouCount).toBe(0);
  });

  it("caps earlier rows while keeping totalMatchingEarlier accurate", () => {
    const selected = makeTaskRow("t0", "Primary", { status: "ready" });
    const tasks = [selected];
    for (let index = 1; index <= MAX_EARLIER_ITEMS + 5; index += 1) {
      tasks.push(
        makeTaskRow(`t${index}`, `Task ${index}`, {
          status: "passed",
          runs: [
            makeRun(`t${index}`, `r${index}`, index, {
              completedAt: `2027-01-13T10:${String(index).padStart(2, "0")}:00.000Z`,
            }),
          ],
        }),
      );
    }

    const model = deriveAlmanacInboxModel(makeProps({ tasks, selected }));
    expect(model.earlier).toHaveLength(MAX_EARLIER_ITEMS);
    // One passed task is promoted to focal done; the rest remain in earlier.
    expect(model.totalMatchingEarlier).toBe(MAX_EARLIER_ITEMS + 4);
  });

  it("surfaces older runs that still have pending approvals", () => {
    const olderApproval = makeRun("t1", "r10", 10, {
      status: "waiting",
      approvalCount: 1,
      startedAt: "2027-01-12T10:00:00.000Z",
      completedAt: null,
    });
    const newerPassed = makeRun("t1", "r11", 11, {
      status: "completed",
      startedAt: "2027-01-13T10:00:00.000Z",
      completedAt: "2027-01-13T10:05:00.000Z",
    });
    const row = makeTaskRow("t1", "Deploy", {
      status: "passed",
      runs: [newerPassed, olderApproval],
      latest: newerPassed,
    });

    const model = deriveAlmanacInboxModel(makeProps({ tasks: [row], selected: row }));
    expect(model.focal.kind).toBe("done");
    expect(model.earlier.map((item) => item.kind)).toEqual(["approval"]);
    expect(model.needsYouCount).toBe(1);
  });
});

describe("guards and helpers", () => {
  it("guards approval decisions and retries against read-only, policy blocks, and busy state", () => {
    const approval: AlmanacApproval = {
      id: "a1",
      title: "Allow?",
      detail: "vp test",
      at: null,
      canDecide: true,
    };
    expect(canDecideApproval(makeProps({ evidence: makeEvidence({ approval }) }))).toBe(true);
    expect(
      canDecideApproval(
        makeProps({ evidence: makeEvidence({ approval: { ...approval, canDecide: false } }) }),
      ),
    ).toBe(false);
    expect(canDecideApproval(makeProps({ busy: true, evidence: makeEvidence({ approval }) }))).toBe(
      false,
    );
    expect(canDecideApproval(makeProps({ evidence: makeEvidence({ approval, busy: true }) }))).toBe(
      false,
    );

    expect(canRetryTask(makeTaskRow("t1", "A", { canRun: true }), false)).toBe(true);
    expect(canRetryTask(makeTaskRow("t1", "A", { canRun: false }), false)).toBe(false);
    expect(
      canRetryTask(makeTaskRow("t1", "A", { canRun: true, blockedByPolicy: "Blocked" }), false),
    ).toBe(false);
    expect(canRetryTask(makeTaskRow("t1", "A", { canRun: true }), true)).toBe(false);
  });

  it("classifies command details, updates preferences immutably, and formats skipped outcomes", () => {
    expect(isCommandDetail("vp run test:mobile")).toBe(true);
    expect(isCommandDetail("Runs the mobile tests after desktop checks pass.")).toBe(false);
    expect(isCommandDetail("line1\nline2")).toBe(false);

    const next = updateAlmanacPreference(DEFAULT_PREFS, "skipped", "inbox", true);
    expect(next.skipped.inbox).toBe(true);
    expect(DEFAULT_PREFS.skipped.inbox).toBe(false);
    expect(next.skipped.notify).toBe(false);

    expect(describeSkippedOutcome(makeDelivery("t1", "d1", "rejected_signature")).tone).toBe(
      "wait",
    );
    expect(describeSkippedOutcome(makeDelivery("t1", "d2", "duplicate")).tone).toBe("mute");
    expect(
      describeSkippedOutcome(makeDelivery("t1", "d3", "custom_future_outcome", { error: "Reason" }))
        .detail,
    ).toBe("Reason");

    expect(formatInboxTime("not-a-date", NOW, "UTC", "en-US")).toBeNull();
    expect(formatInboxTime("2027-01-13T12:11:00.000Z", NOW, "UTC", "en-US")).toContain("12:11");
    expect(formatInboxTime("2027-01-12T12:11:00.000Z", NOW, "UTC", "en-US")).toContain("Jan 12");
    expect(
      formatInboxTime("2027-01-13T12:11:00.000Z", NOW, "Invalid/Zone", "en-US"),
    ).not.toBeNull();
  });
});
