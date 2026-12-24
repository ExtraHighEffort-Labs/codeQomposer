import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentShellStatus } from "@t3tools/client-runtime/state/shell";
import {
  isListedThreadLineage,
  isOlderSettledThreadShell,
  type EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { threadDisplayTitle } from "@t3tools/shared/localNaming";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

import type { LocalProfile } from "./firstLightTypes";

const QUEUED_RUN_EDIT_DRAFT_PREFIX = "queued-edit:";
const DRAFT_EXCERPT_MAX_LENGTH = 120;

const ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export interface LocalProfileDraftRecord {
  readonly prompt: string;
}

export interface LocalProfileDraftSession {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId?: ProjectId;
  readonly branch?: string | null;
  readonly createdAt?: string;
  readonly promotedTo?: ScopedThreadRef | null;
}

export interface CollectLocalProfileInput<TDraft extends LocalProfileDraftRecord> {
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  readonly user: string | null;
  readonly status: EnvironmentShellStatus;
  readonly snapshot: OrchestrationV2ShellSnapshot | null;
  readonly draftsByThreadKey: Readonly<Record<string, TDraft>>;
  readonly draftThreadsByThreadKey: Readonly<Record<string, LocalProfileDraftSession>>;
  readonly hasUserContent: (draft: TDraft | null | undefined) => boolean;
}

export interface LocalProfileResult {
  readonly profile: LocalProfile;
  readonly resumeRef: ScopedThreadRef | null;
  readonly unsent?: { id: string; branch: string | null; excerpt: string | null };
  readonly activeRuns: number;
  readonly ready: boolean;
}

function cutDraftExcerpt(prompt: string): string | null {
  const collapsed = prompt.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return null;
  const chars = Array.from(collapsed);
  if (chars.length <= DRAFT_EXCERPT_MAX_LENGTH) return collapsed;
  const head = chars.slice(0, DRAFT_EXCERPT_MAX_LENGTH).join("");
  const boundary = head.lastIndexOf(" ");
  const cut = boundary > 0 ? head.slice(0, boundary) : head;
  return `${cut.replace(/[\s.,;:!?-]+$/u, "")}…`;
}

function threadHasActiveRun(thread: OrchestrationV2ThreadShell): boolean {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return false;
  if (thread.activeRunId !== null) return true;
  const parkAtIdle =
    backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []) &&
    thread.status !== "failed";
  if (parkAtIdle) return false;
  const status = thread.activityRunStatus ?? thread.status;
  return ACTIVE_RUN_STATUSES.has(status);
}

function threadRecencyMs(thread: OrchestrationV2ThreadShell): number {
  const candidates = [
    thread.lastVisitedAt,
    thread.latestUserAuthoredMessageAt,
    thread.latestUserMessageAt,
    thread.updatedAt,
  ];
  let best = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    if (candidate == null) continue;
    const ms = DateTime.toEpochMillis(candidate);
    if (Number.isFinite(ms) && ms > best) best = ms;
  }
  return best;
}

function parseQueuedEditThreadRef(draftKey: string): ScopedThreadRef | null {
  if (!draftKey.startsWith(QUEUED_RUN_EDIT_DRAFT_PREFIX)) return null;
  const rest = draftKey.slice(QUEUED_RUN_EDIT_DRAFT_PREFIX.length);
  const lastColon = rest.lastIndexOf(":");
  if (lastColon <= 0) return null;
  return parseScopedThreadKey(rest.slice(0, lastColon));
}

function resolveThreadDraft<TDraft extends LocalProfileDraftRecord>(
  ref: ScopedThreadRef,
  draftsByThreadKey: Readonly<Record<string, TDraft>>,
  draftThreadsByThreadKey: Readonly<Record<string, LocalProfileDraftSession>>,
  hasUserContent: (draft: TDraft | null | undefined) => boolean,
): TDraft | null {
  const scopedKey = scopedThreadKey(ref);
  const direct = draftsByThreadKey[scopedKey];
  if (hasUserContent(direct)) return direct ?? null;
  for (const [draftId, session] of Object.entries(draftThreadsByThreadKey)) {
    const target = session.promotedTo ?? scopeThreadRef(session.environmentId, session.threadId);
    if (target.environmentId !== ref.environmentId || target.threadId !== ref.threadId) continue;
    const draft = draftsByThreadKey[draftId];
    if (hasUserContent(draft)) return draft ?? null;
  }
  return null;
}

function countEnvironmentDrafts<TDraft extends LocalProfileDraftRecord>(
  environmentId: EnvironmentId,
  draftsByThreadKey: Readonly<Record<string, TDraft>>,
  draftThreadsByThreadKey: Readonly<Record<string, LocalProfileDraftSession>>,
  excludedThreadIds: ReadonlySet<ThreadId>,
  hasUserContent: (draft: TDraft | null | undefined) => boolean,
): number {
  const counted = new Set<string>();
  for (const [key, draft] of Object.entries(draftsByThreadKey)) {
    if (!hasUserContent(draft)) continue;

    const session = draftThreadsByThreadKey[key];
    if (session !== undefined) {
      const target = session.promotedTo ?? scopeThreadRef(session.environmentId, session.threadId);
      if (target.environmentId !== environmentId) continue;
      if (excludedThreadIds.has(target.threadId)) continue;
      counted.add(`thread:${target.threadId}`);
      continue;
    }

    const queuedRef = parseQueuedEditThreadRef(key);
    if (queuedRef !== null) {
      if (queuedRef.environmentId !== environmentId) continue;
      if (excludedThreadIds.has(queuedRef.threadId)) continue;
      counted.add(`queued:${key}`);
      continue;
    }

    const parsedRef = parseScopedThreadKey(key);
    if (parsedRef === null || parsedRef.environmentId !== environmentId) continue;
    if (excludedThreadIds.has(parsedRef.threadId)) continue;
    counted.add(`thread:${parsedRef.threadId}`);
  }
  return counted.size;
}

export function collectLocalProfile<TDraft extends LocalProfileDraftRecord>(
  input: CollectLocalProfileInput<TDraft>,
): LocalProfileResult {
  const {
    environmentId,
    machine,
    user,
    status,
    snapshot,
    draftsByThreadKey,
    draftThreadsByThreadKey,
    hasUserContent,
  } = input;
  const ready = status === "live" && snapshot !== null;

  const excludedThreadIds = new Set<ThreadId>();
  const activeProjects = snapshot
    ? snapshot.projects.filter((project) => project.archivedAt == null)
    : [];
  const activeProjectIds = new Set<ProjectId>(activeProjects.map((project) => project.id));

  let activeRuns = 0;
  const chatCountByProject = new Map<ProjectId, number>();
  const projectRecencyMs = new Map<ProjectId, number>();
  const eligibleThreads: Array<{
    readonly thread: OrchestrationV2ThreadShell;
    readonly recencyMs: number;
    readonly draft: TDraft | null;
    readonly draftExcerpt: string | null;
  }> = [];

  if (snapshot !== null) {
    const olderSettledBeforeMs =
      snapshot.olderSettled !== undefined ? Date.parse(snapshot.olderSettled.before) : Number.NaN;
    const hasOlderSettled = Number.isFinite(olderSettledBeforeMs);

    for (const thread of snapshot.threads) {
      if (thread.deletedAt !== null || thread.archivedAt !== null) {
        excludedThreadIds.add(thread.id);
        continue;
      }
      if (threadHasActiveRun(thread)) {
        activeRuns += 1;
      }
      if (!isListedThreadLineage(thread.lineage)) continue;
      if (!activeProjectIds.has(thread.projectId)) continue;

      const recencyMs = threadRecencyMs(thread);
      const previousRecency = projectRecencyMs.get(thread.projectId) ?? Number.NEGATIVE_INFINITY;
      if (recencyMs > previousRecency) {
        projectRecencyMs.set(thread.projectId, recencyMs);
      }

      // Omit threads already tallied in olderSettled.counts so counts are never doubled.
      if (!(hasOlderSettled && isOlderSettledThreadShell(thread, olderSettledBeforeMs))) {
        chatCountByProject.set(
          thread.projectId,
          (chatCountByProject.get(thread.projectId) ?? 0) + 1,
        );
      }

      const ref = scopeThreadRef(environmentId, thread.id);
      const draft = resolveThreadDraft(
        ref,
        draftsByThreadKey,
        draftThreadsByThreadKey,
        hasUserContent,
      );
      eligibleThreads.push({
        thread,
        recencyMs,
        draft,
        draftExcerpt: draft ? cutDraftExcerpt(draft.prompt) : null,
      });
    }

    for (const entry of snapshot.olderSettled?.counts ?? []) {
      if (!activeProjectIds.has(entry.projectId) || entry.count <= 0) continue;
      chatCountByProject.set(
        entry.projectId,
        (chatCountByProject.get(entry.projectId) ?? 0) + entry.count,
      );
    }
  }

  eligibleThreads.sort((left, right) => {
    if (left.recencyMs !== right.recencyMs) return right.recencyMs - left.recencyMs;
    const leftHasExcerpt = left.draftExcerpt !== null ? 1 : 0;
    const rightHasExcerpt = right.draftExcerpt !== null ? 1 : 0;
    if (leftHasExcerpt !== rightHasExcerpt) return rightHasExcerpt - leftHasExcerpt;
    const leftHasDraft = left.draft !== null ? 1 : 0;
    const rightHasDraft = right.draft !== null ? 1 : 0;
    if (leftHasDraft !== rightHasDraft) return rightHasDraft - leftHasDraft;
    return left.thread.id.localeCompare(right.thread.id);
  });

  const resumeCandidate = eligibleThreads[0] ?? null;
  // A draft created before the first send has no server thread to reopen.
  const unsent = resumeCandidate
    ? undefined
    : Object.entries(draftThreadsByThreadKey)
        .filter(
          ([id, session]) =>
            session.environmentId === environmentId &&
            session.projectId !== undefined &&
            activeProjectIds.has(session.projectId) &&
            !session.promotedTo &&
            !excludedThreadIds.has(session.threadId) &&
            hasUserContent(draftsByThreadKey[id]),
        )
        .sort(([, a], [, b]) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0];
  const resumeProjectId = resumeCandidate?.thread.projectId ?? unsent?.[1].projectId ?? null;

  const projects = activeProjects
    .map((project) => {
      const updatedMs = Date.parse(project.updatedAt);
      const fallbackRecency = Number.isFinite(updatedMs) ? updatedMs : Number.NEGATIVE_INFINITY;
      return {
        id: project.id,
        name: project.title,
        chats: chatCountByProject.get(project.id) ?? 0,
        recencyMs: projectRecencyMs.get(project.id) ?? fallbackRecency,
      };
    })
    .sort((left, right) => {
      if (left.id === resumeProjectId && right.id !== resumeProjectId) return -1;
      if (right.id === resumeProjectId && left.id !== resumeProjectId) return 1;
      if (left.recencyMs !== right.recencyMs) return right.recencyMs - left.recencyMs;
      if (left.chats !== right.chats) return right.chats - left.chats;
      return left.name.localeCompare(right.name);
    })
    .map(({ id, name, chats }) => ({ id, name, chats }));

  const draftCount = countEnvironmentDrafts(
    environmentId,
    draftsByThreadKey,
    draftThreadsByThreadKey,
    excludedThreadIds,
    hasUserContent,
  );

  const resume = resumeCandidate
    ? {
        title: threadDisplayTitle(resumeCandidate.thread),
        branch: resumeCandidate.thread.branch,
        draft: resumeCandidate.draftExcerpt,
      }
    : null;
  const resumeRef = resumeCandidate
    ? scopeThreadRef(environmentId, resumeCandidate.thread.id)
    : null;

  return {
    profile: {
      machine,
      user,
      projects,
      draftCount,
      resume,
    },
    resumeRef,
    ...(unsent
      ? {
          unsent: {
            id: unsent[0],
            branch: unsent[1].branch ?? null,
            excerpt: cutDraftExcerpt(draftsByThreadKey[unsent[0]]?.prompt ?? ""),
          },
        }
      : {}),
    activeRuns,
    ready,
  };
}
