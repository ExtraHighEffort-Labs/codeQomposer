import type { DesignSnapshot, RunDesign, RunId } from "@t3tools/contracts";
import { PREVIEW_VERSION_SIZES } from "@t3tools/contracts";

import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";

export type DesignDevice = keyof typeof PREVIEW_VERSION_SIZES;

export interface DesignViewport {
  readonly width: number;
  readonly height: number;
  /** How much the page is shrunk to fit; never above 1. */
  readonly scale: number;
}

/**
 * The page keeps the device's width, so its breakpoints match the saved pictures, and is shrunk to
 * fit the panel. Desktop also grows with the panel.
 */
export function designViewport(
  device: DesignDevice,
  box: { readonly width: number; readonly height: number },
): DesignViewport | null {
  if (!(box.width > 0 && box.height > 0)) return null;
  const size = PREVIEW_VERSION_SIZES[device];
  const width = device === "desktop" ? Math.max(size.width, Math.floor(box.width)) : size.width;
  const scale = Math.min(1, box.width / width);
  const room = Math.floor(box.height / scale);
  return { width, height: device === "desktop" ? room : Math.min(size.height, room), scale };
}

/** The versions agents saved, by the turn that saved them. */
export function designSnapshotsByRun(snapshots: readonly DesignSnapshot[]) {
  const byRun = new Map<RunId, DesignSnapshot[]>();
  for (const snapshot of snapshots) {
    if (snapshot.runId === null) continue;
    const saved = byRun.get(snapshot.runId);
    if (saved) saved.push(snapshot);
    else byRun.set(snapshot.runId, [snapshot]);
  }
  return byRun;
}

/** The number of the saved design each turn builds in the project. */
export function designBuildsByRun(
  runs: ReadonlyArray<{ readonly id: RunId; readonly design?: RunDesign | undefined }>,
  snapshots: readonly DesignSnapshot[],
) {
  const builds = new Map<RunId, number>();
  for (const { id, design } of runs) {
    if (design?.mode !== "code") continue;
    const snapshot = snapshots.find((entry) => entry.id === design.referenceSnapshotId);
    if (snapshot) builds.set(id, snapshot.number);
  }
  return builds;
}

/** The last row of each turn that saved a design, which is where its card goes. */
export function designSnapshotRows(
  rows: readonly MessagesTimelineRow[],
  byRun: ReadonlyMap<RunId, readonly DesignSnapshot[]> | undefined,
) {
  if (!byRun?.size) return null;
  const result = new Map<string, readonly DesignSnapshot[]>();
  const seen = new Set<RunId>();
  for (let index = rows.length - 1; index >= 0 && seen.size < byRun.size; index--) {
    const row = rows[index]!;
    const runId =
      row.kind === "message" || row.kind === "assistant-meta"
        ? (row.message.runId ?? row.projectedItem?.item.runId)
        : row.kind === "turn-fold"
          ? row.runId
          : null;
    if (!runId || seen.has(runId)) continue;
    const snapshots = byRun.get(runId);
    if (!snapshots) continue;
    result.set(row.id, snapshots);
    seen.add(runId);
  }
  return result;
}
