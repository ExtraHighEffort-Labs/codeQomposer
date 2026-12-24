import type { RunId } from "@t3tools/contracts";
import { use } from "react";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "~/diffPanelStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { TimelineRowCtx } from "./timelineRowContext";
import "./workspaceTranscript.css";

export function useTranscriptFile(runId?: RunId) {
  const ref = use(TimelineRowCtx)?.threadRef;
  const surface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, ref),
  );
  const diffPath = useDiffPanelStore((state) => {
    if (surface?.kind !== "diff") return null;
    const selection = selectThreadDiffPanelSelection(state, ref);
    return selection.kind === "turn" && (!runId || selection.turnId === runId)
      ? selection.filePath
      : null;
  });
  return surface?.kind === "file" && !surface.attachment ? surface.relativePath : diffPath;
}
