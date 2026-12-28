import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  atomCommandFailureMessage,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthFilesystemReadScope,
  type ArchiveRoleInput,
  type DecideRoleHandoffInput,
  type EnvironmentId,
  type ProposeRoleHandoffInput,
  type RoleTeamInput,
  type ProjectRole,
  type SaveRoleInput,
  type ThreadId,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useFeatures } from "~/state/features";
import { useEnvironmentQuery } from "~/state/query";
import { roleEnvironment } from "~/state/roles";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useCloseMobileSidebar } from "../ui/sidebar";

const options = { reportFailure: false };

export function useRoles({
  environmentId,
  projectId,
  threadId,
}: RoleTeamInput & { readonly environmentId: EnvironmentId }) {
  const features = useFeatures(environmentId);
  const readThreads = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const readFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const enabled = features.roles && readThreads && readFiles;
  const query = useEnvironmentQuery(
    enabled
      ? roleEnvironment.state({
          environmentId,
          input: { projectId, ...(threadId ? { threadId } : {}) },
        })
      : null,
  );
  const team =
    enabled && query.isSuccess && query.data?.projectId === projectId ? query.data : null;
  const binding = team?.bindings.find((candidate) => candidate.threadId === threadId);
  const role = team?.roles.find((candidate) => candidate.id === binding?.roleId) ?? null;
  const manage = useAtomValue(roleEnvironment.save.permissionAtom(environmentId));
  const operate = useAtomValue(roleEnvironment.open.permissionAtom(environmentId));
  const save = useAtomCommand(roleEnvironment.save, options);
  const archive = useAtomCommand(roleEnvironment.archive, options);
  const open = useAtomCommand(roleEnvironment.open, options);
  const markRead = useAtomCommand(roleEnvironment.read, options);
  const refresh = useAtomCommand(roleEnvironment.refresh, options);
  const propose = useAtomCommand(roleEnvironment.propose, options);
  const decide = useAtomCommand(roleEnvironment.decide, options);
  const navigate = useNavigate();
  const closeSidebar = useCloseMobileSidebar();
  const m = useMessages();
  const key = JSON.stringify([environmentId, projectId, threadId]);
  const [operation, setOperation] = useState<{
    key: string;
    error: string | null;
    busy: boolean;
  } | null>(null);
  async function execute<A>(
    promise: Promise<AtomCommandResult<A, unknown>>,
    onError?: (message: string) => void,
  ) {
    setOperation({ key, busy: true, error: null });
    const result = await promise;
    const error = result._tag === "Failure" ? atomCommandFailureMessage(result, m) : null;
    setOperation({ key, busy: false, error });
    if (error) onError?.(error);
    return result._tag === "Success" ? result.value : null;
  }
  async function jump(id: ThreadId) {
    closeSidebar();
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, id)),
    });
  }
  return {
    team,
    role,
    busy: operation?.key === key && operation.busy,
    error: (operation?.key === key ? operation.error : null) ?? (enabled ? query.error : null),
    canManage: enabled && manage,
    canOperate: enabled && operate,
    // Older hosts ignore ids and acknowledge the whole chat.
    canMarkRead: enabled && operate && binding?.unread !== undefined,
    save: (input: SaveRoleInput, onError?: (message: string) => void) =>
      execute(save({ environmentId, input }), onError),
    archive: (input: ArchiveRoleInput) => execute(archive({ environmentId, input })),
    propose: (input: ProposeRoleHandoffInput) => execute(propose({ environmentId, input })),
    decide: (input: DecideRoleHandoffInput) => execute(decide({ environmentId, input })),
    refresh: async () =>
      threadId
        ? (await execute(refresh({ environmentId, input: { projectId, threadId } }))) !== null
        : false,
    markRead: async (handoffIds: readonly string[]) => {
      if (!threadId || binding?.unread === undefined || !enabled || !operate) return false;
      const result = await markRead({ environmentId, input: { projectId, threadId, handoffIds } });
      return result._tag === "Success";
    },
    jump,
    async open(id: string, fresh?: boolean, created?: ProjectRole) {
      const target = await execute(
        open({
          environmentId,
          input: { projectId, roleId: id, ...(fresh !== undefined ? { fresh } : {}) },
        }),
      );
      if (target) {
        const card = created ?? team?.roles.find((candidate) => candidate.id === id);
        if (
          features.swarm &&
          card?.workspaceMode === "swarm" &&
          card.permissionMode !== "read-only" &&
          !team?.bindings.some((b) => b.threadId === target)
        ) {
          useComposerDraftStore.getState().setTickets(scopeThreadRef(environmentId, target), {
            environmentId,
            projectId,
            autoDispatch: true,
          });
        }
        await jump(target);
      }
      return target;
    },
  };
}
