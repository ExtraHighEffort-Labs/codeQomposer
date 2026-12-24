import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, KeybindingCommand, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";

import type { DraftId } from "../../composerDraftStore";
import type { ThreadRouteTarget } from "../../threadRoutes";
import type { ShortcutDraft } from "./KeybindingsEditor";
import type { ShortcutRecord } from "./KeybindingsSettings";
import type { SettingsScopeSearch } from "./settingsScope";

export interface ShortcutDockEntry {
  readonly id: number;
  /** The conversation the dock sits beside; it never shows in another one. */
  readonly threadKey: string;
  readonly command: KeybindingCommand;
  /** Null follows the conversation's own project. */
  readonly search: SettingsScopeSearch | null;
  readonly draft: ShortcutDraft | undefined;
  readonly saved?: ShortcutRecord | null;
  readonly busy?: boolean;
  /** Takes focus back when the dock closes, if it still can. */
  readonly opener: HTMLElement | null;
}

export const useShortcutDockStore = create<{ readonly entry: ShortcutDockEntry | null }>(() => ({
  entry: null,
}));

let nextEntryId = 0;

/** Replaces any open dock, so one edit at a time is ever pending. */
export function showShortcutDock(entry: Omit<ShortcutDockEntry, "id">): void {
  nextEntryId += 1;
  useShortcutDockStore.setState({ entry: { ...entry, id: nextEntryId } });
}

/** A dock replaced since cannot close or rescope the one that replaced it. */
export function closeShortcutDockEntry(id: number): void {
  if (useShortcutDockStore.getState().entry?.id === id)
    useShortcutDockStore.setState({ entry: null });
}

/** Moving the editor between chat and Preview remounts it. Keep the edit with its conversation. */
export function updateShortcutDock(
  id: number,
  patch: Partial<Pick<ShortcutDockEntry, "draft" | "saved" | "busy" | "search">>,
): void {
  const { entry } = useShortcutDockStore.getState();
  if (entry?.id === id) useShortcutDockStore.setState({ entry: { ...entry, ...patch } });
}

/** The conversation a route shows. A draft counts as the thread it becomes. */
export function resolveShortcutDockThreadKey(
  target: ThreadRouteTarget | null,
  draftThread: (
    draftId: DraftId,
  ) => { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
): string | null {
  if (target?.kind === "server") return scopedThreadKey(target.threadRef);
  const draft = target ? draftThread(target.draftId) : null;
  return draft ? scopedThreadKey(scopeThreadRef(draft.environmentId, draft.threadId)) : null;
}
