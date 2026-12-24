import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopState from "./DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { createInitialDesktopUpdateState } from "../updates/updateMachine.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import {
  countSavedConnections,
  findPortConflict,
  listen,
  LOCAL_SERVER_READY_ACTION,
  resolveStartupRecoveryOffer,
} from "./DesktopStartupRecovery.ts";

/** The saved catalog the store hands back, and a main window that opens without the server. */
const meanwhileServices = (
  catalog: Option.Option<string> = Option.none(),
  openWithoutBackend: Effect.Effect<void> = Effect.void,
  dispatched: string[] = [],
) =>
  Layer.mergeAll(
    Layer.succeed(DesktopConnectionCatalogStore.DesktopConnectionCatalogStore, {
      get: Effect.succeed(catalog),
    } as unknown as DesktopConnectionCatalogStore.DesktopConnectionCatalogStore["Service"]),
    Layer.succeed(DesktopWindow.DesktopWindow, {
      openWithoutBackend,
      dispatchMenuAction: (action: string) => Effect.sync(() => void dispatched.push(action)),
    } as unknown as DesktopWindow.DesktopWindow["Service"]),
  );

/** This build's environment; `configuredPort` stands in for T3CODE_PORT. */
const environmentLayer = (configuredPort: number | null = null) =>
  Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
    appVersion: "0.1.3",
    platform: "win32",
    processArch: "x64",
    logDir: "/task/logs",
    configuredBackendPort: Option.fromNullishOr(configuredPort),
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

const catalogWith = (environmentIds: string[], disabled: string[] = []) =>
  Option.some(
    JSON.stringify({
      schemaVersion: 1,
      targets: environmentIds.map((environmentId) => ({
        _tag: "BearerConnectionTarget",
        environmentId,
        label: environmentId,
        connectionId: `connection-${environmentId}`,
      })),
      profiles: [],
      credentials: [{ connectionId: "connection-build", credential: "secret-not-read" }],
      remoteDpopTokens: [],
      disabledEnvironmentIds: disabled,
    }),
  );

describe("countSavedConnections", () => {
  it("counts switched-on saved connections and nothing else", () => {
    expect(countSavedConnections(Option.none())).toBe(0);
    expect(countSavedConnections(catalogWith(["build", "laptop"], ["laptop"]))).toBe(1);
    expect(countSavedConnections(catalogWith(["build", "laptop"]))).toBe(2);
    // A catalog it cannot read is not called empty.
    expect(countSavedConnections(Option.some("{not json"))).toBeNull();
    expect(countSavedConnections(Option.some(JSON.stringify({ schemaVersion: 1 })))).toBeNull();
  });
});

const updateState = (patch: Partial<DesktopUpdateState>): DesktopUpdateState => ({
  ...createInitialDesktopUpdateState(
    "0.1.3",
    { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
    "latest",
  ),
  enabled: true,
  ...patch,
});

it("does not offer a downgrade after a startup failure", () => {
  expect(
    resolveStartupRecoveryOffer(
      updateState({ status: "downloaded", downloadedVersion: "0.1.2" }),
      "generic",
    ),
  ).toEqual({ _tag: "Releases" });
});

it.effect.each([false, true])("shows a refusal after a crash (started: %s)", (started) =>
  Effect.scoped(
    Effect.gen(function* () {
      const checked = yield* Deferred.make<void>();
      const mainSeen = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const loaded = yield* Queue.unbounded<string>();
      const main = {
        isDestroyed: () => false,
        isVisible: () => true,
      } as unknown as Electron.BrowserWindow;
      const recovery = {
        isDestroyed: () => false,
        close: () => Deferred.doneUnsafe(closed, Effect.void),
        loadURL: (url: string) => {
          Queue.offerUnsafe(loaded, decodeURIComponent(url));
          return Promise.resolve();
        },
        once: () => {},
        webContents: { setWindowOpenHandler: () => {}, on: () => {} },
      } as unknown as Electron.BrowserWindow;
      const state = yield* DesktopState.DesktopState;
      if (started) yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
      yield* listen.pipe(
        Effect.provide(
          Layer.mergeAll(
            environmentLayer(),
            Layer.succeed(ElectronApp.ElectronApp, {
              on: () => Effect.void,
            } as unknown as ElectronApp.ElectronApp["Service"]),
            Layer.succeed(
              ElectronShell.ElectronShell,
              {} as ElectronShell.ElectronShell["Service"],
            ),
            Layer.succeed(ElectronTheme.ElectronTheme, {
              shouldUseDarkColors: Effect.succeed(false),
            } as ElectronTheme.ElectronTheme["Service"]),
            Layer.succeed(ElectronWindow.ElectronWindow, {
              main: Deferred.succeed(mainSeen, undefined).pipe(Effect.as(Option.some(main))),
              create: () => Effect.succeed(recovery),
              reveal: () => Effect.void,
            } as unknown as ElectronWindow.ElectronWindow["Service"]),
            Layer.succeed(DesktopUpdates.DesktopUpdates, {
              subscribe: Effect.succeed({
                latest: updateState({ status: "up-to-date" }),
                changes: Stream.empty,
              }),
              check: () => Deferred.succeed(checked, undefined),
            } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
            meanwhileServices(),
          ),
        ),
      );
      if (started) yield* Deferred.await(mainSeen);
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "Server failed before readiness",
        kind: "generic",
        output: "Failure details",
      });
      yield* Deferred.await(checked);
      if (!started) expect(yield* Queue.take(loaded)).toContain("Failure details");
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "Server refused startup",
        kind: "incompatible-database",
        output: "Conflicting migration",
      });
      const html = yield* Queue.take(loaded);
      expect(html).toContain("Conflicting migration");
      expect(html).not.toContain("tries again");
      yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
      yield* Deferred.await(closed);
    }),
  ).pipe(Effect.provide(DesktopState.layer)),
);

it.effect("installs the build the update action downloaded, not the one it offered", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const installed = yield* Deferred.make<string>();
      const shown = yield* Deferred.make<void>();
      let navigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
      const recovery = {
        isDestroyed: () => false,
        loadURL: () => Promise.resolve(),
        once: () => {},
        webContents: {
          setWindowOpenHandler: () => {},
          on: (_event: string, listener: typeof navigate) => {
            navigate = listener;
            Deferred.doneUnsafe(shown, Effect.void);
          },
        },
      } as unknown as Electron.BrowserWindow;
      const offered = updateState({ status: "available", availableVersion: "0.1.4" });
      const state = yield* DesktopState.DesktopState;
      yield* listen.pipe(
        Effect.provide(
          Layer.mergeAll(
            environmentLayer(),
            Layer.succeed(ElectronApp.ElectronApp, {
              on: () => Effect.void,
            } as unknown as ElectronApp.ElectronApp["Service"]),
            Layer.succeed(
              ElectronShell.ElectronShell,
              {} as ElectronShell.ElectronShell["Service"],
            ),
            Layer.succeed(ElectronTheme.ElectronTheme, {
              shouldUseDarkColors: Effect.succeed(false),
            } as ElectronTheme.ElectronTheme["Service"]),
            Layer.succeed(ElectronWindow.ElectronWindow, {
              main: Effect.succeedNone,
              create: () => Effect.succeed(recovery),
            } as unknown as ElectronWindow.ElectronWindow["Service"]),
            Layer.succeed(DesktopUpdates.DesktopUpdates, {
              subscribe: Effect.succeed({ latest: offered, changes: Stream.empty }),
              check: () => Effect.void,
              getState: Effect.succeed(offered),
              // A release published since the offer: the download fetches it instead.
              download: Effect.succeed({
                accepted: true,
                completed: true,
                state: updateState({ status: "downloaded", downloadedVersion: "0.1.5" }),
              }),
              installPrepared: (version: string) => Deferred.succeed(installed, version),
            } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
            meanwhileServices(),
          ),
        ),
      );
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "Server failed before readiness",
        kind: "incompatible-database",
        output: "Failure details",
      });
      yield* Deferred.await(shown);
      navigate!({ preventDefault: () => {} }, "https://startup-recovery.invalid/update");
      expect(yield* Deferred.await(installed)).toBe("0.1.5");
    }),
  ).pipe(Effect.provide(DesktopState.layer)),
);

it.effect("tells what still works, holds a link, and opens saved connections on request", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();
      const shown = yield* Deferred.make<void>();
      const pages: string[] = [];
      const dispatched: string[] = [];
      let revealed = 0;
      let navigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
      const recovery = {
        isDestroyed: () => false,
        loadURL: (url: string) => {
          pages.push(decodeURIComponent(url));
          Deferred.doneUnsafe(shown, Effect.void);
          return Promise.resolve();
        },
        once: () => {},
        webContents: {
          setWindowOpenHandler: () => {},
          on: (_event: string, listener: typeof navigate) => {
            navigate = listener;
          },
        },
      } as unknown as Electron.BrowserWindow;
      const state = yield* DesktopState.DesktopState;
      yield* listen.pipe(
        Effect.provide(
          Layer.mergeAll(
            environmentLayer(),
            Layer.succeed(ElectronApp.ElectronApp, {
              on: () => Effect.void,
            } as unknown as ElectronApp.ElectronApp["Service"]),
            Layer.succeed(
              ElectronShell.ElectronShell,
              {} as ElectronShell.ElectronShell["Service"],
            ),
            Layer.succeed(ElectronTheme.ElectronTheme, {
              shouldUseDarkColors: Effect.succeed(false),
            } as ElectronTheme.ElectronTheme["Service"]),
            Layer.succeed(ElectronWindow.ElectronWindow, {
              main: Effect.succeedNone,
              create: () => Effect.succeed(recovery),
              reveal: () => Effect.sync(() => void revealed++),
            } as unknown as ElectronWindow.ElectronWindow["Service"]),
            Layer.succeed(DesktopUpdates.DesktopUpdates, {
              subscribe: Effect.succeed({
                latest: updateState({ status: "disabled" }),
                changes: Stream.empty,
              }),
              check: () => Effect.void,
            } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
            meanwhileServices(
              catalogWith(["build", "laptop"], ["laptop"]),
              Deferred.succeed(opened, undefined).pipe(
                Effect.andThen(Ref.set(state.openedWithoutBackend, true)),
                Effect.asVoid,
              ),
              dispatched,
            ),
          ),
        ),
      );
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "Server failed before readiness",
        kind: "generic",
        output: "database disk image is malformed",
      });
      yield* Deferred.await(shown);
      const first = pages.at(-1)!;
      expect(first).toContain("Your saved connection to another computer can still work.");
      expect(first).toContain("Open saved connections");
      expect(first).not.toContain("secret-not-read");

      // A link handed over meanwhile waits, says so, and brings the window forward.
      yield* SubscriptionRef.set(state.waitingLinks, 1);
      yield* Effect.yieldNow;
      expect(pages.at(-1)).toContain("A link is waiting. It opens when the main window does.");
      expect(revealed).toBe(1);

      navigate!({ preventDefault: () => {} }, "https://startup-recovery.invalid/connections");
      yield* Deferred.await(opened);
      // The window loaded without this server: it now runs without it until it loads again.
      expect(yield* DesktopState.runsWithoutBackend).toBe(true);

      // Once the server starts, that window is told, and a window loading now uses the server.
      yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
      yield* Effect.yieldNow;
      expect(dispatched).toEqual([LOCAL_SERVER_READY_ACTION]);
      expect(yield* DesktopState.runsWithoutBackend).toBe(false);
    }),
  ).pipe(Effect.provide(DesktopState.layer)),
);

describe("findPortConflict", () => {
  it("names the port another program holds, and whether T3CODE_PORT pinned it", () => {
    const held = "Error: listen EADDRINUSE: address already in use 127.0.0.1:3774";
    expect(findPortConflict(held, null)).toEqual({ port: 3774, fixed: false });
    expect(findPortConflict("listen EADDRINUSE: address already in use ::1:3775", null)).toEqual({
      port: 3775,
      fixed: false,
    });
    expect(findPortConflict("code: 'EADDRINUSE',\n  port: 3776\n", null)).toEqual({
      port: 3776,
      fixed: false,
    });
    expect(findPortConflict("code: 'EADDRINUSE'", null)).toEqual({ port: null, fixed: false });
    expect(findPortConflict(held, 4000)).toEqual({ port: 4000, fixed: true });
    expect(findPortConflict("database disk image is malformed", 4000)).toBeNull();
  });
});

/** Opens recovery for one failure; `page` waits for the next page it loads, `press` clicks a button. */
const openRecovery = Effect.fn("test.openRecovery")(function* (input: {
  readonly catalog: Option.Option<string>;
  readonly output: string;
  readonly configuredPort?: number;
  readonly copied?: Array<string>;
}) {
  const loaded = yield* Queue.unbounded<string>();
  let navigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
  const recovery = {
    isDestroyed: () => false,
    loadURL: (url: string) => {
      Queue.offerUnsafe(loaded, decodeURIComponent(url));
      return Promise.resolve();
    },
    once: () => {},
    webContents: {
      setWindowOpenHandler: () => {},
      on: (_event: string, listener: typeof navigate) => {
        navigate = listener;
      },
    },
  } as unknown as Electron.BrowserWindow;
  const state = yield* DesktopState.DesktopState;
  yield* listen.pipe(
    Effect.provide(
      Layer.mergeAll(
        environmentLayer(input.configuredPort ?? null),
        Layer.succeed(ElectronApp.ElectronApp, {
          on: () => Effect.void,
        } as unknown as ElectronApp.ElectronApp["Service"]),
        Layer.succeed(ElectronShell.ElectronShell, {
          copyText: (text: string) => Effect.sync(() => void input.copied?.push(text)),
        } as unknown as ElectronShell.ElectronShell["Service"]),
        Layer.succeed(ElectronTheme.ElectronTheme, {
          shouldUseDarkColors: Effect.succeed(false),
        } as ElectronTheme.ElectronTheme["Service"]),
        Layer.succeed(ElectronWindow.ElectronWindow, {
          main: Effect.succeedNone,
          create: () => Effect.succeed(recovery),
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Layer.succeed(DesktopUpdates.DesktopUpdates, {
          subscribe: Effect.succeed({
            latest: updateState({ status: "disabled" }),
            changes: Stream.empty,
          }),
          check: () => Effect.void,
        } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
        meanwhileServices(input.catalog),
      ),
    ),
  );
  yield* SubscriptionRef.set(state.primaryBackendStartup, {
    _tag: "Failing",
    reason: "The server could not start (exit code 1).",
    kind: "generic",
    output: input.output,
  });
  return {
    page: Queue.take(loaded),
    press: (action: string) =>
      navigate!({ preventDefault: () => {} }, `https://startup-recovery.invalid/${action}`),
  };
});

it.effect.each([
  {
    catalog: Option.none<string>(),
    says: "No saved connections. A window opens once this computer's server starts.",
    button: null,
  },
  {
    catalog: Option.some("{not json"),
    says: "Saved connections to other computers may still work.",
    button: "Check saved connections",
  },
  {
    catalog: catalogWith(["build", "laptop"]),
    says: "Your 2 saved connections to other computers can still work.",
    button: "Open saved connections",
  },
])("offers saved connections only as far as it knows them: $button", ({ catalog, says, button }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const recovery = yield* openRecovery({ catalog, output: "Failure details" });
      // The page escapes apostrophes.
      const page = (yield* recovery.page).replaceAll("&#39;", "'");
      expect(page).toContain(says);
      for (const label of ["Check saved connections", "Open saved connections"]) {
        if (label === button) expect(page).toContain(label);
        else expect(page).not.toContain(label);
      }
      if (button === null) expect(page).not.toContain("startup-recovery.invalid/connections");
    }),
  ).pipe(Effect.provide(DesktopState.layer)),
);

it.effect("explains a held port and confirms a copy without leaving the page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const copied: string[] = [];
      const output = "Error: listen EADDRINUSE: address already in use 127.0.0.1:4000";
      const recovery = yield* openRecovery({
        catalog: Option.none(),
        output,
        configuredPort: 4000,
        copied,
      });
      const first = yield* recovery.page;
      expect(first).toContain("Port 4000 is set by T3CODE_PORT, and another program is using it.");
      expect(first).not.toContain("Details copied.");
      expect(first).not.toContain("autofocus");

      recovery.press("copy");
      const after = yield* recovery.page;
      expect(copied).toHaveLength(1);
      expect(copied[0]).toContain(
        "codeQomposer based on T3 Code 0.1.3 (win32 x64) could not start.",
      );
      expect(copied[0]).toContain(output);
      expect(after).toContain('<p class="status" role="status">Details copied.</p>');
      expect(after).toContain('href="https://startup-recovery.invalid/copy" autofocus');
    }),
  ).pipe(Effect.provide(DesktopState.layer)),
);

it.effect(
  "surfaces a paused runtime server interruption with user-controlled retry without disturbing main",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const loaded = yield* Queue.unbounded<string>();
        const retryStarted = yield* Deferred.make<void>();
        let closeCount = 0;
        let navigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
        const mainReloads: string[] = [];
        const main = {
          isDestroyed: () => false,
          isVisible: () => true,
          on: () => {},
          once: () => {},
          webContents: {
            reload: () => mainReloads.push("reload"),
          },
        } as unknown as Electron.BrowserWindow;
        const recovery = {
          isDestroyed: () => false,
          close: () => {
            closeCount += 1;
          },
          loadURL: (url: string) => {
            Queue.offerUnsafe(loaded, decodeURIComponent(url));
            return Promise.resolve();
          },
          once: () => {},
          webContents: {
            setWindowOpenHandler: () => {},
            on: (_event: string, listener: typeof navigate) => {
              navigate = listener;
            },
          },
        } as unknown as Electron.BrowserWindow;
        const state = yield* DesktopState.DesktopState;
        yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
        yield* listen.pipe(
          Effect.provide(
            Layer.mergeAll(
              environmentLayer(),
              Layer.succeed(ElectronApp.ElectronApp, {
                on: () => Effect.void,
              } as unknown as ElectronApp.ElectronApp["Service"]),
              Layer.succeed(
                ElectronShell.ElectronShell,
                {} as ElectronShell.ElectronShell["Service"],
              ),
              Layer.succeed(ElectronTheme.ElectronTheme, {
                shouldUseDarkColors: Effect.succeed(false),
              } as ElectronTheme.ElectronTheme["Service"]),
              Layer.succeed(ElectronWindow.ElectronWindow, {
                main: Effect.succeedSome(main),
                create: () => Effect.succeed(recovery),
              } as unknown as ElectronWindow.ElectronWindow["Service"]),
              Layer.succeed(DesktopUpdates.DesktopUpdates, {
                subscribe: Effect.succeed({
                  latest: updateState({ status: "disabled" }),
                  changes: Stream.empty,
                }),
                check: () => Effect.void,
              } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
              Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
                primary: Effect.succeed({
                  start: Deferred.succeed(retryStarted, undefined).pipe(Effect.asVoid),
                }),
              } as unknown as DesktopBackendPool.DesktopBackendPool["Service"]),
              meanwhileServices(),
            ),
          ),
        );
        yield* Effect.yieldNow;

        // First failing report while automatic retries are still running stays quiet over a visible main window.
        yield* SubscriptionRef.set(state.primaryBackendStartup, {
          _tag: "Failing",
          reason: "The server could not start (code=1).",
          kind: "generic",
          output: "transient crash",
          autoRetryStopped: false,
        });
        yield* Effect.yieldNow;
        expect(Option.isNone(yield* Queue.poll(loaded))).toBe(true);

        // Once automatic retries pause, recovery surfaces with an explicit Retry action and leaves main untouched.
        yield* SubscriptionRef.set(state.primaryBackendStartup, {
          _tag: "Failing",
          reason: "The server could not start (code=1).",
          kind: "generic",
          output: "Error: listen EADDRINUSE: address already in use 127.0.0.1:3773",
          autoRetryStopped: true,
        });
        const page = yield* Queue.take(loaded);
        expect(page).toContain("https://startup-recovery.invalid/retry");
        expect(page).toContain("Automatic retries paused");
        expect(mainReloads).toEqual([]);

        navigate!({ preventDefault: () => {} }, "https://startup-recovery.invalid/retry");
        const retryingPage = yield* Queue.take(loaded);
        expect(retryingPage).toContain("Trying to start this computer&#39;s server");
        yield* Deferred.await(retryStarted);
        expect(mainReloads).toEqual([]);

        // If the manual retry hits another non-paused failure, the already-open recovery window must update out of retrying state.
        yield* SubscriptionRef.set(state.primaryBackendStartup, {
          _tag: "Failing",
          reason: "The server could not start (code=2).",
          kind: "generic",
          output: "retry failed output",
          autoRetryStopped: false,
        });
        const afterRetryFailure = yield* Queue.take(loaded);
        expect(afterRetryFailure).not.toContain("Trying to start this computer&#39;s server");
        expect(afterRetryFailure).toContain("retry failed output");

        // Once the local backend recovers, the recovery window closes without reloading main.
        yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
        yield* Effect.yieldNow;
        expect(closeCount).toBe(1);
        expect(mainReloads).toEqual([]);
      }),
    ).pipe(Effect.provide(DesktopState.layer)),
);
