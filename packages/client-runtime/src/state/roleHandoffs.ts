import type {
  KnowledgeNoteId,
  ProjectId,
  ProjectRole,
  ProposeRoleHandoffInput,
  RoleHandoff,
  ThreadId,
} from "@t3tools/contracts";

export const HANDOFF_SUMMARY_LIMIT = 1_600;
export const HANDOFF_NOTE_LIMIT = 12;

export interface HandoffDraft {
  readonly targetRoleId: string | null;
  readonly summary: string;
  readonly commitSha: string;
  readonly receiptId: string;
  readonly noteIds: readonly KnowledgeNoteId[];
}

export const EMPTY_HANDOFF_DRAFT: HandoffDraft = {
  targetRoleId: null,
  summary: "",
  commitSha: "",
  receiptId: "",
  noteIds: [],
};

export function isIncomingHandoff(handoff: RoleHandoff, threadId: ThreadId) {
  return handoff.status === "sent" && handoff.targetThreadId === threadId;
}

export function unreadHandoffs(handoffs: readonly RoleHandoff[], threadId: ThreadId) {
  return handoffs.filter((handoff) => isIncomingHandoff(handoff, threadId) && !handoff.read);
}

/** The cards a chat shows: what needs an answer, what is new, and what this view already showed. */
export function visibleHandoffs(
  handoffs: readonly RoleHandoff[],
  threadId: ThreadId,
  kept: ReadonlyMap<string, RoleHandoff>,
) {
  // Acknowledging a card can push it off the server page. Keep it in place while reading.
  const pending = handoffs.filter((h) => h.threadId === threadId && h.status === "pending");
  const visible = new Map(kept);
  for (const handoff of unreadHandoffs(handoffs, threadId)) visible.set(handoff.id, handoff);
  for (const handoff of handoffs) {
    if (!visible.has(handoff.id)) continue;
    if (handoff.status !== "sent") visible.delete(handoff.id);
    else visible.set(handoff.id, handoff);
  }
  return [
    ...pending,
    ...[...visible.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
  ];
}

export function pastHandoffs(handoffs: readonly RoleHandoff[], threadId: ThreadId, limit = 5) {
  return handoffs
    .filter((handoff) => handoff.threadId === threadId && handoff.status !== "pending")
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .slice(0, limit);
}

/**
 * Who a draft goes to. Only a draft that never had a recipient takes the sole teammate. `arriving`
 * is a role just saved from the form, which the team may not list yet.
 */
export function handoffRecipient<Role extends Pick<ProjectRole, "id" | "archived">>(
  { targetRoleId }: HandoffDraft,
  roles: readonly Role[],
  sourceRoleId: string,
  arriving: string | null = null,
) {
  const targets = roles.filter((role) => role.id !== sourceRoleId && !role.archived);
  const target =
    targetRoleId === null
      ? targets.length === 1
        ? targets[0]
        : undefined
      : targets.find((role) => role.id === targetRoleId);
  const awaited = targetRoleId === arriving && !roles.some((role) => role.id === arriving);
  return { targets, target, missing: targetRoleId !== null && !target && !awaited };
}

/** The role that has to be restored before this handoff can be sent. */
export function inactiveHandoffRole(
  { sourceRoleId, targetRoleId }: RoleHandoff,
  roles: ReadonlyArray<Pick<ProjectRole, "id" | "archived">>,
) {
  const active = (id: string) => roles.some((role) => role.id === id && !role.archived);
  return [sourceRoleId, targetRoleId].find((id) => !active(id)) ?? null;
}

export function handoffDraftProblems(draft: HandoffDraft) {
  const commit = draft.commitSha.trim();
  return {
    target: draft.targetRoleId === null,
    summary: draft.summary.trim() === "",
    commit: commit !== "" && !/^[a-f0-9]{7,40}$/i.test(commit),
  };
}

export function handoffProposal(
  draft: HandoffDraft,
  source: { readonly projectId: ProjectId; readonly threadId: ThreadId },
): ProposeRoleHandoffInput | null {
  if (draft.targetRoleId === null || Object.values(handoffDraftProblems(draft)).some(Boolean)) {
    return null;
  }
  const commitSha = draft.commitSha.trim();
  const receiptId = draft.receiptId.trim();
  return {
    projectId: source.projectId,
    threadId: source.threadId,
    targetRoleId: draft.targetRoleId,
    summary: draft.summary.trim(),
    ...(commitSha && { commitSha }),
    ...(receiptId && { receiptId }),
    ...(draft.noteIds.length > 0 && { noteIds: draft.noteIds }),
  };
}

export function handoffNoteLabel(noteId: string) {
  return (noteId.split("/").at(-1) ?? noteId).replace(/\.md$/i, "");
}
