import {
  AuthPreviewOperateScope,
  EnvironmentId,
  PreviewVersionError,
  RunId,
  ThreadId,
  WS_METHODS,
  type AuthSessionState,
  type PreviewVersion,
  type PreviewVersionKeepInput,
  type PreviewVersionSaveInput,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";

import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { PREVIEW_VERSION_IMAGE_CACHE, createPreviewVersionAtoms } from "./previewVersions.ts";

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));
const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, string>>(AsyncResult.initial()),
);

const env = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const target = { environmentId: env, input: { threadId } };

const version = (n: number): PreviewVersion => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  threadId,
  runId: RunId.make(`run-${n}`),
  tabId: "tab-1",
  runtime: "server",
  profileId: null,
  root: "",
  route: "/",
  port: 5173,
  siteKey: "site-1",
  version: n,
  branch: null,
  checkpoint: null,
  width: 1280,
  height: 800,
  scrollX: null,
  scrollY: null,
  createdAt: `2026-12-17T10:0${n}:00.000Z`,
});

const saveInput = (saved: PreviewVersion): PreviewVersionSaveInput => ({
  threadId,
  runId: saved.runId,
  tabId: saved.tabId,
  runtime: saved.runtime,
  profileId: saved.profileId,
  root: saved.root,
  route: saved.route,
  port: saved.port,
  desktopFrame: null,
});

const imageSrc = (id: string) => `data:image/png;base64,${id}`;

interface Hold {
  readonly called: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

const settled = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) => AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true });

const useFakeTimers = Effect.acquireRelease(
  Effect.sync(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })),
  () => Effect.sync(() => vi.useRealTimers()),
);

const setup = Effect.fnUntraced(function* (
  options: Parameters<typeof createPreviewVersionAtoms>[1] = {},
) {
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  registry.mount(sessions(env));
  registry.set(
    sessions(env),
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes: [AuthPreviewOperateScope],
      permissions: [AuthPreviewOperateScope],
    }),
  );
  const server = {
    versions: [version(1)] as ReadonlyArray<PreviewVersion>,
    listHolds: [] as Hold[],
    saveHold: null as Deferred.Deferred<void> | null,
    /** Holds the answer to the next extra capture after the server has stored it. */
    captureAnswerHolds: [] as Deferred.Deferred<void>[],
    saveFailure: null as PreviewVersionError | null,
  };
  const client = {
    [WS_METHODS.previewVersionList]: vi.fn(() => {
      const versions = server.versions;
      const hold = server.listHolds.shift();
      return hold === undefined
        ? Effect.succeed({ versions })
        : Deferred.succeed(hold.called, undefined).pipe(
            Effect.andThen(Deferred.await(hold.release)),
            Effect.as({ versions }),
          );
    }),
    [WS_METHODS.previewVersionRead]: vi.fn((input: { readonly id: string }) =>
      Effect.succeed({ src: imageSrc(input.id) }),
    ),
    [WS_METHODS.previewVersionKeep]: vi.fn((_input: PreviewVersionKeepInput) =>
      Effect.succeed({ ...version(1), kept: true }),
    ),
    [WS_METHODS.previewVersionSave]: vi.fn((input: PreviewVersionSaveInput) => {
      const wait = server.saveHold === null ? Effect.void : Deferred.await(server.saveHold);
      return wait.pipe(
        Effect.andThen(() => {
          if (server.saveFailure !== null) return Effect.fail(server.saveFailure);
          if (input.variant !== undefined) {
            const { versionId, device, region } = input.variant;
            const capture = {
              device,
              region,
              id: `${versionId.slice(0, -4)}${device === "phone" ? "0aaa" : "0bbb"}`,
              width: device === "phone" ? 390 : 1280,
              height: device === "phone" ? 844 : 800,
              scrollX: 0,
              scrollY: 0,
            };
            server.versions = server.versions.map((stored) =>
              stored.id === versionId
                ? { ...stored, captures: [...(stored.captures ?? []), capture] }
                : stored,
            );
            const stored = server.versions.find((entry) => entry.id === versionId)!;
            const answer = server.captureAnswerHolds.shift();
            return (answer === undefined ? Effect.void : Deferred.await(answer)).pipe(
              Effect.as(stored),
            );
          }
          const saved = { ...version(server.versions.length + 1), runId: input.runId };
          server.versions = [saved, ...server.versions];
          return Effect.succeed(saved);
        }),
      );
    }),
  };
  const session = yield* SubscriptionRef.make(Option.some({ client } as unknown as RpcSession));
  const supervisor = {
    target: new BearerConnectionTarget({ environmentId: env, label: "Test", connectionId: "test" }),
    session,
    state: yield* SubscriptionRef.make({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected" as const,
    }),
  } as EnvironmentSupervisor["Service"];
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry, {
      run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
      followStream: (_id, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor, supervisor),
    } as EnvironmentRegistry["Service"]),
  );
  const holdNextList = Effect.gen(function* () {
    const hold: Hold = {
      called: yield* Deferred.make<void>(),
      release: yield* Deferred.make<void>(),
    };
    server.listHolds.push(hold);
    return hold;
  });
  const reconnect = SubscriptionRef.set(session, Option.some({ client } as unknown as RpcSession));
  return {
    registry,
    server,
    client,
    holdNextList,
    reconnect,
    atoms: createPreviewVersionAtoms(runtime, options),
  };
});

describe("preview versions", () => {
  it.effect("shares one list read and shows a save at once, over a read sent before it", () =>
    Effect.gen(function* () {
      const { registry, client, atoms, holdNextList } = yield* setup();
      const shown = atoms.list(target);
      registry.mount(shown);
      registry.mount(atoms.list({ environmentId: env, input: { threadId } }));
      expect(yield* settled(registry, shown)).toEqual({ versions: [version(1)] });
      expect(client[WS_METHODS.previewVersionList]).toHaveBeenCalledTimes(1);

      const older = yield* holdNextList;
      registry.refresh(shown);
      yield* Deferred.await(older.called);
      const reread = yield* holdNextList;
      const saved = yield* atoms.save.run(registry, {
        environmentId: env,
        input: saveInput(version(2)),
      });
      expect(saved).toEqual(version(2));
      yield* Deferred.succeed(older.release, undefined);
      expect(registry.get(shown)).toMatchObject({
        _tag: "Success",
        waiting: true,
        value: { versions: [version(2), version(1)] },
      });

      yield* Deferred.succeed(reread.release, undefined);
      expect(yield* settled(registry, shown)).toEqual({ versions: [version(2), version(1)] });
      expect(client[WS_METHODS.previewVersionList]).toHaveBeenCalledTimes(3);
    }),
  );

  it.effect("joins a repeated save of one capture and re-reads the list after a refused save", () =>
    Effect.gen(function* () {
      const { registry, server, client, atoms, holdNextList } = yield* setup();
      const shown = atoms.list(target);
      registry.mount(shown);
      yield* settled(registry, shown);
      server.saveHold = yield* Deferred.make<void>();
      const frame = {
        src: "data:image/png;base64,AAAA",
        width: 1280,
        height: 800,
        scrollX: 0,
        scrollY: 0,
      };
      const capture = { ...saveInput(version(2)), runtime: "desktop" as const };
      const first = yield* atoms.save
        .run(registry, { environmentId: env, input: { ...capture, desktopFrame: frame } })
        .pipe(Effect.forkChild({ startImmediately: true }));
      const second = yield* atoms.save
        .run(registry, {
          environmentId: env,
          input: { ...capture, desktopFrame: { ...frame, scrollY: 40 } },
        })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(server.saveHold, undefined);
      const saved = yield* Fiber.join(first);
      expect(yield* Fiber.join(second)).toBe(saved);
      expect(client[WS_METHODS.previewVersionSave]).toHaveBeenCalledTimes(1);
      expect(yield* settled(registry, shown)).toEqual({ versions: [saved, version(1)] });

      // Each extra size is a capture of its own. The footer is stored first but answers last,
      // so the list shows both sizes while its re-reads are still out.
      server.saveHold = null;
      const footerAnswer = yield* Deferred.make<void>();
      server.captureAnswerHolds.push(footerAnswer);
      const afterPhone = yield* holdNextList;
      const afterFooter = yield* holdNextList;
      const size = (device: "desktop" | "phone", region: "top" | "footer") => ({
        environmentId: env,
        input: { ...saveInput(saved), variant: { versionId: saved.id, device, region } },
      });
      const footer = yield* atoms.save
        .run(registry, size("desktop", "footer"))
        .pipe(Effect.forkChild({ startImmediately: true }));
      const footerAgain = yield* atoms.save
        .run(registry, size("desktop", "footer"))
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* atoms.save.run(registry, size("phone", "top"));
      yield* Deferred.await(afterPhone.called);
      yield* Deferred.succeed(footerAnswer, undefined);
      const withFooter = yield* Fiber.join(footer);
      expect(yield* Fiber.join(footerAgain)).toBe(withFooter);
      expect(withFooter.captures?.map(({ device, region }) => `${device}/${region}`)).toEqual([
        "desktop/footer",
      ]);
      yield* Deferred.await(afterFooter.called);
      expect(client[WS_METHODS.previewVersionSave]).toHaveBeenCalledTimes(3);
      expect(registry.get(shown)).toMatchObject({
        _tag: "Success",
        waiting: true,
        value: {
          versions: [
            {
              id: saved.id,
              captures: [
                { device: "desktop", region: "footer" },
                { device: "phone", region: "top" },
              ],
            },
            version(1),
          ],
        },
      });
      yield* Deferred.succeed(afterFooter.release, undefined);
      yield* settled(registry, shown);

      server.saveFailure = new PreviewVersionError({
        reason: "conflict",
        detail: "This run already has a saved version.",
      });
      const reads = client[WS_METHODS.previewVersionList].mock.calls.length;
      const refused = yield* atoms.save
        .run(registry, { environmentId: env, input: saveInput(version(3)) })
        .pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "PreviewVersionError", reason: "conflict" });
      expect(client[WS_METHODS.previewVersionList]).toHaveBeenCalledTimes(reads + 1);
    }),
  );

  it.effect("shows a kept version at once", () =>
    Effect.gen(function* () {
      const { registry, client, atoms, holdNextList } = yield* setup();
      const shown = atoms.list(target);
      registry.mount(shown);
      yield* settled(registry, shown);
      yield* holdNextList;
      const input = { threadId, id: version(1).id, kept: true };
      yield* atoms.keep.run(registry, { environmentId: env, input });
      expect(client[WS_METHODS.previewVersionKeep]).toHaveBeenCalledWith(input);
      expect(registry.get(shown)).toMatchObject({
        value: { versions: [{ ...version(1), kept: true }] },
      });
    }),
  );

  it.effect("re-reads a shown list when the user returns or a run of its thread finishes", () =>
    Effect.gen(function* () {
      yield* useFakeTimers;
      const wakes = new Set<() => void>();
      const shell = Atom.make<{
        readonly latestRun: { readonly runId: RunId; readonly completedAt: string | null } | null;
      } | null>({ latestRun: { runId: RunId.make("run-1"), completedAt: "2026-12-17T10:01:00Z" } });
      const { registry, client, atoms } = yield* setup({
        subscribeWake: (wake) => {
          wakes.add(wake);
          return () => wakes.delete(wake);
        },
        threadShellAtom: (ref) => {
          expect(ref).toEqual({ environmentId: env, threadId });
          return shell;
        },
      });
      const reads = client[WS_METHODS.previewVersionList];
      const shown = atoms.list(target);
      registry.mount(shown);
      yield* settled(registry, shown);
      expect(reads).toHaveBeenCalledTimes(1);

      registry.set(shell, { latestRun: { runId: RunId.make("run-2"), completedAt: null } });
      yield* settled(registry, shown);
      expect(reads).toHaveBeenCalledTimes(1);
      registry.set(shell, {
        latestRun: { runId: RunId.make("run-2"), completedAt: "2026-12-17T10:02:00Z" },
      });
      yield* settled(registry, shown);
      expect(reads).toHaveBeenCalledTimes(2);

      // Returning to a tab reports visibility and then focus.
      for (const wake of wakes) wake();
      for (const wake of wakes) wake();
      vi.advanceTimersByTime(249);
      expect(reads).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(1);
      yield* settled(registry, shown);
      expect(reads).toHaveBeenCalledTimes(3);
    }),
  );

  it.effect("reads an image once and keeps it through a reconnect", () =>
    Effect.gen(function* () {
      const { registry, client, atoms, holdNextList, reconnect } = yield* setup();
      const image = atoms.image({ environmentId: env, input: { threadId, id: version(1).id } });
      const list = atoms.list(target);
      registry.mount(image);
      registry.mount(list);
      expect(yield* settled(registry, image)).toEqual({ src: imageSrc(version(1).id) });
      yield* settled(registry, list);
      // The list reads again on a reconnect, so once it has, every query has seen the new session.
      const reread = yield* holdNextList;
      yield* reconnect;
      yield* Deferred.await(reread.called);
      yield* Deferred.succeed(reread.release, undefined);
      expect(yield* settled(registry, image)).toEqual({ src: imageSrc(version(1).id) });
      expect(client[WS_METHODS.previewVersionRead]).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("keeps the most recently shown images within the entry and size bounds", () =>
    Effect.gen(function* () {
      const { atoms } = yield* setup();
      const mounted = new Set<object>();
      const registry = {
        mount: (atom: object) => {
          mounted.add(atom);
          return () => mounted.delete(atom);
        },
      } as unknown as AtomRegistry.AtomRegistry;
      const { maxEntries, maxChars } = PREVIEW_VERSION_IMAGE_CACHE;
      const images = Array.from({ length: maxEntries + 2 }, (_, n) =>
        atoms.image({ environmentId: env, input: { threadId, id: version(n + 1).id } }),
      );
      const first = images[0]!;
      for (const image of images.slice(0, maxEntries)) atoms.keepImage(registry, image, 10);
      // Shown again, the first is now the newest, so the next one past the bound drops the second.
      atoms.keepImage(registry, first, 10);
      atoms.keepImage(registry, images[maxEntries]!, 10);
      expect(mounted).toEqual(
        new Set(images.slice(0, maxEntries + 1).filter((image) => image !== images[1])),
      );

      // A large image leaves room for three small ones: the most recently shown.
      atoms.keepImage(registry, images[maxEntries + 1]!, maxChars - 30);
      expect(mounted).toEqual(
        new Set([images[maxEntries - 1], first, images[maxEntries], images[maxEntries + 1]]),
      );
    }),
  );
});
