import type { DesktopUpdateState } from "@t3tools/contracts";
import { displayedVersion, reportedVersion } from "@t3tools/shared/releaseResource";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as Electron from "electron";
import { msg } from "gt-i18n";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import type { BackendStartupFailure } from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopObservability from "./DesktopObservability.ts";
import * as DesktopState from "./DesktopState.ts";
import { escapeHtml, renderHtml } from "../DesktopHtml.ts";
import recoveryTemplate from "./startupRecovery.html?raw";

const RELEASES_URL = "https://github.com/ExtraHighEffort-Labs/codeQomposer/releases";
// Buttons are plain links to this host; will-navigate cancels them and runs the action.
const ACTION_ORIGIN = "https://startup-recovery.invalid";
/** Sent to a window running without this computer's server once that server starts. */
export const LOCAL_SERVER_READY_ACTION = "local-server.ready";

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger(
  "desktop-startup-recovery",
);

export type StartupRecoveryOffer =
  | { readonly _tag: "Checking" }
  | { readonly _tag: "Update"; readonly version: string }
  | { readonly _tag: "Downloading"; readonly version: string; readonly percent: number | null }
  | { readonly _tag: "Releases" }
  | { readonly _tag: "ManagedPolicy" };

const STARTUP_RECOVERY_ACTIONS = [
  "retry",
  "update",
  "releases",
  "connections",
  "copy",
  "quit",
] as const;
type StartupRecoveryAction = (typeof STARTUP_RECOVERY_ACTIONS)[number];

/**
 * Switched-on saved connections in the catalog as a normal start loads it: decrypted whole,
 * credentials included, or migrated with its secrets from the older saved-environment list when no
 * catalog file exists. Only the count is used. `null` when unreadable; 0 when none or undecryptable.
 */
export function countSavedConnections(catalog: Option.Option<string>): number | null {
  if (Option.isNone(catalog)) return 0;
  try {
    const document: unknown = JSON.parse(catalog.value);
    if (typeof document !== "object" || document === null) return null;
    const { targets, disabledEnvironmentIds } = document as {
      targets?: unknown;
      disabledEnvironmentIds?: unknown;
    };
    if (!Array.isArray(targets)) return null;
    const disabled = new Set(Array.isArray(disabledEnvironmentIds) ? disabledEnvironmentIds : []);
    return targets.filter(
      (target: unknown) =>
        typeof target === "object" &&
        target !== null &&
        !disabled.has((target as { environmentId?: unknown }).environmentId),
    ).length;
  } catch {
    return null;
  }
}

/** What still works while this computer's server is down, and what waits for it. */
export interface StartupRecoveryMeanwhile {
  /** Switched-on saved connections, or `null` when they could not be counted. */
  readonly savedConnections: number | null;
  readonly waitingLinks: number;
}

// Even a build that failed before readiness may have migrated the database past the last good version.
function isRecoveryUpdate(update: DesktopUpdateState, version: string) {
  return (
    version !== update.notAppliedVersion &&
    compareSemverVersions(version, update.currentVersion) > 0
  );
}

export function resolveStartupRecoveryOffer(
  update: DesktopUpdateState,
  kind: BackendStartupFailure["kind"],
): StartupRecoveryOffer {
  if (
    update.status === "downloading" &&
    update.availableVersion !== null &&
    isRecoveryUpdate(update, update.availableVersion)
  ) {
    return {
      _tag: "Downloading",
      version: update.availableVersion,
      percent: update.downloadPercent,
    };
  }
  const updateVersion =
    update.downloadedVersion ?? (update.status === "available" ? update.availableVersion : null);
  if (updateVersion !== null && isRecoveryUpdate(update, updateVersion)) {
    return { _tag: "Update", version: updateVersion };
  }
  // A newer release can know a key this one refuses; an older one or the releases page cannot help.
  if (kind === "managed-policy") return { _tag: "ManagedPolicy" };
  if (update.enabled && (update.status === "idle" || update.status === "checking")) {
    return { _tag: "Checking" };
  }
  return { _tag: "Releases" };
}

// A redraw loads a new page; `autofocus` puts focus back on the button that caused it.
const actionLink = (
  action: StartupRecoveryAction,
  label: string,
  primary = false,
  autofocus = false,
) =>
  `<a class="button${primary ? " primary" : ""}" href="${ACTION_ORIGIN}/${action}"${autofocus ? " autofocus" : ""}>${escapeHtml(label)}</a>`;

function describeOffer(offer: StartupRecoveryOffer): { text: string; action: string } {
  switch (offer._tag) {
    case "Checking":
      return { text: m(msg("Checking for a newer version…")), action: "" };
    case "Update": {
      const version = displayedVersion(offer.version);
      return {
        text: m(msg`Version ${{ version }} is available. It can contain a fix.`),
        action: actionLink("update", m(msg`Update to ${{ version }}`), true),
      };
    }
    case "Downloading": {
      const version = displayedVersion(offer.version);
      return {
        text:
          offer.percent === null
            ? m(msg`Downloading ${{ version }}.`)
            : m(
                msg`Downloading ${{ version }} (${{ percent: String(Math.floor(offer.percent / 10) * 10) }}%).`,
              ),
        action: "",
      };
    }
    case "Releases":
      return {
        text: m(msg("Check the releases page for updates.")),
        action: actionLink("releases", m(msg("Open releases")), true),
      };
    case "ManagedPolicy":
      return {
        text: m(
          msg(
            "Your organization's managed policy stopped codeQomposer from starting. Send the details below to your IT administrator.",
          ),
        ),
        action: "",
      };
  }
}

/**
 * The port another program holds, from a server that could not listen, or `null` when the output
 * shows no port conflict. A port fixed by T3CODE_PORT is named from the setting itself.
 */
export function findPortConflict(
  output: string,
  configuredPort: number | null,
): { readonly port: number | null; readonly fixed: boolean } | null {
  if (!output.includes("EADDRINUSE")) return null;
  if (configuredPort !== null) return { port: configuredPort, fixed: true };
  // Node prints `listen EADDRINUSE: address already in use 127.0.0.1:3773`, or `port: 3773`.
  const found =
    /EADDRINUSE[^\n]*:(\d{1,5})\b/.exec(output)?.[1] ?? /\bport:\s*(\d{1,5})\b/.exec(output)?.[1];
  return { port: found === undefined ? null : Number(found), fixed: false };
}

function describePortConflict(conflict: { readonly port: number | null; readonly fixed: boolean }) {
  if (conflict.fixed && conflict.port !== null) {
    return m(
      msg`Port ${{ port: String(conflict.port) }} is set by T3CODE_PORT, and another program is using it. Close that program, or clear T3CODE_PORT and reopen codeQomposer to use a free port.`,
    );
  }
  // An unpinned port was free when codeQomposer opened; opening again chooses another free one.
  return conflict.port === null
    ? m(
        msg(
          "Another program is using this server's port. Close that program, or quit and reopen codeQomposer to choose a free port.",
        ),
      )
    : m(
        msg`Another program is using port ${{ port: String(conflict.port) }}, which codeQomposer chose when it opened. Close that program, or quit and reopen codeQomposer to choose a free port.`,
      );
}

function describeMeanwhile({ savedConnections, waitingLinks }: StartupRecoveryMeanwhile): {
  readonly text: ReadonlyArray<string>;
  readonly action: string;
} {
  const text: string[] = [];
  if (savedConnections === 0) {
    text.push(m(msg("No saved connections. A window opens once this computer's server starts.")));
  } else if (savedConnections === null) {
    text.push(m(msg("Saved connections to other computers may still work.")));
  } else if (savedConnections === 1) {
    text.push(m(msg("Your saved connection to another computer can still work.")));
  } else if (savedConnections > 1) {
    text.push(
      m(
        msg`Your ${{ count: String(savedConnections) }} saved connections to other computers can still work.`,
      ),
    );
  }
  if (waitingLinks === 1) {
    text.push(m(msg("A link is waiting. It opens when the main window does.")));
  } else if (waitingLinks > 1) {
    text.push(
      m(
        msg`${{ count: String(waitingLinks) }} links are waiting. They open when the main window does.`,
      ),
    );
  }
  // With nothing saved there is nothing to open yet; the window comes once this server starts.
  // An unreadable list may hold none, so its button checks rather than promising to open some.
  const action =
    savedConnections === 0
      ? ""
      : actionLink(
          "connections",
          savedConnections === null
            ? m(msg("Check saved connections"))
            : m(msg("Open saved connections")),
        );
  return { text, action };
}

// The app's own light and dark theme colors; this page cannot load the app's stylesheet.
const RECOVERY_BACKGROUND = { light: "#fbfbfc", dark: "#111215" } as const;

function buildStartupRecoveryHtml(input: {
  readonly appVersion: string;
  readonly isCodeQomposerBuild: boolean;
  readonly failure: BackendStartupFailure;
  readonly offer: StartupRecoveryOffer;
  readonly meanwhile: StartupRecoveryMeanwhile;
  readonly configuredPort: number | null;
  readonly copied: boolean;
  readonly retrying: boolean;
  readonly runtimeInterruption: boolean;
  readonly canRetry: boolean;
  readonly logDir: string;
}): string {
  const offer = describeOffer(input.offer);
  const meanwhile = describeMeanwhile(input.meanwhile);
  const output = input.failure.output.trim();
  const conflict = findPortConflict(output, input.configuredPort);
  const autoRetryStopped = input.failure.autoRetryStopped === true;
  const title = escapeHtml(
    input.runtimeInterruption
      ? m(msg("This computer's server stopped"))
      : m(msg("codeQomposer could not start")),
  );
  const retryAction =
    autoRetryStopped && input.canRetry && !input.retrying && input.offer._tag !== "Downloading"
      ? actionLink("retry", m(msg("Try again")), offer.action === "", false)
      : "";
  const version = reportedVersion(input.appVersion, input.isCodeQomposerBuild);
  const footerText =
    input.failure.kind === "incompatible-database"
      ? m(msg`Version ${{ version }}. Logs: ${{ logDir: input.logDir }}`)
      : autoRetryStopped
        ? m(
            msg`Version ${{ version }}. Automatic retries paused after repeated failures. Logs: ${{ logDir: input.logDir }}`,
          )
        : m(
            msg`Version ${{ version }}. codeQomposer tries again in the background. Logs: ${{ logDir: input.logDir }}`,
          );
  const paragraph = (text: string) => `<p>${escapeHtml(text)}</p>`;
  const status = (text: string) => `<p class="status" role="status">${escapeHtml(text)}</p>`;
  return renderHtml(recoveryTemplate, {
    lightBackground: RECOVERY_BACKGROUND.light,
    darkBackground: RECOVERY_BACKGROUND.dark,
    title,
    reason: escapeHtml(input.failure.reason),
    interruption: input.runtimeInterruption
      ? paragraph(
          m(
            msg(
              "Saved drafts, remote connections, and your open window stay as they are, and nothing will be sent automatically.",
            ),
          ),
        )
      : "",
    conflict: conflict === null ? "" : paragraph(describePortConflict(conflict)),
    description: escapeHtml(offer.text),
    retry: retryAction,
    action: offer.action,
    copy: actionLink("copy", m(msg("Copy details")), false, input.copied),
    quit: actionLink("quit", m(msg({ context: "button, quits the app" })`Quit`)),
    retrying: input.retrying ? status(m(msg("Trying to start this computer's server…"))) : "",
    copied: input.copied ? status(m(msg("Details copied."))) : "",
    meanwhile:
      !input.runtimeInterruption && (meanwhile.text.length > 0 || meanwhile.action)
        ? `<section class="meanwhile" aria-label="${escapeHtml(m(msg("While this computer's server is down")))}">${meanwhile.text.map(paragraph).join("")}${meanwhile.action ? `<div class="actions">${meanwhile.action}</div>` : ""}</section>`
        : "",
    details: escapeHtml(m(msg("Startup details"))),
    output: escapeHtml(output.length > 0 ? output : m(msg("The server wrote no output."))),
    footer: escapeHtml(footerText),
  });
}

/** Shows a self-contained error window while the primary backend fails to start, so a broken release still opens. */
export const listen: Effect.Effect<
  void,
  never,
  | DesktopState.DesktopState
  | DesktopUpdates.DesktopUpdates
  | DesktopEnvironment.DesktopEnvironment
  | ElectronApp.ElectronApp
  | ElectronShell.ElectronShell
  | ElectronTheme.ElectronTheme
  | ElectronWindow.ElectronWindow
  | DesktopWindow.DesktopWindow
  | DesktopConnectionCatalogStore.DesktopConnectionCatalogStore
  | Scope.Scope
> = Effect.gen(function* () {
  const { primaryBackendStartup, quitting, waitingLinks, openedWithoutBackend } =
    yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const backendPool = yield* Effect.serviceOption(DesktopBackendPool.DesktopBackendPool);
  const catalogStore = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronShell = yield* ElectronShell.ElectronShell;
  const electronTheme = yield* ElectronTheme.ElectronTheme;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());

  const windowRef = yield* Ref.make(Option.none<Electron.BrowserWindow>());
  const failureRef = yield* Ref.make(Option.none<BackendStartupFailure>());
  const renderedHtmlRef = yield* Ref.make("");
  const checkedRef = yield* Ref.make(false);
  // Counted when the window first opens; the person adds connections in the app, not here.
  const savedConnectionsRef = yield* Ref.make<number | null>(0);
  const copiedRef = yield* Ref.make(false);
  const retryingRef = yield* Ref.make(false);
  let backendHasStarted = false;
  const { latest, changes: updateChanges } = yield* updates.subscribe;
  const updateStateRef = yield* Ref.make(latest);

  const offer = Effect.all([Ref.get(updateStateRef), Ref.get(failureRef)]).pipe(
    Effect.map(([state, failure]) =>
      resolveStartupRecoveryOffer(state, Option.isSome(failure) ? failure.value.kind : "generic"),
    ),
  );

  const render = Effect.gen(function* () {
    const window = yield* Ref.get(windowRef);
    const failure = yield* Ref.get(failureRef);
    if (Option.isNone(window) || Option.isNone(failure) || window.value.isDestroyed()) return;
    const html = buildStartupRecoveryHtml({
      appVersion: environment.appVersion,
      isCodeQomposerBuild: environment.isCodeQomposerBuild,
      failure: failure.value,
      offer: yield* offer,
      meanwhile: {
        savedConnections: yield* Ref.get(savedConnectionsRef),
        waitingLinks: yield* SubscriptionRef.get(waitingLinks),
      },
      configuredPort: Option.getOrNull(environment.configuredBackendPort),
      copied: yield* Ref.get(copiedRef),
      retrying: yield* Ref.get(retryingRef),
      runtimeInterruption: backendHasStarted,
      canRetry: Option.isSome(backendPool),
      logDir: environment.logDir,
    });
    if ((yield* Ref.getAndSet(renderedHtmlRef, html)) === html) return;
    void window.value.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  const runAction = Effect.fn("desktop.startupRecovery.runAction")(function* (
    action: StartupRecoveryAction,
  ) {
    yield* logInfo("startup recovery action", { action });
    const current = yield* offer;
    switch (action) {
      case "retry": {
        if (Option.isNone(backendPool) || (yield* Ref.getAndSet(retryingRef, true))) return;
        yield* Ref.set(copiedRef, false);
        yield* render;
        const primary = yield* backendPool.value.primary;
        yield* primary.start;
        return;
      }
      case "update": {
        if (current._tag !== "Update") return;
        let state = yield* updates.getState;
        if (state.downloadedVersion === null) {
          // The download re-checks first, so it can fetch a newer build than the one offered.
          const download = yield* updates.download;
          if (!download.completed) return;
          state = download.state;
        }
        if (state.downloadedVersion !== null && isRecoveryUpdate(state, state.downloadedVersion)) {
          yield* updates.installPrepared(state.downloadedVersion);
        }
        return;
      }
      case "releases":
        yield* electronShell.openExternal(RELEASES_URL);
        return;
      case "connections":
        // Saved connections sign in with their own stored credentials; this server keeps retrying.
        yield* desktopWindow.openWithoutBackend.pipe(
          Effect.catch((error) =>
            logWarning("could not open saved connections", { errorTag: error._tag }),
          ),
        );
        return;
      case "copy": {
        const failure = yield* Ref.get(failureRef);
        if (Option.isNone(failure)) return;
        yield* electronShell.copyText(
          `codeQomposer ${reportedVersion(environment.appVersion, environment.isCodeQomposerBuild)} (${environment.platform} ${environment.processArch}) could not start.\n${failure.value.reason}\n\n${failure.value.output}`,
        );
        // Without scripts the page cannot confirm the copy itself; draw it again saying so.
        yield* Ref.set(copiedRef, true);
        yield* render;
        return;
      }
      case "quit":
        yield* electronApp.quit;
        return;
    }
  });

  const show = Effect.fn("desktop.startupRecovery.show")(
    function* (options?: { readonly forceOverVisibleMain?: boolean }) {
      if (yield* Ref.get(quitting)) return;
      // A visible boot shell still needs recovery if the backend has never started, or once
      // automatic restarts pause after repeated failures and require explicit user retry.
      const main = yield* electronWindow.main;
      const shouldSuppressOverVisibleMain =
        options?.forceOverVisibleMain !== true &&
        backendHasStarted &&
        !Option.exists(
          yield* Ref.get(failureRef),
          (failure) => failure.kind === "incompatible-database",
        ) &&
        Option.isSome(main) &&
        !main.value.isDestroyed() &&
        main.value.isVisible();
      const existing = yield* Ref.get(windowRef);
      if (Option.isSome(existing) && !existing.value.isDestroyed()) {
        yield* render;
        if (!shouldSuppressOverVisibleMain) {
          yield* electronWindow.reveal(existing.value);
        }
        return;
      }
      if (shouldSuppressOverVisibleMain) return;
      const shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
      const window = yield* electronWindow.create(
        {
          width: 640,
          height: 480,
          minWidth: 420,
          minHeight: 320,
          show: false,
          title: backendHasStarted
            ? m(msg("This computer's server stopped"))
            : m(msg("codeQomposer could not start")),
          autoHideMenuBar: true,
          backgroundColor: shouldUseDarkColors
            ? RECOVERY_BACKGROUND.dark
            : RECOVERY_BACKGROUND.light,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            javascript: false,
          },
        },
        { auxiliary: true },
      );
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        const action = STARTUP_RECOVERY_ACTIONS.find((name) => url === `${ACTION_ORIGIN}/${name}`);
        if (action !== undefined) runFork(runAction(action));
      });
      window.once("ready-to-show", () => {
        if (!window.isDestroyed()) window.show();
      });
      window.once("closed", () => {
        runFork(
          Ref.set(windowRef, Option.none()).pipe(Effect.andThen(Ref.set(renderedHtmlRef, ""))),
        );
      });
      yield* Ref.set(windowRef, Option.some(window));
      yield* render;
      yield* logInfo("startup recovery window shown");
    },
    (effect, _options?: { readonly forceOverVisibleMain?: boolean }) =>
      Effect.catch(effect, (error) =>
        logWarning("could not show startup recovery", { errorTag: error._tag }),
      ),
  );

  const close = Effect.gen(function* () {
    const window = yield* Ref.getAndSet(windowRef, Option.none());
    if (Option.isSome(window) && !window.value.isDestroyed()) window.value.close();
  });

  const closeWhenMainReady = Effect.gen(function* () {
    if ((yield* SubscriptionRef.get(primaryBackendStartup))._tag !== "Ready") return;
    const main = yield* electronWindow.main;
    if (Option.isSome(main) && !main.value.isDestroyed() && main.value.isVisible()) yield* close;
  });

  yield* electronApp.on(
    "browser-window-created",
    (_event: Electron.Event, window: Electron.BrowserWindow) => {
      window.on("show", () => runFork(closeWhenMainReady));
    },
  );

  yield* updateChanges.pipe(
    Stream.runForEach((state) => Ref.set(updateStateRef, state).pipe(Effect.andThen(render))),
    Effect.forkScoped,
  );

  // A link handed over while the window is the only one open says it waits, in front.
  let lastWaiting = 0;
  yield* SubscriptionRef.changes(waitingLinks).pipe(
    Stream.runForEach((count) =>
      Effect.gen(function* () {
        const arrived = count > lastWaiting;
        lastWaiting = count;
        const failure = yield* Ref.get(failureRef);
        if (Option.isNone(failure)) return;
        yield* render;
        if (arrived) {
          yield* show({ forceOverVisibleMain: failure.value.autoRetryStopped === true });
        }
      }),
    ),
    Effect.forkScoped,
  );

  yield* SubscriptionRef.changes(primaryBackendStartup).pipe(
    Stream.runForEach(
      Effect.fn("desktop.startupRecovery.onStartupChange")(function* (startup) {
        if (startup._tag === "Ready") {
          backendHasStarted = true;
          yield* Ref.set(retryingRef, false);
          yield* Ref.set(failureRef, Option.none());
          yield* closeWhenMainReady;
          // A window already working without this server offers to load it; nothing reloads under
          // the person.
          if (yield* Ref.get(openedWithoutBackend)) {
            yield* desktopWindow
              .dispatchMenuAction(LOCAL_SERVER_READY_ACTION, { reveal: false })
              .pipe(
                Effect.catch((error) =>
                  logWarning("could not announce the local server", { errorTag: error._tag }),
                ),
              );
          }
          return;
        }
        if (startup._tag !== "Failing") return;
        // Keep the first crash details, but replace them after a manual retry, once automatic
        // retries pause, or if a retry found a specific refusal.
        const existingFailure = yield* Ref.get(failureRef);
        const wasRetrying = yield* Ref.getAndSet(retryingRef, false);
        if (
          Option.isSome(existingFailure) &&
          !wasRetrying &&
          !(startup.autoRetryStopped === true && existingFailure.value.autoRetryStopped !== true) &&
          (startup.kind === "generic" || existingFailure.value.kind === startup.kind)
        )
          return;
        const { _tag, ...failure } = startup;
        if (Option.isNone(existingFailure)) {
          yield* Ref.set(
            savedConnectionsRef,
            yield* catalogStore.get.pipe(
              Effect.map(countSavedConnections),
              Effect.orElseSucceed(() => null),
            ),
          );
        }
        yield* Ref.set(copiedRef, false);
        yield* Ref.set(failureRef, Option.some(failure));
        // The backend manager already logs each failure's reason.
        yield* logWarning("primary backend failing to start", {
          autoRetryStopped: failure.autoRetryStopped === true,
          runtimeInterruption: backendHasStarted,
        });
        yield* show({ forceOverVisibleMain: failure.autoRetryStopped === true });
        if (!(yield* Ref.getAndSet(checkedRef, true))) {
          yield* updates.check("startup-recovery").pipe(Effect.forkScoped);
        }
      }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("startup recovery stopped", cause).pipe(
        Effect.annotateLogs({ component: "desktop-startup-recovery" }),
      ),
    ),
    Effect.forkScoped,
  );

  // macOS keeps running with no windows; the Dock icon must bring the error back.
  yield* electronApp.on("activate", () => {
    runFork(
      Ref.get(failureRef).pipe(
        Effect.flatMap((failure) =>
          Option.isSome(failure)
            ? show({ forceOverVisibleMain: failure.value.autoRetryStopped === true })
            : Effect.void,
        ),
      ),
    );
  });
});
