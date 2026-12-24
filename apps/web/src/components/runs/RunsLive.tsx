import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { threadDisplayTitle } from "@t3tools/shared/localNaming";
import { useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  ArrowDownWideNarrowIcon,
  ArrowRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  Clock3Icon,
  Columns2Icon,
  FolderIcon,
  PinIcon,
  RotateCcwIcon,
  SearchIcon,
  SquareIcon,
} from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { readThreadShell } from "../../state/entities";
import { readEnvironment, useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  formatRelativeElapsed,
  relativeTimeElapsedMs,
} from "@t3tools/client-runtime/relative-time";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderMark, RunArt } from "./RunArt";
import { liveStopTarget, savedRunPick } from "./runGroups.logic";
import { LiveProgress, RunWindowList, useRunSearchShortcut } from "./RunsInbox";
import { liveRunRows, type LiveStatus, type RunSortMode } from "./RunsInbox.logic";
import type { RunGroup, RunItem } from "./types";
import "./RunsLive.css";

type OpenRun = (group: RunGroup, item: RunItem, retry?: boolean) => void;

export function RunsLive({
  groups,
  restored,
  onOpen,
}: {
  groups: readonly RunGroup[];
  restored: string | null;
  onOpen: OpenRun;
}) {
  const gt = useGT();
  const search = useRunSearchShortcut();
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("");
  const [sort, setSort] = useState<RunSortMode>("recent");
  const [filter, setFilter] = useState<LiveStatus | "all">("all");
  const origin = useRef<HTMLButtonElement | null>(null);
  const connected = useConnectedEnvironmentIds();
  const { rows, counts, projects } = liveRunRows(groups, query, project, sort);
  const visible = filter === "all" ? rows : rows.filter((row) => row.status === filter);
  const labels = {
    all: gt`All`,
    working: gt`Working`,
    needs: gt`Waiting`,
    failed: gt`Failed`,
    ready: gt`Completed`,
    stopped: gt`Stopped`,
  };
  const filters: (LiveStatus | "all")[] = ["all", "working", "needs", "failed", "ready"];
  if (counts.stopped || filter === "stopped") filters.push("stopped");
  const saved = savedRunPick(groups, restored);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore keyboard focus when React reveals the list after a run closes.
  useLayoutEffect(() => {
    const button = origin.current;
    if (!button) return;
    origin.current = null;
    (button.isConnected && !button.disabled ? button : search.current)?.focus();
  }, [search]);

  function open(button: HTMLButtonElement, group: RunGroup, run: RunItem, retry = false) {
    origin.current = button;
    onOpen(group, run, retry);
  }

  return (
    <div data-runs-inbox="" data-runs-live="">
      <search data-ri-find="">
        <div data-live-tools="">
          <div data-ri-sbox="">
            <SearchIcon size={15} aria-hidden />
            <input
              ref={search}
              data-ri-sinput=""
              type="search"
              value={query}
              aria-label={gt`Search runs`}
              placeholder={gt`Search runs, models or branches`}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing && query) {
                  event.preventDefault();
                  setQuery("");
                }
              }}
            />
            {!query && (
              <kbd data-ri-kbd="" aria-hidden>
                /
              </kbd>
            )}
          </div>
          <label data-live-project="">
            <FolderIcon size={15} aria-hidden />
            <select
              aria-label={gt`Filter runs by project`}
              value={project}
              onChange={(event) => setProject(event.target.value)}
            >
              <option value="">{gt`All projects`}</option>
              {project && !projects.has(project) && (
                <option value={project}>{gt`Unavailable project`}</option>
              )}
              {Array.from(projects, ([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {saved && (
            <button
              type="button"
              data-live-picked=""
              onClick={(event) => open(event.currentTarget, saved.group, saved.run)}
            >
              <PinIcon size={14} aria-hidden />
              {gt`Your pick`}
            </button>
          )}
        </div>
        <div data-ri-filters="">
          <div data-ri-filter-group="" role="group" aria-label={gt`Filter runs by status`}>
            {filters.map((id) => (
              <button
                type="button"
                key={id}
                data-ri-filter={id}
                aria-pressed={id === filter}
                onClick={() => setFilter(id)}
              >
                {labels[id]} <b>{counts[id]}</b>
              </button>
            ))}
          </div>
          <button
            type="button"
            data-ri-sort=""
            aria-pressed={sort === "needs"}
            onClick={() => setSort(sort === "needs" ? "recent" : "needs")}
          >
            <ArrowDownWideNarrowIcon size={14} aria-hidden />
            {sort === "needs" ? gt`Needs you first` : gt`Newest first`}
          </button>
        </div>
      </search>
      <div data-ri-list="" key={JSON.stringify([project, filter, sort, query])}>
        {visible.length ? (
          <RunWindowList
            mode="live"
            items={visible}
            renderRow={({ group, run, status }) => (
              <LiveRunRow
                group={group}
                run={run}
                status={status}
                label={labels[status]}
                connected={connected.includes(run.shell.environmentId)}
                open={open}
              />
            )}
          />
        ) : (
          <div data-ri-empty="">
            <p role="status">
              {query || project
                ? gt`No runs match your current search or filter.`
                : gt`No runs with this status.`}
            </p>
            <button
              type="button"
              data-ri-action=""
              onClick={() => {
                setQuery("");
                setProject("");
                setFilter("all");
                search.current?.focus();
              }}
            >
              {gt`Show all runs`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const statusIcons = {
  working: ActivityIcon,
  needs: Clock3Icon,
  failed: CircleAlertIcon,
  stopped: SquareIcon,
  ready: CircleCheckIcon,
};

const LiveRunRow = memo(function LiveRunRow({
  group,
  run,
  status,
  label,
  connected,
  open,
}: {
  group: RunGroup;
  run: RunItem;
  status: LiveStatus;
  label: string;
  connected: boolean;
  open: (button: HTMLButtonElement, group: RunGroup, run: RunItem, retry?: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { shell } = run;
  const title = group.comparison ? threadDisplayTitle(shell.source) : group.title;
  const now = toServerClock(shell.environmentId, Date.parse(useNowMinute() + ":00Z"));
  const elapsedMs = relativeTimeElapsedMs(shell.updatedAt, now);
  const time = elapsedMs === null ? null : formatRelativeElapsed(elapsedMs, m);
  const Icon = statusIcons[status];
  const active = shell.runtime?.activeRunId;
  const canOperate = useEnvironmentScope(shell.environmentId, AuthOrchestrationOperateScope);
  const stop = status === "working" && liveStopTarget(shell, shell);
  const retry =
    (status === "failed" || run.limited) &&
    shell.latestRun?.status === "failed" &&
    !active &&
    connected &&
    canOperate;
  const review = status === "needs" || status === "failed";
  const identity = [run.agent, run.model, group.machine, shell.branch].filter(Boolean).join(" · ");
  return (
    <div data-live-row={status}>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-live-open=""
              onClick={(event) => open(event.currentTarget, group, run)}
            />
          }
        >
          <span data-ri-thumb="">
            <RunArt group={group} kind="tile" />
          </span>
          <span data-live-copy="">
            <span data-live-title="">
              <b>{title}</b>
              <span>{group.project}</span>
              {group.comparison &&
                (run.picked ? (
                  <PinIcon size={13} aria-label={gt`Picked`} />
                ) : (
                  <Columns2Icon size={13} aria-label={gt`Comparison`} />
                ))}
            </span>
            <span data-live-identity="">
              <ProviderMark entry={run.entry} size={13} />
              <span>{identity}</span>
            </span>
            <span data-live-summary="">
              {status === "working" ? (
                <LiveProgress run={run} compact />
              ) : run.limited ? (
                gt`Plan limit reached`
              ) : shell.hasPendingApprovals ? (
                gt`Approval requested`
              ) : shell.hasPendingUserInput || shell.pendingSubagentRequest ? (
                gt`Waiting for your answer`
              ) : status === "failed" ? (
                gt`Open the run to review the error.`
              ) : (
                shell.source.latestVisibleMessage?.text || label
              )}
            </span>
          </span>
          <span data-live-state="">
            <Icon size={13} aria-hidden />
            {label}
          </span>
          {time && (
            <time dateTime={shell.updatedAt} aria-label={time.label}>
              {time.value}
            </time>
          )}
          {!stop && !retry && (
            <span data-live-action={review ? "review" : "open"}>
              {review ? gt`Review` : gt`Open`} <ArrowRightIcon size={13} aria-hidden />
            </span>
          )}
        </TooltipTrigger>
        <TooltipPopup>
          {title} · {group.project}
          <br />
          {identity}
        </TooltipPopup>
      </Tooltip>
      {stop ? (
        <StopRun
          key={stop.input.runId}
          run={run}
          machine={group.machine}
          disabled={!canOperate || !connected}
        />
      ) : retry ? (
        <button
          type="button"
          data-live-action="retry"
          aria-label={gt`Retry ${{ title }} with another account`}
          onClick={(event) => open(event.currentTarget, group, run, true)}
        >
          <RotateCcwIcon size={13} aria-hidden />
          {gt`Retry`}
        </button>
      ) : null}
    </div>
  );
});

function StopRun({ run, machine, disabled }: { run: RunItem; machine: string; disabled: boolean }) {
  const gt = useGT();
  const [pending, setPending] = useState(false);
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const { environmentId, id } = run.shell;
  async function stop() {
    if (disabled || pending) return;
    const target = liveStopTarget(run.shell, readThreadShell(scopeThreadRef(environmentId, id)));
    if (!target || readEnvironment(environmentId)?.connection.phase !== "connected") {
      toastManager.add({
        type: "error",
        title: gt`The run changed. Open the latest attempt to continue.`,
      });
      return;
    }
    setPending(true);
    const result = await interrupt(target);
    if (result._tag === "Failure") {
      setPending(false);
      toastManager.add({ type: "error", title: gt`Failed to interrupt the current turn.` });
    }
  }
  return (
    <button
      type="button"
      data-live-action="stop"
      disabled={disabled || pending}
      aria-label={gt`Stop ${{ agent: run.agent }} on ${{ machine }} · ${{ title: run.shell.title }}`}
      onClick={() => void stop()}
    >
      <SquareIcon size={10} fill="currentColor" aria-hidden />
      {pending ? gt`Stopping…` : gt`Stop`}
    </button>
  );
}
