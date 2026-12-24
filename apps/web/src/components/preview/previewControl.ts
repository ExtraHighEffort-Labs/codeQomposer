import type { PreviewStreamControl } from "@t3tools/client-runtime/preview/server-browser-stream";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useLayoutEffect, useState } from "react";
import { create } from "zustand";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { readThreadPreviewState } from "~/previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";

// Stream ownership arrives on the viewing connection, outside the preview session snapshots.
export const useControlledStreams = create<ReadonlyMap<string, number>>(() => new Map());

export function guardControlledStream(runtimeTabId: string) {
  useControlledStreams.setState(
    (ids) => new Map(ids).set(runtimeTabId, (ids.get(runtimeTabId) ?? 0) + 1),
    true,
  );
  return () => {
    useControlledStreams.setState((ids) => {
      const next = new Map(ids);
      const remaining = (ids.get(runtimeTabId) ?? 0) - 1;
      if (remaining > 0) next.set(runtimeTabId, remaining);
      else next.delete(runtimeTabId);
      return next;
    }, true);
  };
}

export function usePreviewStreamControl(runtimeTabId: string | null, hasPage: boolean) {
  const [report, setReport] = useState<{
    tabId: string;
    control: PreviewStreamControl;
  } | null>(null);
  const control = report?.tabId === runtimeTabId ? report.control : null;
  const controlled =
    hasPage &&
    control?.inUse !== false &&
    (control?.controller === "you" || control?.controller === "another-viewer");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- share ownership across mounted panel and floating streams until each disconnects
  useLayoutEffect(() => {
    if (controlled && runtimeTabId) return guardControlledStream(runtimeTabId);
  }, [controlled, runtimeTabId]);
  const onControl = (next: PreviewStreamControl | null) =>
    setReport(runtimeTabId && next ? { tabId: runtimeTabId, control: next } : null);
  return { control, onControl };
}

export function userControlsPreview(ref: ScopedThreadRef, targetTabId?: string): boolean {
  const state = readThreadPreviewState(ref);
  const active = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref);
  const id = targetTabId ?? (active?.kind === "preview" ? active.resourceId : state.activeTabId);
  if (!id || state.suppressedTabIds.has(id) || state.sessions[id]?.navStatus._tag === "Idle")
    return false;
  return (
    state.desktopByTabId[id]?.controller === "human" ||
    useControlledStreams.getState().has(previewRuntimeTabId(ref, state.serverEpoch, id))
  );
}
