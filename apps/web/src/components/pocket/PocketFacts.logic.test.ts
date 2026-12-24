import {
  parseAssistantChecksReport,
  parseTestOutputChecks,
  selectPocketChecks,
  selectPocketMessages,
} from "@t3tools/client-runtime/pocket-activity";
import {
  CHECKPOINT_DIFF_TRUNCATED_MARKER,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationGetTurnDiffResult,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  derivePocketFacts,
  extractPocketDiffExcerpt,
  matchesPocketDiffResponse,
  normalizePocketSelection,
  parseUnifiedDiffFiles,
  selectPocketDecision,
  selectPocketDiffCheckpoint,
} from "./PocketFacts.logic";

const THREAD_ID = ThreadId.make("thread-pocket");
const OTHER_THREAD_ID = ThreadId.make("thread-parent");
const RUN_1 = RunId.make("run-1");
const RUN_2 = RunId.make("run-2");
const RUN_RB = RunId.make("run-rb");
const NODE_1 = NodeId.make("node-1");
const SESSION_1 = ProviderSessionId.make("ps-1");
const SCOPE_1 = CheckpointScopeId.make("scope-1");
const CP_1 = CheckpointId.make("cp-1");
const CP_2 = CheckpointId.make("cp-2");
const CP_RB = CheckpointId.make("cp-rb");
const WORKSPACE_ROOT = "/workspace/app";
const CWD = "/workspace/app";

const T1 = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
const T2 = DateTime.makeUnsafe("2026-12-18T12:01:00.000Z");
const T3 = DateTime.makeUnsafe("2026-12-18T12:02:00.000Z");
const T4 = DateTime.makeUnsafe("2026-12-18T12:03:00.000Z");
const T1_MS = DateTime.toEpochMillis(T1);
const T2_MS = DateTime.toEpochMillis(T2);
const T3_MS = DateTime.toEpochMillis(T3);

function run(id: RunId, ordinal: number, status: OrchestrationV2Run["status"]): OrchestrationV2Run {
  return {
    id,
    status,
    ordinal,
  } as unknown as OrchestrationV2Run;
}

function itemBase(overrides?: {
  readonly id?: TurnItemId;
  readonly threadId?: ThreadId;
  readonly runId?: RunId | null;
  readonly nodeId?: NodeId | null;
  readonly ordinal?: number;
  readonly startedAt?: DateTime.Utc;
  readonly updatedAt?: DateTime.Utc;
}) {
  return {
    id: overrides?.id ?? TurnItemId.make("item-1"),
    threadId: overrides?.threadId ?? THREAD_ID,
    runId: overrides?.runId === undefined ? RUN_1 : overrides.runId,
    nodeId: overrides?.nodeId === undefined ? NODE_1 : overrides.nodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: overrides?.ordinal ?? 1,
    status: "completed" as const,
    title: null,
    startedAt: overrides?.startedAt ?? T1,
    completedAt: overrides?.updatedAt ?? T2,
    updatedAt: overrides?.updatedAt ?? T2,
  };
}

function projected(
  item: OrchestrationV2TurnItem,
  position: number,
  visibility: OrchestrationV2ProjectedTurnItem["visibility"] = "local",
  sourceThreadId: ThreadId = THREAD_ID,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility,
    sourceThreadId,
    sourceItemId: item.id,
    item,
  };
}

function checkpoint(overrides: {
  readonly id: CheckpointId;
  readonly runId: RunId;
  readonly appRunOrdinal: number;
  readonly status?: OrchestrationV2Checkpoint["status"];
  readonly files: OrchestrationV2Checkpoint["files"];
  readonly filesTotal?: OrchestrationV2Checkpoint["filesTotal"];
}): OrchestrationV2Checkpoint {
  return {
    id: overrides.id,
    scopeId: SCOPE_1,
    runId: overrides.runId,
    appRunOrdinal: overrides.appRunOrdinal,
    ordinalWithinScope: overrides.appRunOrdinal,
    ref: CheckpointRef.make(`refs/t3/${overrides.id}`),
    status: overrides.status ?? "ready",
    files: overrides.files,
    ...(overrides.filesTotal ? { filesTotal: overrides.filesTotal } : {}),
    capturedAt: T3,
  } as unknown as OrchestrationV2Checkpoint;
}

function makeProjection(
  overrides: Partial<OrchestrationV2ThreadProjection>,
): OrchestrationV2ThreadProjection {
  return {
    thread: { id: THREAD_ID },
    runs: [run(RUN_1, 1, "completed"), run(RUN_RB, 2, "rolled_back")],
    messages: [],
    plans: [],
    checkpoints: [],
    providerSessions: [{ id: SESSION_1, cwd: CWD }],
    runtimeRequests: [],
    turnItems: [],
    visibleTurnItems: [],
    ...overrides,
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("PocketFacts.logic", () => {
  it("projects local active user and assistant messages and drops inherited, rolled-back, and non-prose items", () => {
    const inheritedUser: OrchestrationV2TurnItem = {
      ...itemBase({ id: TurnItemId.make("u-inh"), threadId: OTHER_THREAD_ID }),
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("m-inh"),
      inputIntent: "turn_start",
      text: "Inherited prompt",
      attachments: [],
    };
    const boundedAssistant: OrchestrationV2TurnItem = {
      ...itemBase({
        id: TurnItemId.make("a-bounded"),
        startedAt: T2,
        updatedAt: T2,
      }),
      type: "assistant_message",
      messageId: MessageId.make("m-bounded"),
      text: "Reply only on timeline item",
      streaming: false,
    };
    const rolledBackAssistant: OrchestrationV2TurnItem = {
      ...itemBase({ id: TurnItemId.make("a-rb"), runId: RUN_RB, startedAt: T3, updatedAt: T3 }),
      type: "assistant_message",
      messageId: MessageId.make("m-rb"),
      text: "Rolled back reply",
      streaming: false,
    };

    const projection = makeProjection({
      messages: [
        {
          id: MessageId.make("m-inh"),
          threadId: THREAD_ID,
          runId: RUN_1,
          nodeId: NODE_1,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "Should stay excluded",
          attachments: [],
          streaming: false,
          createdAt: T1,
          updatedAt: T1,
        },
        {
          id: MessageId.make("m-user"),
          threadId: THREAD_ID,
          runId: RUN_1,
          nodeId: NODE_1,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "  Keep the guest count  ",
          attachments: [],
          streaming: false,
          createdAt: T1,
          updatedAt: T1,
        },
        {
          id: MessageId.make("m-rb"),
          threadId: THREAD_ID,
          runId: RUN_RB,
          nodeId: NODE_1,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          text: "Rolled back",
          attachments: [],
          streaming: false,
          createdAt: T3,
          updatedAt: T3,
        },
        {
          id: MessageId.make("m-note"),
          threadId: THREAD_ID,
          runId: RUN_1,
          nodeId: NODE_1,
          role: "assistant",
          createdBy: "system",
          creationSource: "server",
          notification: { source: { kind: "command" }, text: "done", outcome: "completed" },
          text: "Background notice",
          attachments: [],
          streaming: false,
          createdAt: T2,
          updatedAt: T2,
        },
        {
          id: MessageId.make("m-script"),
          threadId: THREAD_ID,
          runId: RUN_1,
          nodeId: NODE_1,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          workflowScript: true,
          text: "script body",
          attachments: [],
          streaming: false,
          createdAt: T1,
          updatedAt: T1,
        },
        {
          id: MessageId.make("m-compact"),
          threadId: THREAD_ID,
          runId: RUN_1,
          nodeId: NODE_1,
          role: "user",
          createdBy: "agent",
          creationSource: "server",
          idleCompaction: "onReturn",
          text: "/compact",
          attachments: [],
          streaming: false,
          createdAt: T1,
          updatedAt: T1,
        },
      ] as unknown as OrchestrationV2ThreadProjection["messages"],
      visibleTurnItems: [
        projected(inheritedUser, 0, "inherited", OTHER_THREAD_ID),
        projected(boundedAssistant, 2, "local", THREAD_ID),
        projected(rolledBackAssistant, 3, "local", THREAD_ID),
      ],
    });

    expect(selectPocketMessages(projection, THREAD_ID)).toEqual([
      {
        id: "m-user",
        role: "user",
        text: "Keep the guest count",
        atMs: T1_MS,
      },
      {
        id: "m-bounded",
        role: "assistant",
        text: "Reply only on timeline item",
        atMs: T2_MS,
      },
    ]);
  });

  it("extracts the latest resolved shell command approval receipt and ignores pending, rolled-back, or non-shell requests", () => {
    const nativeAccept = {
      driver: ProviderDriverKind.make("codex"),
      nativeId: "call-accept",
      strength: "strong" as const,
    };
    const nativeDecline = {
      driver: ProviderDriverKind.make("codex"),
      nativeId: "call-decline",
      strength: "strong" as const,
    };
    const nativeRb = {
      driver: ProviderDriverKind.make("codex"),
      nativeId: "call-rb",
      strength: "strong" as const,
    };
    const reqAccept = RuntimeRequestId.make("req-accept");
    const reqDecline = RuntimeRequestId.make("req-decline");
    const reqNoShell = RuntimeRequestId.make("req-no-shell");
    const reqPending = RuntimeRequestId.make("req-pending");
    const reqRb = RuntimeRequestId.make("req-rb");

    const rows: OrchestrationV2ProjectedTurnItem[] = [
      projected(
        {
          ...itemBase({ id: TurnItemId.make("cmd-1") }),
          type: "command_execution",
          input: "vp run test:mobile",
          nativeItemRef: nativeAccept,
        },
        0,
      ),
      projected(
        {
          ...itemBase({ id: TurnItemId.make("apr-1") }),
          type: "approval_request",
          requestId: reqAccept,
          requestKind: "command",
          nativeItemRef: nativeAccept,
        },
        1,
      ),
      projected(
        {
          ...itemBase({ id: TurnItemId.make("cmd-2") }),
          type: "command_execution",
          input: "rm -rf build",
          nativeItemRef: nativeDecline,
        },
        2,
      ),
      projected(
        {
          ...itemBase({ id: TurnItemId.make("apr-2") }),
          type: "approval_request",
          requestId: reqDecline,
          requestKind: "command",
          nativeItemRef: nativeDecline,
        },
        3,
      ),
      projected(
        {
          ...itemBase({ id: TurnItemId.make("apr-3") }),
          type: "approval_request",
          requestId: reqNoShell,
          requestKind: "command",
          reason: "Open web page",
        },
        4,
      ),
      projected(
        {
          ...itemBase({ id: TurnItemId.make("apr-4") }),
          type: "approval_request",
          requestId: reqPending,
          requestKind: "command",
          nativeItemRef: nativeAccept,
        },
        5,
      ),
      projected(
        {
          ...itemBase({ id: TurnItemId.make("cmd-rb"), runId: RUN_RB }),
          type: "command_execution",
          input: "echo rolled-back",
          nativeItemRef: nativeRb,
        },
        6,
      ),
      projected(
        {
          ...itemBase({ id: TurnItemId.make("apr-rb"), runId: RUN_RB }),
          type: "approval_request",
          requestId: reqRb,
          requestKind: "command",
          nativeItemRef: nativeRb,
        },
        7,
      ),
    ];

    const requests: OrchestrationV2RuntimeRequest[] = [
      {
        id: reqAccept,
        nodeId: NODE_1,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "resolved",
        responseCapability: { type: "live", providerSessionId: SESSION_1 },
        createdAt: T1,
        resolvedAt: T2,
        decision: "accept",
      },
      {
        id: reqDecline,
        nodeId: NODE_1,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "resolved",
        responseCapability: { type: "live", providerSessionId: SESSION_1 },
        createdAt: T2,
        resolvedAt: T3,
        decision: "decline",
      },
      {
        id: reqNoShell,
        nodeId: NODE_1,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "resolved",
        responseCapability: { type: "live", providerSessionId: SESSION_1 },
        createdAt: T3,
        resolvedAt: T4,
        decision: "acceptAlways",
      },
      {
        id: reqPending,
        nodeId: NODE_1,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: SESSION_1 },
        createdAt: T4,
        resolvedAt: null,
      },
      {
        id: reqRb,
        nodeId: NODE_1,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "resolved",
        responseCapability: { type: "live", providerSessionId: SESSION_1 },
        createdAt: T4,
        resolvedAt: T4,
        decision: "accept",
      },
    ];

    const projection = makeProjection({
      visibleTurnItems: rows,
      runtimeRequests: requests,
    });

    expect(selectPocketDecision(projection, THREAD_ID)).toEqual({
      command: "rm -rf build",
      atMs: T3_MS,
      approved: false,
      once: false,
    });

    const acceptedOnly = makeProjection({
      visibleTurnItems: rows.slice(0, 2),
      runtimeRequests: [requests[0]!],
    });
    expect(selectPocketDecision(acceptedOnly, THREAD_ID)).toEqual({
      command: "vp run test:mobile",
      atMs: T2_MS,
      approved: true,
      once: true,
    });
  });

  it("parses factual test counts across runners and assistant prose without guessing", () => {
    expect(
      parseTestOutputChecks(
        "\x1b[32m Test Files  2 passed (2)\x1b[39m\n\x1b[1m\x1b[32m Tests  6 passed | 2 failed (8)\x1b[39m\x1b[22m",
      ),
    ).toEqual({ passed: 6, total: 8, detail: "Tests 6 passed | 2 failed (8)" });

    expect(parseTestOutputChecks("Tests: 6 passed, 1 skipped, 7 total")).toEqual({
      passed: 6,
      total: 7,
      detail: "Tests: 6 passed, 1 skipped, 7 total",
    });

    expect(
      parseTestOutputChecks("test result: ok. 8 passed; 0 failed; 2 ignored; 0 measured"),
    ).toEqual({ passed: 8, total: 8, detail: "8 passed, 2 ignored" });

    expect(parseTestOutputChecks("=== 5 passed, 1 failed, 2 warnings in 0.91s ===")).toEqual({
      passed: 5,
      total: 6,
      detail: "5 passed, 1 failed, 2 warnings",
    });

    expect(parseTestOutputChecks("ℹ tests 4\nℹ pass 3\nℹ fail 1")).toEqual({
      passed: 3,
      total: 4,
      detail: "3 passed, 1 failed",
    });

    expect(parseTestOutputChecks("8 passing (12ms)\n2 failing", { isTestCommand: true })).toEqual({
      passed: 8,
      total: 10,
      detail: "8 passed, 2 failed",
    });
    expect(parseTestOutputChecks("8 passing (12ms)", { isTestCommand: false })).toBeNull();

    expect(parseTestOutputChecks("Tests ran great, 3 passed smoke check")).toBeNull();
    expect(parseTestOutputChecks("Tests  8 passed (6)")).toBeNull();
    expect(parseTestOutputChecks("Tests  0 passed (0)")).toBeNull();

    expect(parseAssistantChecksReport("6 of 8 desktop checks passed.")).toEqual({
      passed: 6,
      total: 8,
      detail: "6 of 8 desktop checks passed",
    });
    expect(parseAssistantChecksReport("All checks pass and look great!")).toBeNull();
    expect(parseAssistantChecksReport("If 6 tests passed we would ship.")).toBeNull();
    expect(parseAssistantChecksReport("If 6 of 8 checks passed we would ship.")).toBeNull();
    expect(parseAssistantChecksReport("9/8 checks passed")).toBeNull();
    expect(parseAssistantChecksReport("passed 9 of 8 checks")).toBeNull();
  });

  it("prevents stale passing counts after a failed test command while preserving prior counts during pending runs", () => {
    const passedCmdId = TurnItemId.make("cmd-pass");
    const passedCmd: OrchestrationV2TurnItem = {
      ...itemBase({ id: passedCmdId }),
      type: "command_execution",
      input: "vp test run",
      outputOmitted: true,
      exitCode: 0,
    };
    const pendingCmd: OrchestrationV2TurnItem = {
      ...itemBase({ id: TurnItemId.make("cmd-pend") }),
      type: "command_execution",
      input: "vp run test:mobile",
      status: "pending",
      completedAt: null,
    };
    const pendingProjection = makeProjection({
      visibleTurnItems: [projected(passedCmd, 0), projected(pendingCmd, 1)],
    });
    expect(
      selectPocketChecks({
        projection: pendingProjection,
        threadId: THREAD_ID,
        streamedCommand: { itemId: passedCmdId, text: "Tests  6 passed (6)" },
      }),
    ).toEqual({ passed: 6, total: 6, detail: "Tests 6 passed (6)" });

    const crashedCmd: OrchestrationV2TurnItem = {
      ...itemBase({ id: TurnItemId.make("cmd-crash") }),
      type: "command_execution",
      input: "vitest run",
      status: "failed",
      exitCode: 1,
      output: "Tests  6 passed (6)\nUnhandled crash",
    };
    const failedProjection = makeProjection({
      messages: [
        {
          id: MessageId.make("m-old-ok"),
          threadId: THREAD_ID,
          runId: RUN_1,
          nodeId: NODE_1,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          text: "8/8 checks passed",
          attachments: [],
          streaming: false,
          createdAt: T1,
          updatedAt: T1,
        },
      ] as unknown as OrchestrationV2ThreadProjection["messages"],
      visibleTurnItems: [projected(passedCmd, 0), projected(crashedCmd, 1)],
    });
    expect(
      selectPocketChecks({
        projection: failedProjection,
        threadId: THREAD_ID,
        streamedCommand: { itemId: passedCmdId, text: "Tests  6 passed (6)" },
      }),
    ).toBeNull();

    const toolProjection = makeProjection({
      visibleTurnItems: [
        projected(
          {
            ...itemBase({ id: TurnItemId.make("tool-checks") }),
            type: "dynamic_tool",
            toolName: "verify_suite",
            input: {},
            output: { passed: 7, failed: 1 },
          },
          0,
        ),
      ],
    });
    expect(selectPocketChecks({ projection: toolProjection, threadId: THREAD_ID })).toEqual({
      passed: 7,
      total: 8,
      detail: "7 passed, 1 failed",
    });
  });

  it("parses unified diffs safely across new files, hunk dashes, truncation, and extracts bounded context excerpts", () => {
    const rawDiff = [
      "diff --git a/src/BookingBar.tsx b/src/BookingBar.tsx",
      "--- a/src/BookingBar.tsx",
      "+++ b/src/BookingBar.tsx",
      "@@ -40,5 +40,5 @@",
      " const cap = room.capacity;",
      " const state = ready;",
      "-setGuests(1);",
      "+setGuests((previous) =>",
      "+  Math.min(previous, cap));",
      "--- kept as prose inside hunk?",
      " return guests;",
      "diff --git a/src/new.ts b/src/new.ts",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,2 @@",
      "+export const a = 1;",
      "+export const b = 2;" + CHECKPOINT_DIFF_TRUNCATED_MARKER,
    ].join("\n");

    const parsed = parseUnifiedDiffFiles(rawDiff, CWD, WORKSPACE_ROOT);
    const booking = parsed.get("src/BookingBar.tsx")!;
    expect(booking.added).toBe(2);
    expect(booking.removed).toBe(2);
    expect(booking.firstChangedLine).toBe(42);

    const excerpt = extractPocketDiffExcerpt(booking, null, { contextLines: 1, maxLines: 5 });
    expect(excerpt.line).toBe(42);
    expect(excerpt.lines).toEqual([
      { number: 41, kind: "context", text: "const state = ready;" },
      { number: 42, kind: "remove", text: "setGuests(1);" },
      { number: 42, kind: "add", text: "setGuests((previous) =>" },
      { number: 43, kind: "add", text: "  Math.min(previous, cap));" },
      { number: 43, kind: "remove", text: "-- kept as prose inside hunk?" },
    ]);

    expect(parsed.get("src/new.ts")).toMatchObject({
      added: 2,
      removed: 0,
      firstChangedLine: 1,
    });
    expect(
      normalizePocketSelection({ path: "../outside.ts", line: 1 }, CWD, WORKSPACE_ROOT),
    ).toBeNull();
  });

  it("guards checkpoint diff selection and responses by target checkpoint and prioritizes selected file and line", () => {
    const projection = makeProjection({
      runs: [run(RUN_1, 1, "completed"), run(RUN_2, 2, "completed"), run(RUN_RB, 3, "rolled_back")],
      checkpoints: [
        checkpoint({
          id: CP_1,
          runId: RUN_1,
          appRunOrdinal: 1,
          files: [{ path: "src/BookingBar.tsx", kind: "modified", additions: 2, deletions: 1 }],
        }),
        checkpoint({
          id: CP_2,
          runId: RUN_2,
          appRunOrdinal: 2,
          files: [{ path: "src/Other.ts", kind: "modified", additions: 1, deletions: 0 }],
        }),
        checkpoint({
          id: CP_RB,
          runId: RUN_RB,
          appRunOrdinal: 3,
          files: [{ path: "src/BookingBar.tsx", kind: "modified", additions: 9, deletions: 9 }],
        }),
      ],
    });

    const target = selectPocketDiffCheckpoint({
      projection,
      thread: { latestRun: { runId: RUN_2 } } as never,
      selectedPath: "src/BookingBar.tsx",
      cwd: CWD,
      workspaceRoot: WORKSPACE_ROOT,
    });
    expect(target).toEqual({
      checkpointId: CP_1,
      runId: RUN_1,
      fromTurnCount: 0,
      toTurnCount: 1,
      expectedCheckpoint: { runId: RUN_1, checkpointId: CP_1 },
      status: "ready",
    });

    const matchingDiff: OrchestrationGetTurnDiffResult = {
      threadId: THREAD_ID,
      fromTurnCount: 0,
      toTurnCount: 1,
      expectedCheckpoint: { runId: RUN_1, checkpointId: CP_1 },
      diff: [
        "diff --git a/src/BookingBar.tsx b/src/BookingBar.tsx",
        "--- a/src/BookingBar.tsx",
        "+++ b/src/BookingBar.tsx",
        "@@ -41,2 +41,3 @@",
        " const x = 1;",
        "-setGuests(1);",
        "+setGuests(prev =>",
        "+  Math.min(prev, cap));",
      ].join("\n"),
    };

    expect(matchesPocketDiffResponse(matchingDiff, THREAD_ID, target)).toBe(true);
    expect(
      matchesPocketDiffResponse(
        { ...matchingDiff, expectedCheckpoint: { runId: RUN_2, checkpointId: CP_2 } },
        THREAD_ID,
        target,
      ),
    ).toBe(false);
    expect(
      matchesPocketDiffResponse({ ...matchingDiff, threadId: OTHER_THREAD_ID }, THREAD_ID, target),
    ).toBe(false);

    const facts = derivePocketFacts({
      projection,
      thread: { id: THREAD_ID, latestRun: { runId: RUN_2 } } as never,
      selected: { path: `${WORKSPACE_ROOT}/src/BookingBar.tsx`, line: 42 },
      cwd: CWD,
      workspaceRoot: WORKSPACE_ROOT,
      checkpointDiff: matchingDiff,
      checkpointTarget: target,
    });
    expect(facts.path).toBe("src/BookingBar.tsx");
    expect(facts.line).toBe(42);
    expect(facts.files).toEqual([
      { path: "src/Other.ts", added: 1, removed: 0, line: null },
      { path: "src/BookingBar.tsx", added: 2, removed: 1, line: 42 },
    ]);
    expect(facts.lines).toHaveLength(4);
  });

  it("falls back to file_change snippets without guessing line numbers when checkpoint diff is unavailable", () => {
    const projection = makeProjection({
      visibleTurnItems: [
        projected(
          {
            ...itemBase({ id: TurnItemId.make("edit-1") }),
            type: "file_change",
            fileName: "src/widget.ts",
            oldStr: "const count = 1;",
            newStr: "const count = previous;",
          },
          0,
        ),
      ],
    });
    const facts = derivePocketFacts({
      projection,
      thread: { id: THREAD_ID, latestRun: { runId: RUN_1 } } as never,
      selected: null,
      cwd: CWD,
      workspaceRoot: WORKSPACE_ROOT,
      checkpointDiff: null,
      checkpointTarget: null,
    });
    expect(facts.files).toEqual([
      { path: "src/widget.ts", added: null, removed: null, line: null },
    ]);
    expect(facts.path).toBe("src/widget.ts");
    expect(facts.line).toBeNull();
    expect(facts.lines).toEqual([
      { number: null, kind: "remove", text: "const count = 1;" },
      { number: null, kind: "add", text: "const count = previous;" },
    ]);
  });
});
