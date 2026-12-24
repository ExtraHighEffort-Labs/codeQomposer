import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ScheduledTaskWebhookDeliveryId,
  type ScheduledTask,
  type ScheduledTaskSchedule,
  type ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { AlmanacTask } from "./AlmanacTypes";
import {
  areAllDeliveriesToday,
  buildTriggerFacts,
  buildWebhookChartModel,
  canSendWebhookTest,
  countStartedRuns,
  formatByteCount,
  formatDeliveryTimestamp,
  presentWebhookDelivery,
  resolveWebhookEndpointState,
  resolveWebhookEyebrow,
  resolveWebhookStatusChip,
  resolveWebhookSubtitle,
  sortDeliveriesNewestFirst,
} from "./AlmanacWebhook.logic";

const NOW = Date.parse("2026-12-18T14:30:00.000Z");

function makeTask(options?: {
  readonly enabled?: boolean;
  readonly schedule?: ScheduledTaskSchedule;
  readonly webhook?: ScheduledTask["webhook"];
  readonly blockedByPolicy?: string;
  readonly canEdit?: boolean;
  readonly status?: AlmanacTask["status"];
}): AlmanacTask {
  const schedule: ScheduledTaskSchedule = options?.schedule ?? {
    type: "webhook",
    signature: null,
  };
  const baseTask: ScheduledTask = {
    id: ScheduledTaskId.make("task:hook-1"),
    title: "Inbound webhook",
    prompt: "Handle {{body}}",
    sendMode: "queue",
    enabled: options?.enabled ?? true,
    schedule,
    projectId: ProjectId.make("proj:1"),
    threadId: null,
    workspaceStrategy: { type: "worktree", baseRef: "main" },
    modelSelection: {
      instanceId: ProviderInstanceId.make("inst-1"),
      model: "test-model",
    },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
    ...(options?.webhook === undefined ? {} : { webhook: options.webhook }),
    ...(options?.blockedByPolicy === undefined ? {} : { blockedByPolicy: options.blockedByPolicy }),
  };
  return {
    key: "env:1:task:hook-1",
    task: baseTask,
    environmentId: EnvironmentId.make("env:1"),
    machine: "Workstation",
    project: "Acme App",
    agent: "Builder",
    timeZone: "UTC",
    stamp: "np",
    status: options?.status ?? (baseTask.enabled ? "ready" : "paused"),
    scheduleLabel: "When a service calls",
    runs: [],
    latest: null,
    canEdit: options?.canEdit ?? true,
    canRun: options?.canEdit ?? true,
  };
}

function makeDelivery(
  id: string,
  overrides?: Partial<ScheduledTaskWebhookDeliverySummary>,
): ScheduledTaskWebhookDeliverySummary {
  return {
    id: ScheduledTaskWebhookDeliveryId.make(id),
    taskId: ScheduledTaskId.make("task:hook-1"),
    receivedAt: "2026-12-18T14:00:00.000Z",
    method: "POST",
    contentType: "application/json",
    bodyBytes: 256,
    outcome: "accepted",
    signatureVerified: false,
    missingFields: [],
    error: null,
    ...overrides,
  };
}

describe("AlmanacWebhook.logic", () => {
  it("defaults to unsigned state without claiming secret or signature verification", () => {
    const selected = makeTask({
      webhook: {
        path: "/api/hooks/secret-token",
        url: "https://example.test/secret",
        hasSecret: false,
      },
    });
    const endpoint = resolveWebhookEndpointState(selected.task);
    const facts = buildTriggerFacts(selected.task);
    const chart = buildWebhookChartModel(selected, [], {
      now: NOW,
      timestampFormat: "12-hour",
    });

    expect(endpoint.kind).toBe("unsigned");
    expect(endpoint.tone).toBe("mute");
    expect(endpoint.title).not.toContain("Protected");
    expect(resolveWebhookEyebrow(selected)).toContain("URL token");
    expect(facts.find((fact) => fact.key === "signature")?.value).toContain("Unsigned");
    expect(facts.find((fact) => fact.key === "filters-none")?.value).toBe("All requests");
    expect(facts.find((fact) => fact.key === "repeats")?.value).toBe("Every matching request");
    expect(chart.signatureState).toBe("unsigned");
    expect(chart.latestAccepted).toBeNull();
    expect(chart.latestSkipped).toBeNull();
    // Hidden endpoint path and URL must never leak into rendered fact text.
    const serializedFacts = JSON.stringify(facts) + JSON.stringify(endpoint);
    expect(serializedFacts).not.toContain("secret-token");
    expect(serializedFacts).not.toContain("example.test");
  });

  it("warns when signature verification is enabled without a stored signing secret", () => {
    const selected = makeTask({
      schedule: {
        type: "webhook",
        signature: { header: "x-custom-sig", encoding: "hex", prefix: "sha256=" },
      },
      webhook: { path: "/api/hooks/x", url: null, hasSecret: false },
    });
    const endpoint = resolveWebhookEndpointState(selected.task);
    const chart = buildWebhookChartModel(selected, [], {
      now: NOW,
      timestampFormat: "24-hour",
    });
    const facts = buildTriggerFacts(selected.task);

    expect(endpoint.kind).toBe("missing_secret");
    expect(endpoint.tone).toBe("warn");
    expect(chart.signatureState).toBe("missing_secret");
    expect(facts.find((fact) => fact.key === "signature-header")?.value).toBe("x-custom-sig");
  });

  it("reports paused and policy-blocked states honestly", () => {
    const paused = makeTask({
      enabled: false,
      webhook: { path: "/api/hooks/x", url: null, hasSecret: true },
      schedule: {
        type: "webhook",
        signature: { header: "x-sig", encoding: "base64", prefix: "" },
      },
    });
    expect(resolveWebhookStatusChip(paused)).toMatchObject({ tone: "mute", label: "Paused" });
    expect(resolveWebhookEndpointState(paused.task).kind).toBe("paused");
    expect(resolveWebhookSubtitle(paused)).toContain("paused");
    expect(
      buildWebhookChartModel(paused, [], { now: NOW, timestampFormat: "12-hour" }).gateLabel,
    ).toContain("Paused");

    const blocked = makeTask({
      enabled: true,
      blockedByPolicy: "Webhooks are disabled by organization policy.",
      webhook: { path: "/api/hooks/x", url: null, hasSecret: true },
    });
    expect(resolveWebhookStatusChip(blocked)).toMatchObject({ tone: "fail", label: "Blocked" });
    expect(resolveWebhookEndpointState(blocked.task)).toMatchObject({
      kind: "blocked",
      tone: "warn",
      detail: "Webhooks are disabled by organization policy.",
    });
  });

  it("renders arbitrary filter expressions, dedupe templates, and max age limits", () => {
    const selected = makeTask({
      schedule: {
        type: "webhook",
        signature: { header: "x-hook-sig", encoding: "hex", prefix: "v1=" },
        maxDeliveryAgeMinutes: 120,
        dedupe: {
          replayKey: "{{headers.x-event-id}}",
          coalesceKey: "{{body.item.id}}",
          coalesceWindowSeconds: 90,
        },
        filters: [
          { path: "body.event", op: "equals", value: "invoice.paid" },
          { path: "body.region", op: "in", value: ["us", "eu"] },
          { path: "headers.x-env", op: "notEquals", value: "sandbox" },
          { path: "body.ref", op: "startsWith", value: "refs/tags/" },
          { path: "query.retry", op: "exists" },
        ],
      },
      webhook: { path: "/api/hooks/x", url: null, hasSecret: true },
    });

    const facts = buildTriggerFacts(selected.task);
    const filterFacts = facts.filter((fact) => fact.isFilter);
    expect(filterFacts.map((fact) => [fact.label, fact.value])).toEqual([
      ["body.event", "equals invoice.paid"],
      ["body.region", "in us, eu"],
      ["headers.x-env", "not sandbox"],
      ["body.ref", "starts with refs/tags/"],
      ["query.retry", "exists"],
    ]);
    expect(facts.find((fact) => fact.key === "repeats")?.value).toBe("Dedupe & combine (90s)");
    expect(facts.find((fact) => fact.key === "max-age")?.value).toBe("2 hours");
    expect(resolveWebhookEndpointState(selected.task).kind).toBe("signed");
    expect(
      buildWebhookChartModel(selected, [], { now: NOW, timestampFormat: "12-hour" }).filterLabel,
    ).toBe("5 filters must match");
  });

  it("only describes a GitHub pull request when the filters require that event", () => {
    const selected = makeTask({
      schedule: {
        type: "webhook",
        signature: null,
        filters: [
          { path: "headers.x-github-event", op: "equals", value: "pull_request" },
          { path: "body.action", op: "in", value: ["opened", "reopened"] },
          { path: "body.pull_request.base.ref", op: "equals", value: "release" },
          { path: "body.pull_request.draft", op: "equals", value: "false" },
        ],
      },
    });
    expect(
      buildWebhookChartModel(selected, [], { now: NOW, timestampFormat: "12-hour" }),
    ).toMatchObject({ sourceTag: "pull_request", filterLabel: "Against release, not a draft" });
    expect(
      buildTriggerFacts(selected.task).find((fact) => fact.label === "Base branch")?.value,
    ).toBe("release");
    expect(resolveWebhookEndpointState(selected.task).kind).toBe("unsigned");
  });

  it("gates sending a test delivery on permissions, edit access, endpoint, policy, and busy state", () => {
    const ready = makeTask({
      enabled: false,
      webhook: { path: "/api/hooks/x", url: null, hasSecret: false },
    });
    expect(canSendWebhookTest(ready, { hasPermission: true, busy: false, testing: false })).toBe(
      true,
    );
    expect(canSendWebhookTest(ready, { hasPermission: false, busy: false, testing: false })).toBe(
      false,
    );
    expect(canSendWebhookTest(ready, { hasPermission: true, busy: true, testing: false })).toBe(
      false,
    );
    expect(canSendWebhookTest(ready, { hasPermission: true, busy: false, testing: true })).toBe(
      false,
    );

    const readOnly = makeTask({
      canEdit: false,
      webhook: { path: "/api/hooks/x", url: null, hasSecret: false },
    });
    expect(canSendWebhookTest(readOnly, { hasPermission: true, busy: false, testing: false })).toBe(
      false,
    );

    const missingEndpoint = makeTask({ webhook: undefined });
    expect(
      canSendWebhookTest(missingEndpoint, { hasPermission: true, busy: false, testing: false }),
    ).toBe(false);

    const blocked = makeTask({
      blockedByPolicy: "Blocked",
      webhook: { path: "/api/hooks/x", url: null, hasSecret: true },
    });
    expect(canSendWebhookTest(blocked, { hasPermission: true, busy: false, testing: false })).toBe(
      false,
    );
  });

  it("maps actual delivery outcomes without fabricating verification or hiding test issues", () => {
    const options = {
      signatureConfigured: true,
      now: NOW,
      timeZone: "UTC",
      timestampFormat: "24-hour" as const,
    };

    const accepted = presentWebhookDelivery(
      makeDelivery("d1", { outcome: "accepted", signatureVerified: true }),
      options,
    );
    expect(accepted).toMatchObject({
      chipLabel: "Accepted",
      chipTone: "ok",
      highlight: true,
      signatureLabel: "Verified",
    });

    const queued = presentWebhookDelivery(
      makeDelivery("d2", { outcome: "accepted", pendingWindow: true, signatureVerified: false }),
      options,
    );
    expect(queued).toMatchObject({
      chipLabel: "Waiting",
      chipTone: "wait",
      highlight: false,
      signatureLabel: "Not verified",
    });

    const testWithIssue = presentWebhookDelivery(
      makeDelivery("d3", {
        outcome: "test",
        signatureVerified: false,
        error: "Task is paused; live webhook deliveries are currently rejected.",
      }),
      options,
    );
    expect(testWithIssue).toMatchObject({
      chipLabel: "Test",
      chipTone: "wait",
      highlight: false,
      subtitle: "Signature not verified · checks reported issues",
    });

    const rejected = presentWebhookDelivery(
      makeDelivery("d4", { outcome: "rejected_signature", signatureVerified: false }),
      options,
    );
    expect(rejected).toMatchObject({
      chipLabel: "Rejected",
      chipTone: "fail",
      signatureLabel: "Failed",
    });

    const filtered = presentWebhookDelivery(
      makeDelivery("d5", { outcome: "filtered", error: "Filter 1 (body.type) did not match." }),
      { ...options, signatureConfigured: false },
    );
    expect(filtered).toMatchObject({
      chipLabel: "Skipped",
      chipTone: "wait",
      subtitle: "Filter 1 (body.type) did not match.",
      signatureLabel: "Not configured",
    });

    const failed = presentWebhookDelivery(
      makeDelivery("d6", { outcome: "dispatch_failed", error: "Secret leak guard raw details" }),
      options,
    );
    expect(failed.chipTone).toBe("fail");
    // List row stays concise until the user explicitly opens the drill-down.
    expect(failed.subtitle).toBe("Error recorded · open for details");

    const future = presentWebhookDelivery(
      makeDelivery("d7", { outcome: "custom_future_outcome" }),
      { ...options, signatureConfigured: false },
    );
    expect(future.chipLabel).toBe("custom future outcome");
  });

  it("sorts deliveries newest-first, counts started runs, and detects same-day logs", () => {
    const older = makeDelivery("old", {
      receivedAt: "2026-12-17T22:00:00.000Z",
      outcome: "filtered",
    });
    const newest = makeDelivery("new", {
      receivedAt: "2026-12-18T14:20:00.000Z",
      outcome: "accepted",
      signatureVerified: true,
    });
    const queued = makeDelivery("queued", {
      receivedAt: "2026-12-18T14:10:00.000Z",
      outcome: "accepted",
      pendingWindow: true,
    });
    const testRow = makeDelivery("test", {
      receivedAt: "2026-12-18T14:25:00.000Z",
      outcome: "test",
    });

    const ordered = sortDeliveriesNewestFirst([older, newest, queued, testRow]);
    expect(ordered.map((item) => item.id)).toEqual(["test", "new", "queued", "old"]);
    expect(countStartedRuns(ordered)).toBe(1);
    expect(areAllDeliveriesToday([newest, queued], NOW, "UTC")).toBe(true);
    expect(areAllDeliveriesToday(ordered, NOW, "UTC")).toBe(false);
    expect(areAllDeliveriesToday([], NOW, "UTC")).toBe(false);
    expect(formatByteCount(512)).toBe("512 B");
    expect(formatByteCount(1536)).toBe("1.5 KB");

    const chart = buildWebhookChartModel(makeTask(), ordered, {
      now: NOW,
      timestampFormat: "24-hour",
    });
    expect(chart.latestAccepted?.label).toBe("Accepted");
    expect(chart.latestSkipped?.label).toBe("Skipped");
    expect(chart.latestSkipped?.time).toBe("Yesterday");
    expect(formatDeliveryTimestamp(newest.receivedAt, "24-hour", "UTC")).toContain("14:20");
    expect(formatDeliveryTimestamp(newest.receivedAt, "24-hour", "America/New_York")).toContain(
      "09:20",
    );
  });
});
