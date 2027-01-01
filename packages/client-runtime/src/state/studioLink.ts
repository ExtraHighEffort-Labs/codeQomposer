import type { RoleTeam } from "@t3tools/contracts";

import { roleAttention, splitRoles } from "./roleCards.ts";

export interface StudioRoomStatus {
  /** Roles waiting for an answer, an approval or a decision on a handoff. */
  readonly waiting: number;
  readonly unread: number;
}

/** What a project's team wants from the person. A team still loading wants nothing. */
export function studioRoomStatus(
  team: RoleTeam | null,
  shells: Parameters<typeof roleAttention>[2],
): StudioRoomStatus {
  const { active } = splitRoles(team);
  const bindings = team?.bindings ?? [];
  return {
    waiting: active.filter((role) => roleAttention(role, bindings, shells) !== null).length,
    unread: active.reduce((count, role) => count + role.unread, 0),
  };
}

const urgency = ({ waiting, unread }: StudioRoomStatus) => (waiting > 0 ? 2 : unread > 0 ? 1 : 0);

/**
 * The Room a project's one Studio row opens. A project can group several checkouts, each with a team
 * of its own, so the most urgent wins, then the one already open, then the first.
 */
export function studioRoomToOpen<Room extends StudioRoomStatus>(
  rooms: readonly Room[],
  open: Room | undefined,
): Room | undefined {
  const top = Math.max(...rooms.map(urgency));
  return open && urgency(open) === top ? open : rooms.find((room) => urgency(room) === top);
}

/** Whether a remembered checkout is this folder or one of its worktrees. */
export function isCheckoutOf(checkout: string, physicalProjectKey: string): boolean {
  return checkout.startsWith(`[${JSON.stringify(physicalProjectKey)},`);
}
