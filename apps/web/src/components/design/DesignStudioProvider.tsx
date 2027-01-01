import * as Equal from "effect/Equal";
import { type ReactNode, useState } from "react";

import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadProjection } from "~/state/entities";
import { DesignBuildsContext } from "../preview/versionNames";
import { designBuildsByRun, designSnapshotsByRun } from "./Design.logic";
import {
  type DesignChat,
  type DesignStudio,
  DesignRetryRunContext,
  DesignStudioContext,
  DesignTimelineContext,
} from "./designStudio";
import type { useDesignChat } from "./useDesignChat";

export function DesignStudioProvider({
  studio,
  chat,
  children,
}: {
  readonly studio: DesignStudio | null;
  readonly chat: ReturnType<typeof useDesignChat> & Pick<DesignChat, "buildHereBlock">;
  readonly children: ReactNode;
}) {
  const latest = studio?.state?.snapshots;
  const [snapshots, setSnapshots] = useState(latest);
  // Each edit of the draft brings an equal list again, which must not render the conversation.
  if (snapshots !== latest && !Equal.equals(snapshots, latest)) setSnapshots(latest);
  const byRun = snapshots?.length ? designSnapshotsByRun(snapshots) : null;
  const threadRef = studio?.threadRef ?? null;
  const runs = useQuietThreadProjection(snapshots?.length ? threadRef : null)?.projection.runs;
  const nextBuilds = designBuildsByRun(runs ?? [], snapshots ?? []);
  const [builds, setBuilds] = useState(nextBuilds);
  // Every step of a turn brings the runs again, and they name a build only when one starts.
  if (builds !== nextBuilds && !Equal.equals([...builds], [...nextBuilds])) setBuilds(nextBuilds);
  const view = studio?.view;
  const show = (snapshotId: string) => {
    if (threadRef === null) return;
    view?.(snapshotId);
    useRightPanelStore.getState().open(threadRef, "design");
  };
  const build = studio?.build;
  const builtRunId = build?.finished ? build.runId : null;
  const builtSnapshot = snapshots?.find(({ id }) => id === build?.snapshotId);
  const built = builtRunId && builtSnapshot ? new Map([[builtRunId, [builtSnapshot]]]) : null;
  const backToDesign = studio?.viewOnly === null ? studio.backToDesign : null;
  const { review } = chat;
  return (
    <DesignStudioContext
      value={
        studio && {
          ...studio,
          ...chat,
          implement: (source) => chat.startCode(studio.beginCode, { source }),
          retry: (runId) => chat.startCode(studio.beginCode, { runId }),
        }
      }
    >
      <DesignTimelineContext
        value={
          snapshots && byRun && threadRef
            ? { threadRef, snapshots, byRun, show, built, backToDesign, review }
            : null
        }
      >
        <DesignRetryRunContext value={studio?.retryRunId ?? null}>
          <DesignBuildsContext value={builds}>{children}</DesignBuildsContext>
        </DesignRetryRunContext>
      </DesignTimelineContext>
    </DesignStudioContext>
  );
}
