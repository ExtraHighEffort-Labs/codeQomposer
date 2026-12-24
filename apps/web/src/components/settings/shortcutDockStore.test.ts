import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { DraftId } from "../../composerDraftStore";
import {
  closeShortcutDockEntry,
  resolveShortcutDockThreadKey,
  updateShortcutDock,
  showShortcutDock,
  useShortcutDockStore,
} from "./shortcutDockStore";

function setup() {
  useShortcutDockStore.setState({ entry: null });
}

function openDock(threadKey: string) {
  showShortcutDock({
    threadKey,
    command: "preview.toggle",
    search: null,
    draft: undefined,
    opener: null,
  });
  return useShortcutDockStore.getState().entry!;
}

describe("shortcut dock", () => {
  it("leaves a newer dock alone when a replaced one closes or changes scope", () => {
    setup();
    const replaced = openDock("environment:thread-a");
    const current = openDock("environment:thread-b");

    updateShortcutDock(replaced.id, { search: { project: "stale" }, busy: true });
    closeShortcutDockEntry(replaced.id);
    expect(useShortcutDockStore.getState().entry).toBe(current);

    updateShortcutDock(current.id, { search: { project: "project-1" } });
    expect(useShortcutDockStore.getState().entry).toMatchObject({
      id: current.id,
      threadKey: "environment:thread-b",
      search: { project: "project-1" },
    });
    closeShortcutDockEntry(current.id);
    expect(useShortcutDockStore.getState().entry).toBeNull();
  });

  it("belongs to the conversation behind Settings, a draft as the thread it becomes", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-1"));
    const draftThreadId = ThreadId.make("draft-thread-1");
    const draftThread = (draftId: DraftId) =>
      draftId === "draft-1" ? { environmentId, threadId: draftThreadId } : null;

    expect(resolveShortcutDockThreadKey({ kind: "server", threadRef }, draftThread)).toBe(
      scopedThreadKey(threadRef),
    );
    expect(
      resolveShortcutDockThreadKey(
        { kind: "draft", draftId: DraftId.make("draft-1") },
        draftThread,
      ),
    ).toBe(scopedThreadKey(scopeThreadRef(environmentId, draftThreadId)));
    expect(
      resolveShortcutDockThreadKey({ kind: "draft", draftId: DraftId.make("gone") }, draftThread),
    ).toBeNull();
    expect(resolveShortcutDockThreadKey(null, draftThread)).toBeNull();
  });
});
