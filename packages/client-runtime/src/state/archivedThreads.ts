import {
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ArchivedShellSnapshot,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { threadDisplayTitle } from "@t3tools/shared/localNaming";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { pipe } from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import { AsyncResult, Atom } from "effect/reactivity";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { request } from "../rpc/client.ts";
import { threadKey } from "./entities.ts";
import { createEnvironmentQueryAtomFamily } from "./runtime.ts";
import type { EnvironmentShellState } from "./shell.ts";
import { hiddenThreadKeys, type TagFilteredEnvironment } from "./threadTagFilter.ts";

export interface ArchivedSnapshotEntry {
  readonly environmentId: EnvironmentId;
  readonly snapshot: OrchestrationV2ArchivedShellSnapshot;
}

export interface ArchivedThreadSnapshotsState {
  readonly snapshots: ReadonlyArray<ArchivedSnapshotEntry>;
  readonly error: string | null;
  readonly isLoading: boolean;
}

const ARCHIVED_THREADS_ENVIRONMENT_KEY_SEPARATOR = "\u001f";
const environmentIdOrder = Order.String as Order.Order<EnvironmentId>;

export function makeArchivedThreadsEnvironmentKey(
  environmentIds: ReadonlyArray<EnvironmentId>,
): string {
  return pipe(environmentIds, Arr.sort(environmentIdOrder), (sortedEnvironmentIds) =>
    sortedEnvironmentIds.join(ARCHIVED_THREADS_ENVIRONMENT_KEY_SEPARATOR),
  );
}

export function parseArchivedThreadsEnvironmentKey(key: string): ReadonlyArray<EnvironmentId> {
  if (key.length === 0) {
    return [];
  }
  return pipe(
    key.split(ARCHIVED_THREADS_ENVIRONMENT_KEY_SEPARATOR),
    Arr.map((environmentId) => EnvironmentId.make(environmentId)),
  );
}

/** Archive lists read these rows as stored, without the presentation open threads go through. */
function withDisplayTitles(
  snapshot: OrchestrationV2ArchivedShellSnapshot,
): OrchestrationV2ArchivedShellSnapshot {
  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) => {
      const title = threadDisplayTitle(thread);
      return title === thread.title ? thread : { ...thread, title };
    }),
  };
}

export function createArchivedThreadSnapshotsAtomFamily<E>(options: {
  readonly getSnapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2ArchivedShellSnapshot, E>>;
  readonly hiddenThreadTagsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<string> | null>;
  /** Live threads the tag filter hides, so archived children of hidden parents stay hidden. */
  readonly hiddenThreadKeysAtom: Atom.Atom<ReadonlySet<string>>;
  /** Live threads, so archived children of loaded, visible parents stay visible. */
  readonly liveThreadRefsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  /** Whether any connected environment hides tags, including ones outside this archive's scope. */
  readonly anyEnvironmentHidingAtom: Atom.Atom<boolean>;
  readonly labelPrefix: string;
}) {
  return Atom.family((environmentKey: string) =>
    Atom.make((get): ArchivedThreadSnapshotsState => {
      const snapshots: ArchivedSnapshotEntry[] = [];
      const environments: TagFilteredEnvironment[] = [];
      let error: string | null = null;
      let isLoading = false;

      for (const environmentId of parseArchivedThreadsEnvironmentKey(environmentKey)) {
        const result = get(options.getSnapshotAtom(environmentId));
        isLoading ||= result.waiting;

        const snapshot = AsyncResult.getOrElse(result, () => null);
        if (snapshot !== null) {
          snapshots.push({ environmentId, snapshot: withDisplayTitles(snapshot) });
        }
        // A page that has not arrived still counts, so its tags apply to children elsewhere.
        environments.push({
          environmentId,
          threads: snapshot?.threads ?? [],
          hiddenTags: get(options.hiddenThreadTagsAtom(environmentId)),
        });

        if (error === null && result._tag === "Failure") {
          error = "Failed to load archived threads.";
        }
      }

      // One pass over every environment's page, so archived tasks follow parents archived elsewhere.
      // Any connected machine may hide an unloaded parent, so the global flag decides, not the scope.
      const hidingAnywhere = get(options.anyEnvironmentHidingAtom);
      const live = new Set(get(options.liveThreadRefsAtom).map(threadKey));
      const hidden = hiddenThreadKeys(
        environments,
        get(options.hiddenThreadKeysAtom),
        hidingAnywhere ? live : undefined,
        hidingAnywhere,
      );
      // Unarchiving is not a shell removal, so this page is not refetched when another client
      // unarchives a thread; the thread is live again and no longer belongs here.
      const shown = (environmentId: EnvironmentId, thread: { readonly id: ThreadId }) => {
        const key = threadKey({ environmentId, threadId: thread.id });
        return !hidden.has(key) && !live.has(key);
      };
      if (
        snapshots.every(({ environmentId, snapshot }) =>
          snapshot.threads.every((thread) => shown(environmentId, thread)),
        )
      ) {
        return { snapshots, error, isLoading };
      }
      return {
        snapshots: snapshots.map(({ environmentId, snapshot }) => ({
          environmentId,
          snapshot: {
            ...snapshot,
            threads: snapshot.threads.filter((thread) => shown(environmentId, thread)),
          },
        })),
        error,
        isLoading,
      };
    }).pipe(Atom.withLabel(`${options.labelPrefix}:${environmentKey}`)),
  );
}

// A burst of archives costs one count read.
const COUNT_REREAD_DELAY = "500 millis";

export type ArchivedThreadCounts = ReadonlyMap<ProjectId, number>;

/**
 * Each environment's archived threads per project, read again as its shell changes. Null without a
 * current answer: before this session's first snapshot, or after a failed read.
 */
export function createArchivedThreadCountAtoms<R, ER, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  shellStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentShellState, E>>,
) {
  const countReadAtom = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:orchestration:archived-thread-counts",
    staleTimeMs: Number.POSITIVE_INFINITY,
    // A newer key unmounts this read; with no idle time its wait is interrupted before the RPC.
    idleTtlMs: 0,
    execute: Effect.fn("ArchivedThreads.readCounts")(function* (_: { readonly key: string }) {
      yield* Effect.sleep(COUNT_REREAD_DELAY);
      return yield* request(ORCHESTRATION_V2_WS_METHODS.getArchivedThreadCounts, {});
    }),
  });

  return Atom.family((environmentId: EnvironmentId) => {
    let answered: ArchivedThreadCounts | null = null;
    let answeredFrom: unknown = null;
    return Atom.make((get): ArchivedThreadCounts | null => {
      const state = AsyncResult.getOrElse(get(shellStateAtom(environmentId)), () => null);
      if (state === null || state.generation === 0 || Option.isNone(state.snapshot)) return null;
      let lastRemoval = 0;
      for (const sequence of state.removedAt.values()) {
        lastRemoval = Math.max(lastRemoval, sequence);
      }
      // Archiving and deleting arrive as removals, a restore as one more row, and whatever was
      // missed while away with the next snapshot.
      const key = `${state.generation}:${lastRemoval}:${state.snapshot.value.threads.length}`;
      const result = get(countReadAtom({ environmentId, input: { key } }));
      if (AsyncResult.isFailure(result)) {
        answered = answeredFrom = null;
      } else if (AsyncResult.isSuccess(result) && result.value !== answeredFrom) {
        answeredFrom = result.value;
        answered = new Map(result.value.counts.map(({ projectId, count }) => [projectId, count]));
      }
      return answered;
    }).pipe(Atom.withLabel(`environment-archived-thread-counts:${environmentId}`));
  });
}

/** Archived threads in scope, or null unless every environment answered: a part is no total. */
export function totalArchivedThreads(input: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly counts: ReadonlyMap<EnvironmentId, ArchivedThreadCounts | null>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
}): number | null {
  let total = 0;
  for (const environmentId of input.environmentIds) {
    const counts = input.counts.get(environmentId);
    if (!counts) return null;
    for (const [projectId, count] of counts) {
      if (input.scopedProjectKeys?.has(`${environmentId}:${projectId}`) === false) continue;
      total += count;
    }
  }
  return total;
}
