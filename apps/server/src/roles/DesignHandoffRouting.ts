import {
  isListedThreadLineage,
  isNamedReviewer,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type ProjectRole,
  type RoleHandoff,
  type RoleTeam,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  DESIGN_FEEDBACK_INSTRUCTIONS,
  DESIGN_HANDOFF_INSTRUCTIONS,
  DIRECT_REVIEW_HANDOFF_INSTRUCTIONS,
  FIX_HANDOFF_INSTRUCTIONS,
  HANDOFF_CARD_INSTRUCTIONS,
  REVIEW_HANDOFF_INSTRUCTIONS,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import * as Effect from "effect/Effect";

import { canProposeHandoff } from "../mcp/roleAccess.ts";
import { isPersonMessage } from "../tickets/TicketPrompt.ts";
import type { RoleStore } from "./RoleStore.ts";

type Role = Pick<
  ProjectRole,
  "id" | "slug" | "name" | "archived" | "workspaceMode" | "permissionMode"
>;

interface Turn {
  readonly role: Role | null;
  readonly thread: Pick<
    OrchestrationV2AppThread,
    "id" | "lineage" | "delegatedFrom" | "linkOrigin" | "interactionMode"
  >;
  readonly run: Pick<OrchestrationV2Run, "design">;
  readonly message: Parameters<typeof isPersonMessage>[0] &
    Pick<OrchestrationV2ConversationMessage, "context">;
  readonly features: Pick<ServerSettings["features"], "roles" | "design"> | undefined;
  /** This chat leads a Swarm, even one without a spec yet. */
  readonly leading: boolean;
  /** This chat's Swarm has a spec it is working through. */
  readonly building: boolean;
}

interface Team {
  readonly roles: readonly Role[];
  readonly handoffs: readonly Pick<RoleHandoff, "status" | "threadId" | "targetRoleId">[];
}

const designs = ({ workspaceMode }: Role) => workspaceMode === "design";
const readOnly = ({ permissionMode }: Role) => permissionMode === "read-only";
const reviews = (role: Role) => !designs(role) && (readOnly(role) || role.workspaceMode === "code");

/** Who `role` must hand design work to: none when it designs itself or nobody else does. */
export const designOwners = <R extends Role>(role: R, roles: readonly R[]): readonly R[] =>
  role.archived || designs(role)
    ? []
    : roles.filter((other) => other.id !== role.id && !other.archived && designs(other));

const mayHandOff = ({ role, thread, run, message, features }: Turn) =>
  role !== null &&
  !role.archived &&
  !designs(role) &&
  features?.roles === true &&
  canProposeHandoff(role, thread) &&
  isListedThreadLineage(thread.lineage) &&
  run.design?.mode !== "design" &&
  !message.context?.guest;

/**
 * Guidance for a turn that may end in a handoff, or "" where it cannot. It goes by what each role
 * can do, because a project names its own roles.
 */
export function handoffGuidance(turn: Turn, { roles, handoffs }: Team): string {
  const { role, thread, run, message, features, leading, building } = turn;
  if (role === null || !mayHandOff(turn)) return "";
  const waiting = handoffs.filter((h) => h.status === "pending" && h.threadId === thread.id);
  const others = roles.filter(({ id, archived }) => id !== role.id && !archived);
  const free = others.filter(({ id }) => !waiting.some((h) => h.targetRoleId === id));
  const fromPerson = isPersonMessage(message);
  const { sourceRoleId: sourceId, designSnapshotId } = message.context?.roleHandoff ?? {};
  const source = roles.find(({ id }) => id === sourceId);
  // An unknown sender may be the designer, and one that carries a design may have changed modes.
  // Sending such work back would loop.
  const designed =
    designSnapshotId !== undefined ||
    (sourceId !== undefined && (source === undefined || designs(source)));

  const feedback =
    features?.design === true &&
    fromPerson &&
    run.design === undefined &&
    !designed &&
    !readOnly(role) &&
    designOwners(role, roles).length > 0 &&
    !roles.some((r) => designs(r) && waiting.some((h) => h.targetRoleId === r.id));
  // A worker's report can start the turn that finishes the Swarm, so any sender counts.
  const review = leading && !readOnly(role) && free.some(reviews);
  const direct =
    fromPerson &&
    !building &&
    !readOnly(role) &&
    others.some(reviews) &&
    !others.some((r) => reviews(r) && !free.includes(r));
  const fix =
    fromPerson &&
    run.design === undefined &&
    !leading &&
    (readOnly(role) || role.workspaceMode === "code") &&
    free.some((r) => !designs(r) && !readOnly(r) && !isNamedReviewer(r));

  const guidance = [
    ...(feedback && !building ? [DESIGN_HANDOFF_INSTRUCTIONS] : []),
    ...(feedback ? [DESIGN_FEEDBACK_INSTRUCTIONS] : []),
    ...(review ? [REVIEW_HANDOFF_INSTRUCTIONS] : []),
    ...(direct ? [DIRECT_REVIEW_HANDOFF_INSTRUCTIONS] : []),
    ...(fix ? [FIX_HANDOFF_INSTRUCTIONS] : []),
  ];
  return guidance.length === 0 ? "" : [...guidance, HANDOFF_CARD_INSTRUCTIONS].join("\n");
}

export const roleHandoffContext = Effect.fn("HandoffRouting.context")(function* (
  store: Pick<RoleStore["Service"], "team">,
  turn: Turn & { readonly thread: Pick<OrchestrationV2AppThread, "projectId"> },
) {
  if (!mayHandOff(turn)) return "";
  const { projectId, id: threadId } = turn.thread;
  // Advice only, so an unreadable team never stops the turn.
  const team: RoleTeam | null = yield* store
    .team({ projectId, threadId })
    .pipe(Effect.orElseSucceed(() => null));
  return team ? handoffGuidance(turn, team) : "";
});
