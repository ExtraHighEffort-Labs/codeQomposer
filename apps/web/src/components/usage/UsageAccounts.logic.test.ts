import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  UsageDay,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
  type UsageBucket,
  type UsageSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import type { ConsoleAccount } from "./consoleView";
import {
  accountNote,
  clampUsagePercent,
  countAccountBilling,
  deriveAccountComparison,
  deriveAccountHistory,
  deriveMeteredReceipt,
  filterAccountsByBilling,
  resolveAccountFilter,
  safeDisplayText,
  splitAccountsByUsage,
} from "./UsageAccounts.logic";

const NOW = Date.parse("2026-12-18T16:32:00.000Z");

function makeAccount(
  id: string,
  driver: string,
  overrides: Partial<ConsoleAccount> = {},
  entryOverrides: Partial<ConsoleAccount["entry"]> = {},
  authStatus: ServerProvider["auth"]["status"] = "authenticated",
): ConsoleAccount {
  const instanceId = ProviderInstanceId.make(id);
  const driverKind = ProviderDriverKind.make(driver);
  const snapshot = {
    instanceId,
    driver: driverKind,
    enabled: entryOverrides.enabled ?? true,
    installed: entryOverrides.installed ?? true,
    version: null,
    status: entryOverrides.status ?? "ready",
    auth: { status: authStatus },
    checkedAt: "2026-12-18T16:30:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  } as ServerProvider;
  return {
    entry: {
      instanceId,
      driverKind,
      displayName: id,
      enabled: true,
      installed: true,
      status: "ready",
      isDefault: false,
      isAvailable: true,
      snapshot,
      models: [],
      ...entryOverrides,
    },
    plan: "Team subscription",
    billing: "subscription",
    auth: "Signed in",
    windows: [],
    primary: null,
    weekly: null,
    usedPercent: null,
    checkedAt: "2026-12-18T16:30:00.000Z",
    stale: false,
    costUsd: null,
    ...overrides,
  };
}

function makeBucket(overrides: Partial<UsageBucket>): UsageBucket {
  return {
    day: UsageDay.make("2026-12-18"),
    provider: "claude",
    model: "model-a",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    costUsd: 1,
    cacheSavingsUsd: 0,
    costSource: "providerReported",
    records: 2,
    unpricedRecords: 0,
    sessions: 1,
    ...overrides,
  };
}

function makeSummary(buckets: readonly UsageBucket[]): UsageSummary {
  return {
    contractVersion: 6,
    readAt: "2026-12-18T16:31:00.000Z",
    timeZone: "UTC",
    sinceDay: UsageDay.make("2026-12-18"),
    untilDay: UsageDay.make("2026-12-18"),
    buckets: [...buckets],
    sources: [],
    pricing: { status: "fresh", source: "builtin", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 10,
  };
}

function makeRun(
  id: string,
  ordinal: number,
  providerInstanceId: string,
  startedIso: string,
  overrides: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  const startedAt = DateTime.makeUnsafe(startedIso);
  return {
    id: RunId.make(id),
    threadId: ThreadId.make("thread-1"),
    ordinal,
    providerInstanceId: ProviderInstanceId.make(providerInstanceId),
    modelSelection: { instanceId: ProviderInstanceId.make(providerInstanceId), model: "opus" },
    providerThreadId: null,
    userMessageId: MessageId.make("msg-1"),
    rootNodeId: NodeId.make("node-1"),
    activeAttemptId: null,
    status: "completed",
    requestedAt: startedAt,
    startedAt,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  };
}

describe("splitAccountsByUsage", () => {
  it("lists only accounts with usage to show, the active one and problems with usage turned on", () => {
    const weekly = { id: "week", label: "Weekly", kind: "weekly", usedPercent: 60 } as const;
    const reading = { windows: [weekly], weekly };
    const withLimits = (
      id: string,
      usageLimits: ServerProvider["usageLimits"],
      overrides: Partial<ConsoleAccount> = {},
    ) => {
      const account = makeAccount(id, "claudeAgent", overrides);
      const snapshot = { ...account.entry.snapshot, usageLimits };
      return { ...account, entry: { ...account.entry, snapshot } };
    };
    const checkedAt = "2026-12-18T16:30:00.000Z";
    const accounts = [
      makeAccount("active", "pi"),
      makeAccount("reports", "claudeAgent", reading),
      makeAccount("scoped-only", "claudeAgent", { windows: [weekly] }),
      withLimits("probe-failed", {
        checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed" },
      }),
      withLimits("zero-cap", { checkedAt, windows: [], zeroSpendCap: true }),
      makeAccount("metered-cost", "pi", { billing: "metered", costUsd: 1.84 }),
      makeAccount("signed-out-allowed", "claudeAgent", {}, {}, "unauthenticated"),
      makeAccount("signed-out-earlier", "claudeAgent", reading, {}, "unauthenticated"),
      makeAccount("silent", "claudeAgent"),
      makeAccount("off", "claudeAgent", reading, { enabled: false }),
      makeAccount("not-installed", "claudeAgent", reading, { installed: false }),
      makeAccount("access-denied", "claudeAgent", reading),
      makeAccount("signed-out", "claudeAgent", {}, {}, "unauthenticated"),
      makeAccount("signed-out-denied", "claudeAgent", reading, {}, "unauthenticated"),
      makeAccount("metered-quiet", "pi", { billing: "metered" }),
    ];
    const input = {
      accounts,
      summary: makeSummary([]),
      usageAccess: (id: string) =>
        id.endsWith("-denied") ? "denied" : id === "signed-out-allowed" ? "allowed" : undefined,
    } as const;
    const { withUsage, without } = splitAccountsByUsage({
      ...input,
      activeId: ProviderInstanceId.make("active"),
    });
    const notes = (listed: readonly ConsoleAccount[]) =>
      Object.fromEntries(
        listed.map((account) => [account.entry.instanceId, accountNote(account, input)]),
      );

    expect(notes(withUsage)).toEqual({
      active: "notReported",
      reports: null,
      "scoped-only": null,
      "probe-failed": "readFailed",
      "zero-cap": "spendCap",
      "metered-cost": null,
      "signed-out-allowed": "signIn",
      "signed-out-earlier": "signIn",
    });
    expect(notes(without)).toEqual({
      silent: "notReported",
      off: "off",
      "not-installed": "notInstalled",
      "access-denied": "accessOff",
      "signed-out": "signIn",
      "signed-out-denied": "signIn",
      "metered-quiet": "notReported",
    });
  });
});

describe("billing filters and display sanitization", () => {
  it("counts and filters subscription, metered, and unknown billing and clears a filter left without accounts", () => {
    const accounts = [
      makeAccount("sub-1", "claudeAgent", { billing: "subscription" }),
      makeAccount("met-1", "opencode", { billing: "metered" }),
      makeAccount("unk-1", "fx", { billing: "unknown" }),
    ];
    const counts = countAccountBilling(accounts);
    expect(counts).toEqual({ all: 3, subscription: 1, metered: 1, unknown: 1 });
    expect(filterAccountsByBilling(accounts, "unknown").map((a) => a.entry.instanceId)).toEqual([
      "unk-1",
    ]);
    expect(resolveAccountFilter("unknown", counts)).toBe("unknown");
    expect(
      resolveAccountFilter("metered", { all: 2, subscription: 2, metered: 0, unknown: 0 }),
    ).toBe("all");
  });

  it("drops emails, local paths, and credentialed URLs from display text", () => {
    expect(safeDisplayText("Signed in")).toBe("Signed in");
    expect(safeDisplayText("person@example.com")).toBeNull();
    expect(safeDisplayText("C:\\Users\\alice\\secrets")).toBeNull();
    expect(safeDisplayText("/home/alice/.config")).toBeNull();
    expect(safeDisplayText("~/.t3/userdata")).toBeNull();
    expect(safeDisplayText("https://user:pass@example.com")).toBeNull();
  });

  it("clamps finite percents and treats non-finite values as absent", () => {
    expect(clampUsagePercent(null)).toBeNull();
    expect(clampUsagePercent(Number.NaN)).toBeNull();
    expect(clampUsagePercent(-5)).toBe(0);
    expect(clampUsagePercent(108)).toBe(100);
    expect(clampUsagePercent(92)).toBe(92);
  });
});

describe("deriveMeteredReceipt", () => {
  it("distinguishes missing summaries, empty buckets, unpriced lines, and shared drivers", () => {
    const lone = makeAccount("oc-1", "opencode", { billing: "metered", costUsd: 1.5 });
    expect(deriveMeteredReceipt(lone, [lone], null)).toEqual({ kind: "noSummary" });
    expect(
      deriveMeteredReceipt(lone, [lone], makeSummary([makeBucket({ provider: "claude" })])),
    ).toEqual({
      kind: "noActivity",
    });

    const summary = makeSummary([
      makeBucket({ provider: "opencode", model: "alpha", costUsd: 0.4, records: 1 }),
      makeBucket({
        provider: "opencode",
        model: "beta",
        costUsd: 1.1,
        records: 3,
        unpricedRecords: 1,
      }),
      makeBucket({
        provider: "opencode",
        model: "gamma",
        costUsd: 0,
        costSource: "unpriced",
        records: 2,
        unpricedRecords: 2,
      }),
    ]);
    expect(deriveMeteredReceipt(lone, [lone], summary)).toEqual({
      kind: "models",
      lines: [
        { model: "beta", costUsd: 1.1, records: 3, partial: true },
        { model: "alpha", costUsd: 0.4, records: 1, partial: false },
      ],
      remainingModels: 1,
    });

    const second = makeAccount("oc-2", "opencode", { billing: "metered" });
    expect(deriveMeteredReceipt(lone, [lone, second], summary)).toEqual({
      kind: "sharedDriver",
      accountCount: 2,
      totalCostUsd: 1.5,
      lineCount: 3,
    });
  });
});

describe("deriveAccountHistory", () => {
  it("returns no events when no timestamps exist and orders real run, limit, and reset evidence", () => {
    const bare = makeAccount("bare", "fx", { checkedAt: null, windows: [], usedPercent: null });
    expect(
      deriveAccountHistory(
        {
          accounts: [bare],
          active: bare,
          projection: null,
          shell: null,
          stopped: null,
          summary: null,
          now: NOW,
        },
        bare,
      ),
    ).toEqual([]);

    const work = makeAccount("work", "claudeAgent", {
      usedPercent: 92,
      checkedAt: "2026-12-18T16:21:00.000Z",
      primary: {
        id: "session",
        kind: "session",
        label: "5-hour",
        usedPercent: 92,
        resetsAt: "2026-12-18T17:00:00.000Z",
        windowDurationMins: 300,
      },
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5-hour",
          usedPercent: 92,
          resetsAt: "2026-12-18T17:00:00.000Z",
          windowDurationMins: 300,
        },
      ],
    });
    const projection = {
      runs: [
        makeRun("r2", 2, "work", "2026-12-18T16:15:00.000Z", { status: "failed" }),
        makeRun("r1", 1, "work", "2026-12-18T16:02:00.000Z"),
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    const events = deriveAccountHistory(
      {
        accounts: [work],
        active: work,
        projection,
        shell: null,
        stopped: null,
        summary: null,
        now: NOW,
      },
      work,
    );
    expect(events.map((event) => event.kind)).toEqual(["runFailed", "highUsage", "usageReset"]);
    expect(events.map((event) => event.tone)).toEqual(["warn", "warn", "next"]);
  });
});

describe("deriveAccountComparison", () => {
  it("picks only available alternatives with more headroom and preserves absent readings", () => {
    const work = makeAccount("work", "claudeAgent", { usedPercent: 92 });
    const signedOut = makeAccount(
      "signed-out",
      "claudeAgent",
      { usedPercent: 10 },
      {},
      "unauthenticated",
    );
    const personal = makeAccount("personal", "claudeAgent", { usedPercent: 32 });
    const unknown = makeAccount("unknown", "codex", { usedPercent: null });
    const metered = makeAccount("metered", "opencode", { billing: "metered", costUsd: null });

    expect(deriveAccountComparison([], null)).toEqual({ kind: "empty" });
    expect(deriveAccountComparison([work, signedOut, personal], work)).toEqual({
      kind: "usageWithAlt",
      inspectedName: "work",
      leftPercent: 8,
      altName: "personal",
      altLeftPercent: 68,
    });
    expect(deriveAccountComparison([work, signedOut], work)).toEqual({
      kind: "usageSolo",
      inspectedName: "work",
      leftPercent: 8,
      stale: false,
    });
    expect(deriveAccountComparison([unknown, personal], unknown)).toEqual({
      kind: "unknownWithAlt",
      inspectedName: "unknown",
      altName: "personal",
      altLeftPercent: 68,
    });
    expect(deriveAccountComparison([metered], metered)).toEqual({
      kind: "metered",
      inspectedName: "metered",
      costUsd: null,
    });
  });
});
