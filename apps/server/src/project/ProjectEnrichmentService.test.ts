import { assert, it } from "@effect/vitest";
import type { RepositoryIdentity } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectEnrichment from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const identity = (workspaceRoot: string, version = 1): RepositoryIdentity => ({
  canonicalKey: `example.test/v${version}${workspaceRoot}`,
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: `https://example.test/v${version}${workspaceRoot}.git`,
  },
  rootPath: workspaceRoot,
});

const waitForAvailable = Effect.fn("ProjectEnrichmentServiceTest.waitForAvailable")(function* (
  service: ProjectEnrichment.ProjectEnrichmentService["Service"],
  workspaceRoot: string,
  predicate: (value: ProjectEnrichment.ProjectEnrichment) => boolean,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* service.subscribeChanges;
      for (;;) {
        const available = yield* service.peek(workspaceRoot);
        if (predicate(available)) return available;
        yield* PubSub.take(changes);
      }
    }),
  );
});

const layer = (
  metadataLayer: Layer.Layer<
    | ProjectFaviconResolver.ProjectFaviconResolver
    | RepositoryIdentityResolver.RepositoryIdentityResolver
  >,
  options: ProjectEnrichment.ProjectEnrichmentServiceOptions = {},
) =>
  Layer.effect(ProjectEnrichment.ProjectEnrichmentService, ProjectEnrichment.make(options)).pipe(
    Layer.provide(metadataLayer),
  );

it.effect("publishes repository completion while favicon enrichment is still pending", () =>
  Effect.gen(function* () {
    const releaseFavicon = yield* Deferred.make<void>();
    const layerMetadata = Layer.merge(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: (workspaceRoot) => Effect.succeed(identity(workspaceRoot)),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: (workspaceRoot) =>
          Deferred.await(releaseFavicon).pipe(Effect.as(`${workspaceRoot}/favicon.svg`)),
      }),
    );

    yield* Effect.gen(function* () {
      const service = yield* ProjectEnrichment.ProjectEnrichmentService;
      const changes = yield* service.subscribeChanges;
      yield* service.request("/completed");

      const change = yield* PubSub.take(changes);
      assert.equal(change.workspaceRoot, "/completed");
      assert.isTrue(change.repositoryIdentityResolved);
      assert.equal(change.enrichment.repositoryIdentity?.canonicalKey, "example.test/v1/completed");
      assert.isNull(change.enrichment.faviconPath);
    }).pipe(Effect.provide(layer(layerMetadata)));
  }),
);

it.effect("deduplicates requests, bounds pending work, and reloads invalidated roots", () =>
  Effect.gen(function* () {
    const firstStarted = yield* Deferred.make<void>();
    const releaseFirst = yield* Deferred.make<void>();
    const repositoryCalls = yield* Ref.make<ReadonlyArray<string>>([]);
    const version = yield* Ref.make(1);
    const layerMetadata = Layer.merge(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: (workspaceRoot) =>
          Effect.gen(function* () {
            yield* Ref.update(repositoryCalls, (calls) => [...calls, workspaceRoot]);
            if (workspaceRoot === "/first" && (yield* Ref.get(version)) === 1) {
              yield* Deferred.succeed(firstStarted, undefined);
              yield* Deferred.await(releaseFirst);
            }
            return identity(workspaceRoot, yield* Ref.get(version));
          }),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: (workspaceRoot) => Effect.succeed(`${workspaceRoot}/favicon.svg`),
      }),
    );

    yield* Effect.gen(function* () {
      const service = yield* ProjectEnrichment.ProjectEnrichmentService;
      yield* Effect.forEach(Array.from({ length: 20 }), () => service.request("/first"), {
        concurrency: "unbounded",
        discard: true,
      });
      yield* Deferred.await(firstStarted);
      yield* service.request("/second");
      yield* service.request("/dropped");
      assert.deepEqual(yield* Ref.get(repositoryCalls), ["/first"]);

      yield* Deferred.succeed(releaseFirst, undefined);
      yield* waitForAvailable(service, "/second", (value) => value.repositoryIdentity !== null);
      assert.deepEqual(yield* Ref.get(repositoryCalls), ["/first", "/second"]);

      yield* service.request("/dropped");
      yield* waitForAvailable(service, "/dropped", (value) => value.repositoryIdentity !== null);
      assert.deepEqual(yield* Ref.get(repositoryCalls), ["/first", "/second", "/dropped"]);

      yield* Ref.set(version, 2);
      yield* service.invalidate(["/first"]);
      const invalidated = yield* service.getAvailable("/first");
      assert.isNull(invalidated.repositoryIdentity);
      const refreshed = yield* waitForAvailable(
        service,
        "/first",
        (value) => value.repositoryIdentity?.canonicalKey === "example.test/v2/first",
      );
      assert.equal(refreshed.repositoryIdentity?.canonicalKey, "example.test/v2/first");
      assert.deepEqual(yield* Ref.get(repositoryCalls), [
        "/first",
        "/second",
        "/dropped",
        "/first",
      ]);
    }).pipe(
      Effect.provide(
        layer(layerMetadata, {
          cacheCapacity: 8,
          maxPending: 2,
          concurrency: 1,
        }),
      ),
    );
  }),
);

it.effect("keeps the last repository identity when Git times out on a later lookup", () =>
  Effect.gen(function* () {
    const resolveCalls = yield* Ref.make(0);
    const layerMetadata = Layer.merge(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: (workspaceRoot) =>
          Ref.updateAndGet(resolveCalls, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Effect.succeed(identity(workspaceRoot))
                : Effect.fail(
                    new RepositoryIdentityResolver.RepositoryIdentityUnavailableError({
                      cwd: workspaceRoot,
                    }),
                  ),
            ),
          ),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    );

    yield* Effect.gen(function* () {
      const service = yield* ProjectEnrichment.ProjectEnrichmentService;
      const changes = yield* service.subscribeChanges;
      yield* service.request("/widgets");
      assert.isTrue((yield* PubSub.take(changes)).repositoryIdentityResolved);

      yield* TestClock.adjust(Duration.seconds(61));
      yield* service.request("/widgets");
      const timedOut = yield* PubSub.take(changes);
      assert.isFalse(timedOut.repositoryIdentityResolved);

      const available = yield* service.peek("/widgets");
      assert.equal(available.repositoryIdentity?.canonicalKey, "example.test/v1/widgets");
    }).pipe(Effect.provide(layer(layerMetadata)));
  }),
);

it.effect(
  "keeps the last resolved repository identity after it expires and while it refreshes",
  () =>
    Effect.gen(function* () {
      const refreshStarted = yield* Deferred.make<void>();
      const releaseRefresh = yield* Deferred.make<void>();
      const resolveCalls = yield* Ref.make(0);
      const layerMetadata = Layer.merge(
        Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: (workspaceRoot) =>
            Effect.gen(function* () {
              if ((yield* Ref.updateAndGet(resolveCalls, (count) => count + 1)) > 1) {
                yield* Deferred.succeed(refreshStarted, undefined);
                yield* Deferred.await(releaseRefresh);
              }
              return identity(workspaceRoot);
            }),
        }),
        Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
          invalidate: () => Effect.void,
          resolvePath: () => Effect.succeed(null),
        }),
      );

      yield* Effect.gen(function* () {
        const service = yield* ProjectEnrichment.ProjectEnrichmentService;
        const changes = yield* service.subscribeChanges;
        yield* service.request("/widgets");
        const resolved = yield* PubSub.take(changes);
        assert.equal(
          resolved.enrichment.repositoryIdentity?.canonicalKey,
          "example.test/v1/widgets",
        );

        yield* TestClock.adjust(Duration.seconds(61));

        const expired = yield* service.getAvailable("/widgets");
        assert.equal(
          expired.repositoryIdentity?.canonicalKey,
          "example.test/v1/widgets",
          "an expired repository identity should still be returned until a refresh replaces it",
        );

        yield* Deferred.await(refreshStarted);
        const refreshing = yield* service.peek("/widgets");
        assert.equal(
          refreshing.repositoryIdentity?.canonicalKey,
          "example.test/v1/widgets",
          "a repository identity should still be returned while its refresh is pending",
        );
      }).pipe(Effect.provide(layer(layerMetadata)));
    }),
);
it.effect("publishes a lost repository identity once and recovers on refresh", () =>
  Effect.gen(function* () {
    const current = yield* Ref.make<RepositoryIdentity | null>(identity("/widgets"));
    const layerMetadata = Layer.merge(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Ref.get(current),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    );
    yield* Effect.gen(function* () {
      const service = yield* ProjectEnrichment.ProjectEnrichmentService;
      const changes = yield* service.subscribeChanges;
      assert.deepEqual(yield* service.readRepositoryIdentity("/widgets"), identity("/widgets"));
      assert.deepEqual(
        (yield* PubSub.take(changes)).enrichment.repositoryIdentity,
        identity("/widgets"),
      );
      yield* Ref.set(current, null);
      yield* service.refreshRepositoryIdentity("/widgets");
      const missing = yield* service.peek("/widgets");
      assert.isNull(missing.repositoryIdentity);
      assert.isTrue(missing.repositoryIdentityResolved);
      assert.deepEqual((yield* PubSub.take(changes)).enrichment, missing);
      yield* TestClock.adjust(Duration.seconds(61));
      assert.isNull((yield* service.peek("/widgets")).repositoryIdentity);
      yield* service.refreshRepositoryIdentity("/widgets");
      yield* Ref.set(current, identity("/widgets", 2));
      yield* service.refreshRepositoryIdentity("/widgets");
      assert.deepEqual(
        (yield* PubSub.take(changes)).enrichment.repositoryIdentity,
        identity("/widgets", 2),
      );
    }).pipe(Effect.provide(layer(layerMetadata)));
  }),
);

it.effect("publishes, once, a change that a direct identity read finds", () =>
  Effect.gen(function* () {
    const current = yield* Ref.make<RepositoryIdentity | null>(identity("/widgets"));
    const releaseBusy = yield* Deferred.make<void>();
    const layerMetadata = Layer.merge(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: (workspaceRoot) =>
          workspaceRoot === "/widgets"
            ? Ref.get(current)
            : workspaceRoot === "/busy"
              ? Deferred.await(releaseBusy).pipe(Effect.as(identity(workspaceRoot)))
              : Effect.succeed(identity(workspaceRoot)),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    );
    yield* Effect.gen(function* () {
      const service = yield* ProjectEnrichment.ProjectEnrichmentService;
      const changes = yield* service.subscribeChanges;
      // One worker, so everything it publishes before `last` arrives before it.
      const publishedUntil = Effect.fnUntraced(function* (last: string) {
        const published: Array<readonly [string, string | null]> = [];
        for (;;) {
          const change = yield* PubSub.take(changes);
          const key = change.enrichment.repositoryIdentity?.canonicalKey ?? null;
          published.push([change.workspaceRoot, key]);
          if (change.workspaceRoot === last) return published;
        }
      });
      yield* service.request("/widgets");
      yield* PubSub.take(changes);

      // The remote is removed, and the first lookup to see it is the read after a turn.
      yield* Ref.set(current, null);
      yield* TestClock.adjust(Duration.seconds(61));
      assert.isNull(yield* service.readRepositoryIdentity("/widgets"));
      yield* service.refreshRepositoryIdentity("/widgets");
      yield* service.request("/last");
      assert.deepEqual(yield* publishedUntil("/last"), [
        ["/widgets", null],
        ["/last", identity("/last").canonicalKey],
      ]);

      // Now the worker is busy and the queue is full, with `/widgets` waiting in it.
      yield* TestClock.adjust(Duration.seconds(61));
      yield* service.request("/busy");
      yield* service.request("/widgets");
      yield* service.request("/queued");
      yield* Ref.set(current, identity("/widgets", 2));
      yield* service.readRepositoryIdentity("/widgets");
      yield* service.refreshRepositoryIdentity("/widgets");
      yield* service.readRepositoryIdentity("/unqueued");
      yield* Deferred.succeed(releaseBusy, undefined);
      assert.deepEqual(yield* publishedUntil("/queued"), [
        ["/widgets", identity("/widgets", 2).canonicalKey],
        ["/unqueued", identity("/unqueued").canonicalKey],
        ["/busy", identity("/busy").canonicalKey],
        ["/queued", identity("/queued").canonicalKey],
      ]);
    }).pipe(Effect.provide(layer(layerMetadata, { concurrency: 1, maxPending: 3 })));
  }),
);

it.effect("drops an older lookup that finishes after a refresh", () =>
  Effect.gen(function* () {
    const current = yield* Ref.make<RepositoryIdentity | null>(identity("/widgets"));
    const oldStarted = yield* Deferred.make<void>();
    const releaseOld = yield* Deferred.make<void>();
    const holdNext = yield* Ref.make(false);
    const layerMetadata = Layer.merge(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: (workspaceRoot) =>
          Effect.gen(function* () {
            if (workspaceRoot !== "/widgets") return identity(workspaceRoot);
            const found = yield* Ref.get(current);
            if (yield* Ref.getAndSet(holdNext, false)) {
              // Suspend first, so the cache holds this pending lookup before the test goes on.
              yield* Effect.yieldNow;
              yield* Deferred.succeed(oldStarted, undefined);
              yield* Deferred.await(releaseOld);
            }
            return found;
          }),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    );
    yield* Effect.gen(function* () {
      const service = yield* ProjectEnrichment.ProjectEnrichmentService;
      const changes = yield* service.subscribeChanges;
      yield* service.request("/widgets");
      yield* PubSub.take(changes);

      yield* TestClock.adjust(Duration.seconds(61));
      yield* Ref.set(holdNext, true);
      yield* service.request("/widgets");
      yield* Deferred.await(oldStarted);
      // A caller waiting on the old lookup when the refresh lands gets the refreshed answer.
      const waiting = yield* service
        .readRepositoryIdentity("/widgets")
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Ref.set(current, null);
      yield* service.refreshRepositoryIdentity("/widgets");
      assert.isNull((yield* PubSub.take(changes)).enrichment.repositoryIdentity);
      yield* Deferred.succeed(releaseOld, undefined);
      assert.isNull(yield* Fiber.join(waiting));

      yield* service.request("/last");
      assert.equal((yield* PubSub.take(changes)).workspaceRoot, "/last");
      assert.isNull((yield* service.peek("/widgets")).repositoryIdentity);
    }).pipe(Effect.provide(layer(layerMetadata, { concurrency: 1 })));
  }),
);
