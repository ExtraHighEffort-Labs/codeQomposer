/* oxlint-disable shadcn/no-unknown-classes -- AutomationList.css owns the task list and editor. */
import { Link } from "@tanstack/react-router";
import type { ScheduledTask } from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  CalendarDays,
  ChevronDown,
  Clock3,
  Folder,
  Globe2,
  Inbox,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Webhook,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { SCHEDULED_TASK_TEMPLATES } from "@t3tools/client-runtime/scheduled-task-templates";
import { useEnvironments } from "../../state/environments";
import {
  scheduledTaskExampleDraft,
  type DraftState,
} from "../settings/scheduledTasksSettings.logic";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { formatClockTime, formatShortDate, getViewerTimeZone } from "./AlmanacIndex.logic";
import { statusLabelFor } from "./AlmanacRuns";
import { classifyRunStatus } from "./AlmanacRuns.logic";
import type { AlmanacTask } from "./AlmanacTypes";
import { AutomationMenu, type AutomationControls } from "./AutomationMenu";
import type { useAlmanac } from "./useAlmanac";

function TriggerIcon({ trigger }: { trigger: ScheduledTask["schedule"]["type"] }) {
  const Icon = { fixed_time: CalendarDays, interval: Repeat, once: Clock3, webhook: Webhook }[
    trigger
  ];
  return (
    <span className="at-icon" data-trigger={trigger}>
      <Icon size={20} aria-hidden />
    </span>
  );
}

function NextRun({ row }: { row: AlmanacTask }) {
  const gt = useGT();
  const locale = useLocale();
  const { task } = row;
  const at = task.nextRunAt;
  if (task.blockedByPolicy) return <span className="at-warning">{task.blockedByPolicy}</span>;
  if (!task.enabled) return gt`Paused`;
  if (task.schedule.type === "webhook") return gt`Listening for requests`;
  if (!at) return gt`Not scheduled`;
  return (
    <time dateTime={at}>
      {gt`Next run ${{ date: formatShortDate(at, locale) }} at ${{ time: formatClockTime(at, locale) }}`}
    </time>
  );
}

function TaskRow({
  row,
  controls,
  showMachine,
}: {
  row: AlmanacTask;
  controls: AutomationControls;
  showMachine: boolean;
}) {
  const gt = useGT();
  const { task } = row;
  const label = task.enabled
    ? gt`Pause ${{ title: task.title }}`
    : gt`Resume ${{ title: task.title }}`;
  const Toggle = task.enabled ? Pause : Play;
  return (
    <li className="at-row">
      <TriggerIcon trigger={task.schedule.type} />
      <div className="at-name">
        <button
          type="button"
          onClick={() => (row.canEdit ? controls.onAdvanced(row) : controls.open(row))}
        >
          {task.title}
        </button>
        <small>
          {row.project} · {row.agent}
          {showMachine && <> · {row.machine}</>}
        </small>
        {(row.status === "waiting" || row.status === "failed" || row.status === "running") && (
          <button
            type="button"
            className="at-result"
            data-state={row.status}
            onClick={() => controls.open(row, row.status === "waiting" ? "inbox" : "runs")}
          >
            {row.status === "waiting"
              ? gt`Needs you`
              : row.status === "running"
                ? gt`Running`
                : gt`Run failed`}
          </button>
        )}
      </div>
      <div className="at-next">
        <b>
          <NextRun row={row} />
        </b>
        <small>
          {task.schedule.type === "webhook" ? gt`Webhook` : row.scheduleLabel}
          {task.schedule.type === "fixed_time" && row.timeZone !== getViewerTimeZone() && (
            <> · {row.timeZone.replaceAll("_", " ")}</>
          )}
        </small>
      </div>
      <div className="at-actions">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="at-toggle"
                aria-label={label}
                disabled={
                  controls.busy || !row.canEdit || (!task.enabled && Boolean(task.blockedByPolicy))
                }
                onClick={() => controls.onToggle(row)}
              >
                <Toggle aria-hidden size={14} fill="currentColor" />
              </button>
            }
          />
          <TooltipPopup>{label}</TooltipPopup>
        </Tooltip>
        <AutomationMenu list row={row} page={controls} remove={() => controls.remove(row)} />
      </div>
    </li>
  );
}

function Examples({
  busy,
  onUse,
}: {
  busy: boolean;
  onUse: (template: Partial<DraftState>) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <section>
      <h2>{gt`Start from an example`}</h2>
      <ul>
        {SCHEDULED_TASK_TEMPLATES.map((example) => {
          const title = messages(example.title);
          return (
            <li key={example.id} className="at-row">
              <TriggerIcon trigger={example.schedule.type} />
              <div className="at-name">
                <b>{title}</b>
                <small>{messages(example.description)}</small>
              </div>
              <div className="at-next">
                <b>{messages(example.badge)}</b>
              </div>
              <div className="at-actions">
                <button
                  type="button"
                  className="at-run"
                  disabled={busy}
                  aria-label={gt`Use example: ${{ title }}`}
                  onClick={() => onUse(scheduledTaskExampleDraft(example, messages))}
                >
                  {gt`Use example`}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AutomationList({
  source,
  controls,
  canCreate,
  unavailable,
  onUseExample,
}: {
  source: ReturnType<typeof useAlmanac>;
  controls: AutomationControls;
  canCreate: boolean;
  unavailable: boolean;
  onUseExample: (template: Partial<DraftState>) => void;
}) {
  const gt = useGT();
  const back = useNavigateToMainApp();
  const { scope, search, selectScope, groups } = useSettingsScope();
  const { environments } = useEnvironments();
  const { tasks, machines, errors, loading } = source;
  const projects = groups.filter(
    (group) =>
      !search.machine ||
      group.memberProjects.some((member) => member.environmentId === search.machine),
  );
  const sections = [
    {
      label: gt`Active`,
      paused: false,
      rows: tasks.filter(({ task }) => task.enabled && !task.blockedByPolicy),
    },
    {
      label: gt`Paused`,
      paused: true,
      rows: tasks.filter(({ task }) => !task.enabled || task.blockedByPolicy),
    },
  ];
  const filtered = Boolean(search.machine || search.project || search.checkout);
  const offersExamples =
    canCreate &&
    !unavailable &&
    !filtered &&
    !loading &&
    !errors.length &&
    !tasks.length &&
    scope.kind !== "unavailable";
  const empty = loading
    ? gt`Loading automations…`
    : scope.kind === "unavailable"
      ? scope.message
      : unavailable
        ? gt`This automation or run is unavailable on this machine.`
        : !machines.length
          ? gt`Connect a machine with permission to view automations.`
          : filtered
            ? gt`No automations match your filters.`
            : gt`Schedule an agent to work on a project or respond to a webhook.`;
  return (
    <section className="at-scroll" aria-label={gt`Automations`}>
      <div className="at-page">
        <header className="at-head">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  className="at-tool"
                  type="button"
                  aria-label={gt`Back to workspace`}
                  onClick={() => void back()}
                >
                  <ArrowLeft size={17} />
                </button>
              }
            />
            <TooltipPopup>{gt`Back to workspace`}</TooltipPopup>
          </Tooltip>
          <h1>{gt`Automations`}</h1>
          <button
            type="button"
            className="at-new"
            disabled={!canCreate || controls.busy || unavailable}
            onClick={controls.onNew}
          >
            <Plus size={16} />
            {gt`New automation`}
          </button>
        </header>
        <search className="at-bar" aria-label={gt`Filter automations`}>
          <div className="at-picker">
            <Folder size={15} aria-hidden />
            <select
              aria-label={gt`Project`}
              value={search.project ?? ""}
              onChange={(event) =>
                selectScope({ machine: search.machine, project: event.target.value || undefined })
              }
            >
              <option value="">{gt`All projects`}</option>
              {search.project && !projects.some((group) => group.projectKey === search.project) && (
                <option value={search.project}>{gt`Unavailable project`}</option>
              )}
              {projects.map((group) => (
                <option key={group.projectKey} value={group.projectKey}>
                  {group.displayName}
                </option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden />
          </div>
          {(environments.length > 1 || search.machine) && (
            <div className="at-picker">
              <select
                aria-label={gt`Machine`}
                value={search.machine ?? ""}
                onChange={(event) =>
                  selectScope({ project: search.project, machine: event.target.value || undefined })
                }
              >
                <option value="">{gt`All machines`}</option>
                {search.machine &&
                  !environments.some((env) => env.environmentId === search.machine) && (
                    <option value={search.machine}>{gt`Unavailable machine`}</option>
                  )}
                {environments.map((env) => (
                  <option key={env.environmentId} value={env.environmentId}>
                    {env.label}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} aria-hidden />
            </div>
          )}
          {search.checkout && <span>{scope.label}</span>}
          {filtered && (
            <button type="button" onClick={() => selectScope({})}>
              {gt`Clear filters`}
            </button>
          )}
          <div className="at-tools">
            <span className="at-zone">
              <Globe2 aria-hidden size={14} />
              {getViewerTimeZone().replaceAll("_", " ")}
            </span>
            {tasks.length > 0 && (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Link
                        className="at-tool"
                        to="/automations"
                        search={{ ...search, view: "overview" }}
                        aria-label={gt`Calendar and search`}
                      >
                        <CalendarClock size={16} />
                      </Link>
                    }
                  />
                  <TooltipPopup>{gt`Calendar and search`}</TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Link
                        className="at-tool"
                        to="/automations"
                        search={{ ...search, view: "inbox" }}
                        aria-label={gt`Inbox`}
                      >
                        <Inbox size={16} />
                      </Link>
                    }
                  />
                  <TooltipPopup>{gt`Inbox`}</TooltipPopup>
                </Tooltip>
              </>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="at-tool"
                    aria-label={gt`Refresh`}
                    onClick={controls.refresh}
                  >
                    <RefreshCw size={15} />
                  </button>
                }
              />
              <TooltipPopup>{gt`Refresh`}</TooltipPopup>
            </Tooltip>
          </div>
        </search>
        {[...new Set(errors)].map((error) => (
          <p key={error} role="alert" className="at-warning">
            {error}
          </p>
        ))}
        {!canCreate && machines.length > 0 && !loading && (
          <p className="at-note">
            {gt`This connection can see tasks but cannot create or change them.`}
          </p>
        )}
        {unavailable || !tasks.length ? (
          <div className="at-note">
            <p role="status">{empty}</p>
            {unavailable && (
              <button type="button" onClick={controls.back}>
                {gt`All automations`}
              </button>
            )}
          </div>
        ) : (
          sections.map(
            ({ label, paused, rows }) =>
              rows.length > 0 && (
                <section key={label} data-paused={paused}>
                  <h2>
                    {label} <span>{rows.length}</span>
                  </h2>
                  <ul>
                    {rows.map((row) => (
                      <TaskRow
                        key={row.key}
                        row={row}
                        controls={controls}
                        showMachine={machines.length > 1}
                      />
                    ))}
                  </ul>
                </section>
              ),
          )
        )}
        {offersExamples && <Examples busy={controls.busy} onUse={onUseExample} />}
      </div>
    </section>
  );
}

export function AutomationEditor({
  row,
  task,
  controls,
  source,
  children,
}: {
  row: AlmanacTask | undefined;
  task: ScheduledTask | null;
  controls: AutomationControls;
  source: ReturnType<typeof useAlmanac>;
  children: (saving: boolean, onSavingChange: (saving: boolean) => void) => ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const gt = useGT();
  const locale = useLocale();
  const busy = saving || controls.busy;
  return (
    <section className="at-scroll" aria-label={gt`Automation details`}>
      <div className="at-page at-editor">
        <button type="button" className="at-back" disabled={busy} onClick={controls.back}>
          <ArrowLeft size={16} />
          {gt`Automations`}
        </button>
        <header className="at-head">
          {task && <TriggerIcon trigger={task.schedule.type} />}
          <h1>{task?.title ?? gt`New automation`}</h1>
          {row && (
            <>
              <span
                className="at-badge"
                data-paused={!row.task.enabled || Boolean(row.task.blockedByPolicy)}
              >
                {row.task.blockedByPolicy
                  ? gt`Blocked`
                  : row.task.enabled
                    ? gt`Active`
                    : gt`Paused`}
              </span>
              {task?.schedule.type === "webhook" ? (
                <button
                  type="button"
                  className="at-run"
                  disabled={busy || !row.canEdit}
                  onClick={() => controls.open(row, "webhook")}
                >
                  <Webhook size={14} />
                  {gt`Recent requests`}
                </button>
              ) : (
                <button
                  type="button"
                  className="at-run"
                  disabled={busy || !row.canRun}
                  onClick={() => controls.onRun(row)}
                >
                  <Play size={14} />
                  {gt`Run now`}
                </button>
              )}
            </>
          )}
        </header>
        {row && (
          <p className="at-summary">
            {row.machine} · <NextRun row={row} />
            {row.task.nextRunAt && row.task.enabled && !row.task.blockedByPolicy && (
              <> · {getViewerTimeZone()}</>
            )}
          </p>
        )}
        {children(busy, setSaving)}
        {row && (
          <section>
            <h2>
              {gt`Recent runs`}
              <button type="button" disabled={busy} onClick={() => controls.open(row, "runs")}>
                {gt`Run history`}
              </button>
            </h2>
            {!row.runs.length && (
              <p className="at-note" role="status">
                {source.loading
                  ? gt`Loading runs…`
                  : source.errors.length
                    ? gt`Run history is unavailable. Try refreshing.`
                    : gt`No runs yet`}
              </p>
            )}
            <ul>
              {row.runs.slice(0, 3).map((run) => {
                const status = classifyRunStatus(run.status, run.approvalCount);
                return (
                  <li className="at-past" key={run.runId}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => controls.open(row, "runs", run)}
                    >
                      <time dateTime={run.startedAt}>
                        {formatShortDate(run.startedAt, locale)} ·{" "}
                        {formatClockTime(run.startedAt, locale)}
                      </time>
                      {statusLabelFor(status.kind, run.status, gt)}
                    </button>
                    {run.threadId && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => controls.onThread(row, run)}
                      >
                        {gt`Open chat`} <ArrowUpRight size={14} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </section>
  );
}
