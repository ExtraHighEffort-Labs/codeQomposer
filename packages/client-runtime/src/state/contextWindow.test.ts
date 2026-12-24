import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
  formatClaudeResumeCompactionQuestion,
} from "@t3tools/shared/claudeCompaction";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  compactBeforeSendTokens,
  deriveLatestContextWindowSnapshot,
  deriveOutputSpeed,
} from "./contextWindow.ts";
import type { ThreadStructure } from "./models.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const claudeWork = ProviderInstanceId.make("claude_work");
const claudeOtherHome = ProviderInstanceId.make("claude_other_home");
const codex = ProviderInstanceId.make("codex");
const lastTurnAt = "2026-10-30T14:23:02.000Z";
const returnedAt = "2026-10-30T23:03:21.000Z";

function sendInput(
  overrides: {
    readonly usedTokens?: number;
    readonly promptCacheTtlMs?: number;
    readonly now?: string;
    readonly settings?: Partial<ServerSettings>;
    readonly source?: ProviderInstanceId;
    readonly selected?: ProviderInstanceId;
    readonly onlyEarlierConversationUsage?: boolean;
    readonly unstartedFork?: boolean;
    readonly slashCommands?: ReadonlyArray<string>;
    readonly dismissed?: boolean;
    readonly heldQueue?: boolean;
    readonly pendingRequest?: boolean;
    readonly onlyCompactMessages?: boolean;
    readonly promptOutsideWindow?: boolean;
    readonly text?: string;
    readonly threadIdle?: boolean;
    readonly rewound?: boolean;
  } = {},
) {
  const source = overrides.source ?? claude;
  const sourceSelection = {
    instanceId: source,
    model: source === codex ? "gpt-5.4" : "claude-opus-4-6",
  };
  const providers = [
    { instanceId: claude, driver: "claudeAgent", groupKey: "claude:~/.claude" },
    { instanceId: claudeWork, driver: "claudeAgent", groupKey: "claude:~/.claude" },
    { instanceId: claudeOtherHome, driver: "claudeAgent", groupKey: "claude:~/.claude-other" },
    { instanceId: codex, driver: "codex", groupKey: "codex:~/.codex" },
  ].map(({ instanceId, driver, groupKey }) => ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    continuation: { groupKey },
    slashCommands: (overrides.slashCommands ?? ["compact"]).map((name) => ({ name })),
  })) as unknown as ReadonlyArray<ServerProvider>;
  const providerThread = (id: string) => ({
    id: ProviderThreadId.make(id),
    driver: providers.find((provider) => provider.instanceId === source)!.driver,
    providerInstanceId: source,
    contextUsage: null,
    updatedAt: DateTime.makeUnsafe(lastTurnAt),
  });
  const visibleTurnItems =
    overrides.promptOutsideWindow === true
      ? [{ item: { type: "assistant_message", text: "Build fixed" } }]
      : [
          {
            item: {
              type: "user_message",
              runId: RunId.make("run-1"),
              text: overrides.onlyCompactMessages === true ? "/compact" : "Fix the build",
              attachments: [],
            },
          },
        ];
  const projection = {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      providerInstanceId: source,
      modelSelection: sourceSelection,
      activeProviderThreadId: ProviderThreadId.make("provider-thread-current"),
    },
    providerThreads: [
      providerThread("provider-thread-earlier"),
      providerThread("provider-thread-current"),
    ],
    providerTurns: [
      {
        providerThreadId: ProviderThreadId.make(
          overrides.onlyEarlierConversationUsage === true
            ? "provider-thread-earlier"
            : "provider-thread-current",
        ),
        runAttemptId: "attempt-1",
        tokenUsage: {
          usedTokens: overrides.usedTokens ?? 293_611,
          updatedAt: lastTurnAt,
          ...(overrides.promptCacheTtlMs === undefined
            ? {}
            : { promptCacheTtlMs: overrides.promptCacheTtlMs }),
        },
      },
    ],
    runs: [
      {
        id: RunId.make("run-1"),
        ordinal: 1,
        providerInstanceId: source,
        modelSelection: sourceSelection,
        status: overrides.rewound === true ? "rolled_back" : "completed",
        startedAt: "2026-10-30T14:20:00.000Z",
        contextHandoffId: null,
      },
      ...(overrides.heldQueue === true
        ? [{ id: RunId.make("queued-run"), status: "queued", queueHeld: true, startedAt: null }]
        : []),
    ],
    attempts: [{ id: "attempt-1", runId: RunId.make("run-1") }],
    runtimeRequests: [
      ...(overrides.dismissed === true
        ? [
            {
              kind: "user_input",
              status: "resolved",
              answers: {
                [formatClaudeResumeCompactionQuestion({
                  ageMinutes: 90,
                  estimatedTokens: 250_000,
                })]: CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
              },
            },
          ]
        : []),
      ...(overrides.pendingRequest === true ? [{ kind: "approval", status: "pending" }] : []),
    ],
    visibleTurnItems,
  } as unknown as ThreadStructure;
  if (overrides.unstartedFork === true) {
    Object.assign(projection, {
      thread: {
        ...projection.thread,
        activeProviderThreadId: null,
        forkedFrom: { type: "run", threadId: "source-thread", runId: "source-run" },
      },
      runs: [],
      providerThreads: [],
      providerTurns: [],
      contextTransfers: [
        {
          type: "fork",
          targetThreadId: projection.thread.id,
          sourceThreadId: "source-thread",
          sourcePoint: { runId: "source-run" },
          sourceProviderInstanceId: source,
          status: "pending",
          sourceTokenUsage: { usedTokens: 293_611, updatedAt: lastTurnAt },
        },
      ],
    });
  }
  const selected = overrides.selected ?? claude;
  return {
    projection,
    visibleTurnItems: visibleTurnItems as never,
    selection: {
      instanceId: selected,
      model: selected === codex ? "gpt-5.4" : "claude-opus-4-6",
    },
    providers,
    settings: { ...DEFAULT_SERVER_SETTINGS, ...overrides.settings },
    text: overrides.text ?? "back again",
    threadIdle: overrides.threadIdle ?? true,
    now: overrides.now ?? returnedAt,
  };
}

describe("deriveOutputSpeed", () => {
  const response = { tokens: 90, ms: 1_500 };
  const unmeasured = {
    firstOutputMs: null,
    latest: null,
    turnAverage: null,
    includesWait: false,
    unmeasured: null,
    measuring: null,
  };
  it.each([
    { name: "nothing measured", outputTiming: undefined, speed: null },
    {
      name: "a first output from a server that gives no reason",
      outputTiming: { firstOutputMs: 800 },
      speed: { ...unmeasured, firstOutputMs: 800 },
    },
    {
      name: "a first output and why it has no speed",
      outputTiming: { firstOutputMs: 800, unmeasured: "turn_totals" as const },
      speed: { ...unmeasured, firstOutputMs: 800, unmeasured: "turn_totals" },
    },
    {
      name: "one response, whose speed is also the turn's",
      outputTiming: { firstOutputMs: 800, response, turn: response },
      speed: { ...unmeasured, firstOutputMs: 800, latest: 60 },
    },
    {
      name: "several whole responses and an unknown start",
      outputTiming: { includesWait: true, response, turn: { tokens: 400, ms: 5_000 } },
      speed: { ...unmeasured, latest: 60, turnAverage: 80, includesWait: true },
    },
  ])("reads $name from either usage report", ({ outputTiming, speed }) => {
    const usage = { usedTokens: 10, outputTiming };
    const id = ProviderThreadId.make("provider-thread");
    const updatedAt = DateTime.makeUnsafe(lastTurnAt);
    for (const snapshot of [
      deriveLatestContextWindowSnapshot([], { ...usage, updatedAt: lastTurnAt }),
      deriveLatestContextWindowSnapshot([], null, {
        id,
        status: "idle",
        contextUsage: usage,
        updatedAt,
      }),
    ]) {
      expect(deriveOutputSpeed(snapshot!)).toEqual(speed);
    }
  });

  it.each([
    { outputTiming: { unmeasured: "pending" as const }, idle: { unmeasured: "ended" } },
    { outputTiming: undefined, idle: undefined },
  ])("waits for a response only while the thread runs ($idle)", ({ outputTiming, idle }) => {
    const thread = (status: "active" | "idle") =>
      deriveLatestContextWindowSnapshot([], null, {
        id: ProviderThreadId.make("provider-thread"),
        status,
        contextUsage: { usedTokens: 10, ...(outputTiming && { outputTiming }) },
        updatedAt: DateTime.makeUnsafe(lastTurnAt),
      })?.outputTiming;
    expect([thread("active"), thread("idle")]).toEqual([{ unmeasured: "pending" }, idle]);
  });

  it.each([
    { driver: "codex", measuring: "response" },
    { driver: "antigravity", measuring: "turn" },
  ])("waits for the $measuring of a running $driver turn", ({ driver, measuring }) => {
    const speed = deriveOutputSpeed({
      outputTiming: { firstOutputMs: 800, unmeasured: "pending" },
      contextDriver: ProviderDriverKind.make(driver),
    });
    expect(speed?.measuring).toBe(measuring);
  });
});

describe("compactBeforeSendTokens", () => {
  it.each([
    { name: "a stale Claude thread over 200K", expected: true },
    { name: "within the fallback TTL", now: "2026-10-30T15:23:02.000Z", expected: false },
    { name: "under 200K", usedTokens: 150_000, expected: false },
    { name: "with idle compaction off", settings: { idleCompaction: "off" }, expected: false },
    { name: "on a Codex thread", source: codex, selected: codex, expected: false },
    {
      name: "after Claude's resume dialog was answered Don't ask again",
      dismissed: true,
      expected: false,
    },
    { name: "while the thread is working", threadIdle: false, expected: false },
    { name: "after the turn that filled it was rewound", rewound: true, expected: false },
  ] as const)("$name", ({ name: _name, expected, ...overrides }) => {
    expect(compactBeforeSendTokens(sendInput(overrides as Parameters<typeof sendInput>[0]))).toBe(
      expected ? 293_611 : null,
    );
  });
});
