/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in HarborWorkspace.css. */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type ProjectEntry,
} from "@t3tools/contracts";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useGT, useMessages, plural, part, n } from "gt-react";
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FlaskConical,
  Folder,
  FolderOpen,
  GitBranch,
  Globe,
  History,
  LocateFixed,
  MapPin,
  Monitor,
  MoveRight,
  PanelsTopLeft,
  RefreshCw,
  SquareTerminal,
  WifiOff,
} from "lucide-react";
import { type CSSProperties, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

import { applyProviderInstanceSettings, deriveProviderInstanceEntries } from "~/providerInstances";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useThreadVisibleTurnItems, useTimelineVisibleTurnItems } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useKnownTerminalSessions } from "~/state/terminalSessions";
import { vcsEnvironment } from "~/state/vcs";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "~/terminalUiStateStore";
import { loadFileAncestors } from "../files/loadFileAncestors";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import { useDirectoryEntries } from "../files/useDirectoryEntries";
import {
  commandResultState,
  type CommandResultState,
} from "../terminal/TerminalCommandResult.logic";
import { isHarborCommandPending } from "./HarborEvidence.logic";
import { HarborPreview } from "./HarborPreview";
import type { HarborFile, HarborProps } from "./HarborTypes";
import {
  buildAwayCounts,
  buildChangedStatusMap,
  buildCodeWindow,
  buildVisibleTreeEntries,
  formatBreadcrumbs,
  formatByteSize,
  formatRouteStatus,
  isSafePreviewDataUrl,
  parentDirectories,
  resolveActiveWorkspaceTab,
  resolveSelectedWorkspaceFile,
  resolveSourceLanguage,
  type HarborWorkspaceTab,
  type SourceLanguageLabelId,
  type WorkingTreeStagingEntry,
} from "./HarborWorkspace.logic";
import { MachineArt } from "./MachineArt";
import {
  latestChangedFile,
  machineArtTone,
  normalizeWorkspaceFilePath,
  recentCommandItems,
  splitDisplayPath,
  type WorkingTreeFileStat,
} from "./MachineWorkspace.logic";
import "./HarborWorkspace.css";

const TAB_ORDER: readonly HarborWorkspaceTab[] = ["files", "preview", "terminal"];

function isTestFilePath(path: string): boolean {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path);
}

function commandStateLabel(state: CommandResultState, gt: ReturnType<typeof useGT>): string {
  switch (state) {
    case "passed":
      return gt`Passed`;
    case "failed":
      return gt`Failed`;
    case "running":
      return gt`Running`;
    case "stopped":
      return gt`Stopped`;
  }
}

function languageLabel(id: SourceLanguageLabelId, gt: ReturnType<typeof useGT>): string {
  switch (id) {
    case "ts":
      return "TypeScript";
    case "tsx":
      return gt`TypeScript JSX`;
    case "js":
      return "JavaScript";
    case "jsx":
      return gt`JavaScript JSX`;
    case "json":
      return "JSON";
    case "jsonc":
      return "JSONC";
    case "css":
      return "CSS";
    case "scss":
      return "SCSS";
    case "less":
      return gt`Less`;
    case "html":
      return "HTML";
    case "xml":
      return "XML";
    case "svg":
      return "SVG";
    case "python":
      return "Python";
    case "shell":
      return gt`Shell`;
    case "powershell":
      return "PowerShell";
    case "yaml":
      return "YAML";
    case "toml":
      return "TOML";
    case "ini":
      return "INI";
    case "env":
      return gt`Environment`;
    case "markdown":
      return "Markdown";
    case "mdx":
      return "MDX";
    case "text":
      return gt`Plain text`;
  }
}

function commandTone(state: CommandResultState): "ok" | "err" | "warn" | undefined {
  switch (state) {
    case "passed":
      return "ok";
    case "failed":
      return "err";
    case "running":
      return "warn";
    case "stopped":
      return undefined;
  }
}

function HarborFileTree({
  environmentId,
  cwd,
  projectTitle,
  hostLabel,
  branch,
  changedCount,
  changedStatuses,
  activePath,
  onSelectFile,
}: {
  readonly environmentId: HarborProps["threadRef"]["environmentId"];
  readonly cwd: string;
  readonly projectTitle: string;
  readonly hostLabel: string;
  readonly branch: string | null;
  readonly changedCount: number | null;
  readonly changedStatuses: ReadonlyMap<string, "M" | "!">;
  readonly activePath: string | null;
  readonly onSelectFile: (path: string) => void;
}) {
  const gt = useGT();
  const directory = useDirectoryEntries(environmentId, cwd);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const lastAncestorKeyRef = useRef<string | null>(null);
  const ancestors = parentDirectories(activePath);
  const ancestorSet = new Set(ancestors);

  const isDirExpanded = (dirPath: string) =>
    expanded.has(dirPath) || (ancestorSet.has(dirPath) && !collapsed.has(dirPath));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads ancestor folders from the host once per selected file path
  useEffect(() => {
    if (!activePath || !activePath.includes("/")) return;
    const key = `${environmentId}\0${cwd}\0${activePath}`;
    if (lastAncestorKeyRef.current === key) return;
    lastAncestorKeyRef.current = key;
    const controller = new AbortController();
    void loadFileAncestors(activePath, (dirPath) => directory.load(dirPath), {
      signal: controller.signal,
    });
    return () => controller.abort();
  });

  const visibleEntries = buildVisibleTreeEntries(directory.entries, isDirExpanded);

  const toggleDirectory = (dirPath: string) => {
    const currentlyOpen = isDirExpanded(dirPath);
    if (currentlyOpen) {
      setExpanded((prev) => {
        if (!prev.has(dirPath)) return prev;
        const next = new Set(prev);
        next.delete(dirPath);
        return next;
      });
      setCollapsed((prev) => new Set(prev).add(dirPath));
      return;
    }
    setCollapsed((prev) => {
      if (!prev.has(dirPath)) return prev;
      const next = new Set(prev);
      next.delete(dirPath);
      return next;
    });
    setExpanded((prev) => new Set(prev).add(dirPath));
    void directory.load(dirPath);
  };

  return (
    <aside className="hw-files" aria-label={gt`Project files`}>
      <div className="hw-files-head">
        <span className="hw-files-title">{projectTitle}</span>
        <span className="hw-tag hw-tag-small">
          <Monitor size={11} aria-hidden="true" />
          <span className="hw-host-chip-text">{hostLabel}</span>
        </span>
        <button
          type="button"
          className="hw-icon-btn"
          aria-label={gt`Refresh files`}
          disabled={directory.isPending}
          onClick={directory.refresh}
        >
          <RefreshCw size={12} aria-hidden="true" />
        </button>
      </div>
      <div className="hw-tree-scroll">
        {directory.error ? (
          <div className="hw-tree-empty">
            <p className="hw-error" role="alert">
              {directory.error}
            </p>
            <button type="button" className="hw-inline-btn" onClick={directory.refresh}>
              {gt`Retry`}
            </button>
          </div>
        ) : !directory.ready && directory.isPending ? (
          <p className="hw-tree-empty">{gt`Loading workspace entries...`}</p>
        ) : visibleEntries.length === 0 ? (
          <p className="hw-tree-empty">{gt`No files found in this folder.`}</p>
        ) : (
          <ul className="hw-tree" role="tree" aria-label={projectTitle}>
            {visibleEntries.map((entry: ProjectEntry) => {
              const depth = entry.path.split("/").length - 1;
              const { name } = splitDisplayPath(entry.path);
              const isDir = entry.kind === "directory";
              const isOpen = isDir && isDirExpanded(entry.path);
              const isActive = !isDir && activePath === entry.path;
              const changeFlag = isDir ? undefined : changedStatuses.get(entry.path);
              return (
                <li key={entry.path} role="none">
                  <button
                    type="button"
                    role="treeitem"
                    aria-level={depth + 1}
                    aria-expanded={isDir ? isOpen : undefined}
                    aria-selected={!isDir ? isActive : undefined}
                    className="hw-tree-btn"
                    data-active={isActive || undefined}
                    style={{ "--hw-depth": depth } as CSSProperties}
                    onClick={() => {
                      if (isDir) {
                        toggleDirectory(entry.path);
                      } else {
                        onSelectFile(entry.path);
                      }
                    }}
                  >
                    {isDir ? (
                      <>
                        {isOpen ? (
                          <ChevronDown size={13} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={13} aria-hidden="true" />
                        )}
                        {isOpen ? (
                          <FolderOpen size={13} aria-hidden="true" />
                        ) : (
                          <Folder size={13} aria-hidden="true" />
                        )}
                      </>
                    ) : isTestFilePath(entry.path) ? (
                      <FlaskConical size={13} aria-hidden="true" />
                    ) : (
                      <FileCode2 size={13} aria-hidden="true" />
                    )}
                    <span className="hw-tree-label">{name}</span>
                    {changeFlag ? (
                      <em className="hw-tree-flag" data-conflict={changeFlag === "!" || undefined}>
                        {changeFlag}
                      </em>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="hw-files-foot">
        <GitBranch size={13} aria-hidden="true" />
        <span className="hw-mono hw-branch-name">{branch ?? gt`No branch`}</span>
        <span className="hw-grow" />
        {changedCount !== null ? (
          <span className="hw-dim hw-changed-count">{gt`${{ count: changedCount }} changed`}</span>
        ) : null}
      </div>
    </aside>
  );
}

function HarborOfflineFileTree({
  projectTitle,
  hostLabel,
  branch,
  changedCount,
  message,
  onAction,
  actionLabel,
}: {
  readonly projectTitle: string;
  readonly hostLabel: string;
  readonly branch: string | null;
  readonly changedCount: number | null;
  readonly message: string;
  readonly onAction?: () => void;
  readonly actionLabel?: string;
}) {
  const gt = useGT();
  return (
    <aside className="hw-files" aria-label={gt`Project files`}>
      <div className="hw-files-head">
        <span className="hw-files-title">{projectTitle}</span>
        <span className="hw-tag hw-tag-small">
          <Monitor size={11} aria-hidden="true" />
          <span className="hw-host-chip-text">{hostLabel}</span>
        </span>
      </div>
      <div className="hw-tree-scroll">
        <div className="hw-tree-empty">
          <p>{message}</p>
          {onAction && actionLabel ? (
            <button type="button" className="hw-inline-btn" onClick={onAction}>
              {actionLabel}
            </button>
          ) : null}
        </div>
      </div>
      <div className="hw-files-foot">
        <GitBranch size={13} aria-hidden="true" />
        <span className="hw-mono hw-branch-name">{branch ?? gt`No branch`}</span>
        <span className="hw-grow" />
        {changedCount !== null ? (
          <span className="hw-dim hw-changed-count">{gt`${{ count: changedCount }} changed`}</span>
        ) : null}
      </div>
    </aside>
  );
}

function HarborCodePane({
  props,
  cwd,
  activeFile,
  canReadFiles,
  changedStatuses,
  onSelectLine,
}: {
  readonly props: HarborProps;
  readonly cwd: string;
  readonly activeFile: HarborFile | null;
  readonly canReadFiles: boolean;
  readonly changedStatuses: ReadonlyMap<string, "M" | "!">;
  readonly onSelectLine: (path: string, line: number) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { machine, threadRef, evidence, onChat, onScreen, onSettings } = props;
  const activePath = activeFile?.path ?? null;
  const activeLine = activeFile?.line ?? null;
  const fileQuery = useProjectFileQuery(
    threadRef.environmentId,
    cwd,
    activePath,
    machine.connected && canReadFiles && activePath !== null,
    m,
  );
  const codeRef = useRef<HTMLDivElement>(null);
  const language = activePath ? resolveSourceLanguage(activePath) : null;
  const fileContents = fileQuery.data?.contents ?? null;
  const codeWindow =
    fileContents !== null && language
      ? buildCodeWindow(fileContents, language.lang, activeLine)
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the selected source line into view when file or line changes
  useEffect(() => {
    const container = codeRef.current;
    if (!container || activeLine === null || !codeWindow) return;
    const target = container.querySelector<HTMLElement>(`[data-line="${activeLine}"]`);
    if (!target) return;
    const top = Math.max(
      0,
      target.offsetTop - container.clientHeight / 2 + target.offsetHeight / 2,
    );
    container.scrollTo({ top });
  }, [activeLine, codeWindow]);

  const fileName = activePath ? splitDisplayPath(activePath).name : gt`Files`;
  const changeFlag = activePath ? changedStatuses.get(activePath) : undefined;
  const lastEvidenceLine =
    activePath !== null &&
    evidence.lastFile !== null &&
    normalizeWorkspaceFilePath(evidence.lastFile.path, cwd) === activePath
      ? evidence.lastFile.line
      : null;

  const statusText = !machine.connected
    ? gt`Offline`
    : !canReadFiles
      ? gt`Access required`
      : fileQuery.isPending && activePath
        ? gt`Reading from ${{ host: machine.label }}...`
        : fileQuery.data
          ? fileQuery.data.truncated
            ? gt`Truncated · ${{ size: formatByteSize(fileQuery.data.byteLength) }}`
            : gt`${{ size: formatByteSize(fileQuery.data.byteLength) }} on ${{ host: machine.label }}`
          : null;

  return (
    <div className="hw-editor">
      <div className="hw-ed-head">
        <span className="hw-ed-tab">
          <FileCode2 size={13} aria-hidden="true" />
          <span className="hw-ed-tab-name">{fileName}</span>
          {changeFlag ? <em>{changeFlag}</em> : null}
        </span>
        {activePath ? (
          <span className="hw-crumbs hw-mono">{formatBreadcrumbs(activePath)}</span>
        ) : null}
        <span className="hw-grow" />
        {statusText ? <span className="hw-dim hw-ed-status">{statusText}</span> : null}
      </div>

      {!machine.connected ? (
        <div className="hw-empty">
          <h3>{gt`${{ host: machine.label }} is offline`}</h3>
          <p>{gt`Reconnect to read live file contents from ${{ host: machine.label }}.`}</p>
          <div className="hw-empty-actions">
            <button type="button" className="hw-inline-btn" onClick={() => onScreen("routes")}>
              {gt`Check routes`}
            </button>
            <button type="button" className="hw-inline-btn" onClick={() => onChat("files")}>
              {gt`Open in chat`}
            </button>
          </div>
        </div>
      ) : !canReadFiles ? (
        <div className="hw-empty">
          <h3>{gt`Filesystem read access required`}</h3>
          <p>
            {gt`This device cannot read source files on ${{ host: machine.label }} with its current permissions.`}
          </p>
          <div className="hw-empty-actions">
            <button type="button" className="hw-inline-btn" onClick={() => onSettings("access")}>
              {gt`Review access`}
            </button>
            <button type="button" className="hw-inline-btn" onClick={() => onChat("files")}>
              {gt`Open in chat`}
            </button>
          </div>
        </div>
      ) : !activePath ? (
        <div className="hw-empty">
          <h3>{gt`Select a file to inspect`}</h3>
          <p>
            {gt`Choose a file from the tree on ${{ host: machine.label }} to read its source here.`}
          </p>
          <div className="hw-empty-actions">
            <button type="button" className="hw-inline-btn" onClick={() => onChat("files")}>
              {gt`Open in chat`}
            </button>
          </div>
        </div>
      ) : fileQuery.isPending && !fileQuery.data ? (
        <div className="hw-empty">
          <p>{gt`Loading ${{ path: activePath }} from ${{ host: machine.label }}...`}</p>
        </div>
      ) : fileQuery.error && !fileQuery.data ? (
        <div className="hw-empty">
          <h3>{gt`Unable to show ${{ name: fileName }}`}</h3>
          <p className="hw-error" role="alert">
            {fileQuery.readError?.failure === "binary_file"
              ? gt`This file is binary and cannot be shown as source text.`
              : fileQuery.isNotFile
                ? gt`This path is not a regular file.`
                : fileQuery.error}
          </p>
          <div className="hw-empty-actions">
            <button type="button" className="hw-inline-btn" onClick={fileQuery.refresh}>
              {gt`Retry`}
            </button>
            <button type="button" className="hw-inline-btn" onClick={() => onChat("files")}>
              {gt`Open in chat`}
            </button>
          </div>
        </div>
      ) : codeWindow && codeWindow.lines.length > 0 ? (
        <div className="hw-code" ref={codeRef} aria-label={activePath}>
          {codeWindow.truncatedTop ? (
            <div className="hw-code-window-note">
              <span>
                {gt`Showing lines ${{ start: codeWindow.startLine }}–${{ end: codeWindow.startLine + codeWindow.lines.length - 1 }} of ${{ total: codeWindow.totalLines }}`}
              </span>
              <button
                type="button"
                className="hw-inline-btn hw-inline-btn-quiet"
                onClick={() => onChat("files")}
              >
                {gt`Open full file in chat`}
              </button>
            </div>
          ) : null}
          {codeWindow.lines.map((line) => {
            const isHot = activeLine === line.number;
            const showAgentBadge =
              isHot &&
              evidence.agent.trim().length > 0 &&
              lastEvidenceLine !== null &&
              lastEvidenceLine === line.number;
            return (
              <div
                key={line.number}
                className="hw-ln"
                data-line={line.number}
                data-hot={isHot || undefined}
              >
                <button
                  type="button"
                  className="hw-num"
                  aria-label={gt`Select line ${{ line: line.number }}`}
                  aria-pressed={isHot}
                  onClick={() => onSelectLine(activePath, line.number)}
                >
                  {line.number}
                </button>
                <code>
                  {line.tokens.length === 0
                    ? " "
                    : line.tokens.map((token) =>
                        token.kind === "plain" ? (
                          token.text
                        ) : (
                          <span key={token.start} className={`hw-k-${token.kind}`}>
                            {token.text}
                          </span>
                        ),
                      )}
                </code>
                {showAgentBadge ? (
                  <span className="hw-blame">
                    <Bot size={12} aria-hidden="true" />
                    {evidence.agent}
                  </span>
                ) : null}
              </div>
            );
          })}
          {codeWindow.truncatedBottom ? (
            <div className="hw-code-window-note">
              <span>
                {gt`Lines ${{ start: codeWindow.startLine + codeWindow.lines.length }}–${{ total: codeWindow.totalLines }} hidden in preview.`}
              </span>
              <button
                type="button"
                className="hw-inline-btn hw-inline-btn-quiet"
                onClick={() => onChat("files")}
              >
                {gt`Open full file in chat`}
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="hw-empty">
          <p>{gt`This file is empty.`}</p>
        </div>
      )}

      <div className="hw-ed-foot hw-mono">
        <span className="hw-ed-foot-item">
          {activeLine !== null ? gt`Ln ${{ line: activeLine }}` : gt`No line selected`}
        </span>
        {codeWindow ? (
          <span className="hw-ed-foot-item">{gt`${{ count: codeWindow.totalLines }} lines`}</span>
        ) : null}
        {language ? (
          <span className="hw-ed-foot-item">{languageLabel(language.labelId, gt)}</span>
        ) : null}
        <span className="hw-grow" />
        <span className="hw-ed-foot-item">
          <Monitor size={11} aria-hidden="true" />
          {machine.platform ? `${machine.label} · ${machine.platform}` : machine.label}
        </span>
        <button
          type="button"
          className="hw-inline-btn hw-inline-btn-quiet"
          onClick={() => {
            if (activePath && canReadFiles) {
              useRightPanelStore.getState().openFile(threadRef, activePath);
            }
            onChat("files");
          }}
        >
          {gt`Open in chat`}
        </button>
      </div>
    </div>
  );
}

function HarborTerminalPane({
  props,
  sessions,
  canReadTerminal,
  canOperateTerminal,
}: {
  readonly props: HarborProps;
  readonly sessions: ReturnType<typeof useKnownTerminalSessions>;
  readonly canReadTerminal: boolean;
  readonly canOperateTerminal: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { machine, threadRef, onChat, onSettings } = props;
  const timeline = useTimelineVisibleTurnItems(threadRef);
  const commands = recentCommandItems(timeline, threadRef.threadId);
  const rightPanelSurfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  const [toggledCommand, setToggledCommand] = useState<{
    readonly id: string;
    readonly open: boolean;
  } | null>(null);

  const defaultExpandedId = commands[0]?.sourceItemId ?? null;
  const isCommandExpanded = (id: string) =>
    toggledCommand?.id === id ? toggledCommand.open : id === defaultExpandedId;

  const panelSurfaceByTerminalId = new Map<string, string>();
  for (const surface of rightPanelSurfaces) {
    if (surface.kind !== "terminal") continue;
    for (const terminalId of surface.terminalIds) {
      panelSurfaceByTerminalId.set(terminalId, surface.id);
    }
  }

  const openSessionInChat = (terminalId: string) => {
    const surfaceId = panelSurfaceByTerminalId.get(terminalId);
    if (surfaceId) {
      useRightPanelStore.getState().activateTerminal(threadRef, surfaceId, terminalId);
    } else if (canOperateTerminal) {
      const store = useTerminalUiStateStore.getState();
      store.setActiveTerminal(threadRef, terminalId);
      store.setTerminalOpen(threadRef, true);
    }
    onChat("terminal");
  };

  return (
    <div className="hw-editor">
      <div className="hw-ed-head">
        <span className="hw-ed-tab">
          <SquareTerminal size={13} aria-hidden="true" />
          <span className="hw-ed-tab-name">{gt`Terminal`}</span>
        </span>
        <span className="hw-crumbs hw-mono">
          {gt`${{ count: sessions?.length ?? 0 }} sessions`}
        </span>
        <span className="hw-grow" />
        {canReadTerminal && !canOperateTerminal ? (
          <span className="hw-tag hw-tag-small hw-tag-ochre">{gt`Read only`}</span>
        ) : null}
        <button
          type="button"
          className="hw-inline-btn hw-inline-btn-quiet"
          onClick={() => onChat("terminal")}
        >
          {gt`Open in chat`}
        </button>
      </div>

      <div className="hw-term-body">
        {!canReadTerminal ? (
          <div className="hw-notice" role="status">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{gt`Terminal access is required to inspect live shells on this host.`}</span>
            <button type="button" className="hw-inline-btn" onClick={() => onSettings("access")}>
              {gt`Review access`}
            </button>
          </div>
        ) : !machine.connected ? (
          <p className="hw-term-note">
            {gt`${{ host: machine.label }} is offline. Reconnect to view live terminal sessions.`}
          </p>
        ) : (
          <section className="hw-term-section" aria-label={gt`Active shells`}>
            <h3 className="hw-term-subhead">{gt`Persistent shells`}</h3>
            {sessions && sessions.length > 0 ? (
              <ul className="hw-term-list">
                {sessions.map((session) => {
                  const terminalId = session.target.terminalId;
                  const summary = session.state.summary;
                  const label = resolveTerminalSessionLabel(terminalId, summary ?? null, messages);
                  const mountedInPanel = panelSurfaceByTerminalId.has(terminalId);
                  const isActive =
                    mountedInPanel ||
                    (terminalUiState.terminalOpen &&
                      terminalUiState.activeTerminalId === terminalId);
                  return (
                    <li key={terminalId}>
                      <button
                        type="button"
                        className="hw-term-row"
                        onClick={() => openSessionInChat(terminalId)}
                      >
                        <SquareTerminal size={14} aria-hidden="true" />
                        <span className="hw-term-row-main">
                          <span className="hw-term-row-name">{label}</span>
                          {summary?.cwd ? (
                            <span className="hw-term-row-cwd hw-mono">{summary.cwd}</span>
                          ) : null}
                        </span>
                        <span
                          className={
                            summary?.hasRunningSubprocess
                              ? "hw-tag hw-tag-small hw-tag-green"
                              : "hw-tag hw-tag-small"
                          }
                        >
                          {summary?.hasRunningSubprocess
                            ? gt`Running`
                            : isActive
                              ? gt`Open in chat`
                              : gt`Focus`}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="hw-term-note">
                {gt`No active shells are mounted for this thread. Open the terminal in chat to start one.`}
              </p>
            )}
          </section>
        )}

        <section className="hw-term-section" aria-label={gt`Command output`}>
          <h3 className="hw-term-subhead">{gt`Recent commands`}</h3>
          {commands.length === 0 ? (
            <p className="hw-term-note">{gt`No commands recorded in this thread yet.`}</p>
          ) : (
            <ul className="hw-term-list">
              {commands.map((entry) => {
                const item = entry.item;
                const state = commandResultState(item);
                const output = commandItemOutput(item)?.trim() ?? "";
                const expanded = isCommandExpanded(entry.sourceItemId);
                return (
                  <li key={entry.sourceItemId} className="hw-cmd-card">
                    <button
                      type="button"
                      className="hw-cmd-toggle"
                      aria-expanded={expanded}
                      onClick={() =>
                        setToggledCommand({
                          id: entry.sourceItemId,
                          open: !expanded,
                        })
                      }
                    >
                      {expanded ? (
                        <ChevronDown size={13} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={13} aria-hidden="true" />
                      )}
                      <code>{commandDisplayText(item.input)}</code>
                      <span className="hw-cmd-state" data-tone={commandTone(state)}>
                        {isHarborCommandPending(item.status)
                          ? gt`Pending`
                          : item.status === "idle"
                            ? gt`Idle`
                            : commandStateLabel(state, gt)}
                        {item.exitCode !== undefined ? ` · ${item.exitCode}` : ""}
                      </span>
                    </button>
                    {expanded ? (
                      <pre className="hw-cmd-out">
                        {output ||
                          (item.outputOmitted
                            ? gt`Full output is available in chat.`
                            : gt`No output captured.`)}
                      </pre>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="hw-term-note">
            {gt`Command history is read-only here and never re-runs automatically.`}
          </p>
        </section>
      </div>

      <div className="hw-ed-foot hw-mono">
        <span className="hw-ed-foot-item">
          <Monitor size={11} aria-hidden="true" />
          {machine.platform ? `${machine.label} · ${machine.platform}` : machine.label}
        </span>
        <span className="hw-grow" />
        <button
          type="button"
          className="hw-inline-btn hw-inline-btn-quiet"
          onClick={() => onChat("terminal")}
        >
          {gt`Open terminal in chat`}
        </button>
      </div>
    </div>
  );
}

function HarborInspector({
  props,
  agentName,
  activeFile,
  previewLocation,
  terminalSummary,
}: {
  readonly props: HarborProps;
  readonly agentName: string;
  readonly activeFile: HarborFile | null;
  readonly previewLocation: string | null;
  readonly terminalSummary: string;
}) {
  const gt = useGT();
  const { machine, viewer, connection, evidence, receipt, previewSrc, onChat, onTool } = props;
  const routeStatus =
    formatRouteStatus(connection, machine.route, machine.connected) ?? gt`Offline`;
  const connectionLabel = !machine.connected
    ? gt`Offline`
    : connection.busy
      ? gt`Checking...`
      : gt`Connected`;
  const safePreviewSrc = isSafePreviewDataUrl(previewSrc);
  const away = buildAwayCounts(evidence, props.sinceMs);
  const awayParts: string[] = [];
  if (away.messageCount > 0) {
    awayParts.push(
      gt`${plural(
        { count: away.messageCount },
        {
          one: part`${n} message`,
          other: part`${n} messages`,
        },
      )}`,
    );
  }
  if (away.hasCommand) {
    awayParts.push(gt`a command update`);
  }
  if (away.hasApproval) {
    awayParts.push(gt`1 approval request`);
  }
  const awaySummary =
    awayParts.length <= 1
      ? (awayParts[0] ?? "")
      : awayParts.length === 2
        ? gt`${{ first: awayParts[0]! }} and ${{ second: awayParts[1]! }}`
        : gt`${{ first: awayParts[0]! }}, ${{ second: awayParts[1]! }} and ${{ third: awayParts[2]! }}`;

  return (
    <aside className="hw-insp" aria-label={gt`Where this runs`}>
      <h2 className="hw-h3">{gt`Where this runs`}</h2>
      <div className="hw-link">
        <div className="hw-ldev-viewer">
          <MachineArt kind="laptop" tone={machine.connected ? "active" : "offline"} />
        </div>
        <div className="hw-link-mid" data-offline={!machine.connected || undefined}>
          <span className="hw-mono">{routeStatus}</span>
          <i aria-hidden="true" />
          <span className="hw-dim">{connectionLabel}</span>
        </div>
        <div className="hw-ldev-host">
          <MachineArt kind={machine.kind} tone={machineArtTone(machine)} />
        </div>
      </div>
      <div className="hw-link-names">
        <span>
          <b>{viewer}</b>
          {gt`You’re here`}
        </span>
        <span className="hw-r">
          <b>{machine.label}</b>
          {gt`Host`}
        </span>
      </div>

      <ul className="hw-where">
        <li>
          <button type="button" className="hw-where-btn" onClick={() => onChat("agent")}>
            <Bot size={15} aria-hidden="true" />
            <span className="hw-w-k">{gt`Agent`}</span>
            <span className="hw-w-v">{evidence.agent || agentName}</span>
            <span className="hw-w-h">
              <Monitor size={12} aria-hidden="true" />
              <span className="hw-host-chip-text">{machine.label}</span>
            </span>
          </button>
        </li>
        <li>
          <button type="button" className="hw-where-btn" onClick={() => onTool("files")}>
            <FileCode2 size={15} aria-hidden="true" />
            <span className="hw-w-k">{gt`File`}</span>
            <span className="hw-w-v">
              {activeFile ? splitDisplayPath(activeFile.path).name : gt`None selected`}
            </span>
            <span className="hw-w-h">
              <Monitor size={12} aria-hidden="true" />
              <span className="hw-host-chip-text">{machine.label}</span>
            </span>
          </button>
        </li>
        <li>
          <button type="button" className="hw-where-btn" onClick={() => onTool("preview")}>
            <Globe size={15} aria-hidden="true" />
            <span className="hw-w-k">{gt`Preview`}</span>
            <span className="hw-w-v">{previewLocation ?? gt`None active`}</span>
            <span className="hw-w-h">
              <Monitor size={12} aria-hidden="true" />
              <span className="hw-host-chip-text">{machine.label}</span>
            </span>
          </button>
        </li>
        <li>
          <button type="button" className="hw-where-btn" onClick={() => onTool("terminal")}>
            <SquareTerminal size={15} aria-hidden="true" />
            <span className="hw-w-k">{gt`Terminal`}</span>
            <span className="hw-w-v">{terminalSummary}</span>
            <span className="hw-w-h">
              <Monitor size={12} aria-hidden="true" />
              <span className="hw-host-chip-text">{machine.label}</span>
            </span>
          </button>
        </li>
      </ul>

      <button type="button" className="hw-thumb" onClick={() => onTool("preview")}>
        {safePreviewSrc ? (
          <img
            className="hw-thumb-img"
            src={safePreviewSrc}
            alt={props.previewName ?? gt`Preview snapshot`}
          />
        ) : (
          <div className="hw-thumb-empty">
            <b>{previewLocation ?? gt`No preview snapshot`}</b>
            <span>{gt`Open Preview to inspect ${{ host: machine.label }}`}</span>
          </div>
        )}
        {safePreviewSrc && <span className="hw-live">{gt`Saved`}</span>}
      </button>

      {away.hasAny ? (
        <p className="hw-away">
          <History size={14} aria-hidden="true" />
          <span>
            <b>{gt`While you were away`}</b>
            {awaySummary}
          </span>
        </p>
      ) : receipt ? (
        <p className="hw-away">
          <History size={14} aria-hidden="true" />
          <span>
            <b>{gt`Latest receipt`}</b>
            {receipt}
          </span>
        </p>
      ) : (
        <p className="hw-away">
          <History size={14} aria-hidden="true" />
          <span>
            <b>{gt`Status`}</b>
            {machine.connected
              ? gt`Connected to ${{ host: machine.label }}`
              : gt`Offline from ${{ host: machine.label }}`}
          </span>
        </p>
      )}
    </aside>
  );
}

export function HarborWorkspace(props: HarborProps) {
  const gt = useGT();
  const messages = useMessages();
  const tabPrefix = useId();
  const tabRefs = useRef<Partial<Record<HarborWorkspaceTab, HTMLButtonElement | null>>>({});
  const {
    machine,
    project,
    thread,
    threadRef,
    tool,
    viewer,
    evidence,
    file,
    onFile,
    onTool,
    onScreen,
    onSettings,
  } = props;

  const activeTab = resolveActiveWorkspaceTab(tool);
  const [previewToolbar, setPreviewToolbar] = useState<HTMLDivElement | null>(null);
  const canReadFiles = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const canReadOrchestration = useEnvironmentScope(
    threadRef.environmentId,
    AuthOrchestrationReadScope,
  );
  const canReadTerminal = useEnvironmentScope(threadRef.environmentId, AuthTerminalReadScope);
  const canOperateTerminal = useEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope);

  const cwd = projectScriptCwd({
    project: { cwd: project.workspaceRoot },
    worktreePath: thread.worktreePath ?? null,
  });

  const vcsQuery = useEnvironmentQuery(
    machine.connected && canReadOrchestration
      ? vcsEnvironment.status({
          environmentId: threadRef.environmentId,
          input: { cwd },
        })
      : null,
  );
  const workingTreeFiles: ReadonlyArray<WorkingTreeFileStat> =
    vcsQuery.data?.workingTree.files ?? [];
  const staging: ReadonlyArray<WorkingTreeStagingEntry> | undefined =
    vcsQuery.data?.workingTree.staging;
  const changedStatuses = buildChangedStatusMap(workingTreeFiles, staging);
  const branch = vcsQuery.data?.refName ?? thread.branch;
  const changedCount = vcsQuery.data ? workingTreeFiles.length : null;

  const visibleTurnItems = useThreadVisibleTurnItems(threadRef);
  const latestChanged = latestChangedFile({
    turnItems: visibleTurnItems,
    workingTreeFiles,
    workspaceRoot: cwd,
  });
  const fallbackFile: HarborFile | null =
    evidence.lastFile ?? (latestChanged ? { path: latestChanged.path, line: null } : null);
  const activeFile = resolveSelectedWorkspaceFile(file, fallbackFile, cwd);

  const providersByEnvironment = useEnvironmentProviders();
  const serverConfig = machine.environment.serverConfig;
  const derivedProviders = deriveProviderInstanceEntries(
    providersByEnvironment.get(machine.id) ?? [],
  );
  const providerEntries = serverConfig
    ? applyProviderInstanceSettings(derivedProviders, serverConfig.settings, null)
    : derivedProviders;
  const providerEntry =
    providerEntries.find((entry) => entry.instanceId === thread.providerInstanceId) ?? null;
  const agentName =
    providerEntry?.displayName ??
    thread.runtime?.providerName ??
    thread.modelSelection.model ??
    gt`Agent`;

  const sessions = useKnownTerminalSessions({
    environmentId: machine.connected && canReadTerminal ? threadRef.environmentId : null,
    threadId: threadRef.threadId,
  });
  const runningSession = sessions?.find((session) => session.state.summary?.hasRunningSubprocess);
  const firstSession = runningSession ?? sessions?.[0] ?? null;
  const terminalSummary = !canReadTerminal
    ? gt`Access required`
    : !machine.connected
      ? gt`Offline`
      : firstSession
        ? resolveTerminalSessionLabel(
            firstSession.target.terminalId,
            firstSession.state.summary ?? null,
            messages,
          )
        : gt`None active`;

  const threadKey = scopedThreadKey(threadRef);

  const handleSelectFile = (rawPath: string) => {
    const safePath = normalizeWorkspaceFilePath(rawPath, cwd);
    if (!safePath) return;
    onFile({
      path: safePath,
      line: activeFile?.path === safePath ? activeFile.line : null,
    });
  };

  const handleSelectLine = (path: string, line: number) => {
    onFile({ path, line });
  };

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    current: HarborWorkspaceTab,
  ) => {
    const index = TAB_ORDER.indexOf(current);
    let nextIndex = -1;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % TAB_ORDER.length;
    else if (event.key === "ArrowLeft")
      nextIndex = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = TAB_ORDER.length - 1;
    else return;
    event.preventDefault();
    const targetTab = TAB_ORDER[nextIndex];
    if (targetTab) tabRefs.current[targetTab]?.focus();
  };

  const activeTabDomId = `${tabPrefix}-${activeTab}`;
  const previewAddress = props.previewName || gt`No preview open`;

  return (
    <section data-harbor-ws="" data-tool={activeTab}>
      <div className="hw-tabs">
        <div className="hw-tablist" role="tablist" aria-label={gt`Workspace views`}>
          <button
            ref={(el) => {
              tabRefs.current.files = el;
            }}
            id={`${tabPrefix}-files`}
            type="button"
            role="tab"
            className="hw-tab"
            aria-selected={activeTab === "files"}
            tabIndex={activeTab === "files" ? 0 : -1}
            onClick={() => onTool("files")}
            onKeyDown={(event) => handleTabKeyDown(event, "files")}
          >
            <FileCode2 size={14} aria-hidden="true" />
            {gt`Files`}
          </button>
          <button
            ref={(el) => {
              tabRefs.current.preview = el;
            }}
            id={`${tabPrefix}-preview`}
            type="button"
            role="tab"
            className="hw-tab"
            aria-selected={activeTab === "preview"}
            tabIndex={activeTab === "preview" ? 0 : -1}
            onClick={() => onTool("preview")}
            onKeyDown={(event) => handleTabKeyDown(event, "preview")}
          >
            <PanelsTopLeft size={14} aria-hidden="true" />
            {gt`Preview`}
          </button>
          <button
            ref={(el) => {
              tabRefs.current.terminal = el;
            }}
            id={`${tabPrefix}-terminal`}
            type="button"
            role="tab"
            className="hw-tab"
            aria-selected={activeTab === "terminal"}
            tabIndex={activeTab === "terminal" ? 0 : -1}
            onClick={() => onTool("terminal")}
            onKeyDown={(event) => handleTabKeyDown(event, "terminal")}
          >
            <SquareTerminal size={14} aria-hidden="true" />
            {gt`Terminal`}
          </button>
        </div>

        {activeTab === "preview" ? (
          <>
            <span className="hw-addr hw-mono">
              <Globe size={13} aria-hidden="true" />
              <span className="hw-addr-text">{previewAddress}</span>
            </span>
            <span className="hw-grow" />
            <div ref={setPreviewToolbar} data-harbor-preview-toolbar="" />
            {!machine.connected ? (
              <span className="hw-tag hw-tag-terra">
                <WifiOff size={13} aria-hidden="true" />
                {gt`Offline`}
              </span>
            ) : (
              <span className="hw-tag">
                <Monitor size={13} aria-hidden="true" />
                {gt`Host: ${{ host: machine.label }}`}
              </span>
            )}
            {activeFile ? (
              <span className="hw-tag">
                <LocateFixed size={13} aria-hidden="true" />
                {splitDisplayPath(activeFile.path).name}
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span className="hw-grow" />
            <span className="hw-runs">
              <MapPin size={13} aria-hidden="true" />
              {gt`You’re on`} <b>{viewer}</b>
              <span className="hw-arrow" aria-hidden="true">
                <MoveRight size={14} />
              </span>
              {gt`everything below runs on`} <b>{machine.label}</b>
            </span>
          </>
        )}
      </div>

      {activeTab === "preview" ? (
        <div className="hw-preview-slot" role="tabpanel" aria-labelledby={activeTabDomId}>
          <HarborPreview {...props} toolbar={previewToolbar} />
        </div>
      ) : (
        <div className="hw-ws" role="tabpanel" aria-labelledby={activeTabDomId}>
          {machine.connected && canReadFiles ? (
            <HarborFileTree
              key={`${threadRef.environmentId}:${cwd}`}
              environmentId={threadRef.environmentId}
              cwd={cwd}
              projectTitle={project.title}
              hostLabel={machine.label}
              branch={branch}
              changedCount={changedCount}
              changedStatuses={changedStatuses}
              activePath={activeFile?.path ?? null}
              onSelectFile={handleSelectFile}
            />
          ) : (
            <HarborOfflineFileTree
              projectTitle={project.title}
              hostLabel={machine.label}
              branch={branch}
              changedCount={changedCount}
              message={
                !machine.connected
                  ? gt`${{ host: machine.label }} is offline. Reconnect to browse files.`
                  : gt`Filesystem read access is required to browse files on this host.`
              }
              onAction={() => (!machine.connected ? onScreen("routes") : onSettings("access"))}
              actionLabel={!machine.connected ? gt`Check routes` : gt`Review access`}
            />
          )}

          {activeTab === "terminal" ? (
            <HarborTerminalPane
              key={`terminal:${threadKey}`}
              props={props}
              sessions={sessions}
              canReadTerminal={canReadTerminal}
              canOperateTerminal={canOperateTerminal}
            />
          ) : (
            <HarborCodePane
              key={`code:${threadRef.environmentId}:${cwd}`}
              props={props}
              cwd={cwd}
              activeFile={activeFile}
              canReadFiles={canReadFiles}
              changedStatuses={changedStatuses}
              onSelectLine={handleSelectLine}
            />
          )}

          <HarborInspector
            props={props}
            agentName={agentName}
            activeFile={activeFile}
            previewLocation={props.previewName}
            terminalSummary={terminalSummary}
          />
        </div>
      )}
    </section>
  );
}
