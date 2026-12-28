import "./LiveComposerDock.css";

import { toServerClock } from "@t3tools/client-runtime/clock";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { liveThoughtLine } from "@t3tools/client-runtime/work-log/presentation";
import {
  canStopTurnItem,
  orchestrationV2RunWorkStartedAt,
  type EnvironmentId,
  type RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages, plural, part, n } from "gt-react";
import {
  Activity,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleStop,
  Ellipsis,
  FilePenLine,
  Files,
  ListOrdered,
  ShieldCheck,
  ShieldX,
  SquareTerminal,
  TriangleAlert,
} from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

import type { ToolCallDiffTarget } from "../../diffPanelStore";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { useClientSettings } from "../../hooks/useSettings";
import { tickTextContent } from "../../lib/tickTextContent";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  dockActionLabel,
  dockDetails,
  LIVE_DOCK_LOG_LIMIT,
  liveDockActivity,
  liveDockWork,
  stepSegments,
  type LiveDockWork,
} from "./LiveComposerDock.logic";
import type { LiveAgentStatus } from "./LiveRunDetails.logic";
import { keepFocus, LiveStrip, workFacts, type StripWork } from "./LiveStrip";
import { liveClock, type LiveTab } from "./liveTimeline.logic";
import { StopToolCallButton, useCanStopToolCalls } from "./StopToolCallButton";
import { V2ItemInspector } from "./V2ItemInspector";

/** A stopped command takes its button away; without this the keyboard would lose its place. */
function keepFocusInDock(node: HTMLSpanElement) {
  return () => {
    if (!node.contains(document.activeElement)) return;
    node
      .closest("[data-live-dock-head]")
      ?.querySelector<HTMLElement>("[data-live-strip-toggle]")
      ?.focus({ preventScroll: true });
  };
}

function Steps({
  completed,
  total,
  running,
}: {
  completed: number;
  total: number;
  running: boolean;
}) {
  const gt = useGT();
  return (
    <span data-live-dock-steps="">
      <span data-step-bars="" aria-hidden>
        {stepSegments(completed, total, running).map(({ id, state, size }) => (
          <i key={id} data-step={state} style={{ flexGrow: size }} />
        ))}
      </span>
      <span className="@max-[28rem]/live-dock:sr-only">
        {running
          ? gt`Step ${{ step: completed + 1 }} of ${{ total }}`
          : gt`${{ completed }} of ${{ total }} done`}
      </span>
      <span className="@min-[28rem]/live-dock:hidden" aria-hidden>
        {running ? completed + 1 : completed}/{total}
      </span>
    </span>
  );
}

interface Tools {
  workspaceRoot?: string | undefined;
  onOpenToolDiff?: ((target: ToolCallDiffTarget) => void) | undefined;
  onOpenFiles?: (() => void) | undefined;
  onOpenChanges?: (() => void) | undefined;
  onOpenTerminal?: (() => void) | undefined;
}

function Action({
  row,
  environmentId,
  startedAt,
  canStop,
  tools,
}: {
  row: LiveDockWork["rows"][number];
  environmentId: EnvironmentId | null | undefined;
  startedAt: string | null | undefined;
  canStop: boolean;
  tools: Tools;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const { item } = row;
  const { state, label, verified } = dockActionLabel(row, m);
  const failed = state === "failed";
  const edit = item.type === "file_change" ? item : null;
  // Opened on request, so it names the whole command; the header above keeps to the program.
  const command = item.type === "command_execution" ? commandDisplayText(item.input).trim() : null;
  const Icon = failed
    ? TriangleAlert
    : state === "stopped"
      ? CircleStop
      : command !== null
        ? SquareTerminal
        : edit
          ? FilePenLine
          : Activity;
  const stamp =
    startedAt && item.completedAt && liveClock(startedAt, DateTime.toEpochMillis(item.completedAt));
  const inspect = Boolean(environmentId) && item.type !== "compaction" && item.type !== "subagent";
  const summary = (
    <>
      <span data-action-icon="">
        <Icon size={13} aria-hidden />
      </span>
      <span data-action-label="" dir="auto">
        {command ? (
          <code dir="ltr">{command.slice(0, 500)}</code>
        ) : edit && (edit.changes?.length ?? 0) <= 1 ? (
          <>
            {failed || state === "stopped"
              ? gt`Edit`
              : state === "running"
                ? gt`Editing`
                : gt`Edited`}{" "}
            <code dir="ltr">{formatWorkspaceRelativePath(edit.fileName, tools.workspaceRoot)}</code>
          </>
        ) : (
          label
        )}
      </span>
      {edit && !failed && (
        <>
          {edit.additions !== undefined && <small data-added="">+{edit.additions}</small>}
          {edit.deletions !== undefined && <small data-removed="">−{edit.deletions}</small>}
        </>
      )}
      {verified && (
        <small data-added="">
          <Check size={14} aria-hidden />
          {gt`Passed`}
        </small>
      )}
      {failed && <small>{gt`Failed`}</small>}
      {state === "stopped" && <small>{gt`Stopped`}</small>}
      <time>{state === "running" ? gt`Now` : stamp}</time>
      {inspect && <ChevronRight size={13} aria-hidden />}
    </>
  );
  if (!inspect || !environmentId) {
    return (
      <div data-live-row="">
        <div data-live-action={state}>{summary}</div>
      </div>
    );
  }
  const toggle = (details: HTMLDetailsElement) => {
    const top = () => details.getBoundingClientRect().top;
    const before = top();
    flushSync(() => setOpen(details.open));
    // The log is pinned to its end, so an output opening in it would push its own row out of view.
    const log = details.closest("[data-live-dock-log]");
    if (!log) return;
    const position = log.scrollTop + top() - before;
    // Output heights are fractional, and a list left a pixel short of its end stops following it.
    log.scrollTop = position > -2 ? 0 : position;
  };
  return (
    <div data-live-row="">
      <details data-live-action={state} onToggle={(event) => toggle(event.currentTarget)}>
        <summary>{summary}</summary>
        {open && (
          <div data-action-output="">
            <V2ItemInspector
              projectedItem={row}
              environmentId={environmentId}
              workspaceRoot={tools.workspaceRoot}
              onOpenToolDiff={tools.onOpenToolDiff}
            />
            {failed && <p>{gt`Send a follow-up to ask the agent to fix this or try again.`}</p>}
          </div>
        )}
      </details>
      {canStop && canStopTurnItem(item) && (
        <span data-live-row-stop="">
          <StopToolCallButton environmentId={environmentId} row={row} />
        </span>
      )}
    </div>
  );
}

/** The strip while this thread's own run is live. The queue stays mounted while it is folded. */
export function LiveComposerDock({
  projection,
  runId,
  status,
  startedAt,
  currentStep,
  completedSteps,
  totalSteps,
  queueCount,
  queue,
  work = null,
  open,
  onOpenChange,
  stopRef,
  environmentId,
  openQueueFor,
  initialTab = null,
  onTabChange,
  ...tools
}: Tools & {
  projection: ThreadStructure | null | undefined;
  runId: RunId | null | undefined;
  status: LiveAgentStatus;
  startedAt: string | null | undefined;
  currentStep: string | null | undefined;
  completedSteps: number;
  totalSteps: number;
  queueCount: number;
  /** The queue's rows. This header already counts and folds them. */
  queue: ReactNode;
  work?: StripWork | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  stopRef: (node: HTMLDivElement | null) => void;
  /** Times the run by its own machine's clock. Without it, by this one's. */
  environmentId?: EnvironmentId | null | undefined;
  /** The queued message being edited, or whose edit came back. A new one unfolds the queue. */
  openQueueFor?: string | null | undefined;
  /** The list the reader left open in this thread. None shows until they ask. */
  initialTab?: LiveTab | null;
  onTabChange?: (tab: LiveTab | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const visibility = useClientSettings((settings) => settings.toolCallVisibility);
  const [queueOpen, setQueueOpen] = useState(true);
  const [openedFor, setOpenedFor] = useState(openQueueFor);
  if (openedFor !== openQueueFor) {
    setOpenedFor(openQueueFor);
    if (openQueueFor) setQueueOpen(true);
  }
  const [tab, setTab] = useState(initialTab);
  const [extra, setExtra] = useState(0);
  const [allFailures, setAllFailures] = useState(false);
  const queueId = useId();
  const logId = useId();
  const selected = useRef<HTMLButtonElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const earlier = useRef<HTMLButtonElement>(null);
  const failuresToggle = useRef<HTMLButtonElement>(null);
  const run = projection?.runs.find((entry) => entry.id === runId);
  const { rows, stoppable } = liveDockWork(projection, runId, visibility);
  const canStop = useCanStopToolCalls(environmentId);
  const limit = tab === "activity" ? 2 : LIVE_DOCK_LOG_LIMIT;
  const details = dockDetails(rows, tab, limit + extra);
  const { failures } = details;
  const stepRunning = Boolean(currentStep) && completedSteps < totalSteps;
  const live = status === "working" || status === "preparing" || status === "waiting";
  const start = startedAt ?? (run && DateTime.formatIso(orchestrationV2RunWorkStartedAt(run)));
  const statusLabel = {
    working: gt`Working`,
    waiting: gt`Waiting`,
    done: gt`Done`,
    stopped: gt`Stopped`,
    failed: gt`Failed`,
    preparing: gt`Preparing`,
    offline: gt`Disconnected`,
    idle: gt`Idle`,
  }[status];
  const title =
    (status === "working" &&
      (liveThoughtLine(currentStep ?? "") || liveDockActivity(projection, runId, visibility, m))) ||
    statusLabel;
  const queueHeld = projection?.runs.some(
    (entry) => entry.status === "queued" && entry.queueHeld === true,
  );

  const { failed: failedCount, files, checks, passed, failedCheck } = details;
  const controls = [
    {
      key: "activity",
      label: failedCount
        ? gt`Activity · ${{ count: failedCount }} failed`
        : gt`Activity · ${{ count: rows.length }}`,
      Icon: failedCount ? TriangleAlert : Activity,
      count: failedCount || rows.length,
      failed: failedCount > 0,
    },
    {
      key: "files",
      label: gt`Files changed · ${{ count: files }}`,
      Icon: Files,
      count: files || null,
      failed: false,
    },
    {
      key: "checks",
      label: failedCheck
        ? gt`Checks · ${{ passed }} of ${{ checks }} passed, some failed`
        : gt`Checks · ${{ passed }} of ${{ checks }} passed`,
      Icon: failedCheck ? ShieldX : ShieldCheck,
      count: checks ? `${passed}/${checks}` : null,
      failed: failedCheck,
    },
  ] as const;
  // A new run can inherit an open panel before it has a matching action.
  const emptyPanel = (tab === "files" && !files) || (tab === "checks" && !checks);
  const choose = (next: LiveTab | null) => {
    const chosen = next === tab ? null : next;
    setTab(chosen);
    onTabChange?.(chosen);
    setAllFailures(false);
    setExtra(0);
  };
  // Hiding a focused row would drop the focus on the page.
  const rowFocused = () => log.current?.contains(log.current.ownerDocument.activeElement);
  const toggleEarlier = () => {
    if (extra && rowFocused()) earlier.current?.focus();
    setExtra(extra ? 0 : LIVE_DOCK_LOG_LIMIT);
  };
  const toggleFailures = () => {
    if (allFailures && rowFocused()) failuresToggle.current?.focus();
    setAllFailures(!allFailures);
  };
  const escape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    const row =
      event.target instanceof Element
        ? event.target.closest("details[open][data-live-action]")
        : null;
    if (row instanceof HTMLDetailsElement) {
      row.open = false;
      row.querySelector("summary")?.focus({ preventScroll: true });
    } else if (allFailures && failuresToggle.current) {
      failuresToggle.current.focus();
      setAllFailures(false);
    } else if (extra && earlier.current) {
      earlier.current.focus();
      setExtra(0);
    } else if (tab) {
      selected.current?.focus({ preventScroll: true });
      choose(null);
    } else if (open && event.currentTarget.hasAttribute("data-live-controls")) {
      // A focused tooltip trigger consumes Escape before the outer strip's bubbling handler.
      event.currentTarget
        .closest("[data-live-dock]")
        ?.querySelector<HTMLButtonElement>("[data-live-strip-toggle]")
        ?.focus({ preventScroll: true });
      onOpenChange(false);
    } else return;
    event.stopPropagation();
    event.preventDefault();
  };
  const action = (row: LiveDockWork["rows"][number]) => (
    <Action
      key={row.item.id}
      row={row}
      environmentId={environmentId}
      startedAt={start}
      canStop={canStop}
      tools={tools}
    />
  );
  const openTool = (label: string, open: (() => void) | undefined) =>
    open && (
      <button type="button" data-live-dock-toggle="" onClick={open}>
        {label}
        <ArrowUpRight size={14} aria-hidden />
      </button>
    );
  const queued = gt`${plural(
    { count: queueCount },
    {
      one: part`${{ count: queueCount }} queued`,
      other: part`${{ count: queueCount }} queued`,
    },
  )}`;
  const facts = [
    ...(failedCount > 0
      ? [{ key: "failed", text: gt`${{ count: failedCount }} failed`, status: "failed" as const }]
      : []),
    ...workFacts(work, gt),
    ...(queueCount > 0 ? [{ key: "queue", text: queued, status: "idle" as const }] : []),
  ];
  return (
    <LiveStrip
      work={work}
      status={status}
      title={title}
      clock={
        start &&
        Number.isFinite(Date.parse(start)) && (
          <time
            ref={tickTextContent(
              (now) =>
                liveClock(
                  start,
                  run?.completedAt
                    ? DateTime.toEpochMillis(run.completedAt)
                    : environmentId
                      ? toServerClock(environmentId, now)
                      : now,
                ) ?? "",
              live,
            )}
          />
        )
      }
      steps={
        totalSteps > 0 && (
          <Steps completed={completedSteps} total={totalSteps} running={stepRunning} />
        )
      }
      facts={facts}
      actions={
        <>
          {canStop && environmentId && stoppable && (
            <span
              key={stoppable.item.id}
              ref={keepFocusInDock}
              data-live-stop-step=""
              onPointerDown={keepFocus}
            >
              <StopToolCallButton environmentId={environmentId} row={stoppable} standalone />
            </span>
          )}
          <div ref={stopRef} data-live-dock-stop="" />
        </>
      }
      expandable={
        rows.length > 0 || queueCount > 0 || Boolean(openQueueFor || work?.busy || emptyPanel)
      }
      open={open}
      onOpenChange={onOpenChange}
    >
      {queueCount > 0 && (
        <div data-live-queue="">
          <button
            type="button"
            data-live-dock-toggle=""
            aria-expanded={queueOpen}
            aria-controls={queueId}
            onPointerDown={keepFocus}
            onClick={() => setQueueOpen(!queueOpen)}
          >
            <ListOrdered size={14} aria-hidden />
            {queued}
            <ChevronDown size={13} aria-hidden />
          </button>
          {(queueHeld || live) && <span>{queueHeld ? gt`On hold` : gt`After this reply`}</span>}
        </div>
      )}
      <div id={queueId} data-live-dock-body="queue" hidden={queueCount > 0 && !queueOpen}>
        {queue}
      </div>
      <div
        id={logId}
        ref={log}
        data-live-dock-log=""
        role="group"
        aria-label={gt`Run details`}
        onKeyDown={escape}
      >
        {/* Reversed, the list keeps its newest rows in place while older ones open above them. */}
        <div>
          {(tab === "files" || tab === "checks") && (
            <div data-live-links="">
              {tab === "files" ? (
                <>
                  {openTool(gt`Open Files`, tools.onOpenFiles)}
                  {openTool(gt`Open Changes`, tools.onOpenChanges)}
                </>
              ) : (
                openTool(gt`Open Terminal`, tools.onOpenTerminal)
              )}
              {emptyPanel && (
                <button
                  type="button"
                  data-live-dock-toggle=""
                  onPointerDown={keepFocus}
                  onClick={() => {
                    if (rowFocused()) selected.current?.focus({ preventScroll: true });
                    choose(null);
                  }}
                >
                  {tab === "files" ? gt`Close Files` : gt`Close Checks`}
                </button>
              )}
            </div>
          )}
          {details.visible.map(action)}
          {tab === "files" && !details.files && (
            <p>{gt`Changes will appear here as the agent edits files.`}</p>
          )}
          {tab === "checks" && !details.checks && (
            <p>{gt`Checks appear here when this task runs them.`}</p>
          )}
          {(allFailures ? failures : failures.slice(-1)).map(action)}
        </div>
      </div>
      <div data-live-navigation="">
        {(extra > 0 || details.earlier > 0 || failures.length > 1) && (
          <div data-live-earlier="" onKeyDown={escape}>
            {(extra > 0 || details.earlier > 0) && (
              <button
                type="button"
                data-live-dock-toggle=""
                ref={earlier}
                aria-expanded={extra > 0}
                aria-controls={logId}
                onPointerDown={keepFocus}
                onClick={toggleEarlier}
              >
                <Ellipsis size={16} aria-hidden />
                {extra
                  ? gt`Hide earlier actions`
                  : gt`${plural(
                      { count: details.earlier },
                      {
                        one: part`Show ${n} earlier action`,
                        other: part`Show ${n} earlier actions`,
                      },
                    )}`}
              </button>
            )}
            {extra > 0 && details.earlier > 0 && (
              <button
                type="button"
                data-live-dock-toggle=""
                onPointerDown={keepFocus}
                onClick={() => setExtra(extra + LIVE_DOCK_LOG_LIMIT)}
              >
                {gt`Show more`}
              </button>
            )}
            {failures.length > 1 && (
              <button
                type="button"
                data-live-dock-toggle=""
                data-live-failures=""
                ref={failuresToggle}
                aria-expanded={allFailures}
                aria-controls={logId}
                onPointerDown={keepFocus}
                onClick={toggleFailures}
              >
                {gt`${plural(
                  { count: failures.length - 1 },
                  {
                    one: part`${n} earlier failure`,
                    other: part`${n} earlier failures`,
                  },
                )}`}
                <ChevronDown size={13} aria-hidden />
              </button>
            )}
          </div>
        )}
        {run && rows.length > 0 && (
          <div
            data-live-controls=""
            role="group"
            aria-label={gt`Run details`}
            onKeyDownCapture={escape}
          >
            {controls.map(({ key, label, Icon, count, failed }) =>
              count === null ? null : (
                <SharedTooltipTrigger
                  key={key}
                  label={label}
                  render={
                    <button
                      type="button"
                      ref={(emptyPanel ? "activity" : tab) === key ? selected : undefined}
                      aria-label={label}
                      aria-controls={logId}
                      aria-pressed={tab === key}
                      data-failed={failed || undefined}
                      data-live-dock-toggle={key}
                      onPointerDown={keepFocus}
                      onClick={() => choose(key)}
                    />
                  }
                >
                  <Icon size={14} aria-hidden />
                  <b>{count}</b>
                </SharedTooltipTrigger>
              ),
            )}
          </div>
        )}
      </div>
    </LiveStrip>
  );
}
