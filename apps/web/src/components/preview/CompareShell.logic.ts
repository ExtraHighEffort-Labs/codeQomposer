import type { PreviewVersion } from "@t3tools/contracts";

import { revealDelta } from "./PreviewVersionHistory.logic";

export type RailSide = "before" | "after" | null;

export interface RailChip {
  readonly version: PreviewVersion;
  readonly side: RailSide;
  readonly live: boolean;
}

/**
 * The chat folded into a rail reads top to bottom in the order the turns happened, while the list
 * arrives newest first. A swapped pair keeps each chip's own side. Only the newest version can be
 * the live page, and a design never is. A design used as the reference comes last in the list, so it
 * opens the rail.
 */
export function railChips(
  versions: readonly PreviewVersion[],
  beforeId: string,
  afterId: string,
  hasLive: boolean,
): RailChip[] {
  const newest = versions[0]?.id;
  return versions.toReversed().map((version) => ({
    version,
    side: version.id === beforeId ? "before" : version.id === afterId ? "after" : null,
    live: hasLive && version.id === newest && version.source === undefined,
  }));
}

/** A design someone saved by hand belongs to no turn; the server gives it a stand-in run. */
export function hasTurn(version: Pick<PreviewVersion, "runId" | "source">): boolean {
  return version.source === undefined || !version.runId.startsWith("design:");
}

/** The item a roving-focus key moves to, wrapping at the ends, or null for keys it ignores. */
export function roveIndex(
  key: string,
  index: number,
  count: number,
  orientation: "horizontal" | "vertical",
  rtl = false,
): number | null {
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const forward = orientation === "vertical" ? "ArrowDown" : rtl ? "ArrowLeft" : "ArrowRight";
  const back = orientation === "vertical" ? "ArrowUp" : rtl ? "ArrowRight" : "ArrowLeft";
  const step = key === forward ? 1 : key === back ? -1 : 0;
  if (step === 0) return null;
  if (index < 0) return step > 0 ? 0 : count - 1;
  return (index + step + count) % count;
}

interface Span {
  readonly top: number;
  readonly bottom: number;
}

/** How far to scroll a list so Before and After both show, or After alone when both can't. */
export function pairReveal(box: Span, after: Span | null, before: Span | null): number {
  const both =
    after && before
      ? { top: Math.min(after.top, before.top), bottom: Math.max(after.bottom, before.bottom) }
      : (after ?? before);
  if (!both) return 0;
  const fits = both.bottom - both.top <= box.bottom - box.top;
  return revealDelta(fits ? both : (after ?? both), box);
}

/** A dev server label such as `localhost:5173/rooms` shows its host brighter than its path. */
export function splitAddress(label: string): { readonly host: string; readonly path: string } {
  const slash = label.indexOf("/");
  const host = slash > 0 ? label.slice(0, slash) : "";
  return /^[^\s/]+:\d+$/.test(host)
    ? { host, path: label.slice(slash) }
    : { host: label, path: "" };
}
