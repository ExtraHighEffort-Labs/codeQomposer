import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";

import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { appAtomRegistry, subscribeAtomChanges } from "../rpc/atomRegistry";
import {
  buildSidebarProjectSnapshots,
  projectKeyFromPath,
  resolveSidebarProjectScopeKey,
} from "../sidebarProjectGrouping";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { activeProjectRefAtom } from "./activeProject";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { environmentProjects } from "./projects";
import { environmentThreadShells } from "./threads";

interface RouteMatch {
  readonly pathname: string;
  readonly params: Partial<Record<string, string>>;
}

export interface ActiveProjectReaders {
  readonly threadProject: (ref: ScopedThreadRef) => ScopedProjectRef | null;
  readonly draftProject: (draftId: DraftId) => ScopedProjectRef | null;
  readonly pageProject: (projectKey: string) => ScopedProjectRef | null;
}

/** The project the route shows. Settings and Usage cover a conversation but are not in its project. */
function resolveActiveProjectRef(
  matches: ReadonlyArray<RouteMatch>,
  read: ActiveProjectReaders,
): ScopedProjectRef | null {
  if (matches.some((match) => isAppModalPage(match.pathname))) return null;
  const params = matches.at(-1)?.params ?? {};
  const target = resolveThreadRouteTarget(params);
  if (target?.kind === "server") return read.threadProject(target.threadRef);
  if (target?.kind === "draft") return read.draftProject(target.draftId);
  return params.projectKey ? read.pageProject(projectKeyFromPath(params.projectKey)) : null;
}

function readThreadProject(ref: ScopedThreadRef): ScopedProjectRef | null {
  // A conversation started from a draft can show before its shell arrives.
  const thread =
    appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref)) ??
    useComposerDraftStore.getState().getDraftThread(ref);
  return thread ? scopeProjectRef(thread.environmentId, thread.projectId) : null;
}

function readDraftProject(draftId: DraftId): ScopedProjectRef | null {
  const draft = useComposerDraftStore.getState().getDraftSession(draftId);
  return draft ? scopeProjectRef(draft.environmentId, draft.projectId) : null;
}

function readPageProject(projectKey: string): ScopedProjectRef | null {
  const settings = selectProjectGroupingSettings(getClientSettings());
  const groups = buildSidebarProjectSnapshots({
    projects: appAtomRegistry.get(environmentProjects.projectsAtom),
    groupScratchProjects: true,
    settings,
    primaryEnvironmentId: appAtomRegistry.get(primaryEnvironmentIdAtom),
    resolveEnvironmentLabel: () => null,
  });
  const key = resolveSidebarProjectScopeKey({ groups, key: projectKey, settings });
  const group = groups.find((candidate) => candidate.projectKey === key);
  // No project gathers unrelated folders, so no one folder's settings speak for the page.
  return group && !group.isScratch ? scopeProjectRef(group.environmentId, group.id) : null;
}

/**
 * Keeps `activeProjectRefAtom` on the project the route shows. A conversation's shell can arrive
 * after its route, and a project page's group follows the project list, so both are watched.
 */
export function startActiveProjectTracking(router: AnyRouter): () => void {
  let watchedThreadKey: string | null = null;
  let unwatchThread = () => {};
  const watchThread = (ref: ScopedThreadRef | null) => {
    const key = ref && scopedThreadKey(ref);
    if (key === watchedThreadKey) return;
    unwatchThread();
    watchedThreadKey = key;
    unwatchThread =
      ref === null
        ? () => {}
        : subscribeAtomChanges(environmentThreadShells.quietThreadShellAtom(ref), update);
  };
  const update = () => {
    let shownThread: ScopedThreadRef | null = null;
    const next = resolveActiveProjectRef(router.state.matches, {
      threadProject: (ref) => {
        shownThread = ref;
        return readThreadProject(ref);
      },
      draftProject: readDraftProject,
      pageProject: readPageProject,
    });
    watchThread(shownThread);
    const current = appAtomRegistry.get(activeProjectRefAtom);
    if (current?.environmentId !== next?.environmentId || current?.projectId !== next?.projectId) {
      appAtomRegistry.set(activeProjectRefAtom, next);
    }
  };
  const stops = [
    router.subscribe("onResolved", update),
    // Keystrokes rewrite the store too; only draft conversations carry a project.
    useComposerDraftStore.subscribe((state, previous) => {
      if (state.draftThreadsByThreadKey !== previous.draftThreadsByThreadKey) update();
    }),
    subscribeAtomChanges(environmentProjects.projectsAtom, update),
    subscribeAtomChanges(primaryEnvironmentIdAtom, update),
    subscribeClientSettings(update),
  ];
  update();
  return () => {
    for (const stop of stops) stop();
    watchThread(null);
  };
}
