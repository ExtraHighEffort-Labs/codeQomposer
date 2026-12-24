import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  UsageDay,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
  type UsageSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ConsoleAccount } from "./consoleView";
import {
  WAFFLE_CELLS,
  buildSafeUsageExport,
  deriveCompactionAvailability,
  deriveContextBreakdown,
  deriveTodayCostBreakdown,
  extractCommandVerb,
  safeBasename,
  sanitizeExportLabel,
} from "./UsageContext.logic";

const dt = (iso: string) => DateTime.makeUnsafe(iso);

function makeAccount(
  id: string,
  driver: string,
  displayName: string,
  overrides: Partial<ConsoleAccount> = {},
): ConsoleAccount {
  const instanceId = ProviderInstanceId.make(id);
  const driverKind = ProviderDriverKind.make(driver);
  const snapshot = {
    instanceId,
    driver: driverKind,
    displayName,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-18T15:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  } as unknown as ServerProvider;
  const entry: ProviderInstanceEntry = {
    instanceId,
    driverKind,
    displayName,
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: false,
    isAvailable: true,
    snapshot,
    models: [],
  };
  return {
    entry,
    plan: "Team",
    billing: "subscription",
    auth: "Signed in",
    windows: [],
    primary: null,
    weekly: null,
    usedPercent: null,
    checkedAt: "2026-12-18T15:00:00.000Z",
    stale: false,
    costUsd: null,
    ...overrides,
  };
}

function makeSnapshot(usedTokens: number, maxTokens: number | null): ContextWindowSnapshot {
  return {
    usedTokens,
    totalProcessedTokens: null,
    maxTokens,
    remainingTokens: maxTokens !== null ? Math.max(0, maxTokens - usedTokens) : null,
    usedPercentage: maxTokens !== null && maxTokens > 0 ? (usedTokens / maxTokens) * 100 : null,
    remainingPercentage:
      maxTokens !== null && maxTokens > 0
        ? Math.max(0, 100 - (usedTokens / maxTokens) * 100)
        : null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: 180_000,
    cost: null,
    updatedAt: "2026-12-18T15:00:00.000Z",
  };
}

function makeProjection(
  overrides: Partial<OrchestrationV2ThreadProjection> = {},
): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: ThreadId.make("t-1"),
      projectId: ProjectId.make("p-1"),
      title: "Sensitive secret title",
      providerInstanceId: ProviderInstanceId.make("claudeWork"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeWork"),
        model: "claude-opus-4-6",
      },
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      branch: "private/branch",
      worktreePath: "C:\\Users\\alice\\secret-project",
      activeProviderThreadId: ProviderThreadId.make("pt-1"),
      forkedFrom: null,
      createdAt: dt("2026-12-18T14:00:00.000Z"),
      updatedAt: dt("2026-12-18T15:00:00.000Z"),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: dt("2026-12-18T15:00:00.000Z"),
    ...overrides,
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("UsageContext.logic", () => {
  it("strips paths, emails, secrets, and command arguments safely", () => {
    expect(safeBasename("C:\\Users\\alice\\repo\\BookingBar.tsx")).toBe("BookingBar.tsx");
    expect(safeBasename("/home/alice/repo/styles.css")).toBe("styles.css");
    expect(extractCommandVerb("FOO=bar /usr/bin/git status --token=sk-1234567890abcdef")).toBe(
      "git",
    );
    expect(extractCommandVerb("sk-1234567890abcdef")).toBeNull();
    expect(sanitizeExportLabel("Claude alice@example.com C:\\secret\\dir", "Account")).toBe(
      "Claude",
    );
    expect(sanitizeExportLabel("alice@example.com", "Account")).toBe("Account");
    expect(sanitizeExportLabel("alice@example.com")).toBe("");
  });

  it("allocates waffle cells exactly with unattributed remainder and avoids double-counting omitted message text", () => {
    const msgId = MessageId.make("m-1");
    const projection = makeProjection({
      messages: [
        {
          id: msgId,
          threadId: ThreadId.make("t-1"),
          runId: null,
          nodeId: null,
          role: "user",
          text: "a".repeat(8000),
          attachments: [
            {
              type: "image",
              id: "img-1",
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 1200,
              url: "https://example.com/shot.png",
            },
          ],
          streaming: false,
          createdAt: dt("2026-12-18T14:10:00.000Z"),
          updatedAt: dt("2026-12-18T14:10:00.000Z"),
        },
      ] as unknown as OrchestrationV2ThreadProjection["messages"],
      visibleTurnItems: [
        {
          item: {
            id: NodeId.make("item-msg"),
            type: "user_message",
            messageId: msgId,
            providerThreadId: ProviderThreadId.make("pt-1"),
            text: "a".repeat(8000),
            textOmitted: false,
            attachments: [],
            status: "completed",
            createdAt: dt("2026-12-18T14:10:00.000Z"),
            updatedAt: dt("2026-12-18T14:10:00.000Z"),
          },
        },
        {
          item: {
            id: NodeId.make("item-file"),
            type: "file_change",
            providerThreadId: ProviderThreadId.make("pt-1"),
            fileName: "C:\\Users\\alice\\repo\\BookingBar.tsx",
            additions: 12,
            deletions: 3,
            status: "completed",
            createdAt: dt("2026-12-18T14:12:00.000Z"),
            updatedAt: dt("2026-12-18T14:12:00.000Z"),
          },
        },
        {
          item: {
            id: NodeId.make("item-cmd"),
            type: "command_execution",
            providerThreadId: ProviderThreadId.make("pt-1"),
            input: "git diff /secret/path --token=abc",
            outputOmitted: true,
            status: "completed",
            createdAt: dt("2026-12-18T14:13:00.000Z"),
            updatedAt: dt("2026-12-18T14:13:00.000Z"),
          },
        },
      ] as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
    });

    const result = deriveContextBreakdown(projection, makeSnapshot(10_000, 200_000));

    expect(result.breakdownState).toBe("estimated");
    expect(result.categories.conversationTokens).toBe(2000);
    expect(result.imageAttachmentCount).toBe(1);
    expect(result.fileItems).toEqual([
      {
        key: "bookingbar.tsx",
        label: "BookingBar.tsx",
        operation: "edit",
        additions: 12,
        deletions: 3,
        estTokens: null,
        changeCount: 1,
      },
    ]);
    expect(result.omittedToolOutputCount).toBe(1);
    expect(result.toolDetails[0]?.summary).toBe("git");
    expect(result.unattributedTokens).toBe(10_000 - result.categories.estimatedTotalTokens);
    expect(result.waffleCells).toHaveLength(WAFFLE_CELLS);
    expect(result.waffleSegments.reduce((sum, seg) => sum + seg.cells, 0)).toBe(WAFFLE_CELLS);
    expect(result.tokensPerSquare).toBe(1000);
  });

  it("switches to reported-only waffle when projection text exceeds reported total or after compaction", () => {
    const overProjection = makeProjection({
      messages: [
        {
          id: MessageId.make("m-1"),
          threadId: ThreadId.make("t-1"),
          runId: null,
          nodeId: null,
          role: "user",
          text: "x".repeat(2000),
          attachments: [],
          streaming: false,
          createdAt: dt("2026-12-18T14:10:00.000Z"),
          updatedAt: dt("2026-12-18T14:10:00.000Z"),
        },
      ] as unknown as OrchestrationV2ThreadProjection["messages"],
    });
    const over = deriveContextBreakdown(overProjection, makeSnapshot(200, 1000));
    expect(over.breakdownState).toBe("exceeds_reported");
    expect(over.unattributedTokens).toBeNull();
    expect(over.waffleSegments.map((s) => s.kind)).toEqual(["reported", "free"]);

    const compactedProjection = makeProjection({
      messages: [
        {
          id: MessageId.make("m-old"),
          threadId: ThreadId.make("t-1"),
          runId: null,
          nodeId: null,
          role: "user",
          text: "old message",
          attachments: [],
          streaming: false,
          createdAt: dt("2026-12-18T14:05:00.000Z"),
          updatedAt: dt("2026-12-18T14:05:00.000Z"),
        },
      ] as unknown as OrchestrationV2ThreadProjection["messages"],
      visibleTurnItems: [
        {
          item: {
            id: NodeId.make("c-1"),
            type: "compaction",
            providerThreadId: ProviderThreadId.make("pt-1"),
            driver: ProviderDriverKind.make("claudeAgent"),
            status: "completed",
            completedAt: dt("2026-12-18T14:30:00.000Z"),
            createdAt: dt("2026-12-18T14:30:00.000Z"),
            updatedAt: dt("2026-12-18T14:30:00.000Z"),
          },
        },
      ] as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
    });
    const compacted = deriveContextBreakdown(compactedProjection, makeSnapshot(5000, 200_000));
    expect(compacted.breakdownState).toBe("stale_after_compaction");
    expect(compacted.hasCompactionAfterItems).toBe(true);
    expect(compacted.waffleSegments.map((s) => s.kind)).toEqual(["reported", "free"]);
  });

  it("separates provider-reported, model-priced, and unpriced costs and never attributes ambiguous buckets to one profile", () => {
    const claudeWork = makeAccount("claudeWork", "claudeAgent", "Claude Work", { costUsd: null });
    const claudeMain = makeAccount("claudeMain", "claudeAgent", "Claude Main", { costUsd: null });
    const codexMain = makeAccount("codexMain", "codex", "Codex Main", { costUsd: 1.84 });
    const summary: UsageSummary = {
      contractVersion: 6,
      readAt: "2026-12-18T15:00:00.000Z",
      timeZone: "UTC",
      sinceDay: UsageDay.make("2026-12-18"),
      untilDay: UsageDay.make("2026-12-18"),
      scanDurationMs: 12,
      pricing: { status: "fresh", source: "catalog", fetchedAt: null, knownModels: 10 },
      sources: [
        {
          fingerprint: {
            hostId: "host-a",
            provider: "claude",
            resolvedHomePath: "/home/alice/.claude",
            volumeId: "1:1",
          },
          status: "ok",
          scannedFiles: 1,
          skippedFiles: 0,
          malformedRecords: 0,
          distinctSessions: 2,
          message: null,
        },
      ],
      buckets: [
        {
          day: UsageDay.make("2026-12-18"),
          provider: "claude",
          model: "claude-opus-4-6",
          totals: {
            uncachedInputTokens: 1000,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 500,
            reasoningTokens: 0,
          },
          costUsd: 4.5,
          cacheSavingsUsd: 0,
          costSource: "providerReported",
          records: 3,
          unpricedRecords: 0,
          sessions: 2,
        },
        {
          day: UsageDay.make("2026-12-18"),
          provider: "codex",
          model: "gpt-5",
          totals: {
            uncachedInputTokens: 1000,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 100,
            reasoningTokens: 0,
          },
          costUsd: 0.75,
          cacheSavingsUsd: 0,
          costSource: "modelPriced",
          records: 1,
          unpricedRecords: 0,
          sessions: 1,
        },
        {
          day: UsageDay.make("2026-12-18"),
          provider: "cursor",
          model: "cursor-small",
          totals: {
            uncachedInputTokens: 200,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 50,
            reasoningTokens: 0,
          },
          costUsd: 0,
          cacheSavingsUsd: 0,
          costSource: "unpriced",
          records: 2,
          unpricedRecords: 2,
          unpricedTokens: 250,
          sessions: 1,
        },
      ],
    };

    const result = deriveTodayCostBreakdown({
      accounts: [claudeWork, claudeMain, codexMain],
      summary,
      activeInstanceId: "claudeWork",
      activeTitle: "Mobile booking",
      now: Date.parse("2026-12-18T15:00:00.000Z"),
    });

    expect(result.rows[0]?.reportedCostUsd).toBeNull();
    expect(result.rows[0]?.ambiguous).toBe(true);
    expect(result.rows[1]?.reportedCostUsd).toBeNull();
    expect(result.rows[1]?.ambiguous).toBe(true);
    expect(result.rows[2]?.reportedCostUsd).toBe(1.84);
    expect(result.rows[2]?.modelPricedEstimateUsd).toBe(0.75);
    expect(result.providerReportedUsd).toBe(4.5);
    expect(result.modelPricedUsd).toBe(0.75);
    expect(result.unpricedRecords).toBe(2);
    expect(result.unpricedTokens).toBe(250);
    expect(result.hasAmbiguousProvider).toBe(true);
    expect(result.singleReportingAccountName).toBeNull();
    expect(
      result.unattributedRows.some(
        (r) => r.provider === "claude" && r.reason === "multiple_profiles",
      ),
    ).toBe(true);
  });

  it("blocks compaction for missing permission, busy runs, pending requests, or unsupported provider", () => {
    const base = {
      hasThread: true,
      canOperate: true,
      hasAccount: true,
      accountUsable: true,
      providerSupportsCompact: true,
      hasCompactableConversation: true,
      projection: makeProjection(),
      shellStatus: "idle",
      settled: false,
    };
    expect(deriveCompactionAvailability(base)).toEqual({ allowed: true, reason: null });
    expect(deriveCompactionAvailability({ ...base, canOperate: false }).reason).toBe(
      "no_permission",
    );
    expect(deriveCompactionAvailability({ ...base, providerSupportsCompact: false }).reason).toBe(
      "unsupported",
    );
    expect(
      deriveCompactionAvailability({
        ...base,
        projection: makeProjection({
          runs: [
            { id: RunId.make("r-1"), status: "running" },
          ] as unknown as OrchestrationV2ThreadProjection["runs"],
        }),
      }).reason,
    ).toBe("busy");
    expect(
      deriveCompactionAvailability({
        ...base,
        projection: makeProjection({
          runtimeRequests: [
            { id: RuntimeRequestId.make("req-1"), status: "pending" },
          ] as unknown as OrchestrationV2ThreadProjection["runtimeRequests"],
        }),
      }).reason,
    ).toBe("pending_requests");
    expect(deriveCompactionAvailability({ ...base, settled: true }).reason).toBe("settled");
  });

  it("builds a safe export without paths, credentials, emails, filenames, or chat content", () => {
    const secretText = "SECRET_PROMPT_BODY C:\\Users\\alice\\key.pem sk-1234567890abcdef";
    const projection = makeProjection({
      messages: [
        {
          id: MessageId.make("m-1"),
          threadId: ThreadId.make("t-1"),
          runId: null,
          nodeId: null,
          role: "user",
          text: secretText,
          attachments: [],
          streaming: false,
          createdAt: dt("2026-12-18T14:10:00.000Z"),
          updatedAt: dt("2026-12-18T14:10:00.000Z"),
        },
      ] as unknown as OrchestrationV2ThreadProjection["messages"],
      visibleTurnItems: [
        {
          item: {
            id: NodeId.make("f-1"),
            type: "file_change",
            providerThreadId: ProviderThreadId.make("pt-1"),
            fileName: "C:\\Users\\alice\\private\\creds.json",
            diffStr: "+secret=value",
            status: "completed",
            createdAt: dt("2026-12-18T14:12:00.000Z"),
            updatedAt: dt("2026-12-18T14:12:00.000Z"),
          },
        },
      ] as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
    });
    const active = makeAccount("claudeWork", "claudeAgent", "Claude alice@example.com");
    const breakdown = deriveContextBreakdown(projection, makeSnapshot(10_000, 200_000));
    const cost = deriveTodayCostBreakdown({
      accounts: [active],
      summary: null,
      activeInstanceId: "claudeWork",
      activeTitle: "Sensitive secret title",
      now: Date.parse("2026-12-18T15:00:00.000Z"),
    });
    const serialized = JSON.stringify(
      buildSafeUsageExport({
        now: Date.parse("2026-12-18T15:00:00.000Z"),
        summary: null,
        active,
        model: "claude-opus-4-6",
        breakdown,
        cost,
        accountFallback: "Account",
      }),
    );

    expect(serialized).not.toContain("SECRET_PROMPT_BODY");
    expect(serialized).not.toContain("creds.json");
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("sk-1234567890abcdef");
    expect(serialized).not.toContain("Sensitive secret title");
    expect(serialized).not.toContain("private/branch");
    expect(serialized).not.toContain("C:\\\\Users");
  });
});
