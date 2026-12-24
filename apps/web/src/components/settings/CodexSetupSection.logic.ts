import type {
  ChatGptHandoffState,
  ProviderAuthState,
  ProviderInstallState,
  ServerProvider,
} from "@t3tools/contracts";
import { providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";

export function readCodexSetupMode(config: unknown): "managed" | "existing" {
  return config !== null &&
    typeof config === "object" &&
    "setupMode" in config &&
    config.setupMode === "managed"
    ? "managed"
    : "existing";
}

const RUNNING_INSTALL_PHASES = new Set(["downloading", "extracting", "verifying"]);

/**
 * Whether the `started` install left a usable runtime; `undefined` until settled.
 * The subscription can still carry the previous operation's state when start
 * returns, so only a state with the same operation id settles a running install.
 */
export function settleProviderInstall(
  started: ProviderInstallState,
  current: ProviderInstallState | null,
): boolean | undefined {
  const state = RUNNING_INSTALL_PHASES.has(started.phase)
    ? current?.operationId === started.operationId
      ? current
      : null
    : started;
  if (state === null || RUNNING_INSTALL_PHASES.has(state.phase)) return undefined;
  return state.phase !== "failed" && state.phase !== "cancelled" && state.installedVersion !== null;
}

/**
 * The authorization page for a sign-in flow: a URL once the flow waits on the
 * browser, `null` once it ends without one, `undefined` while it is still
 * starting. A `flowId` limits this to one flow, because auth state is shared
 * per instance and another client can start a flow of its own.
 */
export function settleAuthorizationPage(
  state: ProviderAuthState | null,
  flowId: string | null,
): string | null | undefined {
  if (state === null || state.flowId === null) return undefined;
  if (flowId !== null && state.flowId !== flowId) return undefined;
  if (state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled")
    return null;
  if (state.phase !== "waiting") return undefined;
  const url =
    state.interaction?.type === "browser" ? state.interaction.url : state.authorizationUrl;
  return url ?? undefined;
}

export function settleHandoffAuthorizationPage(
  state: ChatGptHandoffState | null,
): string | null | undefined {
  if (state === null) return undefined;
  return state.phase === "finished" ? null : settleAuthorizationPage(state.state, null);
}

export function codexSetupReturnUrl(
  pageHref: string,
  desktopRoute: { pathname: string; searchStr: string; hash: string } | undefined,
  environmentId: string,
  instanceId: string,
) {
  const returnUrl = new URL(pageHref);
  if (desktopRoute) {
    // The renderer uses hash history; the OS callback carries a path on the same authority.
    returnUrl.pathname = desktopRoute.pathname;
    returnUrl.search = desktopRoute.searchStr;
    returnUrl.hash = desktopRoute.hash;
  }
  if (returnUrl.pathname === "/welcome") {
    returnUrl.hash = `agents:${environmentId}`;
    if (desktopRoute) returnUrl.searchParams.set("instanceId", instanceId);
  }
  if (returnUrl.pathname === "/settings/providers")
    returnUrl.searchParams.set("instanceId", instanceId);
  return returnUrl;
}

/**
 * The desktop callback listener a card waits on. A listener it cancelled or replaced settles late
 * and is ignored; the current one is let go when it settles, so the next attempt listens again.
 */
export function createCallbackReceiver() {
  let current: string | null = null;
  return {
    isListening: (url: string) => current === url,
    listen: (url: string) => {
      current = url;
    },
    stop: (url: string) => {
      if (current === url) current = null;
    },
    settle: (url: string) => {
      if (current !== url) return false;
      current = null;
      return true;
    },
  };
}

const expectedReturns = new Map<string, symbol[]>();

function forgetReturn(key: string, token: symbol) {
  const tokens = expectedReturns.get(key)?.filter((candidate) => candidate !== token) ?? [];
  if (tokens.length > 0) expectedReturns.set(key, tokens);
  else expectedReturns.delete(key);
}

/**
 * Expects one desktop sign-in return to `returnUrl` until `signal` aborts: Cancel, a newer
 * attempt or leaving the card. Only an expected return may move the window.
 */
export function expectProviderAuthReturn(returnUrl: string, signal: AbortSignal) {
  const key = providerAuthReturnUrl(returnUrl);
  if (!key || signal.aborted) return;
  const token = Symbol(key);
  expectedReturns.set(key, [...(expectedReturns.get(key) ?? []), token]);
  signal.addEventListener("abort", () => forgetReturn(key, token), { once: true });
}

/** Whether a delivered return was still expected. A repeated, late or cancelled one is not. */
export function takeProviderAuthReturn(href: string) {
  const key = providerAuthReturnUrl(href);
  const token = key ? expectedReturns.get(key)?.[0] : undefined;
  if (!key || token === undefined) return false;
  forgetReturn(key, token);
  return true;
}

const accountNameKey = (name: string) =>
  name.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase();

/** The account on this machine already shown with `displayName`, which a new one must not repeat. */
export function accountNamed(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  displayName: string,
) {
  const key = accountNameKey(displayName);
  return (
    providers?.find(
      (provider) => accountNameKey(provider.displayName ?? provider.instanceId) === key,
    ) ?? null
  );
}

/** The other accounts that record conversations in the same Codex home, so each can continue them. */
export function conversationPeers(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  instanceId: string,
) {
  const groupKey = providers?.find((provider) => provider.instanceId === instanceId)?.continuation
    ?.groupKey;
  if (!groupKey) return [];
  return (providers ?? []).filter(
    (provider) =>
      provider.instanceId !== instanceId && provider.continuation?.groupKey === groupKey,
  );
}
