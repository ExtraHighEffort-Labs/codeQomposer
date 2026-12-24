import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  flushTimelinePositionPersistence,
  markTimelinePositionAtEnd,
  observeTimelineRun,
  readTimelinePosition,
  rememberTimelinePosition,
  removeEnvironmentTimelinePositions,
  removeTimelinePosition,
  resetTimelinePositionStoreForTest,
} from "./timelineScrollAnchoring";

describe("observeTimelineRun", () => {
  const existing = {
    threadKey: "environment:thread",
    hydrated: true,
    runId: RunId.make("existing-run"),
    queued: false,
    messageId: MessageId.make("existing-message"),
  };
  const next = {
    ...existing,
    runId: RunId.make("new-run"),
    messageId: MessageId.make("new-message"),
  };

  it("does not mistake delayed hydration for a newly started turn", () => {
    const loading = { ...existing, hydrated: false, runId: null, messageId: null };
    const opened = observeTimelineRun(null, loading);
    const stillLoading = observeTimelineRun(opened.observation, loading);
    const hydrated = observeTimelineRun(stillLoading.observation, existing);
    expect(hydrated.anchorMessageId).toBeNull();
    expect(observeTimelineRun(hydrated.observation, next).anchorMessageId).toBe(next.messageId);
  });

  it("waits for a new run's user message and frames it only once", () => {
    const opened = observeTimelineRun(null, existing);
    const waiting = observeTimelineRun(opened.observation, { ...next, messageId: null });
    expect(waiting.anchorMessageId).toBeNull();
    const ready = observeTimelineRun(waiting.observation, next);
    expect(ready.anchorMessageId).toBe(next.messageId);
    expect(observeTimelineRun(ready.observation, next).anchorMessageId).toBeNull();
  });

  it("waits for a queued run to start before framing it", () => {
    const opened = observeTimelineRun(null, { ...existing, queued: true });
    expect(opened.anchorMessageId).toBeNull();
    expect(observeTimelineRun(opened.observation, existing).anchorMessageId).toBe(
      existing.messageId,
    );
  });
});

describe("timeline reading position persistence API", () => {
  it("persists across simulated reload, toggles bottom-only follow, and cleans up deleted threads and environments", () => {
    const storeMap = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storeMap.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storeMap.set(key, value);
        },
        removeItem: (key: string) => {
          storeMap.delete(key);
        },
      },
    });
    resetTimelinePositionStoreForTest();

    rememberTimelinePosition(
      "env-local:thread-1",
      {
        rowId: "msg-15",
        messageId: "msg-15",
        offsetWithinRow: 64,
        scrollOffset: 1_564,
        atEnd: false,
      },
      false,
    );
    rememberTimelinePosition(
      "env-remote:thread-1",
      {
        rowId: "msg-88",
        messageId: "msg-88",
        offsetWithinRow: 0,
        scrollOffset: 8_800,
        atEnd: true,
      },
      true,
    );
    expect(flushTimelinePositionPersistence()).toEqual({ ok: true });

    // Simulate page reload / window restart by clearing module memory and re-hydrating from storage.
    resetTimelinePositionStoreForTest();
    expect(readTimelinePosition("env-local:thread-1")).toMatchObject({
      rowId: "msg-15",
      messageId: "msg-15",
      offsetWithinRow: 64,
      atEnd: false,
    });
    expect(readTimelinePosition("env-remote:thread-1")).toMatchObject({
      rowId: "msg-88",
      atEnd: true,
    });

    // Releasing follow on env-remote:thread-1 persists atEnd=false across reload.
    markTimelinePositionAtEnd("env-remote:thread-1", false, { immediate: true });
    resetTimelinePositionStoreForTest();
    expect(readTimelinePosition("env-remote:thread-1")?.atEnd).toBe(false);

    // Deleting one thread removes only that scoped thread.
    removeTimelinePosition(
      scopeThreadRef(EnvironmentId.make("env-local"), ThreadId.make("thread-1")),
    );
    resetTimelinePositionStoreForTest();
    expect(readTimelinePosition("env-local:thread-1")).toBeUndefined();
    expect(readTimelinePosition("env-remote:thread-1")?.rowId).toBe("msg-88");

    // Clearing a revoked environment removes all its threads.
    removeEnvironmentTimelinePositions(EnvironmentId.make("env-remote"));
    resetTimelinePositionStoreForTest();
    expect(readTimelinePosition("env-remote:thread-1")).toBeUndefined();

    resetTimelinePositionStoreForTest();
    vi.unstubAllGlobals();
  });
});
