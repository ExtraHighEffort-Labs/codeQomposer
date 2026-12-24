import {
  EnvironmentId,
  NonNegativeInt,
  PLAN_PROPOSAL_COMMAND,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  collectLocalProfile,
  type LocalProfileDraftRecord,
  type LocalProfileDraftSession,
} from "./useLocalProfile.logic";

const ENV_PRIMARY = EnvironmentId.make("env-primary");
const ENV_OTHER = EnvironmentId.make("env-other");

function utc(value: string) {
  return DateTime.makeUnsafe(value);
}

function makeProject(
  id: string,
  title: string,
  overrides: Partial<OrchestrationProjectShell> = {},
): OrchestrationProjectShell {
  return {
    id: ProjectId.make(id),
    title: TrimmedNonEmptyString.make(title),
    workspaceRoot: TrimmedNonEmptyString.make(`C:/Dev/${title}`),
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    ...overrides,
  };
}

function makeThread(
  id: string,
  projectId: string,
  title: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  const instanceId = ProviderInstanceId.make("claude");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make(projectId),
    title,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "sonnet" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    itemCount: NonNegativeInt.make(0),
    visibleItemCount: NonNegativeInt.make(0),
    createdAt: utc("2026-12-01T00:00:00.000Z"),
    updatedAt: utc("2026-12-10T00:00:00.000Z"),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    ...overrides,
  };
}

interface TestDraft extends LocalProfileDraftRecord {
  readonly hasContent: boolean;
}

function makeDraft(prompt: string, hasContent = prompt.trim().length > 0): TestDraft {
  return { prompt, hasContent };
}

function makeSnapshot(
  projects: ReadonlyArray<OrchestrationProjectShell>,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  olderSettled?: OrchestrationV2ShellSnapshot["olderSettled"],
): OrchestrationV2ShellSnapshot {
  return {
    schemaVersion: 1,
    snapshotSequence: 10,
    projects,
    threads,
    archivedThreads: [],
    ...(olderSettled === undefined ? {} : { olderSettled }),
  };
}

function collect(input: {
  status?: "empty" | "cached" | "synchronizing" | "live";
  snapshot: OrchestrationV2ShellSnapshot | null;
  drafts?: Record<string, TestDraft>;
  draftThreads?: Record<string, LocalProfileDraftSession>;
  machine?: string;
  user?: string | null;
}) {
  return collectLocalProfile({
    environmentId: ENV_PRIMARY,
    machine: input.machine ?? "HomeStudio",
    user: input.user ?? null,
    status: input.status ?? "live",
    snapshot: input.snapshot,
    draftsByThreadKey: input.drafts ?? {},
    draftThreadsByThreadKey: input.draftThreads ?? {},
    hasUserContent: (draft) => Boolean(draft?.hasContent),
  });
}

describe("collectLocalProfile", () => {
  it("reports empty profile with ready reflecting live shell snapshot state", () => {
    expect(collect({ status: "empty", snapshot: null })).toEqual({
      profile: {
        machine: "HomeStudio",
        user: null,
        projects: [],
        draftCount: 0,
        resume: null,
      },
      resumeRef: null,
      activeRuns: 0,
      ready: false,
    });

    expect(collect({ status: "live", snapshot: makeSnapshot([], []) }).ready).toBe(true);
    expect(collect({ status: "cached", snapshot: makeSnapshot([], []) }).ready).toBe(false);
  });

  it("excludes archived projects, deleted/archived threads, subagents, and side chats without double-counting older settled rows", () => {
    const north = makeProject("p-north", "North Pier");
    const archived = makeProject("p-old", "Old Dock", {
      archivedAt: "2026-12-02T00:00:00.000Z",
    });

    const settledInSnapshot = makeThread("t-settled", "p-north", "Settled task", {
      settledOverride: "settled",
      settledAt: utc("2026-12-01T00:00:00.000Z"),
      updatedAt: utc("2026-12-01T00:00:00.000Z"),
    });
    const active = makeThread("t-active", "p-north", "Open task", {
      updatedAt: utc("2026-12-12T00:00:00.000Z"),
    });
    const subagent = makeThread("t-sub", "p-north", "Subagent", {
      lineage: {
        parentThreadId: ThreadId.make("t-active"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("t-active"),
      },
    });
    const sideChat = makeThread("t-side", "p-north", "Side chat", {
      lineage: {
        parentThreadId: ThreadId.make("t-active"),
        relationshipToParent: null,
        rootThreadId: ThreadId.make("t-active"),
        sideChat: true,
      },
    });
    const deleted = makeThread("t-del", "p-north", "Deleted", {
      deletedAt: utc("2026-12-12T00:00:00.000Z"),
    });
    const archivedThread = makeThread("t-arch", "p-north", "Archived", {
      archivedAt: utc("2026-12-12T00:00:00.000Z"),
    });
    const archivedProjectThread = makeThread("t-old", "p-old", "Old project chat");
    const orphanThread = makeThread("t-orphan", "p-missing", "Orphan");

    const result = collect({
      snapshot: makeSnapshot(
        [north, archived],
        [
          settledInSnapshot,
          active,
          subagent,
          sideChat,
          deleted,
          archivedThread,
          archivedProjectThread,
          orphanThread,
        ],
        {
          before: "2026-12-05T00:00:00.000Z",
          asOfSequence: 10,
          counts: [
            { projectId: ProjectId.make("p-north"), count: NonNegativeInt.make(4) },
            { projectId: ProjectId.make("p-old"), count: NonNegativeInt.make(9) },
          ],
        },
      ),
    });

    // 1 non-settled visible thread + 4 older settled (settledInSnapshot is not double-counted).
    expect(result.profile.projects).toEqual([{ id: "p-north", name: "North Pier", chats: 5 }]);
    expect(result.resumeRef).toEqual({
      environmentId: ENV_PRIMARY,
      threadId: ThreadId.make("t-active"),
    });
  });

  it("orders resume project first and picks most recent conversation with matching draft excerpt only", () => {
    const north = makeProject("p-north", "North Pier");
    const glass = makeProject("p-glass", "Glasshouse");
    const newerThread = makeThread(
      "t-north",
      "p-north",
      `${PLAN_PROPOSAL_COMMAND} Keep the guest count accurate across sold-out dates`,
      {
        branch: TrimmedNonEmptyString.make("fix/guest-count"),
        lastVisitedAt: utc("2026-12-15T12:00:00.000Z"),
        updatedAt: utc("2026-12-15T10:00:00.000Z"),
      },
    );
    const olderThread = makeThread("t-glass", "p-glass", "Earlier thread", {
      lastVisitedAt: utc("2026-12-14T12:00:00.000Z"),
      updatedAt: utc("2026-12-14T12:00:00.000Z"),
    });

    const withMatchingDraft = collect({
      snapshot: makeSnapshot([glass, north], [olderThread, newerThread]),
      drafts: {
        [`${ENV_PRIMARY}:t-north`]: makeDraft("  Check the\n\nsold-out dates too.  "),
        [`${ENV_PRIMARY}:t-glass`]: makeDraft("Unrelated draft"),
      },
    });
    expect(withMatchingDraft.profile.projects.map((p) => p.id)).toEqual(["p-north", "p-glass"]);
    expect(withMatchingDraft.profile.resume).toEqual({
      title: "Keep the guest count accurate across sold-out…",
      branch: "fix/guest-count",
      draft: "Check the sold-out dates too.",
    });
    expect(withMatchingDraft.profile.draftCount).toBe(2);

    const withoutMatchingDraft = collect({
      snapshot: makeSnapshot([glass, north], [olderThread, newerThread]),
      drafts: {
        [`${ENV_PRIMARY}:t-glass`]: makeDraft("Unrelated draft"),
      },
    });
    expect(withoutMatchingDraft.profile.resume?.draft).toBeNull();
    expect(withoutMatchingDraft.profile.draftCount).toBe(1);

    const longDraft =
      "Please double check all booking dates across every pier including weekends, holidays, maintenance windows, and sold-out summer evenings before shipping.";
    const withLongDraft = collect({
      snapshot: makeSnapshot([glass, north], [olderThread, newerThread]),
      drafts: {
        [`${ENV_PRIMARY}:t-north`]: makeDraft(longDraft),
      },
    });
    expect(withLongDraft.profile.resume?.draft).toMatch(/…$/);
    expect((withLongDraft.profile.resume?.draft ?? "").length).toBeLessThanOrEqual(121);
  });

  it("scopes, deduplicates, and filters composer drafts cleanly", () => {
    const north = makeProject("p-north", "North Pier");
    const active = makeThread("t-live", "p-north", "Live thread");
    const deleted = makeThread("t-del", "p-north", "Deleted thread", {
      deletedAt: utc("2026-12-10T00:00:00.000Z"),
    });

    const result = collect({
      snapshot: makeSnapshot([north], [active, deleted]),
      drafts: {
        [`${ENV_PRIMARY}:t-live`]: makeDraft("   ", true), // attachment-only draft: counts, no excerpt
        "draft-promoted": makeDraft("Same promoted thread"),
        "draft-new": makeDraft("Brand new draft"),
        "draft-empty": makeDraft("   ", false),
        "draft-other-env": makeDraft("Foreign env draft"),
        [`queued-edit:${ENV_PRIMARY}:t-live:run%3A1`]: makeDraft("Queued edit"),
        [`queued-edit:${ENV_OTHER}:t-live:run%3A1`]: makeDraft("Other env queued edit"),
        [`${ENV_PRIMARY}:t-del`]: makeDraft("Deleted thread draft"),
        [`${ENV_OTHER}:t-foreign`]: makeDraft("Other env thread draft"),
        "unscoped-key": makeDraft("Ignored unknown key"),
      },
      draftThreads: {
        "draft-promoted": {
          environmentId: ENV_PRIMARY,
          threadId: ThreadId.make("t-temp"),
          promotedTo: { environmentId: ENV_PRIMARY, threadId: ThreadId.make("t-live") },
        },
        "draft-new": {
          environmentId: ENV_PRIMARY,
          threadId: ThreadId.make("t-new"),
        },
        "draft-empty": {
          environmentId: ENV_PRIMARY,
          threadId: ThreadId.make("t-empty"),
        },
        "draft-other-env": {
          environmentId: ENV_OTHER,
          threadId: ThreadId.make("t-other"),
        },
      },
    });

    // Counts: t-live (deduped with draft-promoted), draft-new, queued-edit on t-live.
    expect(result.profile.draftCount).toBe(3);
    expect(result.profile.resume?.draft).toBeNull();
    const local = collect({
      snapshot: makeSnapshot([north], []),
      drafts: {
        pending: makeDraft("  Check availability  "),
        foreign: makeDraft("Another machine"),
        closed: makeDraft("Closed project"),
      },
      draftThreads: {
        pending: {
          environmentId: ENV_PRIMARY,
          threadId: ThreadId.make("pending"),
          projectId: north.id,
        },
        foreign: {
          environmentId: ENV_OTHER,
          threadId: ThreadId.make("foreign"),
          projectId: north.id,
          createdAt: "2026-12-20",
        },
        closed: {
          environmentId: ENV_PRIMARY,
          threadId: ThreadId.make("closed"),
          projectId: ProjectId.make("archived"),
          createdAt: "2026-12-21",
        },
      },
    });
    expect(local.unsent).toEqual({ id: "pending", branch: null, excerpt: "Check availability" });
    expect(local.resumeRef).toBeNull();
  });

  it("counts active runs across listed and subagent threads while respecting parked background waits", () => {
    const north = makeProject("p-north", "North Pier");
    const running = makeThread("t-run", "p-north", "Running", {
      status: "running",
      activeRunId: RunId.make("run-1"),
    });
    const queued = makeThread("t-queue", "p-north", "Queued", {
      status: "queued",
    });
    const activeSubagent = makeThread("t-sub", "p-north", "Sub", {
      lineage: {
        parentThreadId: ThreadId.make("t-run"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("t-run"),
      },
      activityRunStatus: "running",
    });
    const parked = makeThread("t-parked", "p-north", "Waiting on monitor", {
      status: "waiting",
      activeRunId: null,
      pendingBackgroundTasks: [
        {
          taskId: "bg-1",
          kind: "monitor",
          description: "Waiting on checks",
          awaited: true,
        },
      ],
    });
    const deletedRunning = makeThread("t-del", "p-north", "Deleted", {
      status: "running",
      activeRunId: RunId.make("run-del"),
      deletedAt: utc("2026-12-10T00:00:00.000Z"),
    });

    const result = collect({
      snapshot: makeSnapshot([north], [running, queued, activeSubagent, parked, deletedRunning]),
    });

    expect(result.activeRuns).toBe(3);
  });
});
