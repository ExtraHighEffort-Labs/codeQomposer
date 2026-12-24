import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import { pendingDraftWork } from "../chat/pendingDraftWork";
import {
  countInterruptibleEnvironmentWork,
  evaluateDraftReadiness,
  evaluateRestartReadiness,
  hasInFlightMessageDelivery,
  hasInMemoryHeldImages,
  hasNonPersistedComposerImages,
  hasPendingUserInputDrafts,
  hasUnsavedPullRequestReview,
  hasUnuploadedComposerFiles,
  type RestartReadinessInput,
} from "./useRestartReadiness.logic";

const ENV_ID = EnvironmentId.make("env-local");
const PROJECT_ID = ProjectId.make("proj-1");
const PROVIDER_ID = ProviderInstanceId.make("codex");
const NOW = DateTime.makeUnsafe("2026-12-19T00:00:00.000Z");

function makeThread(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make(id),
    projectId: PROJECT_ID,
    title: "Secret thread title",
    providerInstanceId: PROVIDER_ID,
    modelSelection: {
      instanceId: PROVIDER_ID,
      model: "gpt-5",
    },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { kind: "root" },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    activityRunStatus: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [PROVIDER_ID],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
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
    ...overrides,
  } as OrchestrationV2ThreadShell;
}

function makeSnapshot(
  threads: ReadonlyArray<OrchestrationV2ThreadShell> = [],
): OrchestrationV2ShellSnapshot {
  return {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [],
    threads,
    archivedThreads: [],
  } as unknown as OrchestrationV2ShellSnapshot;
}

function readyInput(overrides: Partial<RestartReadinessInput> = {}): RestartReadinessInput {
  return {
    composerPersistence: { durable: true, pending: false, failed: false },
    hasPendingDraftWork: false,
    hasPreparingImages: false,
    hasNonPersistedImages: false,
    hasUnuploadedLocalFiles: false,
    hasUploadingAttachment: false,
    hasFailedAttachment: false,
    hasUnsavedProjectFiles: false,
    hasPendingQuestionAttachmentPrep: false,
    hasPendingUserInputDrafts: false,
    hasUnsavedPullRequestReview: false,
    hasInFlightMessageDelivery: false,
    hasInMemoryHeldImages: false,
    connectionPhase: "connected",
    shellStatus: "live",
    snapshot: makeSnapshot(),
    runningTerminalCount: 0,
    ...overrides,
  };
}

describe("draft classification helpers", () => {
  it("flags images absent from persistedAttachments or marked non-persisted", () => {
    expect(
      hasNonPersistedComposerImages({
        a: {
          images: [{ id: "img-1" }],
          files: [],
          nonPersistedImageIds: [],
          persistedAttachments: [{ id: "img-1" }],
        },
      }),
    ).toBe(false);
    expect(
      hasNonPersistedComposerImages({
        a: {
          images: [{ id: "img-1" }],
          files: [],
          nonPersistedImageIds: [],
          persistedAttachments: [],
        },
      }),
    ).toBe(true);
    expect(
      hasNonPersistedComposerImages({
        a: {
          images: [],
          files: [],
          nonPersistedImageIds: ["img-1"],
          persistedAttachments: [],
        },
      }),
    ).toBe(true);
  });

  it("flags only unuploaded files with live local bytes, not hydrated reattach markers", () => {
    const file = new File(["hello"], "secret.txt", { type: "text/plain" });
    expect(
      hasUnuploadedComposerFiles({
        a: {
          images: [],
          files: [{ file: null }],
          nonPersistedImageIds: [],
          persistedAttachments: [],
        },
      }),
    ).toBe(false);
    expect(
      hasUnuploadedComposerFiles({
        a: {
          images: [],
          files: [{ file, uploadedAttachmentId: "att-1" }],
          nonPersistedImageIds: [],
          persistedAttachments: [],
        },
      }),
    ).toBe(false);
    expect(
      hasUnuploadedComposerFiles({
        a: {
          images: [],
          files: [{ file }],
          nonPersistedImageIds: [],
          persistedAttachments: [],
        },
      }),
    ).toBe(true);
  });

  it("ignores blank cleared answers and summaries", () => {
    expect(hasPendingUserInputDrafts({ req: { q: { customAnswer: "   " } } })).toBe(false);
    expect(hasPendingUserInputDrafts({ req: { q: { customAnswer: "secret" } } })).toBe(true);
    expect(hasPendingUserInputDrafts({ req: { q: { selectedOptionValues: ["yes"] } } })).toBe(true);
    expect(hasUnsavedPullRequestReview({ drafts: {}, summaries: { pr: "  " } })).toBe(false);
    expect(hasUnsavedPullRequestReview({ drafts: { pr: [{}] }, summaries: {} })).toBe(true);
    expect(hasUnsavedPullRequestReview({ drafts: {}, summaries: { pr: "secret" } })).toBe(true);
  });

  it("flags in-flight deliveries and held messages carrying in-memory images", () => {
    expect(hasInFlightMessageDelivery([{ status: "unknown", snapshot: { images: [] } }])).toBe(
      false,
    );
    expect(hasInFlightMessageDelivery([{ status: "sending", snapshot: { images: [] } }])).toBe(
      true,
    );
    expect(hasInFlightMessageDelivery([{ status: "checking", snapshot: { images: [] } }])).toBe(
      true,
    );
    expect(hasInMemoryHeldImages([{ status: "refused", snapshot: { images: [] } }])).toBe(false);
    expect(hasInMemoryHeldImages([{ status: "refused", snapshot: { images: [{}] } }])).toBe(true);
  });
});

describe("countInterruptibleEnvironmentWork", () => {
  it("catches active runs, background tasks that park a thread at idle, and ignores deleted threads", () => {
    const counts = countInterruptibleEnvironmentWork(
      makeSnapshot([
        makeThread("idle"),
        makeThread("deleted-running", {
          deletedAt: NOW,
          activeRunId: RunId.make("run-del"),
          status: "running",
        }),
        makeThread("active", {
          activeRunId: RunId.make("run-1"),
          status: "running",
          pendingBackgroundTasks: [{ taskId: "bg-1", kind: "subagent" }],
        }),
        makeThread("waiting-bg", {
          status: "idle",
          pendingBackgroundTasks: [{ taskId: "bg-2", kind: "subagent" }],
        }),
        makeThread("shell-bg", {
          status: "completed",
          pendingBackgroundTasks: [{ taskId: "bg-3", kind: "command" }],
        }),
        makeThread("activity-running", {
          status: "completed",
          activityRunStatus: "preparing",
        }),
      ]),
    );
    expect(counts).toEqual({
      activeRunCount: 2,
      backgroundTaskThreadCount: 2,
    });
  });
});

describe("evaluateRestartReadiness", () => {
  it("passes when drafts are saved, connected, live, and idle", () => {
    expect(evaluateRestartReadiness(readyInput())).toEqual({
      draftsSaved: true,
      problem: null,
      canRestart: true,
    });
  });

  it("keeps draftsSaved true while blocking offline, non-live, active runs, background work, and terminals", () => {
    for (const overrides of [
      { connectionPhase: "offline" as const },
      { connectionPhase: null },
      { shellStatus: "cached" as const },
      { shellStatus: "synchronizing" as const },
      { snapshot: null },
      { snapshot: makeSnapshot([makeThread("r1", { status: "waiting" })]) },
      {
        snapshot: makeSnapshot([
          makeThread("bg", {
            status: "idle",
            pendingBackgroundTasks: [{ taskId: "t1", kind: "monitor" }],
          }),
        ]),
      },
      { runningTerminalCount: 1 },
    ]) {
      const result = evaluateRestartReadiness(readyInput(overrides));
      expect(result.draftsSaved).toBe(true);
      expect(result.canRestart).toBe(false);
      expect(result.problem).toBeTruthy();
    }
  });

  it.each<[string, Partial<RestartReadinessInput>]>([
    [
      "unavailable storage",
      { composerPersistence: { durable: false, pending: false, failed: false } },
    ],
    ["failed write", { composerPersistence: { durable: true, pending: false, failed: true } }],
    ["pending write", { composerPersistence: { durable: true, pending: true, failed: false } }],
    ["failed flush result", { flushResult: { ok: false, reason: "failed" } }],
    ["workspace state failed to save", { workspaceSaveFailed: true }],
    ["pending draft work", { hasPendingDraftWork: true }],
    ["preparing images", { hasPreparingImages: true }],
    ["non-persisted images", { hasNonPersistedImages: true }],
    ["uploading attachment", { hasUploadingAttachment: true }],
    ["failed attachment", { hasFailedAttachment: true }],
    ["unuploaded local file", { hasUnuploadedLocalFiles: true }],
    ["unsaved project files", { hasUnsavedProjectFiles: true }],
    ["pending question attachment prep", { hasPendingQuestionAttachmentPrep: true }],
    ["pending user input drafts", { hasPendingUserInputDrafts: true }],
    ["unsaved PR review", { hasUnsavedPullRequestReview: true }],
    ["in-flight message delivery", { hasInFlightMessageDelivery: true }],
    ["in-memory held images", { hasInMemoryHeldImages: true }],
  ])("fails closed on %s without exposing content", (_label, overrides) => {
    const result = evaluateDraftReadiness(readyInput(overrides));
    expect(result.draftsSaved).toBe(false);
    expect(result.problem).toBeTruthy();
    expect(result.problem).not.toContain("secret");
  });
});

describe("pendingDraftWork global tracking", () => {
  it("notifies only on empty/non-empty transitions", () => {
    const listener = vi.fn();
    const unsubscribe = pendingDraftWork.subscribe(listener);
    const keyA = `restart-test-a-${ENV_ID}`;
    const keyB = `restart-test-b-${ENV_ID}`;
    expect(pendingDraftWork.hasAny()).toBe(false);
    pendingDraftWork.begin(keyA);
    pendingDraftWork.begin(keyB);
    expect(pendingDraftWork.hasAny()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    pendingDraftWork.end(keyA);
    expect(pendingDraftWork.hasAny()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    pendingDraftWork.end(keyB);
    expect(pendingDraftWork.hasAny()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});

describe("composer draft persistence flush", () => {
  it("tracks pending writes, surfaces storage errors, retries on flush, and succeeds once writable", async () => {
    vi.resetModules();
    const values = new Map<string, string>();
    let failWrites = true;
    const fakeStorage = {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => {
        values.delete(key);
      },
      setItem: (key: string, value: string) => {
        if (failWrites) throw new Error("QuotaExceededError");
        values.set(key, value);
      },
    } satisfies Storage;

    vi.stubGlobal("localStorage", fakeStorage);
    try {
      const storeModule = await import("../../composerDraftStore");
      const listener = vi.fn();
      const unsubscribe = storeModule.subscribeComposerDraftPersistence(listener);
      const ref = { environmentId: ENV_ID, threadId: ThreadId.make("draft-flush-1") };

      expect(storeModule.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });

      storeModule.useComposerDraftStore.getState().setPrompt(ref, "do not expose me");
      expect(storeModule.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: true,
        failed: false,
      });
      expect(listener).toHaveBeenCalled();

      expect(storeModule.flushComposerDraftPersistence()).toEqual({
        ok: false,
        reason: "failed",
      });
      expect(storeModule.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: true,
        failed: true,
      });
      expect(storeModule.useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(
        "do not expose me",
      );

      failWrites = false;
      expect(storeModule.flushComposerDraftPersistence()).toEqual({ ok: true });
      expect(storeModule.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });
      const persisted = values.get(storeModule.COMPOSER_DRAFT_STORAGE_KEY);
      expect(persisted).toContain("do not expose me");
      unsubscribe();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
