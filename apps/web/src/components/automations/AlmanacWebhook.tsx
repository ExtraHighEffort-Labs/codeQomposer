/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in AlmanacWebhook.css and parent Almanac CSS. */
import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  ScheduledTaskId,
  ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages, plural, part } from "gt-react";
import {
  Activity,
  ArrowLeft,
  Ban,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  Copy,
  Layers,
  ListChecks,
  Lock,
  Monitor,
  Pause,
  RotateCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Webhook,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { AlmanacProps } from "./AlmanacTypes";
import "./AlmanacWebhook.css";
import {
  areAllDeliveriesToday,
  buildTriggerFacts,
  buildWebhookChartModel,
  canSendWebhookTest,
  countStartedRuns,
  formatByteCount,
  formatDeliveryTimestamp,
  getWebhookSchedule,
  INITIAL_VISIBLE_FILTER_ROWS,
  presentWebhookDelivery,
  resolveWebhookEndpointState,
  resolveWebhookEyebrow,
  resolveWebhookStatusChip,
  resolveWebhookSubtitle,
  sortDeliveriesNewestFirst,
  type WebhookOutcomeIcon,
  type WebhookStatusChip,
} from "./AlmanacWebhook.logic";

type TestNotice = {
  readonly taskKey: string;
  readonly kind: "ok" | "warn" | "error";
  readonly message: string;
  readonly deliveryId: ScheduledTaskWebhookDeliverySummary["id"] | null;
};

type SelectedDeliveryRef = {
  readonly taskKey: string;
  readonly id: ScheduledTaskWebhookDeliverySummary["id"];
};

function StatusChipIcon({ icon }: { readonly icon: WebhookStatusChip["icon"] }) {
  switch (icon) {
    case "ban":
      return <Ban size={12.5} aria-hidden />;
    case "pause":
      return <Pause size={12.5} aria-hidden />;
    case "clock":
      return <Clock3 size={12.5} aria-hidden />;
    case "activity":
      return <Activity size={12.5} aria-hidden />;
  }
}

function OutcomeIcon({ icon }: { readonly icon: WebhookOutcomeIcon }) {
  switch (icon) {
    case "check":
      return <Check size={12.5} aria-hidden />;
    case "clock":
      return <Clock3 size={12.5} aria-hidden />;
    case "alert":
      return <CircleAlert size={12.5} aria-hidden />;
    case "copy":
      return <Copy size={12.5} aria-hidden />;
    case "layers":
      return <Layers size={12.5} aria-hidden />;
    case "shieldAlert":
      return <ShieldAlert size={12.5} aria-hidden />;
    case "pause":
      return <Pause size={12.5} aria-hidden />;
    case "filter":
      return <SlidersHorizontal size={12.5} aria-hidden />;
    case "send":
      return <Send size={12.5} aria-hidden />;
    case "webhook":
      return <Webhook size={12.5} aria-hidden />;
  }
}

function EndpointIcon({
  kind,
}: {
  readonly kind: ReturnType<typeof resolveWebhookEndpointState>["kind"];
}) {
  switch (kind) {
    case "blocked":
    case "missing_secret":
      return <ShieldAlert size={16} aria-hidden />;
    case "paused":
      return <Pause size={16} aria-hidden />;
    case "unsigned":
      return <ShieldOff size={16} aria-hidden />;
    case "signed":
    case "configured":
      return <ShieldCheck size={16} aria-hidden />;
  }
}

function WebhookDeliveryRawDetails({
  environmentId,
  taskId,
  deliveryId,
}: {
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
  readonly deliveryId: ScheduledTaskWebhookDeliverySummary["id"];
}) {
  const gt = useGT();
  const messages = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTaskWebhookDelivery({
      environmentId,
      input: { id: taskId, deliveryId, acceptAnyOutcome: true },
    }),
    messages,
  );
  const delivery = query.data?.delivery ?? null;

  if (query.error) {
    return (
      <div className="ap-drill-error ap-drill-error-bad" role="alert">
        {query.error}
      </div>
    );
  }
  if (!delivery) {
    return (
      <p className="ap-small" role="status">
        {gt`Loading request details…`}
      </p>
    );
  }

  const headerLines = Object.entries(delivery.headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");

  return (
    <div className="ap-raw-panel">
      <div className="ap-raw-block">
        <h4>{delivery.pendingWindow ? gt`Scheduled run` : gt`Prompt sent to the agent`}</h4>
        <pre className="ap-raw-pre" tabIndex={0}>
          {delivery.renderedPrompt ??
            (delivery.pendingWindow
              ? gt`Runs when the waiting window ends. No run has started yet.`
              : gt`No run was started for this request.`)}
        </pre>
      </div>
      <div className="ap-raw-block">
        <h4>{gt`Headers (redacted)`}</h4>
        <pre className="ap-raw-pre" tabIndex={0}>
          {headerLines || gt`(none)`}
        </pre>
      </div>
      {delivery.query ? (
        <div className="ap-raw-block">
          <h4>{gt`Query`}</h4>
          <pre className="ap-raw-pre" tabIndex={0}>
            {delivery.query}
          </pre>
        </div>
      ) : null}
      <div className="ap-raw-block">
        <h4>{delivery.bodyTruncated ? gt`Body (shortened)` : gt`Body`}</h4>
        <pre className="ap-raw-pre" tabIndex={0}>
          {delivery.body || gt`(empty)`}
        </pre>
      </div>
    </div>
  );
}

export function AlmanacWebhook(props: AlmanacProps) {
  const { selected, deliveries, busy, now, onAdvanced, refresh } = props;
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useEnvironmentSettings(
    selected.environmentId,
    (settings) => settings.timestampFormat,
  );
  const canTestPermission = useAtomValue(
    serverEnvironment.testScheduledTaskWebhook.permissionAtom(selected.environmentId),
  );
  const testWebhook = useAtomCommand(serverEnvironment.testScheduledTaskWebhook, {
    label: "scheduled task test webhook",
  });

  const [testingTaskKey, setTestingTaskKey] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<TestNotice | null>(null);
  const [expandedFiltersTaskKey, setExpandedFiltersTaskKey] = useState<string | null>(null);
  const [selectedDeliveryRef, setSelectedDeliveryRef] = useState<SelectedDeliveryRef | null>(null);
  const [rawDetailsKey, setRawDetailsKey] = useState<string | null>(null);

  const backButtonRef = useRef<HTMLButtonElement>(null);
  const rowButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const lastOpenedIdRef = useRef<string | null>(null);

  const schedule = getWebhookSchedule(selected.task);
  const testing = testingTaskKey === selected.key;
  const canEdit = selected.canEdit && !busy;
  const canTest = canSendWebhookTest(selected, {
    hasPermission: canTestPermission,
    busy,
    testing,
  });

  const orderedDeliveries = sortDeliveriesNewestFirst(deliveries);
  const presentedDeliveries = orderedDeliveries.map((delivery) => ({
    delivery,
    view: presentWebhookDelivery(delivery, {
      signatureConfigured: schedule?.signature !== null && schedule !== null,
      now,
      timeZone: selected.timeZone,
      timestampFormat,
      resolve: messages,
    }),
  }));

  const activeDeliveryEntry =
    selectedDeliveryRef?.taskKey === selected.key
      ? (presentedDeliveries.find((entry) => entry.delivery.id === selectedDeliveryRef.id) ?? null)
      : null;

  const activeRawKey =
    activeDeliveryEntry !== null ? `${selected.key}:${activeDeliveryEntry.delivery.id}` : null;
  const showRawDetails = activeRawKey !== null && rawDetailsKey === activeRawKey;
  const visibleTestNotice = testNotice?.taskKey === selected.key ? testNotice : null;

  const statusChip = resolveWebhookStatusChip(selected, messages);
  const eyebrow = resolveWebhookEyebrow(selected, messages);
  const subtitle = resolveWebhookSubtitle(selected, messages);
  const endpointState = resolveWebhookEndpointState(selected.task, messages);
  const chart = buildWebhookChartModel(selected, orderedDeliveries, {
    now,
    timestampFormat,
    resolve: messages,
  });

  const allFacts = buildTriggerFacts(selected.task, messages);
  const filterFacts = allFacts.filter((fact) => fact.isFilter);
  const showAllFilters = expandedFiltersTaskKey === selected.key;
  const hiddenFilterCount = showAllFilters
    ? 0
    : Math.max(0, filterFacts.length - INITIAL_VISIBLE_FILTER_ROWS);
  const hiddenFilters = new Set(
    hiddenFilterCount === 0 ? [] : filterFacts.slice(INITIAL_VISIBLE_FILTER_ROWS),
  );
  const visibleFacts = allFacts.filter((fact) => !hiddenFilters.has(fact));

  const runsStarted = countStartedRuns(orderedDeliveries);
  const logSubtitle =
    orderedDeliveries.length === 0
      ? gt`No deliveries yet`
      : areAllDeliveriesToday(orderedDeliveries, now, selected.timeZone)
        ? gt`Today · newest first`
        : gt`Recent · newest first`;

  const openDelivery = (deliveryId: ScheduledTaskWebhookDeliverySummary["id"]) => {
    lastOpenedIdRef.current = deliveryId;
    // The clicked row unmounts as the drill-down renders, so focus moves to Back.
    flushSync(() => {
      setSelectedDeliveryRef({ taskKey: selected.key, id: deliveryId });
      setRawDetailsKey(null);
    });
    backButtonRef.current?.focus();
  };

  const closeDelivery = () => {
    const returnId = lastOpenedIdRef.current;
    flushSync(() => {
      setSelectedDeliveryRef(null);
      setRawDetailsKey(null);
    });
    if (returnId !== null) {
      rowButtonRefs.current.get(returnId)?.focus();
    }
  };

  const handleSendTest = async () => {
    if (!canTest) return;
    const taskKey = selected.key;
    setTestingTaskKey(taskKey);
    const result = await testWebhook({
      environmentId: selected.environmentId,
      input: { id: selected.task.id },
    });
    setTestingTaskKey((current) => (current === taskKey ? null : current));
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const description = String(squashAtomCommandFailure(result));
      setTestNotice({ taskKey, kind: "error", message: description, deliveryId: null });
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not send test delivery`,
          description,
        }),
      );
      return;
    }
    const summary = result.value;
    const hasIssue = summary.error !== null && summary.error.trim().length > 0;
    setTestNotice({
      taskKey,
      kind: hasIssue ? "warn" : "ok",
      message: hasIssue
        ? gt`Test delivery recorded (local only, no run): ${{ detail: summary.error! }}`
        : gt`Test delivery recorded locally. No run was started.`,
      deliveryId: summary.id,
    });
    refresh();
  };

  if (schedule === null) {
    return (
      <div className="ap-s3-body">
        <div className="ap-card ap-fallback">
          <div className="ap-eyebrow">
            <Webhook size={13} aria-hidden />
            {eyebrow}
          </div>
          <h1 className="ap-h1 ap-h1s">{selected.task.title}</h1>
          <p className="ap-sub">{subtitle}</p>
          <button
            type="button"
            className="ap-btn ap-ghost"
            disabled={!canEdit}
            onClick={() => onAdvanced(selected)}
          >
            <SlidersHorizontal size={15} aria-hidden />
            {gt`Edit automation`}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ap-s3-body">
      <div className="ap-titleblock ap-tb3">
        <div className="ap-tb3-copy">
          <div className="ap-eyebrow">
            <Webhook size={13} aria-hidden />
            {eyebrow}
          </div>
          <h1 className="ap-h1 ap-h1s">{selected.task.title}</h1>
          <p className="ap-sub">{subtitle}</p>
        </div>
        <div className="ap-tbactions">
          <span className={`ap-chip ap-${statusChip.tone}`}>
            <StatusChipIcon icon={statusChip.icon} />
            {statusChip.label}
          </span>
          <button
            type="button"
            className="ap-btn ap-ghost"
            disabled={!canEdit}
            onClick={() => onAdvanced(selected)}
          >
            <SlidersHorizontal size={15} aria-hidden />
            {gt`Edit filters`}
          </button>
          <button
            type="button"
            className="ap-btn ap-primary"
            disabled={!canTest}
            onClick={() => void handleSendTest()}
          >
            <Send size={15} aria-hidden />
            {testing ? gt`Sending…` : gt`Send test delivery`}
          </button>
        </div>
      </div>

      {visibleTestNotice ? (
        <div
          className={`ap-notice${visibleTestNotice.kind === "warn" ? " ap-notice-warn" : visibleTestNotice.kind === "error" ? " ap-notice-error" : ""}`}
          role={visibleTestNotice.kind === "error" ? "alert" : "status"}
        >
          {visibleTestNotice.kind === "ok" ? (
            <Check size={15} aria-hidden />
          ) : (
            <CircleAlert size={15} aria-hidden />
          )}
          <span className="ap-notice-text">{visibleTestNotice.message}</span>
          {visibleTestNotice.deliveryId !== null &&
          orderedDeliveries.some((item) => item.id === visibleTestNotice.deliveryId) ? (
            <button
              type="button"
              className="ap-notice-action"
              onClick={() => openDelivery(visibleTestNotice.deliveryId!)}
            >
              {gt`Inspect`}
            </button>
          ) : null}
          <button
            type="button"
            className="ap-iconbtn"
            aria-label={gt`Dismiss notice`}
            onClick={() => setTestNotice(null)}
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      ) : null}

      <figure
        className="ap-chart ar-ap-chart"
        aria-label={gt`Webhook path from incoming request to ${{ machine: selected.machine }}`}
      >
        <span className="ap-pic ap-deskart ar-ap-desk" aria-hidden />
        <span className="ap-tagpin ap-pin-source">
          <Webhook size={13} aria-hidden />
          <b>{chart.sourceTag === "pull_request" ? gt`GitHub` : gt`Webhook`}</b>
          {chart.sourceTag}
        </span>
        <span
          className={`ap-way ap-pin-way1${selected.task.blockedByPolicy ? " ap-way-warn" : !selected.task.enabled ? " ap-way-mute" : ""}`}
        >
          <em>1</em>
          <span className="ap-way-text">{chart.gateLabel}</span>
        </span>
        <span className="ap-way ap-pin-way2">
          <em>2</em>
          <span className="ap-way-text">{chart.filterLabel}</span>
        </span>
        <span
          className={`ap-way ap-pin-way3${chart.signatureState === "missing_secret" ? " ap-way-warn" : chart.signatureState === "unsigned" ? " ap-way-mute" : ""}`}
        >
          <em>3</em>
          {chart.signatureState === "missing_secret" ? (
            <ShieldAlert size={11} aria-hidden />
          ) : chart.signatureState === "unsigned" ? (
            <ShieldOff size={11} aria-hidden />
          ) : (
            <Lock size={11} aria-hidden />
          )}
          <span className="ap-way-text">{chart.signatureLabel}</span>
        </span>
        {chart.latestSkipped ? (
          <span className="ap-tagpin ap-skipnote ap-pin-skip">
            {gt`${{ outcome: chart.latestSkipped.label }} · ${{ time: chart.latestSkipped.time }}`}
          </span>
        ) : null}
        {chart.latestAccepted ? (
          <span className="ap-boatnote ap-pin-boat">
            {gt`${{ outcome: chart.latestAccepted.label }} · ${{ time: chart.latestAccepted.time }}`}
          </span>
        ) : null}
        <span className="ap-tagpin ap-desktag">
          <Monitor size={13} aria-hidden />
          <b>{selected.machine}</b>
          {selected.agent}
        </span>
      </figure>

      <div className="ap-s3-grid">
        <section className="ap-card ap-trigger" aria-labelledby="almanac-webhook-trigger-heading">
          <div id="almanac-webhook-trigger-heading" className="ap-label">
            {gt`Trigger`}
          </div>
          <dl className="ap-facts">
            {visibleFacts.map((fact) => (
              <div key={fact.key}>
                <dt>
                  {fact.labelCode ? <code className="ap-code">{fact.label}</code> : fact.label}
                </dt>
                <dd>
                  {fact.valueCode ? <code className="ap-code">{fact.value}</code> : fact.value}
                </dd>
              </div>
            ))}
          </dl>
          {filterFacts.length > INITIAL_VISIBLE_FILTER_ROWS ? (
            <button
              type="button"
              className="ap-facts-toggle"
              aria-expanded={showAllFilters}
              onClick={() =>
                setExpandedFiltersTaskKey((current) =>
                  current === selected.key ? null : selected.key,
                )
              }
            >
              {showAllFilters
                ? gt`Show fewer filters`
                : gt`${plural(
                    { count: hiddenFilterCount },
                    {
                      one: "Show 1 more filter",
                      other: part`Show ${{ count: hiddenFilterCount }} more filters`,
                    },
                  )}`}
            </button>
          ) : null}
          <div
            className={`ap-secret${endpointState.tone === "warn" ? " ap-secret-warn" : endpointState.tone === "mute" ? " ap-secret-mute" : ""}`}
          >
            <EndpointIcon kind={endpointState.kind} />
            <span>
              <b>{endpointState.title}</b>
              <small>{endpointState.detail}</small>
            </span>
          </div>
        </section>

        <section className="ap-log" aria-labelledby="almanac-webhook-deliveries-heading">
          <div className="ap-cardhead">
            <h2 id="almanac-webhook-deliveries-heading" className="ap-h3">
              {gt`Deliveries`}
            </h2>
            {selected.canEdit && <span className="ap-small">{logSubtitle}</span>}
            <span className="ap-grow" />
            {selected.canEdit && (
              <span className="ap-small">
                <ListChecks size={13} aria-hidden />
                {gt`${plural(
                  { count: runsStarted },
                  {
                    "=0": "No runs started",
                    one: "1 run started",
                    other: part`${{ count: runsStarted }} runs started`,
                  },
                )}`}
              </span>
            )}
            <button
              type="button"
              className="ap-iconbtn"
              disabled={busy || !selected.canEdit}
              aria-label={gt`Refresh deliveries`}
              onClick={refresh}
            >
              <RotateCw size={13} aria-hidden />
            </button>
          </div>

          {!selected.canEdit ? (
            <p className="ap-log-empty">{gt`This connection cannot view webhook requests.`}</p>
          ) : activeDeliveryEntry ? (
            <div className="ap-drill">
              <div className="ap-drill-head">
                <button
                  ref={backButtonRef}
                  type="button"
                  className="ap-drill-back"
                  onClick={closeDelivery}
                >
                  <ArrowLeft size={14} aria-hidden />
                  {gt`Back to deliveries`}
                </button>
                <span className={`ap-chip ap-${activeDeliveryEntry.view.chipTone}`}>
                  <OutcomeIcon icon={activeDeliveryEntry.view.chipIcon} />
                  {activeDeliveryEntry.view.chipLabel}
                </span>
              </div>
              <h3 className="ap-drill-title">{activeDeliveryEntry.view.title}</h3>
              <p className="ap-drill-time">
                {formatDeliveryTimestamp(
                  activeDeliveryEntry.delivery.receivedAt,
                  timestampFormat,
                  selected.timeZone,
                )}
              </p>
              <dl className="ap-facts">
                <div>
                  <dt>{gt`Outcome`}</dt>
                  <dd>{activeDeliveryEntry.view.outcomeLabel}</dd>
                </div>
                <div>
                  <dt>{gt`Request`}</dt>
                  <dd>
                    {gt`${{ method: activeDeliveryEntry.delivery.method }} · ${{ size: formatByteCount(activeDeliveryEntry.delivery.bodyBytes) }}`}
                  </dd>
                </div>
                {activeDeliveryEntry.delivery.contentType ? (
                  <div>
                    <dt>{gt`Content type`}</dt>
                    <dd>
                      <code className="ap-code">{activeDeliveryEntry.delivery.contentType}</code>
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>{gt`Signature`}</dt>
                  <dd>{activeDeliveryEntry.view.signatureLabel}</dd>
                </div>
                {activeDeliveryEntry.delivery.missingFields.length > 0 ? (
                  <div>
                    <dt>{gt`Empty placeholders`}</dt>
                    <dd>{activeDeliveryEntry.delivery.missingFields.join(", ")}</dd>
                  </div>
                ) : null}
              </dl>
              {activeDeliveryEntry.delivery.error ? (
                <div
                  className={`ap-drill-error${activeDeliveryEntry.view.chipTone === "fail" ? " ap-drill-error-bad" : ""}`}
                >
                  {activeDeliveryEntry.delivery.error}
                </div>
              ) : null}
              <div className="ap-drill-raw-bar">
                <button
                  type="button"
                  className="ap-btn ap-mini ap-ghost"
                  aria-expanded={showRawDetails}
                  onClick={() =>
                    setRawDetailsKey((current) => (current === activeRawKey ? null : activeRawKey))
                  }
                >
                  {showRawDetails ? gt`Hide request details` : gt`Show request details`}
                </button>
                {!showRawDetails ? (
                  <span className="ap-small">
                    {gt`Headers, query, body, and prompt stay hidden until you ask.`}
                  </span>
                ) : null}
              </div>
              {showRawDetails ? (
                <WebhookDeliveryRawDetails
                  environmentId={selected.environmentId}
                  taskId={selected.task.id}
                  deliveryId={activeDeliveryEntry.delivery.id}
                />
              ) : null}
            </div>
          ) : orderedDeliveries.length === 0 ? (
            <div className="ap-log-empty">
              <Webhook size={20} aria-hidden />
              <b>{gt`No deliveries yet`}</b>
              <p>
                {canTest
                  ? gt`Incoming requests show up here with their outcome. Send a test delivery to check filters and signature setup locally.`
                  : gt`Incoming requests show up here with their outcome.`}
              </p>
            </div>
          ) : (
            <ul className="ap-log-list">
              {presentedDeliveries.map(({ delivery, view }) => (
                <li key={delivery.id} className={view.highlight ? "ap-hot" : undefined}>
                  <button
                    ref={(node) => {
                      if (node) rowButtonRefs.current.set(delivery.id, node);
                      else rowButtonRefs.current.delete(delivery.id);
                    }}
                    type="button"
                    className="ap-log-row"
                    aria-label={gt`${{ title: view.title }}, ${{ outcome: view.chipLabel }}, ${{ time: view.timeLabel }}`}
                    onClick={() => openDelivery(delivery.id)}
                  >
                    <span className="ap-when">{view.timeLabel}</span>
                    <span className="ap-what">
                      <b>{view.title}</b>
                      <small>{view.subtitle}</small>
                    </span>
                    <span className={`ap-chip ap-${view.chipTone}`}>
                      <OutcomeIcon icon={view.chipIcon} />
                      {view.chipLabel}
                    </span>
                    <ChevronRight className="ap-log-chevron" size={14} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
