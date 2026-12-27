import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { PreviewFeedbackHints, ScopedThreadRef } from "@t3tools/contracts";
import {
  EMPTY_PREVIEW_FEEDBACK_HINTS,
  PREVIEW_FEEDBACK_HINTS_SCRIPT,
  sanitizePreviewFeedbackHints,
} from "@t3tools/shared/previewFeedbackHints";
import { getMessages, msg } from "gt-react";

import { acquirePreviewGuestGuard } from "~/browser/previewGuestLifecycleStore";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import type { MessageResolver } from "~/i18n/messages";
import { readThreadPreviewState, type ThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";

import { isSameDesktopPage } from "./captureDesktopVersion.logic";
import { previewBridge } from "./previewBridge";
import type { FeedbackElement, FeedbackHints } from "./feedbackTypes";

// Hints are optional; a freeze never waits on a slow page for them.
const HINTS_TIMEOUT_MS = 2_500;

const EMPTY: FeedbackHints = { elements: [], fields: [] };

// Element kinds only, never the page's own words.
const LABELS = {
  heading: msg({ context: "Kind of element on a web page" })`Heading`,
  button: msg({ context: "Kind of element on a web page" })`Button`,
  link: msg({ context: "Kind of element on a web page" })`Link`,
  label: msg({ context: "Kind of element on a web page" })`Label`,
  field: msg({ context: "Kind of form element on a web page" })`Field`,
  image: msg({ context: "Kind of element on a web page" })`Image`,
} satisfies Record<PreviewFeedbackHints["elements"][number]["kind"], unknown>;

export function feedbackKindLabel(kind: keyof typeof LABELS, m: MessageResolver): string {
  return m(LABELS[kind]);
}

// Failures are expected (closed tab, no grant) and only mean no hints; nothing is logged.
const SILENT = { warn: () => undefined, error: () => undefined };

interface HintGuest extends HTMLElement {
  getURL(): string;
  isLoading(): boolean;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
}

function toFeedbackHints(hints: PreviewFeedbackHints, m: MessageResolver): FeedbackHints {
  return {
    elements: hints.elements.map((element): FeedbackElement => {
      const styles: Record<string, string> = {};
      for (const [key, value] of Object.entries(element.styles))
        if (typeof value === "string") styles[key] = value;
      return {
        tag: element.tag,
        label: feedbackKindLabel(element.kind, m),
        rect: element.rect,
        styles,
      };
    }),
    fields: hints.fields,
  };
}

function shownUrl(state: ThreadPreviewState, tabId: string): string | null {
  const status = state.desktopByTabId[tabId]?.navStatus ?? state.sessions[tabId]?.navStatus;
  return status === undefined || status._tag === "Idle" ? null : status.url;
}

function hintGuest(runtimeTabId: string): HintGuest | null {
  const guests = Array.from(document.querySelectorAll<HTMLElement>("webview")).filter(
    (element) => element.isConnected && element.dataset.previewTab === runtimeTabId,
  );
  const [guest] = guests;
  return guests.length === 1 &&
    guest !== undefined &&
    (["getURL", "isLoading", "executeJavaScript"] as const).every(
      (method) => typeof Reflect.get(guest, method) === "function",
    )
    ? (guest as HintGuest)
    : null;
}

/** The same fixed script the server runs, in the desktop guest, which changes nothing there. */
async function readDesktopHints(
  ref: ScopedThreadRef,
  tabId: string,
  runtimeTabId: string,
  url: string,
): Promise<PreviewFeedbackHints> {
  const guest = previewBridge ? hintGuest(runtimeTabId) : null;
  if (!guest) return EMPTY_PREVIEW_FEEDBACK_HINTS;
  const showsPage = () => {
    try {
      return (
        guest.isConnected &&
        !guest.isLoading() &&
        isSameDesktopPage(guest.getURL(), url) &&
        isSameDesktopPage(shownUrl(readThreadPreviewState(ref), tabId), url)
      );
    } catch {
      return false;
    }
  };
  if (!showsPage()) return EMPTY_PREVIEW_FEEDBACK_HINTS;
  const releaseGuard = acquirePreviewGuestGuard(runtimeTabId, "capture");
  let navigated = false;
  const onNavigation = (event: Event) => {
    if (Reflect.get(event, "isMainFrame") !== false) navigated = true;
  };
  guest.addEventListener("did-start-navigation", onNavigation);
  try {
    const raw = await guest.executeJavaScript(PREVIEW_FEEDBACK_HINTS_SCRIPT, false);
    return navigated || !showsPage()
      ? EMPTY_PREVIEW_FEEDBACK_HINTS
      : sanitizePreviewFeedbackHints(raw);
  } finally {
    guest.removeEventListener("did-start-navigation", onNavigation);
    releaseGuard();
  }
}

async function readServerHints(
  ref: ScopedThreadRef,
  tabId: string,
  url: string,
  signal: AbortSignal,
): Promise<PreviewFeedbackHints> {
  const result = await runAtomCommand(
    appAtomRegistry,
    previewEnvironment.feedbackHints,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, tabId, url } },
    { signal },
    SILENT,
  );
  return result._tag === "Success" ? result.value : EMPTY_PREVIEW_FEEDBACK_HINTS;
}

/**
 * Read-only layout hints of the live page in a Preview tab, as fractions of its viewport. Empty
 * when the tab is not this thread's, shows another page, or cannot answer in time.
 */
export async function readFeedbackHints(
  ref: ScopedThreadRef,
  tabId: string,
  runtimeTabId: string,
  url: string,
): Promise<FeedbackHints> {
  const state = readThreadPreviewState(ref);
  const session = state.sessions[tabId];
  if (
    !session ||
    state.suppressedTabIds.has(tabId) ||
    previewRuntimeTabId(ref, state.serverEpoch, tabId) !== runtimeTabId ||
    shownUrl(state, tabId) !== url
  )
    return EMPTY;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<PreviewFeedbackHints>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(EMPTY_PREVIEW_FEEDBACK_HINTS);
    }, HINTS_TIMEOUT_MS);
  });
  const read =
    session.runtime === "server"
      ? readServerHints(ref, tabId, url, controller.signal)
      : readDesktopHints(ref, tabId, runtimeTabId, url);
  try {
    const hints = await Promise.race([read.catch(() => EMPTY_PREVIEW_FEEDBACK_HINTS), late]);
    return toFeedbackHints(hints, await getMessages());
  } finally {
    clearTimeout(timer);
  }
}
