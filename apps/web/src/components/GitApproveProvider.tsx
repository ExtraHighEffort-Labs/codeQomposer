import { useAtomValue } from "@effect/atom-react";
import { AuthSourceControlWriteScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { type ReactNode, useRef } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useSourceControlActionRunning } from "~/state/sourceControlActions";
import { vcsActionManager, vcsEnvironment } from "~/state/vcs";
import ThreadGitActionsControl, { type GitApproveHandle } from "./GitActionsControl";
import { resolveGitActionProgressPresentation } from "./GitActionsControl.logic";
import { GitApproveContext } from "./GitApprove";
import { resolveApproveActions } from "./gitApprove.logic";

const RUNNING_ACTIONS = ["runStackedAction", "pull", "publishRepository"] as const;

/**
 * Approving works from places that close as it starts, such as a comparison or the Finish review
 * dialog, so the Git flow and its dialogs live here, once per chat.
 */
export function GitApproveProvider({
  threadRef,
  cwd,
  name,
  onPullRequestShown,
  children,
}: {
  /** Null where the chat has no Git folder of its own to approve. */
  readonly threadRef: ScopedThreadRef | null;
  readonly cwd: string | null;
  readonly name: string;
  /** Set outside the chat's own page. Shows the pull request that its side panel was given. */
  readonly onPullRequestShown?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const messages = useMessages();
  const flow = useRef<GitApproveHandle | null>(null);
  const environmentId = threadRef?.environmentId ?? null;
  const scope = { environmentId, cwd };
  const canWrite = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const busy = useSourceControlActionRunning(scope, RUNNING_ACTIONS);
  const actionState = useAtomValue(vcsActionManager.stateAtom(scope));
  const { data: status } = useEnvironmentQuery(
    environmentId !== null && cwd !== null
      ? vcsEnvironment.status({ environmentId, input: { cwd } })
      : null,
  );
  const offered = threadRef !== null && cwd !== null && status?.isRepo !== false;
  return (
    <GitApproveContext
      value={
        offered
          ? {
              ...resolveApproveActions(status, { busy, canWrite }, messages),
              progress: resolveGitActionProgressPresentation(actionState, messages)?.status ?? null,
              run: (step) => flow.current?.start(step),
            }
          : null
      }
    >
      {children}
      {offered ? (
        <ThreadGitActionsControl
          key={JSON.stringify([threadRef.environmentId, threadRef.threadId])}
          gitCwd={cwd}
          name={name}
          activeThreadRef={threadRef}
          showActions={false}
          showChanges={false}
          approveRef={flow}
          onPullRequestShown={onPullRequestShown}
        />
      ) : null}
    </GitApproveContext>
  );
}
