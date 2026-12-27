import type { DesignState, PreviewVersion } from "@t3tools/contracts";

export interface DesignReference {
  readonly snapshotId: string;
  readonly number: number;
}

export function designReferenceOf(
  state: Pick<DesignState, "snapshots" | "referenceSnapshotId"> | null,
  snapshotId: string | null = state?.referenceSnapshotId ?? null,
) {
  return state?.snapshots.find((snapshot) => snapshot.id === snapshotId) ?? null;
}

/** The app's versions with the design last: the first in a comparison's list counts as live. */
export function versionsWithDesign(
  live: readonly PreviewVersion[],
  design: PreviewVersion | null,
): readonly PreviewVersion[] {
  return design && live.length > 0 ? [...live, design] : live;
}
