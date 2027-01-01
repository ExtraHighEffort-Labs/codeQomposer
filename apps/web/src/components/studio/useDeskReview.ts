import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { RoleDesk } from "@t3tools/client-runtime/state/role-cards";
import { unreadHandoffs } from "@t3tools/client-runtime/state/role-handoffs";
import {
  type EnvironmentId,
  type ProjectRole,
  ROLE_HANDOFF_PAGE_SIZE,
  type RoleHandoff,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { useMarkThreadVisited } from "~/hooks/useThreadActions";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { roleEnvironment } from "~/state/roles";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { useRoles } from "../roles/useRoles";

const none: readonly RoleHandoff[] = [];

/** Reads a chat's handoffs page by page, since the host lists the next only once one is saved. */
async function readPages(
  { environmentId, threadId }: ScopedThreadRef,
  projectId: ProjectRole["projectId"],
  markRead: (ids: readonly string[]) => Promise<boolean>,
): Promise<boolean> {
  const atom = roleEnvironment.state({ environmentId, input: { projectId, threadId } });
  const read = () => appAtomRegistry.get(atom);
  const unreadIn = (result: ReturnType<typeof read>) =>
    AsyncResult.isSuccess(result) ? unreadHandoffs(result.value.handoffs, threadId) : none;
  // Newest first, so a handoff that arrives after this stays unread.
  const until = unreadIn(read())[0]?.createdAt;
  if (until === undefined) return true;
  for (;;) {
    const page = unreadIn(read())
      .filter(({ createdAt }) => createdAt <= until)
      .slice(0, ROLE_HANDOFF_PAGE_SIZE)
      .map(({ id }) => id);
    if (page.length === 0) return true;
    if (!(await markRead(page))) return false;
    const saved = await waitForAtomValue({
      registry: appAtomRegistry,
      atom,
      predicate: (result) =>
        AsyncResult.isSuccess(result) && !unreadIn(result).some(({ id }) => page.includes(id)),
      timeoutMs: 5_000,
    });
    if (!saved) return false;
  }
}

/** Marks a role's results and delivered handoffs as seen without opening its chat. */
export function useDeskReview(
  environmentId: EnvironmentId,
  role: ProjectRole,
  { status, attention, unseen }: RoleDesk,
) {
  // The host lists only the handoffs of the chat it is asked about.
  const threadId = attention?.threadId ?? role.primaryThreadId ?? undefined;
  const roles = useRoles({
    environmentId,
    projectId: role.projectId,
    ...(threadId && { threadId }),
  });
  const markVisited = useMarkThreadVisited();
  const [reviewing, setReviewing] = useState(false);
  const [failed, setFailed] = useState(false);
  const handoffs = roles.team?.handoffs ?? none;
  const unread =
    attention?.reason === "unread" && roles.canMarkRead
      ? unreadHandoffs(handoffs, attention.threadId)
      : none;

  async function review() {
    if (reviewing) return;
    const seen = new Set(unseen);
    if (attention?.reason === "unread") seen.add(attention.threadId);
    for (const id of seen) {
      const ref = scopeThreadRef(environmentId, id);
      const shell = readThreadShell(ref);
      if (!shell) continue;
      const completedAt = shell.latestRun?.completedAt ?? shell.updatedAt;
      markVisited(
        ref,
        Date.parse(shell.updatedAt) > Date.parse(completedAt) ? shell.updatedAt : completedAt,
      );
    }
    if (attention?.reason !== "unread") return;
    setFailed(false);
    setReviewing(true);
    const ref = scopeThreadRef(environmentId, attention.threadId);
    const saved = await readPages(ref, role.projectId, roles.markRead);
    setReviewing(false);
    setFailed(!saved);
  }
  return {
    handoffs,
    unread,
    /** Handoffs load after the desk does, and only the ones loaded can be marked. */
    canReview:
      roles.canOperate &&
      (attention?.reason === "unread"
        ? unread.length > 0
        : (status === "done" || status === "failed") && unseen.length > 0),
    reviewing,
    failed: failed && attention?.reason === "unread",
    review,
  };
}
