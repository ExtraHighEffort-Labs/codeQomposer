import {
  type AtomCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentAuthorizationError,
  type EnvironmentId,
  type ThreadId,
  threadNotificationTag,
  WebPushError,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AtomRegistry } from "effect/reactivity";

import { isElectron } from "./env";
import { primaryEnvironmentIdAtom } from "./state/primaryEnvironment";
import { primaryServerConfigAtom, serverEnvironment } from "./state/server";
import { environmentShell } from "./state/shell";
import { subscribeThisBrowser } from "./webPush.logic";
import {
  readNotificationPermission,
  readWebPushPreference,
  WEB_PUSH_STORAGE_KEY,
  type WebPushProblem,
  type WebPushStatus,
  webPushStatusAtom,
  writeWebPushPreference,
} from "./webPushState";

const isWebPushError = Schema.is(WebPushError);
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

type WebPushSupport = "supported" | "needs-https" | "add-to-home-screen" | "unsupported";

export function webPushSupport(): WebPushSupport {
  if (!window.isSecureContext) return "needs-https";
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) {
    return "supported";
  }
  // iOS offers Web Push only to a page opened from the Home Screen.
  const ios =
    /iP(?:hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return ios && !window.matchMedia("(display-mode: standalone)").matches
    ? "add-to-home-screen"
    : "unsupported";
}

/** The environment that serves this page, when it can push to this browser. */
function pushEnvironment(registry: AtomRegistry.AtomRegistry): EnvironmentId | null {
  if (isElectron || webPushSupport() !== "supported") return null;
  if (registry.get(primaryServerConfigAtom)?.environment.capabilities.webPush !== true) return null;
  return registry.get(primaryEnvironmentIdAtom);
}

function update(registry: AtomRegistry.AtomRegistry, patch: Partial<WebPushStatus>) {
  registry.set(webPushStatusAtom, {
    ...registry.get(webPushStatusAtom),
    permission: readNotificationPermission(),
    ...patch,
  });
}

async function call<Input, A, E>(
  registry: AtomRegistry.AtomRegistry,
  command: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: Input }, A, E>,
  environmentId: EnvironmentId,
  input: Input,
): Promise<A> {
  const result = await runAtomCommand(
    registry,
    command,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

function problemOf(error: unknown): WebPushProblem {
  if (isWebPushError(error)) return { kind: "server", detail: error.detail };
  if (isAuthorizationError(error)) return { kind: "forbidden" };
  // The service worker and push APIs reject with DOMExceptions; anything else is the connection.
  return { kind: error instanceof DOMException ? "browser" : "unreachable" };
}

// One change to the subscription at a time, across tabs too.
const exclusively = (task: () => Promise<void>) => navigator.locks.request("t3code:web-push", task);

async function currentSubscription() {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

function rememberEndpoint(endpoint: string | undefined) {
  writeWebPushPreference({ ...readWebPushPreference(), endpoint });
}

async function subscribeToServer(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  completions: boolean,
) {
  await navigator.serviceWorker.register("/sw.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  await subscribeThisBrowser(
    pushManager,
    {
      publicKey: async () =>
        (await call(registry, serverEnvironment.webPushKey, environmentId, {})).publicKey,
      isSubscribed: async (endpoint) =>
        (await call(registry, serverEnvironment.webPushSubscription, environmentId, { endpoint }))
          .subscribed,
      subscribe: async (input) => {
        const before = readWebPushPreference().endpoint;
        // Noted before it is sent, so turning off reaches the server even if this page closes now.
        rememberEndpoint(input.endpoint);
        try {
          await call(registry, serverEnvironment.webPushSubscribe, environmentId, input);
        } catch (error) {
          // A refusal stored nothing; a lost connection may have.
          if (problemOf(error).kind !== "unreachable") rememberEndpoint(before);
          throw error;
        }
      },
    },
    completions,
  );
}

/** Has the server drop an endpoint. Null while this page cannot reach it. */
type DropFromServer = (
  registry: AtomRegistry.AtomRegistry,
  endpoint: string,
) => Promise<unknown> | null;

const dropFromServer: DropFromServer = (registry, endpoint) => {
  const environmentId = pushEnvironment(registry);
  return environmentId === null
    ? null
    : call(registry, serverEnvironment.webPushUnsubscribe, environmentId, { endpoint });
};

/**
 * Takes turning off through to the end. The browser and the server are cleared apart, and whatever
 * fails is tried again on the next load or reconnect.
 */
function removeWebPush(registry: AtomRegistry.AtomRegistry, drop: DropFromServer): Promise<void> {
  return exclusively(async () => {
    // Turned on again while this waited its turn.
    if (readWebPushPreference().on) return;
    const saved = readWebPushPreference().endpoint;
    update(registry, { removing: true });
    try {
      // A browser that cannot look itself up must not keep the server from being told.
      const registration = await navigator.serviceWorker
        .getRegistration("/")
        .catch(() => undefined);
      const subscription = await registration?.pushManager.getSubscription().catch(() => null);
      const endpoint = saved ?? subscription?.endpoint;
      if (endpoint !== undefined) rememberEndpoint(endpoint);
      await subscription?.unsubscribe().catch(() => false);
      // The worker also handles offline navigation. Turning off alerts only drops the subscription.
      if (endpoint !== undefined) {
        await drop(registry, endpoint)?.then(
          () => rememberEndpoint(undefined),
          () => undefined,
        );
      }
    } finally {
      update(registry, { removing: false });
    }
  });
}

/** Brings the browser's subscription and the server's record in line with the saved choice. */
export async function syncWebPush(
  registry: AtomRegistry.AtomRegistry,
  drop = dropFromServer,
): Promise<void> {
  if (!readWebPushPreference().on) {
    update(registry, { active: null, problem: null });
    return removeWebPush(registry, drop);
  }
  const environmentId = pushEnvironment(registry);
  if (environmentId === null) return;
  await exclusively(async () => {
    const preference = readWebPushPreference();
    // Turned off while this waited its turn; the removal is next in line.
    if (!preference.on) return;
    if (readNotificationPermission() !== "granted") {
      return update(registry, { active: null, problem: { kind: "not-allowed" } });
    }
    update(registry, { busy: true });
    try {
      await subscribeToServer(registry, environmentId, preference.completions);
      update(registry, { active: environmentId, busy: false, problem: null });
    } catch (error) {
      const problem = problemOf(error);
      update(registry, {
        busy: false,
        problem,
        // A dropped connection leaves what the server already holds in place.
        ...(problem.kind === "unreachable" ? {} : { active: null }),
      });
    }
  });
}

export async function disableWebPush(
  registry: AtomRegistry.AtomRegistry,
  drop = dropFromServer,
): Promise<void> {
  writeWebPushPreference({ ...readWebPushPreference(), on: false });
  update(registry, { active: null, problem: null });
  if (webPushSupport() === "supported") await removeWebPush(registry, drop);
}

/** Call straight from the tap: browsers ask for permission only then. */
export async function enableWebPush(registry: AtomRegistry.AtomRegistry): Promise<void> {
  const permission = await Notification.requestPermission().catch(() => "default" as const);
  if (permission !== "granted") {
    return update(registry, { problem: { kind: "not-allowed" } });
  }
  const environmentId = pushEnvironment(registry);
  if (environmentId === null) return;
  writeWebPushPreference({ ...readWebPushPreference(), on: true });
  update(registry, { problem: null });
  await syncWebPush(registry);
  const { active, problem } = registry.get(webPushStatusAtom);
  if (active === environmentId && problem === null) return;
  // A setup that failed leaves the switch off and nothing behind.
  await disableWebPush(registry);
  update(registry, { problem });
}

export function setWebPushCompletions(
  registry: AtomRegistry.AtomRegistry,
  completions: boolean,
): Promise<void> {
  writeWebPushPreference({ ...readWebPushPreference(), completions });
  return syncWebPush(registry);
}

/** Sends one alert to this device, after repairing its subscription if needed. */
export async function sendWebPushTest(
  registry: AtomRegistry.AtomRegistry,
): Promise<WebPushProblem | null> {
  const environmentId = pushEnvironment(registry);
  if (environmentId === null) return { kind: "unreachable" };
  try {
    await syncWebPush(registry);
    const { problem } = registry.get(webPushStatusAtom);
    if (problem) return problem;
    const subscription = await currentSubscription();
    if (!subscription) return { kind: "browser" };
    await call(registry, serverEnvironment.webPushSendTest, environmentId, {
      endpoint: subscription.endpoint,
    });
    return null;
  } catch (error) {
    return problemOf(error);
  }
}

/** Takes this device's alerts for one conversation off the screen. */
async function clearAlerts(environmentId: EnvironmentId, threadId: ThreadId) {
  const registration = await navigator.serviceWorker.getRegistration("/");
  const tag = threadNotificationTag(environmentId, threadId);
  for (const alert of (await registration?.getNotifications({ tag })) ?? []) alert.close();
}

/**
 * Keeps this browser's subscription working, opens the conversation a tapped alert names and
 * clears alerts for conversations that have been read.
 */
export function startWebPush(registry: AtomRegistry.AtomRegistry, router: AnyRouter): () => void {
  if (isElectron || webPushSupport() !== "supported") return () => {};

  const onMessage = (event: MessageEvent) => {
    const data = event.data as { readonly type?: unknown; readonly url?: unknown } | null;
    if (data?.type === "t3code:open" && typeof data.url === "string") router.history.push(data.url);
  };
  navigator.serviceWorker.addEventListener("message", onMessage);
  navigator.serviceWorker.startMessages();

  const clearOpenThread = () => {
    if (document.visibilityState !== "visible" || !readWebPushPreference().on) return;
    const { environmentId, threadId } = (router.state.matches.at(-1)?.params ?? {}) as {
      readonly environmentId?: EnvironmentId;
      readonly threadId?: ThreadId;
    };
    if (environmentId && threadId) void clearAlerts(environmentId, threadId);
  };
  const unsubscribeRoute = router.subscribe("onResolved", clearOpenThread);

  let live = false;
  let ready = false;
  // Every return of the server, or of a signed-in session, checks the subscription again.
  const checkReady = () => {
    const next = live && pushEnvironment(registry) !== null;
    const became = next && !ready;
    ready = next;
    if (became) void syncWebPush(registry);
  };

  let watched: EnvironmentId | null = null;
  let unsubscribeShell = () => {};
  const visited = new Map<ThreadId, number>();
  const watchPrimary = () => {
    const environmentId = registry.get(primaryEnvironmentIdAtom);
    if (environmentId === watched) return checkReady();
    watched = environmentId;
    unsubscribeShell();
    unsubscribeShell = () => {};
    visited.clear();
    live = false;
    checkReady();
    if (environmentId === null) return;
    unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        live = shell.status === "live";
        checkReady();
        if (!live || Option.isNone(shell.snapshot)) return;
        for (const thread of shell.snapshot.value.threads) {
          const seen = thread.lastVisitedAt
            ? DateTime.toEpochMillis(thread.lastVisitedAt)
            : Number.NEGATIVE_INFINITY;
          const before = visited.get(thread.id);
          visited.set(thread.id, seen);
          // Read here or on another device while the page is open.
          if (before !== undefined && seen > before && readWebPushPreference().on) {
            void clearAlerts(environmentId, thread.id);
          }
        }
      },
      { immediate: true },
    );
  };
  const unsubscribePrimary = registry.subscribe(primaryEnvironmentIdAtom, watchPrimary);
  const unsubscribeConfig = registry.subscribe(primaryServerConfigAtom, checkReady);
  watchPrimary();

  // Alerts turned off while the server was away are still to be removed there.
  const removalPending = () => {
    const { on, endpoint } = readWebPushPreference();
    return !on && endpoint !== undefined;
  };
  if (!readWebPushPreference().on) void syncWebPush(registry);

  // Permission can change in browser settings while the app is away.
  const onVisibility = () => {
    if (document.visibilityState !== "visible") return;
    clearOpenThread();
    const { permission, problem } = registry.get(webPushStatusAtom);
    const changed = permission !== readNotificationPermission();
    update(registry, {});
    const repair = readWebPushPreference().on && (changed || problem !== null);
    if (ready && (repair || removalPending())) void syncWebPush(registry);
  };
  document.addEventListener("visibilitychange", onVisibility);
  // A switch was used in another tab. Its note of the endpoint alone needs nothing here.
  let choice = "";
  const onStorage = (event: StorageEvent) => {
    if (event.key !== WEB_PUSH_STORAGE_KEY || !ready) return;
    const { on, completions } = readWebPushPreference();
    const next = `${on}:${completions}`;
    if (next === choice) return;
    choice = next;
    void syncWebPush(registry);
  };
  window.addEventListener("storage", onStorage);

  return () => {
    navigator.serviceWorker.removeEventListener("message", onMessage);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("storage", onStorage);
    unsubscribeRoute();
    unsubscribeShell();
    unsubscribePrimary();
    unsubscribeConfig();
  };
}
