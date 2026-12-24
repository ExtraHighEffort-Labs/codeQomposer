// oxlint-disable effecttsgo/global-timers -- The wake debounce runs in an atom subscription, outside an Effect runtime.
import {
  type EnvironmentId,
  type PreviewVersion,
  type ScopedThreadRef,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedThreadKey } from "../environment/scoped.ts";
import { request, requestGuarded } from "../rpc/client.ts";
import type { ThreadRunSummary } from "./models.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Images kept after their last reader leaves. A frame is at most 6 MiB of data URL text. */
export const PREVIEW_VERSION_IMAGE_CACHE = { maxEntries: 8, maxChars: 24 * 1024 * 1024 } as const;
// Long enough for a remount in the same interaction; the keep cache holds images past it.
const IMAGE_IDLE_TTL_MS = 1_000;
// Returning to a tab fires visibilitychange and then focus.
const WAKE_DEBOUNCE_MS = 250;

/** Answers to two captures of one version can arrive out of order, and each only adds a size. */
function withShownCaptures(saved: PreviewVersion, shown: PreviewVersion): PreviewVersion {
  const kept = (shown.captures ?? []).filter(
    (capture) =>
      !saved.captures?.some(
        (next) => next.device === capture.device && next.region === capture.region,
      ),
  );
  return kept.length === 0 ? saved : { ...saved, captures: [...(saved.captures ?? []), ...kept] };
}

/** Newest first, as the server lists them. A retried save answers with the version it stored. */
function withSavedVersion(
  versions: ReadonlyArray<PreviewVersion>,
  saved: PreviewVersion,
): ReadonlyArray<PreviewVersion> {
  return versions.some((version) => version.id === saved.id)
    ? versions.map((version) =>
        version.id === saved.id ? withShownCaptures(saved, version) : version,
      )
    : [saved, ...versions];
}

/** Shows a written value until the source's next settled answer replaces it. */
function patchable<A, E>(source: Atom.Atom<AsyncResult.AsyncResult<A, E>>) {
  return Atom.writable(
    (get) => {
      const result = get(source);
      if (result._tag === "Success" && !result.waiting) return result;
      const previous = get.self<AsyncResult.AsyncResult<A, E>>();
      const value = Option.flatMap(previous, AsyncResult.value);
      if (Option.isNone(value)) return result;
      return result._tag === "Failure"
        ? AsyncResult.failureWithPrevious(result.cause, { previous, waiting: result.waiting })
        : AsyncResult.success<A, E>(value.value, result);
    },
    (context, value: AsyncResult.AsyncResult<A, E>) => context.setSelf(value),
    (refresh) => refresh(source),
  );
}

interface KeptImage {
  readonly release: () => void;
  readonly size: number;
}

export function createPreviewVersionAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: {
    /** Calls `wake` when the user comes back to this client; another may have saved meanwhile. */
    readonly subscribeWake?: (wake: () => void) => () => void;
    /** Another client saves a version after its run finishes. */
    readonly threadShellAtom?: (ref: ScopedThreadRef) => Atom.Atom<{
      readonly latestRun: Pick<ThreadRunSummary, "runId" | "completedAt"> | null;
    } | null>;
  } = {},
) {
  // Counted outside the atom so a rebuilt node never repeats a value a list was read under.
  let wakes = 0;
  const wake = Atom.make((get) => {
    const subscribeWake = options.subscribeWake;
    if (subscribeWake !== undefined) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const unsubscribe = subscribeWake(() => {
        clearTimeout(timer);
        timer = setTimeout(() => get.setSelf(++wakes), WAKE_DEBOUNCE_MS);
      });
      get.addFinalizer(() => {
        clearTimeout(timer);
        unsubscribe();
      });
    }
    return wakes;
  }).pipe(Atom.withLabel("environment-data:preview-versions:wake"));

  // Changes when the user returns or a run of the thread finishes. It holds the last finished
  // run while the next one works, so starting a run reads nothing.
  const listSignal = (ref: ScopedThreadRef) => {
    const shell = options.threadShellAtom?.(ref);
    let finished: string | null = null;
    return Atom.make((get) => {
      const run = shell === undefined ? null : (get(shell)?.latestRun ?? null);
      if (run?.completedAt != null) finished = `${run.runId}@${run.completedAt}`;
      return `${get(wake)}:${finished}`;
    }).pipe(
      Atom.withLabel(`environment-data:preview-versions:list-signal:${scopedThreadKey(ref)}`),
    );
  };

  const listQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:preview-versions:list",
    tag: WS_METHODS.previewVersionList,
    // Called once per thread's cached list, so each list holds its own signal.
    refreshTrigger: ({ environmentId, input }) =>
      listSignal({ environmentId, threadId: input.threadId }),
  });
  const shownList = Atom.family((source: ReturnType<typeof listQuery>) => patchable(source));
  const list = (target: Parameters<typeof listQuery>[0]) => shownList(listQuery(target));

  const image = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:preview-versions:image",
    tag: WS_METHODS.previewVersionRead,
    // A version's image never changes, so a held answer is never read again, even after a reconnect.
    staleTimeMs: Number.POSITIVE_INFINITY,
    idleTtlMs: IMAGE_IDLE_TTL_MS,
    execute: (input, _emit, previous) =>
      Option.isSome(previous)
        ? Effect.succeed(previous.value)
        : request(WS_METHODS.previewVersionRead, input),
  });

  const keptByRegistry = new WeakMap<AtomRegistry.AtomRegistry, Map<object, KeptImage>>();
  /** Keeps a shown image after its readers leave, releasing the least recently shown past the bound. */
  const keepImage = (
    registry: AtomRegistry.AtomRegistry,
    atom: ReturnType<typeof image>,
    size: number,
  ) => {
    let kept = keptByRegistry.get(registry);
    if (kept === undefined) {
      kept = new Map();
      keptByRegistry.set(registry, kept);
    }
    const entry = kept.get(atom) ?? { release: registry.mount(atom), size };
    kept.delete(atom);
    kept.set(atom, entry);
    let total = 0;
    for (const { size } of kept.values()) total += size;
    for (const [oldest, { release, size }] of kept) {
      if (
        kept.size <= PREVIEW_VERSION_IMAGE_CACHE.maxEntries &&
        total <= PREVIEW_VERSION_IMAGE_CACHE.maxChars
      ) {
        break;
      }
      kept.delete(oldest);
      total -= size;
      release();
    }
  };

  const showSave = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    threadId: PreviewVersion["threadId"],
    saved: PreviewVersion | null,
  ) => {
    const shown = list({ environmentId, input: { threadId } });
    // Restart a read sent before the save first, so its older answer cannot replace the patch.
    registry.refresh(shown);
    if (saved !== null) {
      registry.update(
        shown,
        AsyncResult.map((result) => ({
          ...result,
          versions: withSavedVersion(result.versions, saved),
        })),
      );
    }
  };

  return {
    /** A thread's versions, newest first and without image data. */
    list,
    image,
    keepImage,
    /** While mounted, the server never removes these versions to make room. */
    hold: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:preview-versions:hold",
      tag: WS_METHODS.previewVersionHold,
      idleTtlMs: 0,
    }),
    /** Keeps a version the server would otherwise remove to make room, or lets it go again. */
    keep: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview-versions:keep",
      tag: WS_METHODS.previewVersionKeep,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input]),
      },
      execute: (input, registry, environmentId) =>
        requestGuarded(WS_METHODS.previewVersionKeep, input).pipe(
          Effect.tap((version) =>
            Effect.sync(() => showSave(registry, environmentId, input.threadId, version)),
          ),
        ),
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview-versions:save",
      tag: WS_METHODS.previewVersionSave,
      // Saving the same capture again joins the save in flight, so its frame uploads once. An
      // extra size's target is in the key, so each size of a version is its own capture.
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input: { desktopFrame: _frame, ...target } }) =>
          JSON.stringify([environmentId, target]),
      },
      // A refused save re-reads too: a conflict means this run's version was saved elsewhere.
      execute: (input, registry, environmentId) =>
        requestGuarded(WS_METHODS.previewVersionSave, input).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit))
                showSave(registry, environmentId, input.threadId, exit.value);
              else if (!Cause.hasInterruptsOnly(exit.cause))
                showSave(registry, environmentId, input.threadId, null);
            }),
          ),
        ),
    }),
  };
}
