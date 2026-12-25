import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, type ProviderInstallState } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { ProviderInstallationError } from "./installation.ts";
import {
  type ExistingComponent,
  type ManagedComponent,
  type ManagedInstallation,
  type ManagedInstallationOptions,
  makeManagedInstallation,
} from "./managedInstallation.ts";

type Id = "node" | "adapter";
type Reply = (url: string) => Response | "offline" | "hang";

const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const contentOf = (id: Id, version: string) => `${id} ${version}`;
const urlOf = (id: Id, version: string) => `https://example.test/${id}/${version}`;
const reply: Reply = (url) => new Response(url.split("/").slice(-2).join(" "));

const makeComponent = Effect.fn("test.makeComponent")(function* (
  id: Id,
  version: string,
  extra: Partial<ManagedComponent<Id>> = {},
) {
  const digest = yield* Digest.Digest;
  const contents = contentOf(id, version);
  const sha256 = Hex.encode(
    yield* digest.digest(Digest.sha256, new TextEncoder().encode(contents)).pipe(Effect.orDie),
  );
  const component: ManagedComponent<Id> = {
    id,
    directoryName: id[0] ?? id,
    displayName: id,
    version,
    fingerprint: sha256,
    requiredFiles: ["program"],
    install: Effect.fnUntraced(function* (staging, context) {
      const fs = yield* Effect.service(FileSystem.FileSystem).pipe(Effect.provide(layer));
      const file = yield* context.download({
        url: urlOf(id, version),
        sha256,
        maxBytes: 1_000,
        bytes: contents.length,
        fileName: "program",
      });
      yield* fs.rename(file, `${staging}/program`).pipe(Effect.orDie);
    }),
    ...extra,
  };
  return component;
});

const makeHarness = Effect.fn("test.makeHarness")(function* (
  input: {
    readonly directory?: string;
    readonly components?: ReadonlyArray<ManagedComponent<Id>>;
    readonly options?: Partial<ManagedInstallationOptions<Id>>;
    readonly reply?: Reply;
    readonly onRequest?: (url: string) => Effect.Effect<unknown>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const directory =
    input.directory ?? `${yield* fs.makeTempDirectoryScoped({ prefix: "cq-managed-" })}/tools/x`;
  const requests: Array<string> = [];
  const installation = yield* makeManagedInstallation<Id>({
    driver: ProviderDriverKind.make("test"),
    displayName: "Test Agent",
    directory,
    primary: "adapter",
    components: input.components ?? [
      yield* makeComponent("node", "24.0.0"),
      yield* makeComponent("adapter", "1.0.0"),
    ],
    ...input.options,
  }).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.gen(function* () {
          requests.push(request.url);
          yield* input.onRequest?.(request.url) ?? Effect.void;
          const response = (input.reply ?? reply)(request.url);
          if (response === "hang") return yield* Effect.never;
          if (response === "offline") {
            return yield* new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            });
          }
          return HttpClientResponse.fromWeb(request, response);
        }),
      ),
    ),
  );
  return { installation, fs, directory, requests };
});

const settle = (installation: ManagedInstallation<Id>, operationId: string | null) =>
  installation.changes.pipe(
    Stream.filter(
      (state) =>
        state.operationId === operationId &&
        ["succeeded", "failed", "cancelled"].includes(state.phase),
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
const installNow = Effect.fn("test.installNow")(function* (installation: ManagedInstallation<Id>) {
  const { operationId } = yield* installation.start;
  return yield* settle(installation, operationId);
});
const failWith = (detail: string) =>
  Effect.fail(new ProviderInstallationError({ operation: "verify", detail }));

// The locks are real files with their own timers, so these run on the wall clock.
describe("managed installation", () => {
  it.live("installs each component, reports progress and resolves the set", () =>
    Effect.gen(function* () {
      const seen: Array<ProviderInstallState> = [];
      const h = yield* makeHarness();
      assert.include((yield* Effect.flip(h.installation.resolve())).detail, "is not installed");
      yield* h.installation.changes.pipe(
        Stream.runForEach((state) => Effect.sync(() => seen.push(state))),
        Effect.forkScoped({ startImmediately: true }),
      );
      const done = yield* installNow(h.installation);
      assert.deepInclude(done, {
        phase: "succeeded",
        version: "1.0.0",
        installedVersion: "1.0.0",
        source: "managed",
        canRemove: true,
        message: null,
      });
      const { components } = yield* h.installation.resolve();
      assert.strictEqual(
        yield* h.fs.readFileString(`${components.node.path}/program`),
        "node 24.0.0",
      );
      const total = contentOf("adapter", "1.0.0").length;
      assert.isTrue(
        seen.some(
          (state) =>
            state.phase === "downloading" &&
            state.message === "Downloading adapter." &&
            state.downloadedBytes === total &&
            state.totalBytes === total,
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live.each<{ readonly name: string; readonly reply: Reply; readonly expected: string }>([
    { name: "a wrong checksum", reply: () => new Response("adapter 9.9.9"), expected: "SHA-256" },
    { name: "a short file", reply: () => new Response("adapter"), expected: "cut short" },
    { name: "a longer file", reply: () => new Response("x".repeat(99)), expected: "larger than" },
    { name: "404", reply: () => new Response("", { status: 404 }), expected: "HTTP 404" },
    { name: "500", reply: () => new Response("", { status: 500 }), expected: "HTTP 500" },
    { name: "no internet", reply: () => "offline", expected: "internet connection" },
  ])("keeps the old version and says why after $name", ({ reply: broken, expected }) =>
    Effect.gen(function* () {
      const first = yield* makeHarness();
      yield* installNow(first.installation);
      const h = yield* makeHarness({
        directory: first.directory,
        reply: broken,
        components: [
          yield* makeComponent("node", "24.0.0"),
          yield* makeComponent("adapter", "1.1.0"),
        ],
      });
      const failed = yield* installNow(h.installation);
      assert.deepInclude(failed, {
        phase: "failed",
        version: "1.1.0",
        installedVersion: "1.0.0",
      });
      assert.include(failed.message, expected);
      assert.strictEqual((yield* h.installation.resolve()).version, "1.0.0");
      assert.deepEqual(h.requests, [urlOf("adapter", "1.1.0")]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("keeps the old version when the new set does not start, and does not reuse it", () =>
    Effect.gen(function* () {
      const first = yield* makeHarness();
      yield* installNow(first.installation);
      const newer = yield* makeHarness({
        directory: first.directory,
        components: [
          yield* makeComponent("node", "24.0.0"),
          yield* makeComponent("adapter", "1.1.0"),
        ],
        options: {
          validate: ({ version }) =>
            version === "1.1.0" ? failWith("Did not start.") : Effect.void,
        },
      });
      assert.deepInclude(yield* installNow(newer.installation), {
        phase: "failed",
        message: "Did not start.",
        installedVersion: "1.0.0",
      });
      assert.strictEqual((yield* newer.installation.resolve()).version, "1.0.0");
      yield* installNow(newer.installation);
      assert.lengthOf(newer.requests, 2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("cancels, and the next attempt keeps the parts that were finished", () =>
    Effect.gen(function* () {
      const requested = yield* Deferred.make<void>();
      let hang = true;
      const h = yield* makeHarness({
        reply: (url) => (hang && url.includes("adapter") ? "hang" : reply(url)),
        onRequest: (url) =>
          url.includes("adapter") ? Deferred.succeed(requested, undefined) : Effect.void,
      });
      const { operationId } = yield* h.installation.start;
      yield* Deferred.await(requested);
      assert.deepInclude(yield* h.installation.cancel(operationId ?? ""), {
        phase: "cancelled",
        installedVersion: null,
      });
      assert.isEmpty(
        (yield* h.fs.readDirectory(h.directory)).filter((name) => name.startsWith(".s-")),
      );
      hang = false;
      assert.strictEqual((yield* installNow(h.installation)).phase, "succeeded");
      assert.deepEqual(h.requests, [
        urlOf("node", "24.0.0"),
        urlOf("adapter", "1.0.0"),
        urlOf("adapter", "1.0.0"),
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("recovers from a crash in the middle of an install", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = `${yield* fs.makeTempDirectoryScoped({ prefix: "cq-managed-" })}/x`;
      for (const name of [".s-old", ".s-new", ".r-old"]) {
        yield* fs.makeDirectory(`${directory}/${name}/p`, { recursive: true });
      }
      yield* fs.makeDirectory(`${directory}/a/1.0.0`, { recursive: true });
      yield* fs.utimes(`${directory}/.s-old`, 0, 0);
      const h = yield* makeHarness({ directory });
      assert.strictEqual((yield* installNow(h.installation)).phase, "succeeded");
      const names = yield* fs.readDirectory(directory);
      assert.notInclude(names, ".s-old");
      assert.notInclude(names, ".r-old");
      assert.include(names, ".s-new");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("updates while a session keeps its version, and refuses removal until it ends", () =>
    Effect.gen(function* () {
      const newer = yield* makeComponent("adapter", "1.1.0");
      const lookups: Array<string> = [];
      const h = yield* makeHarness({
        options: {
          lookupUpdate: Effect.sync(() => {
            lookups.push("lookup");
            return [newer];
          }),
        },
      });
      yield* h.installation.checkForUpdate;
      assert.isEmpty(lookups);
      yield* installNow(h.installation);
      const session = yield* Scope.make();
      const { components } = yield* h.installation.acquire().pipe(Scope.provide(session));
      yield* h.installation.checkForUpdate;
      yield* h.installation.checkForUpdate;
      assert.lengthOf(lookups, 1);
      assert.deepInclude(yield* h.installation.state, {
        version: "1.1.0",
        installedVersion: "1.0.0",
      });
      assert.deepInclude(yield* installNow(h.installation), {
        phase: "succeeded",
        installedVersion: "1.1.0",
      });
      assert.lengthOf(h.requests, 3);
      assert.isTrue(yield* h.fs.exists(`${components.adapter.path}/program`));
      // Another server process must respect the lease too, both when cleaning up and removing.
      const other = yield* makeHarness({ directory: h.directory });
      assert.include((yield* Effect.flip(other.installation.remove())).detail, "is in use");
      assert.isTrue(yield* h.fs.exists(`${components.adapter.path}/program`));
      yield* Scope.close(session, Exit.void);
      // A restart knows only the pinned release, and must not go back to it.
      yield* installNow(other.installation);
      assert.strictEqual((yield* other.installation.resolve()).version, "1.1.0");
      assert.isFalse(yield* h.fs.exists(components.adapter.path));
      assert.isEmpty(other.requests);
      const { operationId } = yield* other.installation.reinstall;
      assert.deepInclude(yield* settle(other.installation, operationId), {
        phase: "succeeded",
        installedVersion: "1.1.0",
      });
      assert.deepEqual(other.requests, [urlOf("node", "24.0.0")]);
      yield* other.installation.remove();
      assert.isFalse(yield* h.fs.exists(h.directory));
      assert.deepInclude(yield* other.installation.state, {
        phase: "idle",
        installedVersion: null,
        canRemove: false,
      });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("installs once when two servers share the folder", () =>
    Effect.gen(function* () {
      const first = yield* makeHarness();
      const second = yield* makeHarness({ directory: first.directory });
      const results = yield* Effect.all(
        [installNow(first.installation), installNow(second.installation)],
        { concurrency: "unbounded" },
      );
      assert.deepEqual(
        results.map(({ phase }) => phase),
        ["succeeded", "succeeded"],
      );
      assert.lengthOf([...first.requests, ...second.requests], 2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("joins a running install instead of starting another", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const [a, b] = yield* Effect.all([h.installation.start, h.installation.start]);
      assert.strictEqual(a.operationId, b.operationId);
      yield* settle(h.installation, a.operationId);
      assert.lengthOf(h.requests, 2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("repairs a version whose files disappeared without touching the old folder", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* installNow(h.installation);
      const { components } = yield* h.installation.resolve();
      yield* h.fs.remove(`${components.adapter.path}/program`);
      assert.include((yield* Effect.flip(h.installation.resolve())).detail, "incomplete");
      assert.strictEqual((yield* installNow(h.installation)).phase, "succeeded");
      assert.notStrictEqual(
        (yield* h.installation.resolve()).components.adapter.path,
        components.adapter.path,
      );
      assert.lengthOf(h.requests, 3);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  // Every attempt finds the files it checks quickly, but the program needs another one too.
  it.live("keeps one spare set at most while the start check fails in changing ways", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let checks = 0;
      const h = yield* makeHarness({
        options: {
          validate: () =>
            Effect.suspend(() => failWith(++checks % 2 === 0 ? "No answer." : "Did not start.")),
        },
      });
      for (let attempt = 0; attempt < 4; attempt += 1) {
        assert.strictEqual((yield* installNow(h.installation)).phase, "failed");
      }
      assert.isAtMost((yield* fs.readDirectory(`${h.directory}/n`)).length, 1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live.each([
    { name: "a set in use", firstInstallFinishes: true },
    { name: "a part left by an unfinished install", firstInstallFinishes: false },
  ])("gets $name again when it is damaged in a way only a start shows", (row) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const node = yield* makeComponent("node", "24.0.0");
      let offline = !row.firstInstallFinishes;
      const h = yield* makeHarness({
        components: [
          {
            ...node,
            install: (staging, context) =>
              node
                .install(staging, context)
                .pipe(
                  Effect.andThen(fs.writeFileString(`${staging}/library`, "x").pipe(Effect.orDie)),
                ),
          },
          yield* makeComponent("adapter", "1.0.0"),
        ],
        options: {
          validate: ({ components }) =>
            fs.exists(`${components.node.path}/library`).pipe(
              Effect.orDie,
              Effect.flatMap((works) => (works ? Effect.void : failWith("Did not start."))),
            ),
        },
        reply: (url) => (offline && url.includes("adapter") ? "offline" : reply(url)),
      });
      assert.strictEqual(
        (yield* installNow(h.installation)).phase,
        row.firstInstallFinishes ? "succeeded" : "failed",
      );
      offline = false;
      yield* fs.remove(`${h.directory}/n/24.0.0/library`);
      h.requests.length = 0;
      assert.strictEqual((yield* installNow(h.installation)).phase, "succeeded");
      const { components } = yield* h.installation.resolve();
      assert.isTrue(yield* fs.exists(`${components.node.path}/library`));
      assert.include(h.requests, urlOf("node", "24.0.0"));
      // What was replaced must not be mistaken for damaged later on.
      h.requests.length = 0;
      yield* installNow(h.installation);
      assert.isEmpty(h.requests);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("reinstalls everything it owns, and resumes that after a failure", () =>
    Effect.gen(function* () {
      let offline = false;
      const h = yield* makeHarness({
        reply: (url) => (offline && url.includes("adapter") ? "offline" : reply(url)),
      });
      const reinstallNow = Effect.gen(function* () {
        h.requests.length = 0;
        const { operationId } = yield* h.installation.reinstall;
        return yield* settle(h.installation, operationId);
      });
      yield* installNow(h.installation);
      // An open chat keeps the first copy on disk, where a later reinstall must not find it again.
      const before = (yield* h.installation.acquire()).components;
      offline = true;
      assert.deepInclude(yield* reinstallNow, { phase: "failed", installedVersion: "1.0.0" });
      assert.deepEqual((yield* h.installation.resolve()).components, before);
      offline = false;
      assert.strictEqual((yield* reinstallNow).phase, "succeeded");
      assert.deepEqual(h.requests, [urlOf("adapter", "1.0.0")]);
      const after = (yield* h.installation.resolve()).components;
      assert.notStrictEqual(after.node.path, before.node.path);
      assert.notStrictEqual(after.adapter.path, before.adapter.path);
      yield* reinstallNow;
      assert.lengthOf(h.requests, 2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  // Two files a try stand for Harness and its 900 MB.
  it.live.each([
    { name: "an installed set", worksAtFirst: true, downloads: [2, 0, 0] },
    { name: "a first install", worksAtFirst: false, downloads: [2, 2, 0] },
  ])("stops downloading $name again when this computer keeps it from starting", (row) =>
    Effect.gen(function* () {
      let works = row.worksAtFirst;
      const h = yield* makeHarness({
        options: {
          validate: () => Effect.suspend(() => (works ? Effect.void : failWith("Did not start."))),
        },
      });
      if (row.worksAtFirst) yield* installNow(h.installation);
      works = false;
      let failed = yield* h.installation.state;
      for (const downloads of row.downloads) {
        h.requests.length = 0;
        failed = yield* installNow(h.installation);
        assert.strictEqual(failed.phase, "failed");
        assert.lengthOf(h.requests, downloads);
      }
      assert.include(failed.message, "Downloading the files again did not help");
      // Asking for new files still gets them, and nothing is left to undo once the cause is gone.
      h.requests.length = 0;
      const { operationId } = yield* h.installation.reinstall;
      assert.strictEqual((yield* settle(h.installation, operationId)).phase, "failed");
      assert.lengthOf(h.requests, 2);
      works = true;
      h.requests.length = 0;
      assert.strictEqual((yield* installNow(h.installation)).phase, "succeeded");
      assert.isEmpty(h.requests);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("never swaps the pinned release for another download of the same version", () =>
    Effect.gen(function* () {
      const replaced = yield* makeComponent("adapter", "1.0.0", { fingerprint: "replaced" });
      const h = yield* makeHarness({ options: { lookupUpdate: Effect.succeed([replaced]) } });
      yield* installNow(h.installation);
      yield* h.installation.checkForUpdate;
      h.requests.length = 0;
      yield* installNow(h.installation);
      assert.isEmpty(h.requests);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("uses existing copies in place and never removes them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "cq-existing-" });
      yield* fs.writeFileString(`${outside}/program`, "mine");
      let vendorInstalled = false;
      let vendorRuns = 0;
      const h = yield* makeHarness({
        components: [
          // The vendor's own installer, which leaves its result outside our folder.
          yield* makeComponent("node", "4.2.0", {
            kind: "external",
            existing: Effect.sync((): ExistingComponent | null =>
              vendorInstalled ? { version: "4.2.0", path: outside } : null,
            ),
            install: () =>
              Effect.sync(() => {
                vendorRuns++;
                vendorInstalled = true;
              }),
          }),
          yield* makeComponent("adapter", "1.0.0"),
        ],
      });
      yield* installNow(h.installation);
      yield* installNow(h.installation);
      assert.strictEqual(vendorRuns, 1);
      assert.deepInclude((yield* h.installation.resolve()).components.node, {
        source: "external",
        path: outside,
      });
      yield* h.installation.remove();
      assert.strictEqual(yield* fs.readFileString(`${outside}/program`), "mine");

      const { operationId } = yield* h.installation.startWith({
        adapter: { version: "0.9.0", path: outside },
      });
      assert.strictEqual((yield* settle(h.installation, operationId)).phase, "succeeded");
      assert.lengthOf(h.requests, 1);
      assert.include(
        (yield* Effect.flip(h.installation.remove([`${h.directory}/a/1.0.0/program`]))).detail,
        "custom path",
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
