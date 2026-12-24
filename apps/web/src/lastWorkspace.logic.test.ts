import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { DraftId } from "./composerDraftStore";
import {
  areAllEnvironmentsUnavailable,
  deriveOffShellProbeState,
  extractRecordableWorkspaceTarget,
  isInitialStartupRouteEligible,
  MAX_RECENT_WORKSPACES,
  normalizePersistedLastWorkspaceState,
  recordLastWorkspaceEntry,
  resolveStartupWorkspace,
  selectReachableHomeProject,
  transitionStartupWorkspaceGate,
  type LastWorkspaceTarget,
  type PersistedLastWorkspaceState,
  type ResolveStartupWorkspaceInput,
  type StartupDraftSession,
  type StartupEnvironmentStatus,
  type StartupProjectSummary,
  type StartupThreadSummary,
} from "./lastWorkspace.logic";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const ENV_BACKUP = EnvironmentId.make("env-backup");

const P_SHARED = ProjectId.make("proj-1");
const P_SECOND = ProjectId.make("proj-2");
const T_SHARED = ThreadId.make("thread-1");
const T_SECOND = ThreadId.make("thread-2");
const D_LOCAL = DraftId.make("draft-local");
const D_REMOTE = DraftId.make("draft-remote");

function makeEnv(
  environmentId: EnvironmentId,
  overrides: Partial<StartupEnvironmentStatus> = {},
): StartupEnvironmentStatus {
  return {
    environmentId,
    isPrimary: environmentId === ENV_LOCAL,
    enabled: true,
    supported: true,
    connectionPhase: "connected",
    connectionAttempt: 1,
    connectionLastFailureReason: null,
    shellStatus: "live",
    hasSnapshot: true,
    readDenied: false,
    operateDenied: false,
    ...overrides,
  };
}

function makeProject(
  environmentId: EnvironmentId,
  id: ProjectId,
  overrides: Partial<StartupProjectSummary> = {},
): StartupProjectSummary {
  return {
    id,
    environmentId,
    title: "Workspace",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    archivedAt: null,
    ...overrides,
  };
}

function makeThread(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  id: ThreadId,
  overrides: Partial<StartupThreadSummary> = {},
): StartupThreadSummary {
  return {
    id,
    environmentId,
    projectId,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    lastVisitedAt: null,
    latestUserAuthoredMessageAt: null,
    latestUserMessageAt: null,
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeResolveInput(
  overrides: Partial<ResolveStartupWorkspaceInput> = {},
): ResolveStartupWorkspaceInput {
  const environments =
    overrides.environments ??
    new Map<EnvironmentId, StartupEnvironmentStatus>([[ENV_LOCAL, makeEnv(ENV_LOCAL)]]);
  return {
    enabled: true,
    eligible: true,
    catalogReady: true,
    expectsPrimary: true,
    primaryEnvironmentId: ENV_LOCAL,
    environments,
    saved: null,
    projects: [makeProject(ENV_LOCAL, P_SHARED)],
    threads: [makeThread(ENV_LOCAL, P_SHARED, T_SHARED)],
    hiddenThreadKeys: new Set(),
    archivedThreadKeys: new Set(),
    hidingAnywhere: false,
    draftSessions: {},
    draftHasUserContent: () => false,
    olderSettledByEnvironment: new Map(),
    remoteGraceExpired: false,
    offShellProbe: null,
    ...overrides,
  };
}

describe("startup route eligibility and gate", () => {
  it("allows bare root startup and never steals explicit deep links or setup routes", () => {
    expect(isInitialStartupRouteEligible({ pathname: "/" })).toBe(true);
    expect(isInitialStartupRouteEligible({ pathname: "/", searchStr: "", hash: "" })).toBe(true);
    expect(isInitialStartupRouteEligible({ pathname: "/", searchStr: "?token=abc" })).toBe(true);

    for (const location of [
      { pathname: "/settings/general" },
      { pathname: "/welcome" },
      { pathname: "/env-local/thread-1" },
      { pathname: "/threads/env-local/thread-1" },
      { pathname: "/draft/draft-1" },
      { pathname: "/projects/repo-a" },
      { pathname: "/new", searchStr: "?prompt=hi" },
      { pathname: "/pair" },
      { pathname: "/guest" },
      { pathname: "/", searchStr: "?standard=true" },
      { pathname: "/", hash: "home" },
    ]) {
      expect(isInitialStartupRouteEligible(location), JSON.stringify(location)).toBe(false);
    }
  });

  it("consumes the one-shot gate on deep link, welcome bypass, or completion", () => {
    expect(
      transitionStartupWorkspaceGate("uninitialized", {
        type: "initial-route",
        location: { pathname: "/settings/general" },
      }),
    ).toBe("consumed");

    const eligible = transitionStartupWorkspaceGate("uninitialized", {
      type: "initial-route",
      location: { pathname: "/" },
    });
    expect(eligible).toBe("eligible");
    expect(transitionStartupWorkspaceGate(eligible, { type: "bypass" })).toBe("consumed");
    expect(transitionStartupWorkspaceGate(eligible, { type: "consume" })).toBe("consumed");
    // Once consumed, a later `/` navigation stays consumed.
    expect(
      transitionStartupWorkspaceGate("consumed", {
        type: "initial-route",
        location: { pathname: "/" },
      }),
    ).toBe("consumed");
  });
});

describe("last workspace entry storage model", () => {
  it("deduplicates by environment in MRU order and bounds stored entries", () => {
    let state: PersistedLastWorkspaceState | null = null;
    for (let index = 0; index < MAX_RECENT_WORKSPACES + 4; index += 1) {
      state = recordLastWorkspaceEntry(state, {
        kind: "thread",
        environmentId: EnvironmentId.make(`env-${index}`),
        threadId: ThreadId.make(`t-${index}`),
        projectId: P_SHARED,
      });
    }
    expect(state?.entries).toHaveLength(MAX_RECENT_WORKSPACES);
    expect(state?.entries[0]?.environmentId).toBe(
      EnvironmentId.make(`env-${MAX_RECENT_WORKSPACES + 3}`),
    );

    // Repeating the same top entry preserves object identity (no redundant write).
    const unchanged = recordLastWorkspaceEntry(state, state!.entries[0]!);
    expect(unchanged).toBe(state);

    // Normalizing duplicate environment entries keeps the first occurrence.
    const dupes: PersistedLastWorkspaceState = {
      version: 1,
      entries: [
        { kind: "thread", environmentId: ENV_LOCAL, threadId: T_SECOND },
        { kind: "thread", environmentId: ENV_LOCAL, threadId: T_SHARED },
      ],
    };
    expect(normalizePersistedLastWorkspaceState(dupes)).toEqual({
      version: 1,
      entries: [{ kind: "thread", environmentId: ENV_LOCAL, threadId: T_SECOND }],
    });
    expect(normalizePersistedLastWorkspaceState({ version: 1, entries: [] })).toBeNull();
  });
});

describe("resolveStartupWorkspace", () => {
  it("respects opt-out and ineligibility without routing", () => {
    const saved: PersistedLastWorkspaceState = {
      version: 1,
      entries: [
        { kind: "thread", environmentId: ENV_LOCAL, threadId: T_SHARED, projectId: P_SHARED },
      ],
    };
    expect(resolveStartupWorkspace(makeResolveInput({ enabled: false, saved }))).toEqual({
      kind: "fallback-home",
    });
    expect(resolveStartupWorkspace(makeResolveInput({ eligible: false, saved }))).toEqual({
      kind: "fallback-home",
    });
  });

  it("restores last valid thread, active draft, promoted draft, and project overview", () => {
    const threadDecision = resolveStartupWorkspace(
      makeResolveInput({
        saved: {
          version: 1,
          entries: [
            { kind: "thread", environmentId: ENV_LOCAL, threadId: T_SECOND, projectId: P_SHARED },
          ],
        },
        threads: [
          makeThread(ENV_LOCAL, P_SHARED, T_SHARED, { updatedAt: "2026-12-15T00:00:00.000Z" }),
          makeThread(ENV_LOCAL, P_SHARED, T_SECOND, { updatedAt: "2026-12-10T00:00:00.000Z" }),
        ],
      }),
    );
    expect(threadDecision).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: T_SECOND },
    });

    const draftSessions: Record<string, StartupDraftSession> = {
      [D_LOCAL]: {
        environmentId: ENV_LOCAL,
        projectId: P_SHARED,
        threadId: ThreadId.make("draft-thread-1"),
      },
    };
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          saved: {
            version: 1,
            entries: [
              {
                kind: "draft",
                environmentId: ENV_LOCAL,
                projectId: P_SHARED,
                draftId: D_LOCAL,
                threadId: ThreadId.make("draft-thread-1"),
              },
            ],
          },
          draftSessions,
          draftHasUserContent: (id) => id === D_LOCAL,
        }),
      ),
    ).toEqual({ kind: "navigate-draft", draftId: D_LOCAL });

    // Promoted draft routes directly to the materialized server thread.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          saved: {
            version: 1,
            entries: [
              {
                kind: "draft",
                environmentId: ENV_LOCAL,
                projectId: P_SHARED,
                draftId: D_LOCAL,
              },
            ],
          },
          draftSessions: {
            [D_LOCAL]: {
              environmentId: ENV_LOCAL,
              projectId: P_SHARED,
              threadId: ThreadId.make("temp"),
              promotedTo: { environmentId: ENV_LOCAL, threadId: T_SHARED },
            },
          },
        }),
      ),
    ).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: T_SHARED },
    });

    // Project overview restores to the remembered active project.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          saved: {
            version: 1,
            entries: [{ kind: "project", environmentId: ENV_LOCAL, projectId: P_SHARED }],
          },
        }),
      ),
    ).toEqual({
      kind: "navigate-project",
      projectRef: { environmentId: ENV_LOCAL, projectId: P_SHARED },
    });
  });

  it("waits for live shell before trusting cached target so deleted threads never flash stale content", () => {
    const decision = resolveStartupWorkspace(
      makeResolveInput({
        environments: new Map([
          [ENV_LOCAL, makeEnv(ENV_LOCAL, { shellStatus: "cached", hasSnapshot: true })],
        ]),
        saved: {
          version: 1,
          entries: [
            { kind: "thread", environmentId: ENV_LOCAL, threadId: T_SHARED, projectId: P_SHARED },
          ],
        },
      }),
    );
    expect(decision).toEqual({ kind: "wait", waitForRemote: false });
  });

  it("falls back safely to the local workspace when the last remote host is offline, in backoff, blocked, or past grace", () => {
    const baseMultiEnv = {
      projects: [
        makeProject(ENV_REMOTE, P_SHARED, { updatedAt: "2026-12-18T00:00:00.000Z" }),
        makeProject(ENV_LOCAL, P_SHARED, { updatedAt: "2026-12-12T00:00:00.000Z" }),
      ],
      // Colliding project and thread IDs across remote and local environments.
      threads: [
        makeThread(ENV_REMOTE, P_SHARED, T_SHARED, { updatedAt: "2026-12-18T00:00:00.000Z" }),
        makeThread(ENV_LOCAL, P_SHARED, T_SHARED, { updatedAt: "2026-12-12T00:00:00.000Z" }),
        makeThread(ENV_LOCAL, P_SHARED, T_SECOND, { updatedAt: "2026-12-11T00:00:00.000Z" }),
      ],
      saved: {
        version: 1 as const,
        entries: [
          {
            kind: "thread" as const,
            environmentId: ENV_REMOTE,
            threadId: T_SHARED,
            projectId: P_SHARED,
          },
          {
            kind: "thread" as const,
            environmentId: ENV_LOCAL,
            threadId: T_SECOND,
            projectId: P_SHARED,
          },
        ],
      },
    };

    // Connecting remote gets a bounded remote grace wait before falling back.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          ...baseMultiEnv,
          environments: new Map([
            [ENV_LOCAL, makeEnv(ENV_LOCAL)],
            [
              ENV_REMOTE,
              makeEnv(ENV_REMOTE, {
                isPrimary: false,
                connectionPhase: "connecting",
                shellStatus: "cached",
              }),
            ],
          ]),
          remoteGraceExpired: false,
        }),
      ),
    ).toEqual({ kind: "wait", waitForRemote: true });

    // Once grace expires or the remote fails/offline/revoked, falls back to the remembered local thread.
    for (const remoteCase of [
      { label: "offline", env: { connectionPhase: "offline" as const }, grace: false },
      { label: "backoff", env: { connectionPhase: "backoff" as const }, grace: false },
      {
        label: "approval-pending",
        env: {
          connectionPhase: "connecting" as const,
          connectionLastFailureReason: "approval-pending" as const,
        },
        grace: false,
      },
      {
        label: "blocked-auth",
        env: {
          connectionPhase: "blocked" as const,
          connectionLastFailureReason: "authentication" as const,
        },
        grace: false,
      },
      {
        label: "revoked-read",
        env: {
          connectionPhase: "connected" as const,
          shellStatus: "live" as const,
          readDenied: true,
        },
        grace: false,
      },
      {
        label: "grace-expired",
        env: { connectionPhase: "connecting" as const, shellStatus: "cached" as const },
        grace: true,
      },
    ]) {
      const result = resolveStartupWorkspace(
        makeResolveInput({
          ...baseMultiEnv,
          environments: new Map([
            [ENV_LOCAL, makeEnv(ENV_LOCAL)],
            [ENV_REMOTE, makeEnv(ENV_REMOTE, { isPrimary: false, ...remoteCase.env })],
          ]),
          remoteGraceExpired: remoteCase.grace,
        }),
      );
      expect(result, remoteCase.label).toEqual({
        kind: "navigate-thread",
        threadRef: { environmentId: ENV_LOCAL, threadId: T_SECOND },
      });
    }
  });

  it("handles deleted, archived, or hidden last threads and removed projects without dead ends", () => {
    // Deleted last thread falls back to the next most recent thread in the same project.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          saved: {
            version: 1,
            entries: [
              {
                kind: "thread",
                environmentId: ENV_LOCAL,
                threadId: ThreadId.make("deleted-thread"),
                projectId: P_SHARED,
              },
            ],
          },
          threads: [
            makeThread(ENV_LOCAL, P_SHARED, T_SHARED, {
              lastVisitedAt: DateTime.makeUnsafe("2026-12-16T00:00:00.000Z"),
            }),
            makeThread(ENV_LOCAL, P_SHARED, T_SECOND, {
              lastVisitedAt: DateTime.makeUnsafe("2026-12-15T00:00:00.000Z"),
            }),
          ],
        }),
      ),
    ).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: T_SHARED },
    });

    // Hidden thread by tag filter falls back to another visible thread.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          saved: {
            version: 1,
            entries: [
              { kind: "thread", environmentId: ENV_LOCAL, threadId: T_SHARED, projectId: P_SHARED },
            ],
          },
          hiddenThreadKeys: new Set([threadKey({ environmentId: ENV_LOCAL, threadId: T_SHARED })]),
          threads: [
            makeThread(ENV_LOCAL, P_SHARED, T_SHARED),
            makeThread(ENV_LOCAL, P_SHARED, T_SECOND),
          ],
        }),
      ),
    ).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: T_SECOND },
    });

    // Archived thread does not open; falls back to project draft when no other threads exist.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          saved: {
            version: 1,
            entries: [
              { kind: "thread", environmentId: ENV_LOCAL, threadId: T_SHARED, projectId: P_SHARED },
            ],
          },
          threads: [],
          archivedThreadKeys: new Set([
            threadKey({ environmentId: ENV_LOCAL, threadId: T_SHARED }),
          ]),
        }),
      ),
    ).toEqual({
      kind: "fallback-project-draft",
      projectRef: { environmentId: ENV_LOCAL, projectId: P_SHARED },
    });

    // Removed project falls back to another active local project's most recent thread.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          saved: {
            version: 1,
            entries: [
              { kind: "thread", environmentId: ENV_LOCAL, threadId: T_SHARED, projectId: P_SHARED },
            ],
          },
          projects: [makeProject(ENV_LOCAL, P_SECOND)],
          threads: [makeThread(ENV_LOCAL, P_SECOND, T_SECOND)],
        }),
      ),
    ).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: T_SECOND },
    });

    // Discarded draft does not resurrect; falls back to the project's active thread.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          saved: {
            version: 1,
            entries: [
              {
                kind: "draft",
                environmentId: ENV_LOCAL,
                projectId: P_SHARED,
                draftId: D_LOCAL,
              },
            ],
          },
          draftSessions: {},
        }),
      ),
    ).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: T_SHARED },
    });
  });

  it("probes off-shell older settled threads only when omitted counts exist and falls back if deleted", () => {
    const olderId = ThreadId.make("older-settled-1");
    const base = makeResolveInput({
      saved: {
        version: 1,
        entries: [
          { kind: "thread", environmentId: ENV_LOCAL, threadId: olderId, projectId: P_SHARED },
        ],
      },
      olderSettledByEnvironment: new Map([[ENV_LOCAL, new Set([P_SHARED])]]),
    });

    expect(resolveStartupWorkspace(base)).toEqual({
      kind: "probe-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: olderId },
    });

    expect(
      resolveStartupWorkspace({
        ...base,
        offShellProbe: { ref: { environmentId: ENV_LOCAL, threadId: olderId }, state: "ready" },
      }),
    ).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: olderId },
    });

    expect(
      resolveStartupWorkspace({
        ...base,
        offShellProbe: { ref: { environmentId: ENV_LOCAL, threadId: olderId }, state: "unusable" },
      }),
    ).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: T_SHARED },
    });

    // While tag-filtering hides threads, off-shell probes are skipped.
    expect(resolveStartupWorkspace({ ...base, hidingAnywhere: true })).toEqual({
      kind: "navigate-thread",
      threadRef: { environmentId: ENV_LOCAL, threadId: T_SHARED },
    });
  });

  it("respects read-only grants and returns unavailable when every environment is offline or revoked", () => {
    // Read-only environment opens project overview instead of starting an empty draft.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          environments: new Map([[ENV_LOCAL, makeEnv(ENV_LOCAL, { operateDenied: true })]]),
          threads: [],
          saved: {
            version: 1,
            entries: [
              { kind: "draft", environmentId: ENV_LOCAL, projectId: P_SHARED, draftId: D_LOCAL },
            ],
          },
          draftSessions: {
            [D_LOCAL]: {
              environmentId: ENV_LOCAL,
              projectId: P_SHARED,
              threadId: ThreadId.make("empty-draft"),
            },
          },
          draftHasUserContent: () => false,
        }),
      ),
    ).toEqual({
      kind: "navigate-project",
      projectRef: { environmentId: ENV_LOCAL, projectId: P_SHARED },
    });

    // Read-only environment still preserves visibility of an unsent draft with user text.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          environments: new Map([[ENV_LOCAL, makeEnv(ENV_LOCAL, { operateDenied: true })]]),
          threads: [],
          saved: {
            version: 1,
            entries: [
              { kind: "draft", environmentId: ENV_LOCAL, projectId: P_SHARED, draftId: D_LOCAL },
            ],
          },
          draftSessions: {
            [D_LOCAL]: {
              environmentId: ENV_LOCAL,
              projectId: P_SHARED,
              threadId: ThreadId.make("unsent-draft"),
            },
          },
          draftHasUserContent: (id) => id === D_LOCAL,
        }),
      ),
    ).toEqual({ kind: "navigate-draft", draftId: D_LOCAL });

    // Hosted static / remote-only with every environment offline or revoked gives actionable unavailable state.
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          expectsPrimary: false,
          primaryEnvironmentId: null,
          environments: new Map([
            [ENV_REMOTE, makeEnv(ENV_REMOTE, { isPrimary: false, connectionPhase: "offline" })],
            [ENV_BACKUP, makeEnv(ENV_BACKUP, { isPrimary: false, readDenied: true })],
          ]),
          projects: [],
          threads: [],
        }),
      ),
    ).toEqual({ kind: "unavailable" });
  });

  it("handles hosted-static slow single remote without giving up prematurely before supervisor settles", () => {
    expect(
      resolveStartupWorkspace(
        makeResolveInput({
          expectsPrimary: false,
          primaryEnvironmentId: null,
          environments: new Map([
            [
              ENV_REMOTE,
              makeEnv(ENV_REMOTE, {
                isPrimary: false,
                connectionPhase: "connecting",
                shellStatus: "empty",
                hasSnapshot: false,
              }),
            ],
          ]),
          saved: {
            version: 1,
            entries: [{ kind: "thread", environmentId: ENV_REMOTE, threadId: T_SHARED }],
          },
          projects: [],
          threads: [],
          remoteGraceExpired: true,
        }),
      ),
    ).toEqual({ kind: "wait", waitForRemote: true });
  });
});

describe("deriveOffShellProbeState", () => {
  const projects = [makeProject(ENV_LOCAL, P_SHARED)];

  it("requires live non-deleted thread in an active project before reporting ready", () => {
    expect(
      deriveOffShellProbeState({
        environmentId: ENV_LOCAL,
        status: "cached",
        hasError: false,
        thread: { projectId: P_SHARED, deletedAt: null, archivedAt: null },
        projects,
      }),
    ).toBe("pending");

    expect(
      deriveOffShellProbeState({
        environmentId: ENV_LOCAL,
        status: "live",
        hasError: false,
        thread: { projectId: P_SHARED, deletedAt: null, archivedAt: null },
        projects,
      }),
    ).toBe("ready");

    expect(
      deriveOffShellProbeState({
        environmentId: ENV_LOCAL,
        status: "deleted",
        hasError: false,
        thread: null,
        projects,
      }),
    ).toBe("unusable");

    expect(
      deriveOffShellProbeState({
        environmentId: ENV_LOCAL,
        status: "live",
        hasError: false,
        thread: { projectId: P_SECOND, deletedAt: null, archivedAt: null },
        projects,
      }),
    ).toBe("unusable");
  });
});

describe("selectReachableHomeProject and areAllEnvironmentsUnavailable", () => {
  it("never picks a cached project on an offline, blocked, or revoked remote over a healthy local project", () => {
    const remoteProject = makeProject(ENV_REMOTE, P_SHARED, {
      updatedAt: "2026-12-19T00:00:00.000Z",
    });
    const localProject = makeProject(ENV_LOCAL, P_SECOND, {
      updatedAt: "2026-12-10T00:00:00.000Z",
    });

    const selected = selectReachableHomeProject({
      projects: [remoteProject, localProject],
      threads: [
        makeThread(ENV_REMOTE, P_SHARED, T_SHARED, { updatedAt: "2026-12-19T00:00:00.000Z" }),
      ],
      primaryEnvironmentId: ENV_LOCAL,
      environments: new Map([
        [ENV_LOCAL, makeEnv(ENV_LOCAL)],
        [ENV_REMOTE, makeEnv(ENV_REMOTE, { isPrimary: false, connectionPhase: "offline" })],
      ]),
    });
    expect(selected).toEqual(localProject);

    expect(
      selectReachableHomeProject({
        projects: [remoteProject, { ...localProject, updatedAt: "2026-12-20T00:00:00.000Z" }],
        threads: [],
        primaryEnvironmentId: ENV_LOCAL,
        environments: new Map([
          [ENV_LOCAL, makeEnv(ENV_LOCAL, { connectionPhase: "connecting", shellStatus: "cached" })],
          [ENV_REMOTE, makeEnv(ENV_REMOTE, { isPrimary: false })],
        ]),
      })?.environmentId,
    ).toBe(ENV_LOCAL);

    expect(
      areAllEnvironmentsUnavailable(
        new Map([
          [ENV_REMOTE, makeEnv(ENV_REMOTE, { isPrimary: false, connectionPhase: "offline" })],
          [ENV_BACKUP, makeEnv(ENV_BACKUP, { isPrimary: false, readDenied: true })],
        ]),
      ),
    ).toBe(true);
    expect(areAllEnvironmentsUnavailable(new Map([[ENV_LOCAL, makeEnv(ENV_LOCAL)]]))).toBe(false);
  });
});

describe("extractRecordableWorkspaceTarget", () => {
  const usable = () => true;

  it("ignores modals, home, welcome, empty #home drafts, hidden/deleted threads, and unusable environments", () => {
    const emptyHomeDraft = extractRecordableWorkspaceTarget({
      pathname: `/draft/${D_LOCAL}`,
      hash: "home",
      isModalPage: false,
      environmentUsable: usable,
      threadTarget: {
        kind: "draft",
        draftId: D_LOCAL,
        session: {
          environmentId: ENV_LOCAL,
          projectId: P_SHARED,
          threadId: T_SHARED,
        },
        promotedTo: null,
        hasUserContent: false,
        hidden: false,
        projectActive: true,
      },
    });
    expect(emptyHomeDraft).toBeNull();

    // Once user types into a `#home` draft, it becomes a real recordable workspace.
    const typedHomeDraft = extractRecordableWorkspaceTarget({
      pathname: `/draft/${D_LOCAL}`,
      hash: "home",
      isModalPage: false,
      environmentUsable: usable,
      threadTarget: {
        kind: "draft",
        draftId: D_LOCAL,
        session: {
          environmentId: ENV_LOCAL,
          projectId: P_SHARED,
          threadId: T_SHARED,
        },
        promotedTo: null,
        hasUserContent: true,
        hidden: false,
        projectActive: true,
      },
    });
    expect(typedHomeDraft).toEqual({
      kind: "draft",
      environmentId: ENV_LOCAL,
      projectId: P_SHARED,
      draftId: D_LOCAL,
      threadId: T_SHARED,
    });

    // Settings modal leaves the recorded workspace untouched.
    expect(
      extractRecordableWorkspaceTarget({
        pathname: "/settings/general",
        hash: "",
        isModalPage: true,
        environmentUsable: usable,
        threadTarget: {
          kind: "server",
          ref: { environmentId: ENV_LOCAL, threadId: T_SHARED },
          shell: { projectId: P_SHARED, deletedAt: null, archivedAt: null },
          hidden: false,
          projectActive: true,
        },
      }),
    ).toBeNull();

    // Promoted draft records the server thread identifiers only.
    const promoted = extractRecordableWorkspaceTarget({
      pathname: `/draft/${D_REMOTE}`,
      hash: "",
      isModalPage: false,
      environmentUsable: usable,
      threadTarget: {
        kind: "draft",
        draftId: D_REMOTE,
        session: {
          environmentId: ENV_REMOTE,
          projectId: P_SHARED,
          threadId: ThreadId.make("draft-temp"),
          promotedTo: { environmentId: ENV_REMOTE, threadId: T_SECOND },
        },
        promotedTo: { environmentId: ENV_REMOTE, threadId: T_SECOND },
        hasUserContent: false,
        hidden: false,
        projectActive: true,
        promotedProjectId: P_SHARED,
        promotedHidden: false,
        promotedActive: true,
      },
    });
    expect(promoted).toEqual<LastWorkspaceTarget>({
      kind: "thread",
      environmentId: ENV_REMOTE,
      threadId: T_SECOND,
      projectId: P_SHARED,
    });
  });
});
