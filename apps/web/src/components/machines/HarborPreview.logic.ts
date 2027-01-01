import { versionPage } from "@t3tools/client-runtime/state/preview-version-selectors";
import {
  INCOGNITO_BROWSER_PROFILE_ID,
  PREVIEW_VERSION_FRAME_MAX_LENGTH,
  type PreviewSessionSnapshot,
  type PreviewVersion,
} from "@t3tools/contracts";
import type { ThreadPreviewState } from "~/previewStateStore";
import { previewPage } from "../preview/previewSiteIdentity";
import { versionTabMatches } from "../preview/previewVersionIndex";
import type { MachineWorkspaceProps } from "./types";

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:(?!\d{1,5}(?:\/|$))/i;
const USERINFO_PATTERN = /^[^\s/@:]+:[^\s/@]*@/;
const WINDOWS_ABS_PATH_PATTERN = /^[a-z]:[\\/]/i;
const IMAGE_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_LABEL_LENGTH = 120;

export const DEFAULT_HARBOR_STREAM_CAP = { width: 1280, height: 800 } as const;
const MIN_STREAM_WIDTH = 320;
const MIN_STREAM_HEIGHT = 200;
const MAX_STREAM_WIDTH = 2560;
const MAX_STREAM_HEIGHT = 1600;

export type HarborPreviewReadState = "ready" | "cached" | "checking" | "denied" | "offline";

export interface HarborPreviewReadAccess {
  readonly state: HarborPreviewReadState;
  readonly canReadLive: boolean;
  readonly canReadCached: boolean;
}

export type HarborPreviewReason = "none" | "private" | "local" | "mismatch" | "missing";

export type HarborPreviewStreamStatus =
  | "idle"
  | "connecting"
  | "live"
  | "stalled"
  | "gone"
  | "denied"
  | "setup";

export type HarborPreviewMode =
  | "target-mismatch"
  | "permission-denied"
  | "checking-access"
  | "private"
  | "local"
  | "pdf"
  | "offline"
  | "unsupported"
  | "missing-tab"
  | "setup"
  | "stream-denied"
  | "stalled"
  | "live"
  | "connecting"
  | "loading-tab";

export interface HarborPreviewSelection {
  readonly tabId: string | null;
  readonly session: PreviewSessionSnapshot | null;
  readonly version: PreviewVersion | null;
  readonly label: string | null;
  readonly reason: HarborPreviewReason;
}

export function isHarborTargetAligned(
  props: Pick<MachineWorkspaceProps, "machine" | "project" | "thread" | "threadRef">,
): boolean {
  return (
    props.threadRef.environmentId === props.machine.id &&
    props.threadRef.threadId === props.thread.id &&
    props.thread.environmentId === props.machine.id &&
    props.thread.projectId === props.project.id &&
    props.project.environmentId === props.machine.id
  );
}

export function resolvePreviewReadAccess(input: {
  readonly denied: boolean;
  readonly grantedNow: boolean;
  readonly previouslyGranted: boolean;
  readonly connected: boolean;
}): HarborPreviewReadAccess {
  if (input.denied) {
    return { state: "denied", canReadLive: false, canReadCached: false };
  }
  if (input.grantedNow && input.connected) {
    return { state: "ready", canReadLive: true, canReadCached: true };
  }
  if (!input.connected && (input.grantedNow || input.previouslyGranted)) {
    return { state: "cached", canReadLive: false, canReadCached: true };
  }
  if (!input.connected) {
    return { state: "offline", canReadLive: false, canReadCached: false };
  }
  return { state: "checking", canReadLive: false, canReadCached: false };
}

export function safePreviewImageDataUrl(raw: string | null | undefined): string | null {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw.length > PREVIEW_VERSION_FRAME_MAX_LENGTH
  ) {
    return null;
  }
  return IMAGE_DATA_URL_PATTERN.test(raw) ? raw : null;
}

function truncateLabel(value: string): string {
  return value.length <= MAX_LABEL_LENGTH ? value : `${value.slice(0, MAX_LABEL_LENGTH - 1)}…`;
}

export function sanitizePreviewLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  if (CONTROL_CHAR_PATTERN.test(raw)) return null;
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  if (
    collapsed.includes("://") ||
    collapsed.startsWith("//") ||
    collapsed.startsWith("/api/assets/") ||
    collapsed.includes("?") ||
    collapsed.includes("#") ||
    URI_SCHEME_PATTERN.test(collapsed) ||
    USERINFO_PATTERN.test(collapsed) ||
    WINDOWS_ABS_PATH_PATTERN.test(collapsed)
  ) {
    return null;
  }
  return truncateLabel(collapsed);
}

function shownSessionUrl(
  state: Pick<ThreadPreviewState, "desktopByTabId">,
  session: PreviewSessionSnapshot,
): string | null {
  const status = state.desktopByTabId[session.tabId]?.navStatus ?? session.navStatus;
  return status._tag === "Idle" ? null : status.url;
}

export function previewLabelFromUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const parsed = URL.parse(rawUrl);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  const page = previewPage(rawUrl);
  if (!page) return null;
  if (page.kind === "file") {
    // External media grants carry no workspace root, so keep only the filename.
    const display =
      page.root === "" ? (page.path.split("/").at(-1) ?? "") : page.path || page.folder;
    return sanitizePreviewLabel(display);
  }
  const pathname = page.pathname === "/" ? "" : page.pathname;
  if (page.loopback) {
    return sanitizePreviewLabel(`localhost:${page.port}${pathname}`);
  }
  const defaultPort = parsed.protocol === "https:" ? 443 : 80;
  const portSuffix = page.port === defaultPort ? "" : `:${page.port}`;
  return sanitizePreviewLabel(`${parsed.hostname}${portSuffix}${pathname}`);
}

export function previewLabelFromVersion(
  version: Pick<PreviewVersion, "root" | "route" | "port">,
): string | null {
  const page = versionPage(version);
  if (page.origin !== null) {
    const path = page.path === "/" ? "" : page.path;
    return sanitizePreviewLabel(`${page.origin}${path}`);
  }
  return sanitizePreviewLabel(page.path);
}

function navStatusRank(status: PreviewSessionSnapshot["navStatus"]): number {
  switch (status._tag) {
    case "Success":
      return 3;
    case "Loading":
      return 2;
    case "LoadFailed":
      return 1;
    case "Idle":
      return 0;
  }
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isUsableVersion(version: PreviewVersion, threadId: string): boolean {
  return version.threadId === threadId && version.profileId !== INCOGNITO_BROWSER_PROFILE_ID;
}

function isPrivateSession(session: PreviewSessionSnapshot): boolean {
  return session.profileId === INCOGNITO_BROWSER_PROFILE_ID;
}

function isServerSession(session: PreviewSessionSnapshot): boolean {
  return session.runtime === "server";
}

function matchingVersionForSession(
  versions: readonly PreviewVersion[],
  session: PreviewSessionSnapshot,
  state: ThreadPreviewState,
  assetOrigin: string | null,
): PreviewVersion | null {
  return (
    versions.find(
      (version) =>
        version.tabId === session.tabId && versionTabMatches(version, state, assetOrigin, true),
    ) ?? null
  );
}

export function selectHarborPreviewTarget(input: {
  readonly threadId: string;
  readonly requestedTabId: string | null;
  readonly connected: boolean;
  readonly state: ThreadPreviewState;
  readonly versions: readonly PreviewVersion[];
  readonly assetOrigin: string | null;
}): HarborPreviewSelection {
  const { threadId, requestedTabId, connected, state, assetOrigin } = input;
  const usableVersions = input.versions.filter((version) => isUsableVersion(version, threadId));

  if (requestedTabId !== null) {
    const rawSession = state.sessions[requestedTabId] ?? null;
    if (rawSession !== null && !state.suppressedTabIds.has(requestedTabId)) {
      if (rawSession.threadId !== threadId) {
        return { tabId: null, session: null, version: null, label: null, reason: "mismatch" };
      }
      if (isPrivateSession(rawSession)) {
        return {
          tabId: null,
          session: rawSession,
          version: null,
          label: null,
          reason: "private",
        };
      }
      const matched = matchingVersionForSession(usableVersions, rawSession, state, assetOrigin);
      const label =
        previewLabelFromUrl(shownSessionUrl(state, rawSession)) ??
        (matched ? previewLabelFromVersion(matched) : null);
      if (!isServerSession(rawSession)) {
        return {
          tabId: null,
          session: rawSession,
          version: matched,
          label,
          reason: "local",
        };
      }
      return {
        tabId: requestedTabId,
        session: rawSession,
        version: matched,
        label,
        reason: "none",
      };
    }

    const savedServerVersion =
      usableVersions.find(
        (version) => version.tabId === requestedTabId && version.runtime === "server",
      ) ?? null;
    if (savedServerVersion !== null) {
      return {
        tabId: savedServerVersion.tabId,
        session: null,
        version: savedServerVersion,
        label: previewLabelFromVersion(savedServerVersion),
        reason: "missing",
      };
    }
    return { tabId: null, session: null, version: null, label: null, reason: "missing" };
  }

  const sameThreadSessions = Object.values(state.sessions).filter(
    (session) =>
      session.threadId === threadId &&
      !state.suppressedTabIds.has(session.tabId) &&
      session.reveal !== false,
  );
  const serverSessions = sameThreadSessions.filter(
    (session) => isServerSession(session) && !isPrivateSession(session),
  );
  if (serverSessions.length > 0) {
    const candidates = serverSessions
      .map((session) => ({
        session,
        version: matchingVersionForSession(usableVersions, session, state, assetOrigin),
        active: session.tabId === state.activeTabId ? 1 : 0,
        statusRank: navStatusRank(
          state.desktopByTabId[session.tabId]?.navStatus ?? session.navStatus,
        ),
      }))
      .toSorted((left, right) => {
        if (!connected && (left.version !== null) !== (right.version !== null)) {
          return left.version !== null ? -1 : 1;
        }
        return (
          right.active - left.active ||
          Number(right.version !== null) - Number(left.version !== null) ||
          right.statusRank - left.statusRank ||
          compareCodeUnits(right.session.updatedAt, left.session.updatedAt) ||
          compareCodeUnits(left.session.tabId, right.session.tabId)
        );
      });
    const best = candidates[0]!;
    const label =
      previewLabelFromUrl(shownSessionUrl(state, best.session)) ??
      (best.version ? previewLabelFromVersion(best.version) : null);
    return {
      tabId: best.session.tabId,
      session: best.session,
      version: best.version,
      label,
      reason: "none",
    };
  }

  const bestServerVersion = usableVersions.find((version) => version.runtime === "server") ?? null;
  if (bestServerVersion !== null) {
    return {
      tabId: bestServerVersion.tabId,
      session: null,
      version: bestServerVersion,
      label: previewLabelFromVersion(bestServerVersion),
      reason: "none",
    };
  }

  const bestAnyVersion = usableVersions[0] ?? null;
  if (bestAnyVersion !== null) {
    return {
      tabId: null,
      session: null,
      version: bestAnyVersion,
      label: previewLabelFromVersion(bestAnyVersion),
      reason: "local",
    };
  }

  const activeSession =
    sameThreadSessions.find((session) => session.tabId === state.activeTabId) ??
    sameThreadSessions[0] ??
    null;
  if (activeSession !== null) {
    if (isPrivateSession(activeSession)) {
      return { tabId: null, session: activeSession, version: null, label: null, reason: "private" };
    }
    return {
      tabId: null,
      session: activeSession,
      version: null,
      label: previewLabelFromUrl(shownSessionUrl(state, activeSession)),
      reason: "local",
    };
  }

  return { tabId: null, session: null, version: null, label: null, reason: "none" };
}

export function resolveHarborPreviewMode(input: {
  readonly targetAligned: boolean;
  readonly accessState: HarborPreviewReadState;
  readonly connected: boolean;
  readonly serverBrowserSupported: boolean;
  readonly rendersNatively: boolean;
  readonly listLoaded: boolean;
  readonly requestedTabId: string | null;
  readonly session: PreviewSessionSnapshot | null;
  readonly suppressed: boolean;
  readonly threadId: string;
  readonly isPdf: boolean;
  readonly safeSrc: string | null;
  readonly streamStatus: HarborPreviewStreamStatus;
}): {
  readonly mode: HarborPreviewMode;
  readonly canShowSavedStill: boolean;
  readonly shouldOpenPassiveStream: boolean;
  readonly canOpenInPreview: boolean;
  readonly canOpenExactTab: boolean;
} {
  const {
    targetAligned,
    accessState,
    connected,
    serverBrowserSupported,
    rendersNatively,
    listLoaded,
    requestedTabId,
    session,
    suppressed,
    threadId,
    isPdf,
    safeSrc,
    streamStatus,
  } = input;

  if (!targetAligned) {
    return {
      mode: "target-mismatch",
      canShowSavedStill: false,
      shouldOpenPassiveStream: false,
      canOpenInPreview: false,
      canOpenExactTab: false,
    };
  }
  if (accessState === "denied") {
    return {
      mode: "permission-denied",
      canShowSavedStill: false,
      shouldOpenPassiveStream: false,
      canOpenInPreview: false,
      canOpenExactTab: false,
    };
  }
  const activeSession = suppressed ? null : session;
  if (activeSession !== null && activeSession.threadId !== threadId) {
    return {
      mode: "target-mismatch",
      canShowSavedStill: false,
      shouldOpenPassiveStream: false,
      canOpenInPreview: false,
      canOpenExactTab: false,
    };
  }
  const canOpenExactTab = requestedTabId !== null && activeSession !== null;
  if (activeSession !== null && isPrivateSession(activeSession)) {
    return {
      mode: "private",
      canShowSavedStill: false,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  if (activeSession !== null && !isServerSession(activeSession)) {
    return {
      mode: "local",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  if (accessState === "checking" && safeSrc === null) {
    return {
      mode: "checking-access",
      canShowSavedStill: false,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  if (isPdf) {
    return {
      mode: "pdf",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  if (!connected) {
    return {
      mode: "offline",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  if (!serverBrowserSupported || rendersNatively) {
    return {
      mode: "unsupported",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  if (requestedTabId === null || suppressed || (activeSession === null && listLoaded)) {
    return {
      mode: "missing-tab",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab: false,
    };
  }
  if (activeSession === null) {
    return {
      mode: "loading-tab",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab: false,
    };
  }
  if (streamStatus === "gone") {
    return {
      mode: "missing-tab",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab: false,
    };
  }
  if (streamStatus === "setup") {
    return {
      mode: "setup",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  if (streamStatus === "denied") {
    return {
      mode: "stream-denied",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: false,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  const canStream = accessState === "ready";
  if (streamStatus === "stalled") {
    return {
      mode: "stalled",
      canShowSavedStill: safeSrc !== null,
      shouldOpenPassiveStream: canStream,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  if (streamStatus === "live") {
    return {
      mode: "live",
      canShowSavedStill: false,
      shouldOpenPassiveStream: canStream,
      canOpenInPreview: true,
      canOpenExactTab,
    };
  }
  return {
    mode: "connecting",
    canShowSavedStill: safeSrc !== null,
    shouldOpenPassiveStream: canStream,
    canOpenInPreview: true,
    canOpenExactTab,
  };
}

export function clampStreamCap(
  width: number,
  height: number,
  devicePixelRatio: number,
): { readonly width: number; readonly height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    return DEFAULT_HARBOR_STREAM_CAP;
  }
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return {
    width: Math.min(MAX_STREAM_WIDTH, Math.max(MIN_STREAM_WIDTH, Math.round(width * ratio))),
    height: Math.min(MAX_STREAM_HEIGHT, Math.max(MIN_STREAM_HEIGHT, Math.round(height * ratio))),
  };
}
