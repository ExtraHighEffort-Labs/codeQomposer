import type { DesignSnapshot, DesignState } from "@t3tools/contracts";

export type DesignBuildStatus = "building" | "built" | "reference";

interface DesignBuilds {
  /** The latest turn that builds a saved design. */
  readonly build: {
    readonly snapshotId: string;
    readonly running: boolean;
    readonly finished: boolean;
  } | null;
  readonly builtSnapshotId?: string | null;
  readonly turnPending: boolean;
  readonly state: Pick<DesignState, "referenceSnapshotId"> | null;
}

/** How a build uses a saved version; null when none does. */
export function designBuildStatus(
  { build, builtSnapshotId, turnPending, state }: DesignBuilds,
  id: string,
): DesignBuildStatus | null {
  const latest = build?.snapshotId === id ? build : null;
  if (latest?.running) return "building";
  if (latest?.finished || builtSnapshotId === id) return "built";
  return (latest && turnPending) || state?.referenceSnapshotId === id ? "reference" : null;
}

export interface DesignVersionActions {
  readonly rename: boolean;
  /** "protected": a build uses this version, so it can't be deleted. */
  readonly delete: "allowed" | "protected" | null;
  readonly restore: boolean;
  /** Draws the picture a version was saved without. */
  readonly draw: boolean;
}

/** What can be done to the saved version on screen, apart from building it. */
export function designVersionActions(
  snapshot: Pick<DesignSnapshot, "previewVersionId">,
  {
    editable,
    canEdit,
    canDraw,
    buildStatus,
  }: {
    /** False where this device or connection can only look at the design. */
    readonly editable: boolean;
    readonly canEdit: boolean;
    readonly canDraw: boolean;
    readonly buildStatus: DesignBuildStatus | null;
  },
): DesignVersionActions {
  const edits = editable && canEdit;
  return {
    rename: edits,
    delete: edits ? (buildStatus === null ? "allowed" : "protected") : null,
    restore: editable,
    draw: editable && canDraw && snapshot.previewVersionId === null,
  };
}

/** "D2 · Ivory shelf", or "D2" for a version without a name. */
export function designVersionTitle({ number, name }: Pick<DesignSnapshot, "number" | "name">) {
  return name ? `D${number} · ${name}` : `D${number}`;
}
