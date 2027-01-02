import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useGT, plural, part, n } from "gt-react";
import { GitBranch } from "lucide-react";
import { use } from "react";

import type { vcsEnvironment } from "../../state/vcs";
import { AgentRunsContext } from "./AgentRuns";
import { AgentWorkspaceStatus } from "./AgentRunActions";
import "./WorkspaceTools.css";

export interface WorkspaceInfo {
  readonly branch: string | null;
  readonly status: ReturnType<typeof vcsEnvironment.status> | null;
  readonly terminalRunning: boolean;
}

export function ChangeCount({ status }: { status: NonNullable<WorkspaceInfo["status"]> }) {
  const gt = useGT();
  const count = AsyncResult.getOrElse(useAtomValue(status), () => null)?.workingTree.files.length;
  if (!count) return null;
  return (
    <span
      data-tool-count
      aria-label={gt`${plural(
        { count },
        {
          one: "One changed file",
          other: part`${n} changed files`,
        },
      )}`}
    >
      {count}
    </span>
  );
}

/** The chat's agents, or the branch it works on while it has none. */
export function WorkspaceStatus({
  branch,
  inspecting,
}: {
  branch: string | null;
  inspecting: boolean;
}) {
  const agents = use(AgentRunsContext);
  if (agents) return <AgentWorkspaceStatus family={agents} inspecting={inspecting} />;
  return (
    branch && (
      <span data-workspace-branch>
        <GitBranch aria-hidden />
        <span dir="auto">{branch}</span>
      </span>
    )
  );
}
