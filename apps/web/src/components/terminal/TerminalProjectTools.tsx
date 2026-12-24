import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  type DesktopPortForward,
  type DiscoveredLocalServer,
  type EnvironmentId,
  type ProjectScript,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { projectScriptMenuLabel } from "@t3tools/shared/projectScriptsCopy";
import { useGT, useMessages, type M } from "gt-react";
import {
  ArrowUpRightIcon,
  CableIcon,
  ChevronRightIcon,
  ClipboardCopyIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  GlobeIcon,
  KeyboardIcon,
  PlayIcon,
  PlusIcon,
  SquareIcon,
} from "lucide-react";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import {
  resolveExternalServerUrl,
  tunnelsEnvironmentLoopback,
} from "~/browser/browserTargetResolver";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { useComposerDraftStore } from "~/composerDraftStore";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { useThreadDiscoveredPorts } from "~/portDiscoveryState";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import {
  canForwardPorts,
  findPortForward,
  forwardedUrl,
  forwardPort,
  stopPortForward,
  useForwardLocality,
  usePortForwards,
} from "~/state/portForwards";
import { previewEnvironment } from "~/state/preview";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { parsePort } from "../CommandPalettePortForwardItems";
import { openDiscoveredPort } from "../preview/openDiscoveredPort";
import { ScriptIcon } from "../projectScriptEditor";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { matchesServerTarget } from "./terminalTargets.logic";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const SECTION_CLASS = "py-3.5 first:pt-0 last:pb-0";
const HEADING_ROW_CLASS = "mb-1.5 flex min-h-7 items-center justify-between gap-2";
const HEADING_CLASS = "min-w-0 truncate text-base font-semibold tracking-tight text-foreground";
const NOTE_CLASS = "px-2.5 py-1.5 text-sm text-muted-foreground";
const ROW_CLASS =
  "group flex w-full min-w-0 cursor-pointer items-center rounded-lg text-start text-sm font-medium text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64";
const PORT_ROW_LAYOUT_CLASS = "flex min-h-13 min-w-0 flex-1 items-center gap-3.5 py-1.5 ps-3 pe-2";

const parseUrl = (url: string) => (URL.canParse(url) ? new URL(url) : null);

interface TerminalProjectToolsProps {
  readonly compact?: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly onOpenSettings: () => void;
  readonly onRunScript?: ((script: ProjectScript) => void) | undefined;
  /** Runs once a port opens in Preview, so the host can close its popover or leave the expanded terminal. */
  readonly onPreviewOpen?: (() => void) | undefined;
}

export function TerminalProjectTools(props: TerminalProjectToolsProps) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 flex-col divide-y divide-border">
      <ProjectScriptsSection
        compact={!!props.compact}
        threadRef={props.threadRef}
        onRunScript={props.onRunScript}
      />
      <PortsSection
        key={scopedThreadKey(props.threadRef)}
        threadRef={props.threadRef}
        onPreviewOpen={props.onPreviewOpen}
      />
      <div className={SECTION_CLASS}>
        <Link
          to="/settings/keybindings"
          onClick={props.onOpenSettings}
          className={cn(ROW_CLASS, "min-h-10 gap-3 px-2.5 text-muted-foreground")}
        >
          <KeyboardIcon aria-hidden className="size-4 shrink-0" />
          {gt`Keyboard shortcuts`}
          <ChevronRightIcon aria-hidden className="ms-auto size-3.5 shrink-0" />
        </Link>
      </div>
    </div>
  );
}

function ProjectScriptsSection({
  compact,
  threadRef,
  onRunScript,
}: Pick<TerminalProjectToolsProps, "threadRef" | "onRunScript" | "compact">) {
  const gt = useGT();
  const messages = useMessages();
  const headingId = useId();
  const serverThread = useQuietThreadShell(threadRef);
  const draftThread = useComposerDraftStore((store) => store.getDraftThreadByRef(threadRef));
  const projectRef = serverThread
    ? scopeProjectRef(serverThread.environmentId, serverThread.projectId)
    : draftThread
      ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
      : null;
  const project = useProject(projectRef);
  const settings = useEnvironmentSettings(projectRef?.environmentId ?? threadRef.environmentId);
  const canOperateTerminal = useEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope);
  if (!project) return null;
  const scripts = resolveProjectScripts(settings, project);
  const runnable = canOperateTerminal && onRunScript !== undefined;

  return (
    <section aria-labelledby={headingId} className={SECTION_CLASS}>
      <div className={HEADING_ROW_CLASS}>
        <h3 id={headingId} className={HEADING_CLASS}>
          {gt`Project scripts`}
        </h3>
      </div>
      {canOperateTerminal ? null : (
        <p className={NOTE_CLASS}>
          {gt`Pair this client again with permission to run terminal commands.`}
        </p>
      )}
      {scripts.length === 0 ? (
        <p className={NOTE_CLASS}>{gt`No project scripts yet.`}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {scripts.map((script) => (
            <li key={script.id}>
              <Tooltip>
                <TooltipTrigger
                  delay={400}
                  render={
                    <button
                      type="button"
                      className={cn(ROW_CLASS, "h-10 gap-3 px-2.5 pointer-coarse:h-11")}
                      disabled={!runnable}
                      onClick={() => onRunScript?.(script)}
                    />
                  }
                >
                  <ScriptIcon
                    icon={script.icon}
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {projectScriptMenuLabel(script, messages)}
                  </span>
                  {compact ? <code data-cq-script-command="">{script.command}</code> : null}
                  <PlayIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground group-hover:fill-current group-hover:text-run"
                  />
                </TooltipTrigger>
                <TooltipPopup side="left">
                  <span className="font-mono">{script.command}</span>
                </TooltipPopup>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function reportFailure(title: string, error: unknown, m: M) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? String(error),
    }),
  );
}

export function useTerminalServers(threadRef: ScopedThreadRef, onPreviewOpen?: () => void) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = threadRef;
  const environment = useEnvironment(environmentId);
  const connected = environment?.connection.phase === "connected";
  // Offline, the last scan could still list servers that have since stopped.
  const servers = useThreadDiscoveredPorts({
    environmentId: connected ? environmentId : null,
    threadId: threadRef.threadId,
  });
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const previewAvailable = usePreviewAvailable(environmentId);
  const canPreview = canOperatePreview && previewAvailable && connected;
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const openInPreview = async (server: DiscoveredLocalServer) => {
    if (!canPreview || !readEnvironmentScope(environmentId, AuthPreviewOperateScope)) return;
    const result = await openDiscoveredPort({ threadRef, port: server, openPreview });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(gt`Unable to open preview`, squashAtomCommandFailure(result), m);
      }
      return;
    }
    onPreviewOpen?.();
  };
  return { environment, connected, servers, canPreview, openInPreview };
}

function PortsSection({
  threadRef,
  onPreviewOpen,
}: Pick<TerminalProjectToolsProps, "threadRef" | "onPreviewOpen">) {
  const gt = useGT();
  const m = useMessages();
  const headingId = useId();
  const formId = useId();
  const { environmentId } = threadRef;
  const { environment, connected, servers, canPreview, openInPreview } = useTerminalServers(
    threadRef,
    onPreviewOpen,
  );
  const forwards = usePortForwards().filter((forward) => forward.environmentId === environmentId);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const forwardable =
    environment !== null && connected && canOperateTerminal && canForwardPorts(environment);
  const locality = useForwardLocality(forwardable ? environmentId : null);
  const canForward = forwardable && locality === "remote";
  const canStop = useAtomValue(previewEnvironment.stopLocalServer.permissionAtom(environmentId));
  const supportsStop = environment?.serverConfig?.environment.capabilities.localServerStop === true;
  const stopServer = useAtomCommand(previewEnvironment.stopLocalServer, {
    label: "terminal tools server stop",
  });
  const [busyPort, setBusyPort] = useState<number | null>(null);
  const [target, setTarget] = useState<DiscoveredLocalServer | null>(null);
  const canConfirmStop =
    target !== null &&
    connected &&
    canStop &&
    supportsStop &&
    busyPort === null &&
    servers.some((server) => matchesServerTarget(target, server));
  const [forming, setForming] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const serverPorts = new Set(servers.map((server) => server.port));
  const forwardOnly = forwards.filter((forward) => !serverPorts.has(forward.remotePort));
  const forwardedTo = (forward: DesktopPortForward) =>
    gt({
      context: "a remote dev server reachable on this machine's port",
    })`Forwarded to :${{ port: forward.localPort }}`;

  const externalUrl = (server: DiscoveredLocalServer, forward: DesktopPortForward | undefined) => {
    if (forward) return forwardedUrl(forward, server.url);
    const url = resolveExternalServerUrl(environmentId, server.url);
    // Without a forward, another machine's loopback address would open this machine's own.
    const reachable =
      locality === "local" ||
      !tunnelsEnvironmentLoopback(environment?.entry.target) ||
      !isLoopbackHost(parseUrl(url)?.hostname ?? "");
    return reachable ? url : null;
  };

  const openExternal = async (url: string) => {
    await readLocalApi()
      ?.shell.openExternal(url)
      .catch((error: unknown) => reportFailure(gt`Unable to open in browser`, error, m));
  };

  const copyAddress = async (address: string) => {
    const copied = await writeTextToClipboard(address).catch((error: unknown) => {
      reportFailure(gt`Could not copy address`, error, m);
      return false;
    });
    if (copied) toastManager.add({ type: "success", title: gt`Copied` });
  };

  const toggleForward = async (port: number, forwarded: boolean) => {
    if (busyPort !== null) return;
    setBusyPort(port);
    await (
      forwarded ? stopPortForward(environmentId, port) : forwardPort(environmentId, port, m)
    ).catch((error: unknown) => reportFailure(gt`Could not forward port ${{ port }}`, error, m));
    setBusyPort(null);
  };

  const stop = async (server: DiscoveredLocalServer) => {
    if (server.pid === null || !canConfirmStop) return;
    setTarget(null);
    setBusyPort(server.port);
    const result = await stopServer({
      environmentId,
      input: { pid: server.pid, port: server.port },
    });
    setBusyPort(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Could not stop server`, squashAtomCommandFailure(result), m);
    }
  };

  const closeForm = () => {
    setForming(false);
    addButtonRef.current?.focus();
  };

  const optionsTrigger = (port: number) => (
    <MenuTrigger
      render={<Button variant="ghost" size="icon-sm" aria-label={gt`Port ${{ port }} options`} />}
    >
      <EllipsisIcon />
    </MenuTrigger>
  );

  return (
    <section aria-labelledby={headingId} className={SECTION_CLASS}>
      <div className={HEADING_ROW_CLASS}>
        <h3 id={headingId} className={HEADING_CLASS}>
          {gt`Ports`}
        </h3>
        {canForward ? (
          <Button
            ref={addButtonRef}
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Forward a port`}
            aria-expanded={forming}
            aria-controls={forming ? formId : undefined}
            data-pressed={forming ? "" : undefined}
            onClick={() => setForming(!forming)}
          >
            <PlusIcon />
          </Button>
        ) : null}
      </div>
      {canForward && forming ? (
        <ForwardPortForm
          id={formId}
          environmentId={environmentId}
          forwards={forwards}
          onClose={closeForm}
        />
      ) : null}
      {!connected ? (
        <p className={NOTE_CLASS}>{gt`Disconnected`}</p>
      ) : servers.length === 0 && forwardOnly.length === 0 ? (
        <p className={NOTE_CLASS}>{gt`Servers this thread starts show up here.`}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {servers.map((server) => {
            const forward = findPortForward(forwards, environmentId, server.port);
            const external = externalUrl(server, forward);
            const address = forward
              ? forwardedUrl(forward, server.url)
              : resolveExternalServerUrl(environmentId, server.url);
            const stoppable = canStop && supportsStop && server.pid !== null;
            const busy = busyPort === server.port;
            const content = (
              <>
                <PortIndicator>
                  <span className="size-1.75 rounded-full bg-ok ring-4 ring-ok/10" />
                </PortIndicator>
                <PortLabel
                  title={server.processName ?? gt`Local server`}
                  detail={[
                    parseUrl(server.url)?.host ?? server.url,
                    forward && forwardedTo(forward),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
              </>
            );
            return (
              <li
                key={`${server.pid}:${server.port}`}
                className="flex min-w-0 items-center gap-0.5"
              >
                {canPreview ? (
                  <button
                    type="button"
                    className={cn(ROW_CLASS, PORT_ROW_LAYOUT_CLASS)}
                    aria-label={gt`Open ${{ address: server.url }} in Preview`}
                    onClick={() => void openInPreview(server)}
                  >
                    {content}
                    {busy ? (
                      <Spinner aria-hidden size="sm" />
                    ) : (
                      <ArrowUpRightIcon
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    )}
                  </button>
                ) : (
                  <div className={cn(PORT_ROW_LAYOUT_CLASS, "text-sm font-medium text-foreground")}>
                    {content}
                    {busy ? <Spinner aria-hidden size="sm" /> : null}
                  </div>
                )}
                <Menu>
                  {optionsTrigger(server.port)}
                  <MenuPopup align="end">
                    {canPreview ? (
                      <MenuItem onClick={() => void openInPreview(server)}>
                        <GlobeIcon />
                        {gt`Open in Preview`}
                      </MenuItem>
                    ) : null}
                    {external === null ? null : (
                      <MenuItem onClick={() => void openExternal(external)}>
                        <ExternalLinkIcon />
                        {gt`Open in browser`}
                      </MenuItem>
                    )}
                    <MenuItem onClick={() => void copyAddress(address)}>
                      <ClipboardCopyIcon />
                      {gt`Copy address`}
                    </MenuItem>
                    {forward || canForward || stoppable ? <MenuSeparator /> : null}
                    {forward ? (
                      <MenuItem
                        disabled={busyPort !== null}
                        onClick={() => void toggleForward(server.port, true)}
                      >
                        <CableIcon />
                        {gt`Stop forwarding`}
                      </MenuItem>
                    ) : canForward ? (
                      <MenuItem
                        disabled={busyPort !== null}
                        onClick={() => void toggleForward(server.port, false)}
                      >
                        <CableIcon />
                        {gt`Forward to this machine`}
                      </MenuItem>
                    ) : null}
                    {stoppable ? (
                      <MenuItem
                        variant="destructive"
                        disabled={busyPort !== null}
                        onClick={() => setTarget(server)}
                      >
                        <SquareIcon className="fill-current" />
                        {gt`Stop server`}
                      </MenuItem>
                    ) : null}
                  </MenuPopup>
                </Menu>
              </li>
            );
          })}
          {forwardOnly.map((forward) => {
            const address = forwardedUrl(forward);
            return (
              <li
                key={`forward:${forward.remotePort}`}
                className="flex min-w-0 items-center gap-0.5"
              >
                <div className={cn(PORT_ROW_LAYOUT_CLASS, "text-sm font-medium text-foreground")}>
                  <PortIndicator>
                    <CableIcon aria-hidden className="size-4 text-muted-foreground" />
                  </PortIndicator>
                  <PortLabel
                    title={gt`Port ${{ port: forward.remotePort }}`}
                    detail={forwardedTo(forward)}
                  />
                  {busyPort === forward.remotePort ? <Spinner aria-hidden size="sm" /> : null}
                </div>
                <Menu>
                  {optionsTrigger(forward.remotePort)}
                  <MenuPopup align="end">
                    <MenuItem onClick={() => void openExternal(address)}>
                      <ExternalLinkIcon />
                      {gt`Open in browser`}
                    </MenuItem>
                    <MenuItem onClick={() => void copyAddress(address)}>
                      <ClipboardCopyIcon />
                      {gt`Copy address`}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem
                      disabled={busyPort !== null}
                      onClick={() => void toggleForward(forward.remotePort, true)}
                    >
                      <CableIcon />
                      {gt`Stop forwarding`}
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              </li>
            );
          })}
        </ul>
      )}
      {target ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setTarget(null);
          }}
        >
          <DialogPopup>
            <div className="cq-term-dialog">
              <DialogTitle>{gt`Stop server?`}</DialogTitle>
              <strong>{environment?.label || environmentId}</strong>
              <code>
                {target.processName ?? gt`Local server`} · PID {target.pid}
              </code>
              <code>{target.url}</code>
              {!canConfirmStop && (
                <p role="status">{gt`Server unavailable. Check the connection and permissions.`}</p>
              )}
              <div className="cq-term-line">
                <Button variant="outline" onClick={() => setTarget(null)}>
                  {gt`Cancel`}
                </Button>
                <Button
                  variant="destructive"
                  disabled={!canConfirmStop}
                  onClick={() => void stop(target)}
                >
                  {gt`Stop server`}
                </Button>
              </div>
            </div>
          </DialogPopup>
        </Dialog>
      ) : null}
    </section>
  );
}

function PortIndicator({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
      {children}
    </span>
  );
}

function PortLabel({ title, detail }: { title: string; detail: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="truncate">{title}</span>
      <span className="truncate font-mono text-xs font-normal text-muted-foreground">{detail}</span>
    </span>
  );
}

function ForwardPortForm({
  id,
  environmentId,
  forwards,
  onClose,
}: {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly forwards: ReadonlyArray<DesktopPortForward>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const fail = (message: string) => {
    setError(message);
    inputRef.current?.focus();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const port = parsePort(value);
    if (port === null) {
      fail(gt`Enter a port from 1 to 65535.`);
      return;
    }
    if (findPortForward(forwards, environmentId, port)) {
      onClose();
      return;
    }
    setPending(true);
    const failure = await forwardPort(environmentId, port, m).then(
      () => null,
      (cause: unknown) => thrownErrorMessage(cause, m) ?? String(cause),
    );
    setPending(false);
    if (failure === null) onClose();
    else fail(failure);
  };

  return (
    <form id={id} noValidate className="mb-1.5" onSubmit={(event) => void submit(event)}>
      <div className="flex items-center gap-1.5">
        <Input
          ref={inputRef}
          autoFocus
          font="mono"
          inputMode="numeric"
          autoComplete="off"
          enterKeyHint="go"
          aria-label={gt`Port number`}
          placeholder={gt`Port number`}
          value={value}
          readOnly={pending}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : errorId}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }}
        />
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? <Spinner aria-hidden size="sm" /> : null}
          {gt({ context: "verb, forward a port to this machine" })`Forward`}
        </Button>
      </div>
      <p
        id={errorId}
        aria-live="polite"
        className={cn("text-xs text-destructive-foreground", error !== null && "mt-1.5")}
      >
        {error}
      </p>
    </form>
  );
}
