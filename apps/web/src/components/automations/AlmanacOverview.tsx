/* oxlint-disable shadcn/no-unknown-classes -- Scoped illustrations and layout live in the Almanac stylesheets. */
import { useId } from "react";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  ArrowRight,
  Bot,
  CalendarClock,
  CalendarDays,
  Check,
  CircleAlert,
  Clock3,
  Hourglass,
  LoaderCircle,
  MessagesSquare,
  Monitor,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  SquareTerminal,
  Sunrise,
  Webhook,
} from "lucide-react";

import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "../ui/tooltip";
import "./AlmanacOverview.css";
import {
  buildAgendaMeta,
  buildHeroContent,
  buildRibbonModel,
  buildTimelineSteps,
  formatDayHeader,
  formatDurationLabel,
  formatRunCardHeading,
  hasMultipleTimeZones,
  hasOpenableThread,
  isUnboundNewThread,
  parseIsoMs,
  resolveOverviewRunStatus,
  resolveViewerTimeZone,
  sortOtherTasks,
  statusChipMeta,
  type OverviewEyebrowIcon,
  type OverviewStatusIcon,
  type OverviewStepKind,
} from "./AlmanacOverview.logic";
import type { AlmanacProps } from "./AlmanacTypes";

function renderStatusIcon(icon: OverviewStatusIcon, size = 12.5) {
  switch (icon) {
    case "hourglass":
      return <Hourglass size={size} aria-hidden="true" />;
    case "loader":
      return <LoaderCircle size={size} aria-hidden="true" />;
    case "check":
      return <Check size={size} strokeWidth={2.4} aria-hidden="true" />;
    case "alert":
      return <CircleAlert size={size} aria-hidden="true" />;
    case "pause":
      return <Pause size={size} aria-hidden="true" />;
    case "clock":
      return <Clock3 size={size} aria-hidden="true" />;
    case "square":
      return <Square size={size} aria-hidden="true" />;
    case "shield":
      return <ShieldAlert size={size} aria-hidden="true" />;
  }
}

function renderEyebrowIcon(icon: OverviewEyebrowIcon) {
  switch (icon) {
    case "sunrise":
      return <Sunrise size={13} aria-hidden="true" />;
    case "clock":
      return <Clock3 size={13} aria-hidden="true" />;
    case "calendar":
      return <CalendarClock size={13} aria-hidden="true" />;
    case "webhook":
      return <Webhook size={13} aria-hidden="true" />;
    case "pause":
      return <Pause size={13} aria-hidden="true" />;
    case "shield":
      return <ShieldAlert size={13} aria-hidden="true" />;
  }
}

function renderStepNodeIcon(kind: OverviewStepKind) {
  switch (kind) {
    case "done":
      return <Check size={11} strokeWidth={3} aria-hidden="true" />;
    case "wait":
      return <Hourglass size={11} strokeWidth={2.4} aria-hidden="true" />;
    case "run":
      return <LoaderCircle size={11} strokeWidth={2.4} aria-hidden="true" />;
    case "fail":
      return <CircleAlert size={11} strokeWidth={2.4} aria-hidden="true" />;
    case "todo":
      return null;
  }
}

export function AlmanacOverview(props: AlmanacProps) {
  const {
    tasks,
    machines,
    now,
    selected,
    run,
    evidence,
    busy,
    open,
    onNew,
    onAdvanced,
    onToggle,
    onRun,
    onThread,
    refresh,
  } = props;

  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const runHeadingId = useId();
  const agendaHeadingId = useId();

  const activeRun = run ?? selected.latest;
  const displayStatus = resolveOverviewRunStatus(selected, activeRun, evidence.approval);
  const statusMeta = statusChipMeta(displayStatus, selected.task.blockedByPolicy, messages);
  const viewerTimeZone = resolveViewerTimeZone();
  const showZone = hasMultipleTimeZones(machines, tasks);

  const otherTasks = sortOtherTasks(tasks, selected.key);
  const hero = buildHeroContent({
    selected,
    activeRun,
    status: displayStatus,
    evidence,
    otherTasks,
    nowMs: now,
    showZone,
    locale,
    resolve: messages,
  });

  const runHeading = formatRunCardHeading(
    activeRun,
    displayStatus,
    now,
    locale,
    selected.timeZone,
    messages,
  );
  const steps = buildTimelineSteps({
    row: selected,
    activeRun,
    status: displayStatus,
    evidence,
    nowMs: now,
    showZone,
    locale,
    resolve: messages,
  });

  const ribbon = buildRibbonModel({
    tasks,
    nowMs: now,
    viewerTimeZone,
    showZone,
    locale,
    resolve: messages,
  });
  const dayHeader = formatDayHeader(now, locale, viewerTimeZone);

  const hasThread = hasOpenableThread(selected, activeRun);
  const unbound = isUnboundNewThread(selected.task);
  const isWebhook = selected.task.schedule.type === "webhook";
  const canCreate = machines.some((machine) => machine.canEdit);
  const canTriggerRun = selected.canRun && !selected.task.blockedByPolicy;

  const startedMs = parseIsoMs(activeRun?.startedAt);
  const completedMs = parseIsoMs(activeRun?.completedAt);
  const elapsedActive =
    activeRun && (displayStatus === "running" || displayStatus === "waiting")
      ? formatDurationLabel(startedMs !== null ? now - startedMs : null, messages)
      : null;
  const elapsedFinal =
    activeRun && completedMs !== null && startedMs !== null
      ? formatDurationLabel(completedMs - startedMs, messages)
      : null;
  const footerDuration = elapsedActive ? gt`${{ elapsed: elapsedActive }} so far` : elapsedFinal;

  const secondaryPin = hero.secondaryPin;
  const openPin = (pin: typeof hero.primaryPin) => {
    if (pin.targetView === "runs" && pin.targetRun) {
      open(pin.task, "runs", pin.targetRun);
      return;
    }
    if (pin.targetView === "overview") {
      open(pin.task);
      return;
    }
    open(pin.task, pin.targetView);
  };

  return (
    <TooltipScrollDismissArea className="contents">
      <div className="ap-s1-view">
        <section className="ap-hero ar-ap-dawn" aria-label={gt`Automation overview`}>
          <div className="ap-herotext">
            <div className="ap-eyebrow">
              {renderEyebrowIcon(hero.eyebrowIcon)}
              <span>{hero.eyebrowText}</span>
            </div>
            <h1 className="ap-h1">{selected.task.title}</h1>
            <p className="ap-lede">{hero.lede}</p>
            <div className="ap-row ap-gap8 ap-heroactions">
              {activeRun ? (
                <button
                  type="button"
                  className="ap-btn ap-primary"
                  onClick={() => open(selected, "runs", activeRun)}
                >
                  <ArrowRight size={15} aria-hidden="true" />
                  {gt`Inspect run #${{ number: activeRun.number }}`}
                </button>
              ) : !selected.task.enabled && selected.canEdit ? (
                <button
                  type="button"
                  className="ap-btn ap-primary"
                  disabled={busy}
                  onClick={() => onToggle(selected)}
                >
                  <Play size={15} aria-hidden="true" />
                  {gt`Resume automation`}
                </button>
              ) : canTriggerRun ? (
                <button
                  type="button"
                  className="ap-btn ap-primary"
                  disabled={busy}
                  onClick={() => onRun(selected)}
                >
                  {displayStatus === "failed" ? (
                    <RotateCcw size={15} aria-hidden="true" />
                  ) : (
                    <Play size={15} aria-hidden="true" />
                  )}
                  {displayStatus === "failed" ? gt`Retry run` : gt`Run now`}
                </button>
              ) : selected.canEdit ? (
                <button
                  type="button"
                  className="ap-btn ap-primary"
                  onClick={() => open(selected, isWebhook ? "webhook" : "schedule")}
                >
                  {isWebhook ? (
                    <Webhook size={15} aria-hidden="true" />
                  ) : (
                    <CalendarDays size={15} aria-hidden="true" />
                  )}
                  {isWebhook ? gt`Edit webhook` : gt`Edit schedule`}
                </button>
              ) : null}

              {activeRun && !selected.task.enabled && selected.canEdit ? (
                <button
                  type="button"
                  className="ap-btn ap-paper"
                  disabled={busy}
                  onClick={() => onToggle(selected)}
                >
                  <Play size={15} aria-hidden="true" />
                  {gt`Resume`}
                </button>
              ) : null}

              {activeRun && displayStatus === "failed" && canTriggerRun ? (
                <button
                  type="button"
                  className="ap-btn ap-paper"
                  disabled={busy}
                  onClick={() => onRun(selected)}
                >
                  <RotateCcw size={15} aria-hidden="true" />
                  {gt`Retry`}
                </button>
              ) : null}

              {selected.canEdit && (activeRun || !selected.task.enabled || canTriggerRun) ? (
                <button
                  type="button"
                  className="ap-btn ap-paper"
                  onClick={() => open(selected, isWebhook ? "webhook" : "schedule")}
                >
                  {isWebhook ? (
                    <Webhook size={15} aria-hidden="true" />
                  ) : (
                    <CalendarDays size={15} aria-hidden="true" />
                  )}
                  {isWebhook ? gt`Edit webhook` : gt`Edit schedule`}
                </button>
              ) : null}
            </div>
          </div>

          <div className="ap-pins">
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="ap-pin ap-pin-primary"
                    onClick={() => openPin(hero.primaryPin)}
                  >
                    <i className={`ap-dot ap-${hero.primaryPin.dotTone}`} aria-hidden="true" />
                    <b>{hero.primaryPin.title}</b>
                    <span>{hero.primaryPin.subtitle}</span>
                  </button>
                }
              />
              <TooltipPopup side="top">
                {`${hero.primaryPin.title} · ${hero.primaryPin.subtitle}`}
              </TooltipPopup>
            </Tooltip>

            {secondaryPin ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="ap-pin ap-pinlow"
                      onClick={() => openPin(secondaryPin)}
                    >
                      <i className={`ap-dot ap-${secondaryPin.dotTone}`} aria-hidden="true" />
                      <b>{secondaryPin.title}</b>
                      <span>{secondaryPin.subtitle}</span>
                    </button>
                  }
                />
                <TooltipPopup side="bottom">
                  {`${secondaryPin.title} · ${secondaryPin.subtitle}`}
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        </section>

        <div className="ap-s1-grid">
          <section className="ap-card ap-runcard" aria-labelledby={runHeadingId}>
            <div className="ap-cardhead">
              <div className="ap-runhead-main">
                <div className="ap-label">{runHeading.label}</div>
                <h2 className="ap-h2" id={runHeadingId}>
                  <span>{runHeading.title}</span>
                  <span className={`ap-chip ap-${statusMeta.tone}`}>
                    {renderStatusIcon(statusMeta.icon, 12.5)}
                    {statusMeta.label}
                  </span>
                </h2>
              </div>
              <div className="ap-metagroup">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="ap-meta">
                        <Monitor size={13} aria-hidden="true" />
                        <span>{selected.machine}</span>
                      </span>
                    }
                  />
                  <TooltipPopup>{selected.machine}</TooltipPopup>
                </Tooltip>
                {selected.agent ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span className="ap-meta">
                          <span className="ap-agentmark">
                            <Bot size={13} aria-hidden="true" />
                          </span>
                          <span>{selected.agent}</span>
                        </span>
                      }
                    />
                    <TooltipPopup>{selected.agent}</TooltipPopup>
                  </Tooltip>
                ) : null}
              </div>
            </div>

            <ol className={steps.length > 1 ? "ap-steps ap-steps-multi" : "ap-steps"}>
              {steps.map((step) => {
                const stepAction = step.action;
                const isInspectable = stepAction === "inspect" && activeRun !== null;
                return (
                  <li key={step.id} className={`ap-step ap-${step.kind}`}>
                    <span className="ap-when">{step.when}</span>
                    <span className="ap-node" aria-hidden="true">
                      {renderStepNodeIcon(step.kind)}
                    </span>
                    {stepAction === "review" ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              className="ap-step-combo"
                              onClick={() => open(selected, "inbox")}
                            >
                              <span className="ap-what">
                                <b>{step.title}</b>
                                {step.subtitle ? <small>{step.subtitle}</small> : null}
                              </span>
                              <span className="ap-steplink">
                                {step.actionLabel ?? gt`Review`}
                                <ArrowRight size={13} aria-hidden="true" />
                              </span>
                            </button>
                          }
                        />
                        <TooltipPopup>
                          {step.subtitle ? `${step.title}: ${step.subtitle}` : step.title}
                        </TooltipPopup>
                      </Tooltip>
                    ) : (
                      <>
                        {isInspectable ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  className="ap-what ap-stepbtn"
                                  onClick={() => open(selected, "runs", activeRun)}
                                >
                                  <b>{step.title}</b>
                                  {step.subtitle ? <small>{step.subtitle}</small> : null}
                                </button>
                              }
                            />
                            <TooltipPopup>
                              {step.subtitle ? `${step.title}: ${step.subtitle}` : step.title}
                            </TooltipPopup>
                          </Tooltip>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span className="ap-what">
                                  <b>{step.title}</b>
                                  {step.subtitle ? <small>{step.subtitle}</small> : null}
                                </span>
                              }
                            />
                            <TooltipPopup>
                              {step.subtitle ? `${step.title}: ${step.subtitle}` : step.title}
                            </TooltipPopup>
                          </Tooltip>
                        )}

                        {stepAction === "retry" ? (
                          <button
                            type="button"
                            className="ap-steplink ap-steplink-fail"
                            disabled={busy}
                            onClick={refresh}
                          >
                            {step.actionLabel ?? gt`Retry`}
                          </button>
                        ) : stepAction === "resume" && selected.canEdit ? (
                          <button
                            type="button"
                            className="ap-steplink"
                            disabled={busy}
                            onClick={() => onToggle(selected)}
                          >
                            {step.actionLabel ?? gt`Resume`}
                          </button>
                        ) : null}
                      </>
                    )}
                  </li>
                );
              })}
            </ol>

            <div className="ap-cardfoot">
              {hasThread ? (
                <button
                  type="button"
                  className="ap-link"
                  onClick={() => onThread(selected, activeRun ?? undefined)}
                >
                  <MessagesSquare size={14} aria-hidden="true" />
                  {gt`Open conversation`}
                </button>
              ) : unbound ? (
                <span className="ap-small ap-foot-note">{gt`Fresh thread on first run`}</span>
              ) : null}

              {activeRun ? (
                <button
                  type="button"
                  className="ap-link"
                  onClick={() => open(selected, "runs", activeRun)}
                >
                  <SquareTerminal size={14} aria-hidden="true" />
                  {gt`View output`}
                </button>
              ) : selected.canEdit ? (
                <button type="button" className="ap-link" onClick={() => onAdvanced(selected)}>
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  {gt`Settings`}
                </button>
              ) : null}

              <span className="ap-grow" />

              {footerDuration ? (
                <span className="ap-small ap-cardfoot-meta">{footerDuration}</span>
              ) : selected.canEdit && !activeRun && selected.task.enabled ? (
                <button
                  type="button"
                  className="ap-link"
                  disabled={busy}
                  onClick={() => onToggle(selected)}
                >
                  <Pause size={13} aria-hidden="true" />
                  {gt`Pause`}
                </button>
              ) : null}
            </div>
          </section>

          <section className="ap-agenda" aria-labelledby={agendaHeadingId}>
            <div className="ap-cardhead">
              <h2 className="ap-h3" id={agendaHeadingId}>
                {gt`Other automations`}
              </h2>
              <span className="ap-grow" />
              {dayHeader ? <span className="ap-small">{dayHeader}</span> : null}
            </div>

            <div className="ap-ribbon" role="group" aria-label={gt`Today's automation timeline`}>
              {ribbon.ticks.map((tick, index) => (
                <span
                  key={tick.hour}
                  className={
                    index === 0
                      ? "ap-hr ap-hr-first"
                      : index === ribbon.ticks.length - 1
                        ? "ap-hr ap-hr-last"
                        : "ap-hr"
                  }
                  style={{ left: `${tick.leftPercent}%` }}
                  aria-hidden="true"
                >
                  {tick.label ? <em>{tick.label}</em> : null}
                </span>
              ))}

              <span
                className="ap-dawnband"
                style={{
                  left: `${ribbon.bandLeftPercent}%`,
                  width: `${ribbon.bandWidthPercent}%`,
                }}
                aria-hidden="true"
              />

              {ribbon.markers.map((marker) => (
                <Tooltip key={marker.id}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        className={`ap-mk ap-${marker.tone}`}
                        style={{ left: `${marker.leftPercent}%`, top: `${marker.topPx}px` }}
                        aria-label={marker.ariaLabel}
                        onClick={() => {
                          if (marker.targetView === "runs" && marker.run) {
                            open(marker.task, "runs", marker.run);
                            return;
                          }
                          if (marker.targetView === "inbox") {
                            open(marker.task, "inbox");
                            return;
                          }
                          open(marker.task);
                        }}
                      />
                    }
                  />
                  <TooltipPopup>{marker.title}</TooltipPopup>
                </Tooltip>
              ))}

              <span
                className={ribbon.nowLabelFlipped ? "ap-now ap-now-flip" : "ap-now"}
                style={{ left: `${ribbon.nowPercent}%` }}
                aria-hidden="true"
              >
                <em>{ribbon.nowLabel}</em>
              </span>
            </div>

            {otherTasks.length > 0 ? (
              <ul className="ap-agendalist">
                {otherTasks.map((row) => {
                  const rowStatus = statusChipMeta(row.status, row.task.blockedByPolicy, messages);
                  const meta = buildAgendaMeta({
                    row,
                    nowMs: now,
                    viewerTimeZone,
                    showZone,
                    locale,
                    resolve: messages,
                  });
                  return (
                    <li key={row.key}>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              className="ap-agendabtn"
                              onClick={() => open(row)}
                            >
                              <span
                                className={`ap-stamp ap-stamp-lg ar-ap-st-${row.stamp}`}
                                aria-hidden="true"
                              />
                              <span className="ap-what">
                                <b>{row.task.title}</b>
                                <small>{meta.subtitle}</small>
                              </span>
                              {meta.when ? <span className="ap-when">{meta.when}</span> : null}
                              <span className={`ap-chip ap-${rowStatus.tone}`}>
                                {renderStatusIcon(rowStatus.icon, 12.5)}
                                {rowStatus.label}
                              </span>
                            </button>
                          }
                        />
                        <TooltipPopup>
                          {meta.subtitle ? `${row.task.title}: ${meta.subtitle}` : row.task.title}
                        </TooltipPopup>
                      </Tooltip>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="ap-agenda-empty">
                <p>{gt`No other automations yet.`}</p>
                {canCreate ? (
                  <button type="button" className="ap-link" onClick={onNew}>
                    <Plus size={14} aria-hidden="true" />
                    {gt`New automation`}
                  </button>
                ) : null}
              </div>
            )}
          </section>
        </div>
      </div>
    </TooltipScrollDismissArea>
  );
}
