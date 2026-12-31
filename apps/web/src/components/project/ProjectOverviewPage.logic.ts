import {
  scopedProjectKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  derivePhysicalProjectKey,
  isPickableProjectMember,
} from "@t3tools/client-runtime/state/project-grouping";
import { INCOGNITO_BROWSER_PROFILE_ID, type EnvironmentId } from "@t3tools/contracts";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import type { ThreadPreviewState } from "../../previewStateStore";
import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import type { Project } from "../../types";

export function projectHostName(
  member: Pick<SidebarProjectGroupMember, "environmentId" | "environmentLabel">,
  identities: readonly { environmentId: EnvironmentId; label: string }[],
) {
  const label = member.environmentLabel?.trim();
  if (!label) return member.environmentId;
  return identities.some(
    (other) => other.environmentId !== member.environmentId && other.label.trim() === label,
  )
    ? `${label} (${member.environmentId})`
    : label;
}

export interface ProjectCheckout {
  readonly key: string;
  readonly member: SidebarProjectGroupMember;
  readonly worktreePath: string | null;
  readonly threads: EnvironmentThreadShell[];
}

function checkoutKey(physicalProjectKey: string, worktreePath: string | null) {
  return JSON.stringify([
    physicalProjectKey,
    worktreePath === null ? null : normalizeProjectPathForComparison(worktreePath),
  ]);
}

export function projectCheckoutKey(project: Parameters<typeof derivePhysicalProjectKey>[0]) {
  return checkoutKey(derivePhysicalProjectKey(project), null);
}

export function projectToolTarget(
  groups: readonly Pick<SidebarProjectSnapshot, "projectKey" | "memberProjects">[],
  project: Project,
) {
  const key = derivePhysicalProjectKey(project);
  const group = groups.find(({ memberProjects }) =>
    memberProjects.some(
      (member) =>
        member.environmentId === project.environmentId &&
        member.physicalProjectKey === key &&
        isPickableProjectMember(member),
    ),
  );
  if (group) return { projectKey: group.projectKey, checkout: checkoutKey(key, null) };
}

export function projectCheckouts(
  members: readonly SidebarProjectGroupMember[],
  projects: readonly Project[],
  conversations: readonly EnvironmentThreadShell[],
  selection: string | undefined,
) {
  const choices = new Map<string, ProjectCheckout>();
  let selectedKey = selection;
  const roots = new Map(members.map((member) => [member.physicalProjectKey, member]));
  const byProject = new Map(
    projects.map((project) => [
      scopedProjectKey({ environmentId: project.environmentId, projectId: project.id }),
      roots.get(derivePhysicalProjectKey(project)),
    ]),
  );
  const checkout = (member: SidebarProjectGroupMember, worktreePath: string | null) => {
    const key = checkoutKey(member.physicalProjectKey, worktreePath);
    // Older history entries remember the exact spelling on the thread.
    if (
      selection !== undefined &&
      selection === JSON.stringify([member.physicalProjectKey, worktreePath])
    ) {
      selectedKey = key;
    }
    let choice = choices.get(key);
    if (!choice) {
      choice = { key, member, worktreePath, threads: [] };
      choices.set(key, choice);
    }
    return choice;
  };
  const main = members.map((member) => checkout(member, null));
  // A replaced project id keeps its conversations, but never lends a different folder its tools.
  for (const thread of conversations) {
    const member = byProject.get(scopedProjectKey(thread));
    if (member) checkout(member, thread.worktreePath).threads.push(thread);
  }
  const active = main.filter(({ member }) => isPickableProjectMember(member));
  return {
    choices: [...choices.values()],
    selected:
      selectedKey !== undefined
        ? choices.get(selectedKey)
        : active.length === 1
          ? active[0]
          : undefined,
    memberOf: (thread: EnvironmentThreadShell) => byProject.get(scopedProjectKey(thread)),
  };
}

export function activeProjectSite(
  conversations: readonly EnvironmentThreadShell[],
  sessions: Readonly<Record<string, ThreadPreviewState>>,
) {
  for (const thread of conversations) {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const state = sessions[scopedThreadKey(ref)];
    const tabId = state?.activeTabId;
    if (!state || !tabId || state.suppressedTabIds.has(tabId)) continue;
    const tab = state.sessions[tabId];
    if (!tab || tab.reveal === false || tab.profileId === INCOGNITO_BROWSER_PROFILE_ID) continue;
    const nav = state.desktopByTabId[tabId]?.navStatus ?? tab.navStatus;
    if (nav._tag === "Idle") continue;
    const url = URL.parse(nav.url);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) continue;
    return { ref, tab, host: url.host, nav, thread };
  }
  return null;
}
