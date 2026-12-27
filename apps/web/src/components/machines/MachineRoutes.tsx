import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { isCodeQomposerServer } from "@t3tools/client-runtime/environment";
import { T, useGT, useMessages, plural, part } from "gt-react";
import {
  ArrowRightIcon,
  BoxIcon,
  CheckCircle2Icon,
  CircleSlashIcon,
  CloudIcon,
  CopyIcon,
  CornerDownLeftIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GlobeIcon,
  KeyRoundIcon,
  LaptopIcon,
  LifeBuoyIcon,
  MonitorIcon,
  NetworkIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCwIcon,
  RouterIcon,
  ServerIcon,
  ShieldCheckIcon,
  SquareTerminalIcon,
  TerminalIcon,
  TriangleAlertIcon,
  WaypointsIcon,
  WifiIcon,
  XCircleIcon,
} from "lucide-react";
import { useId, useRef } from "react";

import { useNowSecond } from "~/hooks/useNowSecond";
import { useVersionName } from "~/hooks/useVersionName";
import { MachineArt } from "./MachineArt";
import "./MachineRoutes.css";
import {
  formatRelativeCheckedAt,
  redactUrlSecrets,
  sparklinePoints,
  type MachineRouteProtocol,
  type MachineRouteTone,
  type PresentedMachineRoute,
} from "./MachineRoutes.logic";
import type { Machine, MachineArtKind, MachineRoutesProps } from "./types";
import { useMachineRoutes } from "./useMachineRoutes";

const MAX_DIAGRAM_ARCS = 4;
const MISSING_METRIC = "–";

function ReticleTick() {
  return (
    <svg data-mr="tick" viewBox="0 0 10 10" aria-hidden="true">
      <path
        d="M1 1h3M1 1v3M9 9H6M9 9V6"
        stroke="var(--mc-accent)"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="5" cy="5" r="1.2" fill="var(--mc-accent)" />
    </svg>
  );
}

function ProtocolIcon({
  protocol,
  size = 15,
}: {
  readonly protocol: MachineRouteProtocol;
  readonly size?: number;
}) {
  switch (protocol) {
    case "tailscale":
      return <WaypointsIcon size={size} aria-hidden="true" />;
    case "lan":
      return <WifiIcon size={size} aria-hidden="true" />;
    case "vpn":
      return <ShieldCheckIcon size={size} aria-hidden="true" />;
    case "loopback":
      return <LaptopIcon size={size} aria-hidden="true" />;
    case "public":
      return <GlobeIcon size={size} aria-hidden="true" />;
    case "relay":
      return <CloudIcon size={size} aria-hidden="true" />;
    case "ssh":
      return <TerminalIcon size={size} aria-hidden="true" />;
  }
}

function HardwareIcon({
  kind,
  size = 16,
}: {
  readonly kind: MachineArtKind;
  readonly size?: number;
}) {
  switch (kind) {
    case "laptop":
      return <LaptopIcon size={size} aria-hidden="true" />;
    case "server":
      return <ServerIcon size={size} aria-hidden="true" />;
    case "wsl":
      return <SquareTerminalIcon size={size} aria-hidden="true" />;
    default:
      return <MonitorIcon size={size} aria-hidden="true" />;
  }
}

function RouteStateBadge({
  tone,
  label,
  state,
}: {
  readonly tone: MachineRouteTone;
  readonly label: string;
  readonly state: PresentedMachineRoute["state"];
}) {
  const icon =
    state === "checking" ? (
      <RefreshCwIcon size={13} aria-hidden="true" />
    ) : tone === "ok" ? (
      <CheckCircle2Icon size={13} aria-hidden="true" />
    ) : tone === "ssh" ? (
      <KeyRoundIcon size={13} aria-hidden="true" />
    ) : tone === "amber" ? (
      <TriangleAlertIcon size={13} aria-hidden="true" />
    ) : (
      <CircleSlashIcon size={13} aria-hidden="true" />
    );
  return (
    <span data-mr="st" data-tone={tone}>
      {icon}
      <span>{label}</span>
    </span>
  );
}

function CheckedAgeLabel({ checkedAtMs }: { readonly checkedAtMs: number }) {
  const messages = useMessages();
  const nowMs = useNowSecond();
  return <>{formatRelativeCheckedAt(checkedAtMs, nowMs, messages)}</>;
}

function arcCurve(
  index: number,
  count: number,
): { readonly d: string; readonly mid: readonly [number, number] } {
  const startX = 338;
  const startY = 304;
  const endX = 824;
  const endY = 258;
  const spread =
    count === 1
      ? [148]
      : count === 2
        ? [96, 250]
        : count === 3
          ? [68, 178, 300]
          : [54, 148, 242, 336];
  const controlY = spread[index] ?? 180;
  const cx = (startX + endX) / 2;
  const d = `M${startX} ${startY} Q${cx} ${controlY} ${endX} ${endY}`;
  const midX = 0.25 * startX + 0.5 * cx + 0.25 * endX;
  const midY = 0.25 * startY + 0.5 * controlY + 0.25 * endY;
  return { d, mid: [midX, midY] };
}

function machineArtTone(machine: Machine): "active" | "offline" | "ssh" {
  if (!machine.connected) return "offline";
  return machine.route.toLowerCase().includes("ssh") ? "ssh" : "active";
}

function StageDiagramSvg({
  routes,
  selectedRouteId,
  hasWsl,
  hasHostLink,
  machineTone,
  label,
}: {
  readonly routes: readonly PresentedMachineRoute[];
  readonly selectedRouteId: string | null;
  readonly hasWsl: boolean;
  readonly hasHostLink: boolean;
  readonly machineTone: "ok" | "amber" | "ssh" | "off";
  readonly label: string;
}) {
  const visible = routes.slice(0, MAX_DIAGRAM_ARCS);
  const gridLines: Array<string> = [];
  for (let i = -3; i <= 11; i += 1) {
    const x0 = 617 + (i - 4) * 90;
    gridLines.push(`M${x0 - 260} 500 L${x0 + 260} 0`);
    gridLines.push(`M${x0 - 260} 0 L${x0 + 260} 500`);
  }

  return (
    <svg
      data-mr="svg"
      viewBox="0 0 1234 500"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={label}
    >
      <defs>
        <radialGradient id="mr-grid-fade" cx=".5" cy=".48" r=".56">
          <stop offset="0" data-mr="fade-stop" stopOpacity="1" />
          <stop offset="0.72" data-mr="fade-stop" stopOpacity="0.45" />
          <stop offset="1" data-mr="fade-stop" stopOpacity="0" />
        </radialGradient>
        <mask id="mr-grid-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="1234" height="500">
          <rect width="1234" height="500" fill="url(#mr-grid-fade)" />
        </mask>
      </defs>
      <g mask="url(#mr-grid-mask)">
        {gridLines.map((d) => (
          <path key={d} d={d} data-mr="grid-line" strokeWidth="1" fill="none" />
        ))}
      </g>

      <g>
        <ellipse cx="234" cy="346" rx="126" ry="52" data-mr="base-shadow" />
        <ellipse
          cx="234"
          cy="346"
          rx="142"
          ry="62"
          data-mr="base-halo"
          data-tone={hasHostLink ? "off" : machineTone}
        />
      </g>

      <g>
        <ellipse cx="956" cy="292" rx="146" ry="60" data-mr="base-shadow" />
        <ellipse cx="956" cy="292" rx="164" ry="70" data-mr="base-halo" data-tone={machineTone} />
      </g>

      {hasWsl ? (
        <g>
          <path d="M980 340 L1035 418 L1076 418" data-mr="tree-line" />
          <ellipse cx="1126" cy="418" rx="64" ry="28" data-mr="base-shadow" />
        </g>
      ) : null}

      {hasHostLink ? <path d="M338 308 Q605 268 824 260" data-mr="tree-line" /> : null}

      {visible.map((route, index) => {
        const curve = arcCurve(index, visible.length);
        const isSelected = route.entry.id === selectedRouteId;
        const broken =
          route.tone === "amber" &&
          (route.state === "unavailable" || route.state === "blocked" || route.state === "refused");
        return (
          <g key={route.entry.id}>
            {route.tone === "ok" || route.tone === "ssh" ? (
              <path d={curve.d} data-mr="arc-halo" data-tone={route.tone} />
            ) : null}
            <path
              d={curve.d}
              data-mr="arc-line"
              data-tone={route.tone}
              data-selected={isSelected ? "true" : undefined}
            />
            {broken ? (
              <g transform={`translate(${curve.mid[0]} ${curve.mid[1]})`}>
                <circle r="10" data-mr="break-bg" />
                <path d="M-3.5-3.5L3.5 3.5M3.5-3.5L-3.5 3.5" data-mr="break-x" />
              </g>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

function LatencySparkline({ samples }: { readonly samples: readonly number[] }) {
  const gt = useGT();
  const points = sparklinePoints(samples, 106, 22);
  if (samples.length === 0) return null;
  if (points === null) {
    return (
      <svg
        data-mr="spark"
        viewBox="0 0 106 22"
        role="img"
        aria-label={gt`One latency sample recorded`}
      >
        <line x1="4" y1="11" x2="102" y2="11" />
        <circle cx="53" cy="11" r="3.2" />
      </svg>
    );
  }
  return (
    <svg
      data-mr="spark"
      viewBox="0 0 106 22"
      role="img"
      aria-label={gt`${{ count: samples.length }} latency samples`}
    >
      <polyline points={points} />
    </svg>
  );
}

function RouteCard({
  route,
  selected,
  isChecking,
  canRetry,
  onSelect,
  onRetest,
  onTroubleshoot,
  onAddRoute,
}: {
  readonly route: PresentedMachineRoute;
  readonly selected: boolean;
  readonly isChecking: boolean;
  readonly canRetry: boolean;
  readonly onSelect: () => void;
  readonly onRetest: () => void;
  readonly onTroubleshoot: () => void;
  readonly onAddRoute: () => void;
}) {
  const gt = useGT();
  const showActions = selected || route.tone === "amber";
  const canTriggerTest = route.canProbe || (canRetry && !route.entry.active);

  return (
    <article data-mr="rt" data-tone={route.tone} data-selected={selected ? "true" : undefined}>
      <button type="button" data-mr="rt-head" aria-pressed={selected} onClick={onSelect}>
        <ProtocolIcon protocol={route.entry.protocol} size={15} />
        <span data-mr="rt-name">{route.entry.label}</span>
        <RouteStateBadge tone={route.tone} label={route.resultLabel} state={route.state} />
      </button>

      {route.latencyMs !== null ? (
        <div data-mr="rt-metrics">
          <span data-mr="rt-ms">
            {route.latencyMs}
            <em>ms</em>
          </span>
          <LatencySparkline samples={route.samples} />
        </div>
      ) : null}

      {route.entry.address !== null ? <span data-mr="rt-addr">{route.entry.address}</span> : null}

      <span data-mr="rt-desc">{route.summary}</span>

      {showActions ? (
        <div data-mr="rt-actions">
          {canTriggerTest ? (
            <button
              type="button"
              data-mc-button=""
              disabled={isChecking && route.state === "checking"}
              onClick={onRetest}
            >
              <RotateCwIcon size={13} aria-hidden="true" />
              <span>{route.canProbe ? gt`Retest` : gt`Retry`}</span>
            </button>
          ) : null}
          <button type="button" data-mc-button="ghost" onClick={onTroubleshoot}>
            <LifeBuoyIcon size={13} aria-hidden="true" />
            <span>{gt`Troubleshoot`}</span>
          </button>
          {route.state === "needs_setup" || route.state === "refused" ? (
            <button type="button" data-mc-button="ghost" onClick={onAddRoute}>
              <PlusIcon size={13} aria-hidden="true" />
              <span>{gt`Add route`}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function MeterBars({
  bars,
  tone,
}: {
  readonly bars: 0 | 1 | 2 | 3 | 4 | 5;
  readonly tone: MachineRouteTone;
}) {
  return (
    <span data-mr="meter" data-tone={tone} aria-hidden="true">
      <i data-lit={bars >= 1 ? "true" : undefined} />
      <i data-lit={bars >= 2 ? "true" : undefined} />
      <i data-lit={bars >= 3 ? "true" : undefined} />
      <i data-lit={bars >= 4 ? "true" : undefined} />
      <i data-lit={bars >= 5 ? "true" : undefined} />
    </span>
  );
}

export function MachineRoutes(props: MachineRoutesProps) {
  const { machine, machines, onSelect, onView, onAddRoute, onSettings, onOpenProject } = props;
  const gt = useGT();
  const versionName = useVersionName();
  const messages = useMessages();
  const tableCaptionId = useId();
  const troubleshootHeadingRef = useRef<HTMLHeadingElement>(null);

  const model = useMachineRoutes(props);
  const {
    routes,
    selectedRoute,
    selectedRouteId,
    selectRoute,
    isChecking,
    lastTestedAtMs,
    announcement,
    diagnosis,
    accessDenied,
    desktopBridgeAvailable,
    wslMachines,
    wslHostMachine,
    isSelfHosted,
    canRetry,
    primaryProject,
    retestRoutes,
    retryConnection,
    copyDiagnostics,
  } = model;

  const machineStatus = connectionStatusTitle(machine.environment.connection, messages);
  const machineTone: "ok" | "amber" | "ssh" | "off" =
    machine.environment.connection.phase === "error" ||
    machine.environment.connection.phase === "reconnecting"
      ? "amber"
      : machine.connected
        ? machine.route.toLowerCase().includes("ssh")
          ? "ssh"
          : "ok"
        : "off";

  const visibleStageRoutes = routes.slice(0, 3);
  const extraStageCount = Math.max(0, routes.length - visibleStageRoutes.length);
  const serverVersion = machine.environment.serverConfig?.environment.serverVersion;
  const rightEyebrow = serverVersion
    ? `${machine.platform} · ${versionName(serverVersion, isCodeQomposerServer(machine.environment.serverConfig?.environment))}`
    : machine.platform;

  const focusTroubleshoot = () => {
    troubleshootHeadingRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    troubleshootHeadingRef.current?.focus();
  };

  const activeRoute = routes.find((route) => route.entry.active) ?? null;
  const readoutRoute =
    selectedRoute?.latencyMs !== null && selectedRoute !== null ? selectedRoute : activeRoute;
  const deckTone: "ok" | "amber" | "off" =
    diagnosis !== null || selectedRoute?.tone === "amber"
      ? "amber"
      : machine.connected
        ? "ok"
        : "off";

  const showDiagnosis =
    diagnosis !== null &&
    (!machine.connected ||
      selectedRoute?.state === "refused" ||
      selectedRoute?.state === "unavailable");

  const canManualRetestSelected =
    selectedRoute !== null && (selectedRoute.canProbe || (canRetry && !machine.connected));

  const primaryAction = (() => {
    if (machine.connected && primaryProject !== null) {
      return {
        label: gt`Open ${{ project: primaryProject.project.title }}`,
        icon: <ArrowRightIcon size={15} aria-hidden="true" />,
        onClick: () => onOpenProject(primaryProject.project, primaryProject.thread),
      };
    }
    if (!machine.connected && canRetry) {
      return {
        label: gt`Retry connection`,
        icon: <RotateCwIcon size={15} aria-hidden="true" />,
        onClick: () => retestRoutes(),
      };
    }
    if (isSelfHosted && machines.length === 1) {
      return {
        label: gt`Pair another device`,
        icon: <PlusIcon size={15} aria-hidden="true" />,
        onClick: () => onView("pair"),
      };
    }
    if (primaryProject !== null) {
      return {
        label: gt`Open ${{ project: primaryProject.project.title }}`,
        icon: <ArrowRightIcon size={15} aria-hidden="true" />,
        onClick: () => onOpenProject(primaryProject.project, primaryProject.thread),
      };
    }
    return {
      label: gt`Add route`,
      icon: <PlusIcon size={15} aria-hidden="true" />,
      onClick: () => onAddRoute(machine),
    };
  })();

  const diagramLabel = isSelfHosted
    ? gt`Endpoints reaching ${{ host: machine.label }}`
    : gt`Connection routes to ${{ host: machine.label }}`;

  return (
    <>
      <section data-mc-stage data-mr="stage" aria-label={diagramLabel}>
        <StageDiagramSvg
          routes={routes}
          selectedRouteId={selectedRouteId}
          hasWsl={wslMachines.length > 0}
          hasHostLink={wslHostMachine !== null}
          machineTone={machineTone}
          label={diagramLabel}
        />

        <div data-mr="canvas">
          <div data-mr="over">
            <span data-mr="over-eyebrow">
              {isSelfHosted ? gt`This device` : gt`Routes to ${{ host: machine.label }}`}
            </span>
            <span data-mr="over-sub">
              {lastTestedAtMs !== null ? (
                <CheckedAgeLabel checkedAtMs={lastTestedAtMs} />
              ) : isSelfHosted ? (
                gt`Known endpoints on this machine`
              ) : (
                gt`No manual check yet from this client`
              )}
            </span>
          </div>

          <div data-mr="stage-row">
            <div data-mr="tag" data-slot="left" data-tone={wslHostMachine ? "ok" : "off"}>
              {wslHostMachine !== null ? (
                <button type="button" data-mr="tag-btn" onClick={() => onSelect(wslHostMachine.id)}>
                  <div data-mr="tcode">{gt`Host machine`}</div>
                  <div data-mr="ttl">
                    <HardwareIcon kind={wslHostMachine.kind} />
                    <strong>{wslHostMachine.label}</strong>
                  </div>
                  <div data-mr="tsub">{gt`Select to view host routes`}</div>
                </button>
              ) : isSelfHosted ? (
                <>
                  <div data-mr="tcode">{gt`Incoming access`}</div>
                  <div data-mr="ttl">
                    <NetworkIcon size={16} aria-hidden="true" />
                    <strong>
                      {gt`${plural(
                        { count: routes.length },
                        {
                          one: part`${{ count: routes.length }} endpoint`,
                          other: part`${{ count: routes.length }} endpoints`,
                        },
                      )}`}
                    </strong>
                  </div>
                  <div data-mr="tsub">
                    {machines.length === 1 ? gt`Single device mode` : gt`Shared with other devices`}
                  </div>
                </>
              ) : (
                <>
                  <div data-mr="tcode">
                    {desktopBridgeAvailable ? gt`Desktop app` : gt`This client`}
                  </div>
                  <div data-mr="ttl">
                    <LaptopIcon size={16} aria-hidden="true" />
                    <strong>{gt`This device`}</strong>
                  </div>
                  <div data-mr="tsub">{gt`Current browser or app`}</div>
                </>
              )}
            </div>

            <div data-mr="tag" data-slot="right" data-tone={machineTone}>
              <div data-mr="tcode">{rightEyebrow}</div>
              <div data-mr="ttl">
                <HardwareIcon kind={machine.kind} />
                <strong>{machine.label}</strong>
              </div>
              {wslHostMachine !== null ? (
                <div data-mr="tsub">{gt`Separate WSL environment`}</div>
              ) : null}
              <div data-mr="tst">
                <RouteStateBadge
                  tone={machineTone}
                  label={machineStatus}
                  state={machine.connected ? "in_use" : "unchecked"}
                />
              </div>
            </div>
          </div>

          <div data-mr="node-art" data-slot="left" aria-hidden="true">
            {wslHostMachine !== null ? (
              <MachineArt kind={wslHostMachine.kind} tone={machineArtTone(wslHostMachine)} />
            ) : isSelfHosted ? (
              <div data-mr="hub-badge">
                <RouterIcon size={34} strokeWidth={1.6} aria-hidden="true" />
              </div>
            ) : (
              <MachineArt kind="laptop" tone="active" />
            )}
          </div>

          <div data-mr="node-art" data-slot="right" aria-hidden="true">
            <MachineArt kind={machine.kind} tone={machineArtTone(machine)} />
          </div>

          <div data-mr="rt-stack">
            {visibleStageRoutes.map((route) => (
              <RouteCard
                key={route.entry.id}
                route={route}
                selected={route.entry.id === selectedRouteId}
                isChecking={isChecking}
                canRetry={canRetry}
                onSelect={() => selectRoute(route.entry.id)}
                onRetest={() => retestRoutes([route.entry.id])}
                onTroubleshoot={focusTroubleshoot}
                onAddRoute={() => onAddRoute(machine)}
              />
            ))}
            {extraStageCount > 0 ? (
              <span data-mr="rt-more">
                {gt`+${{ count: extraStageCount }} more in table below`}
              </span>
            ) : null}
          </div>

          {wslMachines.length > 0 ? (
            <>
              <div data-mr="node-art" data-slot="wsl" aria-hidden="true">
                <MachineArt
                  kind="wsl"
                  tone={wslMachines.some((entry) => entry.connected) ? "active" : "offline"}
                />
              </div>
              <div data-mr="child-list">
                {wslMachines.map((wsl) => (
                  <button
                    key={wsl.id}
                    type="button"
                    data-mr="child"
                    onClick={() => onSelect(wsl.id)}
                  >
                    <span data-mr="child-title">
                      <SquareTerminalIcon size={14} aria-hidden="true" />
                      <span>{wsl.label}</span>
                    </span>
                    <span data-mr="child-sub">
                      {gt`Separate environment on ${{ host: machine.label }}`}
                    </span>
                    <span data-mr="child-status">
                      <RouteStateBadge
                        tone={wsl.connected ? "ok" : "off"}
                        label={connectionStatusTitle(wsl.environment.connection, messages)}
                        state={wsl.connected ? "in_use" : "unchecked"}
                      />
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </section>

      <section
        data-mc-deck
        data-mr="deck"
        aria-label={gt`Route results and diagnostics for ${{ host: machine.label }}`}
      >
        <div data-mr="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {announcement}
        </div>

        <div data-mr="deck-grid">
          <div data-mr="col">
            <div data-mr="eye">
              <ReticleTick />
              <span>
                {isSelfHosted
                  ? gt`Endpoints on ${{ host: machine.label }}`
                  : gt`Routes to ${{ host: machine.label }}`}
              </span>
              <span data-mr="rule" />
              <span data-mr="end">
                <RefreshCwIcon size={12} aria-hidden="true" />
                {lastTestedAtMs !== null ? (
                  <CheckedAgeLabel checkedAtMs={lastTestedAtMs} />
                ) : (
                  gt`Not tested yet`
                )}
              </span>
            </div>

            {routes.length > 0 ? (
              <div tabIndex={0} role="region" aria-labelledby={tableCaptionId} data-mr="tab-wrap">
                <table data-mr="tab">
                  <caption id={tableCaptionId}>
                    {gt`Known routes to ${{ host: machine.label }}`}
                  </caption>
                  <colgroup>
                    <col data-mr="col-route" />
                    <col data-mr="col-result" />
                    <col data-mr="col-note" />
                    <col data-mr="col-latency" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">{gt`Route`}</th>
                      <th scope="col">{gt`Result`}</th>
                      <th scope="col">{gt`Note`}</th>
                      <th scope="col" data-mr-align="end">
                        {gt`Latency`}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {routes.map((route) => {
                      const selected = route.entry.id === selectedRouteId;
                      return (
                        <tr
                          key={route.entry.id}
                          data-selected={selected ? "true" : undefined}
                          data-tone={route.tone}
                        >
                          <th scope="row">
                            <button
                              type="button"
                              data-mr="row-btn"
                              aria-pressed={selected}
                              onClick={() => selectRoute(route.entry.id)}
                            >
                              <ProtocolIcon protocol={route.entry.protocol} size={15} />
                              <span>{route.entry.label}</span>
                            </button>
                          </th>
                          <td data-label={gt`Result`}>
                            <RouteStateBadge
                              tone={route.tone}
                              label={route.resultLabel}
                              state={route.state}
                            />
                          </td>
                          <td data-label={gt`Note`} data-mr="note-cell">
                            {route.note}
                          </td>
                          <td data-label={gt`Latency`} data-mr-align="end">
                            {route.latencyMs !== null ? (
                              <span data-mr="ms-wrap">
                                <MeterBars bars={route.meterBars} tone={route.tone} />
                                <span data-mr="mono">{`${route.latencyMs} ms`}</span>
                              </span>
                            ) : (
                              <span data-mr="mono-muted">{MISSING_METRIC}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div data-mr="empty">
                <p>
                  <T>No routes saved for this machine yet.</T>
                </p>
                <button type="button" data-mc-button="" onClick={() => onAddRoute(machine)}>
                  <PlusIcon size={14} aria-hidden="true" />
                  <span>{gt`Add route`}</span>
                </button>
              </div>
            )}

            {wslMachines.map((wsl) => (
              <button key={wsl.id} type="button" data-mr="env2" onClick={() => onSelect(wsl.id)}>
                <BoxIcon size={15} aria-hidden="true" />
                <strong>{wsl.label}</strong>
                <span data-mr="env2-sub">
                  {gt`Separate environment on ${{ host: machine.label }}`}
                </span>
              </button>
            ))}

            {wslHostMachine !== null ? (
              <button type="button" data-mr="env2" onClick={() => onSelect(wslHostMachine.id)}>
                <HardwareIcon kind={wslHostMachine.kind} size={15} />
                <strong>{wslHostMachine.label}</strong>
                <span data-mr="env2-sub">{gt`Host machine`}</span>
              </button>
            ) : null}
          </div>

          <div data-mr="col">
            <div data-mr="eye">
              <ReticleTick />
              <span>{selectedRoute?.entry.label ?? gt`Diagnostics`}</span>
              <span data-mr="rule" />
              {selectedRoute ? (
                <RouteStateBadge
                  tone={selectedRoute.tone}
                  label={selectedRoute.resultLabel}
                  state={selectedRoute.state}
                />
              ) : null}
            </div>

            {showDiagnosis && diagnosis !== null ? (
              <>
                <h3 ref={troubleshootHeadingRef} tabIndex={-1} data-mr="title">
                  {redactUrlSecrets(diagnosis.headline)}
                </h3>
                <ol data-mr="hops" aria-label={gt`Connection path`}>
                  {diagnosis.hops.map((hop) => (
                    <li key={hop.hop} data-mr="hop" data-result={hop.result}>
                      {hop.result === "ok" ? (
                        <CheckCircle2Icon size={12} aria-hidden="true" />
                      ) : hop.result === "failed" ? (
                        <XCircleIcon size={12} aria-hidden="true" />
                      ) : (
                        <CircleSlashIcon size={12} aria-hidden="true" />
                      )}
                      <span>{hop.label}</span>
                    </li>
                  ))}
                </ol>
                <ul data-mr="fix">
                  {diagnosis.steps.slice(0, 3).map((step) => (
                    <li key={step}>
                      <ShieldCheckIcon size={14} aria-hidden="true" />
                      <span>{redactUrlSecrets(step)}</span>
                    </li>
                  ))}
                </ul>
                {diagnosis.moreInfoUrl?.startsWith("https://") ? (
                  <a
                    href={diagnosis.moreInfoUrl}
                    target="_blank"
                    rel="noreferrer"
                    data-mr="more-link"
                  >
                    <span>{gt`More info`}</span>
                    <ExternalLinkIcon size={12} aria-hidden="true" />
                  </a>
                ) : null}
              </>
            ) : selectedRoute !== null ? (
              <>
                <h3 ref={troubleshootHeadingRef} tabIndex={-1} data-mr="title">
                  {selectedRoute.note}
                </h3>
                <p data-mr="sub">{selectedRoute.summary}</p>
                {selectedRoute.entry.address !== null ? (
                  <p data-mr="meta-line">{selectedRoute.entry.address}</p>
                ) : null}
                <ul data-mr="fix">
                  {selectedRoute.guidance.slice(0, 2).map((line) => (
                    <li key={line}>
                      <ShieldCheckIcon size={14} aria-hidden="true" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <h3 ref={troubleshootHeadingRef} tabIndex={-1} data-mr="title">
                {gt`No route selected`}
              </h3>
            )}

            <div data-mr="row">
              <button
                type="button"
                data-mc-button=""
                disabled={isChecking || !canManualRetestSelected}
                onClick={() => {
                  if (selectedRoute && !selectedRoute.canProbe) {
                    retryConnection();
                    return;
                  }
                  retestRoutes(selectedRoute ? [selectedRoute.entry.id] : undefined);
                }}
              >
                <RefreshCwIcon size={14} aria-hidden="true" />
                <span>
                  {isChecking
                    ? gt`Testing…`
                    : selectedRoute?.canProbe
                      ? gt`Retest`
                      : gt`Retry connection`}
                </span>
              </button>
              <button
                type="button"
                data-mc-button=""
                onClick={() => (isSelfHosted ? onSettings("connections") : onAddRoute(machine))}
              >
                <PlusIcon size={14} aria-hidden="true" />
                <span>{isSelfHosted ? gt`Connections` : gt`Add route`}</span>
              </button>
              {diagnosis !== null ? (
                <button type="button" data-mc-button="ghost" onClick={copyDiagnostics}>
                  <CopyIcon size={14} aria-hidden="true" />
                  <span>{gt`Copy`}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-mc-button="ghost"
                  disabled={accessDenied}
                  onClick={() => onSettings("access")}
                >
                  <ShieldCheckIcon size={14} aria-hidden="true" />
                  <span>{gt`Access`}</span>
                </button>
              )}
            </div>
            {diagnosis === null && accessDenied ? (
              <p data-mr="access-note">
                <T>Access settings need permission on this machine.</T>
              </p>
            ) : null}
          </div>

          <div data-mr="col" data-act={deckTone}>
            <div data-mr="eye">
              <ReticleTick />
              <span>{machine.connected ? gt`Connected` : machineStatus}</span>
              <span data-mr="rule" />
              {activeRoute ? (
                <RouteStateBadge tone="ok" label={activeRoute.entry.label} state="in_use" />
              ) : (
                <span data-mr="end">{machine.route}</span>
              )}
            </div>

            <div data-mr="big">
              <strong>{readoutRoute?.latencyMs ?? MISSING_METRIC}</strong>
              <span>
                {readoutRoute?.latencyMs !== null && readoutRoute !== null
                  ? isSelfHosted
                    ? gt`ms round-trip`
                    : gt`ms to ${{ host: machine.label }}`
                  : selectedRoute !== null && !selectedRoute.canProbe
                    ? gt`Checks on connect`
                    : gt`Run Retest to measure`}
              </span>
            </div>

            <div data-mr="frame">
              <div data-mr="target">
                <FolderGit2Icon size={20} aria-hidden="true" />
                <div data-mr="target-copy">
                  {primaryProject !== null ? (
                    <>
                      <strong>{primaryProject.project.title}</strong>
                      <span>
                        {primaryProject.thread?.branch
                          ? gt`${{ branch: primaryProject.thread.branch }} · runs on ${{ host: machine.label }}`
                          : gt`Runs on ${{ host: machine.label }}`}
                      </span>
                    </>
                  ) : (
                    <>
                      <strong>{machine.label}</strong>
                      <span>
                        {isSelfHosted && machines.length === 1
                          ? gt`Only this device is connected`
                          : gt`No projects yet on ${{ host: machine.label }}`}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div data-mr="actions">
              <button
                type="button"
                data-mc-button="primary"
                data-mr="go"
                onClick={primaryAction.onClick}
              >
                <span data-mr="go-label">
                  {primaryAction.icon}
                  <span>{primaryAction.label}</span>
                </span>
                <span data-mr="go-key" aria-hidden="true">
                  <CornerDownLeftIcon size={13} />
                </span>
              </button>
              <div data-mr="sub-actions">
                <button type="button" data-mc-button="ghost" onClick={() => onView("pair")}>
                  <span>{gt`Pair device`}</span>
                </button>
                <button
                  type="button"
                  data-mc-button="ghost"
                  onClick={() => onSettings("connections")}
                >
                  <span>{gt`All settings`}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
