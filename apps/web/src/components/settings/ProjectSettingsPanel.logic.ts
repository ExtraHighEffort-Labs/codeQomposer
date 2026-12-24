import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type EnvironmentId,
  isListedThreadLineage,
  type ProjectIconOverride,
} from "@t3tools/contracts";
import { deriveProjectGroupLabel } from "@t3tools/client-runtime/state/project-grouping";

import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import type { Project } from "../../types";

const SCRATCH_PROJECT_ICON = {
  kind: "lucide",
  name: "message-square-dashed",
  color: "gray",
} as const satisfies ProjectIconOverride;

export function scopeProjectSettingsGroup(
  group: SidebarProjectSnapshot,
  members: readonly SidebarProjectGroupMember[],
): SidebarProjectSnapshot {
  const representative =
    members.find(
      (member) => member.environmentId === group.environmentId && member.id === group.id,
    ) ?? members[0]!;
  const displayName =
    members.length === group.memberProjects.length
      ? group.displayName
      : deriveProjectGroupLabel({ groupKey: group.projectKey, representative, members });
  return { ...group, ...representative, displayName, memberProjects: members };
}

/** One machine's registration: every checkout of the project on that environment. */
export function removalChoices<Member extends Pick<SidebarProjectGroupMember, "environmentId">>(
  members: readonly Member[],
): Array<{ environmentId: EnvironmentId; members: Member[] }> {
  const choices = new Map<EnvironmentId, Member[]>();
  for (const member of members) {
    choices.set(member.environmentId, [...(choices.get(member.environmentId) ?? []), member]);
  }
  return [...choices].map(([environmentId, onMachine]) => ({ environmentId, members: onMachine }));
}

/** What a removal takes and what stays, as the review lists it before anything is deleted. */
export function planRemovalReview<Member extends SidebarProjectGroupMember>(input: {
  readonly target: readonly Member[];
  readonly allMembers: readonly Member[];
  readonly threads: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "projectId" | "lineage">
  >;
  readonly unloadedThreadCount: number;
}) {
  const removed = new Set(input.target.map((member) => member.physicalProjectKey));
  const ids = new Set(input.target.map((member) => `${member.environmentId}:${member.id}`));
  const kept = input.allMembers.filter((member) => !removed.has(member.physicalProjectKey));
  return {
    kept,
    // Side chats and subagents go with their parent and are never listed on their own.
    conversations:
      input.threads.filter(
        (thread) =>
          ids.has(`${thread.environmentId}:${thread.projectId}`) &&
          isListedThreadLineage(thread.lineage),
      ).length + input.unloadedThreadCount,
    leavesProject: kept.length === 0,
  };
}

/** A review confirms only the checkouts it listed; any change since makes it stale. */
export function removalReviewKey(
  members: ReadonlyArray<Pick<SidebarProjectGroupMember, "physicalProjectKey">>,
) {
  return members
    .map((member) => member.physicalProjectKey)
    .toSorted()
    .join("\n");
}

export function projectGroupTitleNeedsUpdate(
  members: ReadonlyArray<Pick<Project, "title" | "hasCustomTitle">>,
  nextTitle: string,
  wasEdited: boolean,
): boolean {
  return (
    wasEdited &&
    members.some((member) => member.title !== nextTitle || member.hasCustomTitle !== true)
  );
}

export function defaultProjectIcon(project: Pick<Project, "isScratch">) {
  return { faviconPath: null, projectIcon: project.isScratch ? SCRATCH_PROJECT_ICON : null };
}

export function hasDefaultProjectIcon(
  project: Pick<Project, "isScratch" | "faviconPath" | "projectIcon">,
): boolean {
  if (project.faviconPath != null) return false;
  const icon = project.projectIcon ?? null;
  if (!project.isScratch) return icon === null;
  return (
    icon?.kind === "lucide" &&
    icon.name === SCRATCH_PROJECT_ICON.name &&
    icon.color === SCRATCH_PROJECT_ICON.color
  );
}
