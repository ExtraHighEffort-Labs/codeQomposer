import type {
  EnvironmentId,
  MachineHandoff,
  OrchestrationV2ProjectedTurnItem,
  ThreadId,
} from "@t3tools/contracts";
import type { ThreadRightPanelState } from "~/rightPanelStore";
import type { HarborFile } from "./HarborTypes";
import { normalizeWorkspaceFilePath } from "./MachineWorkspace.logic";

export type HarborArrival = Pick<
  MachineHandoff,
  "id" | "projectId" | "threadId" | "file" | "previewTabId" | "sinceMs"
> & {
  readonly environmentId: EnvironmentId;
};

export function harborOpenFile(panel: ThreadRightPanelState, root: string): HarborFile | null {
  const active = panel.surfaces.find((item) => item.id === panel.activeSurfaceId);
  const file =
    active?.kind === "file" && !active.attachment
      ? active
      : panel.surfaces.findLast((item) => item.kind === "file" && !item.attachment);
  if (file?.kind !== "file") return null;
  const path = normalizeWorkspaceFilePath(file.relativePath, root);
  return path
    ? { path, line: file.revealLine && file.revealLine > 0 ? file.revealLine : null }
    : null;
}

export function receivedPrompt(local: string, incoming: string | null) {
  if (incoming === null || local === incoming || local.endsWith("\n\n" + incoming)) return local;
  return local ? local + "\n\n" + incoming : incoming;
}

export function harborCommandConfirmed(
  threadId: ThreadId,
  commandId: string,
  items: readonly OrchestrationV2ProjectedTurnItem[],
): boolean {
  return items.some(
    (row) =>
      row.visibility === "local" &&
      row.sourceThreadId === threadId &&
      row.item.threadId === threadId &&
      row.item.type === "command_execution" &&
      row.item.id === commandId,
  );
}
