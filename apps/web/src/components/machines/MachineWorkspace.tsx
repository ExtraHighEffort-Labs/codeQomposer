import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type ProjectEntry,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import {
  isPreviewUrlNormalizationError,
  normalizePreviewUrl,
  resolveAddressBarInput,
  resolveSearchUrlTemplate,
} from "@t3tools/shared/preview";
import { projectScriptCwd, resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { parseUrl } from "@t3tools/shared/url";
import { useGT, useMessages, plural, part, n as gtCount } from "gt-react";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode,
  Folder,
  FolderOpen,
  Globe,
  Laptop,
  Maximize2,
  Minimize2,
  Monitor,
  Plus,
  Smartphone,
  RefreshCw,
  Server,
  SquareTerminal,
} from "lucide-react";
import { type CSSProperties, type FormEvent, useState } from "react";

import { resolveExternalServerUrl } from "~/browser/browserTargetResolver";
import { isBrowserSettingsReadError } from "~/browser/openFileInPreview";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { useThreadRecentHistory } from "~/browserHistoryStore";
import { isElectron } from "~/env";
import { getClientSettings, useEnvironmentSettings } from "~/hooks/useSettings";
import { useThreadPreviewState } from "~/previewStateStore";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useThreadVisibleTurnItems, useTimelineVisibleTurnItems } from "~/state/entities";
import { WorkspaceBrowserPreview } from "../files/FilePreviewPanel";
import { deriveWorkspaceMutationId } from "@t3tools/client-runtime/state/threads";
import { useEnvironmentProviders } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useKnownTerminalSessions } from "~/state/terminalSessions";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "~/terminalUiStateStore";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { useDirectoryEntries } from "../files/useDirectoryEntries";
import { openDiscoveredPort } from "../preview/openDiscoveredPort";
import { openPreviewSession } from "../preview/openPreviewSession";
import { getConfiguredPreviewUrls } from "../preview/previewEmptyStateLogic";
import { PreviewView } from "../preview/PreviewView";
import {
  useDiscoveredLocalServers,
  type PreviewableServer,
} from "../preview/useDiscoveredLocalServers";
import { usePreviewSession } from "../preview/usePreviewSession";
import {
  commandResultState,
  type CommandResultState,
} from "../terminal/TerminalCommandResult.logic";
import { MachineArt } from "./MachineArt";
import {
  activeAgentStatus,
  extractPathFromUrl,
  extractPortFromUrl,
  filterFileEntries,
  isLocalMachineTarget,
  latestChangedFile,
  machineArtTone,
  machineKindIsDesktop,
  normalizeWorkspaceFilePath,
  recentAgentItems,
  recentCommandItems,
  resolveSafeExternalUrl,
  safePreviewDisplayHost,
  splitDisplayPath,
  type WorkingTreeFileStat,
} from "./MachineWorkspace.logic";
import type { MachineWorkspaceProps } from "./types";
import "./MachineWorkspace.css";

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

function PreviewSessionSync({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(threadRef);
  return null;
}

function DiscoveredPortsBridge({
  environmentId,
  configuredUrls,
  onSelectPort,
}: {
  readonly environmentId: MachineWorkspaceProps["threadRef"]["environmentId"];
  readonly configuredUrls: ReadonlyArray<string>;
  readonly onSelectPort: (port: PreviewableServer) => void;
}) {
  const gt = useGT();
  const servers = useDiscoveredLocalServers({ environmentId, configuredUrls });
  if (servers.length === 0) return null;
  return (
    <div data-mc-ws-section="">
      <div data-mc-ws-subhead="">
        <h3>{gt`Listening servers`}</h3>
      </div>
      <ul data-mc-ws-list="">
        {servers.map((server) => (
          <li key={`${server.host}:${server.port}`}>
            <button type="button" data-mc-ws-row-btn="" onClick={() => onSelectPort(server)}>
              <Globe size={14} aria-hidden="true" />
              <span data-mc-ws-row-main="">
                <span data-mc-ws-row-name="">{server.processName ?? gt`Listening`}</span>
              </span>
              <span data-mc-ws-row-meta="">
                {server.host}:{server.port}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DiscoveredPortCount({
  environmentId,
  configuredUrls,
}: {
  readonly environmentId: MachineWorkspaceProps["threadRef"]["environmentId"];
  readonly configuredUrls: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const servers = useDiscoveredLocalServers({ environmentId, configuredUrls });
  const first = servers[0];
  if (!first) return <>{gt`None active`}</>;
  if (servers.length === 1) {
    return <>{gt`Port ${{ port: first.port }}`}</>;
  }
  return <>{gt`Port ${{ port: first.port }} (+${{ count: servers.length - 1 }})`}</>;
}

function PreviewToolPane({
  props,
  configuredUrls,
  canOperatePreview,
  previewAvailable,
}: {
  readonly props: MachineWorkspaceProps;
  readonly configuredUrls: ReadonlyArray<string>;
  readonly canOperatePreview: boolean;
  readonly previewAvailable: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { machine, project, threadRef, onChat, onAddRoute, onSettings } = props;
  const previewState = useThreadPreviewState(threadRef);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const recentEntries = useThreadRecentHistory(threadRef, 6);
  const [urlDraft, setUrlDraft] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  const activeTabId = previewState.activeTabId;
  const snapshot = activeTabId ? (previewState.sessions[activeTabId] ?? null) : null;
  const navStatus = snapshot?.navStatus ?? null;
  const activeUrl = navStatus && navStatus._tag !== "Idle" ? navStatus.url : "";
  const activePort = extractPortFromUrl(activeUrl);
  const activePath = extractPathFromUrl(activeUrl);
  const displayHost = safePreviewDisplayHost(activeUrl, machine.label);
  const isLocal = isLocalMachineTarget(machine, isElectron);
  const externalCandidate = activeUrl
    ? resolveSafeExternalUrl({
        resolvedUrl: isLocal
          ? activeUrl
          : resolveExternalServerUrl(threadRef.environmentId, activeUrl),
        isLocalMachine: isLocal,
      })
    : null;

  const statusTone =
    !machine.connected || navStatus?._tag === "LoadFailed"
      ? "err"
      : navStatus?._tag === "Loading"
        ? "warn"
        : navStatus?._tag === "Success"
          ? "ok"
          : undefined;
  const statusLabel = !machine.connected
    ? gt`Offline`
    : navStatus?._tag === "Loading"
      ? gt`Loading`
      : navStatus?._tag === "Success"
        ? gt`Live`
        : navStatus?._tag === "LoadFailed"
          ? gt`Load failed`
          : gt`Idle`;

  const runOpenUrl = async (raw: string, fromAddressBar: boolean) => {
    if (!canOperatePreview || !previewAvailable || !machine.connected || opening) return;
    setUrlError(null);
    setOpening(true);
    try {
      const resolved = fromAddressBar
        ? resolveAddressBarInput(raw, resolveSearchUrlTemplate(getClientSettings()))
        : normalizePreviewUrl(raw);
      const result = await openPreviewSession({ openPreview, threadRef, url: resolved });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setUrlError(
          isBrowserSettingsReadError(error)
            ? error.message
            : (thrownErrorMessage(error, m) ?? gt`Unable to open preview.`),
        );
      } else if (result._tag === "Success") {
        setUrlDraft("");
      }
    } catch (error) {
      setUrlError(
        isPreviewUrlNormalizationError(error)
          ? gt`Enter an http or https URL.`
          : (thrownErrorMessage(error, m) ?? gt`Unable to open preview.`),
      );
    }
    setOpening(false);
  };

  const handleCreateBlank = async () => {
    if (!canOperatePreview || !previewAvailable || !machine.connected || opening) return;
    setUrlError(null);
    setOpening(true);
    try {
      const result = await openPreviewSession({ openPreview, threadRef });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setUrlError(
          isBrowserSettingsReadError(error)
            ? error.message
            : (thrownErrorMessage(error, m) ?? gt`Unable to create preview tab.`),
        );
      }
    } catch (error) {
      setUrlError(thrownErrorMessage(error, m) ?? gt`Unable to create preview tab.`);
    }
    setOpening(false);
  };

  const handleSelectPort = async (server: PreviewableServer) => {
    if (!canOperatePreview || !previewAvailable || !machine.connected || opening) return;
    setUrlError(null);
    setOpening(true);
    try {
      const result = await openDiscoveredPort({
        threadRef,
        port: { ...server, url: server.requestedUrl },
        openPreview,
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setUrlError(thrownErrorMessage(error, m) ?? gt`Unable to open listening server.`);
      }
    } catch (error) {
      setUrlError(thrownErrorMessage(error, m) ?? gt`Unable to open listening server.`);
    }
    setOpening(false);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = urlDraft.trim();
    if (!next) return;
    void runOpenUrl(next, true);
  };

  const recents = recentEntries.filter((entry) => parseUrl(entry.url) !== null).slice(0, 5);

  return (
    <>
      {machine.connected && canOperatePreview && previewAvailable ? (
        <PreviewSessionSync threadRef={threadRef} />
      ) : null}
      <div data-mc-ws-bar="">
        <span data-mc-ws-dots="" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span data-mc-ws-addr="">
          {machineKindIsDesktop(machine.kind) ? (
            <Monitor size={13} aria-hidden="true" />
          ) : (
            <Laptop size={13} aria-hidden="true" />
          )}
          <b>{displayHost}</b>
          {activePort !== null ? <span>{gt`port ${{ port: activePort }}`}</span> : null}
          {activeUrl ? <em>{activePath}</em> : <span>{gt`No active preview`}</span>}
        </span>
        <span data-mc-ws-grow="" />
        <span data-mc-ws-pill="" data-tone={statusTone}>
          <i aria-hidden="true" />
          {statusLabel}
        </span>
        {externalCandidate ? (
          <a href={externalCandidate} target="_blank" rel="noreferrer" data-mc-button="">
            <ExternalLink size={13} aria-hidden="true" />
            {gt`Open URL`}
          </a>
        ) : null}
        <button type="button" data-mc-button="" onClick={() => onChat("preview")}>
          {gt`Open in chat`}
        </button>
      </div>

      <div data-mc-ws-body="">
        {!machine.connected ? (
          <div data-mc-ws-empty="">
            <div data-mc-ws-empty-head="">
              <h2>{gt`${{ host: machine.label }} is offline`}</h2>
              <p>
                {gt`Reconnect to inspect or open live previews for ${{ project: project.title }}.`}
              </p>
            </div>
            <div data-mc-ws-url-form="">
              <button type="button" data-mc-button="primary" onClick={() => onAddRoute(machine)}>
                {gt`Check routes`}
              </button>
              <button type="button" data-mc-button="" onClick={() => onChat("preview")}>
                {gt`Open chat`}
              </button>
            </div>
          </div>
        ) : !canOperatePreview ? (
          <div data-mc-ws-empty="">
            <div data-mc-ws-empty-head="">
              <h2>{gt`Preview access required`}</h2>
              <p>
                {gt`Pair this client again with preview access to control browser previews on ${{ host: machine.label }}.`}
              </p>
            </div>
            <div data-mc-ws-url-form="">
              <button type="button" data-mc-button="primary" onClick={() => onSettings("access")}>
                {gt`Review access`}
              </button>
              <button type="button" data-mc-button="" onClick={() => onChat("preview")}>
                {gt`Open chat`}
              </button>
            </div>
          </div>
        ) : !previewAvailable ? (
          <div data-mc-ws-empty="">
            <div data-mc-ws-empty-head="">
              <h2>{gt`Preview stream unavailable here`}</h2>
              <p>
                {gt`This browser cannot stream remote previews from ${{ host: machine.label }} directly. Open the desktop app or a host with server browser support.`}
              </p>
            </div>
            <div data-mc-ws-url-form="">
              <button type="button" data-mc-button="" onClick={() => onChat("preview")}>
                {gt`Open in chat`}
              </button>
            </div>
          </div>
        ) : snapshot !== null && activeTabId !== null ? (
          <div data-mc-ws-preview-embed="">
            <PreviewView
              threadRef={threadRef}
              tabId={activeTabId}
              configuredUrls={configuredUrls}
              visible={true}
            />
          </div>
        ) : (
          <div data-mc-ws-empty="">
            <div data-mc-ws-empty-head="">
              <h2>{gt`No preview open yet`}</h2>
              <p>
                {gt`Open a listening server on ${{ host: machine.label }}, enter a URL, or create a blank preview tab for ${{ project: project.title }}. Nothing launches automatically.`}
              </p>
            </div>

            <form data-mc-ws-url-form="" onSubmit={handleSubmit}>
              <input
                type="text"
                data-mc-ws-input=""
                value={urlDraft}
                aria-label={gt`Preview URL`}
                placeholder={gt`http://localhost:5173 or https://...`}
                onChange={(event) => setUrlDraft(event.currentTarget.value)}
                disabled={opening}
              />
              <button
                type="submit"
                data-mc-button="primary"
                disabled={opening || urlDraft.trim().length === 0}
              >
                {gt`Open preview`}
              </button>
              <button
                type="button"
                data-mc-button=""
                disabled={opening}
                onClick={() => void handleCreateBlank()}
              >
                <Plus size={13} aria-hidden="true" />
                {gt`New tab`}
              </button>
            </form>

            {urlError ? (
              <p data-mc-ws-error="" role="alert">
                {urlError}
              </p>
            ) : null}

            <DiscoveredPortsBridge
              environmentId={threadRef.environmentId}
              configuredUrls={configuredUrls}
              onSelectPort={(server) => void handleSelectPort(server)}
            />

            {recents.length > 0 ? (
              <div data-mc-ws-section="">
                <div data-mc-ws-subhead="">
                  <h3>{gt`Recent URLs`}</h3>
                </div>
                <ul data-mc-ws-list="">
                  {recents.map((entry) => (
                    <li key={entry.url}>
                      <button
                        type="button"
                        data-mc-ws-row-btn=""
                        disabled={opening}
                        onClick={() => void runOpenUrl(entry.url, false)}
                      >
                        <Globe size={14} aria-hidden="true" />
                        <span data-mc-ws-row-main="">
                          <span data-mc-ws-row-name="">{entry.title || entry.url}</span>
                        </span>
                        <span data-mc-ws-row-meta="">{extractPathFromUrl(entry.url)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}

function FilesTreeContent({
  environmentId,
  cwd,
  workspaceRoot,
  threadRef,
  onChat,
  onPreviewFile,
}: {
  readonly onPreviewFile: (path: string) => void;
  readonly environmentId: MachineWorkspaceProps["threadRef"]["environmentId"];
  readonly cwd: string;
  readonly workspaceRoot: string;
  readonly threadRef: ScopedThreadRef;
  readonly onChat: MachineWorkspaceProps["onChat"];
}) {
  const gt = useGT();
  const directory = useDirectoryEntries(environmentId, cwd);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [selected, setSelected] = useState<string | null>(null);

  const visibleEntries = filterFileEntries(directory.entries, filter).filter((entry) => {
    if (filter.trim()) return true;
    const parts = entry.path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      if (!expanded.has(parts.slice(0, index).join("/"))) return false;
    }
    return true;
  });

  const toggleDirectory = (path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
        void directory.load(path);
      }
      return next;
    });
  };

  const openFileInChat = (rawPath: string) => {
    const safePath = normalizeWorkspaceFilePath(rawPath, workspaceRoot);
    if (safePath) {
      useRightPanelStore.getState().openFile(threadRef, safePath);
    }
    onChat("files");
  };

  return (
    <div data-mc-ws-section="">
      <div data-mc-ws-subhead="">
        <h3>{gt`Project files`}</h3>
        <button
          type="button"
          data-mc-button="ghost"
          onClick={directory.refresh}
          disabled={directory.isPending}
        >
          <RefreshCw size={13} aria-hidden="true" />
          {gt`Refresh`}
        </button>
      </div>
      <input
        type="search"
        data-mc-ws-input=""
        value={filter}
        aria-label={gt`Filter loaded files`}
        placeholder={gt`Filter loaded files...`}
        onChange={(event) => setFilter(event.currentTarget.value)}
      />
      {directory.error ? (
        <p data-mc-ws-error="" role="alert">
          {directory.error}
        </p>
      ) : null}
      {!directory.ready && directory.isPending ? (
        <p data-mc-ws-muted="">{gt`Loading workspace entries...`}</p>
      ) : visibleEntries.length === 0 ? (
        <p data-mc-ws-muted="">{gt`No matching files loaded yet.`}</p>
      ) : (
        <ul data-mc-ws-list="">
          {visibleEntries.slice(0, 120).map((entry: ProjectEntry) => {
            const depth = entry.path.split("/").length - 1;
            const { name } = splitDisplayPath(entry.path);
            const isDir = entry.kind === "directory";
            const isOpen = isDir && expanded.has(entry.path);
            return (
              <li key={entry.path} data-mc-ws-tree-row="">
                <button
                  type="button"
                  data-mc-ws-tree-btn=""
                  data-kind={entry.kind}
                  data-active={selected === entry.path}
                  aria-expanded={isDir ? isOpen : undefined}
                  style={{ "--mc-ws-depth": depth } as CSSProperties}
                  onClick={() => {
                    if (isDir) {
                      toggleDirectory(entry.path);
                    } else {
                      setSelected(entry.path);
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
                        <FolderOpen size={14} aria-hidden="true" />
                      ) : (
                        <Folder size={14} aria-hidden="true" />
                      )}
                    </>
                  ) : (
                    <FileCode size={14} aria-hidden="true" />
                  )}
                  <span>{filter.trim() ? entry.path : name}</span>
                </button>
                {!isDir && selected === entry.path && /\.html?$/iu.test(entry.path) ? (
                  <button
                    type="button"
                    data-mc-button="primary"
                    onClick={() => onPreviewFile(entry.path)}
                  >
                    {gt`Preview file`}
                  </button>
                ) : null}
                {!isDir && selected === entry.path ? (
                  <button
                    type="button"
                    data-mc-button=""
                    onClick={() => openFileInChat(entry.path)}
                  >
                    {gt`Open`}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function FilesToolPane({
  onPreviewFile,
  props,
  cwd,
  workingTreeFiles,
  canReadFiles,
}: {
  readonly props: MachineWorkspaceProps;
  readonly cwd: string;
  readonly onPreviewFile: (path: string) => void;
  readonly workingTreeFiles: ReadonlyArray<WorkingTreeFileStat>;
  readonly canReadFiles: boolean;
}) {
  const gt = useGT();
  const { machine, project, threadRef, onChat, onSettings } = props;
  const openChangedFile = (filePath: string) => {
    const safePath = normalizeWorkspaceFilePath(filePath, project.workspaceRoot);
    if (safePath && canReadFiles) {
      useRightPanelStore.getState().openFile(threadRef, safePath);
    }
    onChat("files");
  };

  return (
    <>
      <div data-mc-ws-bar="">
        <span data-mc-ws-addr="">
          <Folder size={13} aria-hidden="true" />
          <b>{project.title}</b>
          <span>{cwd}</span>
        </span>
        <span data-mc-ws-grow="" />
        <span data-mc-ws-pill="" data-tone={workingTreeFiles.length > 0 ? "ok" : undefined}>
          {gt`${plural(
            { count: workingTreeFiles.length },
            {
              one: part`${gtCount} changed`,
              other: part`${gtCount} changed`,
            },
          )}`}
        </span>
        <button type="button" data-mc-button="" onClick={() => onChat("files")}>
          {gt`Open in chat`}
        </button>
      </div>
      <div data-mc-ws-body="">
        <div data-mc-ws-scroll="">
          {workingTreeFiles.length > 0 ? (
            <div data-mc-ws-section="">
              <div data-mc-ws-subhead="">
                <h3>{gt`Changed files`}</h3>
              </div>
              <ul data-mc-ws-list="">
                {workingTreeFiles.slice(0, 20).map((file) => {
                  const { dir, name } = splitDisplayPath(file.path);
                  return (
                    <li key={file.path}>
                      <button
                        type="button"
                        data-mc-ws-row-btn=""
                        onClick={() => openChangedFile(file.path)}
                      >
                        <FileCode size={14} aria-hidden="true" />
                        <span data-mc-ws-row-main="">
                          {dir ? <span data-mc-ws-row-dir="">{dir}</span> : null}
                          <span data-mc-ws-row-name="">{name}</span>
                        </span>
                        {!file.uncounted && (
                          <span data-mc-ws-stat-pair="">
                            <span data-mc-ws-stat-add="">+{file.insertions}</span>
                            <span data-mc-ws-stat-del="">−{file.deletions}</span>
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {!machine.connected ? (
            <p data-mc-ws-muted="">
              {gt`${{ host: machine.label }} is offline. Reconnect to browse files.`}
            </p>
          ) : !canReadFiles ? (
            <div data-mc-ws-notice="">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{gt`Filesystem read access is required to browse files on this host.`}</span>
              <button type="button" data-mc-button="" onClick={() => onSettings("access")}>
                {gt`Review access`}
              </button>
            </div>
          ) : (
            <FilesTreeContent
              environmentId={threadRef.environmentId}
              cwd={cwd}
              workspaceRoot={cwd}
              threadRef={threadRef}
              onPreviewFile={onPreviewFile}
              onChat={onChat}
            />
          )}
        </div>
      </div>
    </>
  );
}

function TerminalToolPane({ props }: { readonly props: MachineWorkspaceProps }) {
  const gt = useGT();
  const messages = useMessages();
  const { machine, threadRef, onChat, onSettings } = props;
  const canReadTerminal = useEnvironmentScope(threadRef.environmentId, AuthTerminalReadScope);
  const canOperateTerminal = useEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope);
  const sessions = useKnownTerminalSessions({
    environmentId: machine.connected ? threadRef.environmentId : null,
    threadId: threadRef.threadId,
  });
  const rightPanelSurfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  const timeline = useTimelineVisibleTurnItems(threadRef);
  const [expandedCommandId, setExpandedCommandId] = useState<string | null>(null);

  const commands = recentCommandItems(timeline, threadRef.threadId);
  const runningCount =
    sessions?.filter((session) => session.state.summary?.hasRunningSubprocess).length ?? 0;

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
    <>
      <div data-mc-ws-bar="">
        <span data-mc-ws-addr="">
          <SquareTerminal size={13} aria-hidden="true" />
          <b>{machine.label}</b>
          <span>
            {gt`${plural(
              { count: sessions?.length ?? 0 },
              {
                one: part`${gtCount} session`,
                other: part`${gtCount} sessions`,
              },
            )}`}
          </span>
        </span>
        <span data-mc-ws-grow="" />
        {runningCount > 0 ? (
          <span data-mc-ws-pill="" data-tone="ok">
            <i aria-hidden="true" />
            {gt`${{ count: runningCount }} running`}
          </span>
        ) : null}
        {canReadTerminal && !canOperateTerminal ? (
          <span data-mc-ws-pill="" data-tone="warn">
            {gt`Read only`}
          </span>
        ) : null}
        <button type="button" data-mc-button="" onClick={() => onChat("terminal")}>
          {gt`Open in chat`}
        </button>
      </div>
      <div data-mc-ws-body="">
        <div data-mc-ws-scroll="">
          {!canReadTerminal ? (
            <div data-mc-ws-notice="">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{gt`Terminal access is required to inspect live shells on this host.`}</span>
              <button type="button" data-mc-button="" onClick={() => onSettings("access")}>
                {gt`Review access`}
              </button>
            </div>
          ) : !machine.connected ? (
            <p data-mc-ws-muted="">
              {gt`${{ host: machine.label }} is offline. Reconnect to view live terminal sessions.`}
            </p>
          ) : (
            <div data-mc-ws-section="">
              <div data-mc-ws-subhead="">
                <h3>{gt`Persistent terminals`}</h3>
              </div>
              {sessions && sessions.length > 0 ? (
                <ul data-mc-ws-list="">
                  {sessions.map((session) => {
                    const terminalId = session.target.terminalId;
                    const summary = session.state.summary;
                    const label = resolveTerminalSessionLabel(
                      terminalId,
                      summary ?? null,
                      messages,
                    );
                    const mountedInPanel = panelSurfaceByTerminalId.has(terminalId);
                    const isDrawerActive =
                      !mountedInPanel &&
                      terminalUiState.terminalOpen &&
                      terminalUiState.activeTerminalId === terminalId;
                    return (
                      <li key={terminalId}>
                        <button
                          type="button"
                          data-mc-ws-row-btn=""
                          data-active={mountedInPanel || isDrawerActive}
                          onClick={() => openSessionInChat(terminalId)}
                        >
                          <SquareTerminal size={14} aria-hidden="true" />
                          <span data-mc-ws-row-main="">
                            <span data-mc-ws-row-name="">{label}</span>
                            {summary?.cwd ? <span data-mc-ws-row-dir="">{summary.cwd}</span> : null}
                          </span>
                          <span
                            data-mc-ws-pill=""
                            data-tone={summary?.hasRunningSubprocess ? "ok" : undefined}
                          >
                            {summary?.hasRunningSubprocess
                              ? gt`Running`
                              : mountedInPanel
                                ? gt`Open in panel`
                                : gt`Open in chat`}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p data-mc-ws-muted="">
                  {gt`No active shells are mounted for this thread. Open the terminal in chat to start one without duplicating sessions.`}
                </p>
              )}
            </div>
          )}

          <div data-mc-ws-section="">
            <div data-mc-ws-subhead="">
              <h3>{gt`Recent agent commands`}</h3>
            </div>
            {commands.length === 0 ? (
              <p data-mc-ws-muted="">{gt`No commands recorded in this thread yet.`}</p>
            ) : (
              <ul data-mc-ws-list="">
                {commands.map((entry) => {
                  const item = entry.item;
                  const state = commandResultState(item);
                  const output = commandItemOutput(item)?.trim() ?? "";
                  const expanded = expandedCommandId === entry.sourceItemId;
                  const tone =
                    state === "passed"
                      ? "ok"
                      : state === "failed"
                        ? "err"
                        : state === "running"
                          ? "warn"
                          : undefined;
                  const stateLabel = commandStateLabel(state, gt);
                  return (
                    <li key={entry.sourceItemId} data-mc-ws-cmd-card="">
                      <button
                        type="button"
                        data-mc-ws-cmd-toggle=""
                        aria-expanded={expanded}
                        onClick={() =>
                          setExpandedCommandId((current) =>
                            current === entry.sourceItemId ? null : entry.sourceItemId,
                          )
                        }
                      >
                        {expanded ? (
                          <ChevronDown size={13} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={13} aria-hidden="true" />
                        )}
                        <code>{commandDisplayText(item.input)}</code>
                        <span data-mc-ws-pill="" data-tone={tone}>
                          {stateLabel}
                          {item.exitCode !== undefined ? ` · ${item.exitCode}` : ""}
                        </span>
                      </button>
                      {expanded ? (
                        <pre data-mc-ws-cmd-out="">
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
          </div>
        </div>
        <div data-mc-ws-foot="">
          <span>{gt`Terminals stay mounted in chat to preserve running shells.`}</span>
          <button type="button" data-mc-button="primary" onClick={() => onChat("terminal")}>
            {gt`Open terminal`}
          </button>
        </div>
      </div>
    </>
  );
}

function AgentToolPane({
  props,
  providerEntry,
  agentName,
  agentState,
  agentStatusLabel,
}: {
  readonly props: MachineWorkspaceProps;
  readonly providerEntry: ProviderInstanceEntry | null;
  readonly agentName: string;
  readonly agentState: ReturnType<typeof activeAgentStatus>;
  readonly agentStatusLabel: string;
}) {
  const gt = useGT();
  const { machine, thread, threadRef, onChat } = props;
  const visibleItems = useThreadVisibleTurnItems(threadRef);
  const items = recentAgentItems(visibleItems);
  const tone =
    agentState === "running" || agentState === "waiting"
      ? "ok"
      : agentState === "approval" || agentState === "input"
        ? "warn"
        : agentState === "offline"
          ? "err"
          : undefined;

  return (
    <>
      <div data-mc-ws-bar="">
        <span data-mc-ws-addr="">
          {providerEntry ? (
            <ProviderInstanceIcon
              driverKind={providerEntry.driverKind}
              displayName={providerEntry.displayName}
              accentColor={providerEntry.accentColor}
              acpRegistryAgentId={providerEntry.acpRegistryAgentId}
              acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
              size="compact"
            />
          ) : (
            <Bot size={14} aria-hidden="true" />
          )}
          <b>{agentName}</b>
          <span>{thread.title}</span>
        </span>
        <span data-mc-ws-grow="" />
        <span data-mc-ws-pill="" data-tone={tone}>
          <i aria-hidden="true" />
          {agentStatusLabel}
        </span>
        <button type="button" data-mc-button="" onClick={() => onChat("agent")}>
          {gt`Open in chat`}
        </button>
      </div>
      <div data-mc-ws-body="">
        <div data-mc-ws-scroll="">
          {items.length === 0 ? (
            <p data-mc-ws-muted="">
              {gt`No agent activity recorded in this thread on ${{ host: machine.label }} yet.`}
            </p>
          ) : (
            items.map((entry) => {
              const item = entry.item;
              if (item.type === "user_message") {
                return (
                  <article key={entry.sourceItemId} data-mc-ws-msg="" data-role="user">
                    <div data-mc-ws-msg-head="">
                      <span>{gt`You`}</span>
                    </div>
                    <p data-mc-ws-msg-body="">{item.text}</p>
                  </article>
                );
              }
              if (item.type === "assistant_message") {
                return (
                  <article key={entry.sourceItemId} data-mc-ws-msg="" data-role="assistant">
                    <div data-mc-ws-msg-head="">
                      <span>{agentName}</span>
                      {item.streaming ? <span>{gt`Streaming`}</span> : null}
                    </div>
                    <p data-mc-ws-msg-body="">{item.text}</p>
                  </article>
                );
              }
              if (item.type === "file_change") {
                return (
                  <article key={entry.sourceItemId} data-mc-ws-msg="">
                    <div data-mc-ws-msg-head="">
                      <span>{gt`File changed`}</span>
                      {item.additions !== undefined || item.deletions !== undefined ? (
                        <span data-mc-ws-stat-pair="">
                          <span data-mc-ws-stat-add="">+{item.additions ?? 0}</span>
                          <span data-mc-ws-stat-del="">−{item.deletions ?? 0}</span>
                        </span>
                      ) : null}
                    </div>
                    <p data-mc-ws-msg-body="">
                      <code>{item.fileName}</code>
                    </p>
                  </article>
                );
              }
              if (item.type === "command_execution") {
                return (
                  <article key={entry.sourceItemId} data-mc-ws-msg="">
                    <div data-mc-ws-msg-head="">
                      <span>{gt`Command`}</span>
                      <span>{commandStateLabel(commandResultState(item), gt)}</span>
                    </div>
                    <p data-mc-ws-msg-body="">
                      <code>{commandDisplayText(item.input)}</code>
                    </p>
                  </article>
                );
              }
              if (item.type === "approval_request") {
                return (
                  <article key={entry.sourceItemId} data-mc-ws-msg="" data-role="alert">
                    <div data-mc-ws-msg-head="">
                      <span>{gt`Approval requested`}</span>
                    </div>
                    <p data-mc-ws-msg-body="">
                      {item.prompt ?? item.reason ?? gt`Open chat to review this approval.`}
                    </p>
                  </article>
                );
              }
              if (item.type === "user_input_request") {
                return (
                  <article key={entry.sourceItemId} data-mc-ws-msg="" data-role="alert">
                    <div data-mc-ws-msg-head="">
                      <span>{gt`Input requested`}</span>
                    </div>
                    <p data-mc-ws-msg-body="">
                      {item.questions[0]?.question ?? gt`Open chat to answer this prompt.`}
                    </p>
                  </article>
                );
              }
              if (item.type === "proposed_plan") {
                return (
                  <article key={entry.sourceItemId} data-mc-ws-msg="" data-role="alert">
                    <div data-mc-ws-msg-head="">
                      <span>{gt`Proposed plan`}</span>
                    </div>
                    <p data-mc-ws-msg-body="">{gt`Review and act on this plan in chat.`}</p>
                  </article>
                );
              }
              return null;
            })
          )}
        </div>
        <div data-mc-ws-foot="">
          <span>{gt`Reply, approve, or steer this agent directly in chat.`}</span>
          <button type="button" data-mc-button="primary" onClick={() => onChat("agent")}>
            {gt`Open chat`}
          </button>
        </div>
      </div>
    </>
  );
}

export function MachineWorkspace(props: MachineWorkspaceProps & { readonly routeLabel: string }) {
  const gt = useGT();
  const { machine, project, thread, threadRef, tool, onChat } = props;
  const threadKey = scopedThreadKey(threadRef);
  const [page, setPage] = useState<{ path: string; root: string } | null>(null);
  const [reload, setReload] = useState(0);
  const [phone, setPhone] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const settings = useEnvironmentSettings(machine.id);
  const providersByEnvironment = useEnvironmentProviders();
  const previewState = useThreadPreviewState(threadRef);
  const canOperatePreview = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  const canReadFiles = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const canReadOrchestration = useEnvironmentScope(
    threadRef.environmentId,
    AuthOrchestrationReadScope,
  );
  const previewAvailable = usePreviewAvailable(threadRef.environmentId);

  const cwd = projectScriptCwd({
    project: { cwd: project.workspaceRoot },
    worktreePath: thread.worktreePath ?? null,
  });
  const projectScripts = resolveProjectScripts(settings, project);
  const configuredUrls = getConfiguredPreviewUrls(projectScripts);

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
  const branch = vcsQuery.data?.refName ?? thread.branch;

  const visibleTurnItems = useThreadVisibleTurnItems(threadRef);
  const latestFile = latestChangedFile({
    turnItems: visibleTurnItems,
    workingTreeFiles,
    workspaceRoot: project.workspaceRoot,
  });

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

  const agentState = activeAgentStatus({
    connected: machine.connected,
    hasPendingApprovals: thread.hasPendingApprovals,
    hasPendingUserInput: thread.hasPendingUserInput,
    runtimeStatus: thread.runtime?.status,
  });

  const agentStatusLabel =
    agentState === "offline"
      ? gt`Offline`
      : agentState === "approval"
        ? gt`Needs approval on ${{ host: machine.label }}`
        : agentState === "input"
          ? gt`Needs input on ${{ host: machine.label }}`
          : agentState === "running"
            ? gt`Running on ${{ host: machine.label }}`
            : agentState === "waiting"
              ? gt`Waiting on ${{ host: machine.label }}`
              : gt`Idle on ${{ host: machine.label }}`;

  const activeSnapshot = previewState.activeTabId
    ? (previewState.sessions[previewState.activeTabId] ?? null)
    : null;
  const activePreviewUrl =
    activeSnapshot && activeSnapshot.navStatus._tag !== "Idle" ? activeSnapshot.navStatus.url : "";
  const activePreviewPort = extractPortFromUrl(activePreviewUrl);

  const pageFile =
    page && page.root === cwd && canReadFiles && machine.connected
      ? resolvePathLinkTarget(page.path, cwd)
      : null;
  const viewerLabel = isElectron ? gt`Desktop app, viewing` : gt`Browser, viewing`;
  const artTone = machineArtTone(machine);

  const HostIcon =
    machine.kind === "server" ? Server : machineKindIsDesktop(machine.kind) ? Monitor : Laptop;

  const handleOpenLatestFile = () => {
    if (latestFile && canReadFiles) {
      const safePath = normalizeWorkspaceFilePath(latestFile.path, project.workspaceRoot);
      if (safePath) {
        useRightPanelStore.getState().openFile(threadRef, safePath);
      }
    }
    onChat("files");
  };

  return (
    <section data-mc-stage="workspace">
      <div data-mc-ws-main="">
        {tool === "preview" && pageFile && page ? (
          <>
            <div data-mc-ws-bar="">
              <span data-mc-ws-dots="" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <button
                type="button"
                data-mc-button="ghost"
                aria-label={gt`Back to files`}
                onClick={() => props.onTool("files")}
              >
                <ArrowLeft size={14} aria-hidden />
              </button>
              <button
                type="button"
                data-mc-button="ghost"
                aria-label={gt`Reload file preview`}
                onClick={() => setReload((n) => n + 1)}
              >
                <RefreshCw size={14} aria-hidden />
              </button>
              <span data-mc-ws-addr="">
                <Monitor size={13} aria-hidden />
                <b>{machine.label}</b>
                <em>{page.path}</em>
              </span>
              <span data-mc-ws-grow="" />
              <button
                type="button"
                data-mc-button="ghost"
                aria-label={gt`Phone width`}
                aria-pressed={phone}
                onClick={() => setPhone(!phone)}
              >
                <Smartphone size={15} aria-hidden />
              </button>
              <button
                type="button"
                data-mc-button="ghost"
                aria-label={gt`Expand preview`}
                aria-pressed={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? (
                  <Minimize2 size={15} aria-hidden />
                ) : (
                  <Maximize2 size={15} aria-hidden />
                )}
              </button>
              <button type="button" data-mc-button="" onClick={() => setPage(null)}>
                {gt`Live preview`}
              </button>
            </div>
            <div
              data-mc-ws-body=""
              data-phone={phone || undefined}
              data-expanded={expanded || undefined}
            >
              <WorkspaceBrowserPreview
                key={JSON.stringify([pageFile, reload])}
                environmentId={machine.id}
                threadRef={threadRef}
                draft={false}
                absolutePath={pageFile}
                workspaceRoot={cwd}
                title={page.path}
                workspaceMutationId={deriveWorkspaceMutationId(visibleTurnItems, null)}
              />
            </div>
          </>
        ) : tool === "preview" ? (
          <PreviewToolPane
            key={`preview:${threadKey}`}
            props={props}
            configuredUrls={configuredUrls}
            canOperatePreview={canOperatePreview}
            previewAvailable={previewAvailable}
          />
        ) : tool === "files" ? (
          <FilesToolPane
            key={`files:${threadKey}`}
            props={props}
            cwd={cwd}
            onPreviewFile={(path) => {
              const safe = normalizeWorkspaceFilePath(path, cwd);
              if (!safe) return;
              setPage({ path: safe, root: cwd });
              props.onTool("preview");
            }}
            workingTreeFiles={workingTreeFiles}
            canReadFiles={canReadFiles}
          />
        ) : tool === "terminal" ? (
          <TerminalToolPane key={`terminal:${threadKey}`} props={props} />
        ) : (
          <AgentToolPane
            key={`agent:${threadKey}`}
            props={props}
            providerEntry={providerEntry}
            agentName={agentName}
            agentState={agentState}
            agentStatusLabel={agentStatusLabel}
          />
        )}
      </div>

      <aside data-mc-ws-host="" aria-label={gt`Host inspector`}>
        <div data-mc-ws-eyebrow="">{gt`Host`}</div>
        <div data-mc-ws-host-overview="">
          <div data-mc-ws-art-frame="">
            <MachineArt kind={machine.kind} tone={artTone} className="size-full block" />
          </div>
          <div>
            <div data-mc-ws-host-title="">
              <HostIcon size={16} aria-hidden="true" />
              <b>{machine.label}</b>
              <em>{machine.platform}</em>
            </div>
            <dl data-mc-ws-dl="">
              <div data-mc-ws-dl-row="">
                <dt>{gt`Project`}</dt>
                <dd>{project.title}</dd>
              </div>
              <div data-mc-ws-dl-row="">
                <dt>{gt`Branch`}</dt>
                <dd>{branch ?? gt`None`}</dd>
              </div>
              <div data-mc-ws-dl-row="">
                <dt>{gt`Preview`}</dt>
                <dd>
                  {tool === "preview" && pageFile && page ? (
                    page.path
                  ) : activePreviewPort !== null ? (
                    gt`Port ${{ port: activePreviewPort }}`
                  ) : machine.connected && canOperatePreview ? (
                    <DiscoveredPortCount
                      environmentId={threadRef.environmentId}
                      configuredUrls={configuredUrls}
                    />
                  ) : (
                    gt`None active`
                  )}
                </dd>
              </div>
              <div data-mc-ws-dl-row="">
                <dt>{gt`Route`}</dt>
                <dd>{props.routeLabel}</dd>
              </div>
              <div data-mc-ws-dl-row="">
                <dt>{gt`You`}</dt>
                <dd>{viewerLabel}</dd>
              </div>
            </dl>
          </div>
        </div>

        <div data-mc-ws-host-spacer="" aria-hidden="true" />

        <button
          type="button"
          data-mc-ws-agent=""
          data-state={agentState}
          onClick={() => onChat("agent")}
        >
          {providerEntry ? (
            <ProviderInstanceIcon
              driverKind={providerEntry.driverKind}
              displayName={providerEntry.displayName}
              accentColor={providerEntry.accentColor}
              acpRegistryAgentId={providerEntry.acpRegistryAgentId}
              acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
              size="compact"
            />
          ) : (
            <Bot size={16} aria-hidden="true" />
          )}
          <span data-mc-ws-agent-copy="">
            <b>{agentName}</b>
            <span data-mc-ws-agent-status="">
              <i aria-hidden="true" />
              {agentStatusLabel}
            </span>
          </span>
        </button>

        <button type="button" data-mc-ws-file="" onClick={handleOpenLatestFile}>
          <FileCode size={14} aria-hidden="true" />
          {latestFile ? (
            <>
              <span data-mc-ws-file-path="">
                {splitDisplayPath(latestFile.path).dir}
                <b>{splitDisplayPath(latestFile.path).name}</b>
              </span>
              {latestFile.additions !== null || latestFile.deletions !== null ? (
                <span data-mc-ws-stat-pair="">
                  <span data-mc-ws-stat-add="">+{latestFile.additions ?? 0}</span>
                  <span data-mc-ws-stat-del="">−{latestFile.deletions ?? 0}</span>
                </span>
              ) : null}
            </>
          ) : (
            <span data-mc-ws-file-path="">{gt`No changed files yet`}</span>
          )}
        </button>
      </aside>
    </section>
  );
}
