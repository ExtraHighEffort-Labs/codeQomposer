import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveUsageAccess } from "@t3tools/client-runtime/state/usage-access";
import { AuthEnvironmentMaintainScope, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import type {
  ServerProcessDiagnosticsEntry,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryResult,
  ServerProcessSignal,
  ServerTraceDiagnosticsResult,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import {
  ActivityIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderOpenIcon,
  SendIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { useOpenInPreferredEditor } from "../../editorPreferences";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { formatBytes } from "../../lib/formatBytes";
import { useResourceTelemetryHistory } from "../../lib/resourceTelemetryState";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentSession, readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import {
  ChartMoment,
  CommandText,
  DiagnosticsBlock,
  DiagnosticsChart,
  DiagnosticsError,
  DiagnosticsLastChecked,
  DiagnosticsRefreshButton,
  DiagnosticsTable,
  Figure,
  useFewRows,
} from "./DiagnosticsParts";
import {
  formatDiagnosticsDuration,
  formatProcessName,
  formatShortProcessName,
  recentFailureAt,
} from "./DiagnosticsSettings.logic";
import { PreferenceSection } from "./AdvancedSettings";
import { ExpandableText } from "./ExpandableText";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { ProcessSignalActions } from "./ProcessSignalActions";
import {
  ApplicationIoFold,
  DiagnosticsHealth,
  type DiagnosticsProblem,
  FailingOperations,
  GoToSection,
  HostAndMonitorFold,
  ProcessGroups,
  ProcessTreeFold,
  ResourceUse,
} from "./ResourceTelemetryDiagnostics";
import {
  DEFAULT_RESOURCE_PERIOD,
  formatCpuPercent,
  formatCpuTime,
  type ResourcePeriod,
} from "./ResourceTelemetryDiagnostics.logic";
import { SettingsPageContainer, SettingsSection, SettingsLoadingNotice } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { TelemetryExportSettings } from "./TelemetryExportSettings";

function RelativeTimeNoWrap(props: { value: DateTime.Utc }) {
  const relative = useRelativeTimeState(DateTime.formatIso(props.value));
  if (relative.status !== "relative") return null;
  return relative.label.replaceAll(" ", "\u00a0");
}

function shortenTraceId(traceId: string): string {
  if (traceId.length <= 32) return traceId;
  return `${traceId.slice(0, 18)}...${traceId.slice(-10)}`;
}

function isStaleProcessSignalMessage(message: string | undefined): boolean {
  return message?.includes("not a live descendant") ?? false;
}

function TraceIdCell({ traceId }: { traceId: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied: copied } = useCopyToClipboard({
    target: {
      target: "trace ID",
      unavailableMessage: msg("Clipboard API is unavailable while copying trace ID."),
      failureMessage: msg("Failed to copy trace ID to the clipboard."),
    },
    timeout: 1_200,
  });

  return (
    <span className="mh-set-diag-trace">
      <SharedTooltipTrigger
        render={<button type="button" className="mh-set-diag-command" />}
        label={traceId}
        variant="code"
      >
        {shortenTraceId(traceId)}
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={copied ? gt`Copied trace ID` : gt`Copy trace ID`}
            onClick={() => copyToClipboard(traceId)}
          >
            <CopyIcon />
          </Button>
        }
        label={copied ? gt`Copied` : gt`Copy full trace ID`}
      />
    </span>
  );
}

function formatProcessType(
  process: ServerProcessDiagnosticsEntry,
  resolve: MessageResolver,
): string {
  if (process.depth > 0) return resolve(msg("Subprocess"));
  if (/\b(codex|claude|opencode|cursor)\b/i.test(process.command))
    return resolve(msg({ context: "process type" })`Agent`);
  return resolve(msg({ context: "process type" })`Process`);
}

function visibleProcessTree(
  processes: ReadonlyArray<ServerProcessDiagnosticsEntry>,
  collapsedPids: ReadonlySet<number>,
) {
  const visible: ServerProcessDiagnosticsEntry[] = [];
  let hiddenChildDepth: number | null = null;

  for (const process of processes) {
    if (hiddenChildDepth !== null) {
      if (process.depth > hiddenChildDepth) continue;
      hiddenChildDepth = null;
    }

    visible.push(process);
    if (collapsedPids.has(process.pid)) {
      hiddenChildDepth = process.depth;
    }
  }

  return visible;
}

function ChildProcesses({
  data,
  isLoading,
  canMaintainEnvironment,
  signalingPid,
  onSignal,
}: {
  data: ServerProcessDiagnosticsResult | null;
  isLoading: boolean;
  canMaintainEnvironment: boolean;
  signalingPid: number | null;
  onSignal: (pid: number, signal: ServerProcessSignal) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [collapsedPids, setCollapsedPids] = useState<ReadonlySet<number>>(() => new Set());
  const processes = visibleProcessTree(data?.processes ?? [], collapsedPids);
  const isTree = processes.some((process) => process.childPids.length > 0);
  const topDepth = Math.min(...processes.map((process) => process.depth));

  const toggleProcess = (pid: number) => {
    setCollapsedPids((previous) => {
      const next = new Set(previous);
      if (next.has(pid)) {
        next.delete(pid);
      } else {
        next.add(pid);
      }
      return next;
    });
  };

  const title = gt`Started by the server`;
  const columns = [
    { label: gt`Process`, kind: "wide" },
    { label: gt`CPU`, kind: "figure" },
    { label: gt`Memory`, kind: "figure" },
    { label: gt`PID`, kind: "figure" },
    { label: gt`Actions`, kind: "actions" },
  ] as const;

  return (
    <DiagnosticsBlock
      title={title}
      note={
        data
          ? gt`${plural(
              { count: data.processCount },
              {
                one: part`${{ count: data.processCount }} process uses ${{ cpu: formatCpuPercent(data.totalCpuPercent) }}% CPU and ${{ memory: formatBytes(data.totalRssBytes) }}`,
                other: part`${{ count: data.processCount }} processes use ${{ cpu: formatCpuPercent(data.totalCpuPercent) }}% CPU and ${{ memory: formatBytes(data.totalRssBytes) }}`,
              },
            )}. The server's own PID is ${{ pid: String(data.serverPid) }}. Processes of the desktop app are not counted.`
          : undefined
      }
    >
      {canMaintainEnvironment ? null : (
        <p className="mh-set-hint">
          <T>This connection can see processes but not stop them.</T>
        </p>
      )}
      <DiagnosticsTable
        tall={processes.length > 8}
        label={title}
        columns={columns}
        empty={
          processes.length > 0
            ? undefined
            : isLoading
              ? gt`Reading processes`
              : gt`The server has no processes running.`
        }
      >
        {processes.map((process) => {
          const name = formatProcessName(process);
          const collapsed = collapsedPids.has(process.pid);
          return (
            <tr key={process.pid}>
              <th scope="row">
                <span
                  className="mh-set-diag-process"
                  style={{ paddingInlineStart: `${Math.min(process.depth - topDepth, 6) * 12}px` }}
                >
                  {process.childPids.length > 0 ? (
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-expanded={!collapsed}
                      aria-label={collapsed ? gt`Expand ${{ name }}` : gt`Collapse ${{ name }}`}
                      onClick={() => toggleProcess(process.pid)}
                    >
                      {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
                    </Button>
                  ) : isTree ? (
                    <span aria-hidden className="mh-set-diag-leaf" />
                  ) : null}
                  <span>
                    <span dir="ltr">{name}</span>
                    <span className="mh-set-quiet">{formatProcessType(process, m)}</span>
                    <CommandText command={process.command} />
                  </span>
                </span>
              </th>
              <Figure label={columns[1].label} value={`${formatCpuPercent(process.cpuPercent)}%`} />
              <Figure label={columns[2].label} value={formatBytes(process.rssBytes)} />
              <Figure label={columns[3].label} value={process.pid} />
              <td data-end="" data-actions="">
                <ProcessSignalActions
                  name={name}
                  disabled={!canMaintainEnvironment || signalingPid === process.pid}
                  onSignal={(signal) => onSignal(process.pid, signal)}
                />
              </td>
            </tr>
          );
        })}
      </DiagnosticsTable>
    </DiagnosticsBlock>
  );
}

/** What the server itself recorded about its processes, next to the system's counters above. */
function ServerHistoryFold({
  data,
  error,
  isLoading,
}: {
  data: ServerProcessResourceHistoryResult | null;
  error: string | null;
  isLoading: boolean;
}) {
  const gt = useGT();
  const failed = error !== null || (data !== null && Option.isSome(data.error));
  return (
    <FoldedSettingsSection
      id="diagnostics-server-history"
      title={gt`Server process history`}
      summary={failed ? gt`Could not be read` : gt`CPU of the server and what it started`}
    >
      <ServerHistory data={data} error={error} isLoading={isLoading} />
    </FoldedSettingsSection>
  );
}

function ServerHistory({
  data,
  error,
  isLoading,
}: {
  data: ServerProcessResourceHistoryResult | null;
  error: string | null;
  isLoading: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const readError = data ? Option.getOrNull(data.error) : null;
  const processes = data?.topProcesses ?? [];
  const buckets = data?.buckets ?? [];
  const first = buckets[0];
  const last = buckets.at(-1);
  const maxCpuPercent = Math.max(1, ...buckets.map((bucket) => bucket.maxCpuPercent));
  const shallowestChildDepth = processes.reduce<number | null>((minDepth, process) => {
    if (process.isServerRoot) return minDepth;
    return minDepth === null ? process.depth : Math.min(minDepth, process.depth);
  }, null);
  const title = gt`Server process history`;
  const { rows, more } = useFewRows(processes, title);
  const columns = [
    { label: gt`Process`, kind: "wide" },
    { label: gt`CPU time`, kind: "figure" },
    { label: gt`Now`, kind: "figure" },
    { label: gt`Average`, kind: "figure" },
    { label: gt`Peak`, kind: "figure" },
    { label: gt`Peak memory`, kind: "figure" },
    { label: gt`PID`, kind: "figure" },
  ] as const;

  return (
    <>
      {readError ? <DiagnosticsError>{readError.message}</DiagnosticsError> : null}
      {error ? <DiagnosticsError>{error}</DiagnosticsError> : null}
      <dl className="mh-set-facts mh-set-diag-facts">
        <dt>
          <T>CPU time</T>
        </dt>
        <dd>
          {data ? formatCpuTime(data.totalCpuSecondsApprox, m) : gt`Not read yet`}
          <span className="mh-set-quiet">
            <T>
              About how long the server and what it started kept a processor busy in this period
            </T>
          </span>
        </dd>
        <dt>
          <T>Samples</T>
        </dt>
        <dd>
          {data ? gt`${{ count: data.retainedSampleCount }}` : gt`Not read yet`}
          <span className="mh-set-quiet">
            <T>Kept in memory and lost when the server restarts</T>
          </span>
        </dd>
        <dt>
          <T>Interval</T>
        </dt>
        <dd>
          {data
            ? data.sampleIntervalMs === 0
              ? gt`On demand`
              : formatDiagnosticsDuration(data.sampleIntervalMs)
            : gt`Not read yet`}
        </dd>
        <dt>
          <T>Processes</T>
        </dt>
        <dd>{data ? gt`${{ count: processes.length }}` : gt`Not read yet`}</dd>
      </dl>
      {first && last ? (
        <DiagnosticsChart
          label={gt`Server CPU up to ${{ percent: formatCpuPercent(maxCpuPercent) }}%`}
          top={[gt`CPU ${{ value: `${formatCpuPercent(maxCpuPercent)}%` }}`]}
          from={first.startedAt}
          to={last.endedAt}
          series={[
            { label: gt`CPU average`, ink: "solid" },
            { label: gt`CPU peak`, ink: "soft" },
          ]}
        >
          {buckets.map((bucket) => (
            <ChartMoment
              key={DateTime.formatIso(bucket.startedAt)}
              stacked
              bars={[
                {
                  ink: "soft",
                  percent: Math.max(2, (bucket.maxCpuPercent / maxCpuPercent) * 100),
                },
                {
                  ink: "solid",
                  percent: Math.max(2, (bucket.avgCpuPercent / maxCpuPercent) * 100),
                },
              ]}
            >
              <div>{gt`CPU average ${{ percent: formatCpuPercent(bucket.avgCpuPercent) }}%`}</div>
              <div>{gt`CPU peak ${{ percent: formatCpuPercent(bucket.maxCpuPercent) }}%`}</div>
            </ChartMoment>
          ))}
        </DiagnosticsChart>
      ) : null}
      <div className="mh-set-diag-block">
        <DiagnosticsTable
          tall={rows.length > 8}
          label={title}
          columns={columns}
          empty={
            processes.length > 0
              ? undefined
              : isLoading
                ? gt`Reading process history`
                : gt`No processes were sampled in this period.`
          }
        >
          {rows.map((process) => {
            const depth =
              process.isServerRoot || shallowestChildDepth === null
                ? 0
                : Math.max(1, process.depth - shallowestChildDepth + 1);
            return (
              <tr key={process.processKey}>
                <th scope="row">
                  <span
                    className="mh-set-diag-name"
                    style={{ paddingInlineStart: `${Math.min(depth, 6) * 12}px` }}
                  >
                    <span dir="ltr">{formatShortProcessName(process)}</span>
                    <span className="mh-set-quiet">
                      {process.isServerRoot ? gt`Server` : gt`Started by the server`}
                    </span>
                    <CommandText command={process.command} />
                  </span>
                </th>
                <Figure
                  label={columns[1].label}
                  value={formatCpuTime(process.cpuSecondsApprox, m)}
                />
                <Figure
                  label={columns[2].label}
                  value={`${formatCpuPercent(process.currentCpuPercent)}%`}
                />
                <Figure
                  label={columns[3].label}
                  value={`${formatCpuPercent(process.avgCpuPercent)}%`}
                />
                <Figure
                  label={columns[4].label}
                  value={`${formatCpuPercent(process.maxCpuPercent)}%`}
                />
                <Figure label={columns[5].label} value={formatBytes(process.maxRssBytes)} />
                <Figure label={columns[6].label} value={process.pid} />
              </tr>
            );
          })}
        </DiagnosticsTable>
        {more}
      </div>
    </>
  );
}

function LatestFailures({ data, isLoading }: TraceTableProps) {
  const gt = useGT();
  const title = gt`Latest failures`;
  const { rows, more } = useFewRows(data?.latestFailures ?? [], title);
  const columns = [
    { label: gt`Operation` },
    { label: gt`What went wrong`, kind: "wide" },
    { label: gt`Took`, kind: "figure" },
    { label: gt`Ended`, kind: "narrow" },
  ] as const;
  return (
    <DiagnosticsBlock title={title}>
      <DiagnosticsTable
        label={title}
        columns={columns}
        empty={
          rows.length > 0
            ? undefined
            : isLoading
              ? gt`Reading trace files`
              : gt`No operation has failed.`
        }
      >
        {rows.map((failure) => (
          <tr key={`${failure.traceId}:${failure.spanId}`}>
            <th scope="row">{failure.name}</th>
            <td data-label={columns[1].label}>
              <ExpandableText collapsedClassName="line-clamp-2" text={failure.cause} />
            </td>
            <Figure
              label={columns[2].label}
              value={formatDiagnosticsDuration(failure.durationMs)}
            />
            <td data-label={columns[3].label}>
              <RelativeTimeNoWrap value={failure.endedAt} />
            </td>
          </tr>
        ))}
      </DiagnosticsTable>
      {more}
    </DiagnosticsBlock>
  );
}

function CommonFailures({ data, isLoading }: TraceTableProps) {
  const gt = useGT();
  const title = gt`Most common failures`;
  const { rows, more } = useFewRows(data?.commonFailures ?? [], title);
  const columns = [
    { label: gt`Operation` },
    { label: gt`What went wrong`, kind: "wide" },
    { label: gt`Times`, kind: "figure" },
    { label: gt`Last seen`, kind: "narrow" },
  ] as const;
  return (
    <DiagnosticsBlock title={title}>
      <DiagnosticsTable
        label={title}
        columns={columns}
        empty={
          rows.length > 0
            ? undefined
            : isLoading
              ? gt`Reading trace files`
              : gt`No failure has repeated.`
        }
      >
        {rows.map((failure) => (
          <tr key={`${failure.name}:${failure.cause}`}>
            <th scope="row">{failure.name}</th>
            <td data-label={columns[1].label}>
              <ExpandableText collapsedClassName="line-clamp-2" text={failure.cause} />
            </td>
            <Figure label={columns[2].label} value={gt`${{ count: failure.count }}`} />
            <td data-label={columns[3].label}>
              <RelativeTimeNoWrap value={failure.lastSeenAt} />
            </td>
          </tr>
        ))}
      </DiagnosticsTable>
      {more}
    </DiagnosticsBlock>
  );
}

function SlowestOperations({ data, isLoading }: TraceTableProps) {
  const gt = useGT();
  const title = gt`Slowest operations`;
  const { rows, more } = useFewRows(data?.slowestSpans ?? [], title);
  const columns = [
    { label: gt`Operation` },
    { label: gt`Took`, kind: "figure" },
    { label: gt`Ended`, kind: "narrow" },
    { label: gt`Trace`, kind: "trace" },
  ] as const;
  return (
    <DiagnosticsBlock title={title}>
      <DiagnosticsTable
        label={title}
        columns={columns}
        empty={
          rows.length > 0
            ? undefined
            : isLoading
              ? gt`Reading trace files`
              : gt`No operations have been recorded.`
        }
      >
        {rows.map((span) => (
          <tr key={`${span.traceId}:${span.spanId}`}>
            <th scope="row">{span.name}</th>
            <Figure label={columns[1].label} value={formatDiagnosticsDuration(span.durationMs)} />
            <td data-label={columns[2].label}>
              <RelativeTimeNoWrap value={span.endedAt} />
            </td>
            <td data-label={columns[3].label}>
              <TraceIdCell traceId={span.traceId} />
            </td>
          </tr>
        ))}
      </DiagnosticsTable>
      {more}
    </DiagnosticsBlock>
  );
}

interface TraceTableProps {
  readonly data: ServerTraceDiagnosticsResult | null;
  readonly isLoading: boolean;
}

function OperationNamesFold({ data, isLoading }: TraceTableProps) {
  const gt = useGT();
  return (
    <FoldedSettingsSection
      id="diagnostics-span-names"
      title={gt`Operation names`}
      summary={gt`How often each ran, failed and how long it took`}
    >
      <OperationNames data={data} isLoading={isLoading} />
    </FoldedSettingsSection>
  );
}

function OperationNames({ data, isLoading }: TraceTableProps) {
  const gt = useGT();
  const spans = data?.topSpansByCount ?? [];
  const columns = [
    { label: gt`Operation`, kind: "wide" },
    { label: gt`Times`, kind: "figure" },
    { label: gt`Failed`, kind: "figure" },
    { label: gt`Average`, kind: "figure" },
    { label: gt`Longest`, kind: "figure" },
  ] as const;
  return (
    <div className="mh-set-diag-block">
      <DiagnosticsTable
        label={gt`Operation names`}
        columns={columns}
        empty={
          spans.length > 0
            ? undefined
            : isLoading
              ? gt`Reading trace files`
              : gt`No operations have been recorded.`
        }
      >
        {spans.map((span) => (
          <tr key={span.name}>
            <th scope="row">{span.name}</th>
            <Figure label={columns[1].label} value={gt`${{ count: span.count }}`} />
            <Figure label={columns[2].label} value={gt`${{ count: span.failureCount }}`} />
            <Figure
              label={columns[3].label}
              value={formatDiagnosticsDuration(span.averageDurationMs)}
            />
            <Figure
              label={columns[4].label}
              value={formatDiagnosticsDuration(span.maxDurationMs)}
            />
          </tr>
        ))}
      </DiagnosticsTable>
    </div>
  );
}

function OperationLogsFold({ data, isLoading }: TraceTableProps) {
  const gt = useGT();
  return (
    <FoldedSettingsSection
      id="diagnostics-span-logs"
      title={gt`Warnings and errors`}
      summary={
        data
          ? data.latestWarningAndErrorLogs.length === 0
            ? gt`None recorded`
            : gt`The latest ${{ count: data.latestWarningAndErrorLogs.length }}`
          : null
      }
    >
      <OperationLogs data={data} isLoading={isLoading} />
    </FoldedSettingsSection>
  );
}

function OperationLogs({ data, isLoading }: TraceTableProps) {
  const gt = useGT();
  const events = data?.latestWarningAndErrorLogs ?? [];
  const columns = [
    { label: gt`Operation` },
    { label: gt`Message` },
    { label: gt`Level`, kind: "narrow" },
    { label: gt`When`, kind: "narrow" },
    { label: gt`Trace`, kind: "trace" },
  ] as const;
  return (
    <div className="mh-set-diag-block">
      <DiagnosticsTable
        label={gt`Warnings and errors`}
        columns={columns}
        empty={
          events.length > 0
            ? undefined
            : isLoading
              ? gt`Reading trace files`
              : gt`No warnings or errors have been recorded.`
        }
      >
        {events.map((event) => (
          <tr
            key={`${event.traceId}:${event.spanId}:${DateTime.formatIso(event.seenAt)}:${event.message}`}
          >
            <th scope="row">{event.spanName}</th>
            <td data-label={columns[1].label}>
              <ExpandableText
                collapsedClassName="line-clamp-2"
                expandLabel={gt`Show full message`}
                text={event.message}
              />
            </td>
            <td data-label={columns[2].label}>{event.level}</td>
            <td data-label={columns[3].label}>
              <RelativeTimeNoWrap value={event.seenAt} />
            </td>
            <td data-label={columns[4].label}>
              <TraceIdCell traceId={event.traceId} />
            </td>
          </tr>
        ))}
      </DiagnosticsTable>
    </div>
  );
}

export function DiagnosticsSettingsPanel() {
  const { environment } = useSettingsScope();
  // Signals and pending UI state belong to one environment, so a scope switch starts fresh.
  return <DiagnosticsSettingsBody key={environment?.environmentId ?? ""} />;
}

function DiagnosticsSettingsBody() {
  const gt = useGT();
  const m = useMessages();
  const { environment, configPending } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const session = useEnvironmentQuery(
    environmentId === null ? null : environmentSession.sessionStateAtom(environmentId),
    m,
  );
  const diagnosticsAccess = resolveUsageAccess(
    {
      connectionPhase: environment?.connection.phase ?? "available",
      session: session.data,
      hasSessionError: session.error !== null,
    },
    m,
  );
  if (environmentId === null && configPending) {
    return (
      <SettingsPageContainer>
        <SettingsLoadingNotice />
      </SettingsPageContainer>
    );
  }

  if (!diagnosticsAccess.canReadDiagnostics || environment === null) {
    const disconnected = environmentId === null || environment?.connection.phase !== "connected";
    return (
      <SettingsPageContainer>
        {diagnosticsAccess.isPending && environmentId !== null ? (
          <p role="status" className="mh-set-empty">
            <T>Checking access to diagnostics</T>
          </p>
        ) : (
          <div className="mh-set-empty">
            <b>
              {environmentId === null
                ? gt`Connect an environment to see diagnostics.`
                : diagnosticsAccess.error}
            </b>
            <p>
              {session.error !== null
                ? gt`Check the connection and try again.`
                : disconnected
                  ? gt`Processes, resource use and traces are read from a connected environment.`
                  : gt`Ask whoever runs this environment for a connection that includes it.`}
            </p>
            {session.error !== null ? (
              <Button size="sm" variant="outline" onClick={session.refresh}>
                <T>Retry</T>
              </Button>
            ) : disconnected ? (
              <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
                <T>Open Connections</T>
              </Button>
            ) : null}
          </div>
        )}
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer width="wide">
      <div>
        <PreferenceSection
          id="diagnostics-readings"
          title={gt`Live diagnostics`}
          icon={ActivityIcon}
          summary={gt`Check health, processes, resource use and logs on ${{ machine: environment.label }}. Close to stop monitoring.`}
          targetIds={[
            "diagnostics-health",
            "diagnostics-processes",
            "diagnostics-process-tree",
            "diagnostics-host",
            "diagnostics-resources",
            "diagnostics-server-history",
            "diagnostics-application-io",
            "diagnostics-failures",
            "diagnostics-span-names",
            "diagnostics-logs",
            "diagnostics-span-logs",
          ]}
          onDemand
        >
          <DiagnosticReadings />
        </PreferenceSection>
        <PreferenceSection
          id="diagnostics-privacy"
          title={gt`Privacy and export`}
          icon={SendIcon}
          summary={gt`Review destinations for traces, metrics and logs.`}
          targetIds={["telemetry-export"]}
        >
          <TelemetryExportSettings />
        </PreferenceSection>
      </div>
    </SettingsPageContainer>
  );
}

function DiagnosticReadings() {
  const gt = useGT();
  const m = useMessages();
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const canMaintainEnvironment = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const observability = environment?.serverConfig?.observability;
  const availableEditors = environment?.serverConfig?.availableEditors;
  const canOpenHostEditor = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const signalServerProcess = useAtomCommand(serverEnvironment.signalProcess, {
    reportFailure: false,
  });
  const openInEditor = useOpenInPreferredEditor(environmentId, availableEditors ?? []);
  const [period, setPeriod] = useState<ResourcePeriod>(DEFAULT_RESOURCE_PERIOD);
  const { data, error, isPending, refresh } = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.traceDiagnostics({ environmentId, input: {} }),
    m,
  );
  const {
    data: processData,
    error: processError,
    isPending: isProcessPending,
    refresh: refreshProcesses,
  } = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.processDiagnostics({ environmentId, input: {} }),
    m,
  );
  const {
    data: resourceData,
    error: resourceError,
    isPending: isResourcePending,
    refresh: refreshResources,
  } = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.processResourceHistory({
          environmentId,
          input: { windowMs: period.windowMs, bucketMs: period.serverBucketMs },
        }),
    m,
  );
  const { error: historyError } = useResourceTelemetryHistory(
    { windowMs: period.windowMs, bucketMs: period.bucketMs },
    environmentId,
  );
  const [isOpeningLogsDirectory, setIsOpeningLogsDirectory] = useState(false);
  const [openLogsDirectoryError, setOpenLogsDirectoryError] = useState<string | null>(null);
  const [signalingPid, setSignalingPid] = useState<number | null>(null);
  const signalingPidRef = useRef<number | null>(null);

  const openLogsDirectory = () => {
    const logsDirectoryPath = observability?.logsDirectoryPath ?? null;
    if (!logsDirectoryPath) return;

    if (
      environmentId === null ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }

    setIsOpeningLogsDirectory(true);
    setOpenLogsDirectoryError(null);
    void (async () => {
      const result = await openInEditor(logsDirectoryPath);
      setIsOpeningLogsDirectory(false);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setOpenLogsDirectoryError(
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`The logs folder did not open. Open it yourself at the path below.`,
        );
      }
    })();
  };

  const isInitialLoading = isPending && data === null;
  const isProcessInitialLoading = isProcessPending && processData === null;
  const isResourceInitialLoading = isResourcePending && resourceData === null;
  const signalProcess = async (pid: number, signal: ServerProcessSignal) => {
    const targetEnvironmentId = environmentId;
    const process = processData?.processes.find((entry) => entry.pid === pid);
    if (
      targetEnvironmentId === null ||
      process === undefined ||
      !readEnvironmentScope(targetEnvironmentId, AuthEnvironmentMaintainScope)
    )
      return;
    if (signalingPidRef.current !== null) return;
    signalingPidRef.current = pid;
    setSignalingPid(pid);
    const clearSignaling = () => {
      signalingPidRef.current = null;
      setSignalingPid(null);
    };
    const failedTitle =
      signal === "SIGKILL"
        ? gt`Could not force stop process ${{ pid }}`
        : gt`Could not stop process ${{ pid }}`;
    const notSent = gt`${{ signal }} was not sent. Refresh the list and try again.`;
    if (signal === "SIGKILL") {
      let confirmed = false;
      try {
        confirmed = await ensureLocalApi().dialogs.confirm(
          gt`Force stop process ${{ pid }}? It ends at once and cannot save its work.`,
          { variant: "destructive" },
        );
      } catch (error) {
        clearSignaling();
        toastManager.add({
          type: "error",
          title: failedTitle,
          description:
            error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : notSent,
        });
        return;
      }
      if (!confirmed) {
        clearSignaling();
        return;
      }
    }
    // The server rejects a pid whose start time no longer matches, so a process that exited
    // during confirmation is never signaled by mistake.
    if (!readEnvironmentScope(targetEnvironmentId, AuthEnvironmentMaintainScope)) {
      clearSignaling();
      return;
    }

    const result = await signalServerProcess({
      environmentId: targetEnvironmentId,
      input: { pid, startTimeMs: process.startTimeMs, signal },
    });
    clearSignaling();
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: failedTitle,
          description:
            error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : notSent,
        });
      }
      return;
    }
    if (!result.value.signaled) {
      const message = Option.getOrUndefined(result.value.message);
      refreshProcesses();
      if (isStaleProcessSignalMessage(message)) {
        toastManager.add({
          type: "info",
          title: gt`Process already exited`,
          description: gt`The process is not a child of the codeQomposer server. It might already have exited.`,
        });
        return;
      }

      toastManager.add({
        type: "error",
        title: failedTitle,
        description: message ?? notSent,
      });
      return;
    }
    refreshProcesses();
  };

  const processDiagnosticsError = processData ? Option.getOrNull(processData.error) : null;
  const traceDiagnosticsError = data ? Option.getOrNull(data.error) : null;
  const traceDiagnosticsPartialFailure = data
    ? Option.getOrElse(data.partialFailure, () => false)
    : false;

  const failedAt = data ? recentFailureAt(data.latestFailures, data.readAt) : null;
  const traceProblem = error ?? traceDiagnosticsError?.message ?? null;
  const processProblem = processError ?? processDiagnosticsError?.message ?? null;
  const historyFailed =
    historyError !== null ||
    resourceError !== null ||
    (resourceData !== null && Option.isSome(resourceData.error));
  const problems: DiagnosticsProblem[] = [];
  if (processProblem !== null)
    problems.push({
      id: "processes",
      text: gt`The process list could not be read.`,
      action: <GoToSection targetId="diagnostics-processes">{gt`See processes`}</GoToSection>,
    });
  if (historyFailed)
    problems.push({
      id: "resource-history",
      text: gt`The history of resource use could not be read.`,
      action: <GoToSection targetId="diagnostics-resources">{gt`See resource use`}</GoToSection>,
    });
  if (traceProblem !== null)
    problems.push({
      id: "traces",
      text: traceDiagnosticsPartialFailure
        ? gt`Some trace files could not be read.`
        : gt`The trace files could not be read.`,
      action: <GoToSection targetId="diagnostics-failures">{gt`See failures`}</GoToSection>,
    });
  if (failedAt !== null)
    problems.push({
      id: "failures",
      text: <FailingOperations at={failedAt} />,
      action: <GoToSection targetId="diagnostics-failures">{gt`See failures`}</GoToSection>,
    });

  return (
    <>
      <DiagnosticsHealth
        environmentId={environmentId}
        environmentLabel={environment?.label ?? ""}
        isCheckingOperations={isInitialLoading}
        operations={
          data
            ? {
                recordCount: data.recordCount,
                failureCount: data.failureCount,
                slowSpanCount: data.slowSpanCount,
                slowSpanThresholdMs: data.slowSpanThresholdMs,
              }
            : null
        }
        problems={problems}
      />

      <SettingsSection
        id="diagnostics-processes"
        title={gt`Processes`}
        description={gt`What this environment is running and what it uses right now.`}
        headerAction={
          <div className="mh-set-diag-head">
            <DiagnosticsLastChecked checkedAt={processData?.readAt ?? null} />
            <DiagnosticsRefreshButton
              isPending={isProcessPending}
              label={gt`Refresh process diagnostics`}
              onClick={refreshProcesses}
            />
          </div>
        }
      >
        {processDiagnosticsError ? (
          <DiagnosticsError>{processDiagnosticsError.message}</DiagnosticsError>
        ) : null}
        {processError ? <DiagnosticsError>{processError}</DiagnosticsError> : null}
        <div className="mh-set-diag-block">
          <ProcessGroups environmentId={environmentId} />
        </div>
        <ChildProcesses
          data={processData}
          isLoading={isProcessInitialLoading}
          canMaintainEnvironment={canMaintainEnvironment}
          signalingPid={signalingPid}
          onSignal={(pid, processSignal) => void signalProcess(pid, processSignal)}
        />
        <ProcessTreeFold environmentId={environmentId} />
        <HostAndMonitorFold environmentId={environmentId} />
      </SettingsSection>

      <ResourceUse
        environmentId={environmentId}
        period={period}
        onPeriodChange={setPeriod}
        onRefresh={refreshResources}
        isAlsoPending={isResourcePending}
      >
        <ServerHistoryFold
          data={resourceData}
          error={resourceError}
          isLoading={isResourceInitialLoading}
        />
        <ApplicationIoFold environmentId={environmentId} />
      </ResourceUse>

      <SettingsSection
        id="diagnostics-failures"
        title={gt`Failures and slow operations`}
        description={gt`Everything codeQomposer times is an operation, also called a span. These come from this environment's trace files.`}
        headerAction={
          <div className="mh-set-diag-head">
            <DiagnosticsLastChecked checkedAt={data?.readAt ?? null} />
            <DiagnosticsRefreshButton
              isPending={isPending}
              label={gt`Refresh trace diagnostics`}
              onClick={refresh}
            />
          </div>
        }
      >
        {traceDiagnosticsError ? (
          <DiagnosticsError>
            {traceDiagnosticsPartialFailure
              ? gt`Some trace files could not be read, so diagnostics may be incomplete. ${{ message: traceDiagnosticsError.message }}`
              : traceDiagnosticsError.message}
          </DiagnosticsError>
        ) : null}
        {error ? <DiagnosticsError>{error}</DiagnosticsError> : null}
        {data ? (
          <dl className="mh-set-facts mh-set-diag-facts">
            <dt>
              <T>Recorded</T>
            </dt>
            <dd>{gt`${{ count: data.recordCount }}`}</dd>
            <dt>
              <T>Failed</T>
            </dt>
            <dd>{gt`${{ count: data.failureCount }}`}</dd>
            <dt>
              <T>Slow</T>
            </dt>
            <dd>
              {gt`${{ count: data.slowSpanCount }}`}
              <span className="mh-set-quiet">
                {gt`took ${{ duration: formatDiagnosticsDuration(data.slowSpanThresholdMs) }} or longer`}
              </span>
            </dd>
            <dt>
              <T>Unreadable lines</T>
            </dt>
            <dd>{gt`${{ count: data.parseErrorCount }}`}</dd>
          </dl>
        ) : null}
        <LatestFailures data={data} isLoading={isInitialLoading} />
        <CommonFailures data={data} isLoading={isInitialLoading} />
        <SlowestOperations data={data} isLoading={isInitialLoading} />
        <OperationNamesFold data={data} isLoading={isInitialLoading} />
      </SettingsSection>

      <SettingsSection
        id="diagnostics-logs"
        title={gt`Logs`}
        description={gt`What codeQomposer wrote down while it worked. Useful in a bug report.`}
        headerAction={
          <Button
            size="sm"
            variant="outline"
            disabled={
              !canOpenHostEditor || !observability?.logsDirectoryPath || isOpeningLogsDirectory
            }
            onClick={openLogsDirectory}
          >
            <FolderOpenIcon />
            <T>Open logs folder</T>
          </Button>
        }
      >
        {openLogsDirectoryError ? (
          <DiagnosticsError>{openLogsDirectoryError}</DiagnosticsError>
        ) : null}
        {observability?.logsDirectoryPath ? (
          <dl className="mh-set-facts">
            <dt>
              <T>Logs folder</T>
            </dt>
            <dd>
              <code className="font-mono">{observability.logsDirectoryPath}</code>
            </dd>
          </dl>
        ) : null}
        <OperationLogsFold data={data} isLoading={isInitialLoading} />
      </SettingsSection>
    </>
  );
}
