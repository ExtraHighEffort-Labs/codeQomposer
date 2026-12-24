import {
  markedTextEnglish,
  type MarkedText,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { canSnooze, threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import {
  type EnvironmentThreadShell,
  threadRuntimeCanArchive,
} from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
  ScopedThreadRef,
  type ThreadId,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { type M, getMessages, useMessages, msg, part, plural } from "gt-react";
import { useRouter } from "@tanstack/react-router";

import { getFallbackThreadIdAfterDelete, pinOrderKeyBetween } from "../components/Sidebar.logic";
import { useComposerDraftStore } from "../composerDraftStore";
import { clearFeedbackThread } from "../components/preview/feedbackStorage";
import { clearThreadDeliveries } from "../components/chat/messageDelivery";
import { removeTimelinePosition } from "../components/chat/timelineScrollAnchoring";
import { clearGuideShelf } from "../components/toolGuide/guideShelf.logic";
import { environmentSession, readEnvironmentScope } from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../state/server";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { orchestrationEnvironment } from "../state/orchestration";
import { threadEnvironment } from "../state/threads";
import { vcsEnvironment } from "../state/vcs";
import { useNewThreadHandler } from "./useHandleNewThread";
import {
  readArchivedProject,
  readArchivedProjects,
  readArchivedThreadShell,
  readArchivedThreadShells,
  refreshArchivedThreadsForEnvironment,
} from "../lib/archivedThreadsState";
import { releaseComposerDraftUploads } from "../lib/composerDraftUploads";
import { announce } from "../lib/announce";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { readLocalApi } from "../localApi";
import {
  readDelegatedUnderParent,
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readEnvironmentThreadRefs,
  readProject,
  readProjects,
  readThreadShell,
  readThreadShells,
  waitForThreadShell,
} from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { useDiffPanelStore } from "../diffPanelStore";
import { usePreviewMiniPlayerStore } from "../previewMiniPlayerStore";
import { clearThreadPreviewState } from "../previewStateStore";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { removeThreadDetailsExpanded } from "../threadDetailsExpandedStore";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { formatWorktreePathForDisplay, getOrphanedWorktreePathForThread } from "../worktreeCleanup";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useClientSettings } from "./useSettings";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { showThreadUndoNotice } from "./showThreadUndoNotice";
import { useAtomCommand } from "../state/use-atom-command";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";

export class ThreadArchiveBlockedError extends Schema.TaggedError<ThreadArchiveBlockedError>()(
  "ThreadArchiveBlockedError",
  ScopedThreadRef.fields,
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Cannot archive while the provider is active.")];
  }
}

export class ThreadSettlementUnsupportedError extends Schema.TaggedError<ThreadSettlementUnsupportedError>()(
  "ThreadSettlementUnsupportedError",
  ScopedThreadRef.fields,
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg(
        "This environment's server does not support settling yet. Update the server to use Settle.",
      ),
    ];
  }
}

export class ThreadSnoozeUnsupportedError extends Schema.TaggedError<ThreadSnoozeUnsupportedError>()(
  "ThreadSnoozeUnsupportedError",
  ScopedThreadRef.fields,
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg(
        "This environment's server does not support snoozing yet. Update the server to use Snooze.",
      ),
    ];
  }
}

export class ThreadSnoozeBlockedError extends Schema.TaggedError<ThreadSnoozeBlockedError>()(
  "ThreadSnoozeBlockedError",
  ScopedThreadRef.fields,
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg("This thread is waiting on you. Respond to the pending request before snoozing it."),
    ];
  }
}

function topOfPinnedRunOrderKey(): string | undefined {
  let firstKey: string | null = null;
  for (const shell of readThreadShells()) {
    if (shell.pinnedAt == null || shell.pinOrderKey == null) continue;
    if (firstKey === null || shell.pinOrderKey < firstKey) firstKey = shell.pinOrderKey;
  }
  return pinOrderKeyBetween(null, firstKey) ?? undefined;
}

export class ThreadAutoSettleOptOutUnsupportedError extends Schema.TaggedError<ThreadAutoSettleOptOutUnsupportedError>()(
  "ThreadAutoSettleOptOutUnsupportedError",
  ScopedThreadRef.fields,
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg(
        "This environment's server does not support turning auto-settle off per thread yet. Update the server to use it.",
      ),
    ];
  }
}

export class ThreadPinningUnsupportedError extends Schema.TaggedError<ThreadPinningUnsupportedError>()(
  "ThreadPinningUnsupportedError",
  ScopedThreadRef.fields,
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg("This environment's server does not support pinning yet. Update the server to use Pin."),
    ];
  }
}

export class ThreadPinReorderUnsupportedError extends Schema.TaggedError<ThreadPinReorderUnsupportedError>()(
  "ThreadPinReorderUnsupportedError",
  ScopedThreadRef.fields,
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg(
        "This environment's server does not support reordering pinned threads yet. Update the server to reorder pins.",
      ),
    ];
  }
}

export class ThreadActiveReorderUnsupportedError extends Schema.TaggedError<ThreadActiveReorderUnsupportedError>()(
  "ThreadActiveReorderUnsupportedError",
  ScopedThreadRef.fields,
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Update this environment's server to reorder active threads.")];
  }
}

async function requestThreadUnpinConfirmation(input: {
  enabled: boolean;
  message: string;
  confirm: ((message: string) => Promise<boolean>) | null;
}) {
  const { confirm } = input;
  if (!input.enabled || confirm === null) {
    return AsyncResult.success(true);
  }

  return settlePromise(() => confirm(input.message));
}

export async function navigateAfterThreadDeletion(navigate: () => Promise<void>) {
  const m = await getMessages();
  const result = await settlePromise(navigate);
  if (result._tag === "Failure") {
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Thread deleted, but navigation failed")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
  }
}

const handledFailure = { reportFailure: false };

function threadRequest({ environmentId, threadId }: ScopedThreadRef) {
  return { environmentId, input: { threadId } };
}

function threadFailure<E>(
  ErrorType: new (ref: ScopedThreadRef) => E,
  { environmentId, threadId }: ScopedThreadRef,
) {
  return AsyncResult.failure(Cause.fail(new ErrorType({ environmentId, threadId })));
}

function useMarkThreadUnread() {
  const m = useMessages();
  const markThreadUnreadMutation = useAtomCommand(threadEnvironment.markUnread, handledFailure);
  const markThreadUnreadLocal = useUiStateStore((state) => state.markThreadUnread);
  return (target: ScopedThreadRef) => {
    const thread = readThreadShell(target);
    if (
      readEnvironmentServerConfigLoaded(target.environmentId) &&
      (thread === null || thread.lastVisitedAt !== undefined)
    ) {
      // The server refuses a read-only client, whose row must not change and then go back.
      const permissionFailure = threadOperationFailure(target, m);
      return permissionFailure
        ? Promise.resolve(permissionFailure)
        : markThreadUnreadMutation(threadRequest(target));
    }
    markThreadUnreadLocal(scopedThreadKey(target), thread?.latestRun?.completedAt);
    return Promise.resolve(AsyncResult.success(undefined));
  };
}

export function useMarkThreadVisited() {
  const visitThreadMutation = useAtomCommand(threadEnvironment.visit, handledFailure);
  const markThreadVisited = useUiStateStore((state) => state.markThreadVisited);
  return (target: ScopedThreadRef, visitedAt: string) => {
    if (
      readEnvironmentServerConfigLoaded(target.environmentId) &&
      readThreadShell(target)?.lastVisitedAt !== undefined
    ) {
      void visitThreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId, visitedAt },
      });
      return;
    }
    markThreadVisited(scopedThreadKey(target), visitedAt);
  };
}

// These Undos restore a thread's place in the list, which archiving or deleting it ends.
const LIST_PLACEMENT_UNDO_KINDS = ["settle", "snooze", "pin"];
const DELETION_UNDO_KINDS = [...LIST_PLACEMENT_UNDO_KINDS, "archive"];

function expireThreadUndos(target: ScopedThreadRef, kinds: readonly string[]) {
  const key = scopedThreadKey(target);
  for (const kind of kinds) ThreadUndo.invalidate(kind, key);
}

function guardThreadUndo(
  target: ScopedThreadRef,
  claim: ReturnType<typeof ThreadUndo.begin>,
  expected:
    | { action: "settle" }
    | { action: "snooze"; until: string }
    | { action: "unpin"; before: EnvironmentThreadShell | null },
) {
  const accepted = readThreadShell(target);
  // Optimistic and queued-offline wall clocks are replaced by the host's clock once it answers.
  const timestamp = expected.action === "settle" ? accepted?.settledAt : accepted?.snoozedAt;
  const checkTime =
    timestamp != null &&
    [threadEnvironment.pendingThreadIdsAtom, threadEnvironment.pendingSyncAtom].every(
      (atom) => !appAtomRegistry.get(atom(target.environmentId)).has(target.threadId),
    );
  return (step: ThreadUndo.ThreadUndoStep) => {
    const current = readThreadShell(target);
    if (!claim.isCurrent() || !current || current.archivedAt != null) return false;
    if (expected.action === "snooze") {
      return (
        current.snoozedUntil != null &&
        Date.parse(current.snoozedUntil) === Date.parse(expected.until) &&
        (!checkTime || current.snoozedAt === timestamp)
      );
    }
    if (step.action === "unsettle") {
      return (
        current.settledOverride === "settled" &&
        current.pinnedAt == null &&
        current.snoozedUntil == null &&
        (!checkTime || current.settledAt === timestamp)
      );
    }
    if (current.settledOverride === "settled") return false;
    if (expected.action === "unpin" && step.action === "pin") {
      return (
        current.pinnedAt == null &&
        current.snoozedUntil === expected.before?.snoozedUntil &&
        current.snoozedAt === expected.before?.snoozedAt &&
        current.activeOrderKey === expected.before?.activeOrderKey &&
        current.unsettledAt === expected.before?.unsettledAt
      );
    }
    // Re-read after every await. A later pin or snooze can land during the unsettle.
    return (
      current.snoozedUntil == null &&
      (step.action === "snooze" || (current.pinnedAt == null && current.activeOrderKey == null))
    );
  };
}

function refreshAfterDelete(ref: ScopedThreadRef) {
  expireThreadUndos(ref, DELETION_UNDO_KINDS);
  refreshArchivedThreadsForEnvironment(ref.environmentId);
}

function clearDeletedThreadContent(ref: ScopedThreadRef) {
  clearThreadDeliveries(ref);
  removeTimelinePosition(ref);
  void clearFeedbackThread(ref).catch(() => undefined);
  clearGuideShelf(ref.environmentId, ref.threadId);
  removeThreadDetailsExpanded(ref);
}

function clearDeletedThreadPanelState(ref: ScopedThreadRef) {
  clearDeletedThreadContent(ref);
  clearThreadPreviewState(ref);
  useRightPanelStore.getState().removeThread(ref);
  useDiffPanelStore.getState().removeThread(ref);
  usePreviewMiniPlayerStore.getState().removeThread(ref);
}

/** A No project thread that already has its own folder, on a server that can promote it. */
export function canTurnThreadIntoProject(threadRef: ScopedThreadRef): boolean {
  const thread = readThreadShell(threadRef);
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(threadRef.environmentId);
  if (
    !thread?.worktreePath ||
    thread.lineage.sideChat ||
    config?.environment.capabilities.threadProjectFromScratch !== true
  ) {
    return false;
  }
  const project = readProject({
    environmentId: threadRef.environmentId,
    projectId: thread.projectId,
  });
  return project !== null && isScratchProject(project, config.scratchWorkspaceRoot);
}

function threadOperationFailure(target: ScopedThreadRef, m: M) {
  return readEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope)
    ? null
    : AsyncResult.failure(
        Cause.fail(
          new EnvironmentAuthorizationError({
            message: m(msg("This connection cannot change threads.")),
            requiredScope: AuthOrchestrationOperateScope,
          }),
        ),
      );
}

export function useThreadActions() {
  const m = useMessages();
  const archiveThreadMutation = useOrchestrationCommand(threadEnvironment.archive, handledFailure);
  const unarchiveThreadMutation = useOrchestrationCommand(
    threadEnvironment.unarchive,
    handledFailure,
  );
  const deleteThreadMutation = useOrchestrationCommand(threadEnvironment.delete, handledFailure);
  const settleThreadMutation = useOrchestrationCommand(
    threadEnvironment.settle,
    handledFailure,
    threadTriagePermitted,
  );
  const unsettleThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsettle,
    handledFailure,
    threadTriagePermitted,
  );
  const pinThreadMutation = useOrchestrationCommand(threadEnvironment.pin, handledFailure);
  const unpinThreadMutation = useOrchestrationCommand(threadEnvironment.unpin, handledFailure);
  const setThreadAutoSettleMutation = useOrchestrationCommand(
    threadEnvironment.setAutoSettle,
    handledFailure,
  );
  const reorderPinnedThreadMutation = useOrchestrationCommand(
    threadEnvironment.reorderPin,
    handledFailure,
  );
  const reorderActiveThreadMutation = useOrchestrationCommand(
    threadEnvironment.reorderActive,
    handledFailure,
  );
  const snoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.snooze,
    handledFailure,
    threadTriagePermitted,
  );
  const unsnoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsnooze,
    handledFailure,
    threadTriagePermitted,
  );
  const markThreadUnread = useMarkThreadUnread();
  const stopThreadSession = useOrchestrationCommand(threadEnvironment.stopSession);
  const removeWorktree = useAtomCommand(vcsEnvironment.removeWorktree, handledFailure);
  const loadSessionState = useAtomQueryRunner(environmentSession.sessionStateAtom, handledFailure);
  const loadWorktreeThreadIds = useAtomQueryRunner(orchestrationEnvironment.worktreeThreadIds, {
    reportFailure: false,
    refresh: true,
  });
  const loadThreadFamily = useAtomQueryRunner(orchestrationEnvironment.threadFamily, {
    reportFailure: false,
    refresh: true,
  });
  const loadArchivedShellSnapshot = useAtomQueryRunner(
    orchestrationEnvironment.archivedShellSnapshot,
    {
      reportFailure: false,
      refresh: true,
    },
  );
  const refreshVcsStatus = useAtomCommand(vcsEnvironment.refreshStatus, handledFailure);
  const sidebarThreadSortOrder = useClientSettings((settings) => settings.sidebarThreadSortOrder);
  const confirmThreadDelete = useClientSettings((settings) => settings.confirmThreadDelete);
  const confirmThreadUnpin = useClientSettings((settings) => settings.confirmThreadUnpin);
  const clearComposerDraftForThread = useComposerDraftStore((store) => store.clearDraftThread);
  const clearProjectDraftThreadById = useComposerDraftStore(
    (store) => store.clearProjectDraftThreadById,
  );
  const clearTerminalUiState = useTerminalUiStateStore((state) => state.clearTerminalUiState);
  const markThreadVisited = useUiStateStore((state) => state.markThreadVisited);
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();

  const isCurrentRouteThread = (target: ScopedThreadRef) => {
    const params = router.state.matches.at(-1)?.params ?? {};
    const current = resolveThreadRouteRef(params);
    return current?.threadId === target.threadId && current.environmentId === target.environmentId;
  };

  const undoFailureTarget = (target: ScopedThreadRef, thread: EnvironmentThreadShell | null) => ({
    failureSubject: [thread?.title, scopedThreadKey(target)].filter(Boolean).join(" · "),
    openThread: () => {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(target),
      });
    },
  });

  const unarchiveThread = async (target: ScopedThreadRef, opts: { navigate?: boolean } = {}) => {
    ThreadUndo.invalidate("archive", scopedThreadKey(target));
    const requestingRouteHref = router.state.location.href;
    const result = await unarchiveThreadMutation(threadRequest(target));
    if (result._tag === "Failure") {
      return result;
    }
    refreshArchivedThreadsForEnvironment(target.environmentId);
    if (opts.navigate) {
      // The reply arrives before the shell stream, and the route sends an unlisted thread home.
      await waitForThreadShell(target);
      if (router.state.location.href !== requestingRouteHref) return result;
      return settlePromise(() =>
        router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(target),
        }),
      );
    }
    return result;
  };

  const archiveThread = async (
    threadRef: ScopedThreadRef,
    opts: { onArchived?: () => void } = {},
  ) => {
    const thread = readThreadShell(threadRef);
    if (!thread) return AsyncResult.success(undefined);
    if (!threadRuntimeCanArchive(thread.runtime)) {
      return threadFailure(ThreadArchiveBlockedError, threadRef);
    }

    const shouldNavigateToDraft = isCurrentRouteThread(threadRef);
    let navigatedDuringArchive = false;
    // The missing-thread redirect can replace this entry before the reply arrives; any other
    // history action while the archive is pending is the user's own choice, which must win.
    const stopWatchingHistory = router.history.subscribe(({ action }) => {
      if (action.type !== "REPLACE") navigatedDuringArchive = true;
    });
    const key = scopedThreadKey(threadRef);
    const expirePlacement = ThreadUndo.captureInvalidation(key, LIST_PLACEMENT_UNDO_KINDS);
    const action = ThreadUndo.begin("archive", key);
    const archiveResult = await archiveThreadMutation(threadRequest(threadRef)).finally(
      stopWatchingHistory,
    );
    if (archiveResult._tag === "Failure") {
      action.finish();
      return archiveResult;
    }
    expirePlacement();
    const wokeAt = threadWokeAt(thread, { now: new Date().toISOString() });
    if (wokeAt !== null) {
      markThreadVisited(scopedThreadKey(threadRef), wokeAt);
    }
    refreshArchivedThreadsForEnvironment(threadRef.environmentId);
    opts.onArchived?.();
    showThreadUndoNotice({
      action: "Archived",
      claim: action,
      undo: () => unarchiveThread(threadRef, { navigate: shouldNavigateToDraft }),
      failureTitle: msg("Failed to undo archive"),
      failureSubject: undoFailureTarget(threadRef, thread).failureSubject,
    });

    if (shouldNavigateToDraft && !navigatedDuringArchive) {
      const navigationResult = await settlePromise(() =>
        handleNewThread(
          readNewThreadProjectRef(scopeProjectRef(thread.environmentId, thread.projectId)),
        ),
      );
      if (navigationResult._tag === "Failure") {
        return navigationResult;
      }
    }
    return archiveResult;
  };

  const deleteThread = async (
    threadRef: ScopedThreadRef,
    opts: { deletedThreadKeys?: ReadonlySet<string> } = {},
  ) => {
    const permissionFailure = threadOperationFailure(threadRef, m);
    if (permissionFailure) return permissionFailure;
    const liveThread = readThreadShell(threadRef);
    const archivedThread = liveThread === null ? readArchivedThreadShell(threadRef) : null;
    const thread = liveThread ?? archivedThread;
    const isSideChat = ({ lineage }: Pick<EnvironmentThreadShell, "lineage">) =>
      lineage.sideChat === true && lineage.parentThreadId === threadRef.threadId;
    const threads = readEnvironmentThreadRefs(threadRef.environmentId).flatMap((ref) => {
      const shell = readThreadShell(ref);
      return shell === null ? [] : [shell];
    });

    const clearDrafts = (
      related: ReadonlyArray<Pick<EnvironmentThreadShell, "id" | "lineage">>,
    ) => {
      releaseComposerDraftUploads(threadRef);
      clearComposerDraftForThread(threadRef);
      // The server deletes the thread's side chats with it.
      for (const id of new Set(related.filter(isSideChat).map((entry) => entry.id))) {
        const sideChatRef = scopeThreadRef(threadRef.environmentId, id);
        releaseComposerDraftUploads(sideChatRef);
        clearComposerDraftForThread(sideChatRef);
        clearDeletedThreadContent(sideChatRef);
      }
    };
    const environmentConfig = appAtomRegistry
      .get(environmentServerConfigsAtom)
      .get(threadRef.environmentId);
    if (!thread) {
      const family = environmentConfig?.shellThreadFamilies
        ? await loadThreadFamily(threadRequest(threadRef))
        : null;
      const result = await deleteThreadMutation(threadRequest(threadRef));
      if (result._tag === "Success") {
        clearDrafts(family?._tag === "Success" ? family.value.threads : threads);
        refreshAfterDelete(threadRef);
        clearTerminalUiState(threadRef);
        clearDeletedThreadPanelState(threadRef);
      }
      return result;
    }

    const archivedThreads =
      archivedThread !== null ? readArchivedThreadShells(threadRef.environmentId) : [];
    const liveThreadIds = new Set(threads.map((entry) => entry.id));
    const knownThreads = [
      ...threads,
      ...archivedThreads.filter((entry) => !liveThreadIds.has(entry.id)),
    ];
    const threadProjectRef = scopeProjectRef(threadRef.environmentId, thread.projectId);
    const threadProject =
      readProject(threadProjectRef) ??
      (archivedThread !== null ? readArchivedProject(threadProjectRef) : null);
    const deletedThreadIds = new Set<ThreadId>();
    for (const key of opts.deletedThreadKeys ?? []) {
      const ref = parseScopedThreadKey(key);
      if (ref?.environmentId === threadRef.environmentId) deletedThreadIds.add(ref.threadId);
    }
    const family =
      environmentConfig?.shellThreadFamilies === true && thread.worktreePath !== null
        ? await loadThreadFamily(threadRequest(threadRef))
        : null;
    const entries =
      family?._tag === "Success" ? [...knownThreads, ...family.value.threads] : knownThreads;
    const removedIds = new Set(deletedThreadIds);
    const visited = new Set<ThreadId>([threadRef.threadId, ...removedIds]);
    // Mirror Orchestrator.liveDeletionCascadeIds: side chats and subagents cascade.
    for (const parentId of visited) {
      for (const { id, lineage } of entries) {
        if (lineage.parentThreadId !== parentId) continue;
        if (lineage.sideChat === true || lineage.relationshipToParent === "subagent") {
          visited.add(id);
          removedIds.add(id);
        }
      }
    }
    const survivingThreads = knownThreads.filter(
      (entry) => entry.id === threadRef.threadId || !removedIds.has(entry.id),
    );
    const readSurvivingLiveThreads = () =>
      readEnvironmentThreadRefs(threadRef.environmentId).flatMap((ref) => {
        const shell = readThreadShell(ref);
        return shell === null || shell.id === threadRef.threadId || removedIds.has(shell.id)
          ? []
          : [shell];
      });
    const findOrphanedWorktreePath = async (
      candidates: ReadonlyArray<Pick<typeof thread, "id" | "worktreePath">>,
    ) => {
      const liveProjects = readProjects().filter(
        (project) => project.environmentId === threadRef.environmentId,
      );
      const archivedProjects =
        archivedThread !== null ? readArchivedProjects(threadRef.environmentId) : [];
      const knownProjects = [...liveProjects, ...archivedProjects];
      const worktreePath = getOrphanedWorktreePathForThread(
        candidates,
        threadRef.threadId,
        knownProjects,
      );
      if (worktreePath === null) {
        return null;
      }
      // A shell that leaves idle subagent children out cannot prove nobody else uses the
      // worktree, so the server's list decides. A failed read keeps the worktree.
      if (environmentConfig?.shellThreadFamilies === true) {
        const occupants = await loadWorktreeThreadIds({
          environmentId: threadRef.environmentId,
          input: { worktreePath },
        });
        return occupants._tag === "Success" &&
          !occupants.value.threadIds.some(
            (threadId) => threadId !== threadRef.threadId && !removedIds.has(threadId),
          )
          ? worktreePath
          : null;
      }
      // Without worktreeThreadIds, deleting an archived thread must re-check a fresh
      // archived snapshot so a concurrent archive on another client keeps its checkout.
      if (archivedThread === null) {
        return worktreePath;
      }
      const freshArchived = await loadArchivedShellSnapshot({
        environmentId: threadRef.environmentId,
        input: {},
      });
      if (freshArchived._tag !== "Success") {
        return null;
      }
      const survivingFreshArchived = freshArchived.value.threads.filter(
        (entry) => entry.id !== threadRef.threadId && !removedIds.has(entry.id),
      );
      const currentLiveProjects = readProjects().filter(
        (project) => project.environmentId === threadRef.environmentId,
      );
      return getOrphanedWorktreePathForThread(
        [...candidates, ...readSurvivingLiveThreads(), ...survivingFreshArchived],
        threadRef.threadId,
        [...knownProjects, ...currentLiveProjects, ...freshArchived.value.projects],
      );
    };
    const orphanedWorktreePath = await findOrphanedWorktreePath(survivingThreads);
    const displayWorktreePath = orphanedWorktreePath
      ? formatWorktreePathForDisplay(orphanedWorktreePath)
      : null;
    const localApi = readLocalApi();
    let canDeleteWorktree = false;
    if (
      orphanedWorktreePath !== null &&
      threadProject !== null &&
      !isScratchProject(threadProject, environmentConfig?.scratchWorkspaceRoot) &&
      localApi
    ) {
      const sessionResult = await loadSessionState(threadRef.environmentId);
      const permissionFailure = threadOperationFailure(threadRef, m);
      if (permissionFailure) return permissionFailure;
      canDeleteWorktree =
        sessionResult._tag === "Success" &&
        sessionGrantsScope(sessionResult.value, AuthSourceControlWriteScope);
    }
    let shouldDeleteWorktree = false;
    const environmentSettings = environmentConfig?.settings;
    const automaticWorktreeCleanup = environmentSettings
      ? resolveWorktreeCleanup(environmentSettings, thread.projectId).worktreeOnDelete
      : false;
    if (canDeleteWorktree && localApi && !automaticWorktreeCleanup) {
      const confirmationResult = await settlePromise(() =>
        localApi.dialogs.confirm(
          [
            m(msg("This thread is the only one linked to this worktree:")),
            displayWorktreePath ?? orphanedWorktreePath,
            "",
            m(msg("Delete the worktree too?")),
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmationResult._tag === "Failure") {
        return confirmationResult;
      }
      shouldDeleteWorktree = confirmationResult.value;
    }

    // Not awaited: a thread's commands run in order, and the delete hides the row at once.
    if (thread.runtime !== null) {
      void stopThreadSession(threadRequest(threadRef));
    }

    const shouldNavigateToFallback = isCurrentRouteThread(threadRef);
    const fallbackThreadId = shouldNavigateToFallback
      ? getFallbackThreadIdAfterDelete({
          threads,
          deletedThreadId: threadRef.threadId,
          deletedThreadIds,
          sortOrder: sidebarThreadSortOrder,
          now: new Date().toISOString(),
          delegatedUnderParent: readDelegatedUnderParent(),
        })
      : null;
    let navigatedDuringDelete = false;
    // The missing-thread redirect and the index draft replace this entry; any other history
    // action while the delete is pending is the user's own choice, which must win.
    const stopWatchingHistory = router.history.subscribe(({ action }) => {
      if (action.type !== "REPLACE") navigatedDuringDelete = true;
    });
    const deleteResult = await deleteThreadMutation(threadRequest(threadRef)).finally(
      stopWatchingHistory,
    );
    if (deleteResult._tag === "Failure") {
      return deleteResult;
    }
    refreshAfterDelete(threadRef);
    clearDrafts(entries);
    clearProjectDraftThreadById(
      scopeProjectRef(threadRef.environmentId, thread.projectId),
      threadRef,
    );
    clearTerminalUiState(threadRef);
    clearDeletedThreadPanelState(threadRef);

    if (shouldNavigateToFallback && !navigatedDuringDelete) {
      const fallbackThread = fallbackThreadId
        ? readThreadShell(scopeThreadRef(threadRef.environmentId, fallbackThreadId))
        : null;
      await navigateAfterThreadDeletion(() =>
        fallbackThread
          ? router.navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                scopeThreadRef(fallbackThread.environmentId, fallbackThread.id),
              ),
              replace: true,
            })
          : router.navigate({ to: "/", replace: true }),
      );
    }

    if (!shouldDeleteWorktree || !orphanedWorktreePath || !threadProject) {
      return deleteResult;
    }
    // Another thread may have joined the worktree while the confirmation was open.
    const survivingLiveThreads = readSurvivingLiveThreads();
    const survivingArchivedThreads =
      archivedThread !== null
        ? readArchivedThreadShells(threadRef.environmentId).filter(
            (shell) => shell.id !== threadRef.threadId && !removedIds.has(shell.id),
          )
        : [];
    const stillOrphaned = await findOrphanedWorktreePath([
      { id: threadRef.threadId, worktreePath: orphanedWorktreePath },
      ...survivingLiveThreads,
      ...survivingArchivedThreads,
    ]);
    if (stillOrphaned === null) {
      return deleteResult;
    }

    const removeResult = readEnvironmentScope(threadRef.environmentId, AuthSourceControlWriteScope)
      ? await removeWorktree({
          environmentId: threadRef.environmentId,
          input: {
            cwd: threadProject.workspaceRoot,
            path: orphanedWorktreePath,
            force: true,
          },
        })
      : AsyncResult.failure(
          Cause.fail(
            new EnvironmentAuthorizationError({
              message: m(msg("This connection can no longer remove worktrees.")),
              requiredScope: AuthSourceControlWriteScope,
            }),
          ),
        );
    const refreshResult =
      removeResult._tag === "Success"
        ? await refreshVcsStatus({
            environmentId: threadRef.environmentId,
            input: { cwd: threadProject.workspaceRoot },
          })
        : null;
    const cleanupFailure =
      removeResult._tag === "Failure"
        ? removeResult
        : refreshResult?._tag === "Failure"
          ? refreshResult
          : null;
    if (cleanupFailure) {
      const removalFailed = removeResult._tag === "Failure";
      const error = squashAtomCommandFailure(cleanupFailure);
      const message = thrownErrorMessage(error, m) ?? m(msg("An error occurred."));
      console.error("Worktree cleanup failed after thread deletion", {
        threadId: threadRef.threadId,
        projectCwd: threadProject.workspaceRoot,
        worktreePath: orphanedWorktreePath,
        error,
      });
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: removalFailed
            ? m(msg("Failed to delete worktree"))
            : m(msg("Worktree deleted, but Git status refresh failed")),
          description: removalFailed
            ? m(
                msg`Could not remove ${{ path: displayWorktreePath ?? orphanedWorktreePath }}. ${{ message }}`,
              )
            : message,
        }),
      );
      // Cleanup has its own toast; reporting its failure would falsely imply deletion failed.
    }
    return deleteResult;
  };

  const sendUnsettle = async (target: ScopedThreadRef, restoreUnsettledAt?: string | null) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return threadFailure(ThreadSettlementUnsupportedError, target);
    }
    // reason "user" pins active until real activity, suppressing auto-settle.
    return unsettleThreadMutation({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        reason: "user",
        ...(restoreUnsettledAt === undefined ? {} : { restoreUnsettledAt }),
      },
    });
  };

  const unsettleThread = async (target: ScopedThreadRef, restoreUnsettledAt?: string | null) => {
    ThreadUndo.invalidate("settle", scopedThreadKey(target));
    return sendUnsettle(target, restoreUnsettledAt);
  };

  const setThreadAutoSettle = async (target: ScopedThreadRef, enabled: boolean) => {
    if (!readEnvironmentSupportsAutoSettleOptOut(target.environmentId)) {
      return threadFailure(ThreadAutoSettleOptOutUnsupportedError, target);
    }
    return setThreadAutoSettleMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, enabled },
    });
  };

  const sendPin = async (target: ScopedThreadRef, opts: { orderKey?: string | null } = {}) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return threadFailure(ThreadPinningUnsupportedError, target);
    }
    const orderKey =
      opts.orderKey === undefined ? topOfPinnedRunOrderKey() : (opts.orderKey ?? undefined);
    return pinThreadMutation({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        ...(orderKey !== undefined ? { orderKey } : {}),
      },
    });
  };

  const pinThread = async (target: ScopedThreadRef, opts: { orderKey?: string } = {}) => {
    expireThreadUndos(target, LIST_PLACEMENT_UNDO_KINDS);
    const result = await sendPin(target, opts);
    if (result._tag === "Success") announce(m(msg("Pinned 1 thread")));
    return result;
  };

  const unpinThread = async (target: ScopedThreadRef) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return threadFailure(ThreadPinningUnsupportedError, target);
    }
    const thread = readThreadShell(target);
    const undoPlan = ThreadUndo.planThreadUndo("unpin", thread);
    const action = ThreadUndo.begin("pin", scopedThreadKey(target));
    const result = await unpinThreadMutation(threadRequest(target));
    if (result._tag === "Success" && action.isCurrent()) {
      const current = guardThreadUndo(target, action, { action: "unpin", before: thread });
      showThreadUndoNotice({
        action: "Unpinned",
        claim: action,
        undo: () => runUndoPlan(target, undoPlan, current),
        failureTitle: msg("Failed to undo unpin"),
        ...undoFailureTarget(target, thread),
      });
    } else {
      action.finish();
    }
    return result;
  };

  const settleThread = async (target: ScopedThreadRef) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return threadFailure(ThreadSettlementUnsupportedError, target);
    }
    const thread = readThreadShell(target);
    const nowIso = new Date().toISOString();
    const wokeAt = thread ? threadWokeAt(thread, { now: nowIso }) : null;
    const undoPlan = ThreadUndo.planThreadUndo("settle", thread);
    const key = scopedThreadKey(target);
    const expirePlacement = ThreadUndo.captureInvalidation(key, ["pin", "snooze"]);
    const action = ThreadUndo.begin("settle", key);
    const result = await settleThreadMutation(threadRequest(target));
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    if (wokeAt !== null) {
      markThreadVisited(scopedThreadKey(target), wokeAt);
    }
    if (!action.isCurrent()) return result;
    expirePlacement();
    const current = guardThreadUndo(target, action, { action: "settle" });
    showThreadUndoNotice({
      action: "Settled",
      claim: action,
      undo: () => runUndoPlan(target, undoPlan, current),
      failureTitle: msg("Failed to undo settle"),
      ...undoFailureTarget(target, thread),
    });
    return result;
  };

  const requestUnpinConfirmation = (message: string) => {
    const localApi = readLocalApi();
    return requestThreadUnpinConfirmation({
      enabled: confirmThreadUnpin,
      message,
      confirm: localApi ? (text) => localApi.dialogs.confirm(text) : null,
    });
  };

  /** Asks once for a whole group; pass the result to confirmAndUnpinThread for each member. */
  const requestThreadGroupUnpinConfirmation = (groupName: string) =>
    requestUnpinConfirmation(
      [
        m(msg`Unpin group "${{ name: groupName }}"?`),
        m(msg("This will move the group's threads out of your pinned section.")),
      ].join("\n"),
    );

  const requestThreadsUnpinConfirmation = (count: number) =>
    requestUnpinConfirmation(
      [
        m(
          msg`${plural(
            { count },
            { one: part`Unpin ${{ count }} thread?`, other: part`Unpin ${{ count }} threads?` },
          )}`,
        ),
        m(msg("This will move these threads out of your pinned section.")),
      ].join("\n"),
    );

  const confirmAndUnpinThread = async (
    target: ScopedThreadRef,
    confirmation?: ReturnType<typeof requestUnpinConfirmation>,
  ) => {
    const permissionFailure = threadOperationFailure(target, m);
    if (permissionFailure) return permissionFailure;
    const title = readThreadShell(target)?.title;
    const confirmationResult = await (confirmation ??
      requestUnpinConfirmation(
        [
          title === undefined
            ? m(msg('Unpin thread "this thread"?'))
            : m(msg`Unpin thread "${{ title }}"?`),
          m(msg("This will move the thread out of your pinned section.")),
        ].join("\n"),
      ));
    if (confirmationResult._tag === "Failure") {
      return confirmationResult;
    }
    if (!confirmationResult.value) {
      return AsyncResult.success(null);
    }
    return unpinThread(target);
  };

  const reorderPinnedThread = async (target: ScopedThreadRef, orderKey: string) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return threadFailure(ThreadPinReorderUnsupportedError, target);
    }
    ThreadUndo.invalidate("pin", scopedThreadKey(target));
    return reorderPinnedThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, orderKey },
    });
  };

  const reorderActiveThread = async (target: ScopedThreadRef, orderKey: string) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return threadFailure(ThreadActiveReorderUnsupportedError, target);
    }
    return reorderActiveThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, orderKey },
    });
  };

  const unsnoozeThread = async (target: ScopedThreadRef) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return threadFailure(ThreadSnoozeUnsupportedError, target);
    }
    ThreadUndo.invalidate("snooze", scopedThreadKey(target));
    return unsnoozeThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, reason: "user" },
    });
  };

  const snoozeThread = async (target: ScopedThreadRef, snoozedUntil: string) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return threadFailure(ThreadSnoozeUnsupportedError, target);
    }
    const thread = readThreadShell(target);
    if (thread && !canSnooze(thread, { now: new Date().toISOString() })) {
      return threadFailure(ThreadSnoozeBlockedError, target);
    }
    // Read before the snooze replaces it: Undo puts an earlier wake time back.
    const undoPlan = ThreadUndo.planThreadUndo(
      "snooze",
      thread?.snoozedUntil === snoozedUntil ? null : thread,
    );
    const key = scopedThreadKey(target);
    const expirePlacement = ThreadUndo.captureInvalidation(key, ["pin", "settle"]);
    const action = ThreadUndo.begin("snooze", key);
    const result = await snoozeThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, snoozedUntil },
    });
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    if (!action.isCurrent()) return result;
    expirePlacement();
    const current = guardThreadUndo(target, action, { action: "snooze", until: snoozedUntil });
    showThreadUndoNotice({
      action: "Snoozed",
      claim: action,
      undo: () => runUndoPlan(target, undoPlan, current),
      failureTitle:
        undoPlan[0].action === "snooze"
          ? msg("Failed to undo snooze")
          : msg("Failed to wake thread"),
      ...undoFailureTarget(target, thread),
    });
    return result;
  };

  const runUndoPlan = (
    target: ScopedThreadRef,
    plan: ThreadUndo.ThreadUndoPlan,
    current: (step: ThreadUndo.ThreadUndoStep) => boolean,
  ) => {
    let cancelledOnDevice = false;
    return ThreadUndo.executeThreadUndo<AtomCommandResult<unknown, unknown>>(
      plan,
      async (step) => {
        if (
          cancelledOnDevice &&
          !ThreadUndo.restoresAfterDeviceCancel(step, readThreadShell(target))
        ) {
          return AsyncResult.success(undefined);
        }
        if (!current(step)) return AsyncResult.failure(Cause.interrupt());
        switch (step.action) {
          case "unsettle": {
            const result = await sendUnsettle(target, step.restoreUnsettledAt);
            cancelledOnDevice =
              result._tag === "Success" && ThreadUndo.cancelledOnDevice(result.value);
            return result;
          }
          case "unsnooze":
            return unsnoozeThread(target);
          case "pin":
            return sendPin(target, step.orderKey === undefined ? {} : { orderKey: step.orderKey });
          case "reorderActive":
            return reorderActiveThread(target, step.orderKey);
          case "snooze": {
            const result = await ThreadUndo.restoreSnooze(plan, step, () =>
              snoozeThreadMutation({
                environmentId: target.environmentId,
                input: { threadId: target.threadId, snoozedUntil: step.snoozedUntil },
              }),
            );
            if (result === "wake") return unsnoozeThread(target);
            return result === "skip" ? AsyncResult.success(undefined) : result;
          }
        }
      },
      (result) => result._tag === "Success",
      async (placement, restoreSnooze) => {
        if (placement._tag !== "Failure" || isAtomCommandInterrupted(placement)) return placement;
        const snooze = await restoreSnooze();
        if (snooze._tag !== "Failure" || isAtomCommandInterrupted(snooze)) return placement;
        const errors = [squashAtomCommandFailure(placement), squashAtomCommandFailure(snooze)];
        const message = errors.map(
          (error) => thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
        );
        return AsyncResult.failure(Cause.fail(new AggregateError(errors, message.join(" · "))));
      },
    );
  };

  const confirmAndDeleteThread = async (target: ScopedThreadRef, knownTitle?: string) => {
    const permissionFailure = threadOperationFailure(target, m);
    if (permissionFailure) return permissionFailure;
    const localApi = readLocalApi();
    const thread = readThreadShell(target);

    if (confirmThreadDelete && localApi) {
      const title = thread?.title ?? knownTitle ?? readArchivedThreadShell(target)?.title ?? null;
      const confirmationResult = await settlePromise(() =>
        localApi.dialogs.confirm(
          [
            title === null
              ? m(msg('Delete thread "this thread"?'))
              : m(msg`Delete thread "${{ title }}"?`),
            m(msg("This permanently clears conversation history for this thread.")),
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmationResult._tag === "Failure") {
        return confirmationResult;
      }
      if (!confirmationResult.value) {
        return AsyncResult.success(undefined);
      }
    }

    return deleteThread(target);
  };

  return {
    archiveThread,
    unarchiveThread,
    deleteThread,
    confirmAndDeleteThread,
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    requestThreadGroupUnpinConfirmation,
    requestThreadsUnpinConfirmation,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread: (target: ScopedThreadRef) => {
      void markThreadUnread(target).then((result) => {
        if (result._tag === "Success") return;
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not mark thread unread")),
            description:
              thrownErrorMessage(squashAtomCommandFailure(result), m) ??
              m(msg("An error occurred.")),
          }),
        );
      });
    },
    markThreadUnreadWithResult: markThreadUnread,
    setThreadAutoSettle,
  };
}
