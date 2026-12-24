import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ModelResult } from "../chat/modelResult.logic";
import {
  basenameOf,
  checkCounts,
  inboxRows,
  liveRunRows,
  runMatcher,
  progressTicks,
  summarizeAccount,
} from "./RunsInbox.logic";
import type { RunAttempt, RunGroup, RunItem, RunStatus } from "./types";
import { buildRunGroups, liveStopTarget, savedRunPick } from "./runGroups.logic";

function makeEntry(overrides: Partial<ProviderInstanceEntry> = {}): ProviderInstanceEntry {
  const instanceId = overrides.instanceId ?? ProviderInstanceId.make("claude-work");
  return {
    instanceId,
    driverKind: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude Work",
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: false,
    isAvailable: true,
    models: [
      {
        slug: "opus-5.5",
        name: "Opus 5.5",
        isCustom: false,
        capabilities: null,
      },
    ],
    snapshot: {
      instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", label: "Team plan" },
      checkedAt: "2026-12-18T16:00:00.000Z" as never,
      models: [],
      slashCommands: [],
      skills: [],
    },
    ...overrides,
  };
}

function makeShell(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    environmentId: EnvironmentId.make("desktop"),
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("proj-1"),
    title: "Choose a room",
    providerInstanceId: ProviderInstanceId.make("claude-work"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claude-work"),
      model: "opus-5.5",
    },
    runtimeMode: "auto-accept-edits" as never,
    interactionMode: "default" as never,
    branch: "rooms/claude",
    worktreePath: null,
    lineage: { relationshipToParent: "root", parentThreadId: null } as never,
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    workflowRun: null,
    handoff: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: "2026-12-18T16:00:00.000Z",
    updatedAt: "2026-12-18T16:12:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: {} as OrchestrationV2ThreadShell,
    ...overrides,
  };
}

function makeAttempt(
  overrides: Partial<RunAttempt> & { readonly result?: Partial<ModelResult> } = {},
): RunAttempt {
  const { result, ...rest } = overrides;
  const fullResult: ModelResult | null = result
    ? {
        runId: RunId.make("run-1"),
        status: "completed",
        prompt: "Build room cards",
        answer: "",
        startedAt: "2026-12-18T16:05:00.000Z",
        elapsedMs: 60_000,
        inputTokens: null,
        outputTokens: null,
        filesReported: true,
        files: [],
        moreFiles: 0,
        checks: [],
        ...result,
      }
    : null;
  return {
    row: {
      run: {
        threadId: ThreadId.make("thread-1"),
        messageId: MessageId.make("msg-1"),
        instanceId: ProviderInstanceId.make("claude-work"),
        model: "opus-5.5",
      },
      ref: { environmentId: EnvironmentId.make("desktop"), threadId: ThreadId.make("thread-1") },
      result: fullResult,
      shell: makeShell(),
      entry: makeEntry(),
      label: "Claude Work",
      agent: "Claude Work",
      model: "Opus 5.5",
      version: null,
    },
    status: "ready",
    reason: null,
    limited: false,
    resetAt: null,
    canResume: false,
    checkpointAt: null,
    lastFile: null,
    steps: [],
    pending: [],
    ...rest,
  };
}

function makeRun(key: string, status: RunStatus, overrides: Partial<RunItem> = {}): RunItem {
  const attempt = overrides.current ?? makeAttempt({ status });
  return {
    key,
    shell: makeShell({ id: ThreadId.make(key) }),
    agent: "Claude Work",
    model: "Opus 5.5",
    entry: makeEntry(),
    status,
    limited: false,
    resetAt: null,
    attempts: [attempt],
    current: attempt,
    picked: false,
    ...overrides,
  };
}

function makeGroup(
  key: string,
  runs: readonly RunItem[],
  overrides: Partial<RunGroup> = {},
): RunGroup {
  return {
    key,
    project: "North Pier",
    projectKey: "desktop:proj-1",
    machine: "HomeStudio",
    title: "Choose a room",
    prompt: "Help guests compare rooms and see the full price.",
    comparison: {
      environmentId: EnvironmentId.make("desktop"),
      projectId: ProjectId.make("proj-1"),
      branch: "main",
      baseCommit: "8c41e2a1234567890",
      startFromOrigin: false,
      runs: [],
      picked: null,
    },
    runs,
    ...overrides,
  };
}

it("restores only a visible comparison and keeps identically named threads on other machines separate", () => {
  const base = makeShell();
  const original = makeShell({
    source: { ...base.source, title: base.title },
    latestRun: {
      runId: RunId.make("run-1"),
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: null,
      assistantMessageId: null,
    },
  });
  const other = {
    ...original,
    environmentId: EnvironmentId.make("laptop"),
    hasPendingUserInput: true,
  };
  const picked = {
    ...makeGroup("test", []).comparison!,
    runs: [makeAttempt().row.run],
    picked: original.id,
  };
  const assemble = (shell: EnvironmentThreadShell) =>
    buildRunGroups(
      [shell, other, { ...original, id: ThreadId.make("settled"), settledAt: original.updatedAt }],
      [picked],
      (member) => ({
        project: "North Pier",
        projectKey: member.environmentId,
        machine: member.environmentId,
      }),
      () => makeEntry(),
    );
  const groups = assemble(original);
  expect(groups).toHaveLength(2);
  const saved = groups.find((group) => group.comparison !== null)!;
  expect(savedRunPick(groups, null)).toBeNull();
  expect(savedRunPick(groups, saved.key)?.run.shell).toBe(original);
  const afterArchive = assemble({ ...original, archivedAt: original.updatedAt });
  expect(afterArchive).toHaveLength(1);
  expect(savedRunPick(afterArchive, saved.key)).toBeNull();
  expect(afterArchive[0]?.runs[0]?.shell).toBe(other);
});

it("targets only the displayed active run when stopping after an update or host change", () => {
  const base = makeShell();
  const runtime = {
    activeRunId: RunId.make("run-active"),
    status: "running" as const,
    providerInstanceId: base.providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: base.updatedAt,
  };
  const shown = { ...base, runtime };
  expect(liveStopTarget(shown, shown)).toEqual({
    environmentId: base.environmentId,
    input: { threadId: base.id, runId: runtime.activeRunId },
  });
  expect(
    liveStopTarget(shown, { ...shown, environmentId: EnvironmentId.make("remote") }),
  ).toBeNull();
  expect(liveStopTarget(shown, { ...shown, id: ThreadId.make("sibling") })).toBeNull();
  expect(
    liveStopTarget(shown, {
      ...shown,
      runtime: { ...runtime, activeRunId: RunId.make("replacement") },
    }),
  ).toBeNull();
  expect(liveStopTarget(shown, { ...shown, hasPendingUserInput: true })).toBeNull();
});

describe("runMatcher", () => {
  it("matches across project, thread title, provider, model, branch, prompt, and files", () => {
    const attempt = makeAttempt({
      lastFile: "src/rooms/RoomCard.tsx",
      result: {
        prompt: "Compare nightly stay pricing",
        files: [{ path: "src/prices/prices.test.ts", additions: 12, deletions: 0 }],
      },
    });
    const run = makeRun("r1", "needs", {
      agent: "Claude Work",
      model: "Opus 5.5",
      shell: makeShell({
        title: "Room selector",
        branch: "rooms/claude",
      }),
      attempts: [attempt],
      current: attempt,
    });
    const group = makeGroup("g1", [run], {
      project: "North Pier",
      title: "Compare rooms",
      prompt: "Full stay total on every room",
    });

    for (const query of [
      "north",
      "selector",
      "claude",
      "opus",
      "rooms/claude",
      "nightly pricing",
      "prices.test.ts",
      "roomcard.tsx",
    ]) {
      expect(runMatcher(query)(group, run), query).toBe(true);
    }
    expect(runMatcher("north nonexistent")(group, run)).toBe(false);
  });
});

describe("inboxRows", () => {
  it("counts stopped runs separately and filters and sorts needs-you first with picked ahead of working", () => {
    const needs = makeRun("needs-1", "needs", {
      shell: makeShell({ id: ThreadId.make("needs-1"), updatedAt: "2026-12-18T16:10:00.000Z" }),
    });
    const picked = makeRun("picked-1", "ready", {
      picked: true,
      shell: makeShell({ id: ThreadId.make("picked-1"), updatedAt: "2026-12-18T16:11:00.000Z" }),
    });
    const working = makeRun("work-1", "working", {
      shell: makeShell({ id: ThreadId.make("work-1"), updatedAt: "2026-12-18T16:15:00.000Z" }),
    });
    const stopped = makeRun("stop-1", "stopped", {
      shell: makeShell({ id: ThreadId.make("stop-1"), updatedAt: "2026-12-18T16:08:00.000Z" }),
    });

    const groups = [
      makeGroup("g-work", [working], { project: "Glasshouse", projectKey: "p2" }),
      makeGroup("g-stop", [stopped], { project: "Archive", projectKey: "p3" }),
      makeGroup("g-pick", [picked], { project: "Harbor", projectKey: "p4" }),
      makeGroup("g-needs", [needs], { project: "North Pier", projectKey: "p1" }),
    ];

    const input = {
      groups,
      query: "",
      filter: "all",
      sort: "needs",
      focus: null,
      scopedToProject: false,
    } as const;
    const listed = inboxRows(input);
    expect(listed.counts).toEqual({ all: 4, needs: 1, working: 1, ready: 1, stopped: 1 });
    expect(listed.listedGroups.map(({ group }) => group.key)).toEqual([
      "g-needs",
      "g-pick",
      "g-work",
      "g-stop",
    ]);
    expect(
      inboxRows({ ...input, sort: "recent" }).listedGroups.map(({ group }) => group.key),
    ).toEqual(["g-work", "g-pick", "g-needs", "g-stop"]);
    const stoppedOnly = inboxRows({ ...input, filter: "stopped", focus: groups[3]! });
    expect(stoppedOnly.listedGroups.map(({ group }) => group.key)).toEqual(["g-stop"]);
    expect(stoppedOnly.elsewhere.map(({ group }) => group.key)).toEqual(["g-work"]);
    const scoped = inboxRows({ ...input, focus: groups[3]!, scopedToProject: true });
    expect(scoped.visibleFocusedRuns).toEqual([needs]);
    expect(scoped.counts.all).toBe(1);
    expect(scoped.otherProjectMatches).toBe(3);
    expect(scoped.elsewhere.map(({ run }) => run.key)).toEqual(["work-1"]);

    const failed = makeRun("failed", "stopped", {
      shell: makeShell({
        latestRun: {
          runId: RunId.make("failed"),
          status: "failed",
          requestedAt: null,
          startedAt: null,
          completedAt: null,
          assistantMessageId: null,
        },
      }),
    });
    const compared = makeGroup("compared", [needs, working, failed]);
    const live = liveRunRows([compared, groups[1]!, groups[2]!], "", "", "recent");
    expect(live.rows.map(({ run, status }) => [run.key, status])).toEqual([
      ["work-1", "working"],
      ["failed", "failed"],
      ["picked-1", "ready"],
      ["needs-1", "needs"],
      ["stop-1", "stopped"],
    ]);
    expect(live.counts).toEqual({ all: 5, working: 1, needs: 1, failed: 1, ready: 1, stopped: 1 });
    const filtered = liveRunRows(
      [compared, ...groups.slice(1, 3)],
      "Claude",
      compared.projectKey,
      "needs",
    );
    expect(filtered.rows.map((row) => row.run.key)).toEqual(["needs-1", "work-1", "failed"]);
    expect([...filtered.projects.keys()]).toEqual([compared.projectKey, "p3", "p4"]);
  });
});

describe("progressTicks and checks", () => {
  it("returns null when no steps or pending work are reported instead of fabricating progress", () => {
    expect(progressTicks(makeAttempt({ steps: [], pending: [] }), "working")).toBeNull();
  });

  it("caps display ticks while preserving real done/total and tone", () => {
    const many = makeAttempt({
      steps: Array.from({ length: 15 }, () => ({
        title: "Check",
        at: null,
        status: "done" as const,
      })),
      pending: ["Build"],
    });
    expect(progressTicks(many, "working")).toMatchObject({
      done: 15,
      total: 16,
      cappedTotal: 8,
      currentIndex: 7,
    });
    const attempt = makeAttempt({
      limited: true,
      steps: [
        { title: "One", at: null, status: "done" },
        { title: "Two", at: null, status: "done" },
        { title: "Three", at: null, status: "failed" },
      ],
      pending: ["Type check", "Tests"],
    });
    expect(progressTicks(attempt, "needs")).toEqual({
      total: 5,
      cappedTotal: 5,
      done: 2,
      filled: 2,
      currentIndex: 2,
      tone: "amber",
    });
    expect(
      checkCounts([
        { name: "types", status: "passed" },
        { name: "lint", status: "failed" },
        { name: "build", status: "unknown" },
      ]),
    ).toEqual({ passed: 1, failed: 1, unknown: 1, total: 3 });
    expect(basenameOf("C:\\repo\\src\\RoomCard.tsx")).toBe("RoomCard.tsx");
  });
});

describe("summarizeAccount", () => {
  it("scopes active counts by environment and detects limits from usage windows or runs", () => {
    const claude = makeEntry();
    const otherEnvWorking = makeRun("other-env", "working", {
      entry: claude,
      shell: makeShell({ environmentId: EnvironmentId.make("laptop") }),
    });
    const localWorking = makeRun("local-work", "working", {
      entry: claude,
      shell: makeShell({ environmentId: EnvironmentId.make("desktop") }),
    });
    const limitedRun = makeRun("local-limit", "needs", {
      entry: claude,
      limited: true,
      resetAt: "2026-12-18T17:00:00.000Z",
      shell: makeShell({ environmentId: EnvironmentId.make("desktop") }),
    });
    const groups = [makeGroup("g1", [otherEnvWorking, localWorking, limitedRun])];

    expect(summarizeAccount(claude, groups, "desktop")).toMatchObject({
      availability: "limited",
      planLabel: "Team plan",
      activeCount: 1,
      resetAt: "2026-12-18T17:00:00.000Z",
      zeroSpendCap: false,
    });

    const metered = makeEntry({
      instanceId: ProviderInstanceId.make("codex-main"),
      displayName: "Codex Main",
      snapshot: {
        ...claude.snapshot,
        instanceId: ProviderInstanceId.make("codex-main"),
        auth: { status: "authenticated", label: "ChatGPT" },
        usageLimits: {
          checkedAt: "2026-12-18T16:10:00.000Z" as never,
          windows: [
            {
              id: "session",
              kind: "session",
              label: "5-hour",
              usedPercent: 42,
            },
          ],
        },
      },
    });
    expect(summarizeAccount(metered, groups, "desktop")).toMatchObject({
      availability: "available",
      planLabel: "ChatGPT",
      activeCount: 0,
      peakPercent: 42,
    });
  });

  it("ignores stale usage windows marked unavailable", () => {
    const base = makeEntry();
    const unavailableUsage = makeEntry({
      snapshot: {
        ...base.snapshot,
        usageLimits: {
          checkedAt: "2026-12-18T16:00:00.000Z" as never,
          windows: [{ id: "w", kind: "session", label: "5-hour", usedPercent: 100 }],
          unavailable: { reason: "probeFailed" },
        },
      },
    });
    expect(summarizeAccount(unavailableUsage, [], "desktop")).toMatchObject({
      availability: "available",
      peakPercent: null,
      resetAt: null,
    });
  });
});
