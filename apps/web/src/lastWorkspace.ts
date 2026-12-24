import { AVAILABLE_CONNECTION_STATE } from "@t3tools/client-runtime/connection";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ProjectId,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";

import { isAppModalPage } from "./components/sidebar/mainAppLocation";
import {
  composerDraftHasUserContent,
  type DraftId,
  useComposerDraftStore,
} from "./composerDraftStore";
import { environmentCatalog } from "./connection/catalog";
import {
  readLocalStorageValue,
  removeLocalStorageItem,
  subscribeLocalStorageKey,
  useLocalStorage,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";
import {
  extractRecordableWorkspaceTarget,
  LAST_WORKSPACE_STORAGE_KEY,
  type LastWorkspaceTarget,
  normalizePersistedLastWorkspaceState,
  PersistedLastWorkspaceState,
  recordLastWorkspaceEntry,
  REOPEN_LAST_WORKSPACE_STORAGE_KEY,
  sameLastWorkspaceTarget,
  type StartupEnvironmentStatus,
  type StartupWorkspaceGateState,
  transitionStartupWorkspaceGate,
} from "./lastWorkspace.logic";
import { appAtomRegistry, subscribeAtomChanges } from "./rpc/atomRegistry";
import { activeProjectRefAtom } from "./state/activeProject";
import { primaryEnvironmentIdAtom } from "./state/primaryEnvironment";
import { environmentProjects } from "./state/projects";
import { environmentSession } from "./state/session";
import { environmentShell } from "./state/shell";
import { environmentThreadShells } from "./state/threads";
import { resolveThreadRouteTarget } from "./threadRoutes";

const persistedStateJsonSchema = Schema.fromJsonString(PersistedLastWorkspaceState);
const decodePersistedState = Schema.decodeUnknownOption(persistedStateJsonSchema);
const encodePersistedState = Schema.encodeSync(persistedStateJsonSchema);

let startupWorkspaceGate: StartupWorkspaceGateState = "uninitialized";

export function observeInitialStartupRoute(location: {
  readonly pathname: string;
  readonly searchStr?: string | undefined;
  readonly hash?: string | undefined;
}): void {
  startupWorkspaceGate = transitionStartupWorkspaceGate(startupWorkspaceGate, {
    type: "initial-route",
    location,
  });
}

export function markStartupWorkspaceBypassed(): void {
  startupWorkspaceGate = transitionStartupWorkspaceGate(startupWorkspaceGate, {
    type: "bypass",
  });
}

export function consumeStartupWorkspaceRouting(): void {
  startupWorkspaceGate = transitionStartupWorkspaceGate(startupWorkspaceGate, {
    type: "consume",
  });
}

export function isStartupWorkspaceEligible(): boolean {
  return startupWorkspaceGate === "eligible";
}

export function resetStartupWorkspaceGateForTests(): void {
  startupWorkspaceGate = "uninitialized";
}

export function readReopenLastWorkspacePreference(): boolean {
  return readLocalStorageValue(REOPEN_LAST_WORKSPACE_STORAGE_KEY, true, Schema.Boolean);
}

function clearLastWorkspaceState(): void {
  try {
    removeLocalStorageItem(LAST_WORKSPACE_STORAGE_KEY);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export function writeReopenLastWorkspacePreference(enabled: boolean): void {
  writeLocalStorageValue(REOPEN_LAST_WORKSPACE_STORAGE_KEY, enabled, true, Schema.Boolean);
  if (!enabled) {
    clearLastWorkspaceState();
  }
}

export function useReopenLastWorkspacePreference(): readonly [boolean, (enabled: boolean) => void] {
  const [enabled] = useLocalStorage(REOPEN_LAST_WORKSPACE_STORAGE_KEY, true, Schema.Boolean);
  return [enabled, writeReopenLastWorkspacePreference] as const;
}

/** Reads stored workspace identifiers without overwriting corrupt or unreadable storage. */
export function readLastWorkspaceState(): PersistedLastWorkspaceState | null {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const decoded = decodePersistedState(raw);
  return Option.isSome(decoded) ? normalizePersistedLastWorkspaceState(decoded.value) : null;
}

export function writeLastWorkspaceTarget(target: LastWorkspaceTarget): boolean {
  if (typeof window === "undefined" || !readReopenLastWorkspacePreference()) return false;
  try {
    const raw = window.localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
    const stored = raw === null ? null : decodePersistedState(raw);
    if (stored && Option.isNone(stored)) return false;
    const current = stored && normalizePersistedLastWorkspaceState(stored.value);
    const next = recordLastWorkspaceEntry(current, target);
    if (next === current) return false;
    const encoded = encodePersistedState(next);
    window.localStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, encoded);
    return true;
  } catch {
    return false;
  }
}

export interface StartupWorkspaceRuntimeSnapshot {
  readonly catalogReady: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environments: ReadonlyMap<EnvironmentId, StartupEnvironmentStatus>;
  readonly archivedThreadKeys: ReadonlySet<string>;
  readonly olderSettledByEnvironment: ReadonlyMap<EnvironmentId, ReadonlySet<ProjectId>>;
}

/** Mounted only while the home index route resolves startup routing. */
export const startupWorkspaceInputsAtom = Atom.make((get): StartupWorkspaceRuntimeSnapshot => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const primaryEnvironmentId = get(primaryEnvironmentIdAtom);
  const environments = new Map<EnvironmentId, StartupEnvironmentStatus>();
  const archivedThreadKeys = new Set<string>();
  const olderSettledByEnvironment = new Map<EnvironmentId, ReadonlySet<ProjectId>>();

  for (const [environmentId, entry] of catalog.entries) {
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => AVAILABLE_CONNECTION_STATE,
    );
    const shell = get(environmentShell.stateValueAtom(environmentId));
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const snapshot = Option.getOrNull(shell.snapshot);

    environments.set(environmentId, {
      environmentId,
      isPrimary:
        entry.target._tag === "PrimaryConnectionTarget" || environmentId === primaryEnvironmentId,
      enabled: entry.enabled,
      supported: entry.unsupportedReason === undefined,
      connectionPhase: connection.phase,
      connectionAttempt: connection.attempt,
      connectionLastFailureReason: connection.lastFailure?.reason ?? null,
      shellStatus: shell.status,
      hasSnapshot: snapshot !== null,
      readDenied: sessionDeniesScope(session, AuthOrchestrationReadScope),
      operateDenied: sessionDeniesScope(session, AuthOrchestrationOperateScope),
    });

    if (shell.status === "live" && snapshot !== null) {
      for (const archived of snapshot.archivedThreads) {
        archivedThreadKeys.add(threadKey(scopeThreadRef(environmentId, archived.id)));
      }
      if (snapshot.olderSettled !== undefined) {
        const omittedProjects = new Set<ProjectId>();
        for (const entryCount of snapshot.olderSettled.counts) {
          if (entryCount.count > 0) {
            omittedProjects.add(entryCount.projectId);
          }
        }
        if (omittedProjects.size > 0) {
          olderSettledByEnvironment.set(environmentId, omittedProjects);
        }
      }
    }
  }

  return {
    catalogReady: catalog.isReady,
    primaryEnvironmentId,
    environments,
    archivedThreadKeys,
    olderSettledByEnvironment,
  };
}).pipe(Atom.withLabel("web-startup-workspace-inputs"));

function isEnvironmentUsableForRecording(environmentId: EnvironmentId): boolean {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  const entry = catalog.entries.get(environmentId);
  if (!entry || !entry.enabled || entry.unsupportedReason !== undefined) {
    return false;
  }
  const connection = AsyncResult.getOrElse(
    appAtomRegistry.get(environmentCatalog.stateAtom(environmentId)),
    () => AVAILABLE_CONNECTION_STATE,
  );
  if (connection.phase === "blocked") {
    return false;
  }
  const session = appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId));
  return !sessionDeniesScope(session, AuthOrchestrationReadScope);
}

function isProjectActive(ref: ScopedProjectRef | null): boolean {
  if (ref === null) return false;
  const project = appAtomRegistry.get(environmentProjects.projectAtom(ref));
  return project !== null && project.archivedAt == null;
}

/**
 * Records the user's active valid workspace identifiers as routes settle, without subscribing
 * React components to streaming or typing updates.
 */
function startLastWorkspaceTracking(router: AnyRouter): () => void {
  let lastRecorded: LastWorkspaceTarget | null = readLastWorkspaceState()?.entries[0] ?? null;
  let watchedKey: string | null = null;
  let unwatchEntity = () => {};

  const watchEntity = (key: string | null, subscribe: () => () => void) => {
    if (key === watchedKey) return;
    unwatchEntity();
    watchedKey = key;
    unwatchEntity = key === null ? () => {} : subscribe();
  };

  const evaluate = () => {
    const location = router.state.location;
    const pathname = location.pathname;
    if (pathname !== "/" && pathname !== "/pair") {
      markStartupWorkspaceBypassed();
    }

    const modalPage = isAppModalPage(pathname);
    if (!readReopenLastWorkspacePreference()) {
      lastRecorded = null;
      watchEntity(null, () => () => {});
      return;
    }

    if (modalPage || pathname === "/" || pathname === "/welcome") {
      watchEntity(null, () => () => {});
      return;
    }

    const params = router.state.matches.at(-1)?.params ?? {};
    const routeTarget = resolveThreadRouteTarget(params);

    if (routeTarget?.kind === "server") {
      const ref = routeTarget.threadRef;
      watchEntity(`server:${ref.environmentId}:${ref.threadId}`, () => {
        const stops = [
          subscribeAtomChanges(environmentThreadShells.quietThreadShellAtom(ref), evaluate),
          subscribeAtomChanges(environmentProjects.projectsAtom, evaluate),
          subscribeAtomChanges(environmentThreadShells.hiddenThreadKeysAtom, evaluate),
          subscribeAtomChanges(environmentCatalog.stateAtom(ref.environmentId), evaluate),
          subscribeAtomChanges(environmentSession.sessionStateAtom(ref.environmentId), evaluate),
        ];
        return () => {
          for (const stop of stops) stop();
        };
      });

      const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref));
      const hiddenKeys = appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom);
      const next = extractRecordableWorkspaceTarget({
        pathname,
        hash: location.hash,
        isModalPage: false,
        environmentUsable: isEnvironmentUsableForRecording,
        threadTarget: {
          kind: "server",
          ref,
          shell,
          hidden: hiddenKeys.has(threadKey(ref)),
          projectActive:
            shell !== null && isProjectActive(scopeProjectRef(ref.environmentId, shell.projectId)),
        },
      });
      if (next !== null && !sameLastWorkspaceTarget(lastRecorded, next)) {
        if (writeLastWorkspaceTarget(next)) {
          lastRecorded = next;
        }
      }
      return;
    }

    if (routeTarget?.kind === "draft") {
      const draftId: DraftId = routeTarget.draftId;
      const store = useComposerDraftStore.getState();
      const session = store.getDraftSession(draftId);
      const draftEnvId = session?.environmentId ?? null;
      watchEntity(`draft:${draftId}:${draftEnvId ?? ""}`, () => {
        let prevHasContent = composerDraftHasUserContent(
          useComposerDraftStore.getState().getComposerDraft(draftId),
        );
        const unsubDraft = useComposerDraftStore.subscribe((state, previous) => {
          const nextHasContent = composerDraftHasUserContent(state.draftsByThreadKey[draftId]);
          const sessionChanged =
            state.draftThreadsByThreadKey[draftId] !== previous.draftThreadsByThreadKey[draftId];
          const redirectChanged =
            state.promotedDraftRedirects[draftId] !== previous.promotedDraftRedirects[draftId];
          if (sessionChanged || redirectChanged || nextHasContent !== prevHasContent) {
            prevHasContent = nextHasContent;
            evaluate();
          }
        });
        const stops = [
          unsubDraft,
          subscribeAtomChanges(environmentProjects.projectsAtom, evaluate),
          subscribeAtomChanges(environmentThreadShells.hiddenThreadKeysAtom, evaluate),
          subscribeAtomChanges(environmentCatalog.catalogValueAtom, evaluate),
          ...(draftEnvId !== null
            ? [
                subscribeAtomChanges(environmentCatalog.stateAtom(draftEnvId), evaluate),
                subscribeAtomChanges(environmentSession.sessionStateAtom(draftEnvId), evaluate),
              ]
            : []),
        ];
        return () => {
          for (const stop of stops) stop();
        };
      });

      const promotedTo = session?.promotedTo ?? store.getPromotedDraftRedirect(draftId);
      const hiddenKeys = appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom);
      const promotedShell = promotedTo
        ? appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(promotedTo))
        : null;
      const promotedProjectId = promotedShell?.projectId ?? session?.projectId;
      const next = extractRecordableWorkspaceTarget({
        pathname,
        hash: location.hash,
        isModalPage: false,
        environmentUsable: isEnvironmentUsableForRecording,
        threadTarget: {
          kind: "draft",
          draftId,
          session,
          promotedTo,
          hasUserContent: composerDraftHasUserContent(store.getComposerDraft(draftId)),
          hidden:
            session !== null &&
            hiddenKeys.has(threadKey(scopeThreadRef(session.environmentId, session.threadId))),
          projectActive:
            session !== null &&
            isProjectActive(scopeProjectRef(session.environmentId, session.projectId)),
          ...(promotedProjectId !== undefined ? { promotedProjectId } : {}),
          promotedHidden: promotedTo !== null && hiddenKeys.has(threadKey(promotedTo)),
          promotedActive:
            promotedTo !== null &&
            (promotedShell === null ||
              (promotedShell.deletedAt == null && promotedShell.archivedAt == null)) &&
            (promotedProjectId === undefined ||
              isProjectActive(scopeProjectRef(promotedTo.environmentId, promotedProjectId))),
        },
      });
      if (next !== null && !sameLastWorkspaceTarget(lastRecorded, next)) {
        if (writeLastWorkspaceTarget(next)) {
          lastRecorded = next;
        }
      }
      return;
    }

    if ("projectKey" in params && typeof params.projectKey === "string" && params.projectKey) {
      watchEntity(`project:${params.projectKey}`, () => {
        const stops = [
          subscribeAtomChanges(activeProjectRefAtom, evaluate),
          subscribeAtomChanges(environmentProjects.projectsAtom, evaluate),
          subscribeAtomChanges(environmentCatalog.catalogValueAtom, evaluate),
        ];
        return () => {
          for (const stop of stops) stop();
        };
      });

      const projectRef = appAtomRegistry.get(activeProjectRefAtom);
      const next = extractRecordableWorkspaceTarget({
        pathname,
        hash: location.hash,
        isModalPage: false,
        environmentUsable: isEnvironmentUsableForRecording,
        threadTarget: {
          kind: "project",
          projectRef,
          projectActive: isProjectActive(projectRef),
        },
      });
      if (next !== null && !sameLastWorkspaceTarget(lastRecorded, next)) {
        if (writeLastWorkspaceTarget(next)) {
          lastRecorded = next;
        }
      }
      return;
    }

    watchEntity(null, () => () => {});
  };

  const unsubRouter = router.subscribe("onResolved", evaluate);
  const unsubPref = subscribeLocalStorageKey(REOPEN_LAST_WORKSPACE_STORAGE_KEY, () => {
    if (!readReopenLastWorkspacePreference()) {
      lastRecorded = null;
    }
    evaluate();
  });
  evaluate();

  return () => {
    unsubRouter();
    unsubPref();
    watchEntity(null, () => () => {});
  };
}

export function useLastWorkspaceTracking(): void {
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the last-workspace tracker to router and entity store changes
  useEffect(() => startLastWorkspaceTracking(router), [router]);
}
