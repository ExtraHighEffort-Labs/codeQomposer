import type { PreviewVersion } from "@t3tools/contracts";
import type { ComparisonPin } from "./modelComparisonTypes";

export function pinFrame(
  pin: ComparisonPin,
  version: Pick<
    PreviewVersion,
    "id" | "threadId" | "version" | "width" | "height" | "captures"
  > | null,
) {
  if (
    !version ||
    version.threadId !== pin.threadId ||
    version.id !== pin.versionId ||
    version.version !== pin.version
  )
    return null;
  const frame =
    version.id === pin.frameId
      ? version
      : version.captures?.find((capture) => capture.id === pin.frameId);
  return frame && frame.width === pin.width && frame.height === pin.height ? frame.id : null;
}

export function cropOrigin(fraction: number, dimension: number, extent: number) {
  return Math.max(0, Math.min(dimension - extent, fraction * dimension - extent / 2));
}
