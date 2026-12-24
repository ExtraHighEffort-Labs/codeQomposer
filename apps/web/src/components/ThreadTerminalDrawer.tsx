import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { contextMenuSourceOf } from "../contextMenuSource";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { msg, useGT, useMessages, mSource, type M } from "gt-react";
import {
  isAtomCommandInterrupted,
  executeAtomQuery,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  readTerminalOutputUpdate,
  type TerminalOutputCursor,
  type TerminalOutputUpdate,
  type TerminalSessionState,
} from "@t3tools/client-runtime/state/terminal";
import { TerminalWorkbench, type TerminalPort } from "./terminal/TerminalWorkbench";
import {
  AuthPreviewOperateScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  TerminalProcessChangedError,
  type TerminalWriteInput,
  type ContextMenuItem,
  type ProviderInstanceId,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { getTerminalLabel } from "@t3tools/shared/terminalLabelsCopy";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { readTextFromClipboard, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { type TerminalContextSelection } from "~/lib/terminalContext";
import {
  GhosttyTerminalSurface,
  type GhosttyTerminalSurfaceOptions,
  type TerminalFindMatch,
} from "@t3tools/terminal-ghostty/surface";
import { webGhosttyHost } from "~/terminal/ghostty/host";
import { formatThreadFindCount } from "./chat/threadFind";
import { FindBar } from "./FindBar";
import { type GhosttyColor, type GhosttyTheme } from "@t3tools/terminal-ghostty/core";
import { useOpenInPreferredEditor } from "../editorPreferences";
import { isTerminalUrl, resolveTerminalLinkTarget } from "@t3tools/terminal-ghostty/links";
import {
  isDiffToggleShortcut,
  isTerminalClearShortcut,
  isTerminalFindShortcut,
  isTerminalNewShortcut,
  isTerminalCycleShortcut,
  isTerminalSplitShortcut,
  isTerminalSplitVerticalShortcut,
  isTerminalToggleShortcut,
  isThreadNavigationShortcut,
  terminalDeleteShortcutData,
  terminalNavigationShortcutData,
} from "../keybindings";
import {
  DEFAULT_THREAD_TERMINAL_HEIGHT,
  MAX_TERMINALS_PER_GROUP,
  type ThreadTerminalGroup,
} from "../types";
import { readLocalApi } from "~/localApi";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { confirmTerminalClose } from "~/lib/terminalCloseConfirm";
import { useClientSettings } from "../hooks/useSettings";
import { getFileMetadataQueryAtom } from "../hooks/useFileMetadata";
import { FileMetadataThreadContext } from "../hooks/FileMetadataThreadProvider";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { attachedTerminalSessionAtom } from "../state/terminalSessions";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { previewEnvironment } from "../state/preview";
import { readEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import { useEnvironmentScope } from "../state/session";
import { openTerminalLinkInPreview } from "./preview/openTerminalLinkInPreview";
import { useOpenInSystemBrowser } from "../browser/useOpenInSystemBrowser";
import {
  recheckInterruptedTerminalInput,
  terminalInputWriter,
  terminalInputWriterKey,
  isLegacyPlainWriteAbort,
} from "./terminal/terminalInputWriter";
import { useAtomCommand } from "../state/use-atom-command";
import { preventTerminalCloseShortcut } from "../lib/terminalCloseShortcut";
import { observeResize } from "../lib/observeResize";
import { threadShortcutContext } from "./Sidebar.logic";
import {
  consumePendingTerminalFocus,
  focusTerminal,
  focusTerminalViewport,
  registerTerminalFocusTarget,
} from "../lib/terminalFocus";
import {
  resolveTerminalFontPreference,
  resolveTerminalFontSizePreference,
  TYPOGRAPHY_ADVANCED_STORAGE_KEY,
} from "../appearanceFonts";
import { isPressMove } from "~/lib/pressPointer";

const MIN_DRAWER_HEIGHT = 180;
const MAX_DRAWER_HEIGHT_RATIO = 0.75;

interface DrawerLayout {
  viewportHeight: number;
  chatColumnHeight?: number;
  headerHeight?: number;
  composerHeight?: number;
}

function resolveTerminalDrawerMaxHeight(input: DrawerLayout): number {
  const windowCap = Math.max(
    MIN_DRAWER_HEIGHT,
    Math.floor(input.viewportHeight * MAX_DRAWER_HEIGHT_RATIO),
  );
  if (input.chatColumnHeight === undefined) return windowCap;
  // The composer overlays the timeline, so flex layout cannot reserve its
  // height; without this cap a tall drawer pushes it into the header.
  return Math.min(
    windowCap,
    Math.max(0, input.chatColumnHeight - (input.headerHeight ?? 0) - (input.composerHeight ?? 0)),
  );
}

const DRAG_HEIGHT_PROPERTY = "--terminal-drawer-drag-height";

function clampDrawerHeight(height: number, maxHeight: number): number {
  const safeHeight = Number.isFinite(height) ? height : DEFAULT_THREAD_TERMINAL_HEIGHT;
  return Math.min(Math.max(Math.round(safeHeight), MIN_DRAWER_HEIGHT), maxHeight);
}

function chatColumnOf(drawer: HTMLElement | null): HTMLElement | null {
  return drawer?.closest<HTMLElement>("[data-chat-column]") ?? null;
}

function readDrawerLayout(column: HTMLElement | null): Omit<DrawerLayout, "composerHeight"> {
  // The drawer's own window: a thread pop-out has its own height.
  const view = column?.ownerDocument.defaultView ?? (typeof window === "undefined" ? null : window);
  const viewportHeight = view?.innerHeight ?? 0;
  if (!column) return { viewportHeight };
  return {
    viewportHeight,
    chatColumnHeight: column.clientHeight,
    headerHeight: column.querySelector<HTMLElement>("[data-chat-header]")?.offsetHeight ?? 0,
  };
}

function writeSystemMessage(
  terminal: Pick<GhosttyTerminalSurface, "write">,
  message: string,
): void {
  terminal.write(`\r\n[terminal] ${message}\r\n`);
}

export function writeTerminalOutputUpdate(
  terminal: Pick<GhosttyTerminalSurface, "resetAndWrite" | "write">,
  update: TerminalOutputUpdate,
): void {
  if (update.type === "reset") {
    terminal.resetAndWrite(update.data);
  } else if (update.type === "append") {
    terminal.write(update.data);
  }
}

// Full-screen apps such as vim read their own modified arrows; shell motions would break them.
export function terminalPromptNavigationData(
  terminal: Pick<GhosttyTerminalSurface, "isAlternateScreen">,
  event: KeyboardEvent,
  platform?: string,
): string | null {
  return terminal.isAlternateScreen() ? null : terminalNavigationShortcutData(event, platform);
}

// Avoid formatting unbounded scrollback selections on every output update.
const MAX_COMPARED_SELECTION_CELLS = 3_000;

export function synchronizeTerminalOutput(
  terminal: Pick<
    GhosttyTerminalSurface,
    "resetAndWrite" | "write" | "getSelection" | "getSelectionCellCount" | "clearSelection"
  >,
  session: Pick<TerminalSessionState, "output" | "version">,
  cursor: TerminalOutputCursor,
): TerminalOutputCursor {
  if (session.version === 0) return cursor;
  const update = readTerminalOutputUpdate(session.output, cursor);
  if (update.type === "none") return update.cursor;
  const cells = terminal.getSelectionCellCount();
  const compared = cells <= MAX_COMPARED_SELECTION_CELLS;
  const selection = cells > 0 && compared ? terminal.getSelection() : "";
  writeTerminalOutputUpdate(terminal, update);
  if (!compared || (cells > 0 && terminal.getSelection() !== selection)) {
    terminal.clearSelection({ source: "output" });
  }
  return update.cursor;
}

/** Writes what changed between two session notifications: new output, then the error, again after a reset. */
export function synchronizeTerminalSession(
  terminal: Parameters<typeof synchronizeTerminalOutput>[0],
  previous: Pick<TerminalSessionState, "output" | "version" | "error">,
  session: Pick<TerminalSessionState, "output" | "version" | "error">,
  cursor: TerminalOutputCursor,
  resolve: M = mSource,
): TerminalOutputCursor {
  const nextCursor =
    session.version === previous.version && session.output === previous.output
      ? cursor
      : synchronizeTerminalOutput(terminal, session, cursor);
  // An attach failure can change only the error, keeping the last buffer.
  if (
    session.error !== null &&
    (session.error !== previous.error ||
      nextCursor.generation !== cursor.generation ||
      nextCursor.resetVersion !== cursor.resetVersion)
  ) {
    writeSystemMessage(terminal, resolve(session.error));
  }
  return nextCursor;
}

function parseTerminalColor(value: string, fallback: GhosttyColor): GhosttyColor {
  if (typeof document === "undefined") return fallback;

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return fallback;

  context.clearRect(0, 0, 1, 1);
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
  if (alpha === 0) return fallback;

  return {
    r: red ?? fallback.r,
    g: green ?? fallback.g,
    b: blue ?? fallback.b,
  };
}

function hexToGhosttyColor(hex: string): GhosttyColor {
  const value = Number.parseInt(hex.slice(1), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

const TERMINAL_PALETTES = {
  light: [
    "#000000",
    "#cd3131",
    "#107c10",
    "#949800",
    "#0451a5",
    "#bc05bc",
    "#0598bc",
    "#555555",
    "#666666",
    "#cd3131",
    "#14ce14",
    "#b5ba00",
    "#0451a5",
    "#bc05bc",
    "#0598bc",
    "#a5a5a5",
  ].map(hexToGhosttyColor),
  dark: [
    "#000000",
    "#cd3131",
    "#0dbc79",
    "#e5e510",
    "#2472c8",
    "#bc3fbc",
    "#11a8cd",
    "#e5e5e5",
    "#666666",
    "#f14c4c",
    "#23d18b",
    "#f5f543",
    "#3b8eea",
    "#d670d6",
    "#29b8db",
    "#e5e5e5",
  ].map(hexToGhosttyColor),
};

// Read visibility when WASM finishes loading, not when setup starts.
function withLiveVisibility(
  visibleRef: { readonly current: boolean },
  options: Omit<GhosttyTerminalSurfaceOptions, "visible">,
): GhosttyTerminalSurfaceOptions {
  return {
    ...options,
    get visible() {
      return visibleRef.current;
    },
  };
}

function runtimeEnvSignature(runtimeEnv: Record<string, string> | undefined): string {
  if (!runtimeEnv) return "";
  return JSON.stringify(
    Object.entries(runtimeEnv)
      .filter(([key, value]) => key.length > 0 && typeof value === "string")
      .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey)),
  );
}

function normalizeComputedColor(value: string | null | undefined, fallback: string): string {
  const normalizedValue = value?.trim().toLowerCase();
  if (
    !normalizedValue ||
    normalizedValue === "transparent" ||
    normalizedValue === "rgba(0, 0, 0, 0)" ||
    normalizedValue === "rgba(0 0 0 / 0)"
  ) {
    return fallback;
  }
  return value ?? fallback;
}

function readThemeColor(styles: CSSStyleDeclaration, variable: string, fallback: string): string {
  return normalizeComputedColor(styles.getPropertyValue(variable), fallback);
}

function terminalFontOptions(family: string, size: number): { family?: string; size: number } {
  const trimmed = family.trim();
  return trimmed.length > 0 ? { family: trimmed, size } : { size };
}

export function terminalThemeFromApp(mountElement?: HTMLElement | null): GhosttyTheme {
  const drawerSurface =
    mountElement?.closest("[data-thread-terminal-drawer]") ??
    document.querySelector("[data-thread-terminal-drawer]") ??
    document.body;
  const drawerStyles = getComputedStyle(drawerSurface);
  const themeStyles = mountElement ? getComputedStyle(mountElement) : drawerStyles;
  const colorScheme = themeStyles.colorScheme;
  const isDark =
    colorScheme === "dark"
      ? true
      : colorScheme === "light"
        ? false
        : document.documentElement.classList.contains("dark");
  const fallbackBackground = isDark ? "rgb(14, 18, 24)" : "rgb(255, 255, 255)";
  const fallbackForeground = isDark ? "rgb(237, 241, 247)" : "rgb(28, 33, 41)";
  const bodyStyles = getComputedStyle(document.body);
  const rootThemeStyles = getComputedStyle(document.documentElement);
  const background = normalizeComputedColor(
    drawerStyles.backgroundColor,
    normalizeComputedColor(bodyStyles.backgroundColor, fallbackBackground),
  );
  const foreground = normalizeComputedColor(
    drawerStyles.color,
    normalizeComputedColor(bodyStyles.color, fallbackForeground),
  );
  const terminalBackground = readThemeColor(
    themeStyles,
    "--terminal-background",
    readThemeColor(rootThemeStyles, "--terminal-background", background),
  );
  const terminalForeground = readThemeColor(
    themeStyles,
    "--terminal-foreground",
    readThemeColor(rootThemeStyles, "--terminal-foreground", foreground),
  );
  const terminalCursor = readThemeColor(
    themeStyles,
    "--terminal-cursor",
    isDark ? "rgb(180, 203, 255)" : "rgb(38, 56, 78)",
  );
  const terminalSelection = readThemeColor(
    themeStyles,
    "--terminal-selection-background",
    isDark ? "rgba(180, 203, 255, 0.25)" : "rgba(37, 63, 99, 0.2)",
  );
  return {
    background: parseTerminalColor(
      terminalBackground,
      isDark ? { r: 14, g: 18, b: 24 } : { r: 255, g: 255, b: 255 },
    ),
    foreground: parseTerminalColor(
      terminalForeground,
      isDark ? { r: 237, g: 241, b: 247 } : { r: 28, g: 33, b: 41 },
    ),
    cursor: parseTerminalColor(
      terminalCursor,
      isDark ? { r: 180, g: 203, b: 255 } : { r: 38, g: 56, b: 78 },
    ),
    palette: TERMINAL_PALETTES[isDark ? "dark" : "light"],
    selectionBackground: terminalSelection,
  };
}

/** Rows of a selection that hold text, from `rowsText` (one line per row): blank rows dragged over add only newlines. */
export function terminalSelectionLineRange(
  startRow: number,
  rowsText: string,
): {
  lineStart: number;
  lineEnd: number;
} {
  const lines = rowsText.replace(/\r\n/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.length > 0);
  const last = lines.findLastIndex((line) => line.length > 0);
  return {
    lineStart: startRow + 1 + Math.max(0, first),
    lineEnd: startRow + 1 + Math.max(0, last),
  };
}

export type TerminalContextMenuAction =
  | "add-to-chat"
  | "copy"
  | "paste"
  | "select-all"
  | "scroll-to-bottom";

function terminalSelectionMenuItems(
  m: M,
  options?: {
    canAddToChat?: boolean;
  },
): ContextMenuItem<"add-to-chat" | "copy">[] {
  return [
    ...(options?.canAddToChat === false
      ? []
      : ([
          { id: "add-to-chat", label: m(msg("Add to chat")) },
        ] satisfies ContextMenuItem<"add-to-chat">[])),
    { id: "copy", label: m(msg("Copy")) },
  ];
}

function terminalContextMenuItems(
  m: M,
  options: {
    hasSelection: boolean;
    canAddToChat?: boolean;
    readOnly?: boolean;
  },
): ContextMenuItem<TerminalContextMenuAction>[] {
  const { hasSelection, canAddToChat = true } = options;
  return [
    ...terminalSelectionMenuItems(m, { canAddToChat }).map((item) => ({
      ...item,
      disabled: !hasSelection,
    })),
    { id: "paste", label: m(msg("Paste")), ...(options.readOnly ? { disabled: true } : {}) },
    { id: "select-all", label: m(msg({ context: "select all terminal text" })`Select all`) },
    { id: "scroll-to-bottom", label: m(msg("Jump to latest")) },
  ];
}

const isTerminalProcessChanged = Schema.is(TerminalProcessChangedError);

/**
 * A writable session's attachment identity. A new one is a fresh PTY or
 * reconnect/re-attach that has not seen the surface's grid yet.
 */
function writableSessionGeneration(
  session: Pick<TerminalSessionState, "version" | "status" | "output" | "attachGeneration">,
  canOperate: boolean,
): string | null {
  return canOperate && session.version > 0 && session.status === "running"
    ? `${session.output.generation}:${session.attachGeneration}`
    : null;
}

export function isEndedTerminalSession(
  session: Pick<TerminalSessionState, "version" | "status">,
): boolean {
  return session.version > 0 && (session.status === "closed" || session.status === "exited");
}

export function shouldHandleTerminalExit(
  current: TerminalSessionState["status"],
  synchronized: TerminalSessionState["status"] | null,
  alreadyHandled: boolean,
  version: number,
): boolean {
  return (
    version > 0 &&
    (current === "closed" || current === "exited") &&
    current !== synchronized &&
    !alreadyHandled
  );
}

interface TerminalViewportProps {
  ports?: RefObject<Map<string, TerminalPort>>;
  advancedTypography: boolean;
  threadRef: ScopedThreadRef;
  threadId: ThreadId;
  terminalId: string;
  terminalLabel: string;
  cwd: string;
  worktreePath?: string | null;
  runtimeEnv?: Record<string, string>;
  providerInstanceId?: ProviderInstanceId;
  onSessionExited: () => void;
  onAddTerminalContext?: (selection: TerminalContextSelection) => void;
  /** Focuses the viewport when it mounts; otherwise focus arrives through `focusTerminal`. */
  autoFocus?: boolean;
  visible: boolean;
  keybindings: ResolvedKeybindingsConfig;
}

interface TerminalLaunchLocation {
  readonly cwd: string;
  readonly worktreePath?: string | null;
  readonly runtimeEnv?: Record<string, string>;
}

export function TerminalViewport(props: TerminalViewportProps) {
  const sessionKey = JSON.stringify([
    props.threadRef.environmentId,
    props.threadId,
    props.terminalId,
    props.cwd,
    props.worktreePath ?? null,
    runtimeEnvSignature(props.runtimeEnv),
  ]);
  return <TerminalSessionViewport key={sessionKey} {...props} />;
}

function TerminalSessionViewport({
  advancedTypography,
  threadRef,
  threadId,
  terminalId,
  terminalLabel,
  cwd,
  worktreePath,
  runtimeEnv,
  providerInstanceId,
  onSessionExited,
  onAddTerminalContext,
  autoFocus = false,
  ports,
  visible,
  keybindings,
}: TerminalViewportProps) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const containerRef = useRef<HTMLDivElement>(null);
  const autoFocusedRef = useRef(false);
  const terminalRef = useRef<GhosttyTerminalSurface | null>(null);
  const visibleRef = useRef(visible);
  const environmentId = threadRef.environmentId;
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const hasTerminalWriteAccess = useEffectEvent(() =>
    readEnvironmentScope(environmentId, AuthTerminalOperateScope),
  );
  const canOpenHostEditor = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canReadFilesystem = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  // The hovered candidate's readings, longest first.
  const [hoveredLink, setHoveredLink] = useState<ReadonlyArray<string> | null>(null);
  const gt = useGT();
  const [find, setFind] = useState<{
    readonly open: boolean;
    readonly focusId: number;
    readonly query: string;
    readonly matches: readonly TerminalFindMatch[];
    readonly active: number;
  }>({ open: false, focusId: 0, query: "", matches: [], active: -1 });
  const showFind = () =>
    setFind((current) => ({ ...current, open: true, focusId: current.focusId + 1 }));
  const openFind = useEffectEvent(showFind);
  const metadataThreadRef = useContext(FileMetadataThreadContext);
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const hostname = useAtomValue(configAtom, (config) => config?.hostname);
  const homeDirectory = useAtomValue(configAtom, (config) => config?.homeDirectory);
  const availableEditors = useAtomValue(configAtom, (config) => config?.availableEditors);
  const readHostname = useEffectEvent(() => hostname);
  const readHomeDirectory = useEffectEvent(() => homeDirectory);
  const linkMetadataQueries = (hoveredLink ?? []).map((text) =>
    canOpenHostEditor && canReadFilesystem
      ? getFileMetadataQueryAtom(
          environmentId,
          resolveTerminalLinkTarget(text, cwd, hostname, homeDirectory),
          cwd,
          metadataThreadRef,
        )
      : null,
  );
  const canActivateTerminalLink = useEffectEvent((text: string) => {
    if (isTerminalUrl(text)) return true;
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
    const exists = (query: (typeof linkMetadataQueries)[number] | undefined) => {
      const metadata = query ? AsyncResult.getOrElse(appAtomRegistry.get(query), () => null) : null;
      return metadata?.kind === "file" || metadata?.kind === "directory";
    };
    const index = hoveredLink?.indexOf(text) ?? -1;
    // A shorter reading stands in only once every longer one is known to be no file.
    return (
      index !== -1 &&
      linkMetadataQueries
        .slice(0, index)
        .every(
          (query) =>
            (!query || AsyncResult.isSuccess(appAtomRegistry.get(query))) && !exists(query),
        ) &&
      exists(linkMetadataQueries[index])
    );
  });
  const validateTerminalLink = useEffectEvent(async (text: string) => {
    if (isTerminalUrl(text)) return true;
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
    )
      return false;
    const query = getFileMetadataQueryAtom(
      environmentId,
      resolveTerminalLinkTarget(text, cwd, hostname, homeDirectory),
      cwd,
      metadataThreadRef,
    );
    if (!query) return false;
    const result = await executeAtomQuery(appAtomRegistry, query, { reportFailure: false });
    return (
      result._tag === "Success" &&
      (result.value?.kind === "file" || result.value?.kind === "directory")
    );
  });
  const openInPreferredEditor = useOpenInPreferredEditor(
    environmentId,
    availableEditors ?? [],
    worktreePath ?? cwd,
  );
  const openTerminalPath = useEffectEvent((target: string) => openInPreferredEditor(target));
  const openPreview = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const runTerminalWrite = useAtomCommand(terminalEnvironment.write, {
    reportFailure: false,
  });
  // Recovery keeps the original registry-bound command after this viewport unmounts.
  const retainedTerminalWrite = useRef(runTerminalWrite);
  const runTerminalResize = useAtomCommand(terminalEnvironment.resize, {
    reportFailure: false,
  });
  const hasHandledExitRef = useRef(false);
  const selectionActionRequestIdRef = useRef(0);
  const readKeybindings = useEffectEvent(() => keybindings);
  const readThreadShortcutContext = useEffectEvent(() => threadShortcutContext(threadRef));
  const handleSessionExited = useEffectEvent(() => {
    if (hasTerminalWriteAccess()) onSessionExited();
  });
  const handleAddTerminalContext = useEffectEvent((selection: TerminalContextSelection) => {
    onAddTerminalContext?.(selection);
  });
  const canAddSelectionToChat = useEffectEvent(() => onAddTerminalContext !== undefined);
  const readTerminalLabel = useEffectEvent(() => terminalLabel);
  const terminalFontFamily = useClientSettings((settings) =>
    resolveTerminalFontPreference({
      advanced: advancedTypography,
      code: settings.fontFamilyCode,
      terminal: settings.fontFamilyTerminal,
    }),
  );
  const terminalFontSize = useClientSettings((settings) =>
    resolveTerminalFontSizePreference({
      advanced: advancedTypography,
      code: settings.fontSizeCode,
      terminal: settings.fontSizeTerminal,
    }),
  );
  const terminalFontRef = useRef({ family: terminalFontFamily, size: terminalFontSize });
  // Keyed by the launch (see TerminalViewport), so the atom is fixed for this surface.
  const terminalSessionAtom = attachedTerminalSessionAtom(environmentId, {
    threadId,
    terminalId,
    cwd,
    ...(worktreePath !== undefined ? { worktreePath } : {}),
    ...(runtimeEnv ? { env: runtimeEnv } : {}),
    ...(providerInstanceId ? { providerInstanceId } : {}),
  });
  // Attaching starts with the viewport, while the WASM surface is still loading;
  // the surface reads the session itself, so output chunks never re-render here.
  useAtomMount(terminalSessionAtom);
  const readTerminalSession = useEffectEvent(() => appAtomRegistry.get(terminalSessionAtom));
  const subscribeTerminalSession = useEffectEvent(
    (listener: (session: TerminalSessionState) => void) =>
      appAtomRegistry.subscribe(terminalSessionAtom, listener),
  );
  // The surface reports a resent grid like any other, so the next report is the retry.
  const resizeRetryGenerationRef = useRef<string | null>(null);
  const resizeTerminal = useEffectEvent(async (cols: number, rows: number) => {
    const generation = writableSessionGeneration(readTerminalSession(), hasTerminalWriteAccess());
    const retry = generation !== null && generation === resizeRetryGenerationRef.current;
    resizeRetryGenerationRef.current = null;
    if (generation === null) return;
    const result = await runTerminalResize({
      environmentId,
      input: { threadId, terminalId, cols, rows },
    });
    // Resend the current grid, not this one: a newer resize may already be queued behind it.
    if (!retry && result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      resizeRetryGenerationRef.current = generation;
      terminalRef.current?.resendSize();
    }
  });
  const outputCursorRef = useRef<TerminalOutputCursor>(INITIAL_TERMINAL_OUTPUT_CURSOR);
  // Null until a surface sees its first session, so one already closed while loading still closes.
  const synchronizedStatusRef = useRef<TerminalSessionState["status"] | null>(null);
  const synchronizeTerminalStatus = useEffectEvent(
    (terminal: GhosttyTerminalSurface, status: TerminalSessionState["status"], version: number) => {
      const synchronized = synchronizedStatusRef.current;
      if (version > 0 && status === "running") {
        hasHandledExitRef.current = false;
      } else if (
        shouldHandleTerminalExit(status, synchronized, hasHandledExitRef.current, version)
      ) {
        hasHandledExitRef.current = true;
        writeSystemMessage(
          terminal,
          status === "closed" ? m(msg("Terminal closed")) : m(msg("Process exited")),
        );
        window.setTimeout(() => {
          if (hasHandledExitRef.current) {
            handleSessionExited();
          }
        }, 0);
      }
      if (version > 0) synchronizedStatusRef.current = status;
    },
  );
  const openInSystemBrowser = useOpenInSystemBrowser(environmentId);
  const openLinkInSystemBrowser = useEffectEvent((url: string) => openInSystemBrowser(url));
  const openLinkInPreview = useEffectEvent(
    (url: string, forceBrowser: boolean, fallbackToBrowser: () => void) =>
      openTerminalLinkInPreview({ url, threadRef, openPreview, fallbackToBrowser, forceBrowser }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sets the terminal input's readOnly from the operate grant and consumes a pending focus request
  useLayoutEffect(() => {
    if (terminalRef.current) terminalRef.current.input.readOnly = !canOperateTerminal;
    if (canOperateTerminal && visibleRef.current)
      consumePendingTerminalFocus(threadRef, terminalId);
  }, [canOperateTerminal, terminalId, threadRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the imperative terminal's hovered link after filesystem metadata or editor permissions change
  useEffect(() => {
    const refresh = () => terminalRef.current?.refreshLinkActivation();
    const unsubscribes = linkMetadataQueries.flatMap((query) =>
      query ? [appAtomRegistry.subscribe(query, refresh, { immediate: true })] : [],
    );
    if (unsubscribes.length === 0) refresh();
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [linkMetadataQueries]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes visibility into the terminal surface before paint and consumes focus requests made while hidden
  useLayoutEffect(() => {
    visibleRef.current = visible;
    terminalRef.current?.setVisible(visible);
    // A request made while this viewport was hidden could not focus it.
    if (visible) consumePendingTerminalFocus(threadRef, terminalId);
  }, [terminalId, threadRef, visible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies font family and size changes to the live Ghostty terminal surface
  useEffect(() => {
    const current = terminalFontRef.current;
    if (current.family === terminalFontFamily && current.size === terminalFontSize) return;
    terminalFontRef.current = { family: terminalFontFamily, size: terminalFontSize };
    void terminalRef.current?.setFont(terminalFontOptions(terminalFontFamily, terminalFontSize));
  }, [terminalFontFamily, terminalFontSize]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- creates the Ghostty terminal in the mount node and subscribes it to the terminal session
  useEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    const localApi = readLocalApi();
    let cancelled = false;
    let teardown: (() => void) | null = null;
    let setupTerminal: GhosttyTerminalSurface | null = null;
    let setupCleanups: Array<() => void> = [];

    const setup = async (): Promise<(() => void) | null> => {
      // Above the surface: it can answer the shell while it is still being created.
      let inputSurface: GhosttyTerminalSurface | null = null;
      const canWriteInput = () => readEnvironmentScope(environmentId, AuthTerminalOperateScope);
      const writeInputChunk = (
        data: string,
        kind?: "binary" | "reply",
        options?: Pick<TerminalWriteInput, "bracketedPaste" | "plainWrite" | "expectedPid">,
      ) =>
        retainedTerminalWrite.current({
          environmentId,
          input: {
            threadId,
            terminalId,
            data,
            ...(kind === undefined ? {} : { [kind]: true }),
            ...options,
          },
        });
      const sendTerminalInput = (
        data: string,
        fallbackError: string,
        kind?: "binary" | "reply",
      ) => {
        // The server rejects input until the shell runs, and each rejection would print an error.
        // Input belongs to the shell and surface it was typed into; a restart the client has seen drops what is left.
        const session = readTerminalSession();
        const generation = writableSessionGeneration(session, hasTerminalWriteAccess());
        const lifecycleVersion = session.lifecycleVersion;
        if (generation === null) return;
        const writeInput = terminalInputWriter(
          terminalInputWriterKey(environmentId, threadId, terminalId),
        );
        let reported = false;
        const report = (message: string) => {
          if (reported || !inputSurface || terminalRef.current !== inputSurface) return;
          reported = true;
          writeSystemMessage(inputSurface, message);
        };
        return writeInput(
          data,
          async (chunk, framing, superseded) => {
            // Checked first: reading the session after the viewport closes would attach it again.
            if (cancelled || terminalRef.current !== inputSurface) return "not-dispatched";
            const currentSession = appAtomRegistry.get(terminalSessionAtom);
            if (
              currentSession.lifecycleVersion !== lifecycleVersion ||
              writableSessionGeneration(currentSession, canWriteInput()) !== generation
            ) {
              return "not-dispatched";
            }
            const expectedPid =
              framing && session.supportsConditionalWrites ? session.pid : undefined;
            if (expectedPid === null) return "not-dispatched";
            const result = await writeInputChunk(chunk, kind, {
              ...(kind ? {} : framing),
              ...(expectedPid === undefined ? {} : { expectedPid }),
            });
            if (result._tag === "Success") return true;
            const error = squashAtomCommandFailure(result);
            if (isTerminalProcessChanged(error)) return "not-dispatched";
            if (cancelled || terminalRef.current !== inputSurface) return false;
            const latestSession = appAtomRegistry.get(terminalSessionAtom);
            const staleSession =
              latestSession.version > 0 &&
              (latestSession.lifecycleVersion !== lifecycleVersion ||
                isEndedTerminalSession(latestSession));
            if (!isAtomCommandInterrupted(result) && !superseded?.() && !staleSession) {
              report(thrownErrorMessage(error, readMessages()) ?? fallbackError);
            }
            return false;
          },
          // The attachment's PID stays with the paste even after the viewport detaches.
          async (bracketed) => {
            if (kind || session.pid === null) return true;
            const attached =
              !cancelled && terminalRef.current === inputSurface
                ? appAtomRegistry.get(terminalSessionAtom)
                : null;
            // An ended shell cannot take a closing bracket.
            if (attached && isEndedTerminalSession(attached)) return true;
            const expectedPid = session.supportsConditionalWrites ? session.pid : undefined;
            const pidGuard = expectedPid === undefined ? {} : { expectedPid };
            if (!bracketed) {
              // A full resync advances lifecycleVersion even when the same PTY still holds the paste.
              if (
                attached &&
                attached.version > 0 &&
                attached.pid !== null &&
                attached.pid !== session.pid
              ) {
                return true;
              }
              const result = await writeInputChunk("", undefined, {
                plainWrite: "abort",
                ...pidGuard,
              });
              if (result._tag === "Success" || isLegacyPlainWriteAbort(result)) return true;
              return isTerminalProcessChanged(squashAtomCommandFailure(result));
            }
            if (!canWriteInput()) return false;
            if (!session.supportsConditionalWrites) {
              if (
                attached &&
                attached.version > 0 &&
                attached.pid !== null &&
                attached.pid !== session.pid
              ) {
                return true;
              }
              const metadata = appAtomRegistry.get(
                terminalEnvironment.metadata({ environmentId, input: null }),
              );
              if (!AsyncResult.isSuccess(metadata)) return false;
              const current = metadata.value.find(
                (item) => item.threadId === threadId && item.terminalId === terminalId,
              );
              if (current?.pid == null) return false;
              if (attached) {
                // An unguarded write needs both streams to agree the original PTY is running.
                if (attached.status !== "running" || attached.pid !== current.pid) return false;
              } else if (current.pid !== session.pid || current.status === "exited") {
                return true;
              }
              if (current.status !== "running" || current.pid !== session.pid) return false;
            }
            const result = await writeInputChunk("\x1b[201~", undefined, {
              bracketedPaste: "abort",
              ...pidGuard,
            });
            if (result._tag === "Success") return true;
            const error = squashAtomCommandFailure(result);
            if (isTerminalProcessChanged(error)) return true;
            if (!isAtomCommandInterrupted(result)) {
              report(
                thrownErrorMessage(error, readMessages()) ??
                  readMessages()(msg("Failed to close interrupted paste")),
              );
            }
            return false;
          },
          () =>
            report(
              readMessages()(
                msg("Terminal paste interrupted. Paste again when the terminal is ready."),
              ),
            ),
        );
      };
      const setupFont = terminalFontRef.current;
      const terminalOptions = withLiveVisibility(visibleRef, {
        host: webGhosttyHost,
        theme: terminalThemeFromApp(mount),
        font: terminalFontOptions(setupFont.family, setupFont.size),
        onData: (data) => handleData(data),
        onBinary: (data) =>
          void sendTerminalInput(data, readMessages()(msg("Terminal write failed")), "binary"),
        onReply: (data) =>
          void sendTerminalInput(data, readMessages()(msg("Terminal write failed")), "reply"),
        onResize: (cols, rows) => void resizeTerminal(cols, rows),
        onSelectionChange: () => {},
        beforeKey: (event) => handleBeforeKey(event),
        onLinkActivate: (text, event) => handleLinkActivate(text, event),
        canActivateLink: (text) => canActivateTerminalLink(text),
        validateLink: (text) => validateTerminalLink(text),
        onLinkHover: (text, ...fallbacks) =>
          setHoveredLink(text !== null && !isTerminalUrl(text) ? [text, ...fallbacks] : null),
        // Surface listeners start before WASM loading finishes and the terminal handler exists.
        onContextMenu: (event) => {
          if (terminalRef.current) void showTerminalContextMenu(event);
        },
      });
      const terminal = await GhosttyTerminalSurface.create(mount, terminalOptions);
      if (cancelled) {
        terminal.dispose();
        return null;
      }
      terminal.setVisible(visibleRef.current);
      // Re-read theme changes during WASM loading, before the observer was installed.
      terminal.setTheme(terminalThemeFromApp(mount));
      setupTerminal = terminal;
      inputSurface = terminal;
      terminalRef.current = terminal;
      if (ports) {
        const port: TerminalPort = {
          write: (data) => {
            if (cancelled || !visibleRef.current || terminalRef.current !== terminal) return false;
            return (
              sendTerminalInput(data, readMessages()(msg("Terminal write failed"))) !== undefined
            );
          },
          output: () => terminal.readScrollback(),
          bottom: () => terminal.scrollToBottom(),
        };
        ports.current.set(terminalId, port);
        setupCleanups.push(() => {
          if (ports.current.get(terminalId) === port) ports.current.delete(terminalId);
        });
      }
      terminal.input.setAttribute("data-workspace-focus-default", "");
      terminal.input.readOnly = !hasTerminalWriteAccess();
      // Reapply font settings hydrated during loading, when terminalRef was null.
      const currentFont = terminalFontRef.current;
      if (currentFont.family !== setupFont.family || currentFont.size !== setupFont.size) {
        void terminal.setFont(terminalFontOptions(currentFont.family, currentFont.size));
      }
      const latestSession = readTerminalSession();
      terminal.setSharedGrid(latestSession.grid);
      const initialOutput = readTerminalOutputUpdate(
        latestSession.output,
        INITIAL_TERMINAL_OUTPUT_CURSOR,
      );
      if (initialOutput.type === "reset" && initialOutput.data.length > 0) {
        writeTerminalOutputUpdate(terminal, initialOutput);
      }
      outputCursorRef.current = initialOutput.cursor;
      if (latestSession.error !== null)
        writeSystemMessage(terminal, readMessages()(latestSession.error));
      synchronizedStatusRef.current = null;
      synchronizeTerminalStatus(terminal, latestSession.status, latestSession.version);
      // Read and subscribe in one synchronous step so no output lands between them.
      let previousSession = latestSession;
      let resizeGeneration = writableSessionGeneration(latestSession, hasTerminalWriteAccess());
      setupCleanups.push(
        subscribeTerminalSession((session) => {
          const nextResizeGeneration = writableSessionGeneration(session, hasTerminalWriteAccess());
          if (nextResizeGeneration !== resizeGeneration) {
            resizeGeneration = nextResizeGeneration;
            // The first fit can precede authorization/attach; replay the grid for each writable session, including
            // reconnects.
            if (nextResizeGeneration !== null) terminal.resendSize();
          }
          const previous = previousSession;
          if (
            previous.version > 0 &&
            session.version === 0 &&
            session.error === null &&
            session.status !== "error"
          ) {
            return;
          }
          previousSession = session;
          terminal.setSharedGrid(session.grid);
          synchronizeTerminalStatus(terminal, session.status, session.version);
          if (isEndedTerminalSession(session)) {
            recheckInterruptedTerminalInput(
              terminalInputWriterKey(environmentId, threadId, terminalId),
            );
          }
          outputCursorRef.current = synchronizeTerminalSession(
            terminal,
            previous,
            session,
            outputCursorRef.current,
            readMessages(),
          );
        }),
      );
      const clearSelectionAction = () => {
        selectionActionRequestIdRef.current += 1;
      };
      setupCleanups.push(clearSelectionAction);

      const readSelectionAction = (): {
        clipboardText: string;
        selection: TerminalContextSelection;
      } | null => {
        const activeTerminal = terminalRef.current;
        if (!activeTerminal || !activeTerminal.hasSelection()) {
          return null;
        }
        const selectionText = activeTerminal.getSelection();
        const selectionPosition = activeTerminal.getSelectionPosition();
        const normalizedText = selectionText.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
        if (!selectionPosition || normalizedText.length === 0) {
          return null;
        }
        const { lineStart, lineEnd } = terminalSelectionLineRange(
          selectionPosition.start.y,
          activeTerminal.getSelectionRows(),
        );
        return {
          clipboardText: selectionText,
          selection: {
            terminalId,
            terminalLabel: readTerminalLabel(),
            lineStart,
            lineEnd,
            text: normalizedText,
          },
        };
      };

      const addSelectionToChat = (clipboardText: string) => {
        // Output keeps moving the selected rows while a menu is open, so take
        // the line numbers now, and only if the same text is still selected.
        const current = readSelectionAction();
        if (current?.clipboardText !== clipboardText) return;
        handleAddTerminalContext(current.selection);
        terminalRef.current?.clearSelection();
        terminalRef.current?.focus();
      };

      const reportIfCurrent = (requestId: number, error: unknown, fallback: string) => {
        if (requestId !== selectionActionRequestIdRef.current) return;
        const activeTerminal = terminalRef.current;
        if (activeTerminal) {
          writeSystemMessage(activeTerminal, thrownErrorMessage(error, readMessages()) ?? fallback);
        }
      };

      const focusIfCurrent = (requestId: number) => {
        if (requestId === selectionActionRequestIdRef.current) {
          terminalRef.current?.focus();
        }
      };

      const copySelection = async (text: string, requestId: number) => {
        try {
          await writeTextToClipboard(text, {
            target: "terminal selection",
            unavailableMessage: msg(
              "Clipboard API is unavailable while copying terminal selection.",
            ),
            failureMessage: msg("Failed to copy terminal selection to the clipboard."),
          });
        } catch (error) {
          reportIfCurrent(
            requestId,
            error,
            readMessages()(msg("Unable to copy terminal selection")),
          );
        }
        focusIfCurrent(requestId);
      };

      const pasteFromClipboard = async (requestId: number) => {
        if (!hasTerminalWriteAccess()) return;
        const activeTerminal = terminalRef.current;
        if (!activeTerminal) return;
        try {
          // Let the surface own clipboard reads so paste shortcuts can supersede an in-flight menu paste.
          await activeTerminal.pasteFromClipboard(
            () =>
              readTextFromClipboard({
                target: "terminal input",
                unavailableMessage: msg(
                  "Clipboard API is unavailable while reading terminal input.",
                ),
                failureMessage: msg("Failed to read terminal input from the clipboard."),
              }),
            () => requestId === selectionActionRequestIdRef.current,
          );
        } catch (error) {
          reportIfCurrent(requestId, error, readMessages()(msg("Unable to read the clipboard")));
          return;
        }
        focusIfCurrent(requestId);
      };

      const showTerminalContextMenu = async (event: MouseEvent) => {
        if (!localApi || !terminalRef.current) return;
        // Prevent default before awaits; native menus offer a permanently disabled Paste over the canvas.
        event.preventDefault();
        clearSelectionAction();
        const selectionAction = readSelectionAction();
        const requestId = selectionActionRequestIdRef.current;
        let clicked: TerminalContextMenuAction | null;
        try {
          clicked = await localApi.contextMenu.show(
            terminalContextMenuItems(readMessages(), {
              hasSelection: selectionAction !== null,
              canAddToChat: canAddSelectionToChat(),
              readOnly: !hasTerminalWriteAccess(),
            }),
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        } catch (error) {
          reportIfCurrent(
            requestId,
            error,
            readMessages()(msg("Unable to open the terminal context menu")),
          );
          focusIfCurrent(requestId);
          return;
        }
        if (requestId !== selectionActionRequestIdRef.current || clicked === null) {
          return;
        }
        switch (clicked) {
          case "add-to-chat":
            if (selectionAction && canAddSelectionToChat()) {
              addSelectionToChat(selectionAction.clipboardText);
            }
            return;
          case "copy":
            if (selectionAction) await copySelection(selectionAction.clipboardText, requestId);
            return;
          case "paste":
            await pasteFromClipboard(requestId);
            return;
          case "select-all":
            terminalRef.current?.selectAll();
            focusIfCurrent(requestId);
            return;
          case "scroll-to-bottom":
            terminalRef.current?.scrollToBottom();
            focusIfCurrent(requestId);
            return;
        }
      };

      function handleBeforeKey(event: KeyboardEvent): boolean {
        const currentKeybindings = readKeybindings();
        const options = { context: { ...readThreadShortcutContext(), terminalFocus: true } };
        if (preventTerminalCloseShortcut(event, currentKeybindings)) {
          return false;
        }
        if (isTerminalFindShortcut(event)) {
          event.preventDefault();
          event.stopPropagation();
          openFind();
          return false;
        }
        if (
          isTerminalToggleShortcut(event, currentKeybindings, options) ||
          isTerminalSplitShortcut(event, currentKeybindings, options) ||
          isTerminalSplitVerticalShortcut(event, currentKeybindings, options) ||
          isTerminalNewShortcut(event, currentKeybindings, options) ||
          isTerminalCycleShortcut(event, currentKeybindings, options) ||
          isDiffToggleShortcut(event, currentKeybindings, options) ||
          // Match Sidebar's context, or a key it will reject skips the shell.
          isThreadNavigationShortcut(event, currentKeybindings, options)
        ) {
          return false;
        }

        const activeTerminal = terminalRef.current;
        const navigationData = activeTerminal
          ? terminalPromptNavigationData(activeTerminal, event)
          : null;
        if (navigationData !== null) {
          event.preventDefault();
          event.stopPropagation();
          void sendTerminalInput(navigationData, readMessages()(msg("Failed to move cursor")));
          return false;
        }

        const deleteData = terminalDeleteShortcutData(event);
        if (deleteData !== null) {
          event.preventDefault();
          event.stopPropagation();
          void sendTerminalInput(
            deleteData,
            readMessages()(msg("Failed to delete terminal input")),
          );
          return false;
        }

        if (!isTerminalClearShortcut(event)) return true;
        event.preventDefault();
        event.stopPropagation();
        void sendTerminalInput("\u000c", readMessages()(msg("Failed to clear terminal")));
        return false;
      }

      function handleLinkActivate(text: string, event: MouseEvent): void {
        if (
          !isTerminalUrl(text) &&
          !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
        )
          return;
        const latestTerminal = terminalRef.current;
        if (!latestTerminal) return;
        if (isTerminalUrl(text)) {
          if (!localApi) {
            writeSystemMessage(
              latestTerminal,
              readMessages()(msg("Opening links is unavailable in this browser.")),
            );
            return;
          }
          const fallbackToBrowser = () => {
            void openLinkInSystemBrowser(text).catch((error: unknown) => {
              writeSystemMessage(
                latestTerminal,
                thrownErrorMessage(error, readMessages()) ??
                  readMessages()(msg("Unable to open link")),
              );
            });
          };
          if (!readEnvironmentScope(environmentId, AuthPreviewOperateScope)) {
            fallbackToBrowser();
            return;
          }
          void openLinkInPreview(text, event.metaKey || event.ctrlKey, fallbackToBrowser).catch(
            (error: unknown) => {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: readMessages()(msg("Unable to open link")),
                  description:
                    thrownErrorMessage(error, readMessages()) ??
                    readMessages()(msg("An error occurred.")),
                }),
              );
            },
          );
          return;
        }
        const target = resolveTerminalLinkTarget(text, cwd, readHostname(), readHomeDirectory());
        void (async () => {
          const result = await openTerminalPath(target);
          if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
            return;
          }
          const error = squashAtomCommandFailure(result);
          writeSystemMessage(
            latestTerminal,
            thrownErrorMessage(error, readMessages()) ?? readMessages()(msg("Unable to open path")),
          );
        })();
      }

      function handleData(data: string): void {
        void sendTerminalInput(data, readMessages()(msg("Terminal write failed")));
      }

      const themeObserver = new MutationObserver(() => {
        const activeTerminal = terminalRef.current;
        if (!activeTerminal) return;
        activeTerminal.setTheme(terminalThemeFromApp(containerRef.current));
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
      setupCleanups.push(() => themeObserver.disconnect());

      const fitTimer = window.setTimeout(() => {
        const activeTerminal = terminalRef.current;
        if (!activeTerminal) return;
        const wasAtBottom = activeTerminal.isAtBottom();
        activeTerminal.fit();
        if (wasAtBottom) {
          activeTerminal.scrollToBottom();
        }
      }, 30);
      setupCleanups.push(() => window.clearTimeout(fitTimer));

      // Focusing can synchronously emit input through onData.
      if (
        hasTerminalWriteAccess() &&
        visibleRef.current &&
        mount.contains(mount.ownerDocument.activeElement)
      ) {
        terminal.focus();
      }

      const cleanups = setupCleanups;
      setupCleanups = [];
      setupTerminal = null;
      return () => {
        for (const cleanup of cleanups.toReversed()) cleanup();
        if (terminalRef.current === terminal) terminalRef.current = null;
        terminal.dispose();
      };
    };

    void setup()
      .then((nextTeardown) => {
        if (cancelled) {
          nextTeardown?.();
          return;
        }
        teardown = nextTeardown;
      })
      .catch((error: unknown) => {
        for (const cleanup of setupCleanups.toReversed()) cleanup();
        setupCleanups = [];
        if (terminalRef.current === setupTerminal) terminalRef.current = null;
        setupTerminal?.dispose();
        setupTerminal = null;
        if (cancelled) return;
        const message =
          thrownErrorMessage(error, readMessages()) ??
          readMessages()(msg("Unable to initialize libghostty-vt"));
        mount.textContent = readMessages()(
          msg`${{ message }}. Close and reopen the terminal to retry.`,
        );
      });

    return () => {
      cancelled = true;
      const hadFocus = mount.contains(mount.ownerDocument.activeElement);
      teardown?.();
      if (hasTerminalWriteAccess() && hadFocus && mount.isConnected) {
        mount.focus({ preventScroll: true });
      }
    };
  }, [cwd, environmentId, ports, terminalId, terminalSessionAtom, threadId]);

  const attachContainer = (mount: HTMLDivElement) => {
    containerRef.current = mount;
    const focus = () =>
      focusTerminalViewport({
        mount,
        surface: terminalRef.current,
        canOperate: readEnvironmentScope(environmentId, AuthTerminalOperateScope),
        visible: visibleRef.current,
      });
    // Once per viewport: a re-attached ref (a fresh callback identity) must not
    // pull focus back on every render of a chatty terminal. As a request, it
    // waits for the grant or for the viewport to show when it cannot focus yet.
    if (autoFocus && !autoFocusedRef.current) {
      autoFocusedRef.current = true;
      focusTerminal(threadRef, terminalId);
    }
    const unregister = registerTerminalFocusTarget({
      threadRef,
      terminalId,
      element: mount,
      focus,
    });
    return () => {
      unregister();
      containerRef.current = null;
    };
  };
  const changeFindQuery = (query: string) => {
    const terminal = terminalRef.current;
    const matches = terminal?.findMatches(query) ?? [];
    // The newest match first, nearest the prompt.
    const active = matches.length - 1;
    if (active >= 0) terminal?.revealMatch(matches[active]!, query);
    else if (find.active >= 0) terminal?.clearSelection();
    setFind((current) => ({ ...current, query, matches, active }));
  };
  const stepFind = (forward: boolean) => {
    const terminal = terminalRef.current;
    if (!terminal || find.query.length === 0) return;
    // Output since the last step can add or move matches, so search again from the current one.
    const current = find.matches[find.active];
    const matches = terminal.findMatches(find.query);
    const at =
      matches === find.matches
        ? find.active
        : current
          ? matches.findIndex(
              (match) =>
                match.row > current.row ||
                (match.row === current.row && match.index >= current.index),
            )
          : -1;
    const after = at === -1 ? matches.length : at;
    const exact =
      at !== -1 && matches[at]!.row === current?.row && matches[at]!.index === current.index;
    const next = forward ? (exact ? after + 1 : after) : after - 1;
    const active = matches.length === 0 ? -1 : (next + matches.length) % matches.length;
    if (active >= 0) terminal.revealMatch(matches[active]!, find.query);
    setFind((state) => ({ ...state, matches, active }));
  };
  const closeFind = () => {
    const terminal = terminalRef.current;
    terminal?.clearFindCache();
    // A selected match would turn the next Ctrl+C into a copy.
    if (find.active >= 0) terminal?.clearSelection();
    setFind((current) => ({ ...current, open: false, query: "", matches: [], active: -1 }));
    terminal?.focus();
  };
  const findTotal = find.matches.length;

  return (
    <div
      className="relative h-full w-full"
      onKeyDown={(event) => {
        const native = event.nativeEvent;
        if (event.defaultPrevented || native.isComposing || native.keyCode === 229) return;
        if (!isTerminalFindShortcut(native)) return;
        event.preventDefault();
        event.stopPropagation();
        showFind();
      }}
    >
      <div
        ref={attachContainer}
        tabIndex={-1}
        className="relative h-full w-full overflow-hidden bg-(--terminal-background)"
      />
      {find.open ? (
        <FindBar
          label={gt`Find in terminal`}
          query={find.query}
          countLabel={find.query ? formatThreadFindCount(find.active, findTotal) : ""}
          noResults={find.query.length > 0 && findTotal === 0}
          navigationDisabled={findTotal === 0}
          focusRequestId={find.focusId}
          onQueryChange={changeFindQuery}
          onStep={stepFind}
          onClose={closeFind}
          // Over the drawer's split, new and close buttons, which share this corner.
          className="top-2 right-2"
        />
      ) : null}
    </div>
  );
}

interface ThreadTerminalDrawerProps {
  runningIds?: readonly string[];
  mode?: "drawer" | "panel";
  threadRef: ScopedThreadRef;
  threadId: ThreadId;
  cwd: string;
  worktreePath?: string | null;
  runtimeEnv?: Record<string, string>;
  visible?: boolean;
  height: number;
  /** Space the chat column keeps for the composer overlay; only read in drawer mode. */
  composerHeight?: number;
  terminalIds: string[];
  activeTerminalId: string;
  terminalGroups: ThreadTerminalGroup[];
  activeTerminalGroupId: string;
  onSplitTerminal: () => void;
  onSplitTerminalVertical: () => void;
  onNewTerminal: () => void;
  onHideTerminal?: () => void;
  toggleShortcutLabel?: string | undefined;
  splitShortcutLabel?: string | undefined;
  splitVerticalShortcutLabel?: string | undefined;
  newShortcutLabel?: string | undefined;
  closeShortcutLabel?: string | undefined;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string, threadRef?: ScopedThreadRef) => void;
  onHeightChange: (height: number) => void;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  keybindings: ResolvedKeybindingsConfig;
  terminalLabelsById?: ReadonlyMap<string, string>;
  terminalLaunchLocationsById?: ReadonlyMap<string, TerminalLaunchLocation>;
}

export default function ThreadTerminalDrawer({
  mode = "drawer",
  runningIds = [],
  threadRef,
  threadId,
  cwd,
  worktreePath,
  runtimeEnv,
  visible = true,
  height,
  composerHeight = 0,
  terminalIds,
  activeTerminalId,
  terminalGroups,
  activeTerminalGroupId,
  onSplitTerminal,
  onSplitTerminalVertical,
  onNewTerminal,
  onHideTerminal,
  toggleShortcutLabel,
  splitShortcutLabel,
  splitVerticalShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
  onActiveTerminalChange,
  onCloseTerminal,
  onHeightChange,
  onAddTerminalContext,
  keybindings,
  terminalLabelsById,
  terminalLaunchLocationsById,
}: ThreadTerminalDrawerProps) {
  const view = useOwnerWindow();
  const gt = useGT();
  const messages = useMessages();
  const canOperateTerminal = useEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope);
  const terminalArea = workspaceAreaProps("terminal", 5, gt`Terminal`);
  const isPanel = mode === "panel";
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const drawerRef = useRef<HTMLElement | null>(null);
  const [drawerLayout, setDrawerLayout] = useState(() => readDrawerLayout(null));
  const maxDrawerHeight = resolveTerminalDrawerMaxHeight({ ...drawerLayout, composerHeight });
  const defaultHeight = Math.min(
    DEFAULT_THREAD_TERMINAL_HEIGHT,
    Math.round(drawerLayout.viewportHeight * 0.43),
  );
  const drawerHeight = clampDrawerHeight(
    height === DEFAULT_THREAD_TERMINAL_HEIGHT ? defaultHeight : height,
    maxDrawerHeight,
  );
  // A drag only writes the drawer's style; the store hears the height once, at
  // pointerup. The custom property outranks the rendered height while it is set.
  const resizeStateRef = useRef<{
    pointerId: number;
    pointerType: string;
    startY: number;
    startHeight: number;
    height: number;
    drawer: HTMLElement | null;
  } | null>(null);

  const normalizedTerminalIds = (() => {
    const normalizedIds: string[] = [];
    const seen = new Set<string>();
    for (const id of terminalIds) {
      const trimmedId = id.trim();
      if (trimmedId.length === 0 || seen.has(trimmedId)) continue;
      seen.add(trimmedId);
      normalizedIds.push(trimmedId);
    }
    return normalizedIds;
  })();
  const resolvedTerminalGroups = (() => {
    if (normalizedTerminalIds.length === 0) {
      return [];
    }
    const validTerminalIdSet = new Set(normalizedTerminalIds);
    const assignedTerminalIds = new Set<string>();
    const usedGroupIds = new Set<string>();
    const nextGroups: ThreadTerminalGroup[] = [];

    const assignUniqueGroupId = (groupId: string): string => {
      if (!usedGroupIds.has(groupId)) {
        usedGroupIds.add(groupId);
        return groupId;
      }
      let suffix = 2;
      while (usedGroupIds.has(`${groupId}-${suffix}`)) {
        suffix += 1;
      }
      const uniqueGroupId = `${groupId}-${suffix}`;
      usedGroupIds.add(uniqueGroupId);
      return uniqueGroupId;
    };

    for (const terminalGroup of terminalGroups) {
      const nextTerminalIds: string[] = [];
      const seenGroupTerminalIds = new Set<string>();
      for (const id of terminalGroup.terminalIds) {
        const terminalId = id.trim();
        if (terminalId.length === 0) continue;
        if (seenGroupTerminalIds.has(terminalId)) continue;
        seenGroupTerminalIds.add(terminalId);
        if (!validTerminalIdSet.has(terminalId)) continue;
        if (assignedTerminalIds.has(terminalId)) continue;
        nextTerminalIds.push(terminalId);
      }
      if (nextTerminalIds.length === 0) continue;

      for (const terminalId of nextTerminalIds) {
        assignedTerminalIds.add(terminalId);
      }

      const baseGroupId =
        terminalGroup.id.trim().length > 0
          ? terminalGroup.id.trim()
          : `group-${nextTerminalIds[0] ?? normalizedTerminalIds[0] ?? ""}`;
      nextGroups.push({
        id: assignUniqueGroupId(baseGroupId),
        terminalIds: nextTerminalIds,
        ...(terminalGroup.splitDirection === "vertical"
          ? { splitDirection: "vertical" as const }
          : {}),
      });
    }

    for (const terminalId of normalizedTerminalIds) {
      if (assignedTerminalIds.has(terminalId)) continue;
      nextGroups.push({
        id: assignUniqueGroupId(`group-${terminalId}`),
        terminalIds: [terminalId],
      });
    }

    const terminalOrderIndex = new Map(
      normalizedTerminalIds.map((id, index) => [id, index] as const),
    );
    nextGroups.sort((left, right) => {
      const rank = (ids: readonly string[]) =>
        Math.min(...ids.map((id) => terminalOrderIndex.get(id) ?? Number.POSITIVE_INFINITY));
      return rank(left.terminalIds) - rank(right.terminalIds);
    });

    return nextGroups;
  })();
  const groupIndexByTerminalId = (() => {
    const next = new Map<string, number>();
    for (const [index, terminalGroup] of resolvedTerminalGroups.entries()) {
      for (const terminalId of terminalGroup.terminalIds) next.set(terminalId, index);
    }
    return next;
  })();
  const terminalLabelById = (() => {
    const next = new Map<string, string>();
    for (const terminalId of normalizedTerminalIds) {
      next.set(
        terminalId,
        terminalLabelsById?.get(terminalId) ?? getTerminalLabel(terminalId, messages),
      );
    }
    return next;
  })();

  const resolvedActiveTerminalId =
    normalizedTerminalIds.length === 0
      ? ""
      : normalizedTerminalIds.includes(activeTerminalId)
        ? activeTerminalId
        : (normalizedTerminalIds[0] ?? "");

  const groupIndexById = resolvedTerminalGroups.findIndex(
    (terminalGroup) => terminalGroup.id === activeTerminalGroupId,
  );
  const resolvedActiveGroupIndex =
    groupIndexById >= 0
      ? groupIndexById
      : (groupIndexByTerminalId.get(resolvedActiveTerminalId) ?? 0);

  const visibleTerminalIds =
    resolvedTerminalGroups[resolvedActiveGroupIndex]?.terminalIds ??
    (normalizedTerminalIds.length > 0 ? [resolvedActiveTerminalId] : []);
  const splitDirection =
    resolvedTerminalGroups[resolvedActiveGroupIndex]?.splitDirection ?? "horizontal";
  const hasReachedSplitLimit = visibleTerminalIds.length >= MAX_TERMINALS_PER_GROUP;
  const resolveTerminalLaunchLocation = (terminalId: string): TerminalLaunchLocation =>
    terminalLaunchLocationsById?.get(terminalId) ?? {
      cwd,
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(runtimeEnv ? { runtimeEnv } : {}),
    };
  const splitTerminalActionLabel = hasReachedSplitLimit
    ? gt`Split Terminal Horizontally (max ${{ max: MAX_TERMINALS_PER_GROUP }} per group)`
    : splitShortcutLabel
      ? gt`Split Terminal Horizontally (${{ shortcut: splitShortcutLabel }})`
      : gt`Split Terminal Horizontally`;
  const splitTerminalVerticalActionLabel = hasReachedSplitLimit
    ? gt`Split Terminal Vertically (max ${{ max: MAX_TERMINALS_PER_GROUP }} per group)`
    : splitVerticalShortcutLabel
      ? gt`Split Terminal Vertically (${{ shortcut: splitVerticalShortcutLabel }})`
      : gt`Split Terminal Vertically`;
  const newTerminalActionLabel = newShortcutLabel
    ? gt`New Terminal (${{ shortcut: newShortcutLabel }})`
    : gt`New Terminal`;
  const closeTerminalActionLabel = closeShortcutLabel
    ? gt`Close Terminal (${{ shortcut: closeShortcutLabel }})`
    : gt`Close Terminal`;
  const hideTerminalLabel = toggleShortcutLabel
    ? gt`Hide Terminal (${{ shortcut: toggleShortcutLabel }})`
    : gt`Hide Terminal`;
  const onSplitTerminalAction = () => {
    if (!canOperateTerminal || hasReachedSplitLimit) return;
    onSplitTerminal();
  };
  const onSplitTerminalVerticalAction = () => {
    if (!canOperateTerminal || hasReachedSplitLimit) return;
    onSplitTerminalVertical();
  };
  const onNewTerminalAction = () => {
    if (!canOperateTerminal) return;
    onNewTerminal();
  };
  const confirmCloseTerminal = (terminalId: string) => {
    if (!canOperateTerminal) return;
    const label = terminalLabelById.get(terminalId) ?? getTerminalLabel(terminalId, messages);
    void confirmTerminalClose([label], view).then((confirmed) => {
      if (confirmed && readEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope)) {
        onCloseTerminal(terminalId, threadRef);
      }
    });
  };

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeStateRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startY: event.clientY,
      startHeight: drawerHeight,
      height: drawerHeight,
      drawer: event.currentTarget.parentElement,
    };
  };

  const handleResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const resizeState = resizeStateRef.current;
    if (!resizeState || !isPressMove(resizeState, event)) return;
    event.preventDefault();
    const clampedHeight = clampDrawerHeight(
      resizeState.startHeight + (resizeState.startY - event.clientY),
      maxDrawerHeight,
    );
    if (clampedHeight === resizeState.height) {
      return;
    }
    resizeState.height = clampedHeight;
    resizeState.drawer?.style.setProperty(DRAG_HEIGHT_PROPERTY, `${clampedHeight}px`);
  };

  const handleResizePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const resizeState = resizeStateRef.current;
    if (!resizeState || resizeState.pointerId !== event.pointerId) return;
    resizeStateRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizeState.drawer?.style.removeProperty(DRAG_HEIGHT_PROPERTY);
    // A drag that ends where it started keeps the stored preference, which may
    // be taller than the capped height the drag started from.
    if (resizeState.height === resizeState.startHeight || resizeState.height === height) return;
    onHeightChange(resizeState.height);
  };

  const drawerLayoutRef = useRef(drawerLayout);
  const updateDrawerLayout = useEffectEvent(
    (column: HTMLElement | null, source: "window" | "column") => {
      const layout = readDrawerLayout(column);
      const previous = drawerLayoutRef.current;
      const heightBudgetChanged =
        layout.viewportHeight !== previous.viewportHeight ||
        layout.chatColumnHeight !== previous.chatColumnHeight ||
        layout.headerHeight !== previous.headerHeight;
      // The column also reports width-only changes, such as every frame of a
      // right panel drag; the surface refits itself for those.
      if (!heightBudgetChanged && source === "column") return;
      drawerLayoutRef.current = layout;
      const resizeState = resizeStateRef.current;
      if (resizeState) {
        const liveHeight = clampDrawerHeight(
          resizeState.height,
          resolveTerminalDrawerMaxHeight({ ...layout, composerHeight }),
        );
        if (liveHeight !== resizeState.height) {
          resizeState.height = liveHeight;
          resizeState.drawer?.style.setProperty(DRAG_HEIGHT_PROPERTY, `${liveHeight}px`);
        }
      }
      if (heightBudgetChanged) setDrawerLayout(layout);
    },
  );
  const [full, setFull] = useState(false);
  if (full && !visible) setFull(false);
  const expanded = full && visible && !isPanel;

  // A descendant :has() on the column would invalidate every message when the timeline recycles rows.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reflect the visible drawer on its layout container before measuring the header
  useLayoutEffect(() => {
    if (isPanel || !visible) return;
    const column = chatColumnOf(drawerRef.current);
    if (!column) return;
    column.dataset.chatTerminal = expanded ? "expanded" : "open";
    return () => column.removeAttribute("data-chat-terminal");
  }, [expanded, isPanel, visible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the drawer before visible paint and observes window and chat column resizes while visible
  useLayoutEffect(() => {
    if (!visible) {
      return;
    }
    // The column and window may have resized while the drawer was hidden and
    // not listening, so measure before the first visible paint.
    const column = isPanel ? null : chatColumnOf(drawerRef.current);
    const onWindowResize = () => updateDrawerLayout(column, "window");
    onWindowResize();
    const header = column?.querySelector<HTMLElement>("[data-chat-header]");
    const stopObserving = column
      ? observeResize(header ? [column, header] : column, () =>
          updateDrawerLayout(column, "column"),
        )
      : undefined;
    view.addEventListener("resize", onWindowResize);
    return () => {
      stopObserving?.();
      view.removeEventListener("resize", onWindowResize);
    };
  }, [isPanel, visible, view]);

  const ports = useRef(new Map<string, TerminalPort>());
  const resizeHandle =
    isPanel || expanded ? null : (
      <div
        className="cq-term-grip"
        role="separator"
        aria-label={gt`Resize terminal`}
        aria-orientation="horizontal"
        aria-valuemin={Math.min(MIN_DRAWER_HEIGHT, maxDrawerHeight)}
        aria-valuemax={maxDrawerHeight}
        aria-valuenow={drawerHeight}
        tabIndex={0}
        onDoubleClick={() => onHeightChange(defaultHeight)}
        onKeyDown={(event) => {
          const next = {
            ArrowUp: drawerHeight + 24,
            ArrowDown: drawerHeight - 24,
            Home: MIN_DRAWER_HEIGHT,
            End: maxDrawerHeight,
            Enter: defaultHeight,
          }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          onHeightChange(clampDrawerHeight(next, maxDrawerHeight));
        }}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerEnd}
        onPointerCancel={handleResizePointerEnd}
        onLostPointerCapture={handleResizePointerEnd}
      />
    );
  return (
    <aside
      ref={drawerRef}
      {...(!isPanel && visible ? terminalArea : {})}
      data-thread-terminal-drawer
      data-terminal-owner={isPanel ? "right-panel" : "drawer"}
      data-terminal-expanded={expanded || undefined}
      className="cq-terminal"
      inert={!visible}
      style={
        isPanel || expanded
          ? undefined
          : { height: `var(${DRAG_HEIGHT_PROPERTY}, ${drawerHeight}px)` }
      }
    >
      {resizeHandle}
      <TerminalWorkbench
        key={JSON.stringify([threadRef.environmentId, threadId])}
        threadRef={threadRef}
        cwd={resolveTerminalLaunchLocation(resolvedActiveTerminalId).cwd}
        visible={visible}
        expanded={expanded}
        onExpand={isPanel ? undefined : setFull}
        onHide={onHideTerminal}
        hideLabel={hideTerminalLabel}
        groups={resolvedTerminalGroups}
        activeGroup={resolvedActiveGroupIndex}
        activeId={resolvedActiveTerminalId}
        activeIds={visibleTerminalIds}
        runningIds={runningIds}
        direction={splitDirection}
        labels={terminalLabelById}
        writable={canOperateTerminal}
        ports={ports}
        onActivate={onActiveTerminalChange}
        onAdd={onAddTerminalContext}
        newLabel={newTerminalActionLabel}
        newSession={onNewTerminalAction}
        closeLabel={closeTerminalActionLabel}
        closeSession={confirmCloseTerminal}
        splitLabel={splitTerminalActionLabel}
        splitDownLabel={splitTerminalVerticalActionLabel}
        split={onSplitTerminalAction}
        splitDown={onSplitTerminalVerticalAction}
        splitLimit={hasReachedSplitLimit}
        renderSession={(terminalId, show) => {
          const location = resolveTerminalLaunchLocation(terminalId);
          return (
            <TerminalViewport
              advancedTypography={advancedTypography}
              threadRef={threadRef}
              threadId={threadId}
              terminalId={terminalId}
              terminalLabel={terminalLabelById.get(terminalId) ?? gt`Terminal`}
              cwd={location.cwd}
              {...(location.worktreePath !== undefined
                ? { worktreePath: location.worktreePath }
                : {})}
              {...(location.runtimeEnv ? { runtimeEnv: location.runtimeEnv } : {})}
              onSessionExited={() => onCloseTerminal(terminalId, threadRef)}
              onAddTerminalContext={onAddTerminalContext}
              visible={visible && show}
              keybindings={keybindings}
              ports={ports}
            />
          );
        }}
      />
    </aside>
  );
}
