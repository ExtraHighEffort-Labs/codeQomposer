import { createChildThreadApprovalsAtom } from "@t3tools/client-runtime/state/thread-requests";
import { useAtomValue } from "@effect/atom-react";
import {
  enabledEnvironmentIds,
  type EnvironmentCatalogState,
} from "@t3tools/client-runtime/state/connections";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadShellAtoms,
  createEnvironmentThreadStateAtoms,
  startIdleThreadPageSaver,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  createOlderSettledThreadAtoms,
  createThreadEnvironmentAtoms,
  createThreadFamilyAtoms,
  type ThreadSyncError,
} from "@t3tools/client-runtime/state/threads";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { isBranchPullRequestLinkedElsewhere } from "@t3tools/client-runtime/thread-pull-requests";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { useState } from "react";
import * as Stream from "effect/Stream";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentCatalog } from "../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";
import { environmentShell } from "./shell";
import { environmentPresentations } from "./presentation";

export const threadFamilies = createThreadFamilyAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const olderSettledThreads = createOlderSettledThreadAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const threadEnvironment = createThreadEnvironmentAtoms(
  connectionAtomRuntime,
  threadFamilies.snapshotAtom,
  environmentShell.commandHistoryAtom,
);
const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime);
export const environmentThreadStateAtom = environmentThreads.stateAtom;
export const environmentThreadDetails = createEnvironmentThreadDetailAtoms(
  environmentThreads.stateAtom,
);

// The host can finish a message's run before its dispatch reply arrives. An ended run proves the
// host took the message, so the send settles instead of holding the composer and the thread's queue.
export const startComposerTurn: typeof threadEnvironment.startTurn = {
  label: threadEnvironment.startTurn.label,
  run: (registry, target) => {
    const dispatch = threadEnvironment.startTurn.run(registry, target);
    const { environmentId, input } = target;
    if (input.bootstrap) return dispatch;
    const runEnded = AtomRegistry.toStream(
      registry,
      environmentThreadDetails.stateAtom({ environmentId, threadId: input.threadId }),
    ).pipe(
      Stream.filter((state) =>
        Option.exists(state.data, (thread) =>
          thread.runs.some(
            (run) => run.userMessageId === input.message.messageId && run.completedAt !== null,
          ),
        ),
      ),
      Stream.runHead,
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.never,
          onSome: ({ sequence }) => Effect.succeed({ sequence }),
        }),
      ),
    );
    return Effect.raceFirst(dispatch, runEnded);
  },
};

export const environmentThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  shellStateAtom: environmentShell.stateValueAtom,
  threadFamilyAtom: threadFamilies.familyAtom,
  hiddenThreadTagsAtom: serverEnvironment.hiddenThreadTagsAtom,
  threadGroupsEnabledAtom: serverEnvironment.threadGroupsEnabledAtom,
});
export const childThreadApprovalsAtom = createChildThreadApprovalsAtom({
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});

const EMPTY_THREAD_STATE_ATOM = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE)).pipe(
  Atom.withLabel("web-environment-thread:empty"),
);

export function readThreadForPlan(ref: { environmentId: EnvironmentId; threadId: ThreadId }) {
  const state = AsyncResult.getOrElse(
    appAtomRegistry.get(environmentThreads.stateAtom(ref.environmentId, ref.threadId)),
    () => EMPTY_ENVIRONMENT_THREAD_STATE,
  );
  return Option.getOrNull(state.data);
}

/** One value read from a conversation, so the view renders again only when that value changes. */
export function useThreadForPlan<T>(
  ref: { environmentId: EnvironmentId; threadId: ThreadId } | null,
  select: (projection: ReturnType<typeof readThreadForPlan>) => T,
): T {
  return useAtomValue(
    ref === null
      ? EMPTY_THREAD_STATE_ATOM
      : environmentThreads.stateAtom(ref.environmentId, ref.threadId),
    (result) =>
      select(
        Option.getOrNull(AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE).data),
      ),
  );
}

export function useEnvironmentThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): EnvironmentThreadState {
  const result = useAtomValue(
    environmentId !== null && threadId !== null
      ? environmentThreads.stateAtom(environmentId, threadId)
      : EMPTY_THREAD_STATE_ATOM,
  );
  const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
  return state;
}

/** Whether another thread on this thread's shared checkout linked the branch pull request. */
export function useBranchPullRequestLinkedElsewhere(
  environmentId: EnvironmentId,
  thread: Pick<EnvironmentThreadShell, "projectId" | "worktreePath" | "pullRequests"> | null,
  pr: { readonly url: string; readonly number: number } | null | undefined,
): boolean {
  return useAtomValue(
    threadEnvironment.snapshotAtom(environmentId),
    (snapshot) =>
      snapshot !== null &&
      thread !== null &&
      pr != null &&
      isBranchPullRequestLinkedElsewhere(snapshot.threads, thread, pr),
  );
}

/**
 * Whether loading a conversation's messages failed. Held from the first failure until they arrive,
 * since the client keeps retrying on its own and clears the error while each attempt runs.
 */
export function useThreadLoadFailure(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): {
  readonly failed: boolean;
  readonly error: ThreadSyncError | null;
  readonly retry: () => void;
} {
  const state = useEnvironmentThread(environmentId, threadId);
  const key = environmentId !== null && threadId !== null ? `${environmentId}:${threadId}` : null;
  const waiting = key !== null && Option.isNone(state.data) && state.status !== "deleted";
  const [last, setLast] = useState<{ key: string; error: ThreadSyncError } | null>(null);
  const error = Option.getOrNull(state.error);
  const held = last?.key === key ? last : null;
  const next =
    waiting && error !== null && held?.error.message !== error.message
      ? { key, error }
      : waiting
        ? held
        : null;
  if (next !== last) setLast(next);
  return {
    failed: next !== null,
    error: next?.error ?? null,
    // A fresh subscription reads the conversation again at once instead of after the backoff.
    retry: () => {
      if (environmentId !== null && threadId !== null) {
        appAtomRegistry.refresh(environmentThreads.stateAtom(environmentId, threadId));
      }
    },
  };
}

const isRunning = (status: string) =>
  status === "preparing" || status === "queued" || status === "starting" || status === "running";

type RunningThreads = ReadonlyMap<ThreadId, RunId | null>;
type KeptThreads = ReadonlyMap<EnvironmentId, RunningThreads>;

function isDetailDone<E>(
  result: AsyncResult.AsyncResult<EnvironmentThreadState, E>,
  runId: RunId | null,
): boolean {
  if (!AsyncResult.isSuccess(result)) return true;
  const { status, data, error } = result.value;
  if (status === "deleted" || Option.isSome(error)) return true;
  // The detail stream can still be live on the previous turn when the shell finishes this one.
  return (
    status === "live" &&
    !Option.exists(data, (thread) => thread.runs.some((run) => isRunning(run.status))) &&
    (runId === null || Option.exists(data, (thread) => thread.runs.some((run) => run.id === runId)))
  );
}

/**
 * Keep-alive only targets desktop-managed local backends (primary and local WSL):
 * local loopback streams preserve instant thread switches without burning wire
 * bandwidth on remote, relay, or SSH-tunnel environments.
 */
export function localKeepAliveEnvironmentIds(
  catalog: EnvironmentCatalogState,
): ReadonlyArray<EnvironmentId> {
  const environmentIds: Array<EnvironmentId> = [];
  for (const environmentId of enabledEnvironmentIds(catalog)) {
    const entry = catalog.entries.get(environmentId);
    if (
      entry !== undefined &&
      (entry.target._tag === "PrimaryConnectionTarget" ||
        isDesktopLocalConnectionTarget(entry.target))
    ) {
      environmentIds.push(environmentId);
    }
  }
  return environmentIds;
}

export function createLocalKeepAliveEnvironmentIdsAtom(
  catalogValueAtom: Atom.Atom<EnvironmentCatalogState>,
) {
  let previous: ReadonlyArray<EnvironmentId> = [];
  return Atom.make((get): ReadonlyArray<EnvironmentId> => {
    const next = localKeepAliveEnvironmentIds(get(catalogValueAtom));
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel("web-local-keep-alive-environment-ids"));
}

/** Keeps stopped threads mounted until their independent detail stream is live and also reports stopped. */
export function createRunningThreadKeepAliveAtom<E>(input: {
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status" | "latestRunId">>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
}) {
  const runningThreadsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: RunningThreads = new Map();
    return Atom.make((get) => {
      const running = new Map<ThreadId, RunId | null>();
      let changed = false;
      for (const thread of get(input.threadsAtom(environmentId))) {
        if (!isRunning(thread.status)) continue;
        running.set(thread.id, thread.latestRunId);
        if (previous.get(thread.id) !== thread.latestRunId) changed = true;
      }
      if (changed || previous.size !== running.size) previous = running;
      return previous;
    }).pipe(Atom.withLabel(`web-running-thread-ids:${environmentId}`));
  });

  return Atom.make((get): KeptThreads => {
    const previous = Option.getOrUndefined(get.self<KeptThreads>());
    const kept = new Map<EnvironmentId, RunningThreads>();
    for (const environmentId of get(input.environmentIdsAtom)) {
      const threads = new Map(get(runningThreadsAtom(environmentId)));
      for (const [threadId, runId] of previous?.get(environmentId) ?? []) {
        if (threads.has(threadId)) continue;
        const stateAtom = input.stateAtom(environmentId, threadId);
        // A get dependency would hold stopped streams open until another change rebuilds this atom.
        if (isDetailDone(get.once(stateAtom), runId)) continue;
        threads.set(threadId, runId);
        get.subscribe(stateAtom, (state) => {
          if (isDetailDone(state, runId)) get.refreshSelf();
        });
      }
      for (const threadId of threads.keys()) get.mount(input.stateAtom(environmentId, threadId));
      kept.set(environmentId, threads);
    }
    return kept;
  }).pipe(Atom.withLabel("web-running-thread-keep-alive"));
}

export const runningThreadKeepAliveAtom = createRunningThreadKeepAliveAtom({
  environmentIdsAtom: createLocalKeepAliveEnvironmentIdsAtom(environmentCatalog.catalogValueAtom),
  threadsAtom: environmentThreadShells.environmentThreadsAtom,
  stateAtom: environmentThreads.stateAtom,
});

/** Saves each listed thread's latest page as it stops working, whatever screen shows. */
export const installIdleThreadPages = () =>
  startIdleThreadPageSaver({
    registry: appAtomRegistry,
    threadsAtom: environmentThreadShells.liveNavigationThreadShellsAtom,
    save: ({ environmentId, threadId }) =>
      void runAtomCommand(
        appAtomRegistry,
        threadEnvironment.saveLatestPage,
        { environmentId, input: { threadId } },
        { reportFailure: false },
      ),
  });
