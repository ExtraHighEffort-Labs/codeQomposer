import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewVersion, RunId, ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

export interface PreviewVersionProgress {
  readonly runId: RunId;
  /** The number this version gets once it is saved. */
  readonly number: number;
  readonly previous: PreviewVersion | null;
  readonly status: "building" | "failed";
  readonly message?: string;
  readonly retry?: () => void;
  readonly openTerminal?: () => void;
  readonly tabId?: string;
}

// Only the originating client can retry. Never persist closures or in-flight state.
const useProgress = create<ReadonlyMap<string, PreviewVersionProgress>>(() => new Map());

export function setPreviewVersionProgress(
  ref: ScopedThreadRef,
  progress: PreviewVersionProgress | null,
): void {
  const key = scopedThreadKey(ref);
  useProgress.setState((state) => {
    if ((state.get(key) ?? null) === progress) return state;
    const next = new Map(state);
    if (progress) next.set(key, progress);
    else next.delete(key);
    return next;
  }, true);
}

export function usePreviewVersionProgress(
  ref: ScopedThreadRef | null,
): PreviewVersionProgress | null {
  return useProgress((state) => (ref ? (state.get(scopedThreadKey(ref)) ?? null) : null));
}
