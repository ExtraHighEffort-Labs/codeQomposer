import { TerminalWorkspaceContext } from "./TerminalWorkspace";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import {
  AuthTerminalOperateScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  type ProjectScript,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  Check,
  ChevronDown,
  Columns2,
  Ellipsis,
  FolderOpen,
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelLeft,
  PanelLeftClose,
  Pencil,
  Plus,
  Rows2,
  Scan,
  ScanLine,
  Search,
  SquareTerminal,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { use, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import type { TerminalContextSelection } from "~/lib/terminalContext";
import { focusTerminal } from "~/lib/terminalFocus";
import { useEnvironment } from "~/state/environments";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import type { ThreadTerminalGroup } from "~/types";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { useTerminalActions } from "./TerminalCommand";
import { TerminalCommandResult } from "./TerminalCommandResult";
import { commandElapsedMs, commandResultState } from "./TerminalCommandResult.logic";
import { TerminalProjectTools } from "./TerminalProjectTools";
import { canRerunCommand } from "./terminalTargets.logic";
import { TerminalPrompt, TerminalOutputReader } from "./TerminalPrompt";
import { SignalArt } from "./TerminalSignalArt";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface TerminalPort {
  write: (data: string) => boolean;
  output: () => string;
  bottom: () => void;
}

interface WorkbenchProps {
  threadRef: ScopedThreadRef;
  cwd: string;
  visible: boolean;
  expanded: boolean;
  onExpand: ((expand: boolean) => void) | undefined;
  onHide: (() => void) | undefined;
  hideLabel: string;
  groups: readonly ThreadTerminalGroup[];
  activeGroup: number;
  activeId: string;
  activeIds: readonly string[];
  runningIds: readonly string[];
  direction: "horizontal" | "vertical";
  labels: ReadonlyMap<string, string>;
  writable: boolean;
  ports: RefObject<Map<string, TerminalPort>>;
  onActivate: (id: string) => void;
  onAdd: (selection: TerminalContextSelection) => void;
  newLabel: string;
  newSession: () => void;
  closeLabel: string;
  closeSession: (id: string) => void;
  splitLabel: string;
  splitDownLabel: string;
  split: () => void;
  splitDown: () => void;
  splitLimit: boolean;
  renderSession: (id: string, show: boolean) => ReactNode;
}

function Tool({
  label,
  children,
  run,
  selected,
  disabled,
  wide,
}: {
  label: string;
  children: ReactNode;
  run: () => void;
  selected?: boolean;
  disabled?: boolean;
  wide?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className={wide ? "cq-term-icon cq-term-wide" : "cq-term-icon"}
            aria-pressed={selected}
            disabled={disabled}
            aria-label={label}
            onClick={run}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function SplitGrip({
  stack,
  ratio,
  set,
}: {
  stack: boolean;
  ratio: number;
  set: (ratio: number) => void;
}) {
  const gt = useGT();
  const clamp = (pct: number) => set(Math.max(25, Math.min(75, Math.round(pct))));
  return (
    <div
      className="cq-term-divider"
      role="separator"
      tabIndex={0}
      aria-label={gt`Resize split`}
      aria-orientation={stack ? "horizontal" : "vertical"}
      aria-valuemin={25}
      aria-valuemax={75}
      aria-valuenow={ratio}
      onDoubleClick={() => set(50)}
      onKeyDown={(e) => {
        const decrease = stack ? "ArrowUp" : "ArrowLeft",
          increase = stack ? "ArrowDown" : "ArrowRight";
        if (![decrease, increase, "Home", "End", "Enter"].includes(e.key)) return;
        e.preventDefault();
        clamp(
          e.key === "Home"
            ? 25
            : e.key === "End"
              ? 75
              : e.key === "Enter"
                ? 50
                : ratio + (e.key === decrease ? -5 : 5),
        );
      }}
      onPointerDown={(e) => {
        if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const rect = e.currentTarget.parentElement?.getBoundingClientRect();
        if (!rect || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        clamp(
          100 *
            (stack ? (e.clientY - rect.top) / rect.height : (e.clientX - rect.left) / rect.width),
        );
      }}
    />
  );
}

type Popup = "options" | "tools" | "rename" | "host" | "find" | "rerun" | "fix" | "script";
type ShellEntry = { id: string; name: string; members: readonly string[] };

export function TerminalWorkbench(props: WorkbenchProps) {
  const {
    threadRef,
    cwd,
    visible,
    expanded,
    onExpand,
    onHide,
    hideLabel,
    groups,
    activeGroup,
    activeId,
    activeIds,
    runningIds,
    direction,
    labels,
    ports,
    onActivate,
    onAdd,
    newLabel,
    newSession,
    closeLabel,
    closeSession,
    splitLabel,
    splitDownLabel,
    split,
    splitDown,
    splitLimit,
    renderSession,
  } = props;
  const gt = useGT();
  const messages = useMessages();
  const uid = useId();
  const context = useTerminalActions(threadRef);
  const sessions = use(TerminalWorkspaceContext);
  const panel = sessions?.panel;
  const actions: typeof context =
    sessions && (panel || sessions.reading)
      ? context && { ...context, report: sessions.report, related: [], show: sessions.clear }
      : onExpand
        ? context
        : null;
  const report = actions?.report;
  const reading = !!report || sessions?.reading === true;
  const item = report?.item.type === "command_execution" ? report.item : null;
  const environment = useEnvironment(threadRef.environmentId);
  const online = !environment || environment.connection.phase === "connected";
  const host = environment?.label || threadRef.environmentId;
  const writable = online && props.writable;
  const canChat = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const [pulse, setPulse] = useState(0);
  const [popup, open] = useState<Popup | null>(null);
  const [tools, setTools] = useState(true);
  const [focus, setFocus] = useState(false);
  const [custom, rename] = useState<ReadonlyMap<string, string>>(new Map());
  const [history, setHistory] = useState<readonly string[]>([]);
  const [ratio, setRatio] = useState(50);
  const [text, setText] = useState("");
  const [target, setTarget] = useState<{ cwd: string; script?: ProjectScript } | null>(null);
  const [captured, capture] = useState({ output: "", terminalId: "", terminalLabel: "" });
  const readOutput = useRef<() => string>(null);
  const workspace = useRef<HTMLDivElement>(null);
  if (!visible && popup) open(null);
  if (!expanded && focus) setFocus(false);
  if (!groups.length && !report && history.length) setHistory([]);
  const stack = direction === "vertical";
  const shellName = gt`Shell`;
  const label = (id: string) => custom.get(id) ?? labels.get(id) ?? shellName;
  const tabs: ShellEntry[] = groups.map((group) => ({
    id: group.id,
    name: label(group.terminalIds[0]!),
    members: group.terminalIds,
  }));
  const agentName = sessions?.following ? gt`Follow agent` : gt`Agent`;
  if (reading) tabs.unshift({ id: "report", name: agentName, members: [] });
  const current = reading ? 0 : activeGroup;
  const tabId = (index: number) => uid + "-tab-" + index;
  const interrupted = !!item && commandResultState(item) === "failed";
  const busy = runningIds.some((id) => activeIds.includes(id));
  const showSide = expanded && tools && !focus;
  const isSplit = activeIds.length > 1;
  const name = reading ? agentName : label(activeId);
  const workingDirectory = reading ? (actions?.cwd ?? cwd) : cwd;
  const activePort = () => ports.current.get(activeId);
  const remember = (command: string) => {
    setPulse((p) => p + 1);
    setHistory((prev) => [command, ...prev.filter((v) => v !== command)].slice(0, 50));
  };
  const permitted = () =>
    writable && visible && readEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope);
  const hide = () => {
    if (!onExpand) return;
    onExpand(false);
    onHide?.();
  };
  const switchTo = (index: number) => {
    const tab = tabs[index];
    if (!tab || !tab.members.length) return;
    actions?.show(null);
    onActivate(tab.members.includes(activeId) ? activeId : tab.members[0]!);
  };
  const launch = (fn: () => void) => {
    if (!permitted()) return;
    open(null);
    actions?.show(null);
    fn();
    setPulse((p) => p + 1);
  };
  const reviewRun = (command: string, script?: ProjectScript) => {
    if (!context?.cwd || !permitted()) return;
    setTarget({ cwd: context.cwd, ...(script ? { script } : {}) });
    setText(command);
    open(script ? "script" : "rerun");
  };
  const validRerun =
    popup === "rerun" && canRerunCommand(text, target?.cwd ?? null, context?.cwd ?? null);
  const readyToRun =
    writable &&
    (validRerun || (popup === "script" && !!target?.script && target.cwd === context?.cwd));
  const run = () => {
    if (!readyToRun || !context || !target || !permitted()) return;
    const script = target.script;
    open(null);
    actions?.show(null);
    if (panel) {
      context.show(null);
      context.onRevealChat?.();
    }
    context.runScript(
      script ?? {
        id: "chat-code-block",
        name: gt`Rerun`,
        command: text,
        icon: "play",
        runOnWorktreeCreate: false,
      },
      {
        cwd: target.cwd,
        preferNewTerminal: true,
        ...(!script ? { rememberAsLastInvoked: false, shellHistory: "preserve" as const } : {}),
      },
    );
    if (!script) remember(text);
  };
  const add = (value: string) => {
    if (
      !canChat ||
      !visible ||
      !value.trim() ||
      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    onExpand?.(false);
    if (panel) context?.onRevealChat?.();
    onAdd({
      terminalId: popup === "find" ? captured.terminalId : (report?.sourceItemId ?? activeId),
      terminalLabel: popup === "find" ? captured.terminalLabel : name,
      lineStart: 1,
      lineEnd: value.split("\n").length,
      text: value,
    });
  };
  const find = () => {
    capture({
      output: (item ? readOutput.current?.() : activePort()?.output()) ?? "",
      terminalId: report?.sourceItemId ?? activeId,
      terminalLabel: name,
    });
    open("find");
  };
  const projectTools = (
    <>
      {sessions?.sessions(() => open(null), label)}
      <TerminalProjectTools
        compact
        threadRef={threadRef}
        onOpenSettings={() => open(null)}
        onPreviewOpen={() => {
          open(null);
          onExpand?.(false);
        }}
        {...(context?.cwd && writable
          ? { onRunScript: (script) => reviewRun(script.command, script) }
          : {})}
      />
    </>
  );
  const led = <i aria-hidden className={online ? "cq-term-led" : "cq-term-led offline"} />;
  const connection = (
    <button
      type="button"
      className="cq-term-host"
      aria-label={gt`Connection`}
      onClick={() => open("host")}
    >
      {expanded ? null : (
        <>
          <SquareTerminal />
          <strong>{gt`Terminal`}</strong>
        </>
      )}
      {led}
      <span>{online ? host : gt`Offline`}</span>
      {expanded ? <ChevronDown /> : null}
    </button>
  );
  const copy = async () => {
    try {
      await writeTextToClipboard(workingDirectory);
      toastManager.add({ type: "success", title: gt`Copied` });
    } catch {
      toastManager.add({ type: "error", title: gt`Failed to copy path` });
    }
  };
  const requestRename = () => {
    setText(label(activeId));
    open("rename");
  };
  const splitLocked = !writable || splitLimit || reading || !activeId;
  const canFind = reading ? !!item : !!activeId;
  const options = () => open("options");
  return (
    <div
      ref={workspace}
      className="cq-term-space"
      data-focus={focus || undefined}
      onKeyDownCapture={(event) => {
        if (
          popup ||
          !visible ||
          event.nativeEvent.isComposing ||
          !workspace.current?.contains(event.target as Node)
        )
          return;
        if (
          canFind &&
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "f" &&
          !(event.target as Element).closest(".cq-term-surface") &&
          !event.altKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          find();
        } else if (
          event.key === "Escape" &&
          expanded &&
          !(event.target as Element).closest("input,textarea,[contenteditable=true]")
        ) {
          if (focus) setFocus(false);
          else onExpand?.(false);
        }
      }}
    >
      {visible && (panel ? tools : showSide) && popup !== "tools" ? (
        <aside id={uid + "-sessions"} aria-label={gt`Sessions and scripts`} data-cq-session-rail="">
          {projectTools}
        </aside>
      ) : null}

      {expanded && !focus ? (
        <div className="cq-term-hero">
          <div>
            <h1>{gt`Terminal`}</h1>
            <div className="cq-term-meta">
              {connection}
              <i className="cq-term-rule" />
              <button type="button" onClick={copy} aria-label={gt`Copy working directory`}>
                <FolderOpen />
                <code dir="ltr">{workingDirectory}</code>
              </button>
            </div>
          </div>
          <SignalArt online={online} busy={busy} pulse={pulse} />
        </div>
      ) : null}
      <div className="cq-term-bar">
        {panel || (expanded && !focus) ? (
          <button
            type="button"
            data-cq-sessions="rail"
            aria-expanded={tools}
            aria-controls={tools ? uid + "-sessions" : undefined}
            onClick={() => setTools(!tools)}
          >
            {tools ? <PanelLeftClose /> : <PanelLeft />}
            {gt`Sessions`}
          </button>
        ) : null}
        <button
          type="button"
          data-cq-sessions="dialog"
          aria-haspopup="dialog"
          aria-expanded={popup === "tools"}
          onClick={() => open("tools")}
        >
          <PanelLeft />
          {gt`Sessions`}
        </button>
        {expanded || panel ? null : (
          <>
            {connection}
            <i className="cq-term-rule" />
          </>
        )}
        {panel ? (
          <strong data-cq-session-name="">{name}</strong>
        ) : tabs.length ? (
          <div role="tablist" aria-label={gt`Terminal sessions`} className="cq-term-tabs">
            {tabs.map((tab, i) => (
              <button
                type="button"
                key={tab.id}
                role="tab"
                id={tabId(i)}
                aria-selected={i === current}
                tabIndex={i === current ? 0 : -1}
                aria-controls={uid}
                onClick={() => switchTo(i)}
                onDoubleClick={() => {
                  if (!reading && i === current) requestRename();
                }}
                onKeyDown={(event) => {
                  const key = event.key;
                  const next =
                    key === "Home"
                      ? 0
                      : key === "End"
                        ? tabs.length - 1
                        : key === "ArrowLeft"
                          ? (i + tabs.length - 1) % tabs.length
                          : key === "ArrowRight"
                            ? (i + 1) % tabs.length
                            : -1;
                  if (next === -1) return;
                  event.preventDefault();
                  const target =
                    event.currentTarget.parentElement?.querySelectorAll("button")[next];
                  target?.focus();
                  target?.scrollIntoView({ block: "nearest", inline: "nearest" });
                  switchTo(next);
                }}
              >
                {tab.members.some((id) => runningIds.includes(id)) ? (
                  led
                ) : expanded ? (
                  <SquareTerminal />
                ) : null}
                <span>{tab.name}</span>
                {tab.members.length > 1 ? (
                  <small>{tab.members.length}</small>
                ) : !tab.members.length && interrupted ? (
                  <i aria-label={gt`Failed`} className="cq-term-failed" />
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        <Tool label={newLabel} run={() => launch(newSession)} disabled={!writable}>
          <Plus />
        </Tool>
        <div className="cq-term-spacer" />
        <Tool wide label={gt`Find in output`} run={find} disabled={!canFind}>
          <Search />
        </Tool>
        <i className="cq-term-rule" />
        <Tool wide label={splitLabel} run={() => launch(split)} disabled={splitLocked}>
          <Columns2 />
        </Tool>
        <Tool wide label={splitDownLabel} run={() => launch(splitDown)} disabled={splitLocked}>
          <Rows2 />
        </Tool>
        {expanded ? (
          <Tool
            wide
            label={focus ? gt`Exit focus mode` : gt`Focus terminal`}
            selected={focus}
            run={() => setFocus((v) => !v)}
          >
            {focus ? <ScanLine /> : <Scan />}
          </Tool>
        ) : null}
        {onExpand ? (
          <Tool
            label={expanded ? gt`Dock terminal` : gt`Expand terminal`}
            run={() => onExpand(!expanded)}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </Tool>
        ) : null}
        <Tool label={gt`Terminal options`} run={options}>
          <Ellipsis />
        </Tool>
        {onExpand ? (
          <Tool label={hideLabel} run={hide}>
            {expanded ? <MessageSquare /> : <X />}
          </Tool>
        ) : null}
      </div>
      {!writable ? (
        <div className="cq-term-banner" role="status">
          <Unplug />
          {online ? gt`Read-only session` : gt`Disconnected`}
        </div>
      ) : null}
      {isSplit && !reading ? (
        <div className="cq-term-phones">
          {activeIds.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => onActivate(id)}
              aria-pressed={id === activeId}
            >
              {label(id)}
            </button>
          ))}
        </div>
      ) : null}
      <div className="cq-term-body">
        <div
          id={uid}
          role={!panel && tabs.length ? "tabpanel" : undefined}
          aria-labelledby={!panel && tabs.length ? tabId(current) : undefined}
          className="cq-term-content"
        >
          {reading ? (
            <section className="cq-term-pane" key="agent-output" data-report="">
              <div className="cq-term-log" tabIndex={0} aria-label={gt`Command output`}>
                {report && item && actions ? (
                  <>
                    {actions.related.length > 1 ? (
                      <details className="cq-term-previous" open={expanded}>
                        <summary>
                          <ChevronDown />
                          {gt`Related commands`} · {actions.related.length - 1}
                        </summary>
                        {actions.related.map((other) => {
                          if (
                            other.sourceItemId === report.sourceItemId ||
                            other.item.type !== "command_execution"
                          )
                            return null;
                          const state = commandResultState(other.item);
                          const elapsed = commandElapsedMs(other.item);
                          return (
                            <button
                              key={other.sourceItemId}
                              type="button"
                              data-state={state}
                              onClick={() => actions.show(other, actions.related)}
                            >
                              {state === "failed" ? (
                                <X />
                              ) : state === "passed" ? (
                                <Check />
                              ) : (
                                <SquareTerminal />
                              )}
                              <code>{commandDisplayText(other.item.input)}</code>
                              <span>
                                {elapsed === null ? null : formatDuration(elapsed, messages)}
                              </span>
                              <ChevronDown aria-hidden />
                            </button>
                          );
                        })}
                      </details>
                    ) : null}
                    <TerminalCommandResult
                      key={report.sourceItemId}
                      outputRef={readOutput}
                      projectedItem={report}
                      environmentId={threadRef.environmentId}
                      onPreviewOpen={() => onExpand?.(false)}
                      cwd={workingDirectory}
                      {...(writable && context?.cwd
                        ? {
                            onRerun: () => reviewRun(item.input),
                          }
                        : {})}
                      {...(canChat
                        ? {
                            onAddToChat: add,
                            onFix: (body) => {
                              setText(body);
                              open("fix");
                            },
                          }
                        : {})}
                      {...(canRead
                        ? {
                            onOpenFile: (path, line) => {
                              onExpand?.(false);
                              actions.openFile(path, line);
                            },
                          }
                        : {})}
                      {...(actions.review
                        ? {
                            onReviewChanges: () => {
                              onExpand?.(false);
                              actions.review?.();
                            },
                          }
                        : {})}
                    />
                  </>
                ) : (
                  <p role="status">
                    {sessions?.following
                      ? gt`Waiting for agent commands…`
                      : gt`Output is no longer available.`}
                  </p>
                )}
              </div>
              <div data-cq-agent-readonly="">
                <span>{gt`Agent output · Read only`}</span>
                {activeId && (
                  <button
                    type="button"
                    onClick={() => {
                      if (sessions?.reading) sessions.clear();
                      else actions?.show(null);
                      focusTerminal(threadRef, activeId);
                    }}
                  >
                    <SquareTerminal size={14} />
                    {gt`Back to shell`}
                  </button>
                )}
              </div>
            </section>
          ) : null}
          {activeIds.length ? (
            <div
              className="cq-term-grid"
              hidden={reading}
              data-count={activeIds.length}
              data-stack={stack || undefined}
              style={
                activeIds.length === 2
                  ? {
                      [stack ? "gridTemplateRows" : "gridTemplateColumns"]:
                        "minmax(0," + ratio + "fr) 10px minmax(0," + (100 - ratio) + "fr)",
                    }
                  : undefined
              }
            >
              {activeIds.map((id) => {
                const active = id === activeId;
                const send = (data: string) => {
                  if (reading || !permitted() || !ports.current.get(id)?.write(data)) {
                    toastManager.add({ type: "error", title: gt`Terminal is not ready` });
                    return false;
                  }
                  return true;
                };
                return (
                  <section
                    key={id}
                    className="cq-term-pane"
                    data-current={active || undefined}
                    onPointerDownCapture={(event) => {
                      if (!active && !(event.target as Element).closest("button")) onActivate(id);
                    }}
                  >
                    {isSplit ? (
                      <div className="cq-term-pane-title">
                        <button type="button" onClick={() => onActivate(id)}>
                          {label(id)}
                        </button>
                        <Tool label={closeLabel} run={() => closeSession(id)} disabled={!writable}>
                          <X />
                        </Tool>
                      </div>
                    ) : null}
                    <div className="cq-term-surface">{renderSession(id, !reading)}</div>
                    <TerminalPrompt
                      disabled={reading || !writable}
                      history={history}
                      save={remember}
                      running={runningIds.includes(id)}
                      onRun={(line) => send(line + "\r")}
                      interrupt={() => send("\x03")}
                      clear={() => send("\x0c")}
                    />
                  </section>
                );
              })}
              {activeIds.length === 2 ? (
                <SplitGrip stack={stack} ratio={ratio} set={setRatio} />
              ) : null}
            </div>
          ) : !reading ? (
            <div className="cq-term-empty">
              <p>{gt`No terminal sessions for this thread yet.`}</p>
              <button
                type="button"
                className="cq-term-primary"
                onClick={() => launch(newSession)}
                disabled={!writable}
              >
                {newLabel}
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {panel ? (
        <footer data-cq-session-footer="">
          {connection}
          <button type="button" onClick={copy} aria-label={gt`Copy working directory`}>
            <FolderOpen size={13} />
            <code>{workingDirectory}</code>
          </button>
        </footer>
      ) : null}
      {popup && visible ? (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) open(null);
          }}
        >
          <DialogPopup>
            {popup === "find" ? (
              <TerminalOutputReader
                output={captured.output}
                onAdd={canChat ? add : undefined}
                close={() => open(null)}
              />
            ) : (
              <div className="cq-term-dialog">
                {popup === "tools" ? (
                  <>
                    <DialogTitle>{gt`Sessions and scripts`}</DialogTitle>
                    {projectTools}
                  </>
                ) : null}
                {popup === "options" ? (
                  <>
                    <DialogTitle>{gt`Terminal options`}</DialogTitle>
                    {!reading && activeId ? (
                      <button type="button" onClick={requestRename}>
                        <Pencil />
                        {gt`Rename terminal`}
                      </button>
                    ) : null}
                    <button type="button" onClick={() => open("host")}>
                      <SquareTerminal />
                      {gt`Connection`}
                    </button>
                    <button type="button" disabled={!canFind} onClick={find}>
                      <Search />
                      {gt`Find in output`}
                    </button>
                    {reading ? null : (
                      <>
                        <button type="button" disabled={splitLocked} onClick={() => launch(split)}>
                          <Columns2 />
                          {splitLabel}
                        </button>
                        <button
                          type="button"
                          disabled={splitLocked}
                          onClick={() => launch(splitDown)}
                        >
                          <Rows2 />
                          {splitDownLabel}
                        </button>
                        <button
                          type="button"
                          disabled={!activeId}
                          onClick={() => {
                            activePort()?.bottom();
                            open(null);
                          }}
                        >
                          {gt`Jump to latest`}
                        </button>
                        <button
                          type="button"
                          disabled={!activeId || !writable}
                          onClick={() => {
                            open(null);
                            closeSession(activeId);
                          }}
                        >
                          <Trash2 />
                          {closeLabel}
                        </button>
                      </>
                    )}
                  </>
                ) : null}
                {popup === "host" ? (
                  <>
                    <DialogTitle>{gt`Connection`}</DialogTitle>
                    <div className="cq-term-line">
                      {led}
                      <strong>{host}</strong> · {online ? gt`Connected` : gt`Offline`}
                    </div>
                    <button type="button" aria-label={gt`Copy working directory`} onClick={copy}>
                      <FolderOpen />
                      <code>{workingDirectory}</code>
                    </button>
                  </>
                ) : null}
                {popup === "rename" ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const next = text.trim();
                      if (!next) return;
                      rename(new Map(custom).set(activeId, next));
                      open(null);
                    }}
                  >
                    <DialogTitle>{gt`Rename terminal`}</DialogTitle>
                    <input
                      aria-label={gt`Terminal name`}
                      maxLength={40}
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                    />
                    <button className="cq-term-primary" disabled={!text.trim()} type="submit">
                      {gt`Save`}
                    </button>
                  </form>
                ) : null}
                {popup === "fix" || popup === "rerun" || popup === "script" ? (
                  <>
                    <DialogTitle>
                      {popup === "fix"
                        ? gt`Fix with agent`
                        : popup === "script"
                          ? gt`Run project script`
                          : gt`Rerun`}
                    </DialogTitle>
                    <div className="cq-term-line">
                      {led}
                      {popup === "fix"
                        ? gt`Add to your unsent draft`
                        : gt`New shell on ${{ host }}`}
                      <code>{popup === "fix" ? workingDirectory : target?.cwd}</code>
                    </div>
                    {popup !== "fix" && target?.cwd !== context?.cwd && (
                      <p role="status">{gt`Workspace changed. Review the command again.`}</p>
                    )}
                    {popup === "rerun" &&
                    target?.cwd === context?.cwd &&
                    text.trim() &&
                    !validRerun ? (
                      <p role="status">
                        {gt`Enter one command without line breaks or control characters.`}
                      </p>
                    ) : null}
                    <textarea
                      aria-label={popup === "fix" ? gt`Message` : gt`Command`}
                      spellCheck={false}
                      readOnly={popup === "script"}
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                    />
                    <button
                      className="cq-term-primary"
                      type="button"
                      disabled={popup === "fix" ? !canChat || !text.trim() : !readyToRun}
                      onClick={() => {
                        if (popup === "fix") {
                          if (
                            canChat &&
                            readEnvironmentScope(
                              threadRef.environmentId,
                              AuthOrchestrationOperateScope,
                            ) &&
                            actions?.addText(text)
                          ) {
                            open(null);
                            if (panel) actions.onRevealChat?.();
                            hide();
                          }
                        } else run();
                      }}
                    >
                      {popup === "fix" ? gt`Add to chat` : gt`Run in new shell`}
                    </button>
                  </>
                ) : null}
              </div>
            )}
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}
