import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  type MachineHandoff,
  type ModelSelection,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyPocketDraft,
  evaluatePocketComposerState,
  formatPocketElapsedMinutes,
  resolvePocketActiveRun,
  resolvePocketDraftLabel,
  shouldSubmitPocketComposerKey,
  type PocketComposerProjection,
  type PocketDraftLike,
} from "./PocketComposer.logic";

const CLAUDE_ID = ProviderInstanceId.make("claudeAgent");
const CODEX_ID = ProviderInstanceId.make("codex");
const THREAD_ID = ThreadId.make("thread-1");
const BASE_MODEL: ModelSelection = {
  instanceId: CLAUDE_ID,
  model: "claude-sonnet-4-6",
};

function makeDraft(overrides: Partial<PocketDraftLike> = {}): PocketDraftLike {
  return {
    prompt: "",
    images: [],
    files: [],
    persistedAttachments: [],
    terminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
    activeProvider: null,
    modelSelectionExplicit: false,
    runtimeMode: null,
    interactionMode: null,
    ...overrides,
  };
}

function makeThread(
  overrides: Partial<Parameters<typeof evaluatePocketComposerState>[0]["thread"]> = {},
): Parameters<typeof evaluatePocketComposerState>[0]["thread"] {
  return {
    id: THREAD_ID,
    providerInstanceId: CLAUDE_ID,
    modelSelection: BASE_MODEL,
    runtimeMode: "approval-required",
    interactionMode: "default",
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    ...overrides,
  };
}

function makeProjection(
  overrides: Partial<PocketComposerProjection> & {
    readonly thread?: Partial<PocketComposerProjection["thread"]>;
    readonly supportsActiveSteering?: boolean;
    readonly steersDuringCompaction?: boolean;
  } = {},
): PocketComposerProjection {
  const { supportsActiveSteering = true, steersDuringCompaction = false, ...rest } = overrides;
  return {
    runs: rest.runs ?? [],
    messages: rest.messages ?? [],
    providerThreads: rest.providerThreads ?? [
      { id: "pt-1", appThreadId: THREAD_ID, providerSessionId: "ps-1" } as never,
    ],
    providerSessions: rest.providerSessions ?? [
      {
        id: "ps-1",
        status: "running",
        capabilities: {
          turns: {
            supportsActiveSteering,
            supportsInterrupt: true,
            supportsSteeringByInterruptRestart: false,
            activeSteeringDuringCompaction: steersDuringCompaction,
          },
        },
      } as never,
    ],
    runtimeRequests: rest.runtimeRequests ?? [],
    turnItems: rest.turnItems ?? [],
    visibleTurnItems: rest.visibleTurnItems ?? [],
    thread: {
      id: THREAD_ID,
      activeProviderThreadId: "pt-1" as never,
      runtimeMode: "approval-required",
      interactionMode: "default",
      modelSelection: BASE_MODEL,
      ...rest.thread,
    },
  };
}

describe("classifyPocketDraft", () => {
  it("treats plain text and passive model metadata as inline-safe", () => {
    const result = classifyPocketDraft({
      draft: makeDraft({
        prompt: "Check the sold-out dates too.",
        modelSelectionByProvider: {
          [CLAUDE_ID]: { instanceId: CLAUDE_ID, model: "claude-opus-4-6" },
        },
        modelSelectionExplicit: false,
      }),
      threadProviderInstanceId: CLAUDE_ID,
      threadModelSelection: BASE_MODEL,
      threadRuntimeMode: "approval-required",
      threadInteractionMode: "default",
    });

    expect(result.hasComplexDraft).toBe(false);
    expect(result.extraSummary).toBe("none");
  });

  it.each([
    ["attachment", makeDraft({ prompt: "hi", images: [{ id: "img-1" }] }), "attachments"],
    ["context", makeDraft({ prompt: "hi", replyTo: { id: "ctx-1" } }), "context"],
    ["mixed", makeDraft({ files: [{ id: "f-1" }], terminalContexts: [{ id: "t-1" }] }), "mixed"],
    ["slash command", makeDraft({ prompt: "  /compact" }), "none"],
    ["provider override", makeDraft({ prompt: "hi", activeProvider: CODEX_ID }), "none"],
    [
      "explicit model override",
      makeDraft({
        prompt: "hi",
        modelSelectionExplicit: true,
        modelSelectionByProvider: {
          [CLAUDE_ID]: { instanceId: CLAUDE_ID, model: "claude-opus-4-6" },
        },
      }),
      "none",
    ],
    ["runtime mode override", makeDraft({ prompt: "hi", runtimeMode: "full-access" }), "none"],
  ] as const)("routes %s drafts to full chat", (_label, draft, extraSummary) => {
    const result = classifyPocketDraft({
      draft,
      threadProviderInstanceId: CLAUDE_ID,
      threadModelSelection: BASE_MODEL,
      threadRuntimeMode: "approval-required",
      threadInteractionMode: "default",
    });

    expect(result.hasComplexDraft).toBe(true);
    expect(result.extraSummary).toBe(extraSummary);
  });
});

describe("evaluatePocketComposerState", () => {
  it("blocks sending while approval or question is pending and exposes exact waiting run for Stop", () => {
    const runId = RunId.make("run-wait");
    const state = evaluatePocketComposerState({
      connected: true,
      grantKnown: true,
      canOperate: true,
      thread: makeThread({ hasPendingApprovals: true }),
      projection: makeProjection({
        runs: [
          {
            id: runId,
            status: "waiting",
            startedAt: "2026-12-18T12:00:00Z",
            requestedAt: "2026-12-18T11:59:00Z",
          } as never,
        ],
      }),
      hasEvidenceApproval: true,
      approvalAtMs: Date.parse("2026-12-18T12:01:00Z"),
      draft: makeDraft({ prompt: "Go ahead with the test" }),
      followUpBehavior: "steer",
      sending: false,
      stopping: false,
    });

    expect(state.pendingKind).toBe("approval");
    expect(state.actionKind).toBe("blocked_pending");
    expect(state.blockedReason).toBe("pending_approval");
    expect(state.activeRunId).toBe(runId);
    expect(state.canInterrupt).toBe(true);
  });

  it("does not expose Stop for a finished waiting checkpoint run without pending requests", () => {
    const active = resolvePocketActiveRun({
      thread: makeThread(),
      projection: makeProjection({
        runs: [{ id: RunId.make("run-ckpt"), status: "waiting" } as never],
      }),
      pendingKind: null,
    });

    expect(active.runId).toBeNull();
  });

  it("steers an active turn when supported and queues when compaction blocks steering", () => {
    const runId = RunId.make("run-live");
    const steerable = evaluatePocketComposerState({
      connected: true,
      grantKnown: true,
      canOperate: true,
      thread: makeThread(),
      projection: makeProjection({
        runs: [{ id: runId, status: "running", userMessageId: "msg-1" } as never],
      }),
      hasEvidenceApproval: false,
      approvalAtMs: null,
      draft: makeDraft({ prompt: "Also check mobile" }),
      followUpBehavior: "steer",
      sending: false,
      stopping: false,
    });
    expect(steerable.actionKind).toBe("steer");
    expect(steerable.canSteer).toBe(true);
    expect(steerable.canInterrupt).toBe(true);

    const compacting = evaluatePocketComposerState({
      connected: true,
      grantKnown: true,
      canOperate: true,
      thread: makeThread(),
      projection: makeProjection({
        runs: [{ id: runId, status: "running", userMessageId: "msg-1" } as never],
        visibleTurnItems: [
          {
            visibility: "local",
            sourceThreadId: THREAD_ID,
            item: { type: "compaction", runId, status: "running" },
          } as never,
        ],
        steersDuringCompaction: false,
      }),
      hasEvidenceApproval: false,
      approvalAtMs: null,
      draft: makeDraft({ prompt: "Also check mobile" }),
      followUpBehavior: "steer",
      sending: false,
      stopping: false,
    });
    expect(compacting.canSteer).toBe(false);
    expect(compacting.actionKind).toBe("queue");
  });

  it("fails closed when permissions are unknown, read-only, or offline while keeping edit state truthful", () => {
    const unknown = evaluatePocketComposerState({
      connected: true,
      grantKnown: false,
      canOperate: false,
      thread: makeThread(),
      projection: makeProjection(),
      hasEvidenceApproval: false,
      approvalAtMs: null,
      draft: makeDraft({ prompt: "hello" }),
      followUpBehavior: "steer",
      sending: false,
      stopping: false,
    });
    expect(unknown.canEdit).toBe(true);
    expect(unknown.actionKind).toBe("disabled");
    expect(unknown.blockedReason).toBe("permission_unknown");
    expect(unknown.canInterrupt).toBe(false);

    const readOnly = evaluatePocketComposerState({
      connected: true,
      grantKnown: true,
      canOperate: false,
      thread: makeThread(),
      projection: makeProjection(),
      hasEvidenceApproval: false,
      approvalAtMs: null,
      draft: makeDraft({ prompt: "hello" }),
      followUpBehavior: "steer",
      sending: false,
      stopping: false,
    });
    expect(readOnly.canEdit).toBe(false);
    expect(readOnly.blockedReason).toBe("read_only");

    const offline = evaluatePocketComposerState({
      connected: false,
      grantKnown: true,
      canOperate: true,
      thread: makeThread(),
      projection: makeProjection({
        runs: [{ id: RunId.make("r-1"), status: "running" } as never],
      }),
      hasEvidenceApproval: false,
      approvalAtMs: null,
      draft: makeDraft({ prompt: "hello" }),
      followUpBehavior: "steer",
      sending: false,
      stopping: false,
    });
    expect(offline.canEdit).toBe(true);
    expect(offline.blockedReason).toBe("offline");
    expect(offline.canInterrupt).toBe(false);
  });

  it("allows normal send only for idle, connected, authorized, plain-text drafts", () => {
    const state = evaluatePocketComposerState({
      connected: true,
      grantKnown: true,
      canOperate: true,
      thread: makeThread(),
      projection: makeProjection(),
      hasEvidenceApproval: false,
      approvalAtMs: null,
      draft: makeDraft({ prompt: "Check the sold-out dates too." }),
      followUpBehavior: "steer",
      sending: false,
      stopping: false,
    });
    expect(state.actionKind).toBe("send");
    expect(state.dispatchMode).toBe("auto");
    expect(state.canInterrupt).toBe(false);
  });
});

describe("resolvePocketDraftLabel", () => {
  const arrival: Pick<MachineHandoff, "draft" | "sourceLabel"> = {
    draft: "Check the sold-out dates too.",
    sourceLabel: "Tablet",
  };

  it("reports received origin only when the incoming draft text is actually present", () => {
    expect(
      resolvePocketDraftLabel({
        layout: "desktop",
        hasDraft: true,
        draftText: "Check the sold-out dates too.",
        arrival,
        connected: true,
        readOnly: false,
      }),
    ).toEqual({ kind: "received_exact", sourceLabel: "Tablet" });

    expect(
      resolvePocketDraftLabel({
        layout: "desktop",
        hasDraft: true,
        draftText: "Check the sold-out dates too.\nAnd mobile.",
        arrival,
        connected: true,
        readOnly: false,
      }),
    ).toEqual({ kind: "received_edited", sourceLabel: "Tablet" });

    expect(
      resolvePocketDraftLabel({
        layout: "desktop",
        hasDraft: true,
        draftText: "Completely new text",
        arrival,
        connected: true,
        readOnly: false,
      }),
    ).toEqual({ kind: "desktop_draft" });
  });

  it("keeps tablet and empty labels truthful", () => {
    expect(
      resolvePocketDraftLabel({
        layout: "tablet",
        hasDraft: true,
        draftText: "Local draft",
        arrival: null,
        connected: true,
        readOnly: false,
      }),
    ).toEqual({ kind: "tablet_draft" });

    expect(
      resolvePocketDraftLabel({
        layout: "tablet",
        hasDraft: false,
        draftText: "",
        arrival: null,
        connected: true,
        readOnly: false,
      }),
    ).toEqual({ kind: "none" });
  });
});

describe("formatPocketElapsedMinutes & shouldSubmitPocketComposerKey", () => {
  it("computes real elapsed minutes and rejects invalid or future timestamps", () => {
    const now = Date.parse("2026-12-18T12:10:00Z");
    expect(formatPocketElapsedMinutes(Date.parse("2026-12-18T12:08:00Z"), now)).toBe(2);
    expect(formatPocketElapsedMinutes(Date.parse("2026-12-18T12:12:00Z"), now)).toBeNull();
    expect(formatPocketElapsedMinutes(null, now)).toBeNull();
  });

  it("guards Enter submission against plain Enter, Shift+Enter, and IME confirmation", () => {
    const base = {
      key: "Enter",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 13,
      timeStamp: 1000,
    };
    expect(shouldSubmitPocketComposerKey(base, null)).toBe(true);
    expect(shouldSubmitPocketComposerKey({ ...base, metaKey: false }, null)).toBe(false);
    expect(shouldSubmitPocketComposerKey({ ...base, shiftKey: true }, null)).toBe(false);
    expect(shouldSubmitPocketComposerKey({ ...base, isComposing: true }, null)).toBe(false);
    expect(shouldSubmitPocketComposerKey({ ...base, keyCode: 229 }, null)).toBe(false);
    expect(shouldSubmitPocketComposerKey(base, 975)).toBe(false);
    expect(shouldSubmitPocketComposerKey(base, 900)).toBe(true);
  });
});
