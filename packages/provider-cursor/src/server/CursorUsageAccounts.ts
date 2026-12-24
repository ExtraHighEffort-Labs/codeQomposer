import type { ProviderInstanceId } from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  usageAlwaysAllowed,
  type ProviderUsageScan,
  type WhileUsageAllowed,
} from "@t3tools/provider-core/server/usage";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  CURSOR_ACCOUNT_CACHE_FILE_NAME,
  CURSOR_ACCOUNT_TTL_MS,
  CURSOR_MIN_FETCH_SPAN_MS,
  cursorFetchRange,
  decodeCursorAccountCaches,
  encodeCursorAccountCaches,
  isCursorCacheFresh,
  mergeCursorFetch,
  type CursorAccountCache,
  type CursorCredentialSource,
} from "./accountCache.ts";
import * as CursorAccountReader from "./CursorAccountReader.ts";
import { readStoredCursorApiKey } from "./credentialStore.ts";

const CURSOR_ACCOUNT_READ_ERROR = "Cursor account usage could not be read.";

/** What one instance's latest scan read with, and the check bound to that scan's settings. */
interface CursorGrant {
  readonly environment: NodeJS.ProcessEnv;
  readonly whileAllowed: WhileUsageAllowed;
}

const decodeCacheFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown as unknown as Schema.Codec<unknown>),
);

export class CursorUsageAccounts extends Context.Service<
  CursorUsageAccounts,
  {
    readonly scan: (input: {
      readonly instances: ReadonlyArray<{
        readonly instanceId: ProviderInstanceId;
        readonly environment: NodeJS.ProcessEnv;
      }>;
      readonly windowStartMs: number;
      readonly retentionCutoffMs: number;
      readonly awaitRefresh: boolean;
      readonly whileAllowed?: WhileUsageAllowed;
    }) => Effect.Effect<ReadonlyArray<ProviderUsageScan>>;
    readonly awaitPersisted: Effect.Effect<void>;
  }
>()("@t3tools/provider-cursor/server/CursorUsageAccounts") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const host = yield* ProviderHost.ProviderHost;
  const accountReader = yield* CursorAccountReader.CursorAccountReader;
  const digest = yield* Digest.Digest;

  const cachePath = path.join(host.paths.stateDir, CURSOR_ACCOUNT_CACHE_FILE_NAME);
  const caches = new Map<string, CursorAccountCache>();
  let cacheDirty = false;
  /** Failed refreshes share the cache TTL to prevent repeated requests; null means no login. */
  const failures = new Map<string, { readonly atMs: number; readonly error: string | null }>();
  const refreshes = new Map<string, Deferred.Deferred<void>>();
  /** Widest range the next read asks for, narrowed after failures until the cache is complete. */
  const fetchSpans = new Map<string, number>();
  /** For each credential, the instances whose usage access has covered reading its history. */
  const grants = new Map<string, Map<ProviderInstanceId, CursorGrant>>();

  const readApiKey = (instanceId: ProviderInstanceId, environment: NodeJS.ProcessEnv) =>
    environment.CURSOR_API_KEY?.trim()
      ? Effect.succeed(environment.CURSOR_API_KEY.trim())
      : readStoredCursorApiKey(instanceId).pipe(
          Effect.provideService(ProviderHost.ProviderHost, host),
          Effect.orElseSucceed(() => undefined),
        );

  const ensureLoaded = yield* Effect.cached(
    fileSystem.readFileString(cachePath).pipe(
      Effect.flatMap((raw) => decodeCacheFile(raw)),
      Effect.catchCause(() => Effect.succeed(null)),
      Effect.map((document) => {
        for (const [key, cache] of decodeCursorAccountCaches(document)) caches.set(key, cache);
      }),
    ),
  );

  // Serialize snapshots; clear dirty before encoding and restore it on failure so changes retry.
  const persistLock = yield* Semaphore.make(1);
  const persist = Effect.gen(function* () {
    if (!cacheDirty) return;
    cacheDirty = false;
    yield* Effect.sync(() => encodeCursorAccountCaches(caches)).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: cachePath, contents })),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.catchCause(() =>
        Effect.sync(() => {
          cacheDirty = true;
        }),
      ),
    );
  }).pipe(persistLock.withPermit, Effect.withSpan("CursorUsageAccounts.persist"));

  const pendingPersists = new Set<Fiber.Fiber<void>>();
  const schedulePersist = Effect.forkDetach(persist).pipe(
    Effect.map((fiber) => {
      pendingPersists.add(fiber);
      fiber.addObserver(() => pendingPersists.delete(fiber));
    }),
  );
  const awaitPersisted = Effect.suspend(() => Fiber.awaitAll([...pendingPersists])).pipe(
    Effect.asVoid,
  );
  yield* Effect.addFinalizer(() => awaitPersisted);

  const refreshLock = yield* Semaphore.make(2);
  const refreshAccount = Effect.fn("CursorUsageAccounts.refreshAccount")(function* (
    credential: CursorCredentialSource,
    credentialKey: string,
    retentionStartMs: number,
    whileAllowed: (keep?: () => void) => Effect.Effect<boolean>,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    let checkedAccount = false;
    let span = fetchSpans.get(credentialKey) ?? Number.POSITIVE_INFINITY;
    // Widen after each success so a span narrowed by earlier failures recovers in a few reads.
    let widening = true;
    let widened = false;
    for (;;) {
      if (!(yield* whileAllowed())) return;
      const base = caches.get(credentialKey);
      const range = cursorFetchRange(base, retentionStartMs, nowMs, span);
      const result = yield* accountReader.read(
        credential,
        range.sinceMs,
        range.untilMs,
        whileAllowed(),
      );
      // A read that outlived its access changes nothing, including the saved history.
      if (!(yield* whileAllowed())) return;
      if (
        !checkedAccount &&
        base !== undefined &&
        result.accountKey !== null &&
        result.accountKey !== base.accountKey
      ) {
        caches.delete(credentialKey);
        cacheDirty = true;
        checkedAccount = true;
        continue;
      }
      checkedAccount = true;
      if (result.missing || result.error !== null || result.accountKey === null) {
        // A large account's full history can outlast the read deadlines; try a narrower range.
        span = Math.max(CURSOR_MIN_FETCH_SPAN_MS, Math.floor((range.untilMs - range.sinceMs) / 2));
        fetchSpans.set(credentialKey, span);
        if (widened) {
          // The span before widening just worked: keep going with it instead of failing.
          widened = false;
          widening = false;
          continue;
        }
        failures.set(credentialKey, {
          atMs: nowMs,
          error: result.missing || result.error !== null ? result.error : CURSOR_ACCOUNT_READ_ERROR,
        });
        yield* schedulePersist;
        return;
      }
      const merged = mergeCursorFetch(
        base,
        result.accountKey,
        range,
        result.records,
        nowMs,
        retentionStartMs,
      );
      const kept = yield* whileAllowed(() => {
        caches.set(credentialKey, merged.cache);
        failures.delete(credentialKey);
        if (merged.changed) cacheDirty = true;
      });
      if (!kept) return;
      yield* schedulePersist;
      if (merged.cache.sinceMs <= retentionStartMs && merged.cache.untilMs >= nowMs) break;
      widened = widening && Number.isFinite(span);
      if (widened) {
        span *= 2;
        fetchSpans.set(credentialKey, span);
      }
    }
    fetchSpans.delete(credentialKey);
  }, refreshLock.withPermit);

  const startRefresh = (
    credential: CursorCredentialSource,
    credentialKey: string,
    retentionStartMs: number,
    whileAllowed: (keep?: () => void) => Effect.Effect<boolean>,
  ) =>
    // Enroll and fork atomically so interruption cannot strand a registered refresh.
    Effect.uninterruptible(
      Effect.gen(function* () {
        const current = refreshes.get(credentialKey);
        if (current !== undefined) return current;
        const done = Deferred.makeUnsafe<void>();
        refreshes.set(credentialKey, done);
        // Detached: a departing client must not cancel a fetch later reads reuse.
        yield* refreshAccount(credential, credentialKey, retentionStartMs, whileAllowed).pipe(
          Effect.catchCause(() =>
            Clock.currentTimeMillis.pipe(
              Effect.map((atMs) =>
                failures.set(credentialKey, { atMs, error: CURSOR_ACCOUNT_READ_ERROR }),
              ),
            ),
          ),
          Effect.ensuring(
            Effect.suspend(() => {
              refreshes.delete(credentialKey);
              return Deferred.succeed(done, undefined);
            }),
          ),
          Effect.forkDetach,
        );
        return done;
      }),
    );

  const accountSource = Effect.fn("CursorUsageAccounts.accountSource")(function* (
    credential: CursorCredentialSource,
    instances: ReadonlyArray<readonly [ProviderInstanceId, CursorGrant]>,
    windowStartMs: number,
    retentionStartMs: number,
    awaitRefresh: boolean,
  ) {
    yield* ensureLoaded;
    const credentialKey = `api-key:${Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(credential.apiKey)))}`;
    // One map per credential, so a running read also sees instances that ask for it later.
    const granted = grants.get(credentialKey) ?? new Map<ProviderInstanceId, CursorGrant>();
    for (const [instanceId, grant] of instances) granted.set(instanceId, grant);
    grants.set(credentialKey, granted);
    const whileGranted = Effect.fnUntraced(function* (keep?: () => void) {
      for (const [instanceId, { environment, whileAllowed }] of granted) {
        // A new sign-in moves an instance to another account without any settings write.
        if ((yield* readApiKey(instanceId, environment)) !== credential.apiKey) continue;
        if (yield* whileAllowed([instanceId], keep)) return true;
      }
      return false;
    });
    const nowMs = yield* Clock.currentTimeMillis;
    const recentFailure = failures.get(credentialKey);
    let refreshing = false;
    if (
      (recentFailure === undefined || nowMs - recentFailure.atMs >= CURSOR_ACCOUNT_TTL_MS) &&
      !isCursorCacheFresh(caches.get(credentialKey), nowMs, retentionStartMs)
    ) {
      const refresh = yield* startRefresh(
        credential,
        credentialKey,
        retentionStartMs,
        whileGranted,
      );
      if (awaitRefresh) {
        yield* Deferred.await(refresh);
        if (
          !failures.has(credentialKey) &&
          !isCursorCacheFresh(caches.get(credentialKey), nowMs, retentionStartMs)
        ) {
          const retry = yield* startRefresh(
            credential,
            credentialKey,
            retentionStartMs,
            whileGranted,
          );
          yield* Deferred.await(retry);
        }
      } else refreshing = true;
    }

    const cache = caches.get(credentialKey);
    const failure = refreshing ? undefined : failures.get(credentialKey);
    const failureMessage = failure === undefined ? undefined : failure.error;
    if (failureMessage === null) return null;
    if (cache === undefined) {
      return {
        dir: "cursor-account",
        ...(refreshing
          ? { files: [], refreshing: true }
          : { files: null, message: failureMessage ?? CURSOR_ACCOUNT_READ_ERROR }),
      } satisfies ProviderUsageScan;
    }
    // Account history spans machines; a stable fingerprint prevents duplicate environment counts.
    const source = `cursor-account:${cache.accountKey}`;
    return {
      dir: source,
      hostId: "cursor.com",
      volumeId: cache.accountKey,
      files: [
        {
          path: source,
          records: cache.records.filter((record) => record.timestampMs >= windowStartMs),
        },
      ],
      ...(failureMessage === undefined
        ? { status: "ok" }
        : { status: "partial", message: failureMessage }),
      ...(refreshing ? { refreshing: true } : {}),
    } satisfies ProviderUsageScan;
  });

  const scan: CursorUsageAccounts["Service"]["scan"] = Effect.fn("CursorUsageAccounts.scan")(
    function* ({
      instances,
      windowStartMs,
      retentionCutoffMs,
      awaitRefresh,
      whileAllowed = usageAlwaysAllowed,
    }) {
      const apiKeys = yield* Effect.forEach(instances, ({ instanceId, environment }) =>
        readApiKey(instanceId, environment).pipe(
          Effect.map((apiKey) => ({ instanceId, environment, apiKey })),
        ),
      );
      const instancesByApiKey = new Map<string, Array<[ProviderInstanceId, CursorGrant]>>();
      for (const { instanceId, environment, apiKey } of apiKeys) {
        if (apiKey === undefined) continue;
        instancesByApiKey.set(apiKey, [
          ...(instancesByApiKey.get(apiKey) ?? []),
          [instanceId, { environment, whileAllowed }],
        ]);
      }
      if (instancesByApiKey.size > 0) {
        const sources: ReadonlyArray<ProviderUsageScan | null> = yield* Effect.forEach(
          instancesByApiKey,
          ([apiKey, keyInstances]) =>
            accountSource(
              { kind: "apiKey", apiKey },
              keyInstances,
              windowStartMs,
              retentionCutoffMs,
              awaitRefresh,
            ),
          { concurrency: 2 },
        );
        // Keys for one account share its source, and a repeated source would count sessions twice.
        // A failed key can hold older records, so a current read wins, then a refresh the client
        // must follow up on.
        const rank = (source: ProviderUsageScan) =>
          source.status === "ok" ? 2 : source.refreshing ? 1 : 0;
        const byAccount = new Map<string, ProviderUsageScan>();
        for (const source of sources) {
          if (source === null) continue;
          const kept = byAccount.get(source.dir);
          if (kept === undefined || rank(source) > rank(kept)) {
            byAccount.set(source.dir, source);
          }
        }
        return [...byAccount.values()];
      }
      return [];
    },
  );

  return CursorUsageAccounts.of({ scan, awaitPersisted });
});

export const layer = Layer.effect(CursorUsageAccounts, make);
