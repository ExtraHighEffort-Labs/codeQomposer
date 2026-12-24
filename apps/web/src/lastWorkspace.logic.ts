import type {
  ConnectionAttemptError,
  SupervisorConnectionPhase,
} from "@t3tools/client-runtime/connection";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentShellStatus } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  isListedThreadLineage,
  ProjectId,
  type OrchestrationV2ThreadShell,
  type ScopedProjectRef,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { DraftId } from "./composerDraftStore";
import { sortScopedProjectsForSidebar } from "./components/Sidebar.logic";

export const REOPEN_LAST_WORKSPACE_STORAGE_KEY = "t3code:reopen-last-workspace:v1";
export const LAST_WORKSPACE_STORAGE_KEY = "t3code:last-workspace:v1";
export const MAX_RECENT_WORKSPACES = 12;
export const REMOTE_STARTUP_WAIT_MS = 1_500;

const NonBlankDraftId = DraftId.check(
  Schema.makeFilter((value: string) => value.trim().length > 0, {
    expected: "a non-blank draft id",
  }),
);

export const LastThreadWorkspaceTarget = Schema.Struct({
  kind: Schema.Literal("thread"),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: Schema.optionalKey(ProjectId),
});
export type LastThreadWorkspaceTarget = typeof LastThreadWorkspaceTarget.Type;

export const LastDraftWorkspaceTarget = Schema.Struct({
  kind: Schema.Literal("draft"),
  environmentId: EnvironmentId,
  projectId: ProjectId,
  draftId: NonBlankDraftId,
  threadId: Schema.optionalKey(ThreadId),
});
export type LastDraftWorkspaceTarget = typeof LastDraftWorkspaceTarget.Type;

export const LastProjectWorkspaceTarget = Schema.Struct({
  kind: Schema.Literal("project"),
  environmentId: EnvironmentId,
  projectId: ProjectId,
});
export type LastProjectWorkspaceTarget = typeof LastProjectWorkspaceTarget.Type;

export const LastWorkspaceTarget = Schema.Union([
  LastThreadWorkspaceTarget,
  LastDraftWorkspaceTarget,
  LastProjectWorkspaceTarget,
]);
export type LastWorkspaceTarget = typeof LastWorkspaceTarget.Type;

/** Persists opaque identifiers only; no titles, prompts, filesystem paths, URLs or secrets. */
export const PersistedLastWorkspaceState = Schema.Struct({
  version: Schema.Literal(1),
  entries: Schema.Array(LastWorkspaceTarget),
});
export type PersistedLastWorkspaceState = typeof PersistedLastWorkspaceState.Type;

export type StartupEnvironmentAvailability = "ready" | "pending" | "unavailable";

export interface StartupEnvironmentStatus {
  readonly environmentId: EnvironmentId;
  readonly isPrimary: boolean;
  readonly enabled: boolean;
  readonly supported: boolean;
  readonly connectionPhase: SupervisorConnectionPhase;
  readonly connectionAttempt: number;
  readonly connectionLastFailureReason: ConnectionAttemptError["reason"] | null;
  readonly shellStatus: EnvironmentShellStatus;
  readonly hasSnapshot: boolean;
  readonly readDenied: boolean;
  readonly operateDenied: boolean;
}

export interface StartupProjectSummary {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt?: string | null | undefined;
}

export interface StartupThreadSummary {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly lineage: OrchestrationV2ThreadShell["lineage"];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastVisitedAt?: string | DateTime.Utc | null | undefined;
  readonly latestUserAuthoredMessageAt?: string | DateTime.Utc | null | undefined;
  readonly latestUserMessageAt?: string | DateTime.Utc | null | undefined;
  readonly archivedAt: string | DateTime.Utc | null;
  readonly deletedAt: string | DateTime.Utc | null;
}

export interface StartupDraftSession {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly createdAt?: string | undefined;
  readonly promotedTo?: ScopedThreadRef | null | undefined;
}

export interface OffShellThreadProbeState {
  readonly ref: ScopedThreadRef;
  readonly state: "pending" | "ready" | "unusable";
}

export function deriveOffShellProbeState(input: {
  readonly environmentId: EnvironmentId;
  readonly status: "empty" | "cached" | "synchronizing" | "live" | "deleted";
  readonly hasError: boolean;
  readonly thread: {
    readonly projectId: ProjectId;
    readonly deletedAt: unknown;
    readonly archivedAt: unknown;
  } | null;
  readonly projects: ReadonlyArray<StartupProjectSummary>;
}): OffShellThreadProbeState["state"] {
  if (input.status === "deleted" || input.hasError) {
    return "unusable";
  }
  if (input.status !== "live") {
    return "pending";
  }
  if (input.thread === null || input.thread.deletedAt != null || input.thread.archivedAt != null) {
    return "unusable";
  }
  const projectActive = input.projects.some(
    (project) =>
      project.environmentId === input.environmentId &&
      project.id === input.thread!.projectId &&
      project.archivedAt == null,
  );
  return projectActive ? "ready" : "unusable";
}

export interface ResolveStartupWorkspaceInput {
  readonly enabled: boolean;
  readonly eligible: boolean;
  readonly catalogReady: boolean;
  readonly expectsPrimary: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environments: ReadonlyMap<EnvironmentId, StartupEnvironmentStatus>;
  readonly saved: PersistedLastWorkspaceState | null;
  readonly projects: ReadonlyArray<StartupProjectSummary>;
  readonly threads: ReadonlyArray<StartupThreadSummary>;
  readonly hiddenThreadKeys: ReadonlySet<string>;
  readonly archivedThreadKeys: ReadonlySet<string>;
  readonly hidingAnywhere: boolean;
  readonly draftSessions: Readonly<Record<string, StartupDraftSession>>;
  readonly draftHasUserContent: (draftId: string) => boolean;
  readonly olderSettledByEnvironment: ReadonlyMap<EnvironmentId, ReadonlySet<ProjectId>>;
  readonly remoteGraceExpired: boolean;
  readonly offShellProbe: OffShellThreadProbeState | null;
}

export type StartupWorkspaceDecision =
  | { readonly kind: "wait"; readonly waitForRemote: boolean }
  | { readonly kind: "probe-thread"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "navigate-thread"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "navigate-draft"; readonly draftId: DraftId }
  | { readonly kind: "navigate-project"; readonly projectRef: ScopedProjectRef }
  | { readonly kind: "fallback-project-draft"; readonly projectRef: ScopedProjectRef }
  | { readonly kind: "fallback-home" }
  | { readonly kind: "unavailable" };

export type StartupWorkspaceGateState = "uninitialized" | "eligible" | "consumed";

export function isInitialStartupRouteEligible(location: {
  readonly pathname: string;
  readonly searchStr?: string | undefined;
  readonly hash?: string | undefined;
}): boolean {
  const normalizedPath = location.pathname === "" ? "/" : location.pathname;
  if (normalizedPath !== "/") return false;
  if (location.hash !== undefined && location.hash !== "") return false;
  if (location.searchStr) {
    const params = new URLSearchParams(location.searchStr);
    if (params.get("standard") === "true") return false;
  }
  return true;
}

export function transitionStartupWorkspaceGate(
  state: StartupWorkspaceGateState,
  event:
    | {
        readonly type: "initial-route";
        readonly location: {
          readonly pathname: string;
          readonly searchStr?: string | undefined;
          readonly hash?: string | undefined;
        };
      }
    | { readonly type: "bypass" }
    | { readonly type: "consume" },
): StartupWorkspaceGateState {
  if (event.type === "bypass" || event.type === "consume") {
    return "consumed";
  }
  if (state !== "uninitialized") {
    return state;
  }
  return isInitialStartupRouteEligible(event.location) ? "eligible" : "consumed";
}

export function sameLastWorkspaceTarget(
  left: LastWorkspaceTarget | null | undefined,
  right: LastWorkspaceTarget | null | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind || left.environmentId !== right.environmentId) {
    return false;
  }
  switch (left.kind) {
    case "thread":
      return (
        right.kind === "thread" &&
        left.threadId === right.threadId &&
        left.projectId === right.projectId
      );
    case "draft":
      return (
        right.kind === "draft" &&
        left.draftId === right.draftId &&
        left.projectId === right.projectId &&
        left.threadId === right.threadId
      );
    case "project":
      return right.kind === "project" && left.projectId === right.projectId;
  }
}

export function normalizePersistedLastWorkspaceState(
  state: PersistedLastWorkspaceState,
): PersistedLastWorkspaceState | null {
  const seen = new Set<EnvironmentId>();
  const entries: LastWorkspaceTarget[] = [];
  for (const entry of state.entries) {
    if (seen.has(entry.environmentId)) continue;
    seen.add(entry.environmentId);
    entries.push(entry);
    if (entries.length >= MAX_RECENT_WORKSPACES) break;
  }
  return entries.length === 0 ? null : { version: 1, entries };
}

export function recordLastWorkspaceEntry(
  current: PersistedLastWorkspaceState | null,
  target: LastWorkspaceTarget,
): PersistedLastWorkspaceState {
  const existing = current?.entries ?? [];
  if (existing.length > 0 && sameLastWorkspaceTarget(existing[0], target)) {
    return current!;
  }
  const rest = existing
    .filter((entry) => entry.environmentId !== target.environmentId)
    .slice(0, MAX_RECENT_WORKSPACES - 1);
  return {
    version: 1,
    entries: [target, ...rest],
  };
}

function timestampToMs(value: string | DateTime.Utc | null | undefined): number {
  if (value == null) return Number.NEGATIVE_INFINITY;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  }
  const ms = DateTime.toEpochMillis(value);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

type ProjectActivity = Pick<
  StartupThreadSummary,
  | "environmentId"
  | "projectId"
  | "createdAt"
  | "updatedAt"
  | "archivedAt"
  | "latestUserAuthoredMessageAt"
  | "latestUserMessageAt"
>;

function projectActivity(threads: readonly ProjectActivity[]) {
  const iso = (value: string | DateTime.Utc | null | undefined) =>
    value == null ? null : typeof value === "string" ? value : DateTime.formatIso(value);
  return threads.map((thread) => ({
    ...thread,
    archivedAt: iso(thread.archivedAt),
    latestUserAuthoredMessageAt: iso(thread.latestUserAuthoredMessageAt),
    latestUserMessageAt: iso(thread.latestUserMessageAt),
  }));
}

function threadRecencyMs(thread: StartupThreadSummary): number {
  let best = Number.NEGATIVE_INFINITY;
  for (const candidate of [
    thread.lastVisitedAt,
    thread.latestUserAuthoredMessageAt,
    thread.latestUserMessageAt,
    thread.updatedAt,
  ]) {
    const ms = timestampToMs(candidate);
    if (ms > best) best = ms;
  }
  return best;
}

function isEnvironmentReady(env: StartupEnvironmentStatus): boolean {
  return (
    env.enabled &&
    env.supported &&
    !env.readDenied &&
    env.connectionPhase === "connected" &&
    env.shellStatus === "live" &&
    env.hasSnapshot
  );
}

function classifyStartupEnvironment(
  environmentId: EnvironmentId,
  input: Pick<
    ResolveStartupWorkspaceInput,
    | "catalogReady"
    | "expectsPrimary"
    | "primaryEnvironmentId"
    | "environments"
    | "remoteGraceExpired"
  >,
  hasReadyAlternative: boolean,
): StartupEnvironmentAvailability {
  if (!input.catalogReady) {
    return "pending";
  }
  const env = input.environments.get(environmentId);
  if (!env) {
    if (input.expectsPrimary && input.primaryEnvironmentId === null) {
      return "pending";
    }
    return "unavailable";
  }
  if (!env.enabled || !env.supported || env.readDenied) {
    return "unavailable";
  }
  if (
    env.connectionPhase === "blocked" ||
    env.connectionPhase === "offline" ||
    env.connectionLastFailureReason === "approval-pending"
  ) {
    return "unavailable";
  }
  if (isEnvironmentReady(env)) {
    return "ready";
  }
  if (!env.isPrimary) {
    if (env.connectionPhase === "backoff") {
      return "unavailable";
    }
    if (input.remoteGraceExpired && hasReadyAlternative) {
      return "unavailable";
    }
    return "pending";
  }
  if (env.connectionPhase === "backoff" && env.connectionAttempt > 2) {
    return "unavailable";
  }
  return "pending";
}

function activeProjectsForEnvironment(
  projects: ReadonlyArray<StartupProjectSummary>,
  environmentId: EnvironmentId,
): StartupProjectSummary[] {
  return projects.filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
}

function activeProjectIdsForEnvironment(
  projects: ReadonlyArray<StartupProjectSummary>,
  environmentId: EnvironmentId,
): Set<ProjectId> {
  return new Set(activeProjectsForEnvironment(projects, environmentId).map((p) => p.id));
}

function isUsableListedThread(
  thread: StartupThreadSummary,
  activeProjectIds: ReadonlySet<ProjectId>,
  hiddenThreadKeys: ReadonlySet<string>,
  archivedThreadKeys: ReadonlySet<string>,
): boolean {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return false;
  if (!isListedThreadLineage(thread.lineage)) return false;
  if (!activeProjectIds.has(thread.projectId)) return false;
  const key = threadKey(scopeThreadRef(thread.environmentId, thread.id));
  return !hiddenThreadKeys.has(key) && !archivedThreadKeys.has(key);
}

function findMostRecentThread(
  input: ResolveStartupWorkspaceInput,
  environmentId: EnvironmentId,
  projectId?: ProjectId,
): StartupThreadSummary | null {
  const activeProjectIds = activeProjectIdsForEnvironment(input.projects, environmentId);
  if (projectId !== undefined && !activeProjectIds.has(projectId)) return null;
  let best: StartupThreadSummary | null = null;
  let bestRecency = Number.NEGATIVE_INFINITY;
  for (const thread of input.threads) {
    if (thread.environmentId !== environmentId) continue;
    if (projectId !== undefined && thread.projectId !== projectId) continue;
    if (
      !isUsableListedThread(
        thread,
        activeProjectIds,
        input.hiddenThreadKeys,
        input.archivedThreadKeys,
      )
    ) {
      continue;
    }
    const recency = threadRecencyMs(thread);
    if (
      best === null ||
      recency > bestRecency ||
      (recency === bestRecency && thread.id.localeCompare(best.id) < 0)
    ) {
      best = thread;
      bestRecency = recency;
    }
  }
  return best;
}

function findMostRecentUnsentDraft(
  input: ResolveStartupWorkspaceInput,
  environmentId: EnvironmentId,
  projectId?: ProjectId,
): DraftId | null {
  const activeProjectIds = activeProjectIdsForEnvironment(input.projects, environmentId);
  if (projectId !== undefined && !activeProjectIds.has(projectId)) return null;
  const candidates = Object.entries(input.draftSessions)
    .filter(([draftId, session]) => {
      if (session.environmentId !== environmentId) return false;
      if (projectId !== undefined && session.projectId !== projectId) return false;
      if (session.promotedTo != null) return false;
      if (!activeProjectIds.has(session.projectId)) return false;
      if (!input.draftHasUserContent(draftId)) return false;
      const key = threadKey(scopeThreadRef(session.environmentId, session.threadId));
      return !input.hiddenThreadKeys.has(key) && !input.archivedThreadKeys.has(key);
    })
    .toSorted(([leftId, left], [rightId, right]) => {
      const timeCmp = (right.createdAt ?? "").localeCompare(left.createdAt ?? "");
      return timeCmp !== 0 ? timeCmp : leftId.localeCompare(rightId);
    });
  const top = candidates[0];
  return top ? DraftId.make(top[0]) : null;
}

function resolveProjectFallback(
  input: ResolveStartupWorkspaceInput,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): StartupWorkspaceDecision | null {
  const env = input.environments.get(environmentId);
  if (!env || !isEnvironmentReady(env)) return null;
  const activeProjectIds = activeProjectIdsForEnvironment(input.projects, environmentId);
  if (!activeProjectIds.has(projectId)) return null;

  const recentThread = findMostRecentThread(input, environmentId, projectId);
  if (recentThread !== null) {
    return {
      kind: "navigate-thread",
      threadRef: scopeThreadRef(recentThread.environmentId, recentThread.id),
    };
  }
  const recentDraft = findMostRecentUnsentDraft(input, environmentId, projectId);
  if (recentDraft !== null) {
    return { kind: "navigate-draft", draftId: recentDraft };
  }
  const projectRef = scopeProjectRef(environmentId, projectId);
  return env.operateDenied
    ? { kind: "navigate-project", projectRef }
    : { kind: "fallback-project-draft", projectRef };
}

function resolveEnvironmentFallback(
  input: ResolveStartupWorkspaceInput,
  environmentId: EnvironmentId,
): StartupWorkspaceDecision | null {
  const env = input.environments.get(environmentId);
  if (!env || !isEnvironmentReady(env)) return null;

  const recentThread = findMostRecentThread(input, environmentId);
  if (recentThread !== null) {
    return {
      kind: "navigate-thread",
      threadRef: scopeThreadRef(recentThread.environmentId, recentThread.id),
    };
  }
  const recentDraft = findMostRecentUnsentDraft(input, environmentId);
  if (recentDraft !== null) {
    return { kind: "navigate-draft", draftId: recentDraft };
  }
  const activeProjects = activeProjectsForEnvironment(input.projects, environmentId);
  const envThreads = input.threads.filter((thread) => thread.environmentId === environmentId);
  const mostRecentProject =
    sortScopedProjectsForSidebar(activeProjects, projectActivity(envThreads), "updated_at")[0] ??
    null;
  if (mostRecentProject === null) return null;
  const projectRef = scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id);
  return env.operateDenied
    ? { kind: "navigate-project", projectRef }
    : { kind: "fallback-project-draft", projectRef };
}

function resolveValidatedTarget(
  target: LastWorkspaceTarget,
  input: ResolveStartupWorkspaceInput,
  hasReadyAlternative: boolean,
): StartupWorkspaceDecision | null {
  const availability = classifyStartupEnvironment(target.environmentId, input, hasReadyAlternative);
  if (availability === "pending") {
    return {
      kind: "wait",
      waitForRemote: target.environmentId !== input.primaryEnvironmentId,
    };
  }
  if (availability === "unavailable") {
    return null;
  }

  const env = input.environments.get(target.environmentId)!;
  const activeProjectIds = activeProjectIdsForEnvironment(input.projects, target.environmentId);

  switch (target.kind) {
    case "thread": {
      const ref = scopeThreadRef(target.environmentId, target.threadId);
      const key = threadKey(ref);
      if (input.hiddenThreadKeys.has(key) || input.archivedThreadKeys.has(key)) {
        return null;
      }
      const listed = input.threads.find(
        (thread) => thread.environmentId === target.environmentId && thread.id === target.threadId,
      );
      if (listed !== undefined) {
        if (
          listed.deletedAt === null &&
          listed.archivedAt === null &&
          activeProjectIds.has(listed.projectId)
        ) {
          return { kind: "navigate-thread", threadRef: ref };
        }
        return null;
      }
      const olderSettledProjects = input.olderSettledByEnvironment.get(target.environmentId);
      const couldBeOlderSettled =
        !input.hidingAnywhere &&
        olderSettledProjects !== undefined &&
        (target.projectId !== undefined
          ? activeProjectIds.has(target.projectId) && olderSettledProjects.has(target.projectId)
          : [...olderSettledProjects].some((projectId) => activeProjectIds.has(projectId)));
      if (!couldBeOlderSettled) {
        return null;
      }
      if (
        input.offShellProbe !== null &&
        input.offShellProbe.ref.environmentId === ref.environmentId &&
        input.offShellProbe.ref.threadId === ref.threadId
      ) {
        if (input.offShellProbe.state === "ready") {
          return { kind: "navigate-thread", threadRef: ref };
        }
        if (input.offShellProbe.state === "unusable") {
          return null;
        }
      }
      return { kind: "probe-thread", threadRef: ref };
    }
    case "draft": {
      const session = input.draftSessions[target.draftId];
      if (session?.promotedTo != null) {
        return resolveValidatedTarget(
          {
            kind: "thread",
            environmentId: session.promotedTo.environmentId,
            threadId: session.promotedTo.threadId,
            projectId: session.projectId,
          },
          input,
          hasReadyAlternative,
        );
      }
      if (session === undefined) {
        if (target.threadId !== undefined) {
          return resolveValidatedTarget(
            {
              kind: "thread",
              environmentId: target.environmentId,
              threadId: target.threadId,
              projectId: target.projectId,
            },
            input,
            hasReadyAlternative,
          );
        }
        return null;
      }
      if (
        session.environmentId !== target.environmentId ||
        !activeProjectIds.has(session.projectId)
      ) {
        return null;
      }
      const draftThreadKey = threadKey(scopeThreadRef(session.environmentId, session.threadId));
      if (
        input.hiddenThreadKeys.has(draftThreadKey) ||
        input.archivedThreadKeys.has(draftThreadKey)
      ) {
        return null;
      }
      // If the server already materialized this draft's thread, open the server thread directly.
      const existingServerThread = input.threads.find(
        (thread) =>
          thread.environmentId === session.environmentId && thread.id === session.threadId,
      );
      if (existingServerThread !== undefined) {
        return existingServerThread.deletedAt === null && existingServerThread.archivedAt === null
          ? {
              kind: "navigate-thread",
              threadRef: scopeThreadRef(session.environmentId, session.threadId),
            }
          : null;
      }
      if (env.operateDenied && !input.draftHasUserContent(target.draftId)) {
        return null;
      }
      return { kind: "navigate-draft", draftId: target.draftId };
    }
    case "project": {
      if (!activeProjectIds.has(target.projectId)) {
        return null;
      }
      return {
        kind: "navigate-project",
        projectRef: scopeProjectRef(target.environmentId, target.projectId),
      };
    }
  }
}

export function resolveStartupWorkspace(
  input: ResolveStartupWorkspaceInput,
): StartupWorkspaceDecision {
  if (!input.enabled || !input.eligible) {
    return { kind: "fallback-home" };
  }
  if (!input.catalogReady) {
    return { kind: "wait", waitForRemote: false };
  }
  if (input.expectsPrimary && input.primaryEnvironmentId === null) {
    return { kind: "wait", waitForRemote: false };
  }

  const readyEnvironmentIds = new Set<EnvironmentId>();
  for (const [environmentId, env] of input.environments) {
    if (isEnvironmentReady(env)) {
      readyEnvironmentIds.add(environmentId);
    }
  }
  const hasReadyOtherThan = (environmentId: EnvironmentId) => {
    for (const readyId of readyEnvironmentIds) {
      if (readyId !== environmentId) return true;
    }
    return false;
  };

  const savedEntries = input.saved?.entries ?? [];
  const primarySaved = savedEntries[0] ?? null;

  // 1. Validate the user's most recent workspace target.
  if (primarySaved !== null) {
    const resolved = resolveValidatedTarget(
      primarySaved,
      input,
      hasReadyOtherThan(primarySaved.environmentId),
    );
    if (resolved !== null) {
      return resolved;
    }

    // 2. Tier 1: Same project on the same ready environment (e.g. deleted last thread).
    const sameProjectId = primarySaved.projectId;
    if (sameProjectId !== undefined && readyEnvironmentIds.has(primarySaved.environmentId)) {
      const sameProjectFallback = resolveProjectFallback(
        input,
        primarySaved.environmentId,
        sameProjectId,
      );
      if (sameProjectFallback !== null) {
        return sameProjectFallback;
      }
    }
  }

  // 3. Tier 2 & 3: Safe local fallback on the primary environment.
  if (input.primaryEnvironmentId !== null) {
    const primaryAvailability = classifyStartupEnvironment(
      input.primaryEnvironmentId,
      input,
      hasReadyOtherThan(input.primaryEnvironmentId),
    );
    if (primaryAvailability === "pending") {
      return { kind: "wait", waitForRemote: false };
    }
    if (primaryAvailability === "ready") {
      const savedLocal = savedEntries.find(
        (entry) => entry.environmentId === input.primaryEnvironmentId,
      );
      if (savedLocal && !sameLastWorkspaceTarget(savedLocal, primarySaved)) {
        const resolvedLocal = resolveValidatedTarget(
          savedLocal,
          input,
          hasReadyOtherThan(savedLocal.environmentId),
        );
        if (resolvedLocal !== null) {
          return resolvedLocal;
        }
        if (savedLocal.projectId !== undefined) {
          const localProjectFallback = resolveProjectFallback(
            input,
            input.primaryEnvironmentId,
            savedLocal.projectId,
          );
          if (localProjectFallback !== null) {
            return localProjectFallback;
          }
        }
      }
      const localFallback = resolveEnvironmentFallback(input, input.primaryEnvironmentId);
      if (localFallback !== null) {
        return localFallback;
      }
    }
  }

  // 4. Tier 4: Any other ready environment (saved MRU entries first, then recency).
  for (const entry of savedEntries) {
    if (
      sameLastWorkspaceTarget(entry, primarySaved) ||
      entry.environmentId === input.primaryEnvironmentId
    ) {
      continue;
    }
    if (!readyEnvironmentIds.has(entry.environmentId)) continue;
    const resolved = resolveValidatedTarget(entry, input, hasReadyOtherThan(entry.environmentId));
    if (resolved !== null) {
      return resolved;
    }
    if (entry.projectId !== undefined) {
      const projectFallback = resolveProjectFallback(input, entry.environmentId, entry.projectId);
      if (projectFallback !== null) {
        return projectFallback;
      }
    }
  }

  const otherReadyIds = [...readyEnvironmentIds].filter(
    (environmentId) => environmentId !== input.primaryEnvironmentId,
  );
  if (otherReadyIds.length > 0) {
    const otherReadySet = new Set(otherReadyIds);
    const activeProjectKeys = new Set(
      input.projects
        .filter((project) => project.archivedAt == null && otherReadySet.has(project.environmentId))
        .map((project) => `${project.environmentId}\0${project.id}`),
    );
    let bestThread: StartupThreadSummary | null = null;
    let bestRecency = Number.NEGATIVE_INFINITY;
    for (const thread of input.threads) {
      if (!otherReadySet.has(thread.environmentId)) continue;
      if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
      if (!isListedThreadLineage(thread.lineage)) continue;
      if (!activeProjectKeys.has(`${thread.environmentId}\0${thread.projectId}`)) continue;
      const key = threadKey(scopeThreadRef(thread.environmentId, thread.id));
      if (input.hiddenThreadKeys.has(key) || input.archivedThreadKeys.has(key)) continue;
      const recency = threadRecencyMs(thread);
      if (
        bestThread === null ||
        recency > bestRecency ||
        (recency === bestRecency && thread.id.localeCompare(bestThread.id) < 0)
      ) {
        bestThread = thread;
        bestRecency = recency;
      }
    }
    if (bestThread !== null) {
      return {
        kind: "navigate-thread",
        threadRef: scopeThreadRef(bestThread.environmentId, bestThread.id),
      };
    }

    for (const envId of otherReadyIds) {
      const envFallback = resolveEnvironmentFallback(input, envId);
      if (envFallback !== null) {
        return envFallback;
      }
    }
  }

  // 5. If no ready environment has work yet, wait while any environment is still connecting.
  let anyPending = false;
  let onlyPendingRemote = true;
  for (const environmentId of input.environments.keys()) {
    const availability = classifyStartupEnvironment(
      environmentId,
      input,
      hasReadyOtherThan(environmentId),
    );
    if (availability === "pending") {
      anyPending = true;
      if (environmentId === input.primaryEnvironmentId) {
        onlyPendingRemote = false;
      }
    }
  }
  if (anyPending) {
    return { kind: "wait", waitForRemote: onlyPendingRemote };
  }

  // 6. All environments settled with no usable workspace.
  if (input.environments.size > 0 && readyEnvironmentIds.size === 0) {
    return { kind: "unavailable" };
  }
  return { kind: "fallback-home" };
}

export function areAllEnvironmentsUnavailable(
  environments: ReadonlyMap<EnvironmentId, StartupEnvironmentStatus>,
): boolean {
  if (environments.size === 0) return false;
  for (const env of environments.values()) {
    if (isEnvironmentReady(env)) return false;
    if (
      env.enabled &&
      env.supported &&
      !env.readDenied &&
      env.connectionPhase !== "blocked" &&
      env.connectionPhase !== "offline" &&
      env.connectionLastFailureReason !== "approval-pending" &&
      (env.isPrimary
        ? !(env.connectionPhase === "backoff" && env.connectionAttempt > 2)
        : env.connectionPhase !== "backoff")
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Selects a reachable project for normal Home landing (opt-out or in-session `/`), avoiding
 * cached projects on offline, blocked, or permission-denied remote environments.
 */
export function selectReachableHomeProject<TProject extends StartupProjectSummary>(input: {
  readonly projects: ReadonlyArray<TProject>;
  readonly threads: readonly ProjectActivity[];
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environments: ReadonlyMap<EnvironmentId, StartupEnvironmentStatus>;
}): TProject | null {
  const activeProjects = input.projects.filter((project) => project.archivedAt == null);
  if (activeProjects.length === 0) return null;

  const usableEnvironments = (env: StartupEnvironmentStatus | undefined): boolean => {
    if (!env || env.operateDenied) return false;
    if (isEnvironmentReady(env)) return true;
    // The primary's cached projects stay usable while it connects.
    return (
      env.isPrimary &&
      env.enabled &&
      env.supported &&
      !env.readDenied &&
      env.hasSnapshot &&
      (env.connectionPhase === "available" || env.connectionPhase === "connecting")
    );
  };

  const readyOperable = activeProjects.filter((project) =>
    usableEnvironments(input.environments.get(project.environmentId)),
  );
  if (readyOperable.length > 0) {
    return (
      sortScopedProjectsForSidebar(
        readyOperable,
        projectActivity(input.threads),
        "updated_at",
      )[0] ?? null
    );
  }

  // Never choose a project from an offline, blocked, or permission-denied environment.
  const nonBlocked = activeProjects.filter((project) => {
    const env = input.environments.get(project.environmentId);
    if (!env) return false;
    if (!env.enabled || !env.supported || env.readDenied || env.operateDenied) return false;
    if (
      env.connectionPhase === "blocked" ||
      env.connectionPhase === "offline" ||
      env.connectionLastFailureReason === "approval-pending"
    ) {
      return false;
    }
    if (!env.isPrimary && env.connectionPhase === "backoff") return false;
    return true;
  });
  return (
    sortScopedProjectsForSidebar(nonBlocked, projectActivity(input.threads), "updated_at")[0] ??
    null
  );
}

export interface ExtractRecordableWorkspaceInput {
  readonly pathname: string;
  readonly hash: string;
  readonly isModalPage: boolean;
  readonly environmentUsable: (environmentId: EnvironmentId) => boolean;
  readonly threadTarget:
    | {
        readonly kind: "server";
        readonly ref: ScopedThreadRef;
        readonly shell: {
          readonly projectId: ProjectId;
          readonly deletedAt: unknown;
          readonly archivedAt: unknown;
        } | null;
        readonly hidden: boolean;
        readonly projectActive: boolean;
      }
    | {
        readonly kind: "draft";
        readonly draftId: DraftId;
        readonly session: StartupDraftSession | null;
        readonly promotedTo: ScopedThreadRef | null;
        readonly hasUserContent: boolean;
        readonly hidden: boolean;
        readonly projectActive: boolean;
        readonly promotedProjectId?: ProjectId | undefined;
        readonly promotedHidden?: boolean | undefined;
        readonly promotedActive?: boolean | undefined;
      }
    | {
        readonly kind: "project";
        readonly projectRef: ScopedProjectRef | null;
        readonly projectActive: boolean;
      }
    | null;
}

/** Returns an identifiers-only target to remember, or `null` for non-workspace/unusable views. */
export function extractRecordableWorkspaceTarget(
  input: ExtractRecordableWorkspaceInput,
): LastWorkspaceTarget | null {
  if (input.isModalPage || input.pathname === "/" || input.pathname === "/welcome") {
    return null;
  }
  const target = input.threadTarget;
  if (target === null) {
    return null;
  }
  switch (target.kind) {
    case "server": {
      if (
        !input.environmentUsable(target.ref.environmentId) ||
        target.shell === null ||
        target.shell.deletedAt != null ||
        target.shell.archivedAt != null ||
        target.hidden ||
        !target.projectActive
      ) {
        return null;
      }
      return {
        kind: "thread",
        environmentId: target.ref.environmentId,
        threadId: target.ref.threadId,
        projectId: target.shell.projectId,
      };
    }
    case "draft": {
      const promoted = target.session?.promotedTo ?? target.promotedTo;
      if (promoted != null) {
        if (
          !input.environmentUsable(promoted.environmentId) ||
          target.promotedHidden ||
          target.promotedActive === false
        ) {
          return null;
        }
        const projectId = target.promotedProjectId ?? target.session?.projectId;
        return {
          kind: "thread",
          environmentId: promoted.environmentId,
          threadId: promoted.threadId,
          ...(projectId !== undefined ? { projectId } : {}),
        };
      }
      if (target.session === null) {
        return null;
      }
      // Do not clobber a real workspace with an empty `#home` landing draft.
      if (input.hash === "home" && !target.hasUserContent) {
        return null;
      }
      if (
        !input.environmentUsable(target.session.environmentId) ||
        target.hidden ||
        !target.projectActive
      ) {
        return null;
      }
      return {
        kind: "draft",
        environmentId: target.session.environmentId,
        projectId: target.session.projectId,
        draftId: target.draftId,
        threadId: target.session.threadId,
      };
    }
    case "project": {
      if (
        target.projectRef === null ||
        !target.projectActive ||
        !input.environmentUsable(target.projectRef.environmentId)
      ) {
        return null;
      }
      return {
        kind: "project",
        environmentId: target.projectRef.environmentId,
        projectId: target.projectRef.projectId,
      };
    }
  }
}
