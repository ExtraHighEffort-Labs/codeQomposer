import {
  ProviderDriverKind,
  ProviderInstanceId,
  USAGE_CONTRACT_VERSION,
  UsageDay,
  UsageLimitSourceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type UsageBucket,
  type UsageLimitSourceSnapshots,
  type UsageProviderKind,
  type UsageSource,
  type UsageSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { consoleAccounts } from "./consoleAccounts.logic";

const NOW_ISO = "2026-12-18T17:00:00.000Z";
const NOW = Date.parse(NOW_ISO);
// Callers pass a clock that only moves once a minute, so a new reading is dated after it.
const LATER_THIS_MINUTE = "2026-12-18T17:00:40.000Z";
const TODAY = UsageDay.make("2026-12-18");

function makeWindow(
  overrides: Partial<ServerProviderUsageWindow> &
    Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent">,
): ServerProviderUsageWindow {
  return {
    resetsAt: "2026-12-18T20:00:00.000Z",
    windowDurationMins: 300,
    ...overrides,
  };
}

function makeEntry(overrides: {
  instanceId: string;
  driver: string;
  displayName?: string;
  enabled?: boolean;
  snapshotEnabled?: boolean;
  installed?: boolean;
  status?: ServerProvider["status"];
  availability?: ServerProvider["availability"];
  auth?: Partial<ServerProvider["auth"]>;
  usageLimits?: ServerProvider["usageLimits"];
  runtimePaths?: ServerProvider["runtimePaths"];
}): ProviderInstanceEntry {
  const driverKind = ProviderDriverKind.make(overrides.driver);
  const instanceId = ProviderInstanceId.make(overrides.instanceId);
  const enabled = overrides.enabled ?? true;
  const installed = overrides.installed ?? true;
  const status = overrides.status ?? "ready";
  const snapshot: ServerProvider = {
    instanceId,
    driver: driverKind,
    displayName: overrides.displayName ?? overrides.instanceId,
    enabled: overrides.snapshotEnabled ?? true,
    installed,
    version: "1.0.0",
    status,
    auth: {
      status: "authenticated",
      ...overrides.auth,
    },
    checkedAt: NOW_ISO,
    models: [],
    slashCommands: [],
    skills: [],
    ...(overrides.availability ? { availability: overrides.availability } : {}),
    ...(overrides.usageLimits !== undefined ? { usageLimits: overrides.usageLimits } : {}),
    ...(overrides.runtimePaths !== undefined ? { runtimePaths: overrides.runtimePaths } : {}),
  };
  return {
    instanceId,
    driverKind,
    displayName: overrides.displayName ?? overrides.instanceId,
    enabled,
    installed,
    status,
    isDefault: false,
    isAvailable: snapshot.availability !== "unavailable",
    snapshot,
    models: [],
  };
}

function makeSource(
  provider: UsageProviderKind,
  resolvedHomePath: string,
  overrides: Partial<UsageSource> = {},
): UsageSource {
  return {
    fingerprint: {
      hostId: "host-1",
      provider,
      resolvedHomePath,
      volumeId: "vol-1",
    },
    status: "ok",
    scannedFiles: 1,
    skippedFiles: 0,
    malformedRecords: 0,
    distinctSessions: 1,
    message: null,
    ...overrides,
  };
}

function makeBucket(
  provider: UsageProviderKind,
  costUsd: number,
  overrides: Partial<UsageBucket> = {},
): UsageBucket {
  return {
    day: TODAY,
    provider,
    model: "model-a",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    costUsd,
    cacheSavingsUsd: 0,
    costSource: "providerReported",
    records: 1,
    unpricedRecords: 0,
    sessions: 1,
    ...overrides,
  };
}

function makeSummary(
  sources: readonly UsageSource[],
  buckets: readonly UsageBucket[],
  overrides: Partial<UsageSummary> = {},
): UsageSummary {
  return {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: NOW_ISO,
    timeZone: "UTC",
    sinceDay: TODAY,
    untilDay: TODAY,
    buckets: [...buckets],
    sources: [...sources],
    pricing: { status: "fresh", source: "test", fetchedAt: NOW_ISO, knownModels: 1 },
    scanDurationMs: 12,
    ...overrides,
  };
}

describe("consoleAccounts", () => {
  it("computes readable auth, plan, and billing without leaking sensitive provider details", () => {
    const entries = [
      makeEntry({
        instanceId: "claude-work",
        driver: "claudeAgent",
        enabled: false,
        auth: {
          status: "authenticated",
          type: "max",
          label: "Claude Max Subscription",
          email: "alice@example.com",
          workspaceId: "ws-secret",
        },
        usageLimits: {
          checkedAt: NOW_ISO,
          windows: [
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 42 }),
          ],
        },
      }),
      makeEntry({
        instanceId: "claude-api",
        driver: "claudeAgent",
        auth: {
          status: "authenticated",
          type: "apiKey",
          label: "Claude API Key",
          email: "billing@example.com",
        },
      }),
      makeEntry({
        instanceId: "claude-proxy",
        driver: "claudeAgent",
        auth: {
          status: "authenticated",
          type: "customEndpoint",
          label: "https://internal.example.com/v1",
          endpoint: "https://internal.example.com/v1",
        },
      }),
      makeEntry({
        instanceId: "gemini-unchecked",
        driver: "antigravity",
        status: "warning",
        auth: {
          status: "unknown",
          type: "oauth-personal",
          label: "/Users/alice/.gemini",
        },
      }),
      makeEntry({
        instanceId: "pi-main",
        driver: "pi",
        auth: { status: "authenticated", type: "pi" },
      }),
      makeEntry({
        instanceId: "codex-out",
        driver: "codex",
        auth: { status: "unauthenticated", label: "sk-ant-api03-secretvalue123456789" },
      }),
    ];

    const result = consoleAccounts({
      entries,
      selection: null,
      sources: [],
      summary: null,
      now: NOW,
    });

    expect(
      result.map(({ entry, auth, plan, billing, usedPercent }) => ({
        id: entry.instanceId,
        auth,
        plan,
        billing,
        usedPercent,
      })),
    ).toEqual([
      {
        id: "claude-work",
        auth: "Signed in",
        plan: "Claude Max Subscription",
        billing: "subscription",
        usedPercent: 42,
      },
      {
        id: "claude-api",
        auth: "Connected",
        plan: "Claude API Key",
        billing: "metered",
        usedPercent: null,
      },
      {
        id: "claude-proxy",
        auth: "Connected",
        plan: "Custom API endpoint",
        billing: "metered",
        usedPercent: null,
      },
      {
        id: "gemini-unchecked",
        auth: "Sign-in not checked",
        plan: "Google account",
        billing: "subscription",
        usedPercent: null,
      },
      {
        id: "pi-main",
        auth: "Signed in",
        plan: null,
        billing: "unknown",
        usedPercent: null,
      },
      {
        id: "codex-out",
        auth: "Sign in needed",
        plan: null,
        billing: "unknown",
        usedPercent: null,
      },
    ]);
  });

  it("matches hub reports safely without mixing sibling credentials or metered instances", () => {
    const hubSources: UsageLimitSourceSnapshots = [
      {
        id: UsageLimitSourceId.make("hub"),
        kind: "cliproxy",
        label: "CLI Proxy",
        checkedAt: NOW_ISO,
        accounts: [
          {
            id: "codex-shared.json",
            driver: ProviderDriverKind.make("codex"),
            email: "Shared@Example.com",
            workspaceId: "ws-chatgpt",
            plan: "ChatGPT Plus Subscription",
            usageLimits: {
              checkedAt: "2026-12-18T16:58:00.000Z",
              windows: [
                makeWindow({ id: "primary", kind: "session", label: "Session", usedPercent: 31 }),
                makeWindow({
                  id: "secondary",
                  kind: "weekly",
                  label: "Weekly",
                  usedPercent: 54,
                  resetsAt: "2026-12-23T17:00:00.000Z",
                }),
              ],
            },
          },
          {
            id: "claude-no-ws.json",
            driver: ProviderDriverKind.make("claudeAgent"),
            email: "dup@example.com",
            plan: "Claude Team Subscription",
            usageLimits: {
              checkedAt: "2026-12-18T16:59:00.000Z",
              windows: [
                makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 88 }),
              ],
            },
          },
          {
            id: "claude-ws-a.json",
            driver: ProviderDriverKind.make("claudeAgent"),
            email: "partial@example.com",
            workspaceId: "ws-a",
            plan: "Claude Max Subscription",
            usageLimits: {
              checkedAt: "2026-12-18T16:59:00.000Z",
              windows: [
                makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 77 }),
              ],
            },
          },
          {
            id: "claude-ws-2.json",
            driver: ProviderDriverKind.make("claudeAgent"),
            email: "dup@example.com",
            workspaceId: "ws-2",
            usageLimits: {
              checkedAt: "2026-12-18T16:59:00.000Z",
              windows: [
                makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 64 }),
              ],
            },
          },
          {
            id: "future.json",
            driver: ProviderDriverKind.make("grok"),
            email: "grok@example.com",
            usageLimits: {
              checkedAt: "2026-12-18T18:00:00.000Z",
              windows: [
                makeWindow({
                  id: "subscription",
                  kind: "monthly",
                  label: "Monthly",
                  usedPercent: 99,
                }),
              ],
            },
          },
        ],
      },
    ];

    const entries = [
      makeEntry({
        instanceId: "codex-managed",
        driver: "codex",
        auth: {
          status: "authenticated",
          type: "chatgpt",
          label: "ChatGPT",
          email: "shared@example.com",
          subscriptionSharing: true,
        },
        usageLimits: {
          checkedAt: "2026-12-18T16:55:00.000Z",
          windows: [],
          unavailable: { reason: "unsupported" },
        },
      }),
      makeEntry({
        instanceId: "codex-api",
        driver: "codex",
        auth: {
          status: "authenticated",
          type: "apiKey",
          label: "OpenAI API Key",
          email: "shared@example.com",
          workspaceId: "ws-chatgpt",
        },
      }),
      makeEntry({
        instanceId: "claude-ws-1",
        driver: "claudeAgent",
        auth: { status: "authenticated", email: "dup@example.com", workspaceId: "ws-1" },
        usageLimits: {
          checkedAt: NOW_ISO,
          windows: [
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 12 }),
          ],
        },
      }),
      makeEntry({
        instanceId: "claude-ws-2",
        driver: "claudeAgent",
        auth: { status: "authenticated", email: "dup@example.com", workspaceId: "ws-2" },
        usageLimits: {
          checkedAt: LATER_THIS_MINUTE,
          windows: [
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 25 }),
          ],
        },
      }),
      makeEntry({
        instanceId: "claude-partial-a",
        driver: "claudeAgent",
        auth: { status: "authenticated", email: "partial@example.com", workspaceId: "ws-a" },
        usageLimits: {
          checkedAt: "2026-12-18T16:50:00.000Z",
          windows: [
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 10 }),
          ],
        },
      }),
      makeEntry({
        instanceId: "claude-partial-missing",
        driver: "claudeAgent",
        auth: { status: "authenticated", email: "partial@example.com" },
        usageLimits: {
          checkedAt: "2026-12-18T16:55:00.000Z",
          windows: [
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 45 }),
          ],
        },
      }),
      makeEntry({
        instanceId: "grok-main",
        driver: "grok",
        auth: { status: "authenticated", email: "grok@example.com" },
        usageLimits: {
          checkedAt: "2026-12-18T16:55:00.000Z",
          windows: [
            makeWindow({ id: "subscription", kind: "monthly", label: "Monthly", usedPercent: 18 }),
          ],
        },
      }),
    ];

    const byId = new Map(
      consoleAccounts({
        entries,
        selection: null,
        sources: hubSources,
        summary: null,
        now: NOW,
      }).map((account) => [account.entry.instanceId, account]),
    );

    expect(byId.get(ProviderInstanceId.make("codex-managed"))).toMatchObject({
      plan: "ChatGPT Plus Subscription",
      billing: "subscription",
      usedPercent: 31,
      stale: false,
      weekly: { id: "secondary", usedPercent: 54 },
    });
    expect(byId.get(ProviderInstanceId.make("codex-api"))).toMatchObject({
      plan: "OpenAI API Key",
      billing: "metered",
      usedPercent: null,
      windows: [],
    });
    expect(byId.get(ProviderInstanceId.make("claude-ws-1"))?.usedPercent).toBe(12);
    expect(byId.get(ProviderInstanceId.make("claude-ws-2"))?.usedPercent).toBe(25);
    expect(byId.get(ProviderInstanceId.make("claude-partial-a"))?.usedPercent).toBe(77);
    expect(byId.get(ProviderInstanceId.make("claude-partial-missing"))?.usedPercent).toBe(45);
    expect(byId.get(ProviderInstanceId.make("grok-main"))?.usedPercent).toBe(18);
  });

  it("handles model-scoped windows, stale timestamps, passed resets, unavailable probes, and zero spend caps", () => {
    const entries = [
      makeEntry({
        instanceId: "ag-claude",
        driver: "antigravity",
        auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
        usageLimits: {
          checkedAt: NOW_ISO,
          windows: [
            makeWindow({ id: "gemini-5h", kind: "session", label: "Gemini 5h", usedPercent: 80 }),
            makeWindow({
              id: "claude-5h",
              kind: "session",
              label: "Claude 5h",
              usedPercent: 22,
              resetsAt: "2026-12-18T19:00:00.000Z",
            }),
            makeWindow({
              id: "claude-weekly",
              kind: "weekly",
              label: "Claude Weekly",
              usedPercent: 35,
              resetsAt: "2026-12-24T00:00:00.000Z",
            }),
          ],
        },
      }),
      makeEntry({
        instanceId: "claude-scoped",
        driver: "claudeAgent",
        auth: { status: "authenticated", type: "max", label: "Claude Max Subscription" },
        usageLimits: {
          checkedAt: NOW_ISO,
          windows: [
            makeWindow({
              id: "seven_day_opus",
              kind: "weekly",
              label: "Weekly · Opus",
              usedPercent: 60,
            }),
          ],
        },
      }),
      makeEntry({
        instanceId: "claude-zero-cap",
        driver: "claudeAgent",
        auth: { status: "authenticated", type: "pro", label: "Claude Pro Subscription" },
        usageLimits: {
          checkedAt: "2026-12-18T16:40:00.000Z",
          windows: [],
          zeroSpendCap: true,
        },
      }),
      makeEntry({
        instanceId: "codex-reset-passed",
        driver: "codex",
        auth: { status: "authenticated", type: "chatgpt", label: "ChatGPT Plus Subscription" },
        usageLimits: {
          checkedAt: "2026-12-18T16:55:00.000Z",
          windows: [
            makeWindow({
              id: "primary",
              kind: "session",
              label: "Session",
              usedPercent: 100,
              resetsAt: "2026-12-18T16:59:00.000Z",
            }),
          ],
        },
      }),
      ...(
        [
          ["claude-just-read", LATER_THIS_MINUTE],
          ["claude-old-reading", "2026-12-18T16:44:00.000Z"],
          ["claude-denied", "2026-12-18T16:44:00.000Z"],
        ] as const
      ).map(([instanceId, checkedAt]) =>
        makeEntry({
          instanceId,
          driver: "claudeAgent",
          auth: { status: "authenticated", type: "max", label: "Claude Max Subscription" },
          usageLimits: {
            checkedAt,
            windows: [
              makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 18 }),
            ],
          },
        }),
      ),
      makeEntry({
        instanceId: "cursor-failed",
        driver: "cursor",
        auth: { status: "authenticated" },
        usageLimits: {
          checkedAt: "2026-12-18T16:00:00.000Z",
          windows: [
            makeWindow({
              id: "totalPercentUsed",
              kind: "monthly",
              label: "Overall",
              usedPercent: 90,
            }),
          ],
          unavailable: { reason: "probeFailed", message: "failed at /private/path" },
        },
      }),
      makeEntry({
        instanceId: "cursor-model",
        driver: "cursor",
        auth: { status: "authenticated" },
        usageLimits: {
          checkedAt: NOW_ISO,
          windows: [
            makeWindow({
              id: "totalPercentUsed",
              kind: "monthly",
              label: "Overall",
              usedPercent: 40,
            }),
            makeWindow({
              id: "apiPercentUsed",
              kind: "monthly",
              label: "Other Models",
              usedPercent: 73,
            }),
          ],
        },
      }),
      makeEntry({
        instanceId: "opencode-non-go",
        driver: "opencode",
        auth: { status: "authenticated", type: "opencode" },
        usageLimits: {
          checkedAt: NOW_ISO,
          windows: [
            makeWindow({
              id: "go_rolling",
              kind: "session",
              label: "Go · Session",
              usedPercent: 55,
            }),
          ],
        },
      }),
    ];

    const byId = new Map(
      consoleAccounts({
        entries,
        selection: {
          instanceId: ProviderInstanceId.make("ag-claude"),
          model: "claude-opus-4-6",
        },
        sources: [],
        summary: null,
        now: NOW,
        usageAccess: (id) => (id === "claude-denied" ? "denied" : undefined),
      }).map((account) => [account.entry.instanceId, account]),
    );
    const cursorSelected = consoleAccounts({
      entries: [entries.find((entry) => entry.instanceId === "cursor-model")!],
      selection: {
        instanceId: ProviderInstanceId.make("cursor-model"),
        model: "claude-sonnet-4",
      },
      sources: [],
      summary: null,
      now: NOW,
    })[0];
    const opencodeSelected = consoleAccounts({
      entries: [entries.find((entry) => entry.instanceId === "opencode-non-go")!],
      selection: {
        instanceId: ProviderInstanceId.make("opencode-non-go"),
        model: "anthropic/claude-sonnet-4",
      },
      sources: [],
      summary: null,
      now: NOW,
    })[0];

    expect(byId.get(ProviderInstanceId.make("ag-claude"))).toMatchObject({
      primary: { id: "claude-5h", usedPercent: 22 },
      weekly: { id: "claude-weekly", usedPercent: 35 },
      usedPercent: 22,
      stale: false,
    });
    expect(byId.get(ProviderInstanceId.make("claude-scoped"))).toMatchObject({
      primary: null,
      weekly: null,
      usedPercent: null,
    });
    expect(byId.get(ProviderInstanceId.make("claude-zero-cap"))).toMatchObject({
      billing: "subscription",
      primary: null,
      usedPercent: null,
      stale: true,
    });
    expect(byId.get(ProviderInstanceId.make("claude-just-read"))?.stale).toBe(false);
    expect(byId.get(ProviderInstanceId.make("claude-old-reading"))?.stale).toBe(true);
    expect(byId.get(ProviderInstanceId.make("claude-denied"))).toMatchObject({
      billing: "subscription",
      windows: [],
      primary: null,
      weekly: null,
      usedPercent: null,
      checkedAt: null,
      stale: false,
    });
    expect(byId.get(ProviderInstanceId.make("codex-reset-passed"))).toMatchObject({
      usedPercent: 100,
      stale: true,
    });
    expect(byId.get(ProviderInstanceId.make("cursor-failed"))).toMatchObject({
      windows: [],
      primary: null,
      weekly: null,
      usedPercent: null,
      stale: false,
    });
    expect(cursorSelected).toMatchObject({
      primary: { id: "apiPercentUsed", usedPercent: 73 },
      usedPercent: 73,
    });
    expect(opencodeSelected).toMatchObject({
      primary: null,
      usedPercent: null,
    });
    expect(opencodeSelected?.windows).toHaveLength(1);
  });

  it("allocates daily provider-reported dollars only to unambiguous metered accounts", () => {
    const claudeApi = makeEntry({
      instanceId: "claude-api",
      driver: "claudeAgent",
      auth: { status: "authenticated", type: "apiKey", label: "Claude API Key" },
      runtimePaths: { homePath: "C:\\Users\\alice\\.claude-api", shadowHomePath: null },
    });
    const claudeSub = makeEntry({
      instanceId: "claude-sub",
      driver: "claudeAgent",
      enabled: false,
      auth: { status: "authenticated", type: "max", label: "Claude Max Subscription" },
      runtimePaths: { homePath: "C:\\Users\\alice\\.claude-sub", shadowHomePath: null },
    });
    const codexApiA = makeEntry({
      instanceId: "codex-a",
      driver: "codex",
      auth: { status: "authenticated", type: "apiKey", label: "OpenAI API Key" },
      runtimePaths: { homePath: "/u/.codex", shadowHomePath: "/u/overlay-a" },
    });
    const codexApiB = makeEntry({
      instanceId: "codex-b",
      driver: "codex",
      auth: { status: "authenticated", type: "apiKey", label: "OpenAI API Key" },
      runtimePaths: { homePath: "/u/.codex", shadowHomePath: "/u/overlay-b" },
    });
    const geminiApi = makeEntry({
      instanceId: "gemini-api",
      driver: "antigravity",
      auth: { status: "authenticated", type: "gemini-api-key", label: "Gemini API key" },
    });
    const grokApi = makeEntry({
      instanceId: "grok-api",
      driver: "grok",
      auth: { status: "authenticated", type: "apiKey", label: "Grok API Key" },
    });

    const summary = makeSummary(
      [
        makeSource("claude", "c:/users/alice/.claude-api/projects"),
        makeSource("claude", "c:/users/alice/.claude-sub/projects"),
        makeSource("codex", "/u/.codex/sessions"),
        makeSource("antigravity", "/u/.gemini"),
        makeSource("grok", "/u/.grok"),
      ],
      [
        makeBucket("claude", 1.25, { sourcePath: "C:\\Users\\alice\\.claude-api\\projects" }),
        makeBucket("claude", 0.59, {
          hourStart: "2026-12-18T16:00:00.000Z",
          sourcePath: "C:\\Users\\alice\\.claude-api\\projects",
        }),
        makeBucket("claude", 4.0, { sourcePath: "C:\\Users\\alice\\.claude-sub\\projects" }),
        makeBucket("codex", 3.5, { sourcePath: "/u/.codex/sessions" }),
        makeBucket("antigravity", 2.1, { costSource: "modelPriced" }),
      ],
    );

    const byId = new Map(
      consoleAccounts({
        entries: [claudeApi, claudeSub, codexApiA, codexApiB, geminiApi, grokApi],
        selection: null,
        sources: [],
        summary,
        now: NOW,
      }).map((account) => [account.entry.instanceId, account.costUsd]),
    );

    expect(byId.get(claudeApi.instanceId)).toBeCloseTo(1.84);
    expect(byId.get(claudeSub.instanceId)).toBeNull();
    expect(byId.get(codexApiA.instanceId)).toBeNull();
    expect(byId.get(codexApiB.instanceId)).toBeNull();
    expect(byId.get(geminiApi.instanceId)).toBeNull();
    expect(byId.get(grokApi.instanceId)).toBeNull();

    const filteredOrPartial = [
      makeSummary(
        [makeSource("grok", "/u/.grok", { status: "partial" })],
        [makeBucket("grok", 0.9)],
      ),
      makeSummary(
        [makeSource("grok", "/u/.grok", { refreshing: true })],
        [makeBucket("grok", 0.9)],
      ),
      makeSummary([makeSource("grok", "/u/.grok")], [makeBucket("grok", 0.9)], {
        sinceDay: UsageDay.make("2026-12-17"),
      }),
      makeSummary([makeSource("grok", "/u/.grok")], [makeBucket("grok", 0.9)], {
        modelFilter: { include: [{ model: "grok-4" }] },
      }),
    ];
    for (const candidate of filteredOrPartial) {
      expect(
        consoleAccounts({
          entries: [grokApi],
          selection: null,
          sources: [],
          summary: candidate,
          now: NOW,
        })[0]?.costUsd,
      ).toBeNull();
    }
  });
});
