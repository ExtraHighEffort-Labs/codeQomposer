import type * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

// Buttons are plain links to this host; will-navigate cancels them and runs the action.
const MAIN_WINDOW_RECOVERY_ACTION_ORIGIN = "https://renderer-recovery.invalid";

const MAIN_WINDOW_RECOVERY_ACTIONS = ["reload", "home", "copy", "quit"] as const;
export type MainWindowRecoveryAction = (typeof MAIN_WINDOW_RECOVERY_ACTIONS)[number];

export const RENDERER_RECOVERY_DELAYS_MS = [500, 750, 1_000] as const;
const RENDERER_RECOVERY_MAX_ATTEMPTS = 3;
export const RENDERER_RECOVERY_WINDOW_MS = 60_000;
export const RENDERER_UNRESPONSIVE_PROMPT_DELAY_MS = 5_000;
export const RENDERER_UNRESPONSIVE_REPROMPT_COOLDOWN_MS = 30_000;
export const RENDERER_HANG_RELOAD_FALLBACK_MS = 250;

const MAX_SAFE_RECOVERY_URL_LENGTH = 4_096;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const RECOVERY_PAGE_DATA_URL_PREFIX = "data:text/html;";

// Routes that carry one-time auth/pairing state or prompt-creation side effects must never replay on crash recovery.
const UNSAFE_RECOVERY_ROUTE_PREFIXES = [
  "/pair",
  "/connect",
  "/connect-agent",
  "/approve-agent",
  "/guest",
  "/new",
  "/link",
] as const;

const SENSITIVE_QUERY_KEYS = new Set([
  "access_token",
  "api_key",
  "apikey",
  "auth",
  "bootstrap",
  "callback",
  "code",
  "credential",
  "id_token",
  "nonce",
  "oauth",
  "pairing",
  "password",
  "prompt",
  "refresh_token",
  "secret",
  "session",
  "sig",
  "signature",
  "state",
  "ticket",
  "token",
]);

const SENSITIVE_FRAGMENT_PATTERN =
  /(?:^|[#&?])(?:codex-auth|token|code|secret|credential|password|access_token|id_token|refresh_token)=/i;

const AUTO_RECOVERABLE_CRASH_REASONS: ReadonlySet<Electron.RenderProcessGoneDetails["reason"]> =
  new Set(["crashed", "oom", "killed", "abnormal-exit"]);

const NATIVE_DIALOG_CRASH_REASONS: ReadonlySet<Electron.RenderProcessGoneDetails["reason"]> =
  new Set(["launch-failed", "integrity-failure"]);

const RECOVERY_BACKGROUND = { light: "#fbfbfc", dark: "#111215" } as const;

export type RendererCrashRecoveryPlan =
  | {
      readonly kind: "ignore";
      readonly nextTimestamps: readonly number[];
    }
  | {
      readonly kind: "auto-reload";
      readonly attempt: number;
      readonly delayMs: number;
      readonly nextTimestamps: readonly number[];
    }
  | {
      readonly kind: "recovery-page";
      readonly recentAttempts: number;
      readonly nextTimestamps: readonly number[];
    }
  | {
      readonly kind: "native-dialog";
      readonly recentAttempts: number;
      readonly nextTimestamps: readonly number[];
    };

export type MainWindowRecoveryIncident =
  | {
      readonly kind: "crash-loop";
      readonly reason: string;
      readonly exitCode: number;
      readonly attempts: number;
    }
  | {
      readonly kind: "load-failed";
      readonly errorCode: number;
      readonly errorDescription: string;
    };

export type UnresponsiveDialogAction = "wait" | "reload" | "home" | "quit";
export type FatalCrashDialogAction = "reload" | "home" | "quit" | "dismiss";

export function isMainWindowRecoveryActionUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).origin === MAIN_WINDOW_RECOVERY_ACTION_ORIGIN;
  } catch {
    return false;
  }
}

export function parseMainWindowRecoveryAction(rawUrl: string): MainWindowRecoveryAction | null {
  return (
    MAIN_WINDOW_RECOVERY_ACTIONS.find(
      (action) => rawUrl === `${MAIN_WINDOW_RECOVERY_ACTION_ORIGIN}/${action}`,
    ) ?? null
  );
}

export function isMainWindowRecoveryPageUrl(rawUrl: string): boolean {
  return rawUrl.startsWith(RECOVERY_PAGE_DATA_URL_PREFIX);
}

function normalizeCanonicalHomeUrl(baseApplicationUrl: string): string | null {
  try {
    const base = new URL(baseApplicationUrl);
    if (base.host === "" || base.username !== "" || base.password !== "") return null;
    return `${base.protocol}//${base.host}/`;
  } catch {
    return null;
  }
}

function isBlockedRoutePath(pathname: string): boolean {
  const normalized = pathname.toLowerCase().replace(/\/+$/, "") || "/";
  return UNSAFE_RECOVERY_ROUTE_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

/**
 * Validates that a renderer URL is a safe, same-origin desktop hash route suitable for crash or
 * hang reload without replaying auth callbacks, pairing tokens, or prompt-creation links.
 */
export function resolveSafeRecoveryUrl(
  baseApplicationUrl: string,
  candidateUrl: string | null | undefined,
): string | null {
  const canonicalHome = normalizeCanonicalHomeUrl(baseApplicationUrl);
  if (canonicalHome === null || typeof candidateUrl !== "string") return null;
  if (
    candidateUrl.length === 0 ||
    candidateUrl.length > MAX_SAFE_RECOVERY_URL_LENGTH ||
    CONTROL_CHAR_PATTERN.test(candidateUrl)
  ) {
    return null;
  }

  let base: URL;
  let candidate: URL;
  try {
    base = new URL(canonicalHome);
    candidate = new URL(candidateUrl);
  } catch {
    return null;
  }

  if (
    candidate.protocol !== base.protocol ||
    candidate.host !== base.host ||
    candidate.username !== "" ||
    candidate.password !== ""
  ) {
    return null;
  }
  if ((candidate.pathname !== "/" && candidate.pathname !== "") || candidate.search !== "") {
    return null;
  }

  const hash = candidate.hash;
  if (hash === "" || hash === "#" || hash === "#/") {
    return canonicalHome;
  }
  if (!hash.startsWith("#/") || hash.startsWith("#//")) {
    return null;
  }

  let hashRoute: URL;
  try {
    hashRoute = new URL(hash.slice(1), "https://route-check.invalid");
  } catch {
    return null;
  }
  if (hashRoute.origin !== "https://route-check.invalid") {
    return null;
  }
  if (isBlockedRoutePath(hashRoute.pathname)) {
    return null;
  }
  for (const key of hashRoute.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      return null;
    }
  }
  if (hashRoute.hash.length > 0 && SENSITIVE_FRAGMENT_PATTERN.test(hashRoute.hash)) {
    return null;
  }

  return `${canonicalHome}${hash}`;
}

export function selectRecoveryTargetUrl(input: {
  readonly baseApplicationUrl: string;
  readonly lastSafeUrl: string;
  readonly currentUrl: string | null | undefined;
  readonly inRecoveryPage: boolean;
}): string {
  const homeUrl = normalizeCanonicalHomeUrl(input.baseApplicationUrl) ?? input.baseApplicationUrl;
  const remembered = resolveSafeRecoveryUrl(homeUrl, input.lastSafeUrl) ?? homeUrl;
  if (input.inRecoveryPage) return remembered;

  const current = input.currentUrl?.trim() ?? "";
  if (
    current === "" ||
    current === "about:blank" ||
    current.startsWith("chrome-error://") ||
    isMainWindowRecoveryPageUrl(current)
  ) {
    return remembered;
  }
  return resolveSafeRecoveryUrl(homeUrl, current) ?? homeUrl;
}

export function hasDistinctPreservedRoute(baseApplicationUrl: string, targetUrl: string): boolean {
  const homeUrl = normalizeCanonicalHomeUrl(baseApplicationUrl) ?? baseApplicationUrl;
  return targetUrl !== homeUrl;
}

/** Strips paths, routes, query strings, and fragments so diagnostics never log user content. */
export function sanitizeUrlForLog(
  baseApplicationUrl: string,
  rawUrl: string,
): { readonly sameOrigin: boolean; readonly protocol: string } {
  try {
    const base = new URL(baseApplicationUrl);
    const parsed = new URL(rawUrl);
    return {
      sameOrigin:
        base.host !== "" && parsed.protocol === base.protocol && parsed.host === base.host,
      protocol: parsed.protocol,
    };
  } catch {
    return { sameOrigin: false, protocol: "invalid" };
  }
}

export function planRendererCrashRecovery(input: {
  readonly reason: Electron.RenderProcessGoneDetails["reason"];
  readonly recentRecoveryTimestamps: readonly number[];
  readonly nowMs: number;
  readonly inRecoveryPage: boolean;
}): RendererCrashRecoveryPlan {
  const pruned = input.recentRecoveryTimestamps.filter(
    (timestamp) => input.nowMs - timestamp < RENDERER_RECOVERY_WINDOW_MS,
  );
  if (input.reason === "clean-exit") {
    return { kind: "ignore", nextTimestamps: pruned };
  }
  if (input.inRecoveryPage || NATIVE_DIALOG_CRASH_REASONS.has(input.reason)) {
    return { kind: "native-dialog", recentAttempts: pruned.length + 1, nextTimestamps: pruned };
  }
  if (
    AUTO_RECOVERABLE_CRASH_REASONS.has(input.reason) &&
    pruned.length < RENDERER_RECOVERY_MAX_ATTEMPTS
  ) {
    const delayMs =
      RENDERER_RECOVERY_DELAYS_MS[
        Math.min(pruned.length, RENDERER_RECOVERY_DELAYS_MS.length - 1)
      ] ?? 1_000;
    return {
      kind: "auto-reload",
      attempt: pruned.length + 1,
      delayMs,
      nextTimestamps: [...pruned, input.nowMs + delayMs],
    };
  }
  return { kind: "recovery-page", recentAttempts: pruned.length + 1, nextTimestamps: pruned };
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

const actionLink = (
  action: MainWindowRecoveryAction,
  label: string,
  primary = false,
  autofocus = false,
) =>
  `<a class="button${primary ? " primary" : ""}" href="${MAIN_WINDOW_RECOVERY_ACTION_ORIGIN}/${action}"${autofocus ? " autofocus" : ""}>${escapeHtml(label)}</a>`;

/** Content-free diagnostics for clipboard copy and the recovery details box. */
export function buildMainWindowRecoveryDiagnostics(input: {
  readonly appVersion: string;
  readonly platform: NodeJS.Platform;
  readonly processArch: string;
  readonly incident: MainWindowRecoveryIncident;
  readonly preservedRoute: boolean;
  readonly logDir: string;
}): string {
  const lines = [
    `codeQomposer ${input.appVersion} (${input.platform} ${input.processArch})`,
    `Surface: main window`,
  ];
  if (input.incident.kind === "crash-loop") {
    lines.push(
      `Incident: renderer stopped unexpectedly (automatic reload paused)`,
      `Reason: ${input.incident.reason}`,
      `Exit code: ${input.incident.exitCode}`,
      `Recent exits in window: ${input.incident.attempts}`,
    );
  } else {
    lines.push(
      `Incident: main window failed to load`,
      `Error code: ${input.incident.errorCode}`,
      `Description: ${input.incident.errorDescription}`,
    );
  }
  lines.push(
    `Preserved safe route: ${input.preservedRoute ? "yes" : "no"}`,
    `Logs: ${input.logDir}`,
  );
  return lines.join("\n");
}

export function buildMainWindowRecoveryHtml(input: {
  readonly appVersion: string;
  readonly platform: NodeJS.Platform;
  readonly processArch: string;
  readonly incident: MainWindowRecoveryIncident;
  readonly hasPreservedRoute: boolean;
  readonly copied: boolean;
  readonly logDir: string;
}): string {
  const title =
    input.incident.kind === "crash-loop"
      ? m(msg("Window stopped unexpectedly"))
      : m(msg("Window could not load"));
  const summary =
    input.incident.kind === "crash-loop"
      ? m(
          msg(
            "codeQomposer's display window stopped repeatedly, so automatic reloads were paused to prevent a loop.",
          ),
        )
      : m(msg("codeQomposer's display window could not finish loading."));
  const reassurance = m(
    msg(
      "Saved drafts, settings, and completed messages stay stored, and nothing will be sent automatically. This affects only the window, not your server data.",
    ),
  );
  const nextStep = input.hasPreservedRoute
    ? m(
        msg(
          "Try reloading your last page. If it stops again, open the home page to leave the view that triggered it.",
        ),
      )
    : m(msg("Try reloading the window, or copy the diagnostic details before quitting."));
  const reloadLabel = input.hasPreservedRoute
    ? m(msg("Reload last page"))
    : m(msg("Reload window"));
  const homeAction = input.hasPreservedRoute ? actionLink("home", m(msg("Open home page"))) : "";
  const diagnostics = buildMainWindowRecoveryDiagnostics({
    appVersion: input.appVersion,
    platform: input.platform,
    processArch: input.processArch,
    incident: input.incident,
    preservedRoute: input.hasPreservedRoute,
    logDir: input.logDir,
  });

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(title)} | codeQomposer</title><style>
:root{color-scheme:light dark;--bg:${RECOVERY_BACKGROUND.light};--card:#fff;--fg:#17181c;--muted:#565b67;--line:#e6e8ec;--input:#d3d6dd;--accent:#e9ebef;--primary:#17181c;--on-primary:#fff;--ok:#17774b;--focus:#2a5cd8}
@media (prefers-color-scheme:dark){:root{--bg:${RECOVERY_BACKGROUND.dark};--card:#18191d;--fg:#ecedf0;--muted:#a7abb6;--line:#24262c;--input:#353841;--accent:#262830;--primary:#f1f2f4;--on-primary:#111215;--ok:#54c690;--focus:#7fa6ff}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--fg)}
body{font:13.5px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;padding:56px 24px 24px;display:flex}
.dragbar{position:fixed;inset:0 0 auto 0;block-size:40px;-webkit-app-region:drag}
main{flex:1;display:flex;flex-direction:column;gap:12px;inline-size:100%;max-inline-size:640px;margin-inline:auto;min-block-size:0}
h1{font-size:18px;line-height:1.3;font-weight:600;margin:0;text-wrap:balance}
p{margin:0;overflow-wrap:anywhere}.muted{color:var(--muted)}.status{color:var(--ok);font-weight:500}
.actions{display:flex;gap:8px;flex-wrap:wrap;padding-block:4px}
.button{display:inline-flex;align-items:center;min-block-size:32px;padding:6px 14px;color:var(--fg);background:var(--card);text-decoration:none;font-weight:500;border:1px solid var(--input);border-radius:8px}
.button.primary{background:var(--primary);color:var(--on-primary);border-color:var(--primary)}
@media (hover:hover){.button:hover{background:var(--accent)}.button.primary:hover{background:color-mix(in srgb,var(--primary) 86%,var(--bg))}}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
pre{flex:1;min-block-size:96px;max-block-size:220px;margin:0;overflow:auto;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 12px;font:11.5px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
@media (pointer:coarse){.button{min-block-size:44px}}
@media (forced-colors:active){.button{border-color:ButtonText}.button.primary{border-width:2px}}
</style></head><body><div class="dragbar" aria-hidden="true"></div><main>
<h1>${escapeHtml(title)}</h1>
<p class="muted">${escapeHtml(summary)}</p>
<p>${escapeHtml(reassurance)}</p>
<p>${escapeHtml(nextStep)}</p>
<div class="actions">${actionLink("reload", reloadLabel, true, !input.copied)}${homeAction}${actionLink("copy", m(msg("Copy details")), false, input.copied)}${actionLink("quit", m(msg({ context: "button, quits the app" })`Quit`))}</div>
${input.copied ? `<p class="status" role="status">${escapeHtml(m(msg("Details copied.")))}</p>` : ""}
<pre tabindex="0" aria-label="${escapeHtml(m(msg("Recovery details")))}">${escapeHtml(diagnostics)}</pre>
<p class="muted">${escapeHtml(m(msg`Version ${{ version: input.appVersion }}. Logs: ${{ logDir: input.logDir }}`))}</p>
</main></body></html>`;
}

export function buildUnresponsiveDialogSpec(hasPreservedRoute: boolean): {
  readonly options: Electron.MessageBoxOptions;
  readonly actionForResponse: (response: number) => UnresponsiveDialogAction;
} {
  const actions: UnresponsiveDialogAction[] = hasPreservedRoute
    ? ["wait", "reload", "home", "quit"]
    : ["wait", "reload", "quit"];
  const buttons = hasPreservedRoute
    ? [
        m(msg("Keep waiting")),
        m(msg("Reload last page")),
        m(msg("Open home page")),
        m(msg({ context: "button, quits the app" })`Quit`),
      ]
    : [
        m(msg("Keep waiting")),
        m(msg("Reload window")),
        m(msg({ context: "button, quits the app" })`Quit`),
      ];
  return {
    options: {
      type: "warning",
      title: m(msg("Window not responding")),
      message: m(msg("codeQomposer stopped responding")),
      detail: hasPreservedRoute
        ? m(
            msg(
              "You can keep waiting, reload your last page, or open the home page. Saved drafts and completed messages stay stored, and nothing will be sent automatically.",
            ),
          )
        : m(
            msg(
              "You can keep waiting or reload the window. Saved drafts and completed messages stay stored, and nothing will be sent automatically.",
            ),
          ),
      buttons,
      defaultId: 0,
      cancelId: 0,
    },
    actionForResponse: (response) => actions[response] ?? "wait",
  };
}

export function buildFatalCrashDialogSpec(input: {
  readonly reason: string;
  readonly exitCode: number;
  readonly hasPreservedRoute: boolean;
  readonly inRecoveryPage: boolean;
}): {
  readonly options: Electron.MessageBoxOptions;
  readonly actionForResponse: (response: number) => FatalCrashDialogAction;
} {
  const actions: FatalCrashDialogAction[] = input.hasPreservedRoute
    ? ["reload", "home", "quit", "dismiss"]
    : ["reload", "quit", "dismiss"];
  const buttons = input.hasPreservedRoute
    ? [
        m(msg("Reload last page")),
        m(msg("Open home page")),
        m(msg({ context: "button, quits the app" })`Quit`),
        m(msg("Close")),
      ]
    : [
        m(msg("Reload window")),
        m(msg({ context: "button, quits the app" })`Quit`),
        m(msg("Close")),
      ];
  const cancelId = buttons.length - 1;
  return {
    options: {
      type: "error",
      title: m(msg("Window stopped unexpectedly")),
      message: input.inRecoveryPage
        ? m(msg("codeQomposer's display window stopped again while showing recovery options"))
        : m(msg("codeQomposer could not start its display window")),
      detail: m(
        msg`Reason: ${{ reason: input.reason }} (exit code ${{ exitCode: String(input.exitCode) }}). Saved drafts and completed messages stay stored, and nothing will be sent automatically.`,
      ),
      buttons,
      defaultId: 0,
      cancelId,
    },
    actionForResponse: (response) => actions[response] ?? "dismiss",
  };
}
