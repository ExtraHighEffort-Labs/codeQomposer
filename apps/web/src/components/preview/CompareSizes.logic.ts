import { PREVIEW_VERSION_SIZES, type PreviewVersion } from "@t3tools/contracts";

import type { CompareDevice, CompareFrame, CompareRegion } from "./compareTypes";

export const COMPARE_DEVICES = [
  "desktop",
  "tablet",
  "phone",
] as const satisfies readonly CompareDevice[];

// Common layout breakpoints: pages switch to tablet layouts below 1024 px and phone ones below 600.
const DESKTOP_MIN_WIDTH = 1024;
const TABLET_MIN_WIDTH = 600;

const frame = ({ id, width, height, scrollX, scrollY }: CompareFrame): CompareFrame => ({
  id,
  width,
  height,
  scrollX,
  scrollY,
});

/** The device a capture's width lays a page out for. */
export function primaryDevice(version: CompareFrame): CompareDevice {
  if (version.width >= DESKTOP_MIN_WIDTH) return "desktop";
  return version.width >= TABLET_MIN_WIDTH ? "tablet" : "phone";
}

/**
 * A version's still at a device and page region, or null when it has none. The saved view is the
 * original capture at its own device and the top elsewhere; the original stands in for the top
 * when it was taken there; a footer is only ever a footer capture.
 */
export function frameFor(
  version: PreviewVersion,
  device: CompareDevice,
  region: CompareRegion,
): CompareFrame | null {
  const own = primaryDevice(version) === device;
  if (region === "current" && own) return frame(version);
  const target = region === "footer" ? "footer" : "top";
  const capture = version.captures?.findLast(
    (entry) => entry.device === device && entry.region === target,
  );
  if (capture) return frame(capture);
  return target === "top" && own && version.scrollY === 0 ? frame(version) : null;
}

/**
 * Whether two stills take one divider: the same size and a known, equal scroll position. Footers
 * line up at their bottoms, so only their horizontal scroll has to agree.
 */
export function framesAligned(
  before: CompareFrame | null,
  after: CompareFrame | null,
  region: CompareRegion,
): boolean {
  if (!before || !after || before.width !== after.width || before.height !== after.height) {
    return false;
  }
  if (before.scrollX === null || before.scrollX !== after.scrollX) return false;
  return region === "footer" || (before.scrollY !== null && before.scrollY === after.scrollY);
}

/** Why a device has no divider: the side without a still there, or how the two stills differ. */
export type SizeIssue = "before" | "after" | "both" | "size" | "scroll";

export interface SizeColumn {
  readonly device: CompareDevice;
  readonly before: CompareFrame | null;
  readonly after: CompareFrame | null;
  readonly aligned: boolean;
  readonly issue: SizeIssue | null;
  /** The page size, in CSS pixels, that holds both stills at one scale. */
  readonly width: number;
  readonly height: number;
  /** Whether a fresh capture of the newest version would give this device a divider. */
  readonly matchable: boolean;
}

function sizeIssue(before: CompareFrame | null, after: CompareFrame | null): SizeIssue {
  if (!before) return after ? "before" : "both";
  if (!after) return "after";
  return before.width === after.width && before.height === after.height ? "scroll" : "size";
}

// Only the newest version can still be captured, at the device's preset size and, for the saved
// view, at the top; so it helps only when the older version or the design has a matching still to meet it.
function matchWouldAlign(
  before: PreviewVersion,
  after: PreviewVersion,
  device: CompareDevice,
  region: CompareRegion,
) {
  // A design is a picture of its own numbering, so its number says nothing about its age.
  const older = before.source || (!after.source && before.version < after.version) ? before : after;
  const target = region === "footer" ? "footer" : "top";
  const fresh = { id: "", ...PREVIEW_VERSION_SIZES[device], scrollX: 0, scrollY: 0 };
  return framesAligned(frameFor(older, device, target), fresh, target);
}

export function sizeColumn(
  before: PreviewVersion,
  after: PreviewVersion,
  device: CompareDevice,
  region: CompareRegion,
): SizeColumn {
  const beforeFrame = frameFor(before, device, region);
  const afterFrame = frameFor(after, device, region);
  const aligned = framesAligned(beforeFrame, afterFrame, region);
  const shown = [beforeFrame, afterFrame].filter((frame) => frame !== null);
  const { width, height } =
    shown.length > 0
      ? {
          width: Math.max(...shown.map((frame) => frame.width)),
          height: Math.max(...shown.map((frame) => frame.height)),
        }
      : PREVIEW_VERSION_SIZES[device];
  return {
    device,
    before: beforeFrame,
    after: afterFrame,
    aligned,
    issue: aligned ? null : sizeIssue(beforeFrame, afterFrame),
    width,
    height,
    matchable: !aligned && matchWouldAlign(before, after, device, region),
  };
}
