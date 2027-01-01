import { unreadHandoffs } from "@t3tools/client-runtime/state/role-handoffs";
import { type ProjectId, ROLE_HANDOFF_PAGE_SIZE, type ScopedThreadRef } from "@t3tools/contracts";

import { useRoles } from "./useRoles";

/**
 * What teammates sent to one role chat that nobody has read. `markRead` covers only the messages
 * loaded here, so one that arrives meanwhile stays unread. The host then sends the next page.
 */
export function useUnreadRoleMessages(
  { environmentId, threadId }: ScopedThreadRef,
  projectId: ProjectId,
) {
  const roles = useRoles({ environmentId, projectId, threadId });
  const ids = roles.canMarkRead
    ? unreadHandoffs(roles.team?.handoffs ?? [], threadId)
        .slice(0, ROLE_HANDOFF_PAGE_SIZE)
        .map(({ id }) => id)
    : [];
  const total = roles.team?.bindings.find((binding) => binding.threadId === threadId)?.unread ?? 0;
  return {
    ids,
    /** Every unread message in the chat, which can be more than one page. */
    count: ids.length === 0 ? 0 : Math.max(ids.length, total),
    /** False when the host couldn't save it. */
    markRead: async () => ids.length === 0 || (await roles.markRead(ids)),
  };
}
