import type { PreviewVersion, ThreadId } from "@t3tools/contracts";
import type { ComparisonPin } from "./modelComparisonTypes";

export function pinMatches(
  pin: ComparisonPin,
  version: Pick<PreviewVersion, "id" | "threadId" | "version" | "width" | "height">,
) {
  return (
    pin.threadId === version.threadId &&
    pin.versionId === version.id &&
    pin.version === version.version &&
    pin.frameId === version.id &&
    pin.width === version.width &&
    pin.height === version.height
  );
}

export function comparisonPartner(
  ids: readonly ThreadId[],
  active: ThreadId,
  preferred: ThreadId | null,
) {
  return preferred && preferred !== active && ids.includes(preferred)
    ? preferred
    : ids.find((id) => id !== active);
}

export function pinPosition(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  x: number,
  y: number,
) {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const u = (x - rect.left) / rect.width,
    v = (y - rect.top) / rect.height;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { x: u, y: v } : null;
}
