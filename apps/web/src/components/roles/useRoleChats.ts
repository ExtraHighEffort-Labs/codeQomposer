import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { RoleActivity } from "@t3tools/client-runtime/state/role-cards";
import type { EnvironmentId, ProjectId, ProjectRole, ThreadId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { composerDraftHasUserContent, useComposerDraftStore } from "~/composerDraftStore";
import { requestConfirmDialog } from "~/confirmDialog";
import { useQuietThreadShells } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { toastManager } from "../ui/toast";
import type { RolesControl } from "./RoleEditor";
import { runExclusive, startRoleMove } from "./roleOperations";

// The sidebar and the Role panel can both ask about the same role.
const changing = new Set<string>();

export function useProjectShells(environmentId: EnvironmentId, projectId: ProjectId) {
  return useQuietThreadShells().filter(
    (shell) => shell.environmentId === environmentId && shell.projectId === projectId,
  );
}

/** Swaps which chat is the role's one chat, with a way back. */
export function useRoleChats(environmentId: EnvironmentId, roles: RolesControl) {
  const gt = useGT();
  const router = useRouter();
  const here = () => router.state.location.pathname;
  const pathOf = (threadId: ThreadId) =>
    router.buildLocation({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    }).pathname;

  /** Leaves someone who opened something else meanwhile where they are. */
  async function follow(
    move: ReturnType<typeof startRoleMove>,
    left: ThreadId | null,
    target: ThreadId,
  ) {
    const inLeftChat = left !== null && here() === pathOf(left);
    if (move.stillHere() || (move.isLatest() && inLeftChat)) await roles.jump(target);
  }

  const lockKey = (role: ProjectRole) => JSON.stringify([environmentId, role.projectId, role.id]);

  const restore = (role: ProjectRole, threadId: ThreadId, current: ThreadId | null) =>
    runExclusive(changing, lockKey(role), () => restoreChat(role, threadId, current));

  async function restoreChat(role: ProjectRole, threadId: ThreadId, current: ThreadId | null) {
    const draft = current
      ? useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(environmentId, current))
      : null;
    const confirmed =
      !composerDraftHasUserContent(draft) ||
      (await requestConfirmDialog(
        [
          gt`Leave your unsent message?`,
          gt`${{ role: role.name }}'s current chat has a message you haven't sent. If nothing was sent there, the chat is removed with it.`,
        ].join("\n"),
        { confirmLabel: gt`Switch chats`, cancelLabel: gt`Keep current chat` },
      ));
    if (!confirmed) return;
    // A 0.2.1 host never shares the role's current chat.
    const bindings = roles.team?.bindings ?? [];
    const isShared = (id: ThreadId | null) => bindings.some((b) => b.threadId === id && b.studio);
    const startsSharing = isShared(current) && !isShared(threadId);
    const move = startRoleMove(router);
    const restored = await roles.restoreChat(
      { projectId: role.projectId, roleId: role.id, threadId, expectedThreadId: current },
      (description) =>
        toastManager.add({
          type: "error",
          title: gt`Couldn't bring back that chat`,
          description,
        }),
    );
    if (!restored) return;
    toastManager.add({
      type: "success",
      title: gt`This is ${{ role: role.name }}'s chat again`,
      ...(startsSharing
        ? { description: gt`Teammates see new messages here. Earlier ones stay private.` }
        : {}),
    });
    await follow(move, current, restored);
  }

  const reset = (role: ProjectRole, status: RoleActivity["status"]) =>
    runExclusive(changing, lockKey(role), () => resetChat(role, status));

  async function resetChat(role: ProjectRole, status: RoleActivity["status"]) {
    const { projectId, id: roleId, primaryThreadId: old } = role;
    if (!old) return;
    if (status === "working") {
      toastManager.add({
        type: "info",
        title: gt`${{ role: role.name }} is still working`,
        description: gt`Stop it or let it finish, then archive the chat.`,
      });
      return;
    }
    const kept = gt`This chat moves to Earlier chats and ${{ role: role.name }} starts a clean one. Its instructions and memory stay.`;
    const message = gt`Archive ${{ role: role.name }}'s chat and start clean?`;
    const confirmed = await requestConfirmDialog(
      [message, kept, ...(role.unread > 0 ? [gt`This chat has unread handoffs.`] : [])].join("\n"),
      { confirmLabel: gt`Archive & reset`, cancelLabel: gt`Keep chat` },
    );
    if (!confirmed) return;
    const move = startRoleMove(router);
    const target = await roles.resetChat(
      { projectId, roleId, expectedThreadId: old },
      (description) =>
        toastManager.add({
          type: "error",
          title: gt`Couldn't reset ${{ role: role.name }}'s chat`,
          description,
        }),
    );
    if (!target) return;
    toastManager.add({
      type: "success",
      title: gt`${{ role: role.name }} has a clean chat`,
      description: gt`The old one is in Earlier chats.`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => void restore(role, old, target),
      },
    });
    await follow(move, old, target);
  }

  return { reset, restore };
}
