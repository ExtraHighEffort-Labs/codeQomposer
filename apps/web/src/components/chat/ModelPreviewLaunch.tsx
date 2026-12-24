import { useAtomValue } from "@effect/atom-react";
import { deriveLatestThreadRun } from "@t3tools/client-runtime/state/thread-execution";
import { AuthOrchestrationOperateScope, AuthPreviewOperateScope } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useGT } from "gt-react";
import { useEnvironmentSupportsServerBrowser } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import { FinishedPreview } from "../preview/FinishedPreview";
import { finishedSite } from "../preview/FinishedPreview.logic";
import { watchedSiteTurn } from "../preview/finishedSiteTurns";
import { Button } from "../ui/button";
import type { ComparisonRow } from "./modelComparisonTypes";

export function ModelPreviewLaunch({ row, onOpen }: { row: ComparisonRow; onOpen: () => void }) {
  const gt = useGT();
  const { ref, run, result, shell } = row;
  const { environmentId } = ref;
  const environment = useEnvironment(environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const server = useEnvironmentSupportsServerBrowser(environmentId);
  const preview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const projection = useAtomValue(environmentThreadDetails.threadAtom(ref))?.projection;
  const cwd = projection?.thread.worktreePath;
  const completed = projection?.runs.find((r) => r.id === result?.runId);
  if (
    !settings ||
    row.version ||
    result?.status !== "completed" ||
    !projection ||
    !cwd ||
    projection.thread.id !== ref.threadId ||
    run.threadId !== ref.threadId ||
    shell?.worktreePath !== cwd ||
    shell.id !== ref.threadId ||
    shell.environmentId !== environmentId ||
    shell.projectId !== projection.thread.projectId ||
    shell.branch !== projection.thread.branch ||
    shell.latestRun?.runId !== result.runId ||
    deriveLatestThreadRun(projection)?.runId !== result.runId ||
    completed?.userMessageId !== run.messageId ||
    completed.status !== "completed" ||
    !watchedSiteTurn(ref, run.messageId) ||
    !preview ||
    !operate ||
    environment?.connection.phase !== "connected"
  )
    return null;
  if (!server && !finishedSite(projection, completed, cwd)) return null;
  if (!server)
    return (
      <Button size="sm" variant="outline" onClick={onOpen}>
        {gt`Open preview in chat`}
      </Button>
    );
  return (
    <FinishedPreview
      key={JSON.stringify([
        ref.environmentId,
        ref.threadId,
        result.runId,
        cwd,
        resolveProjectSettings(settings, shell.projectId).settings.openPreviewWhenSiteReady,
      ])}
      inline
      threadRef={ref}
      projection={projection}
      runId={result.runId}
      cwd={cwd}
      fullAccess={
        projection.thread.runtimeMode === "full-access" && shell.runtimeMode === "full-access"
      }
      onOpenTerminal={undefined}
      onOpenPreview={onOpen}
    />
  );
}
