import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts";
import type {
  BackgroundBooleanState,
  EnvironmentId,
  HostPowerThermalState,
  ResourceTelemetryAggregate,
  ResourceTelemetryIoSemantics,
  ResourceTelemetryProcess,
  ResourceTelemetryProcessCategory,
  ResourceTelemetrySnapshot,
  ResourceTelemetrySourceHealth,
  ResourceTelemetrySourceStatus,
  ServerProcessSignal,
} from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { msg, T, useGT, useMessages, plural, part, mSource } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import { useContext, useRef, useState, type ReactNode } from "react";
import type { MessageResolver } from "../../i18n/messages";

import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  useResourceTelemetry,
  useResourceTelemetryHistory,
} from "../../lib/resourceTelemetryState";
import { formatBytes, formatFixed } from "../../lib/formatBytes";
import { ensureLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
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
  ResourcePeriodToggle,
  useFewRows,
} from "./DiagnosticsParts";
import { formatDiagnosticsDuration } from "./DiagnosticsSettings.logic";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { ProcessSignalActions } from "./ProcessSignalActions";
import {
  diskWriteLevel,
  formatCpuPercent,
  formatCpuTime,
  formatDurationMicros,
  formatDurationSeconds,
  formatSamplingStatus,
  processIdentityKey,
  RESOURCE_PERIODS,
  resourceHistoryBarHeight,
  resourceHistoryCpuScaleMax,
  type ResourcePeriod,
  shouldShowResourceMonitorRetry,
  visibleResourceTelemetryProcesses,
} from "./ResourceTelemetryDiagnostics.logic";
import { scrollToSettingsTarget, SettingsSection } from "./settingsLayout";

function formatRate(value: number): string {
  return `${formatBytes(value)}/s`;
}

function formatProcessName(process: Pick<ResourceTelemetryProcess, "command" | "name">): string {
  if (process.name.trim()) return process.name;
  const firstToken = process.command.trim().split(/\s+/)[0] ?? process.command;
  const normalized = firstToken.replace(/^['"]|['"]$/g, "");
  return normalized.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? normalized;
}

function categoryLabel(
  category: ResourceTelemetryProcessCategory,
  resolve: MessageResolver = mSource,
): string {
  switch (category) {
    case "server":
      return resolve(msg("Server"));
    case "server-child":
      return resolve(msg("Started by the server"));
    case "provider-root":
      return resolve(msg({ context: "process type" })`Agent`);
    case "terminal-root":
      return resolve(msg("Terminal"));
    case "electron-main":
      return resolve(msg("Desktop app"));
    case "electron-renderer":
      return resolve(msg("Desktop window"));
    case "electron-gpu":
      return resolve(msg("Desktop graphics"));
    case "electron-utility":
      return resolve(msg("Desktop helper"));
    case "resource-monitor":
      return resolve(msg("Resource monitor"));
    case "unknown-t3":
      return resolve(msg("codeQomposer process"));
  }
}

function ioSemanticsLabel(
  semantics: ResourceTelemetryIoSemantics,
  resolve: MessageResolver = mSource,
): string {
  switch (semantics) {
    case "storage":
      return resolve(msg("Bytes that reached the disk"));
    case "logical":
      return resolve(msg("Bytes the process asked for, some served from memory"));
    case "all-io":
      return resolve(msg("All input and output, including network and devices"));
    case "unavailable":
      return resolve(msg("This system does not report reads and writes"));
  }
}

function booleanStateLabel(
  value: BackgroundBooleanState,
  labels: { readonly true: string; readonly false: string },
  resolve: MessageResolver = mSource,
): string {
  if (value === "true") return labels.true;
  if (value === "false") return labels.false;
  return resolve(msg("Unknown"));
}

function sourceStatusLabel(
  status: ResourceTelemetrySourceStatus,
  resolve: MessageResolver = mSource,
): string {
  switch (status) {
    case "starting":
      return resolve(msg("Starting"));
    case "healthy":
      return resolve(msg("Healthy"));
    case "degraded":
      return resolve(msg("Running with problems"));
    case "unavailable":
      return resolve(msg("Not available"));
    case "stopped":
      return resolve(msg("Stopped"));
  }
}

function thermalStateLabel(
  state: HostPowerThermalState,
  resolve: MessageResolver = mSource,
): string {
  switch (state) {
    case "unknown":
      return resolve(msg("Unknown"));
    case "nominal":
      return resolve(msg({ context: "how hot a machine is" })`Normal`);
    case "fair":
      return resolve(msg({ context: "how hot a machine is" })`Warm`);
    case "serious":
      return resolve(msg({ context: "how hot a machine is" })`Hot`);
    case "critical":
      return resolve(msg({ context: "how hot a machine is" })`Too hot`);
  }
}

function isTooHot(state: HostPowerThermalState): boolean {
  return state === "serious" || state === "critical";
}

export interface DiagnosticsProblem {
  readonly id: string;
  readonly text: ReactNode;
  readonly action?: ReactNode;
}

export interface OperationsReading {
  readonly recordCount: number;
  readonly failureCount: number;
  readonly slowSpanCount: number;
  readonly slowSpanThresholdMs: number;
}

/** Jumps to a section of this page. */
export function GoToSection({ targetId, children }: { targetId: string; children: ReactNode }) {
  return (
    <div className="mh-set-diag-goto">
      <Button size="sm" variant="ghost-muted" onClick={() => scrollToSettingsTarget(targetId)}>
        {children}
      </Button>
    </div>
  );
}

function LatestFailure({ at }: { at: DateTime.Utc }) {
  const gt = useGT();
  const relative = useRelativeTimeState(DateTime.formatIso(at));
  return relative.status === "relative" ? gt`latest ${{ time: relative.label }}` : null;
}

/** Whether the environment is well, in a few plain facts. Owns the monitor's retry. */
export function DiagnosticsHealth(props: {
  environmentId: EnvironmentId | null;
  environmentLabel: string;
  operations: OperationsReading | null;
  isCheckingOperations: boolean;
  problems: ReadonlyArray<DiagnosticsProblem>;
}) {
  // A pending retry belongs to one environment, so a switch starts fresh.
  return <DiagnosticsHealthBody key={props.environmentId ?? ""} {...props} />;
}

function DiagnosticsHealthBody({
  environmentId,
  environmentLabel,
  operations,
  isCheckingOperations,
  problems: otherProblems,
}: {
  environmentId: EnvironmentId | null;
  environmentLabel: string;
  operations: OperationsReading | null;
  isCheckingOperations: boolean;
  problems: ReadonlyArray<DiagnosticsProblem>;
}) {
  const messages = useMessages();
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const canMaintainEnvironment = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const telemetry = useResourceTelemetry(environmentId);
  const retryTelemetry = telemetry.retry;
  const [isRetrying, setIsRetrying] = useState(false);
  const snapshot = telemetry.data;

  const retryCollector = () => {
    if (
      environmentId === null ||
      !readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope)
    )
      return;
    setIsRetrying(true);
    void retryTelemetry()
      .then(() => {
        // The user can pick another period while the retry runs; refreshing every period
        // re-reads the one on screen and only invalidates the rest.
        for (const option of RESOURCE_PERIODS) {
          registry.refresh(
            serverEnvironment.resourceTelemetryHistory({
              environmentId,
              input: { windowMs: option.windowMs, bucketMs: option.bucketMs },
            }),
          );
        }
      })
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Could not retry the monitor`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`The resource monitor did not start. Try again.`,
        });
      })
      .finally(() => {
        setIsRetrying(false);
      });
  };

  const needsRetry = shouldShowResourceMonitorRetry({
    nativeStatus: snapshot?.health.native.status ?? null,
    error: telemetry.error,
  });
  const monitorProblem =
    telemetry.error ??
    (needsRetry
      ? Option.getOrElse(
          snapshot?.health.native.lastError ?? Option.none<string>(),
          () => gt`The resource monitor is not running normally.`,
        )
      : null);
  const speedLimit = snapshot ? Option.getOrNull(snapshot.speedLimitPercent) : null;
  const problems: ReadonlyArray<DiagnosticsProblem> = [
    ...(monitorProblem === null
      ? []
      : [
          {
            id: "monitor",
            text: monitorProblem,
            action: needsRetry ? (
              <Button
                size="sm"
                variant="outline"
                disabled={isRetrying || !canMaintainEnvironment}
                onClick={retryCollector}
              >
                <RefreshIcon refreshing={isRetrying} />
                <T>Retry monitor</T>
              </Button>
            ) : null,
          },
        ]),
    // The histories come from the monitor, so they fail with it and need no line of their own.
    ...otherProblems.filter(({ id }) => id !== "resource-history" || monitorProblem === null),
    ...(snapshot && isTooHot(snapshot.power.thermalState)
      ? [{ id: "heat", text: gt`This machine is hot, so work on it may slow down.` }]
      : []),
    ...(speedLimit !== null && speedLimit < 80
      ? [
          {
            id: "speed",
            text: gt`The system is holding the processor to ${{ percent: formatFixed(speedLimit, 0) }}% of its speed.`,
          },
        ]
      : []),
  ];
  const isChecking =
    problems.length === 0 &&
    ((snapshot === null && telemetry.error === null) || isCheckingOperations);
  const all = snapshot?.groups.allT3;

  return (
    <SettingsSection
      id="diagnostics-health"
      title={gt`Health`}
      description={gt`How ${{ environment: environmentLabel }} is doing right now.`}
      headerAction={
        <div className="mh-set-diag-head">
          <DiagnosticsLastChecked checkedAt={snapshot?.readAt ?? null} />
          <DiagnosticsRefreshButton
            isPending={telemetry.isPending}
            label={gt`Refresh resource telemetry`}
            onClick={telemetry.refresh}
          />
        </div>
      }
    >
      <div className="mh-set-diag-verdict">
        <p role="status" data-state={problems.length > 0 ? "look" : isChecking ? "checking" : "ok"}>
          {problems.length > 0 ? (
            <CircleAlertIcon aria-hidden />
          ) : isChecking ? null : (
            <CircleCheckIcon aria-hidden />
          )}
          {problems.length > 0
            ? gt`${plural(
                { count: problems.length },
                {
                  one: "One thing needs",
                  other: part`${{ count: problems.length }} things need`,
                },
              )} a look`
            : isChecking
              ? gt`Checking this environment`
              : gt`Nothing needs a look`}
        </p>
        {problems.length > 0 ? (
          <ul>
            {problems.map((problem) => (
              <li key={problem.id}>
                <span>{problem.text}</span>
                {problem.action}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <dl className="mh-set-facts mh-set-diag-facts">
        <dt>
          <T>Processes</T>
        </dt>
        <dd>
          {all ? (
            <>
              {gt`${{ count: all.processCount }} running`}
              <span className="mh-set-quiet">
                {gt`${{ starts: all.processStarts }} started and ${{ exits: all.processExits }} ended so far`}
              </span>
            </>
          ) : (
            <NotRead error={telemetry.error} />
          )}
        </dd>
        <dt>
          <T>CPU</T>
        </dt>
        <dd>
          {all ? (
            <>
              {formatCpuPercent(all.currentCpuPercent)}%
              <span className="mh-set-quiet">
                {gt`${{ time: formatCpuTime(all.cpuTimeMs / 1_000, messages) }} of CPU time so far`}
              </span>
            </>
          ) : (
            <NotRead error={telemetry.error} />
          )}
        </dd>
        <dt>
          <T>Memory</T>
        </dt>
        <dd>
          {all ? (
            <>
              {formatBytes(all.currentRssBytes)}
              <span className="mh-set-quiet">
                {gt`each process's peak adds up to ${{ bytes: formatBytes(all.peakRssBytes) }}`}
              </span>
            </>
          ) : (
            <NotRead error={telemetry.error} />
          )}
        </dd>
        <dt>
          <T>Disk</T>
        </dt>
        <dd>
          {all ? (
            <>
              <DiskRates aggregate={all} />
              <span className="mh-set-quiet">
                {gt`${{ read: formatBytes(all.ioReadBytes) }} read and ${{ written: formatBytes(all.ioWriteBytes) }} written so far`}
              </span>
            </>
          ) : (
            <NotRead error={telemetry.error} />
          )}
        </dd>
        <dt>
          <T>Operations</T>
        </dt>
        <dd>
          {operations ? (
            <>
              {gt`${{ failed: operations.failureCount }} failed and ${{ slow: operations.slowSpanCount }} took ${{ duration: formatDiagnosticsDuration(operations.slowSpanThresholdMs) }} or longer`}
              <span className="mh-set-quiet">
                {gt`of ${{ count: operations.recordCount }} in the trace files`}
              </span>
            </>
          ) : isCheckingOperations ? (
            <span className="mh-set-quiet">
              <T>Reading trace files</T>
            </span>
          ) : (
            <span className="mh-set-quiet">
              <T>Not available</T>
            </span>
          )}
        </dd>
        <dt>
          <T>Monitor</T>
        </dt>
        <dd>
          {snapshot ? (
            <>
              <span>{sourceStatusLabel(snapshot.health.native.status, messages)}</span>
              <span className="mh-set-quiet">
                {formatSamplingStatus(snapshot.sampleIntervalMs, messages)}
              </span>
            </>
          ) : (
            <NotRead error={telemetry.error} />
          )}
        </dd>
      </dl>
    </SettingsSection>
  );
}

function NotRead({ error }: { error: string | null }) {
  return (
    <span className="mh-set-quiet">
      {error === null ? <T>Waiting for the first reading</T> : <T>Not available</T>}
    </span>
  );
}

function DiskRates({ aggregate }: { aggregate: ResourceTelemetryAggregate }) {
  const gt = useGT();
  const level = diskWriteLevel(aggregate.ioWriteBytesPerSecond);
  const rates = {
    read: formatRate(aggregate.ioReadBytesPerSecond),
    written: formatRate(aggregate.ioWriteBytesPerSecond),
  };
  return (
    <span>
      {level === "very-high"
        ? gt`Reading ${{ read: rates.read }}, writing ${{ written: rates.written }}, which is very high`
        : level === "high"
          ? gt`Reading ${{ read: rates.read }}, writing ${{ written: rates.written }}, which is high`
          : gt`Reading ${{ read: rates.read }}, writing ${{ written: rates.written }}`}
    </span>
  );
}

/** The latest failure, as the summary's problem line says it. */
export function FailingOperations({ at }: { at: DateTime.Utc }) {
  return (
    <>
      <T>Operations failed in the last hour</T>
      {", "}
      <LatestFailure at={at} />
    </>
  );
}

/** What the server with its agents, the desktop app and the monitor use, side by side. */
export function ProcessGroups({ environmentId }: { environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const { data: snapshot, error } = useResourceTelemetry(environmentId);
  const rows: ReadonlyArray<{ label: string; aggregate: ResourceTelemetryAggregate }> = snapshot
    ? [
        { label: gt`Server and agents`, aggregate: snapshot.groups.backend },
        { label: gt`Desktop app`, aggregate: snapshot.groups.electron },
        { label: gt`Resource monitor`, aggregate: snapshot.groups.monitor },
      ]
    : [];
  const columns = [
    { label: gt`Group` },
    { label: gt`Processes`, kind: "figure" },
    { label: gt`CPU`, kind: "figure" },
    { label: gt`Memory`, kind: "figure" },
    { label: gt`Read`, kind: "figure" },
    { label: gt({ context: "disk writes, table heading" })`Write`, kind: "figure" },
  ] as const;
  return (
    <DiagnosticsTable
      label={gt`Use by group`}
      columns={columns}
      empty={
        snapshot
          ? undefined
          : error === null
            ? gt`Waiting for the first reading`
            : gt`The resource monitor has no readings. See Health above.`
      }
    >
      {rows.map(({ label, aggregate }) => (
        <tr key={label}>
          <th scope="row">{label}</th>
          <Figure label={columns[1].label} value={aggregate.processCount} />
          <Figure
            label={columns[2].label}
            value={`${formatCpuPercent(aggregate.currentCpuPercent)}%`}
          />
          <Figure label={columns[3].label} value={formatBytes(aggregate.currentRssBytes)} />
          <Figure label={columns[4].label} value={formatRate(aggregate.ioReadBytesPerSecond)} />
          <Figure label={columns[5].label} value={formatRate(aggregate.ioWriteBytesPerSecond)} />
        </tr>
      ))}
    </DiagnosticsTable>
  );
}

function ProcessTreeName({
  process,
  collapsed,
  onToggle,
}: {
  process: ResourceTelemetryProcess;
  collapsed: boolean;
  onToggle: (process: ResourceTelemetryProcess) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const name = formatProcessName(process);
  return (
    <th scope="row">
      <span
        className="mh-set-diag-process"
        style={{ paddingInlineStart: `${Math.min(process.depth, 7) * 12}px` }}
      >
        {process.childPids.length > 0 ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            onClick={() => onToggle(process)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? gt`Expand ${{ name }}` : gt`Collapse ${{ name }}`}
          >
            {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
          </Button>
        ) : (
          <span aria-hidden className="mh-set-diag-leaf" />
        )}
        <span>
          <span dir="ltr">{name}</span>
          <span className="mh-set-quiet">{categoryLabel(process.category, messages)}</span>
          <CommandText command={process.command || process.name} />
        </span>
      </span>
    </th>
  );
}

function canSignalProcess(process: ResourceTelemetryProcess): boolean {
  return (
    process.category === "server-child" ||
    process.category === "provider-root" ||
    process.category === "terminal-root"
  );
}

/** Every process of the environment. Folded, because most people never need it. */
export function ProcessTreeFold({ environmentId }: { environmentId: EnvironmentId | null }) {
  const gt = useGT();
  return (
    <FoldedSettingsSection
      id="diagnostics-process-tree"
      title={gt`Process tree`}
      summary={gt`Every process and who started it`}
    >
      <ProcessTree key={environmentId ?? ""} environmentId={environmentId} />
    </FoldedSettingsSection>
  );
}

function ProcessTree({ environmentId }: { environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const messages = useMessages();
  const canMaintainEnvironment = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const { data: snapshot, error } = useResourceTelemetry(environmentId);
  const signalServerProcess = useAtomCommand(serverEnvironment.signalProcess, {
    reportFailure: false,
  });
  const [signalingKeys, setSignalingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const signalingKeysRef = useRef<ReadonlySet<string>>(new Set());
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const visible = visibleResourceTelemetryProcesses(snapshot?.processes ?? [], collapsed);

  const signalProcess = async (process: ResourceTelemetryProcess, signal: ServerProcessSignal) => {
    const targetEnvironmentId = environmentId;
    if (
      targetEnvironmentId === null ||
      !readEnvironmentScope(targetEnvironmentId, AuthEnvironmentMaintainScope)
    )
      return;
    const identityKey = processIdentityKey(process);
    if (signalingKeysRef.current.has(identityKey)) return;
    const nextSignalingKeys = new Set(signalingKeysRef.current).add(identityKey);
    signalingKeysRef.current = nextSignalingKeys;
    setSignalingKeys(nextSignalingKeys);
    const clearSignaling = () => {
      const next = new Set(signalingKeysRef.current);
      next.delete(identityKey);
      signalingKeysRef.current = next;
      setSignalingKeys(next);
    };
    const failedTitle =
      signal === "SIGKILL"
        ? gt`Could not force stop process ${{ pid: process.identity.pid }}`
        : gt`Could not stop process ${{ pid: process.identity.pid }}`;
    const notSent = gt`${{ signal }} was not sent. Refresh the list and try again.`;

    if (signal === "SIGKILL") {
      let confirmed = false;
      try {
        confirmed = await ensureLocalApi().dialogs.confirm(
          gt`Force stop process ${{ pid: process.identity.pid }}? It ends at once and cannot save its work.`,
          { variant: "destructive" },
        );
      } catch (error) {
        clearSignaling();
        toastManager.add({
          type: "error",
          title: failedTitle,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : notSent,
        });
        return;
      }
      if (!confirmed) {
        clearSignaling();
        return;
      }
    }
    if (!readEnvironmentScope(targetEnvironmentId, AuthEnvironmentMaintainScope)) {
      clearSignaling();
      return;
    }
    void signalServerProcess({
      environmentId: targetEnvironmentId,
      input: {
        pid: process.identity.pid,
        startTimeMs: process.identity.startTimeMs,
        signal,
      },
    })
      .then((result) => {
        if (result._tag === "Failure") {
          if (isAtomCommandInterrupted(result)) return;
          throw squashAtomCommandFailure(result);
        }
        if (result.value.signaled) return;
        toastManager.add({
          type: "error",
          title: failedTitle,
          description: Option.getOrElse(result.value.message, () => notSent),
        });
      })
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: failedTitle,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : notSent,
        });
      })
      .finally(() => {
        clearSignaling();
      });
  };

  const toggle = (process: ResourceTelemetryProcess) => {
    const identityKey = processIdentityKey(process);
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(identityKey)) {
        next.delete(identityKey);
      } else {
        next.add(identityKey);
      }
      return next;
    });
  };

  const columns = [
    { label: gt`Process`, kind: "wide" },
    { label: gt`CPU`, kind: "figure" },
    { label: gt`Memory`, kind: "figure" },
    { label: gt`Read`, kind: "figure" },
    { label: gt({ context: "disk writes, table heading" })`Write`, kind: "figure" },
    { label: gt`PID`, kind: "figure" },
    { label: gt`Actions`, kind: "actions" },
  ] as const;

  return (
    <div className="mh-set-diag-block">
      <p className="mh-set-hint">
        <T>
          Counters come from the system. A process is matched by its PID and start time, so a reused
          PID is never stopped by mistake.
        </T>
      </p>
      <DiagnosticsTable
        tall
        label={gt`Process tree`}
        columns={columns}
        empty={
          visible.length > 0
            ? undefined
            : error === null
              ? gt`Waiting for the resource monitor`
              : gt`The resource monitor has no readings. See Health above.`
        }
      >
        {visible.map((process) => (
          <tr key={processIdentityKey(process)}>
            <ProcessTreeName
              process={process}
              collapsed={collapsed.has(processIdentityKey(process))}
              onToggle={toggle}
            />
            <Figure
              label={columns[1].label}
              value={`${formatCpuPercent(process.cpuPercent)}%`}
              detail={gt`${{ time: formatCpuTime(process.cpuTimeMs / 1_000, messages) }} in all`}
            />
            <Figure label={columns[2].label} value={formatBytes(process.residentBytes)} />
            <Figure
              label={columns[3].label}
              value={formatRate(process.ioReadBytesPerSecond)}
              detail={gt`${{ bytes: formatBytes(process.ioReadBytes) }} in all`}
            />
            <Figure
              label={columns[4].label}
              value={formatRate(process.ioWriteBytesPerSecond)}
              detail={
                <SharedTooltipTrigger
                  render={<button type="button" className="mh-set-diag-more" />}
                  label={ioSemanticsLabel(process.ioSemantics, messages)}
                >
                  {gt`${{ bytes: formatBytes(process.ioWriteBytes) }} in all`}
                </SharedTooltipTrigger>
              }
            />
            <Figure label={columns[5].label} value={process.identity.pid} />
            <td data-end="" data-actions="">
              {canSignalProcess(process) ? (
                <ProcessSignalActions
                  name={formatProcessName(process)}
                  disabled={
                    !canMaintainEnvironment || signalingKeys.has(processIdentityKey(process))
                  }
                  onSignal={(signal) => void signalProcess(process, signal)}
                />
              ) : null}
            </td>
          </tr>
        ))}
      </DiagnosticsTable>
    </div>
  );
}

function SourceHealth({ health }: { health: ResourceTelemetrySourceHealth }) {
  const gt = useGT();
  const messages = useMessages();
  const expectedInBrowser =
    health.status === "unavailable" &&
    Option.exists(health.lastError, (error) => error.includes("'web' mode"));
  return (
    <>
      <span>
        {expectedInBrowser ? gt`Desktop app only` : sourceStatusLabel(health.status, messages)}
      </span>
      <span className="mh-set-quiet">
        {expectedInBrowser
          ? gt`Available when this page runs inside the desktop app`
          : Option.match(health.lastError, {
              onNone: () => gt`No reported errors`,
              onSome: (error) => error,
            })}
      </span>
    </>
  );
}

/** The machine's own state, and how the readings on this page are collected. */
export function HostAndMonitorFold({ environmentId }: { environmentId: EnvironmentId | null }) {
  const gt = useGT();
  return (
    <FoldedSettingsSection
      id="diagnostics-host"
      title={gt`Machine and monitor`}
      summary={gt`Power, heat and how these readings are taken`}
    >
      <HostAndMonitor environmentId={environmentId} />
    </FoldedSettingsSection>
  );
}

function HostAndMonitor({ environmentId }: { environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const { data: snapshot, error } = useResourceTelemetry(environmentId);
  if (snapshot === null)
    return (
      <p className="mh-set-empty">
        {error === null
          ? gt`Waiting for the resource monitor`
          : gt`The resource monitor has no readings. See Health above.`}
      </p>
    );
  return (
    <>
      <DiagnosticsBlock title={gt`Machine`}>
        <MachineFacts snapshot={snapshot} />
      </DiagnosticsBlock>
      <DiagnosticsBlock title={gt`Monitor`}>
        <MonitorFacts snapshot={snapshot} />
      </DiagnosticsBlock>
    </>
  );
}

function MachineFacts({ snapshot }: { snapshot: ResourceTelemetrySnapshot }) {
  const gt = useGT();
  const messages = useMessages();
  const { power } = snapshot;
  const speedLimit = Option.getOrNull(snapshot.speedLimitPercent);
  const known =
    power.onBattery !== "unknown" ||
    power.lowPowerMode !== "unknown" ||
    power.idle !== "unknown" ||
    power.locked !== "unknown" ||
    power.thermalState !== "unknown";
  return (
    <>
      {known ? null : (
        <p className="mh-set-hint">
          <T>
            Power, idle, lock and heat are reported by the desktop app, which is not connected here.
            Process readings do not need it.
          </T>
        </p>
      )}
      <dl className="mh-set-facts">
        {known ? (
          <>
            <dt>
              <T>Power source</T>
            </dt>
            <dd>
              {booleanStateLabel(
                power.onBattery,
                { true: gt`Battery`, false: gt`External power` },
                messages,
              )}
            </dd>
            <dt>
              <T>Low power mode</T>
            </dt>
            <dd>
              {booleanStateLabel(power.lowPowerMode, { true: gt`On`, false: gt`Off` }, messages)}
            </dd>
            <dt>
              <T>In use</T>
            </dt>
            <dd>
              {power.idle === "true" && power.idleSeconds !== null
                ? gt`Idle for ${{ count: Math.round(power.idleSeconds) }} s`
                : power.idleSeconds === null
                  ? booleanStateLabel(
                      power.idle,
                      {
                        true: gt({ context: "host power state" })`Idle`,
                        false: gt({ context: "host power state" })`Active`,
                      },
                      messages,
                    )
                  : power.idle === "false"
                    ? gt`Active, last used ${{ count: Math.round(power.idleSeconds) }} s ago`
                    : gt`Unknown`}
            </dd>
            <dt>
              <T>Session</T>
            </dt>
            <dd>
              {power.suspended
                ? gt`Suspended`
                : booleanStateLabel(
                    power.locked,
                    { true: gt`Locked`, false: gt`Unlocked` },
                    messages,
                  )}
            </dd>
            <dt>
              <T>Heat</T>
            </dt>
            <dd>{thermalStateLabel(power.thermalState, messages)}</dd>
          </>
        ) : null}
        <dt>
          <T>CPU speed limit</T>
        </dt>
        <dd>{speedLimit === null ? gt`Unknown` : `${formatFixed(speedLimit, 0)}%`}</dd>
      </dl>
    </>
  );
}

function MonitorFacts({ snapshot }: { snapshot: ResourceTelemetrySnapshot }) {
  const gt = useGT();
  const { health } = snapshot;
  return (
    <dl className="mh-set-facts mh-set-diag-facts">
      <dt>
        <T>Process monitor</T>
      </dt>
      <dd>
        <SourceHealth health={health.native} />
      </dd>
      <dt>
        <T>Desktop app</T>
      </dt>
      <dd>
        <SourceHealth health={health.desktop} />
      </dd>
      <dt>
        <T>Time per reading</T>
      </dt>
      <dd>{formatDurationMicros(health.collectionDurationMicros)}</dd>
      <dt>
        <T>Processes kept</T>
      </dt>
      <dd>
        {gt`${{ kept: health.retainedProcessCount }} of ${{ scanned: health.scannedProcessCount }} scanned`}
      </dd>
      <dt>
        <T>Could not be read</T>
      </dt>
      <dd>{health.inaccessibleProcessCount}</dd>
      <dt>
        <T>Monitor version</T>
      </dt>
      <dd>
        {Option.match(health.sidecarVersion, {
          onNone: () => gt`Not available`,
          onSome: (version) =>
            Option.match(health.sidecarPid, {
              onNone: () => version,
              onSome: (pid) => gt`${{ version }}, PID ${{ pid: String(pid) }}`,
            }),
        })}
      </dd>
      <dt>
        <T>Restarts</T>
      </dt>
      <dd>{health.restartCount}</dd>
    </dl>
  );
}

/** CPU and disk use over the chosen period. `children` follow in the same section. */
export function ResourceUse({
  environmentId,
  period,
  onPeriodChange,
  onRefresh,
  isAlsoPending = false,
  children,
}: {
  environmentId: EnvironmentId | null;
  period: ResourcePeriod;
  onPeriodChange: (period: ResourcePeriod) => void;
  /** Also runs when the section is refreshed. */
  onRefresh?: () => void;
  /** Whether what `onRefresh` reads is being read. */
  isAlsoPending?: boolean;
  children?: ReactNode;
}) {
  const gt = useGT();
  const history = useResourceTelemetryHistory(
    { windowMs: period.windowMs, bucketMs: period.bucketMs },
    environmentId,
  );
  // The histories reread themselves every few seconds. Only a refresh somebody asked for shows.
  const [refreshing, setRefreshing] = useState(false);
  if (refreshing && !history.isPending && !isAlsoPending) setRefreshing(false);
  return (
    <SettingsSection
      id="diagnostics-resources"
      title={gt`Resource use over time`}
      description={gt`CPU and disk use in the period you choose. Readings are taken while this page is open and are lost when the server restarts.`}
      headerAction={
        <div className="mh-set-diag-head">
          <ResourcePeriodToggle period={period} onChange={onPeriodChange} />
          {history.data === null && history.error !== null ? null : (
            <DiagnosticsLastChecked checkedAt={history.data?.readAt ?? null} />
          )}
          <DiagnosticsRefreshButton
            isPending={refreshing || (history.isPending && history.data === null)}
            label={gt`Refresh resource history`}
            onClick={() => {
              setRefreshing(true);
              history.refresh();
              onRefresh?.();
            }}
          />
        </div>
      }
    >
      {history.error ? <DiagnosticsError>{history.error}</DiagnosticsError> : null}
      <ResourceTimeline history={history.data} failed={history.error !== null} />
      <HistoryProcesses history={history.data} failed={history.error !== null} />
      {children}
    </SettingsSection>
  );
}

type TelemetryHistory = ReturnType<typeof useResourceTelemetryHistory>["data"];

function ResourceTimeline({ history, failed }: { history: TelemetryHistory; failed: boolean }) {
  const gt = useGT();
  const buckets = history?.buckets ?? [];
  const first = buckets[0];
  const last = buckets.at(-1);
  if (!first || !last)
    return (
      <p className="mh-set-empty">
        {history === null && !failed
          ? gt`Reading resource history`
          : gt`No readings in this period yet. The chart fills while this page is open.`}
      </p>
    );
  const maxCpu = resourceHistoryCpuScaleMax(buckets);
  const maxIo = Math.max(1, ...buckets.map((bucket) => bucket.ioReadBytes + bucket.ioWriteBytes));
  const top = {
    cpu: `${formatCpuPercent(maxCpu)}%`,
    disk: formatBytes(maxIo),
  };
  return (
    <DiagnosticsChart
      label={gt`CPU use up to ${{ cpu: top.cpu }} and disk use up to ${{ disk: top.disk }}`}
      top={[gt`CPU ${{ value: top.cpu }}`, gt`Disk ${{ value: top.disk }}`]}
      from={first.startedAt}
      to={last.endedAt}
      series={[
        { label: gt`CPU average`, ink: "solid" },
        { label: gt`Disk reads`, ink: "soft" },
        { label: gt`Disk writes`, ink: "open" },
      ]}
    >
      {buckets.map((bucket) => (
        <ChartMoment
          key={DateTime.formatIso(bucket.startedAt)}
          bars={[
            {
              ink: "solid",
              percent: resourceHistoryBarHeight({
                value: bucket.avgCpuPercent,
                max: maxCpu,
                minimumVisiblePercent: 2,
              }),
            },
            {
              ink: "soft",
              percent: resourceHistoryBarHeight({
                value: bucket.ioReadBytes,
                max: maxIo,
                minimumVisiblePercent: 1,
              }),
            },
            {
              ink: "open",
              percent: resourceHistoryBarHeight({
                value: bucket.ioWriteBytes,
                max: maxIo,
                minimumVisiblePercent: 1,
              }),
            },
          ]}
        >
          <div>{gt`CPU average ${{ percent: formatCpuPercent(bucket.avgCpuPercent) }}%`}</div>
          <div>{gt`CPU peak ${{ percent: formatCpuPercent(bucket.maxCpuPercent) }}%`}</div>
          <div>{gt`Read ${{ bytes: formatBytes(bucket.ioReadBytes) }}`}</div>
          <div>{gt`Written ${{ bytes: formatBytes(bucket.ioWriteBytes) }}`}</div>
        </ChartMoment>
      ))}
    </DiagnosticsChart>
  );
}

function HistoryProcesses({ history, failed }: { history: TelemetryHistory; failed: boolean }) {
  const gt = useGT();
  const messages = useMessages();
  const processes = history?.topProcesses ?? [];
  const columns = [
    { label: gt`Process`, kind: "wide" },
    { label: gt`CPU`, kind: "figure" },
    { label: gt`Peak memory`, kind: "figure" },
    { label: gt`Read`, kind: "figure" },
    { label: gt`Written`, kind: "figure" },
    { label: gt`Samples`, kind: "figure" },
    { label: gt`PID`, kind: "figure" },
  ] as const;
  const title = gt`Busiest processes in this period`;
  const { rows, more } = useFewRows(processes, title);
  return (
    <DiagnosticsBlock title={title}>
      <DiagnosticsTable
        tall={rows.length > 8}
        label={title}
        columns={columns}
        empty={
          processes.length > 0
            ? undefined
            : history === null && !failed
              ? gt`Reading resource history`
              : gt`No processes were sampled in this period.`
        }
      >
        {rows.map((process) => (
          <tr key={processIdentityKey(process)}>
            <th scope="row">
              <span className="mh-set-diag-name">
                <span>{process.name || process.command}</span>
                <span className="mh-set-quiet">{categoryLabel(process.category, messages)}</span>
                <CommandText command={process.command || process.name} />
              </span>
            </th>
            <Figure
              label={columns[1].label}
              value={formatCpuTime(process.cpuTimeMs / 1_000, messages)}
              detail={gt`peak ${{ percent: formatCpuPercent(process.maxCpuPercent) }}%`}
            />
            <Figure label={columns[2].label} value={formatBytes(process.peakRssBytes)} />
            <Figure label={columns[3].label} value={formatBytes(process.ioReadBytes)} />
            <Figure label={columns[4].label} value={formatBytes(process.ioWriteBytes)} />
            <Figure label={columns[5].label} value={process.sampleCount} />
            <Figure label={columns[6].label} value={process.identity.pid} />
          </tr>
        ))}
      </DiagnosticsTable>
      {more}
    </DiagnosticsBlock>
  );
}

/** Which codeQomposer operations read and wrote. Explains a spike the counters above only show. */
export function ApplicationIoFold({ environmentId }: { environmentId: EnvironmentId | null }) {
  const gt = useGT();
  return (
    <FoldedSettingsSection
      id="diagnostics-application-io"
      title={gt`Reads and writes by operation`}
      summary={gt`What codeQomposer itself was doing`}
    >
      <ApplicationIo environmentId={environmentId} />
    </FoldedSettingsSection>
  );
}

function ApplicationIo({ environmentId }: { environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const { data: snapshot, error } = useResourceTelemetry(environmentId);
  const entries = snapshot?.attribution.entries ?? [];
  const columns = [
    { label: gt`Operation` },
    { label: gt`Read`, kind: "figure" },
    { label: gt`Written`, kind: "figure" },
    { label: gt`Count`, kind: "figure" },
    { label: gt`Time`, kind: "figure" },
  ] as const;
  return (
    <div className="mh-set-diag-block">
      <p className="mh-set-hint">
        <T>
          System counters say which process is reading or writing. These count what known
          codeQomposer operations asked for, so a spike can be matched to what caused it.
        </T>
      </p>
      <DiagnosticsTable
        label={gt`Reads and writes by operation`}
        columns={columns}
        empty={
          entries.length > 0
            ? undefined
            : snapshot === null && error === null
              ? gt`Waiting for the resource monitor`
              : gt`No operations have been recorded yet.`
        }
      >
        {entries.map((entry) => (
          <tr key={`${entry.component}:${entry.operation}`}>
            <th scope="row">
              <span className="mh-set-diag-name">
                <span>{entry.operation}</span>
                <span className="mh-set-quiet">{entry.component}</span>
              </span>
            </th>
            <Figure label={columns[1].label} value={formatBytes(entry.logicalReadBytes)} />
            <Figure label={columns[2].label} value={formatBytes(entry.logicalWriteBytes)} />
            <Figure label={columns[3].label} value={gt`${{ count: entry.count }}`} />
            <Figure
              label={columns[4].label}
              value={`${formatDurationSeconds(entry.durationMs / 1_000)} s`}
            />
          </tr>
        ))}
      </DiagnosticsTable>
    </div>
  );
}
