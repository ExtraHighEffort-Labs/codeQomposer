import {
  INCOGNITO_BROWSER_PROFILE_ID,
  PREVIEW_VERSION_SIZES,
  type PreviewVersion,
  type PreviewVersionVariantTarget,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import type { ThreadPreviewState } from "~/previewStateStore";

import type { CompareRegion } from "./compareTypes";
import { versionTabMatches } from "./previewVersionIndex";

const DEVICES = ["desktop", "tablet", "phone"] as const;
const REGIONS = ["top", "footer"] as const;

/** "current" is the original's own scroll, so matching it at another size captures the top. */
export function variantRegion(region: CompareRegion): PreviewVersionVariantTarget["region"] {
  return region === "current" ? "top" : region;
}

/**
 * Whether `version` already has a frame for `target`: a capture of its own, or an original
 * that is exactly that size at the very top of the page.
 */
export function hasVariant(version: PreviewVersion, target: PreviewVersionVariantTarget): boolean {
  if (
    version.captures?.some(
      (capture) => capture.device === target.device && capture.region === target.region,
    )
  )
    return true;
  const size = PREVIEW_VERSION_SIZES[target.device];
  return (
    target.region === "top" &&
    version.width === size.width &&
    version.height === size.height &&
    version.scrollX === 0 &&
    version.scrollY === 0
  );
}

/** The sizes still to capture, every top first, so a run cut short still fills one region. */
export function missingVariants(version: PreviewVersion): PreviewVersionVariantTarget[] {
  return REGIONS.flatMap((region) => DEVICES.map((device) => ({ device, region }))).filter(
    (target) => !hasVariant(version, target),
  );
}

export function variantKey(
  environmentId: string,
  version: Pick<PreviewVersion, "threadId" | "siteKey" | "runId" | "id">,
  target: PreviewVersionVariantTarget,
): string {
  return JSON.stringify([
    environmentId,
    version.threadId,
    version.siteKey,
    version.runId,
    version.id,
    target.device,
    target.region,
  ]);
}

const CaptureBlocker = Schema.Literals([
  "denied",
  "private",
  "superseded",
  "moved",
  "busy",
  "elsewhere",
  "inactive",
]);
export type CaptureBlocker = typeof CaptureBlocker.Type;

/**
 * Why this client can't capture another size of `version` now, or null. Only the thread's
 * newest reply still shows its page, and only while its own tab shows it and nobody drives it.
 */
export function captureBlocker(input: {
  readonly version: PreviewVersion;
  readonly latestRunId: string | null;
  readonly state: ThreadPreviewState;
  readonly assetOrigin: string | null;
  readonly allowed: boolean;
  /** This client renders desktop tabs itself. */
  readonly desktopHost: boolean;
  readonly visible: boolean;
}): CaptureBlocker | null {
  const { version, state } = input;
  if (!input.allowed) return "denied";
  if (version.profileId === INCOGNITO_BROWSER_PROFILE_ID) return "private";
  if (input.latestRunId !== version.runId) return "superseded";
  if (!versionTabMatches(version, state, input.assetOrigin)) return "moved";
  const desktop = state.desktopByTabId[version.tabId];
  if (
    state.sessions[version.tabId]?.automationOwner !== undefined ||
    desktop?.loading ||
    (desktop?.controller ?? "none") !== "none"
  )
    return "busy";
  if (version.runtime === "desktop" && (!input.desktopHost || !desktop?.hasWebContents))
    return "elsewhere";
  return input.visible ? null : "inactive";
}

/** A capture that ended before it saved: stopped by its caller, or blocked by `blocker`. */
export class CaptureStopped extends Schema.TaggedError<CaptureStopped>()("CaptureStopped", {
  blocker: Schema.NullOr(CaptureBlocker),
}) {}
export const isCaptureStopped = Schema.is(CaptureStopped);

export interface CaptureQueue {
  /**
   * Runs `task` once every capture queued before it has finished. A capture queued or running
   * under the same key is joined instead. Aborting `signal` rejects a waiting capture at once
   * and keeps its task from starting.
   */
  readonly enqueue: (
    key: string,
    signal: AbortSignal,
    task: (signal: AbortSignal) => Promise<PreviewVersion>,
  ) => Promise<PreviewVersion>;
}

/** One capture at a time, so a page is never resized or scrolled for two at once. */
export function createCaptureQueue(): CaptureQueue {
  let tail: Promise<void> = Promise.resolve();
  const jobs = new Map<string, Promise<PreviewVersion>>();
  return {
    enqueue: (key, signal, task) => {
      const joined = jobs.get(key);
      if (joined !== undefined) return joined;
      const job = Promise.withResolvers<PreviewVersion>();
      const stop = () => job.reject(new CaptureStopped({ blocker: null }));
      signal.addEventListener("abort", stop, { once: true });
      const run = async () => task(signal);
      // The next capture waits for this task itself, not for its caller to give up on it.
      tail = tail.then(() => {
        signal.removeEventListener("abort", stop);
        if (signal.aborted) return stop();
        return run().then(job.resolve, job.reject);
      });
      jobs.set(key, job.promise);
      // Registered first, so a caller that retries once this settles starts a fresh capture.
      const forget = () => {
        if (jobs.get(key) === job.promise) jobs.delete(key);
      };
      job.promise.then(forget, forget);
      return job.promise;
    },
  };
}
