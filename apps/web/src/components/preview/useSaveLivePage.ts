import { useAtomValue } from "@effect/atom-react";
import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { readThreadPreviewState, useThreadPreviewState } from "~/previewStateStore";
import { useQuietThreadShell } from "~/state/entities";
import { previewVersionEnvironment } from "~/state/previewVersions";
import { captureDesktopVersion } from "./captureDesktopVersion";
import { runStage, versionFailure } from "./FinishedPreview.logic";
import { livePage } from "./saveLivePage.logic";
import { captureVersionSizes } from "./useCompareCapture";
import { usePreviewSession } from "./usePreviewSession";
import { useSavePreviewVersion } from "./usePreviewVersions";

/**
 * Saves what Preview shows, in `tabId` when given, as the last reply's version, then its other sizes
 * in the background.
 */
export function useSaveLivePage(
  threadRef: ScopedThreadRef,
  tabId: string | null,
  onSaved: (version: PreviewVersion) => void,
) {
  const gt = useGT();
  usePreviewSession(threadRef);
  const page = livePage(useThreadPreviewState(threadRef), tabId);
  const run = useQuietThreadShell(threadRef)?.latestRun ?? null;
  const allowed = useAtomValue(
    previewVersionEnvironment.save.permissionAtom(threadRef.environmentId),
  );
  const store = useSavePreviewVersion(threadRef);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame taken after the user closed this must not be saved
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stage = run && runStage(run.status);
  const blocked = !allowed
    ? gt`This connection can't save versions.`
    : stage === "working"
      ? gt`The agent is still working. Save a version once it finishes.`
      : run?.status !== "completed"
        ? gt`A version belongs to a finished reply. Send a message and let it finish first.`
        : page === null
          ? tabId === null
            ? gt`Open the app in Preview first, so there is a page to save.`
            : gt`This page can't be saved. Open a page of your app in Preview and let it load.`
          : null;

  const save = async () => {
    if (blocked !== null || saving || page === null || run === null) return;
    setSaving(true);
    setError(null);
    const { url, ...place } = page;
    const capture = async () => {
      const desktopFrame =
        page.runtime === "desktop"
          ? await captureDesktopVersion(
              previewRuntimeTabId(
                threadRef,
                readThreadPreviewState(threadRef).serverEpoch,
                page.tabId,
              ),
              url,
            )
          : null;
      if (!mounted.current) return;
      const version = await store({
        threadId: threadRef.threadId,
        runId: run.runId,
        desktopFrame,
        ...place,
      });
      // Each size stops by itself when the page moves on or a new reply starts.
      void captureVersionSizes({
        threadRef,
        version,
        save: store,
        signal: new AbortController().signal,
      });
      if (mounted.current) onSaved(version);
    };
    await capture().catch((cause: unknown) => {
      setError(versionFailure(cause).message ?? gt`Couldn’t save this version. Try again.`);
    });
    setSaving(false);
  };
  return { blocked, saving, error, save };
}
