import {
  isDelegatedAppThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadShell,
  type ProjectRole,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { RoleStore } from "../roles/RoleStore.ts";
import type { McpThreadCaller } from "./McpInvocationContext.ts";

/**
 * Read-only roles may propose: the receiving role works with its own access, never the sender's.
 * Work another machine started stays out, even over a full-access link.
 */
export const canProposeHandoff = (
  { archived }: Pick<ProjectRole, "archived">,
  thread: Parameters<typeof isDelegatedAppThread>[0] &
    Pick<OrchestrationV2AppThread, "linkOrigin" | "interactionMode">,
) =>
  !archived &&
  !isDelegatedAppThread(thread) &&
  !thread.linkOrigin &&
  thread.interactionMode !== "plan";

/** The calling thread's own role. Only a thread bound to an active role has access. */
export const roleAccess = Effect.fn("mcp.roleAccess")(function* (
  store: Pick<RoleStore["Service"], "forThread">,
  thread: OrchestrationV2ThreadShell | null,
  caller: McpThreadCaller,
) {
  if (!thread || thread.deletedAt !== null || thread.archivedAt !== null) return undefined;
  const result = yield* store
    .forThread({ projectId: thread.projectId, threadId: thread.id })
    .pipe(Effect.result);
  if (result._tag === "Failure") return { readOnly: true };
  const role = result.success;
  if (!role) return undefined;
  const readOnly = role.permissionMode === "read-only";
  if (role.archived || role.projectId !== thread.projectId) return { readOnly };
  const canPropose = caller.subagent !== true && canProposeHandoff(role, thread);
  return {
    readOnly,
    roleId: role.id,
    access: canPropose ? ("propose" as const) : ("read" as const),
  };
});
