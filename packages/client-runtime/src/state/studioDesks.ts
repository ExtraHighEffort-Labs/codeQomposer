import type { ProjectRole, RoleTeam, RunId, StudioPost, ThreadId } from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import type { EnvironmentThreadShell } from "./models.ts";
import { type RoleDesk, roleDesk } from "./roleCards.ts";

/** Whether the client can interrupt a chat's own turn right now. */
type CanInterruptTurn = (runtime: EnvironmentThreadShell["runtime"]) => boolean;

/**
 * The finished turn whose delegated work still runs and will wake the role again. Matches what
 * `studio.stop` ends, so a dev server or a pull request watch does not count.
 */
export function delegatedRunId(
  shell: EnvironmentThreadShell,
  canInterruptTurn: CanInterruptTurn,
): RunId | undefined {
  if (canInterruptTurn(shell.runtime)) return undefined;
  const tasks = shell.pendingBackgroundTasks.filter((task) => !isPullRequestWatchTask(task));
  return (shell.runningSubagentCount ?? 0) > 0 || backgroundWorkHoldsCompletion(tasks)
    ? shell.latestRun?.runId
    : undefined;
}

export interface StudioTeamTurn {
  /** The message being answered, and the run it is on. */
  readonly key: string;
  readonly threadId: ThreadId;
  /** What an older host can interrupt. Undefined before the turn starts and after it ends. */
  readonly run: { readonly id: RunId | null } | undefined;
}

/** The messages Stop team ends. Other messages in a queue stay there, as the host keeps them. */
export function studioTeamTurns(
  posts: readonly StudioPost[],
  shells: readonly EnvironmentThreadShell[],
  canInterruptTurn: CanInterruptTurn,
): StudioTeamTurn[] {
  return posts.flatMap(({ id, runId, threadId, status, autoApproved }) => {
    const shell = shells.find((candidate) => candidate.id === threadId);
    const delegates =
      runId !== undefined && shell && delegatedRunId(shell, canInterruptTurn) === runId;
    if (status !== "working" && !(status === "pending" && autoApproved) && !delegates) return [];
    const runtime = shell?.runtime ?? null;
    const run =
      status === "working" && canInterruptTurn(runtime)
        ? { id: runtime?.activeRunId ?? null }
        : undefined;
    return [{ key: JSON.stringify([id, runId]), threadId, run }];
  });
}

export interface StudioRoleDesk extends RoleDesk {
  readonly role: ProjectRole;
  /** The chat whose turn, or work it delegated, Stop ends. */
  readonly runningThread: ThreadId | undefined;
  /** That chat is the role's own, outside Team Chat. */
  readonly privateChat: boolean;
  /** Its turn is over, and only work it delegated still runs. */
  readonly delegated: boolean;
}

/** Each role's desk and what Stop ends there. `collaborates`: the host has `studio.stop`. */
export function studioDesks({
  team,
  roles,
  shells,
  posts,
  collaborates,
  canInterruptTurn,
}: {
  readonly team: RoleTeam | null;
  readonly roles: readonly ProjectRole[];
  readonly shells: readonly EnvironmentThreadShell[];
  readonly posts: readonly StudioPost[];
  readonly collaborates: boolean;
  readonly canInterruptTurn: CanInterruptTurn;
}): StudioRoleDesk[] {
  const bindings = team?.bindings ?? [];
  return roles.map((role) => {
    const roomThreads = bindings.flatMap((binding) =>
      binding.studio && binding.roleId === role.id && !binding.archived ? binding.threadId : [],
    );
    const turnThread = [role.primaryThreadId, ...roomThreads].find((id) =>
      shells.some((shell) => shell.id === id && canInterruptTurn(shell.runtime)),
    );
    // Only `studio.stop` ends delegated work, and it covers Team Chat alone.
    const delegatingThread =
      collaborates && !turnThread
        ? roomThreads.find((id) =>
            shells.some((shell) => shell.id === id && delegatedRunId(shell, canInterruptTurn)),
          )
        : undefined;
    const runningThread = turnThread ?? delegatingThread;
    const privateChat = !bindings.some(
      (binding) => binding.threadId === runningThread && binding.studio,
    );
    return {
      ...roleDesk(role, bindings, shells, posts),
      role,
      runningThread,
      privateChat,
      delegated: delegatingThread !== undefined,
    };
  });
}
