import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  INCOGNITO_BROWSER_PROFILE_ID,
  RunId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { type PreviewSnapshotSelection, validSnapshotSelection } from "./previewSnapshotSelection";
import { readThreadPreviewState } from "./previewStateStore";
import { useClosedViewStore } from "./closedViewStore";
import {
  createPanelPersistController,
  isPlainObject,
  isValidStorageKey,
  jsonValuesEqual,
  mergePersistedRecord,
  sanitizePersistedHost,
  sanitizePersistedUrl,
  type DecodePanelStateResult,
  type PanelPersistenceFailureReason,
  type PanelPersistenceFlushResult,
  type PanelPersistenceStatus,
} from "./panelStorage";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  decodeLinkedThreadSurface,
  linkedThreadSurface,
  type LinkedThreadSurface,
} from "./linkedThreadSurface";
import type { ThreadPanelPresentation } from "./rightPanelLayout";
import type { ChatFileAttachment } from "./types";

export type { PanelPersistenceFailureReason, PanelPersistenceFlushResult, PanelPersistenceStatus };

const RIGHT_PANEL_KINDS = [
  "agent-run",
  "design",
  "knowledge",
  "tickets",
  "spec",
  "role",
  "diff",
  "files",
  "file",
  "preview",
  "snapshot",
  "device",
  "terminal",
  "pull-request",
  "pull-requests",
  "subagents",
  "issue",
  "thread",
  "linked-thread",
  "workflow-run",
] as const;
export type RightPanelKind = (typeof RIGHT_PANEL_KINDS)[number];

export type PullRequestDetailTab =
  | "summary"
  | "guide"
  | "timeline"
  | "code"
  | "checks"
  | "artifacts";

export type FileTabMode = "preview" | "kept";

export interface DeviceTabTarget {
  hostId: string;
  deviceId: string;
  platform: "ios" | "android";
  name: string;
}

export type RightPanelSurface =
  | { id: "agent-run"; kind: "agent-run" }
  | {
      id: `browser:${string}`;
      kind: "preview";
      resourceId: string;
      snapshot?: PreviewSnapshotSelection;
      /** Private/incognito browser tabs stay in memory only and are never persisted. */
      private?: true;
    }
  | { id: `snapshot:${string}`; kind: "snapshot"; snapshot: PreviewSnapshotSelection }
  | { id: "browser:new"; kind: "preview"; resourceId: null }
  | { id: "device" | `device:${string}`; kind: "device"; target?: DeviceTabTarget; title?: string }
  | {
      id: `terminal:${string}`;
      kind: "terminal";
      resourceId: string;
      terminalIds: string[];
      activeTerminalId: string;
      splitDirection?: "horizontal" | "vertical";
    }
  /** The thread's prototype. Which saved version shows is view state, not part of the tab. */
  | { id: "design"; kind: "design" }
  | { id: "knowledge"; kind: "knowledge"; noteId?: string }
  | { id: "tickets"; kind: "tickets" }
  | { id: "spec"; kind: "spec" }
  | { id: "role"; kind: "role" }
  | { id: "diff"; kind: "diff" }
  | {
      id: "files";
      kind: "files";
      /** Set when breadcrumbs moved a folder browser up to the workspace root. */
      folderTrail?: string;
    }
  | {
      id: `file:${string}` | `attachment:${string}`;
      kind: "file";
      relativePath: string;
      revealLine: number | null;
      revealRequestId: number;
      revealCommentId?: string;
      tabMode?: "preview";
      attachment?: ChatFileAttachment;
      /** Deepest workspace path retained for navigating back down after moving up. */
      folderTrail?: string;
    }
  | {
      id: `pull-request:${string}`;
      kind: "pull-request";
      /** Cross-environment lists can repeat project ids; thread panels inherit their ref's environment. */
      environmentId?: string;
      projectId: string;
      host?: string;
      repository: string;
      number: number;
      url?: string;
      /** A clicked link waiting for the panel to show where it points; cleared once shown. */
      revealUrl?: string;
      detailTab?: PullRequestDetailTab;
    }
  | { id: "pull-requests"; kind: "pull-requests" }
  | { id: "subagents"; kind: "subagents" }
  /**
   * An issue opened in the issues list's shared panel, or beside a thread. Like `pull-request`,
   * the reference lives in the id so several issues can stay open as peer tabs.
   */
  | {
      id: `issue:${string}`;
      kind: "issue";
      environmentId?: string;
      projectId: string;
      tracker: string;
      host?: string;
      scope: string;
      key: string;
      url?: string;
    }
  /**
   * A thread of the panel's environment shown beside it: a side chat or a subagent. Which one is
   * the thread's own lineage, so the surface only names it.
   */
  | ThreadSurface
  /** A linked environment's thread, read through `viaEnvironmentId`; it has no thread here. */
  | LinkedThreadSurface
  /** A run opened on the Workflows page, titled as the run is for its tab. */
  | {
      id: `workflow-run:${string}`;
      kind: "workflow-run";
      environmentId: string;
      runId: string;
      title: string;
    };

export type ThreadSurface = { id: `thread:${string}`; kind: "thread"; threadId: ThreadId };

// Hoisted: the closed-view store decodes saved tabs while this module is still loading.
function threadSurface(threadId: ThreadId): ThreadSurface {
  return { id: `thread:${threadId}`, kind: "thread", threadId };
}

/**
 * A saved thread surface with its id rebuilt, or null when it names no thread. Builds before
 * subagents opened here saved it as `side-chat`.
 */
export function decodeThreadSurface(surface: object): ThreadSurface | null {
  const { kind, threadId } = surface as Record<string, unknown>;
  if ((kind !== "thread" && kind !== "side-chat") || typeof threadId !== "string") return null;
  return threadId === "" ? null : threadSurface(ThreadId.make(threadId));
}

const RIGHT_PANEL_STORAGE_KEY = "t3code:right-panel-state:v2";
const RIGHT_PANEL_STORAGE_VERSION = 17;

export const PULL_REQUESTS_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("pull-requests-panel"),
  ThreadId.make("pull-requests-panel"),
);

/** The issues page's shared panel, with the same fixed sentinel ref as the pull-request list. */
export const ISSUES_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("issues-panel"),
  ThreadId.make("issues-panel"),
);

/**
 * The pull-request, issues and workflows pages' shared panels are session
 * state: reopening the app should show the list, not last session's tabs and detail fetches.
 */
const isPullRequestsPanelKey = (threadKey: string) =>
  threadKey.endsWith(":pull-requests-panel") ||
  threadKey.endsWith(":issues-panel") ||
  threadKey.endsWith(":workflows-panel");

export interface ThreadRightPanelState {
  inlineQuestion?: ThreadId;
  mainChatSelected?: true;
  isOpen: boolean;
  activeSurfaceId: string | null;
  surfaces: RightPanelSurface[];
  dismissedDeviceSurfaceIds?: string[];
  maximized?: true;
  changes?: { returnTo: string | null; docked: boolean };
  proactiveDiffTurnId?: RunId;
  proactiveSubagentsKey?: string;
  proactivePullRequestsKey?: string;
  /** The last `openRequestId` the tab opened for, so closing it sticks. */
  designOpenRequestId?: string;
}

export interface ThreadPanelVisibility {
  inlineOpen: boolean;
  popoverOpen: boolean;
  /** An open right panel hides the card, unless it was asked for beside that panel. */
  besidePanel?: boolean;
}

interface RightPanelStoreState {
  byThreadKey: Record<string, ThreadRightPanelState>;
  pendingMaximizeThreadKey: string | null;
  requestMaximize: (ref: ScopedThreadRef) => void;
  consumeMaximizeRequest: (ref: ScopedThreadRef) => boolean;
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>;
  userActionRevisionByThreadKey: Record<string, number>;
  closeRevisionByThreadKey: Record<string, number>;
  /** Panel terminals the server last listed, per thread and terminal manager snapshot. */
  terminalObservationsByThreadKey: Record<string, PanelTerminalObservation>;
  getUserActionRevision: (ref: ScopedThreadRef) => number;
  markUserAction: (ref: ScopedThreadRef) => number;
  /** Refused if the user chose a panel after expectedUserActionRevision was read. */
  openProactive: (
    ref: ScopedThreadRef,
    request:
      | Extract<RightPanelSurface, { kind: "pull-request" }>
      | (Extract<RightPanelSurface, { kind: "pull-requests" }> & { key?: string })
      | {
          kind: "subagents";
          key: string;
          /** The active thread tab shows no composer (read-only, or hidden by a pop-out), so it yields like any other tab. */
          activeThreadYields?: boolean;
        }
      | { kind: "diff"; turnId: RunId },
    expectedUserActionRevision: number,
    activateExisting?: boolean,
  ) => boolean;
  /** Shows the Design tab for an agent's request, once per request id. */
  openRequestedDesign: (ref: ScopedThreadRef, openRequestId: string) => void;
  openKnowledge: (ref: ScopedThreadRef, noteId?: string) => void;
  open: (
    ref: ScopedThreadRef,
    kind: Exclude<
      RightPanelKind,
      | "file"
      | "terminal"
      | "pull-request"
      | "issue"
      | "thread"
      | "linked-thread"
      | "snapshot"
      | "workflow-run"
    >,
  ) => void;
  /** Opens a side chat or subagent of `ref`'s environment as a tab; `ref` itself has no tab. */
  openThread: (ref: ScopedThreadRef, threadId: ThreadId) => void;
  selectMainChat: (ref: ScopedThreadRef) => void;
  openLinkedThread: (ref: ScopedThreadRef, target: LinkedThreadTarget) => void;
  /** Records the title the linked environment gave, so the tab and a reopened one show it. */
  setLinkedThreadTitle: (ref: ScopedThreadRef, surfaceId: string, title: string) => void;
  openDevice: (ref: ScopedThreadRef, target: DeviceTabTarget, automatic?: boolean) => void;
  /** Drops a powered-off device's tab from every thread, so an agent can still open it again. */
  closeStoppedDevice: (
    environmentId: string,
    device: Pick<DeviceTabTarget, "hostId" | "deviceId">,
  ) => void;
  renameDevice: (ref: ScopedThreadRef, surfaceId: string, title: string, fallback: string) => void;
  openBrowser: (
    ref: ScopedThreadRef,
    tabId: string | null,
    snapshot?: PreviewSnapshotSelection,
    options?: { readonly private?: boolean },
  ) => void;
  openSnapshot: (
    ref: ScopedThreadRef,
    snapshot: PreviewSnapshotSelection,
    separate: boolean,
  ) => void;
  openFile: (
    ref: ScopedThreadRef,
    relativePath: string,
    line?: number,
    tabMode?: FileTabMode,
    commentId?: string,
  ) => void;
  keepFile: (ref: ScopedThreadRef, relativePath: string) => void;
  /** Drops the file's line reveal once the user dismisses it, only while it is still `revealRequestId`. */
  settleFileReveal: (ref: ScopedThreadRef, relativePath: string, revealRequestId: number) => void;
  /** Moves in place; "" opens the root explorer. folderTrail keeps the return path; keepSource opens beside the source. */
  navigateFolder: (
    ref: ScopedThreadRef,
    surfaceId: string,
    relativePath: string,
    folderTrail: string,
    keepSource?: boolean,
  ) => void;
  openAttachment: (ref: ScopedThreadRef, attachment: ChatFileAttachment) => void;
  openPullRequest: (
    ref: ScopedThreadRef,
    target: {
      environmentId?: string;
      projectId: string;
      host?: string;
      repository: string;
      number: number;
      url?: string;
      /** A clicked link to reveal; reopening a surface passes only its `url`. */
      revealUrl?: string;
      detailTab?: PullRequestDetailTab;
    },
  ) => void;
  openIssue: (ref: ScopedThreadRef, target: IssueSurfaceTarget) => void;
  /**
   * Makes `target` the panel's one tab, in place of the run it held. The panel opens only the
   * first time; after that it stays as the user left it.
   */
  openWorkflowRun: (
    ref: ScopedThreadRef,
    target: { environmentId: string; runId: string; title: string },
  ) => void;
  setPullRequestDetailTab: (
    ref: ScopedThreadRef,
    surfaceId: string,
    detailTab: PullRequestDetailTab,
  ) => void;
  /** Clears the surface's pending link only while it is still `revealUrl`. */
  settlePullRequestReveal: (ref: ScopedThreadRef, surfaceId: string, revealUrl: string) => void;
  openTerminal: (ref: ScopedThreadRef, terminalId: string) => void;
  splitTerminal: (
    ref: ScopedThreadRef,
    surfaceId: string,
    terminalId: string,
    direction?: "horizontal" | "vertical",
  ) => void;
  activateTerminal: (ref: ScopedThreadRef, surfaceId: string, terminalId: string) => void;
  closeTerminal: (ref: ScopedThreadRef, surfaceId: string, terminalId: string) => void;
  activateSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  /** Agent-driven activation. Not a user action, so it does not move keyboard focus. */
  revealSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurfaces: (ref: ScopedThreadRef, surfaceIds: readonly string[]) => void;
  closeOtherSurfaces: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeSurfacesToRight: (ref: ScopedThreadRef, surfaceId: string) => void;
  closeAllSurfaces: (ref: ScopedThreadRef) => void;
  moveSurface: (ref: ScopedThreadRef, surfaceId: string, toIndex: number) => void;
  moveSurfaces: (ref: ScopedThreadRef, surfaceIds: readonly string[], targetId: string) => void;
  reconcileBrowserSurfaces: (
    ref: ScopedThreadRef,
    tabIds: readonly string[],
    hiddenTabIds?: ReadonlySet<string>,
    /** For tabs that closed: the tab that opened each one, to return to when it was active. */
    openerTabIds?: ReadonlyMap<string, string>,
    privateTabIds?: ReadonlySet<string>,
  ) => void;
  reconcileFileSurfaces: (ref: ScopedThreadRef, workspaceAvailable: boolean) => void;
  /** Drops panel terminals the server listed before, in the same snapshot, and no longer does. */
  reconcileTerminalSurfaces: (
    ref: ScopedThreadRef,
    serverIds: readonly string[],
    snapshotId: string | symbol,
  ) => void;
  show: (ref: ScopedThreadRef) => void;
  close: (ref: ScopedThreadRef) => void;
  setMaximized: (ref: ScopedThreadRef, maximized: boolean) => void;
  toggleVisibility: (ref: ScopedThreadRef, inPopout?: boolean) => void;
  /** Pinned or floating, one choice: opening or closing either does both. */
  setThreadPanelOpen: (ref: ScopedThreadRef, open: boolean) => void;
  /** Closing beside an open right panel only hides it there; it is back once the panel closes. */
  showThreadPanel: (ref: ScopedThreadRef, shown: boolean) => void;
  /** Puts the floating card away without closing thread details. */
  hideFloatingThreadPanel: (ref: ScopedThreadRef) => void;
  toggleThreadPanel: (ref: ScopedThreadRef, presentation: ThreadPanelPresentation) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

interface PanelTerminalObservation {
  readonly ids: readonly string[];
  readonly snapshotId: string | symbol;
}

const EMPTY_THREAD_STATE: ThreadRightPanelState = {
  isOpen: false,
  activeSurfaceId: null,
  surfaces: [],
};

const DEFAULT_THREAD_PANEL_VISIBILITY: ThreadPanelVisibility = {
  inlineOpen: true,
  popoverOpen: false,
};

const singletonSurface = (
  kind: Exclude<
    RightPanelKind,
    | "file"
    | "preview"
    | "terminal"
    | "pull-request"
    | "issue"
    | "thread"
    | "linked-thread"
    | "snapshot"
    | "workflow-run"
  >,
): RightPanelSurface => {
  switch (kind) {
    case "agent-run":
      return { id: "agent-run", kind };
    case "design":
      return { id: "design", kind };
    case "knowledge":
      return { id: "knowledge", kind };
    case "tickets":
      return { id: "tickets", kind };
    case "spec":
      return { id: "spec", kind };
    case "role":
      return { id: "role", kind };
    case "diff":
      return { id: "diff", kind };
    case "files":
      return { id: "files", kind };
    case "pull-requests":
      return { id: "pull-requests", kind };
    case "subagents":
      return { id: "subagents", kind };
    case "device":
      return { id: "device", kind };
  }
};

const browserSurface = (
  tabId: string | null,
  snapshot?: PreviewSnapshotSelection,
  isPrivate = false,
): RightPanelSurface =>
  tabId
    ? {
        id: `browser:${tabId}`,
        kind: "preview",
        resourceId: tabId,
        ...(snapshot ? { snapshot } : {}),
        ...(isPrivate ? { private: true as const } : {}),
      }
    : { id: "browser:new", kind: "preview", resourceId: null };

type FileSurface = Extract<RightPanelSurface, { kind: "file" }>;

export function isPreviewFileSurface(
  surface: RightPanelSurface,
): surface is FileSurface & { tabMode: "preview" } {
  return (
    surface.kind === "file" && surface.tabMode === "preview" && surface.attachment === undefined
  );
}

// Workspace entry paths use '/', including on Windows.
function normalizeWorkspaceFilePath(requestedPath: string): string {
  return /^[A-Za-z]:\/+$/.test(requestedPath)
    ? requestedPath
    : requestedPath.replace(/\/+$/, "") || requestedPath;
}

const fileSurface = (
  relativePath: string,
  revealLine: number | null,
  revealRequestId: number,
  tabMode?: FileTabMode,
  revealCommentId?: string,
): FileSurface => ({
  id: `file:${relativePath}`,
  kind: "file",
  relativePath,
  revealLine,
  revealRequestId,
  ...(revealCommentId ? { revealCommentId } : {}),
  ...(tabMode === "preview" ? { tabMode: "preview" } : {}),
});

const attachmentSurface = (attachment: ChatFileAttachment): RightPanelSurface => ({
  id: `attachment:${attachment.id}`,
  kind: "file",
  relativePath: attachment.name,
  revealLine: null,
  revealRequestId: 0,
  attachment,
});

const terminalSurface = (terminalId: string): RightPanelSurface => ({
  id: `terminal:${terminalId}`,
  kind: "terminal",
  resourceId: terminalId,
  terminalIds: [terminalId],
  activeTerminalId: terminalId,
});

export type PullRequestSurface = Extract<RightPanelSurface, { kind: "pull-request" }>;

export function pullRequestSurfaceId(target: {
  environmentId?: string;
  projectId: string;
  host?: string;
  repository: string;
  number: number;
}): PullRequestSurface["id"] {
  const scope =
    target.environmentId === undefined ? "" : `${encodeURIComponent(target.environmentId)}:`;
  const cleanHost = sanitizePersistedHost(target.host);
  const host = cleanHost === undefined ? "" : `${encodeURIComponent(cleanHost)}:`;
  return `pull-request:${scope}${encodeURIComponent(target.projectId)}:${host}${encodeURIComponent(target.repository)}:${target.number}`;
}

export type IssueSurface = Extract<RightPanelSurface, { kind: "issue" }>;

export interface IssueSurfaceTarget {
  environmentId?: string;
  projectId: string;
  tracker: string;
  host?: string;
  scope: string;
  key: string;
  url?: string;
}

function issueSurfaceId(target: Omit<IssueSurfaceTarget, "url">): IssueSurface["id"] {
  const environment =
    target.environmentId === undefined ? "" : `${encodeURIComponent(target.environmentId)}:`;
  const cleanHost = sanitizePersistedHost(target.host);
  const host = cleanHost === undefined ? "" : `${encodeURIComponent(cleanHost)}:`;
  return `issue:${environment}${encodeURIComponent(target.projectId)}:${target.tracker}:${host}${encodeURIComponent(target.scope.toLowerCase())}:${encodeURIComponent(target.key)}`;
}

function issueSurface(target: IssueSurfaceTarget): IssueSurface {
  const cleanHost = sanitizePersistedHost(target.host);
  return {
    id: issueSurfaceId(target),
    kind: "issue",
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    projectId: target.projectId,
    tracker: target.tracker,
    ...(cleanHost === undefined ? {} : { host: cleanHost }),
    scope: target.scope,
    key: target.key,
    ...(typeof target.url === "string" ? { url: target.url } : {}),
  };
}

/**
 * A host-less pull request (a legacy thread link, an old saved tab) still names its host in its
 * URL, which need not be the project's: a Source PR in a GitHub checkout is not a GitHub PR.
 */
export function withPullRequestUrlHost<
  T extends { readonly host?: string | undefined; readonly url?: string; readonly number: number },
>(target: T): T {
  if (typeof target.host === "string" || typeof target.url !== "string") return target;
  const link = sourceControlClients.parseChangeRequestUrl(target.url)?.link;
  return link === undefined || link.number !== target.number
    ? target
    : { ...target, host: (link.authority ?? link.host).toLowerCase() };
}

export function pullRequestSurface(target: {
  environmentId?: string;
  projectId: string;
  host?: string;
  repository: string;
  number: number;
  url?: string;
  detailTab?: PullRequestDetailTab;
}): PullRequestSurface {
  const cleanHost = sanitizePersistedHost(target.host);
  return {
    id: pullRequestSurfaceId(target),
    kind: "pull-request",
    ...(target.environmentId === undefined ? {} : { environmentId: target.environmentId }),
    projectId: target.projectId,
    ...(cleanHost === undefined ? {} : { host: cleanHost }),
    repository: target.repository,
    number: target.number,
    ...(typeof target.url === "string" ? { url: target.url } : {}),
    ...(target.detailTab === undefined ? {} : { detailTab: target.detailTab }),
  };
}

/** A pending link belongs to the click that made it, not to a reload or a reopen. */
const withoutReveal = (surface: RightPanelSurface): RightPanelSurface => {
  if (surface.kind !== "pull-request" || surface.revealUrl === undefined) return surface;
  const { revealUrl: _pending, ...rest } = surface;
  return rest;
};

const deviceSurfaceId = (device: Pick<DeviceTabTarget, "hostId" | "deviceId">) =>
  `device:${encodeURIComponent(device.hostId)}:${encodeURIComponent(device.deviceId)}` as const;

const upsertSurface = (
  current: ThreadRightPanelState,
  surface: RightPanelSurface,
  activate = true,
): ThreadRightPanelState => ({
  ...current,
  isOpen: true,
  surfaces: current.surfaces.some((entry) => entry.id === surface.id)
    ? surface.kind === "snapshot" ||
      surface.kind === "preview" ||
      (surface.kind === "knowledge" && surface.noteId !== undefined)
      ? current.surfaces.map((entry) => (entry.id === surface.id ? surface : entry))
      : current.surfaces
    : [...current.surfaces, surface],
  activeSurfaceId: activate ? surface.id : current.activeSurfaceId,
});

const withoutMainSelection = (state: ThreadRightPanelState): ThreadRightPanelState => {
  if (!state.mainChatSelected) return state;
  const { mainChatSelected: _selected, ...rest } = state;
  return rest;
};

const updateThreadStateMap = (
  byThreadKey: Record<string, ThreadRightPanelState>,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Record<string, ThreadRightPanelState> => {
  const current = byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
  let next = updater(current);
  if (
    next !== current &&
    next.isOpen &&
    next.activeSurfaceId?.startsWith("thread:") &&
    current.isOpen
  ) {
    const tool = current.surfaces.find((surface) => surface.id === current.activeSurfaceId);
    const side = next.surfaces.find((surface) => surface.id === next.activeSurfaceId);
    if (
      side?.kind === "thread" &&
      (tool?.kind === "preview" || tool?.kind === "snapshot") &&
      next.surfaces.includes(tool) &&
      !current.maximized
    ) {
      next = { ...next, activeSurfaceId: tool.id, inlineQuestion: side.threadId };
    }
  }
  if (
    next.inlineQuestion &&
    (!next.isOpen ||
      next.activeSurfaceId !== current.activeSurfaceId ||
      !next.surfaces.some(
        (surface) => surface.kind === "thread" && surface.threadId === next.inlineQuestion,
      ))
  ) {
    const { inlineQuestion: _question, ...rest } = next;
    next = rest;
  }
  if (
    !next.isOpen ||
    next.activeSurfaceId !== current.activeSurfaceId ||
    next.inlineQuestion !== current.inlineQuestion
  ) {
    next = withoutMainSelection(next);
  }
  if (next.isOpen && next.activeSurfaceId === "diff") {
    // A fresh review returns to the surface it covered, independently of tab order.
    if (!current.isOpen || current.activeSurfaceId !== "diff") {
      next = {
        ...next,
        changes: {
          returnTo: current.isOpen ? current.activeSurfaceId : null,
          docked:
            next.maximized !== true || next.proactiveDiffTurnId !== current.proactiveDiffTurnId,
        },
      };
    }
  } else if (next.changes) {
    const { changes: _visit, ...rest } = next;
    next = rest;
  }
  if (
    !next.isOpen &&
    next.activeSurfaceId === null &&
    next.surfaces.length === 0 &&
    !next.dismissedDeviceSurfaceIds?.length &&
    next.proactiveDiffTurnId === undefined &&
    next.proactiveSubagentsKey === undefined &&
    next.proactivePullRequestsKey === undefined &&
    next.designOpenRequestId === undefined
  ) {
    if (!(threadKey in byThreadKey)) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  if (next === current) return byThreadKey;
  return { ...byThreadKey, [threadKey]: next };
};

const updateThreadPanelVisibilityMap = (
  byThreadKey: Record<string, ThreadPanelVisibility>,
  threadKey: string,
  updater: (current: ThreadPanelVisibility) => ThreadPanelVisibility,
): Record<string, ThreadPanelVisibility> => {
  const current = byThreadKey[threadKey] ?? DEFAULT_THREAD_PANEL_VISIBILITY;
  const next = updater(current);
  if (next.inlineOpen && !next.popoverOpen && !next.besidePanel) {
    if (!(threadKey in byThreadKey)) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  if (next === current) return byThreadKey;
  return { ...byThreadKey, [threadKey]: next };
};

type RightPanelStoreData = Pick<
  RightPanelStoreState,
  "byThreadKey" | "threadPanelVisibilityByThreadKey"
>;

/** Asking for the card beside the right panel lasts as long as that panel stays open. */
const besideRightPanel = (
  visibility: ThreadPanelVisibility,
  before: ThreadRightPanelState | undefined,
  after: ThreadRightPanelState | undefined,
): ThreadPanelVisibility => {
  if (!visibility.besidePanel || (before?.isOpen === true) === (after?.isOpen === true)) {
    return visibility;
  }
  return { inlineOpen: visibility.inlineOpen, popoverOpen: visibility.popoverOpen };
};

const updateThread = (
  state: RightPanelStoreData,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): RightPanelStoreData => {
  const byThreadKey = updateThreadStateMap(state.byThreadKey, threadKey, updater);
  return {
    byThreadKey,
    threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
      state.threadPanelVisibilityByThreadKey,
      threadKey,
      (visibility) =>
        besideRightPanel(visibility, state.byThreadKey[threadKey], byThreadKey[threadKey]),
    ),
  };
};

const automaticUpdate = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Partial<RightPanelStoreState> => ({
  ...updateThread(state, threadKey, updater),
});

// A side chat pane has no panel of its own, so its panel actions open in its parent's panel.
const panelHosts = new Map<string, ScopedThreadRef>();

/** Routes `guest`'s panel actions to `host`'s panel until the returned cleanup runs. */
export function hostRightPanel(guest: ScopedThreadRef, host: ScopedThreadRef): () => void {
  const guestKey = scopedThreadKey(guest);
  panelHosts.set(guestKey, host);
  return () => {
    if (panelHosts.get(guestKey) === host) panelHosts.delete(guestKey);
  };
}

/** The thread whose panel shows `ref`'s panel actions, so it also owns their browser tabs. */
export function rightPanelHostRef(ref: ScopedThreadRef): ScopedThreadRef {
  return panelHosts.get(scopedThreadKey(ref)) ?? ref;
}

const userAction = (
  state: RightPanelStoreState,
  guestKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  closesView = false,
): Partial<RightPanelStoreState> => {
  const host = panelHosts.get(guestKey);
  const threadKey = host === undefined ? guestKey : scopedThreadKey(host);
  return userActionOnThread(state, threadKey, updater, closesView);
};

const userActionOnThread = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
  closesView: boolean,
): Partial<RightPanelStoreState> => {
  const updated = updateThread(state, threadKey, (current) => {
    const next = updater(current);
    if (next === current) return current;
    const removedDevices = current.surfaces.filter(
      (surface) =>
        surface.kind === "device" && !next.surfaces.some((entry) => entry.id === surface.id),
    );
    if (removedDevices.length === 0) return next;
    return {
      ...next,
      dismissedDeviceSurfaceIds: [
        ...new Set([
          ...(next.dismissedDeviceSurfaceIds ?? []),
          ...removedDevices.map((surface) => surface.id),
        ]),
      ],
    };
  });
  return {
    ...updated,
    userActionRevisionByThreadKey: {
      ...state.userActionRevisionByThreadKey,
      [threadKey]: (state.userActionRevisionByThreadKey[threadKey] ?? 0) + 1,
    },
    ...(closesView
      ? {
          closeRevisionByThreadKey: {
            ...state.closeRevisionByThreadKey,
            [threadKey]: (state.closeRevisionByThreadKey[threadKey] ?? 0) + 1,
          },
        }
      : {}),
  };
};

const withoutSurfaces = (
  current: ThreadRightPanelState,
  closing: ReadonlySet<string>,
): ThreadRightPanelState => {
  const surfaces = current.surfaces.filter((surface) => !closing.has(surface.id));
  if (surfaces.length === current.surfaces.length) return current;
  let activeSurfaceId = current.activeSurfaceId;
  if (activeSurfaceId !== null && closing.has(activeSurfaceId)) {
    const activeIndex = current.surfaces.findIndex((surface) => surface.id === activeSurfaceId);
    const fallbackIndex = current.surfaces
      .slice(0, activeIndex)
      .filter((surface) => !closing.has(surface.id)).length;
    activeSurfaceId = surfaces[Math.min(fallbackIndex, surfaces.length - 1)]?.id ?? null;
  }
  return {
    ...current,
    isOpen: surfaces.length > 0 && current.isOpen,
    surfaces,
    activeSurfaceId,
  };
};

const withoutTerminal = (
  current: ThreadRightPanelState,
  surfaceId: string,
  terminalId: string,
): ThreadRightPanelState => {
  const surface = current.surfaces.find(
    (entry) => entry.id === surfaceId && entry.kind === "terminal",
  );
  if (!surface || surface.kind !== "terminal") return current;
  const terminalIds = surface.terminalIds.filter((id) => id !== terminalId);
  if (terminalIds.length === 0) {
    const index = current.surfaces.findIndex((entry) => entry.id === surfaceId);
    const surfaces = current.surfaces.filter((entry) => entry.id !== surfaceId);
    const fallback = surfaces[Math.min(index, surfaces.length - 1)] ?? null;
    return {
      ...current,
      isOpen: surfaces.length > 0 && current.isOpen,
      surfaces,
      activeSurfaceId:
        current.activeSurfaceId === surfaceId ? (fallback?.id ?? null) : current.activeSurfaceId,
    };
  }
  return {
    ...current,
    surfaces: current.surfaces.map((entry) =>
      entry.id === surfaceId && entry.kind === "terminal"
        ? {
            ...entry,
            terminalIds,
            activeTerminalId:
              entry.activeTerminalId === terminalId
                ? terminalIds[
                    Math.min(entry.terminalIds.indexOf(terminalId), terminalIds.length - 1)
                  ]!
                : entry.activeTerminalId,
          }
        : entry,
    ),
  };
};

const activated = (current: ThreadRightPanelState, surfaceId: string): ThreadRightPanelState =>
  current.surfaces.some((surface) => surface.id === surfaceId)
    ? { ...current, isOpen: true, activeSurfaceId: surfaceId }
    : current;

const closeAction = (
  state: RightPanelStoreState,
  threadKey: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState,
): Partial<RightPanelStoreState> => userAction(state, threadKey, updater, true);

function normalizeRevealLine(line: number | undefined): number | null {
  if (line === undefined || !Number.isFinite(line)) return null;
  return Math.max(1, Math.trunc(line));
}

const PULL_REQUEST_DETAIL_TABS: ReadonlySet<string> = new Set([
  "summary",
  "guide",
  "timeline",
  "code",
  "checks",
]);

export interface PersistedRightPanelState {
  byThreadKey: Record<string, ThreadRightPanelState>;
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>;
  /** Absent when empty, as in state saved before terminals were tracked. */
  terminalObservationsByThreadKey?: Record<string, PanelTerminalObservation>;
}

const isPrivatePreviewSurface = (surface: unknown): boolean =>
  isPlainObject(surface) &&
  surface.kind === "preview" &&
  (surface.private === true ||
    surface.incognito === true ||
    surface.profileId === INCOGNITO_BROWSER_PROFILE_ID);

function sanitizePersistedAttachment(raw: unknown): ChatFileAttachment | null {
  if (!isPlainObject(raw)) return null;
  if (
    raw.type !== "file" ||
    typeof raw.id !== "string" ||
    raw.id.length === 0 ||
    typeof raw.name !== "string" ||
    raw.name.length === 0 ||
    typeof raw.mimeType !== "string" ||
    raw.mimeType.length === 0 ||
    typeof raw.sizeBytes !== "number" ||
    !Number.isSafeInteger(raw.sizeBytes) ||
    raw.sizeBytes < 0
  ) {
    return null;
  }
  const source =
    isPlainObject(raw.source) && raw.source._tag === "pasted-text"
      ? ({ _tag: "pasted-text" } as const)
      : undefined;
  return {
    type: "file",
    id: raw.id as ChatFileAttachment["id"],
    name: raw.name,
    mimeType: raw.mimeType,
    sizeBytes: raw.sizeBytes,
    ...(source === undefined ? {} : { source }),
    ...(typeof raw.downloadable === "boolean" ? { downloadable: raw.downloadable } : {}),
    ...(typeof raw.htmlRender === "boolean" ? { htmlRender: raw.htmlRender } : {}),
  };
}

function sanitizePersistedSurface(raw: unknown): RightPanelSurface | null {
  if (!isPlainObject(raw)) return null;
  const { id, kind } = raw;
  if (typeof id !== "string" || typeof kind !== "string") return null;
  if (kind === "plan" || kind === "plans" || kind === "agents") return null;

  switch (kind) {
    case "agent-run":
      return id === "agent-run" ? { id: "agent-run", kind: "agent-run" } : null;
    case "design":
      return id === "design" ? { id: "design", kind: "design" } : null;
    case "knowledge":
      return id === "knowledge" ? { id: "knowledge", kind: "knowledge" } : null;
    case "tickets":
      return id === "tickets" ? { id: "tickets", kind } : null;
    case "spec":
      return id === "spec" ? { id: "spec", kind } : null;
    case "role":
      return id === "role" ? { id: "role", kind } : null;
    case "diff":
      return id === "diff" ? { id: "diff", kind: "diff" } : null;
    case "pull-requests":
      return id === "pull-requests" ? { id: "pull-requests", kind: "pull-requests" } : null;
    case "subagents":
      return id === "subagents" ? { id: "subagents", kind: "subagents" } : null;
    case "files":
      return id === "files"
        ? {
            id: "files",
            kind: "files",
            ...(typeof raw.folderTrail === "string" ? { folderTrail: raw.folderTrail } : {}),
          }
        : null;
    case "preview": {
      if (isPrivatePreviewSurface(raw)) return null;
      if (raw.resourceId === null) {
        return id === "browser:new"
          ? { id: "browser:new", kind: "preview", resourceId: null }
          : null;
      }
      if (
        typeof raw.resourceId !== "string" ||
        raw.resourceId.length === 0 ||
        id !== `browser:${raw.resourceId}`
      ) {
        return null;
      }
      const snapshot = validSnapshotSelection(raw.snapshot)
        ? { versionId: raw.snapshot.versionId, version: raw.snapshot.version }
        : undefined;
      return browserSurface(raw.resourceId, snapshot);
    }
    case "snapshot": {
      if (!validSnapshotSelection(raw.snapshot)) return null;
      if (id !== "snapshot:history" && id !== `snapshot:${raw.snapshot.versionId}`) return null;
      return {
        id: id as `snapshot:${string}`,
        kind: "snapshot",
        snapshot: { versionId: raw.snapshot.versionId, version: raw.snapshot.version },
      };
    }
    case "device": {
      if (id !== "device" && !(id.startsWith("device:") && id.length > "device:".length)) {
        return null;
      }
      let target: DeviceTabTarget | undefined;
      if (raw.target !== undefined) {
        if (
          !isPlainObject(raw.target) ||
          typeof raw.target.hostId !== "string" ||
          typeof raw.target.deviceId !== "string" ||
          typeof raw.target.name !== "string" ||
          (raw.target.platform !== "ios" && raw.target.platform !== "android")
        ) {
          return null;
        }
        target = {
          hostId: raw.target.hostId,
          deviceId: raw.target.deviceId,
          platform: raw.target.platform,
          name: raw.target.name,
        };
      }
      return {
        id: id as "device" | `device:${string}`,
        kind: "device",
        ...(target === undefined ? {} : { target }),
        ...(typeof raw.title === "string" ? { title: raw.title } : {}),
      };
    }
    case "file": {
      if (typeof raw.relativePath !== "string") return null;
      const isAttachmentId = id.startsWith("attachment:") && id.length > "attachment:".length;
      const isFileId = id.startsWith("file:") && id.length > "file:".length;
      if (!isAttachmentId && !isFileId) return null;
      const revealLine =
        typeof raw.revealLine === "number" && Number.isFinite(raw.revealLine)
          ? Math.max(1, Math.trunc(raw.revealLine))
          : null;
      const revealRequestId =
        typeof raw.revealRequestId === "number" &&
        Number.isSafeInteger(raw.revealRequestId) &&
        raw.revealRequestId >= 0
          ? raw.revealRequestId
          : 0;
      let attachment: ChatFileAttachment | undefined;
      if (raw.attachment !== undefined || isAttachmentId) {
        const sanitized = sanitizePersistedAttachment(raw.attachment);
        if (sanitized === null) return null;
        attachment = sanitized;
      }
      return {
        id: id as `file:${string}` | `attachment:${string}`,
        kind: "file",
        relativePath: raw.relativePath,
        revealLine,
        revealRequestId,
        ...(typeof raw.revealCommentId === "string"
          ? { revealCommentId: raw.revealCommentId }
          : {}),
        ...(isFileId && raw.tabMode === "preview" && attachment === undefined
          ? { tabMode: "preview" as const }
          : {}),
        ...(attachment === undefined ? {} : { attachment }),
        ...(typeof raw.folderTrail === "string" ? { folderTrail: raw.folderTrail } : {}),
      };
    }
    case "pull-request": {
      if (
        typeof raw.projectId !== "string" ||
        typeof raw.repository !== "string" ||
        typeof raw.number !== "number" ||
        !Number.isSafeInteger(raw.number) ||
        raw.number < 1
      ) {
        return null;
      }
      const environmentId =
        typeof raw.environmentId === "string" && raw.environmentId.length > 0
          ? raw.environmentId
          : undefined;
      const host = sanitizePersistedHost(raw.host);
      const url = sanitizePersistedUrl(raw.url);
      const detailTab =
        typeof raw.detailTab === "string" && PULL_REQUEST_DETAIL_TABS.has(raw.detailTab)
          ? (raw.detailTab as PullRequestDetailTab)
          : undefined;
      return pullRequestSurface(
        withPullRequestUrlHost({
          ...(environmentId === undefined ? {} : { environmentId }),
          projectId: raw.projectId,
          ...(host === undefined ? {} : { host }),
          repository: raw.repository,
          number: raw.number,
          ...(url === undefined ? {} : { url }),
          ...(detailTab === undefined ? {} : { detailTab }),
        }),
      );
    }
    case "issue": {
      if (
        typeof raw.projectId !== "string" ||
        typeof raw.tracker !== "string" ||
        typeof raw.scope !== "string" ||
        typeof raw.key !== "string"
      ) {
        return null;
      }
      const environmentId =
        typeof raw.environmentId === "string" && raw.environmentId.length > 0
          ? raw.environmentId
          : undefined;
      const host = sanitizePersistedHost(raw.host);
      const url = sanitizePersistedUrl(raw.url);
      return issueSurface({
        ...(environmentId === undefined ? {} : { environmentId }),
        projectId: raw.projectId,
        tracker: raw.tracker,
        ...(host === undefined ? {} : { host }),
        scope: raw.scope,
        key: raw.key,
        ...(url === undefined ? {} : { url }),
      });
    }
    case "terminal": {
      if (
        typeof raw.resourceId !== "string" ||
        raw.resourceId.length === 0 ||
        id !== `terminal:${raw.resourceId}`
      ) {
        return null;
      }
      const terminalIds = Array.isArray(raw.terminalIds)
        ? [
            ...new Set(
              raw.terminalIds.filter((entry): entry is string => typeof entry === "string"),
            ),
          ]
        : [raw.resourceId];
      const safeTerminalIds = terminalIds.length > 0 ? terminalIds : [raw.resourceId];
      const activeTerminalId =
        typeof raw.activeTerminalId === "string" && safeTerminalIds.includes(raw.activeTerminalId)
          ? raw.activeTerminalId
          : safeTerminalIds[0]!;
      const splitDirection =
        raw.splitDirection === "horizontal" || raw.splitDirection === "vertical"
          ? raw.splitDirection
          : undefined;
      return {
        id: id as `terminal:${string}`,
        kind: "terminal",
        resourceId: raw.resourceId,
        terminalIds: safeTerminalIds,
        activeTerminalId,
        ...(splitDirection === undefined ? {} : { splitDirection }),
      };
    }
    case "thread":
    case "side-chat":
      return decodeThreadSurface(raw);
    case "linked-thread":
      return decodeLinkedThreadSurface(raw);
    default:
      return null;
  }
}

function sanitizePersistedThreadState(
  rawThreadState: unknown,
  omitPrivateOnlyEmpty: boolean,
): ThreadRightPanelState | null {
  if (!isPlainObject(rawThreadState)) return null;
  const rawSurfaces = Array.isArray(rawThreadState.surfaces) ? rawThreadState.surfaces : [];
  const savedActiveSurfaceId = rawThreadState.activeSurfaceId;
  let strippedPrivate = false;
  const renamedSurfaceIds = new Map<unknown, string>();
  const surfacesById = new Map<string, RightPanelSurface>();
  for (const entry of rawSurfaces) {
    if (isPrivatePreviewSurface(entry)) {
      strippedPrivate = true;
      continue;
    }
    const sanitized = sanitizePersistedSurface(entry);
    if (!sanitized) continue;
    const savedId = (entry as { id: unknown }).id;
    if (sanitized.kind === "pull-request" && sanitized.id !== savedId) {
      renamedSurfaceIds.set(savedId, sanitized.id);
    }
    // A host-less tab and a hosted one for the same pull request now share an id; one stays, the
    // saved active one when it is among them.
    if (!surfacesById.has(sanitized.id) || savedId === savedActiveSurfaceId) {
      surfacesById.set(sanitized.id, sanitized);
    }
  }
  const dedupedSurfaces = [...surfacesById.values()];
  const preferredPreviewId =
    dedupedSurfaces.find(
      (surface) => surface.id === savedActiveSurfaceId && isPreviewFileSurface(surface),
    )?.id ?? dedupedSurfaces.find(isPreviewFileSurface)?.id;
  const surfaces = dedupedSurfaces.map((surface) => {
    if (!isPreviewFileSurface(surface) || surface.id === preferredPreviewId) return surface;
    const { tabMode: _tabMode, ...kept } = surface;
    return kept;
  });

  const rawActiveSurfaceId =
    typeof savedActiveSurfaceId === "string" && savedActiveSurfaceId.startsWith("side-chat:")
      ? `thread:${savedActiveSurfaceId.slice("side-chat:".length)}`
      : (renamedSurfaceIds.get(savedActiveSurfaceId) ?? savedActiveSurfaceId);
  const persistedActiveSurfaceId =
    typeof rawActiveSurfaceId === "string" && surfaces.some((s) => s.id === rawActiveSurfaceId)
      ? rawActiveSurfaceId
      : rawActiveSurfaceId === "pull-request"
        ? (surfaces.find((s) => s.kind === "pull-request")?.id ?? null)
        : null;
  const isOpen =
    rawActiveSurfaceId !== "plans" &&
    surfaces.length > 0 &&
    (typeof rawThreadState.isOpen === "boolean"
      ? rawThreadState.isOpen
      : persistedActiveSurfaceId !== null);
  const activeSurfaceId =
    persistedActiveSurfaceId ??
    (isOpen || rawActiveSurfaceId === "agents" ? (surfaces[0]?.id ?? null) : null);

  const dismissedDeviceSurfaceIds = Array.isArray(rawThreadState.dismissedDeviceSurfaceIds)
    ? [
        ...new Set(
          rawThreadState.dismissedDeviceSurfaceIds.filter(
            (entry): entry is string => typeof entry === "string",
          ),
        ),
      ]
    : undefined;
  const proactiveDiffTurnId =
    typeof rawThreadState.proactiveDiffTurnId === "string" &&
    rawThreadState.proactiveDiffTurnId.length > 0
      ? RunId.make(rawThreadState.proactiveDiffTurnId)
      : undefined;
  const proactiveSubagentsKey =
    typeof rawThreadState.proactiveSubagentsKey === "string" &&
    rawThreadState.proactiveSubagentsKey.length > 0
      ? rawThreadState.proactiveSubagentsKey
      : undefined;
  const proactivePullRequestsKey =
    typeof rawThreadState.proactivePullRequestsKey === "string" &&
    rawThreadState.proactivePullRequestsKey.length > 0
      ? rawThreadState.proactivePullRequestsKey
      : undefined;
  const designOpenRequestId =
    typeof rawThreadState.designOpenRequestId === "string" &&
    rawThreadState.designOpenRequestId.length > 0
      ? rawThreadState.designOpenRequestId
      : undefined;

  if (
    omitPrivateOnlyEmpty &&
    strippedPrivate &&
    !isOpen &&
    activeSurfaceId === null &&
    surfaces.length === 0 &&
    !dismissedDeviceSurfaceIds?.length &&
    proactiveDiffTurnId === undefined &&
    proactiveSubagentsKey === undefined &&
    proactivePullRequestsKey === undefined &&
    designOpenRequestId === undefined
  ) {
    return null;
  }

  return {
    isOpen,
    surfaces,
    activeSurfaceId,
    ...(proactiveDiffTurnId === undefined ? {} : { proactiveDiffTurnId }),
    ...(proactiveSubagentsKey === undefined ? {} : { proactiveSubagentsKey }),
    ...(proactivePullRequestsKey === undefined ? {} : { proactivePullRequestsKey }),
    ...(designOpenRequestId === undefined ? {} : { designOpenRequestId }),
    ...(dismissedDeviceSurfaceIds === undefined ? {} : { dismissedDeviceSurfaceIds }),
    ...(rawThreadState.maximized === true ? { maximized: true as const } : {}),
  };
}

function decodePersistedRightPanelState(
  persistedState: unknown,
  omitPrivateOnlyEmpty = false,
): DecodePanelStateResult<PersistedRightPanelState> {
  if (!isPlainObject(persistedState)) {
    return { ok: false, reason: "corrupt" };
  }
  const hasByThreadKey = "byThreadKey" in persistedState;
  const hasVisibility = "threadPanelVisibilityByThreadKey" in persistedState;
  if (!hasByThreadKey && !hasVisibility && Object.keys(persistedState).length > 0) {
    return { ok: false, reason: "corrupt" };
  }
  if (
    hasByThreadKey &&
    persistedState.byThreadKey !== undefined &&
    !isPlainObject(persistedState.byThreadKey)
  ) {
    return { ok: false, reason: "corrupt" };
  }
  if (
    hasVisibility &&
    persistedState.threadPanelVisibilityByThreadKey !== undefined &&
    !isPlainObject(persistedState.threadPanelVisibilityByThreadKey)
  ) {
    return { ok: false, reason: "corrupt" };
  }

  const byThreadKey: Record<string, ThreadRightPanelState> = {};
  if (isPlainObject(persistedState.byThreadKey)) {
    for (const [threadKey, threadState] of Object.entries(persistedState.byThreadKey)) {
      if (!isValidStorageKey(threadKey) || isPullRequestsPanelKey(threadKey)) continue;
      const sanitized = sanitizePersistedThreadState(threadState, omitPrivateOnlyEmpty);
      if (sanitized !== null) {
        byThreadKey[threadKey] = sanitized;
      }
    }
  }

  const threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility> = {};
  if (isPlainObject(persistedState.threadPanelVisibilityByThreadKey)) {
    for (const [threadKey, value] of Object.entries(
      persistedState.threadPanelVisibilityByThreadKey,
    )) {
      if (!isValidStorageKey(threadKey) || !isPlainObject(value) || !("inlineOpen" in value)) {
        continue;
      }
      if (value.inlineOpen === false) {
        threadPanelVisibilityByThreadKey[threadKey] = { inlineOpen: false, popoverOpen: false };
      }
    }
  }

  const terminalObservationsByThreadKey: Record<string, PanelTerminalObservation> = {};
  if (isPlainObject(persistedState.terminalObservationsByThreadKey)) {
    for (const [threadKey, value] of Object.entries(
      persistedState.terminalObservationsByThreadKey,
    )) {
      // A symbol snapshot names one connection of this window, so it is not worth saving.
      if (
        !isValidStorageKey(threadKey) ||
        !isPlainObject(value) ||
        typeof value.snapshotId !== "string" ||
        !Array.isArray(value.ids)
      ) {
        continue;
      }
      const ids = value.ids.filter((id): id is string => typeof id === "string");
      if (ids.length > 0) {
        terminalObservationsByThreadKey[threadKey] = { ids, snapshotId: value.snapshotId };
      }
    }
  }

  return {
    ok: true,
    state: persistedPanelState(
      byThreadKey,
      threadPanelVisibilityByThreadKey,
      terminalObservationsByThreadKey,
    ),
  };
}

const persistedPanelState = (
  byThreadKey: Record<string, ThreadRightPanelState>,
  threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>,
  terminalObservationsByThreadKey: Record<string, PanelTerminalObservation>,
): PersistedRightPanelState => ({
  byThreadKey,
  threadPanelVisibilityByThreadKey,
  ...(Object.keys(terminalObservationsByThreadKey).length === 0
    ? {}
    : { terminalObservationsByThreadKey }),
});

function partializeRightPanelState(state: PersistedRightPanelState): PersistedRightPanelState {
  const decoded = decodePersistedRightPanelState(
    {
      byThreadKey: state.byThreadKey,
      threadPanelVisibilityByThreadKey: state.threadPanelVisibilityByThreadKey,
      terminalObservationsByThreadKey: state.terminalObservationsByThreadKey,
    },
    true,
  );
  return decoded.ok ? decoded.state : { byThreadKey: {}, threadPanelVisibilityByThreadKey: {} };
}

export function migratePersistedRightPanelState(persistedState: unknown): PersistedRightPanelState {
  const decoded = decodePersistedRightPanelState(persistedState, false);
  return decoded.ok ? decoded.state : { byThreadKey: {}, threadPanelVisibilityByThreadKey: {} };
}

const rightPanelPersistence = createPanelPersistController<PersistedRightPanelState>({
  name: RIGHT_PANEL_STORAGE_KEY,
  version: RIGHT_PANEL_STORAGE_VERSION,
  emptyState: () => ({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} }),
  validateAndMigrate: (rawState) => decodePersistedRightPanelState(rawState, false),
  sanitizeForPersist: (state) => partializeRightPanelState(state),
  mergeStates: (stored, local, baseline) =>
    persistedPanelState(
      mergePersistedRecord(stored.byThreadKey, local.byThreadKey, baseline.byThreadKey),
      mergePersistedRecord(
        stored.threadPanelVisibilityByThreadKey,
        local.threadPanelVisibilityByThreadKey,
        baseline.threadPanelVisibilityByThreadKey,
      ),
      mergePersistedRecord(
        stored.terminalObservationsByThreadKey,
        local.terminalObservationsByThreadKey ?? {},
        baseline.terminalObservationsByThreadKey ?? {},
      ),
    ),
});

export function getRightPanelPersistenceStatus(): PanelPersistenceStatus {
  return rightPanelPersistence.getStatus();
}

export function subscribeRightPanelPersistence(listener: () => void): () => void {
  return rightPanelPersistence.subscribe(listener);
}

export function flushRightPanelPersistence(): PanelPersistenceFlushResult {
  return rightPanelPersistence.flush();
}

// One counter for every file tab, so a reopened tab never reuses a request a viewer already handled.
let lastFileRevealRequestId = 0;

function subagentsKeyIds(key: string | undefined): string[] {
  if (!key) return [];
  return key.split(",").filter((id) => id.length > 0);
}

function subagentsKeyAlreadySeen(seenKey: string | undefined, nextKey: string): boolean {
  const nextIds = subagentsKeyIds(nextKey);
  if (nextIds.length === 0) return true;
  const seenIds = new Set(subagentsKeyIds(seenKey).flatMap((entry) => entry.split("|")));
  // One child's records are `|`-joined; a follow-up adds a record to an entry already offered.
  return nextIds.every((entry) => entry.split("|").some((id) => seenIds.has(id)));
}

function mergeSubagentsKeys(seenKey: string | undefined, nextKey: string): string {
  const merged = new Set(
    [...subagentsKeyIds(seenKey), ...subagentsKeyIds(nextKey)].flatMap((entry) => entry.split("|")),
  );
  return [...merged].sort().join(",");
}

export const useRightPanelStore = create<RightPanelStoreState>()(
  persist<RightPanelStoreState, [], [], PersistedRightPanelState>(
    (set, get) => ({
      byThreadKey: {},
      pendingMaximizeThreadKey: null,
      requestMaximize: (ref) => set({ pendingMaximizeThreadKey: scopedThreadKey(ref) }),
      consumeMaximizeRequest: (ref) => {
        if (get().pendingMaximizeThreadKey !== scopedThreadKey(ref)) return false;
        set({ pendingMaximizeThreadKey: null });
        return true;
      },
      threadPanelVisibilityByThreadKey: {},
      userActionRevisionByThreadKey: {},
      closeRevisionByThreadKey: {},
      terminalObservationsByThreadKey: {},
      getUserActionRevision: (ref) =>
        get().userActionRevisionByThreadKey[scopedThreadKey(ref)] ?? 0,
      markUserAction: (ref) => {
        const revision = get().getUserActionRevision(ref) + 1;
        set((state) => ({
          userActionRevisionByThreadKey: {
            ...state.userActionRevisionByThreadKey,
            [scopedThreadKey(ref)]: revision,
          },
        }));
        return revision;
      },
      openProactive: (ref, request, expectedUserActionRevision, activateExisting = false) => {
        let opened = false;
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          if (request.kind === "diff") {
            const current = selectThreadRightPanelState(state.byThreadKey, ref);
            if (current.proactiveDiffTurnId === request.turnId) return state;
            const activePanel = selectActiveRightPanel(state.byThreadKey, ref);
            const pullRequestActive =
              activePanel === "pull-request" || activePanel === "pull-requests";
            opened =
              (state.userActionRevisionByThreadKey[threadKey] ?? 0) ===
                expectedUserActionRevision &&
              activePanel !== "diff" &&
              !pullRequestActive;
            // Record the offer even when refused, so a revisit does not retry this turn.
            return automaticUpdate(state, threadKey, (thread) => ({
              ...(opened ? upsertSurface(thread, singletonSurface("diff")) : thread),
              proactiveDiffTurnId: request.turnId,
            }));
          }
          if (request.kind === "subagents") {
            const current = selectThreadRightPanelState(state.byThreadKey, ref);
            if (subagentsKeyAlreadySeen(current.proactiveSubagentsKey, request.key)) {
              // Keep a seen child's new aliases, so it stays seen once its older records drop out.
              const merged = mergeSubagentsKeys(current.proactiveSubagentsKey, request.key);
              if (merged === current.proactiveSubagentsKey) return state;
              return automaticUpdate(state, threadKey, (thread) => ({
                ...thread,
                proactiveSubagentsKey: merged,
              }));
            }
            const alreadyInSurfaces =
              !activateExisting &&
              current.isOpen &&
              current.surfaces.some((entry) => entry.id === "subagents");
            opened =
              (state.userActionRevisionByThreadKey[threadKey] ?? 0) ===
                expectedUserActionRevision && !alreadyInSurfaces;
            // Activating would unmount a side thread's composer mid-keystroke, so the tab joins behind it.
            const activate =
              request.activeThreadYields === true ||
              !current.isOpen ||
              current.surfaces.find((entry) => entry.id === current.activeSurfaceId)?.kind !==
                "thread";
            // Record the union of offered ids even when refused, so an omitted child shrinking the key does not reopen.
            return automaticUpdate(state, threadKey, (thread) => ({
              ...(opened ? upsertSurface(thread, singletonSurface("subagents"), activate) : thread),
              proactiveSubagentsKey: mergeSubagentsKeys(thread.proactiveSubagentsKey, request.key),
            }));
          }
          const current = selectThreadRightPanelState(state.byThreadKey, ref);
          const offerKey =
            request.kind === "pull-requests" ? (request.key ?? request.id) : request.id;
          if (!activateExisting && current.proactivePullRequestsKey === offerKey) return state;
          // Keep an existing PR tab where the user left it when revisiting a thread.
          opened =
            (state.userActionRevisionByThreadKey[threadKey] ?? 0) === expectedUserActionRevision &&
            (activateExisting || !current.surfaces.some((entry) => entry.id === request.id));
          const surface: RightPanelSurface =
            request.kind === "pull-requests" ? { id: request.id, kind: request.kind } : request;
          // Record the offer even when refused, so a revisit does not reopen a closed tab.
          return automaticUpdate(state, threadKey, (thread) => ({
            ...(opened ? upsertSurface(thread, surface) : thread),
            proactivePullRequestsKey: offerKey,
          }));
        });
        return opened;
      },
      openRequestedDesign: (ref, openRequestId) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const current = selectThreadRightPanelState(state.byThreadKey, ref);
          if (current.designOpenRequestId === openRequestId) return state;
          // Activating would unmount a side chat's composer mid-keystroke, so the tab joins behind it.
          const activate =
            !current.isOpen ||
            current.surfaces.find((entry) => entry.id === current.activeSurfaceId)?.kind !==
              "thread";
          return automaticUpdate(state, threadKey, (thread) => ({
            ...upsertSurface(thread, singletonSurface("design"), activate),
            designOpenRequestId: openRequestId,
          }));
        }),
      openKnowledge: (ref, noteId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            upsertSurface(current, {
              kind: "knowledge",
              id: "knowledge",
              ...(noteId ? { noteId } : {}),
            }),
          ),
        ),
      open: (ref, kind) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            if (kind === "preview") {
              const existing = current.surfaces.find((surface) => surface.kind === "preview");
              return upsertSurface(current, existing ?? browserSurface(null));
            }
            return upsertSurface(current, singletonSurface(kind));
          }),
        ),
      openDevice: (ref, target, automatic = false) =>
        set((state) =>
          (automatic ? automaticUpdate : userAction)(state, scopedThreadKey(ref), (current) => {
            const id = deviceSurfaceId(target);
            if (automatic && current.dismissedDeviceSurfaceIds?.includes(id)) return current;
            const surface: RightPanelSurface = { id, kind: "device", target };
            const existing = current.surfaces.find((entry) => entry.id === id);
            const surfaces = existing
              ? current.surfaces.filter((entry) => entry.id !== "device")
              : current.surfaces.map((entry) => (entry.id === "device" ? surface : entry));
            return upsertSurface(
              {
                ...current,
                surfaces,
                dismissedDeviceSurfaceIds: (current.dismissedDeviceSurfaceIds ?? []).filter(
                  (entry) => entry !== id,
                ),
              },
              existing ?? surface,
            );
          }),
        ),
      openThread: (ref, threadId) =>
        set((state) =>
          rightPanelHostRef(ref).threadId === threadId
            ? state
            : userAction(state, scopedThreadKey(ref), (current) =>
                upsertSurface(withoutMainSelection(current), threadSurface(threadId)),
              ),
        ),
      selectMainChat: (ref) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          const current = state.byThreadKey[key];
          if (
            !current?.isOpen ||
            current.mainChatSelected ||
            !(current.inlineQuestion || current.activeSurfaceId?.startsWith("thread:"))
          ) {
            return state;
          }
          return userAction(state, key, (panel) => ({ ...panel, mainChatSelected: true }));
        }),
      openLinkedThread: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = linkedThreadSurface(target);
            const next = upsertSurface(current, surface);
            return {
              ...next,
              // A later click may know the title or label an earlier one did not.
              surfaces: next.surfaces.map((entry) =>
                entry.id === surface.id && entry.kind === "linked-thread"
                  ? { ...surface, title: surface.title ?? entry.title }
                  : entry,
              ),
            };
          }),
        ),
      setLinkedThreadTitle: (ref, surfaceId, title) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "linked-thread" || existing.title === title) return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "linked-thread"
                ? { ...surface, title }
                : surface,
            ),
          }));
        }),
      closeStoppedDevice: (environmentId, device) => {
        const closing = new Set([deviceSurfaceId(device)]);
        set((state) =>
          Object.keys(state.byThreadKey)
            .filter((key) => parseScopedThreadKey(key)?.environmentId === environmentId)
            .reduce<RightPanelStoreData>(
              (next, key) =>
                updateThread(next, key, (current) => withoutSurfaces(current, closing)),
              state,
            ),
        );
      },
      renameDevice: (ref, surfaceId, title, fallback) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "device"
                ? {
                    ...surface,
                    title: title.trim() || surface.target?.name || fallback,
                  }
                : surface,
            ),
          })),
        ),
      openSnapshot: (ref, snapshot, separate) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            upsertSurface(current, {
              id: `snapshot:${separate ? snapshot.versionId : "history"}`,
              kind: "snapshot",
              snapshot,
            }),
          ),
        ),
      openBrowser: (ref, tabId, snapshot, options) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const existing = tabId
              ? current.surfaces.find(
                  (
                    entry,
                  ): entry is Extract<RightPanelSurface, { kind: "preview"; resourceId: string }> =>
                    entry.kind === "preview" && entry.resourceId === tabId,
                )
              : undefined;
            // The first write can run before the session reconciliation subscription.
            const isPrivate =
              options?.private === true ||
              existing?.private === true ||
              (tabId !== null &&
                readThreadPreviewState(rightPanelHostRef(ref)).sessions[tabId]?.profileId ===
                  INCOGNITO_BROWSER_PROFILE_ID);
            const surface = browserSurface(tabId, snapshot, isPrivate);
            const withoutPlaceholder = tabId
              ? current.surfaces.filter((entry) => entry.id !== "browser:new")
              : current.surfaces;
            return upsertSurface({ ...current, surfaces: withoutPlaceholder }, surface);
          }),
        ),
      openPullRequest: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = pullRequestSurface(target);
            const next = upsertSurface(current, surface);
            const { url, revealUrl } = target;
            if (!url && !revealUrl) return next;
            return {
              ...next,
              surfaces: next.surfaces.map((entry) => {
                if (entry.id !== surface.id || entry.kind !== "pull-request") return entry;
                // A later link replaces one not yet shown.
                const { revealUrl: _previous, ...rest } = entry;
                return { ...rest, ...surface, ...(revealUrl ? { revealUrl } : {}) };
              }),
            };
          }),
        ),
      openIssue: (ref, target) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const surface = issueSurface(target);
            const next = upsertSurface(current, surface);
            return target.url
              ? {
                  ...next,
                  surfaces: next.surfaces.map((entry) =>
                    entry.id === surface.id ? surface : entry,
                  ),
                }
              : next;
          }),
        ),
      openWorkflowRun: (ref, target) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            const surface = {
              id: `workflow-run:${target.environmentId}:${target.runId}`,
              kind: "workflow-run",
              ...target,
            } as const;
            const [shown] = current.surfaces;
            if (
              current.surfaces.length === 1 &&
              shown?.kind === "workflow-run" &&
              shown.id === surface.id &&
              shown.title === surface.title
            ) {
              return current;
            }
            return {
              ...current,
              isOpen: current.isOpen || current.surfaces.length === 0,
              activeSurfaceId: surface.id,
              surfaces: [surface],
            };
          }),
        ),
      setPullRequestDetailTab: (ref, surfaceId, detailTab) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "pull-request" || (existing.detailTab ?? "summary") === detailTab)
            return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId && surface.kind === "pull-request"
                ? { ...surface, detailTab }
                : surface,
            ),
          }));
        }),
      settlePullRequestReveal: (ref, surfaceId, revealUrl) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface) => surface.id === surfaceId,
          );
          if (existing?.kind !== "pull-request" || existing.revealUrl !== revealUrl) return state;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId ? withoutReveal(surface) : surface,
            ),
          }));
        }),
      openFile: (ref, requestedPath, line, tabMode = "kept", commentId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            if (requestedPath === ".") {
              return upsertSurface(current, singletonSurface("files"));
            }
            const relativePath = normalizeWorkspaceFilePath(requestedPath);
            const withoutStandaloneExplorer = current.surfaces.filter(
              (surface) => surface.kind !== "files",
            );
            const surfaceId = `file:${relativePath}` as const;
            const existing = withoutStandaloneExplorer.find(
              (surface): surface is FileSurface =>
                surface.id === surfaceId && surface.kind === "file",
            );
            lastFileRevealRequestId =
              Math.max(lastFileRevealRequestId, existing?.revealRequestId ?? 0) + 1;
            const preview = tabMode === "preview" && (!existing || isPreviewFileSurface(existing));
            const surface = fileSurface(
              relativePath,
              normalizeRevealLine(line),
              lastFileRevealRequestId,
              preview ? "preview" : "kept",
              commentId,
            );
            const previewIndex = preview
              ? withoutStandaloneExplorer.findIndex(isPreviewFileSurface)
              : -1;
            return {
              ...current,
              isOpen: true,
              activeSurfaceId: surface.id,
              surfaces: existing
                ? withoutStandaloneExplorer.map((entry) =>
                    entry.id === surface.id ? surface : entry,
                  )
                : previewIndex < 0
                  ? [...withoutStandaloneExplorer, surface]
                  : withoutStandaloneExplorer.map((entry, index) =>
                      index === previewIndex ? surface : entry,
                    ),
            };
          }),
        ),
      keepFile: (ref, requestedPath) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const surfaceId = `file:${normalizeWorkspaceFilePath(requestedPath)}` as const;
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface): surface is FileSurface & { tabMode: "preview" } =>
              surface.id === surfaceId && isPreviewFileSurface(surface),
          );
          if (!existing) return state;
          const { tabMode: _tabMode, ...kept } = existing;
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === existing.id ? kept : surface,
            ),
          }));
        }),
      settleFileReveal: (ref, requestedPath, revealRequestId) =>
        set((state) => {
          const threadKey = scopedThreadKey(rightPanelHostRef(ref));
          const surfaceId = `file:${normalizeWorkspaceFilePath(requestedPath)}` as const;
          const existing = state.byThreadKey[threadKey]?.surfaces.find(
            (surface): surface is FileSurface =>
              surface.id === surfaceId && surface.kind === "file",
          );
          if (
            !existing ||
            existing.revealLine === null ||
            existing.revealRequestId !== revealRequestId
          ) {
            return state;
          }
          return automaticUpdate(state, threadKey, (current) => ({
            ...current,
            surfaces: current.surfaces.map((surface) =>
              surface.id === existing.id ? { ...existing, revealLine: null } : surface,
            ),
          }));
        }),
      navigateFolder: (ref, surfaceId, relativePath, folderTrail, keepSource = false) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0) return current;
            const trail = folderTrail === relativePath ? {} : { folderTrail };
            const target: RightPanelSurface =
              relativePath === ""
                ? { ...singletonSurface("files"), ...trail }
                : { ...fileSurface(relativePath, null, 1), ...trail };
            const source = current.surfaces[index]!;
            const existing = current.surfaces.some(
              (surface, i) => i !== index && surface.id === target.id,
            );
            const surfaces = current.surfaces.flatMap((surface, i) => {
              if (i === index) {
                const kept = keepSource ? [source] : [];
                return existing ? kept : [...kept, target];
              }
              return !existing && target.kind === "file" && surface.kind === "files"
                ? []
                : [surface];
            });
            return { ...current, isOpen: true, activeSurfaceId: target.id, surfaces };
          }),
        ),
      openAttachment: (ref, attachment) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const withoutStandaloneExplorer = current.surfaces.filter(
              (surface) => surface.kind !== "files",
            );
            return upsertSurface(
              { ...current, surfaces: withoutStandaloneExplorer },
              attachmentSurface(attachment),
            );
          }),
        ),
      openTerminal: (ref, terminalId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            upsertSurface(current, terminalSurface(terminalId)),
          ),
        ),
      splitTerminal: (ref, surfaceId, terminalId, direction = "horizontal") =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            isOpen: true,
            activeSurfaceId: surfaceId,
            surfaces: current.surfaces.map((surface) => {
              if (surface.id !== surfaceId || surface.kind !== "terminal") return surface;
              const { splitDirection: _splitDirection, ...baseSurface } = surface;
              return {
                ...baseSurface,
                terminalIds: surface.terminalIds.includes(terminalId)
                  ? surface.terminalIds
                  : [...surface.terminalIds, terminalId],
                activeTerminalId: terminalId,
                ...(direction === "vertical" ? { splitDirection: "vertical" as const } : {}),
              };
            }),
          })),
        ),
      activateTerminal: (ref, surfaceId, terminalId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => ({
            ...current,
            activeSurfaceId: surfaceId,
            surfaces: current.surfaces.map((surface) =>
              surface.id === surfaceId &&
              surface.kind === "terminal" &&
              surface.terminalIds.includes(terminalId)
                ? { ...surface, activeTerminalId: terminalId }
                : surface,
            ),
          })),
        ),
      closeTerminal: (ref, surfaceId, terminalId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) =>
            withoutTerminal(current, surfaceId, terminalId),
          ),
        ),
      activateSurface: (ref, surfaceId) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            const next = activated(current, surfaceId);
            return next !== current && surfaceId.startsWith("thread:")
              ? withoutMainSelection(next)
              : next;
          }),
        ),
      revealSurface: (ref, surfaceId) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => activated(current, surfaceId)),
        ),
      closeSurface: (ref, surfaceId) => get().closeSurfaces(ref, [surfaceId]),
      closeSurfaces: (ref, surfaceIds) => {
        const closing = new Set(surfaceIds);
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            if (current.activeSurfaceId === "diff" && closing.has("diff") && current.changes) {
              const surfaces = current.surfaces.filter((surface) => !closing.has(surface.id));
              const origin = surfaces.find((entry) => entry.id === current.changes?.returnTo);
              return {
                ...current,
                isOpen: origin !== undefined,
                surfaces,
                activeSurfaceId: origin?.id ?? surfaces.at(-1)?.id ?? null,
              };
            }
            return withoutSurfaces(current, closing);
          }),
        );
      },
      closeOtherSurfaces: (ref, surfaceId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            const surface = current.surfaces.find((entry) => entry.id === surfaceId);
            if (!surface || current.surfaces.length === 1) return current;
            return {
              ...current,
              isOpen: true,
              surfaces: [surface],
              activeSurfaceId: surface.id,
            };
          }),
        ),
      closeSurfacesToRight: (ref, surfaceId) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) => {
            const index = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (index < 0 || index === current.surfaces.length - 1) return current;
            const surfaces = current.surfaces.slice(0, index + 1);
            const activeStillExists = surfaces.some(
              (surface) => surface.id === current.activeSurfaceId,
            );
            return {
              ...current,
              surfaces,
              activeSurfaceId: activeStillExists ? current.activeSurfaceId : surfaceId,
            };
          }),
        ),
      closeAllSurfaces: (ref) =>
        set((state) =>
          closeAction(state, scopedThreadKey(ref), (current) =>
            current.surfaces.length === 0
              ? current
              : { ...current, isOpen: false, surfaces: [], activeSurfaceId: null },
          ),
        ),
      moveSurface: (ref, surfaceId, toIndex) =>
        set((state) =>
          updateThread(state, scopedThreadKey(ref), (current) => {
            const fromIndex = current.surfaces.findIndex((surface) => surface.id === surfaceId);
            if (fromIndex < 0 || fromIndex === toIndex) return current;
            const surfaces = [...current.surfaces];
            surfaces.splice(toIndex, 0, ...surfaces.splice(fromIndex, 1));
            return { ...current, surfaces };
          }),
        ),
      moveSurfaces: (ref, surfaceIds, targetId) =>
        set((state) =>
          updateThread(state, scopedThreadKey(ref), (current) => {
            const movingIds = new Set(surfaceIds);
            if (movingIds.has(targetId)) return current;
            const firstIndex = current.surfaces.findIndex((surface) => movingIds.has(surface.id));
            const targetIndex = current.surfaces.findIndex((surface) => surface.id === targetId);
            if (firstIndex < 0 || targetIndex < 0) return current;
            const moving = current.surfaces
              .filter((surface) => movingIds.has(surface.id))
              .map((surface) => {
                if (!isPreviewFileSurface(surface)) return surface;
                const { tabMode: _tabMode, ...kept } = surface;
                return kept;
              });
            const surfaces = current.surfaces.filter((surface) => !movingIds.has(surface.id));
            const insertIndex =
              surfaces.findIndex((surface) => surface.id === targetId) +
              Number(firstIndex < targetIndex);
            surfaces.splice(insertIndex, 0, ...moving);
            return { ...current, surfaces };
          }),
        ),
      reconcileBrowserSurfaces: (ref, tabIds, hiddenTabIds, openerTabIds, privateTabIds) => {
        const state = get();
        const next = automaticUpdate(state, scopedThreadKey(ref), (current) => {
          const validIds = new Set(tabIds.map((tabId) => `browser:${tabId}`));
          const kept = current.surfaces
            .filter(
              (surface) =>
                surface.kind !== "preview" ||
                (surface.id !== "browser:new" && validIds.has(surface.id)),
            )
            .map((surface): RightPanelSurface => {
              if (
                privateTabIds === undefined ||
                surface.kind !== "preview" ||
                surface.resourceId === null
              ) {
                return surface;
              }
              const isPrivate = privateTabIds.has(surface.resourceId);
              if (isPrivate === (surface.private === true)) return surface;
              return browserSurface(surface.resourceId, surface.snapshot, isPrivate);
            });
          const knownIds = new Set(kept.map((surface) => surface.id));
          const added = tabIds
            .filter((tabId) => !knownIds.has(`browser:${tabId}`) && !hiddenTabIds?.has(tabId))
            .map((tabId) => browserSurface(tabId, undefined, privateTabIds?.has(tabId) === true));
          if (
            kept.length === current.surfaces.length &&
            kept.every((surface, index) => surface === current.surfaces[index]) &&
            added.length === 0 &&
            (current.surfaces.length === 0
              ? current.activeSurfaceId === null
              : current.surfaces.some((surface) => surface.id === current.activeSurfaceId))
          ) {
            return current;
          }
          const surfaces = [...kept, ...added];
          const activeStillExists = surfaces.some(
            (surface) => surface.id === current.activeSurfaceId,
          );
          const closedActive = current.surfaces.find(
            (surface) => surface.id === current.activeSurfaceId,
          );
          const openerTabId =
            closedActive?.kind === "preview" && closedActive.resourceId
              ? openerTabIds?.get(closedActive.resourceId)
              : undefined;
          const fallbackBrowser =
            surfaces.find(
              (surface) => surface.kind === "preview" && surface.resourceId === openerTabId,
            ) ?? surfaces.find((surface) => surface.kind === "preview");
          // A closed session tab was the last surface: hide the panel rather than leave it on
          // the empty picker, as a user close would. A dropped `browser:new` placeholder does not count.
          const closedLastSessionTab =
            surfaces.length === 0 &&
            current.surfaces.some((surface) => surface.kind === "preview" && surface.resourceId);
          return {
            ...current,
            isOpen: closedLastSessionTab ? false : current.isOpen,
            surfaces,
            activeSurfaceId: activeStillExists
              ? current.activeSurfaceId
              : (fallbackBrowser?.id ?? surfaces[0]?.id ?? null),
          };
        });
        if (next.byThreadKey !== state.byThreadKey) set(next);
      },
      reconcileFileSurfaces: (ref, workspaceAvailable) => {
        if (workspaceAvailable) return;
        const state = get();
        const next = automaticUpdate(state, scopedThreadKey(ref), (current) => {
          const surfaces = current.surfaces.filter(
            (surface) =>
              surface.kind !== "files" &&
              (surface.kind !== "file" || surface.attachment !== undefined),
          );
          if (surfaces.length === current.surfaces.length) return current;
          const activeStillExists = surfaces.some(
            (surface) => surface.id === current.activeSurfaceId,
          );
          return {
            ...current,
            isOpen: surfaces.length > 0 ? current.isOpen : false,
            surfaces,
            activeSurfaceId: activeStillExists
              ? current.activeSurfaceId
              : (surfaces.at(-1)?.id ?? null),
          };
        });
        if (next.byThreadKey !== state.byThreadKey) set(next);
      },
      reconcileTerminalSurfaces: (ref, serverIds, snapshotId) => {
        const state = get();
        const threadKey = scopedThreadKey(ref);
        const current = state.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
        const previous = state.terminalObservationsByThreadKey[threadKey];
        const listed = new Set(serverIds);
        let next = current;
        // A different manager can start empty before old sessions reattach.
        for (const terminalId of previous?.snapshotId === snapshotId ? previous.ids : []) {
          if (listed.has(terminalId)) continue;
          for (const surface of next.surfaces) {
            if (surface.kind === "terminal" && surface.terminalIds.includes(terminalId)) {
              next = withoutTerminal(next, surface.id, terminalId);
            }
          }
        }
        const observedIds = next.surfaces
          .flatMap((surface) => (surface.kind === "terminal" ? surface.terminalIds : []))
          .filter((terminalId) => listed.has(terminalId))
          .toSorted();
        const observationUnchanged =
          observedIds.length === 0
            ? previous === undefined
            : previous?.snapshotId === snapshotId &&
              previous.ids.length === observedIds.length &&
              previous.ids.every((terminalId, index) => terminalId === observedIds[index]);
        if (next === current && observationUnchanged) return;
        const { [threadKey]: _previous, ...otherObservations } =
          state.terminalObservationsByThreadKey;
        set({
          ...(next === current ? {} : automaticUpdate(state, threadKey, () => next)),
          terminalObservationsByThreadKey:
            observedIds.length === 0
              ? otherObservations
              : { ...otherObservations, [threadKey]: { ids: observedIds, snapshotId } },
        });
      },
      show: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            current.isOpen ? current : { ...current, isOpen: true },
          ),
        ),
      close: (ref) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) =>
            current.isOpen ? { ...current, isOpen: false } : current,
          ),
        ),
      setMaximized: (ref, maximized) =>
        set((state) =>
          automaticUpdate(state, scopedThreadKey(ref), (current) => {
            if (current.isOpen && current.activeSurfaceId === "diff") {
              const { maximized: _maximized, ...rest } = current;
              return {
                ...rest,
                changes: { returnTo: current.changes?.returnTo ?? null, docked: !maximized },
              };
            }
            if ((current.maximized ?? false) === maximized) return current;
            const { maximized: _maximized, ...rest } = current;
            return maximized ? { ...rest, maximized: true } : rest;
          }),
        ),
      toggleVisibility: (ref, inPopout) =>
        set((state) =>
          userAction(state, scopedThreadKey(ref), (current) => {
            // With only hidden tabs, explicitly opening the panel shows the launcher.
            if (
              inPopout &&
              current.activeSurfaceId !== null &&
              current.surfaces.every(isConversationSurface)
            ) {
              const { maximized: _maximized, ...rest } = current;
              return { ...rest, isOpen: true, activeSurfaceId: null };
            }
            return { ...current, isOpen: !current.isOpen };
          }),
        ),
      setThreadPanelOpen: (ref, open) =>
        set((state) => ({
          threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
            state.threadPanelVisibilityByThreadKey,
            scopedThreadKey(ref),
            (visibility) => {
              const besidePanel = open && state.byThreadKey[scopedThreadKey(ref)]?.isOpen === true;
              return visibility.inlineOpen === open &&
                visibility.popoverOpen === open &&
                (visibility.besidePanel ?? false) === besidePanel
                ? visibility
                : { inlineOpen: open, popoverOpen: open, ...(besidePanel && { besidePanel }) };
            },
          ),
        })),
      showThreadPanel: (ref, shown) => {
        if (shown || !selectThreadRightPanelState(get().byThreadKey, ref).isOpen) {
          get().setThreadPanelOpen(ref, shown);
          return;
        }
        set((state) => ({
          threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
            state.threadPanelVisibilityByThreadKey,
            scopedThreadKey(ref),
            ({ inlineOpen, popoverOpen }) => ({ inlineOpen, popoverOpen }),
          ),
        }));
      },
      hideFloatingThreadPanel: (ref) =>
        set((state) => ({
          threadPanelVisibilityByThreadKey: updateThreadPanelVisibilityMap(
            state.threadPanelVisibilityByThreadKey,
            scopedThreadKey(ref),
            (visibility) =>
              visibility.popoverOpen
                ? { inlineOpen: visibility.inlineOpen, popoverOpen: false }
                : visibility,
          ),
        })),
      toggleThreadPanel: (ref, presentation) =>
        get().showThreadPanel(ref, !selectThreadPanelOpen(get(), ref, presentation)),
      removeThread: (ref) => {
        const threadKey = scopedThreadKey(ref);
        set((state) => {
          if (
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.threadPanelVisibilityByThreadKey) &&
            !(threadKey in state.userActionRevisionByThreadKey) &&
            !(threadKey in state.closeRevisionByThreadKey) &&
            !(threadKey in state.terminalObservationsByThreadKey)
          ) {
            return state;
          }
          const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
          const { [threadKey]: _visibility, ...threadPanelVisibilityByThreadKey } =
            state.threadPanelVisibilityByThreadKey;
          const { [threadKey]: _revision, ...userActionRevisionByThreadKey } =
            state.userActionRevisionByThreadKey;
          const { [threadKey]: _closeRevision, ...closeRevisionByThreadKey } =
            state.closeRevisionByThreadKey;
          const { [threadKey]: _observation, ...terminalObservationsByThreadKey } =
            state.terminalObservationsByThreadKey;
          return {
            byThreadKey,
            threadPanelVisibilityByThreadKey,
            userActionRevisionByThreadKey,
            closeRevisionByThreadKey,
            terminalObservationsByThreadKey,
          };
        });
        rightPanelPersistence.pruneStored(
          (stored) => {
            const observations = stored.terminalObservationsByThreadKey ?? {};
            if (
              !(threadKey in stored.byThreadKey) &&
              !(threadKey in stored.threadPanelVisibilityByThreadKey) &&
              !(threadKey in observations)
            ) {
              return stored;
            }
            const { [threadKey]: _removed, ...byThreadKey } = stored.byThreadKey;
            const { [threadKey]: _visibility, ...threadPanelVisibilityByThreadKey } =
              stored.threadPanelVisibilityByThreadKey;
            const { [threadKey]: _observation, ...terminalObservationsByThreadKey } = observations;
            return persistedPanelState(
              byThreadKey,
              threadPanelVisibilityByThreadKey,
              terminalObservationsByThreadKey,
            );
          },
          { keys: [threadKey] },
        );
      },
    }),
    {
      name: RIGHT_PANEL_STORAGE_KEY,
      version: RIGHT_PANEL_STORAGE_VERSION,
      storage: rightPanelPersistence.storage,
      partialize: partializeRightPanelState,
      migrate: migratePersistedRightPanelState,
      merge: (persistedState, currentState) => {
        if (!persistedState) return currentState;
        const normalized = migratePersistedRightPanelState(persistedState);
        return {
          ...currentState,
          byThreadKey: normalized.byThreadKey,
          threadPanelVisibilityByThreadKey: normalized.threadPanelVisibilityByThreadKey,
          terminalObservationsByThreadKey: normalized.terminalObservationsByThreadKey ?? {},
        };
      },
      onRehydrateStorage: () => (state) => {
        for (const thread of Object.values(state?.byThreadKey ?? {})) {
          for (const surface of thread.surfaces) {
            if (surface.kind === "file") {
              lastFileRevealRequestId = Math.max(lastFileRevealRequestId, surface.revealRequestId);
            }
          }
        }
      },
    },
  ),
);

rightPanelPersistence.connect({
  getCurrentPersistedState: () => partializeRightPanelState(useRightPanelStore.getState()),
  applyExternalState: (nextPersisted) => {
    useRightPanelStore.setState((current) => {
      const nextByThreadKey: Record<string, ThreadRightPanelState> = {};
      for (const [threadKey, currentThread] of Object.entries(current.byThreadKey)) {
        if (isPullRequestsPanelKey(threadKey)) {
          nextByThreadKey[threadKey] = currentThread;
        }
      }
      const allKeys = new Set([
        ...Object.keys(current.byThreadKey),
        ...Object.keys(nextPersisted.byThreadKey),
      ]);
      for (const threadKey of allKeys) {
        if (isPullRequestsPanelKey(threadKey)) continue;
        const currentThread = current.byThreadKey[threadKey];
        const nextThread = nextPersisted.byThreadKey[threadKey];
        const currentSanitized = currentThread
          ? sanitizePersistedThreadState(currentThread, true)
          : null;
        if (currentThread && jsonValuesEqual(currentSanitized ?? undefined, nextThread)) {
          nextByThreadKey[threadKey] = currentThread;
          continue;
        }
        const localPrivateSurfaces =
          currentThread?.surfaces.filter(
            (surface) =>
              surface.kind === "preview" && surface.resourceId !== null && surface.private === true,
          ) ?? [];
        if (nextThread === undefined) {
          if (localPrivateSurfaces.length > 0 && currentThread) {
            const activePrivate = localPrivateSurfaces.some(
              (surface) => surface.id === currentThread.activeSurfaceId,
            );
            nextByThreadKey[threadKey] = {
              isOpen: currentThread.isOpen && localPrivateSurfaces.length > 0,
              surfaces: localPrivateSurfaces,
              activeSurfaceId: activePrivate
                ? currentThread.activeSurfaceId
                : (localPrivateSurfaces[0]?.id ?? null),
            };
          }
          continue;
        }
        if (localPrivateSurfaces.length === 0) {
          nextByThreadKey[threadKey] = nextThread;
          continue;
        }
        const surfaces = [...nextThread.surfaces, ...localPrivateSurfaces];
        nextByThreadKey[threadKey] = {
          ...nextThread,
          surfaces,
          activeSurfaceId:
            currentThread &&
            localPrivateSurfaces.some((surface) => surface.id === currentThread.activeSurfaceId)
              ? currentThread.activeSurfaceId
              : nextThread.activeSurfaceId,
        };
      }

      const nextVisibility: Record<string, ThreadPanelVisibility> = {};
      for (const threadKey of new Set([
        ...Object.keys(current.threadPanelVisibilityByThreadKey),
        ...Object.keys(nextPersisted.threadPanelVisibilityByThreadKey),
      ])) {
        const currentVis = current.threadPanelVisibilityByThreadKey[threadKey];
        const inlineOpen =
          nextPersisted.threadPanelVisibilityByThreadKey[threadKey]?.inlineOpen !== false;
        // Only a close crosses windows. Where the card floats is this window's own state.
        if (!inlineOpen) {
          nextVisibility[threadKey] =
            currentVis?.inlineOpen === false
              ? currentVis
              : { inlineOpen: false, popoverOpen: false };
        } else if (currentVis?.popoverOpen || currentVis?.besidePanel) {
          nextVisibility[threadKey] = besideRightPanel(
            currentVis.inlineOpen ? currentVis : { ...currentVis, inlineOpen: true },
            current.byThreadKey[threadKey],
            nextByThreadKey[threadKey],
          );
        }
      }

      return {
        byThreadKey: nextByThreadKey,
        threadPanelVisibilityByThreadKey: nextVisibility,
        terminalObservationsByThreadKey: {
          ...Object.fromEntries(
            Object.entries(current.terminalObservationsByThreadKey).filter(
              ([, observation]) => typeof observation.snapshotId === "symbol",
            ),
          ),
          ...nextPersisted.terminalObservationsByThreadKey,
        },
      };
    });
  },
});

function stripEnvironmentFromByThreadKey(
  byThreadKey: Record<string, ThreadRightPanelState>,
  environmentId: EnvironmentId,
): Record<string, ThreadRightPanelState> {
  const next: Record<string, ThreadRightPanelState> = {};
  for (const [threadKey, threadState] of Object.entries(byThreadKey)) {
    if (parseScopedThreadKey(threadKey)?.environmentId === environmentId) continue;
    const surfaces = threadState.surfaces.filter((surface) =>
      surface.kind === "linked-thread"
        ? surface.viaEnvironmentId !== environmentId
        : (surface.kind !== "pull-request" && surface.kind !== "issue") ||
          surface.environmentId !== environmentId,
    );
    if (surfaces.length === threadState.surfaces.length) {
      next[threadKey] = threadState;
      continue;
    }
    const activeStillExists = surfaces.some(
      (surface) => surface.id === threadState.activeSurfaceId,
    );
    const isOpen = surfaces.length > 0 && threadState.isOpen;
    const activeSurfaceId = activeStillExists
      ? threadState.activeSurfaceId
      : (surfaces[0]?.id ?? null);
    if (
      !isOpen &&
      activeSurfaceId === null &&
      surfaces.length === 0 &&
      !threadState.dismissedDeviceSurfaceIds?.length &&
      threadState.proactiveDiffTurnId === undefined &&
      threadState.proactiveSubagentsKey === undefined &&
      threadState.designOpenRequestId === undefined
    ) {
      continue;
    }
    next[threadKey] = {
      ...threadState,
      isOpen,
      surfaces,
      activeSurfaceId,
    };
  }
  return next;
}

function stripEnvironmentFromRecord<V>(
  record: Record<string, V>,
  environmentId: EnvironmentId,
): Record<string, V> {
  return Object.fromEntries(
    Object.entries(record).filter(
      ([threadKey]) => parseScopedThreadKey(threadKey)?.environmentId !== environmentId,
    ),
  );
}

export function clearRightPanelEnvironment(environmentId: EnvironmentId): void {
  for (const [guestKey, host] of panelHosts) {
    if (
      host.environmentId === environmentId ||
      parseScopedThreadKey(guestKey)?.environmentId === environmentId
    ) {
      panelHosts.delete(guestKey);
    }
  }
  useRightPanelStore.setState((state) => ({
    byThreadKey: stripEnvironmentFromByThreadKey(state.byThreadKey, environmentId),
    pendingMaximizeThreadKey:
      state.pendingMaximizeThreadKey !== null &&
      parseScopedThreadKey(state.pendingMaximizeThreadKey)?.environmentId === environmentId
        ? null
        : state.pendingMaximizeThreadKey,
    threadPanelVisibilityByThreadKey: stripEnvironmentFromRecord(
      state.threadPanelVisibilityByThreadKey,
      environmentId,
    ),
    userActionRevisionByThreadKey: stripEnvironmentFromRecord(
      state.userActionRevisionByThreadKey,
      environmentId,
    ),
    closeRevisionByThreadKey: stripEnvironmentFromRecord(
      state.closeRevisionByThreadKey,
      environmentId,
    ),
    terminalObservationsByThreadKey: stripEnvironmentFromRecord(
      state.terminalObservationsByThreadKey,
      environmentId,
    ),
  }));
  rightPanelPersistence.pruneStored(
    (stored) =>
      persistedPanelState(
        stripEnvironmentFromByThreadKey(stored.byThreadKey, environmentId),
        stripEnvironmentFromRecord(stored.threadPanelVisibilityByThreadKey, environmentId),
        stripEnvironmentFromRecord(stored.terminalObservationsByThreadKey ?? {}, environmentId),
      ),
    { environmentIds: [environmentId] },
  );
}

useRightPanelStore.subscribe((next, previous) => {
  if (next.closeRevisionByThreadKey === previous.closeRevisionByThreadKey) return;
  for (const [threadKey, revision] of Object.entries(next.closeRevisionByThreadKey)) {
    if (revision === previous.closeRevisionByThreadKey[threadKey]) continue;
    const threadRef = parseScopedThreadKey(threadKey);
    if (!threadRef) continue;
    const before = previous.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
    const after = next.byThreadKey[threadKey] ?? EMPTY_THREAD_STATE;
    const removed = before.surfaces.filter(
      (surface) => !after.surfaces.some((entry) => entry.id === surface.id),
    );
    const closedInOrder = [
      ...removed.filter((surface) => surface.id !== before.activeSurfaceId),
      ...removed.filter((surface) => surface.id === before.activeSurfaceId),
    ];
    for (const surface of closedInOrder.map(withoutReveal)) {
      if (
        surface.kind === "terminal" ||
        (surface.kind === "preview" && surface.resourceId !== null)
      )
        continue;
      useClosedViewStore.getState().remember({ kind: "panel-tab", threadRef, surface });
    }
  }
});

function isConversationSurface(surface: RightPanelSurface) {
  return surface.kind === "thread" || surface.kind === "linked-thread";
}

/**
 * A panel as a thread pop-out shows it: without the tabs that hold another conversation. A
 * pop-out has one conversation, and the stored tabs wait for the thread to return.
 */
export function withoutConversationSurfaces(state: ThreadRightPanelState): ThreadRightPanelState {
  const surfaces = state.surfaces.filter((surface) => !isConversationSurface(surface));
  if (surfaces.length === state.surfaces.length) return state;
  if (
    state.activeSurfaceId === null ||
    surfaces.some((surface) => surface.id === state.activeSurfaceId)
  ) {
    return { ...state, surfaces };
  }
  const fallback = surfaces[0];
  return fallback ? { ...state, surfaces, activeSurfaceId: fallback.id } : EMPTY_THREAD_STATE;
}

export function selectThreadRightPanelState(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): ThreadRightPanelState {
  if (!ref) return EMPTY_THREAD_STATE;
  return byThreadKey[scopedThreadKey(ref)] ?? EMPTY_THREAD_STATE;
}

export function isRightPanelOpen(ref: ScopedThreadRef | null): boolean {
  return selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).isOpen;
}

function selectThreadPanelVisibility(
  byThreadKey: Record<string, ThreadPanelVisibility>,
  ref: ScopedThreadRef | null | undefined,
): ThreadPanelVisibility {
  if (!ref) return DEFAULT_THREAD_PANEL_VISIBILITY;
  return byThreadKey[scopedThreadKey(ref)] ?? DEFAULT_THREAD_PANEL_VISIBILITY;
}

export function selectThreadPanelOpen(
  state: RightPanelStoreData,
  ref: ScopedThreadRef | null | undefined,
  presentation: ThreadPanelPresentation,
): boolean {
  const visibility = selectThreadPanelVisibility(state.threadPanelVisibilityByThreadKey, ref);
  if (selectThreadRightPanelState(state.byThreadKey, ref).isOpen) {
    return visibility.besidePanel === true;
  }
  return presentation === "inline" ? visibility.inlineOpen : visibility.popoverOpen;
}

export function selectActiveRightPanel(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelKind | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (!state.isOpen) return null;
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId)?.kind ?? null;
}

export function selectActiveRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  if (!state.isOpen) return null;
  return selectSelectedRightPanelSurface(byThreadKey, ref);
}

export function selectSelectedRightPanelSurface(
  byThreadKey: Record<string, ThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
): RightPanelSurface | null {
  const state = selectThreadRightPanelState(byThreadKey, ref);
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId) ?? null;
}
