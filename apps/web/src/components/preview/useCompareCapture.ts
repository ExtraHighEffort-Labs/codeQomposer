import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthPreviewOperateScope,
  type PreviewVersion,
  type PreviewVersionVariantTarget,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { rendersServerTabNatively } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import {
  previewStateAtom,
  readThreadPreviewState,
  useThreadPreviewState,
  type ThreadPreviewState,
} from "~/previewStateStore";
import { appAtomRegistry, subscribeAtomChanges } from "~/rpc/atomRegistry";
import { useQuietThreadShell } from "~/state/entities";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { previewVersionEnvironment } from "~/state/previewVersions";
import {
  readEnvironmentScope,
  readPreparedConnection,
  usePreparedConnection,
} from "~/state/session";
import { environmentThreadShells } from "~/state/threads";

import { captureDesktopVersion } from "./captureDesktopVersion";
import type { CompareDevice, CompareRegion } from "./compareTypes";
import { versionFailure } from "./FinishedPreview.logic";
import { useControlledStreams, userControlsPreview } from "./previewControl";
import { previewBridge } from "./previewBridge";
import {
  CaptureStopped,
  captureBlocker,
  createCaptureQueue,
  hasVariant,
  isCaptureStopped,
  missingVariants,
  variantKey,
  variantRegion,
  type CaptureBlocker,
} from "./useCompareCapture.logic";
import {
  readListedPreviewVersion,
  usePreviewVersions,
  useSavePreviewVersion,
  type SavePreviewVersion,
} from "./usePreviewVersions";

// Shared by every thread, so one page is never resized for two captures at once.
const captures = createCaptureQueue();

interface VariantJob {
  readonly threadRef: ScopedThreadRef;
  readonly version: PreviewVersion;
  readonly target: PreviewVersionVariantTarget;
  readonly save: SavePreviewVersion;
  readonly signal: AbortSignal;
}

const originOf = (httpBaseUrl: string | undefined) =>
  httpBaseUrl === undefined ? null : (URL.parse(httpBaseUrl)?.origin ?? null);

function readBlocker(
  threadRef: ScopedThreadRef,
  version: PreviewVersion,
  visible: boolean,
): CaptureBlocker | null {
  if (version.threadId !== threadRef.threadId) return "moved";
  if (userControlsPreview(threadRef, version.tabId)) return "busy";
  return captureBlocker({
    version,
    latestRunId:
      appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(threadRef))?.latestRun
        ?.runId ?? null,
    state: readThreadPreviewState(threadRef),
    assetOrigin: originOf(readPreparedConnection(threadRef.environmentId)?.httpBaseUrl),
    allowed: readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope),
    desktopHost: previewBridge !== null,
    visible,
  });
}

function shownUrl(state: ThreadPreviewState, tabId: string): string | null {
  const status = state.desktopByTabId[tabId]?.navStatus ?? state.sessions[tabId]?.navStatus;
  return status === undefined || status._tag === "Idle" ? null : status.url;
}

/**
 * Desktop tabs, and server tabs this desktop draws itself, are captured here: resizing the
 * server's page would move the one on screen. A server tab keeps its runtime either way.
 */
function capturesHere(
  threadRef: ScopedThreadRef,
  state: ThreadPreviewState,
  version: PreviewVersion,
): boolean {
  return (
    version.runtime === "desktop" ||
    rendersServerTabNatively(
      threadRef.environmentId,
      appAtomRegistry.get(primaryEnvironmentIdAtom),
      state.sessions[version.tabId],
    )
  );
}

async function saveVariant(
  job: VariantJob,
  version: PreviewVersion,
  signal: AbortSignal,
): Promise<PreviewVersion> {
  const state = readThreadPreviewState(job.threadRef);
  const url = shownUrl(state, version.tabId);
  if (url === null) throw new CaptureStopped({ blocker: "moved" });
  const desktopFrame = capturesHere(job.threadRef, state, version)
    ? await captureDesktopVersion(
        previewRuntimeTabId(job.threadRef, state.serverEpoch, version.tabId),
        url,
        job.target,
      )
    : null;
  if (signal.aborted) throw new CaptureStopped({ blocker: null });
  return job.save(
    {
      threadId: version.threadId,
      runId: version.runId,
      tabId: version.tabId,
      runtime: version.runtime,
      profileId: version.profileId,
      root: version.root,
      route: version.route,
      port: version.port,
      desktopFrame,
      variant: { versionId: version.id, device: job.target.device, region: job.target.region },
    },
    { signal },
  );
}

/** Captures one size once its turn comes, unless the version already has it by then. */
async function captureVariant(job: VariantJob): Promise<PreviewVersion> {
  const version = readListedPreviewVersion(job.threadRef, job.version.id) ?? job.version;
  if (
    version.runId !== job.version.runId ||
    version.siteKey !== job.version.siteKey ||
    version.threadId !== job.threadRef.threadId
  )
    throw new CaptureStopped({ blocker: "superseded" });
  if (hasVariant(version, job.target)) return version;
  const blocker = readBlocker(job.threadRef, version, document.visibilityState === "visible");
  if (blocker !== null) throw new CaptureStopped({ blocker });
  const controller = new AbortController();
  let stoppedBy: CaptureBlocker | null = null;
  const stop = () => controller.abort();
  // A capture already under way finishes when the window hides; a new reply or page stops it.
  const recheck = () => {
    if (controller.signal.aborted) return;
    stoppedBy = readBlocker(job.threadRef, version, true);
    if (stoppedBy !== null) controller.abort();
  };
  job.signal.addEventListener("abort", stop, { once: true });
  const unwatch = [
    useControlledStreams.subscribe(recheck),
    subscribeAtomChanges(previewStateAtom(scopedThreadKey(job.threadRef)), recheck),
    subscribeAtomChanges(environmentThreadShells.quietThreadShellAtom(job.threadRef), recheck),
  ];
  const release = () => {
    job.signal.removeEventListener("abort", stop);
    for (const unsubscribe of unwatch) unsubscribe();
  };
  return saveVariant(job, version, controller.signal).then(
    (saved) => {
      release();
      return saved;
    },
    (error: unknown) => {
      release();
      throw controller.signal.aborted ? new CaptureStopped({ blocker: stoppedBy }) : error;
    },
  );
}

/** Joins a capture of the same size already queued or running, from here or the comparison. */
function queueVariant(job: VariantJob): Promise<PreviewVersion> {
  return captures.enqueue(
    variantKey(job.threadRef.environmentId, job.version, job.target),
    job.signal,
    (signal) => captureVariant({ ...job, signal }),
  );
}

interface BackgroundScheduler {
  readonly postTask: (
    task: () => void,
    options: { readonly priority: "background"; readonly signal: AbortSignal },
  ) => Promise<void>;
}

function backgroundScheduler(): BackgroundScheduler | null {
  const scheduler: unknown = Reflect.get(globalThis, "scheduler");
  return typeof scheduler === "object" &&
    scheduler !== null &&
    typeof Reflect.get(scheduler, "postTask") === "function"
    ? (scheduler as BackgroundScheduler)
    : null;
}

/** Resolves after the work the user is waiting on, as a background task where supported. */
function afterUserWork(signal: AbortSignal): Promise<void> {
  const scheduler = backgroundScheduler();
  if (scheduler !== null)
    return scheduler.postTask(() => {}, { priority: "background", signal }).catch(() => {});
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Captures the preset sizes a just-saved version lacks, at the top and the bottom of its page,
 * so later replies can be compared with it. One size at a time, after the user gets the page
 * back, and only while it is the newest version, shown in view; the first refusal ends it.
 */
export async function captureVersionSizes(input: {
  readonly threadRef: ScopedThreadRef;
  readonly version: PreviewVersion;
  readonly save: SavePreviewVersion;
  readonly signal: AbortSignal;
}): Promise<void> {
  const targets = missingVariants(input.version);
  if (targets.length === 0) return;
  await afterUserWork(input.signal);
  for (const target of targets) {
    if (input.signal.aborted) return;
    // An environment from before extra sizes answers with the version unchanged.
    const added = await queueVariant({ ...input, target }).then(
      (saved) => hasVariant(saved, target),
      () => false,
    );
    if (!added) return;
  }
}

/**
 * Lets a comparison capture a size the newest version of a site lacks, so it lines up with an
 * older version's frame of that size. `versions` is the site's, newest first; older versions
 * can't be captured again, since their page has changed since.
 */
export function useCompareCapture(
  threadRef: ScopedThreadRef,
  versions: readonly PreviewVersion[],
): {
  readonly matching: CompareDevice | null;
  readonly canMatch: (device: CompareDevice, region: CompareRegion) => boolean;
  readonly match: (device: CompareDevice, region: CompareRegion) => void;
  readonly error: string | null;
} {
  const gt = useGT();
  const save = useSavePreviewVersion(threadRef);
  // Keeps the list read, so a queued capture sees a size added before its turn.
  usePreviewVersions(threadRef);
  const state = useThreadPreviewState(threadRef);
  const latestRunId = useQuietThreadShell(threadRef)?.latestRun?.runId ?? null;
  const allowed = useAtomValue(
    previewVersionEnvironment.save.permissionAtom(threadRef.environmentId),
  );
  const connection = usePreparedConnection(threadRef.environmentId);
  const newest = versions[0] ?? null;
  const key = JSON.stringify([
    scopedThreadKey(threadRef),
    newest?.siteKey,
    newest?.runId,
    newest?.id,
  ]);
  const controlled = useControlledStreams(
    (streams) =>
      !!newest && streams.has(previewRuntimeTabId(threadRef, state.serverEpoch, newest.tabId)),
  );
  const [pending, setPending] = useState<{
    readonly key: string;
    readonly versionId: string;
    readonly device: CompareDevice;
  } | null>(null);
  const [failure, setFailure] = useState<{
    readonly key: string;
    readonly versionId: string;
    readonly text: string;
  } | null>(null);
  const lifetime = useRef<{ readonly key: string; readonly signal: AbortSignal } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop a size capture when the comparison closes or moves to another thread
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = { key, signal: controller.signal };
    return () => controller.abort();
  }, [key]);

  const ready =
    !controlled &&
    newest?.threadId === threadRef.threadId &&
    captureBlocker({
      version: newest,
      latestRunId,
      state,
      assetOrigin: originOf(connection._tag === "Some" ? connection.value.httpBaseUrl : undefined),
      allowed,
      desktopHost: previewBridge !== null,
      visible: true,
    }) === null;
  const matching = pending?.key === key && pending.versionId === newest?.id ? pending.device : null;
  const error = failure?.key === key && failure.versionId === newest?.id ? failure.text : null;

  const canMatch = (device: CompareDevice, region: CompareRegion) =>
    ready &&
    matching === null &&
    newest !== null &&
    !hasVariant(newest, { device, region: variantRegion(region) });

  const describe = (cause: unknown) => {
    switch (isCaptureStopped(cause) ? cause.blocker : null) {
      case "superseded":
        return gt`A newer reply has started, so this size wasn’t captured.`;
      case "moved":
        return gt`Preview no longer shows the newest version, so this size wasn’t captured.`;
      case "busy":
        return gt`Preview is busy with this page, so this size wasn’t captured.`;
      case "elsewhere":
        return gt`Only the desktop app showing this page can capture this size.`;
      case "denied":
        return gt`Capturing this size needs access to Preview.`;
      default:
        return (
          (isCaptureStopped(cause) ? null : versionFailure(cause).message) ??
          gt`Couldn’t capture this size. Try again.`
        );
    }
  };

  const match = (device: CompareDevice, region: CompareRegion) => {
    const signal = lifetime.current?.key === key ? lifetime.current.signal : null;
    if (newest === null || signal === null || !canMatch(device, region)) return;
    const versionId = newest.id;
    const target = { device, region: variantRegion(region) };
    setPending({ key, versionId, device });
    setFailure(null);
    void queueVariant({ threadRef, version: newest, target, save, signal }).then(
      (saved) => {
        if (signal.aborted) return;
        setPending(null);
        if (!hasVariant(saved, target))
          setFailure({
            key,
            versionId,
            text: gt`This environment can’t capture more sizes until it’s updated.`,
          });
      },
      (cause: unknown) => {
        if (signal.aborted) return;
        setPending(null);
        setFailure({ key, versionId, text: describe(cause) });
      },
    );
  };

  return { matching, canMatch, match, error };
}
