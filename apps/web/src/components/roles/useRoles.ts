import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isArchivedRoleChat } from "@t3tools/client-runtime/state/role-cards";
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
  type ResetRoleChatInput,
  type RestoreRoleChatInput,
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
import { deliverRoleMessage } from "./roleMessages";
import { startRoleMove } from "./roleOperations";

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
  const reset = useAtomCommand(roleEnvironment.resetChat, options);
  const restore = useAtomCommand(roleEnvironment.restoreChat, options);
  const propose = useAtomCommand(roleEnvironment.propose, options);
  const decide = useAtomCommand(roleEnvironment.decide, options);
  const navigate = useNavigate();
  const router = useRouter();
  const closeSidebar = useCloseMobileSidebar();
  const m = useMessages();
  const key = JSON.stringify([environmentId, projectId, threadId]);
  const [operation, setOperation] = useState<{
    key: string;
    error: string | null;
    running: readonly symbol[];
  } | null>(null);
  async function execute<A>(
    promise: Promise<AtomCommandResult<A, unknown>>,
    // Whoever reports a failure itself keeps it out of the shared error line.
    onError?: (message: string) => void,
  ) {
    const id = Symbol();
    setOperation((current) => ({
      key,
      running: [...(current?.key === key ? current.running : []), id],
      error: null,
    }));
    const finish = (error: string | null) =>
      setOperation((current) =>
        current?.key === key
          ? {
              key,
              running: current.running.filter((other) => other !== id),
              error: error ?? current.error,
            }
          : current,
      );
    const result = await promise.catch((cause: unknown) => {
      finish(null);
      throw cause;
    });
    const error = result._tag === "Failure" ? atomCommandFailureMessage(result, m) : null;
    finish(onError ? null : error);
    if (error) onError?.(error);
    return result._tag === "Success" ? result.value : null;
  }
  async function show(id: ThreadId) {
    closeSidebar();
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, id)),
    });
  }
  /** Goes there now, whatever an earlier request still brings. */
  async function jump(id: ThreadId) {
    startRoleMove(router);
    await show(id);
  }
  const findRole = (id: string) => team?.roles.find((candidate) => candidate.id === id);
  /** A Swarm role's clean chat starts with the ticket board its first message needs. */
  function prepare(target: ThreadId, card: ProjectRole | undefined) {
    if (
      !features.swarm ||
      card?.workspaceMode !== "swarm" ||
      card.permissionMode === "read-only" ||
      team?.bindings.some((b) => b.threadId === target)
    ) {
      return;
    }
    useComposerDraftStore.getState().setTickets(scopeThreadRef(environmentId, target), {
      environmentId,
      projectId,
      autoDispatch: true,
    });
  }
  const decideHandoff = (input: DecideRoleHandoffInput) =>
    execute(decide({ environmentId, input }));
  return {
    team,
    role,
    chatArchived: threadId ? isArchivedRoleChat(team?.bindings ?? [], threadId) : false,
    busy: operation?.key === key && operation.running.length > 0,
    error: (operation?.key === key ? operation.error : null) ?? (enabled ? query.error : null),
    canManage: enabled && manage,
    canOperate: enabled && operate,
    // Older hosts ignore ids and acknowledge the whole chat.
    canMarkRead: enabled && operate && binding?.unread !== undefined,
    save: (input: SaveRoleInput) => execute(save({ environmentId, input })),
    archive: (input: ArchiveRoleInput) => execute(archive({ environmentId, input })),
    decide: decideHandoff,
    /**
     * Sends a person's message to a teammate without a second confirmation. Null when it failed,
     * with the reason in `error`, or passed to `onError` when given. Sending the same input again
     * resumes it and never sends twice. An edited message replaces its unsent version only when
     * both carry the same `draftId`.
     */
    sendMessage: (
      input: ProposeRoleHandoffInput,
      { draftId, onError }: { draftId?: string; onError?: (message: string) => void } = {},
    ) =>
      deliverRoleMessage(environmentId, {
        input,
        draftId,
        handoffs: team?.handoffs ?? [],
        propose: (proposal) => execute(propose({ environmentId, input: proposal }), onError),
        decide: (decision) => execute(decide({ environmentId, input: decision }), onError),
      }),
    async resetChat(input: ResetRoleChatInput, onError: (message: string) => void) {
      const target = await execute(reset({ environmentId, input }), onError);
      if (target) prepare(target, findRole(input.roleId));
      return target;
    },
    restoreChat: (input: RestoreRoleChatInput, onError: (message: string) => void) =>
      execute(restore({ environmentId, input }), onError),
    markRead: async (handoffIds: readonly string[]) => {
      if (!threadId || binding?.unread === undefined || !enabled || !operate) return false;
      const result = await markRead({ environmentId, input: { projectId, threadId, handoffIds } });
      return result._tag === "Success";
    },
    jump,
    /** Shows the role's known chat at once. The host records it, so another chat can't take its place. */
    async visit(id: string, chat: ThreadId) {
      if (operate && !findRole(id)?.archived) {
        void open({ environmentId, input: { projectId, roleId: id, fresh: false } });
      }
      await jump(chat);
    },
    /** Opens the role's chat, unless the person went somewhere else before the host answered. */
    async open(id: string, created?: ProjectRole) {
      const move = startRoleMove(router);
      const target = await execute(
        open({ environmentId, input: { projectId, roleId: id, fresh: false } }),
      );
      if (target) {
        prepare(target, created ?? findRole(id));
        if (move.stillHere()) await show(target);
      }
      return target;
    },
  };
}
