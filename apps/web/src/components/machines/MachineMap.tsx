import { connectionErrorText, connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { useGT, useMessages, plural, part } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  ClockIcon,
  CornerDownLeftIcon,
  FolderGit2Icon,
  GlobeIcon,
  HouseIcon,
  LaptopIcon,
  Link2Icon,
  MonitorIcon,
  PlusIcon,
  RouteIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SquareTerminalIcon,
  TabletIcon,
  TerminalIcon,
  TicketIcon,
  TriangleAlertIcon,
  UnplugIcon,
  WaypointsIcon,
  WifiIcon,
} from "lucide-react";
import { type CSSProperties, useId, useState } from "react";

import { MachineArt } from "./MachineArt";
import "./MachineMap.css";
import {
  buildGridLines,
  buildPlinth,
  cornerBracketsPath,
  displayHostLabel,
  isMachineLoopback,
  MAP_HEIGHT,
  MAP_WIDTH,
  machinePrimaryRouteKind,
  resolveArtBox,
  resolveLatestThreadForProject,
  resolveMachineArtTone,
  resolveMachineLinkKind,
  resolveMachineProjects,
  resolveMachineSlotCode,
  resolveMachineSummaryCounts,
  resolveMapWindow,
  resolveNextAction,
  roundedIsoPath,
  routePillPoint,
  routeWaypointsBetween,
  selectSlotLayout,
  SINGLE_INVITE_SLOT,
  type ArtBox,
  type MachineLinkKind,
  type MachineNextActionKind,
  type MapSlotSpec,
} from "./MachineMap.logic";
import type { Machine, MachineArtKind, MachineProps } from "./types";

const GRID_LINES = buildGridLines();

function pctX(value: number): string {
  return `${(value / MAP_WIDTH) * 100}%`;
}

function pctY(value: number): string {
  return `${(value / MAP_HEIGHT) * 100}%`;
}

function pctW(value: number): string {
  return `${(value / MAP_WIDTH) * 100}%`;
}

function pctH(value: number): string {
  return `${(value / MAP_HEIGHT) * 100}%`;
}

function HardwareIcon({
  kind,
  size = 15,
}: {
  readonly kind: MachineArtKind;
  readonly size?: number;
}) {
  switch (kind) {
    case "laptop":
      return <LaptopIcon size={size} strokeWidth={1.8} aria-hidden="true" />;
    case "server":
      return <ServerIcon size={size} strokeWidth={1.8} aria-hidden="true" />;
    case "ipad":
      return <TabletIcon size={size} strokeWidth={1.8} aria-hidden="true" />;
    case "ticket":
      return <TicketIcon size={size} strokeWidth={1.8} aria-hidden="true" />;
    case "wsl":
      return <SquareTerminalIcon size={size} strokeWidth={1.8} aria-hidden="true" />;
    case "desktop":
    case "studio":
      return <MonitorIcon size={size} strokeWidth={1.8} aria-hidden="true" />;
  }
}

function LinkStatusIcon({
  machine,
  linkKind,
  size = 13,
}: {
  readonly machine: Machine;
  readonly linkKind: MachineLinkKind;
  readonly size?: number;
}) {
  if (!machine.environment.entry.enabled) {
    return <CircleSlashIcon size={size} strokeWidth={2} aria-hidden="true" />;
  }
  if (machine.environment.connection.awaitingApproval) {
    return <ShieldCheckIcon size={size} strokeWidth={2} aria-hidden="true" />;
  }
  if (
    machine.environment.connection.phase === "error" ||
    machine.environment.connection.phase === "unsupported"
  ) {
    return <TriangleAlertIcon size={size} strokeWidth={2} aria-hidden="true" />;
  }
  if (linkKind === "ssh") {
    return <TerminalIcon size={size} strokeWidth={2} aria-hidden="true" />;
  }
  if (linkKind === "pending") {
    return <ClockIcon size={size} strokeWidth={2} aria-hidden="true" />;
  }
  if (linkKind === "ok") {
    const routeKind = machinePrimaryRouteKind(machine);
    if (routeKind === "loopback")
      return <HouseIcon size={size} strokeWidth={2} aria-hidden="true" />;
    if (routeKind === "tailnet") {
      return <WaypointsIcon size={size} strokeWidth={2} aria-hidden="true" />;
    }
    if (routeKind === "lan") return <WifiIcon size={size} strokeWidth={2} aria-hidden="true" />;
    if (routeKind === "relay" || routeKind === "public" || routeKind === "vpn") {
      return <GlobeIcon size={size} strokeWidth={2} aria-hidden="true" />;
    }
    return <CircleCheckIcon size={size} strokeWidth={2} aria-hidden="true" />;
  }
  return <UnplugIcon size={size} strokeWidth={2} aria-hidden="true" />;
}

function Eyebrow({
  label,
  end,
  accent = "accent",
}: {
  readonly label: string;
  readonly end?: string | undefined;
  readonly accent?: "accent" | "amber";
}) {
  const dotColor = accent === "amber" ? "var(--mc-amber)" : "var(--mc-accent)";
  return (
    <div data-mm="eye">
      <svg data-mm="tick" viewBox="0 0 10 10" aria-hidden="true">
        <path
          d="M1 1h3M1 1v3M9 9H6M9 9V6"
          stroke={dotColor}
          strokeWidth="1.4"
          fill="none"
          strokeLinecap="round"
        />
        <circle cx="5" cy="5" r="1.2" fill={dotColor} />
      </svg>
      <span>{label}</span>
      <span data-mm="rule" aria-hidden="true" />
      {end ? <span data-mm="eye-end">{end}</span> : null}
    </div>
  );
}

function artBoxStyle(box: ArtBox): CSSProperties {
  return {
    left: pctX(box.l),
    top: pctY(box.t),
    width: pctW(box.w),
    height: pctH(box.h),
  };
}

function slotTagStyle(slot: MapSlotSpec): CSSProperties {
  return {
    "--mm-tag-x": pctX(slot.tagX),
    "--mm-tag-y": pctY(slot.tagY),
    "--mm-tag-w": `${slot.tagWidth}px`,
  } as CSSProperties;
}

export function MachineMap({
  machines,
  primary,
  machine,
  onSelect,
  onView,
  onAddRoute,
  onSettings,
  onOpenProject,
}: MachineProps) {
  const gt = useGT();
  const resolve = useMessages();
  const tableCaptionId = useId();

  // Key pagination state by selected machine id so selecting a row brings it onto the map without an effect.
  const [manualPage, setManualPage] = useState<{
    readonly selectedId: Machine["id"];
    readonly page: number;
  } | null>(null);

  const inventory = machines.length > 0 ? machines : [machine];
  const requestedPage = manualPage && manualPage.selectedId === machine.id ? manualPage.page : null;
  const mapWindow = resolveMapWindow(inventory, primary, machine.id, requestedPage);
  const counts = resolveMachineSummaryCounts(inventory);

  const indexById = new Map<Machine["id"], number>();
  for (let i = 0; i < inventory.length; i++) {
    indexById.set(inventory[i]!.id, i);
  }

  const slots = selectSlotLayout(mapWindow.visible.length);
  const placedNodes = mapWindow.visible.map((entry, idx) => {
    const slot = slots[idx]!;
    const linkKind = resolveMachineLinkKind(entry);
    const artBox = resolveArtBox(slot, entry.kind);
    const globalIndex = indexById.get(entry.id) ?? idx;
    return {
      machine: entry,
      slot,
      linkKind,
      tone: resolveMachineArtTone(linkKind),
      artBox,
      code: resolveMachineSlotCode(globalIndex),
      isSelected: entry.id === machine.id,
    };
  });

  // Painter's order: draw back machines before front ones.
  const paintOrderNodes = [...placedNodes].toSorted((a, b) => a.slot.cy - b.slot.cy);

  const invitePlinth = mapWindow.showInviteSlot ? buildPlinth(SINGLE_INVITE_SLOT) : null;
  const inviteArtBox = mapWindow.showInviteSlot
    ? resolveArtBox(SINGLE_INVITE_SLOT, "ticket")
    : null;

  const hubNode = placedNodes[0]!;
  const routeSegments = placedNodes.slice(1).map((target, idx) => {
    const waypoints = routeWaypointsBetween(hubNode.slot, target.slot, idx);
    return {
      key: target.machine.id,
      d: roundedIsoPath(waypoints),
      kind: target.linkKind,
      pillPoint: routePillPoint(hubNode.slot, target.slot, idx),
      machine: target.machine,
    };
  });

  const inviteRouteD = mapWindow.showInviteSlot
    ? roundedIsoPath(routeWaypointsBetween(hubNode.slot, SINGLE_INVITE_SLOT, 0))
    : null;

  const selectedProjects = resolveMachineProjects(machine);
  const primaryProject = selectedProjects[0] ?? null;
  const primaryProjectThread = primaryProject
    ? resolveLatestThreadForProject(machine, primaryProject.id)
    : undefined;
  const selectedLinkKind = resolveMachineLinkKind(machine);
  const selectedTone = resolveMachineArtTone(selectedLinkKind);
  const selectedStatusTitle = machine.environment.entry.enabled
    ? connectionStatusTitle(machine.environment.connection, resolve)
    : gt`Disabled`;
  const selectedError = connectionErrorText(machine.environment.connection, resolve);
  const selectedHost = displayHostLabel(machine);
  const actionPlan = resolveNextAction(machine, inventory.length);

  const summaryParts: string[] = [
    counts.total === 1 ? gt`1 machine` : gt`${{ count: counts.total }} machines`,
  ];
  const onlineCount = counts.connected + counts.ssh;
  if (onlineCount > 0) {
    summaryParts.push(gt`${{ count: onlineCount }} connected`);
  }
  if (counts.ssh > 0) {
    summaryParts.push(gt`${{ count: counts.ssh }} SSH`);
  }
  if (counts.awaitingApproval > 0) {
    summaryParts.push(gt`${{ count: counts.awaitingApproval }} awaiting approval`);
  } else if (counts.pending > 0) {
    summaryParts.push(gt`${{ count: counts.pending }} connecting`);
  }
  if (counts.offline > 0) {
    summaryParts.push(gt`${{ count: counts.offline }} offline`);
  }
  const summaryText = summaryParts.join(" · ");

  function statusSummaryFor(entry: Machine, linkKind: MachineLinkKind): string {
    if (!entry.environment.entry.enabled) return gt`Disabled`;
    if (entry.environment.connection.awaitingApproval) return gt`Waiting for approval`;
    if (
      entry.environment.connection.phase === "error" ||
      entry.environment.connection.phase === "unsupported"
    ) {
      return connectionStatusTitle(entry.environment.connection, resolve);
    }
    if (linkKind === "ssh") {
      return entry.running > 0
        ? gt`SSH · ${{ count: entry.running }} running`
        : gt`Online over SSH`;
    }
    if (linkKind === "ok") {
      return entry.running > 0
        ? gt`Connected · ${{ count: entry.running }} running`
        : entry.route || gt`Connected`;
    }
    if (linkKind === "pending") {
      return connectionStatusTitle(entry.environment.connection, resolve);
    }
    return gt`Offline`;
  }

  function routeCellLabel(entry: Machine, linkKind: MachineLinkKind): string {
    if (!entry.environment.entry.enabled) return gt`Disabled`;
    if (entry.environment.connection.awaitingApproval) return gt`Approval`;
    if (entry.environment.connection.phase === "error") return gt`Error`;
    if (entry.environment.connection.phase === "unsupported") return gt`Unsupported`;
    if (linkKind === "ssh") return gt`SSH`;
    if (linkKind === "pending") return gt`Connecting`;
    if (linkKind === "ok") {
      return entry.route || (isMachineLoopback(entry) ? gt`This device` : gt`Connected`);
    }
    return gt`Offline`;
  }

  function pillLabelFor(entry: Machine, linkKind: MachineLinkKind): string {
    if (!entry.environment.entry.enabled) return gt`Disabled`;
    if (entry.environment.connection.awaitingApproval) return gt`Approval`;
    if (linkKind === "ssh") return gt`SSH`;
    if (linkKind === "pending") return gt`Connecting`;
    if (linkKind === "ok") return entry.route || gt`Connected`;
    return gt`No route`;
  }

  function tagSubtitleFor(entry: Machine): string {
    const bits: string[] = [];
    if (isMachineLoopback(entry)) {
      bits.push(gt`This device`);
    } else if (entry.primary) {
      bits.push(gt`Primary server`);
    }
    const projects = resolveMachineProjects(entry);
    if (projects[0]) {
      bits.push(projects[0].title);
    } else if (bits.length === 0 && entry.route) {
      bits.push(entry.route);
    }
    return bits.join(" · ");
  }

  function handleStepPage(delta: number) {
    setManualPage({
      selectedId: machine.id,
      page: mapWindow.pageIndex + delta,
    });
  }

  function runAction(kind: MachineNextActionKind) {
    switch (kind) {
      case "pair":
        onView("pair");
        break;
      case "open-project":
        if (primaryProject) {
          onOpenProject(primaryProject, primaryProjectThread);
        } else {
          onView("routes");
        }
        break;
      case "routes":
        onView("routes");
        break;
      case "settings":
        onSettings("connections");
        break;
      case "add-route":
        onAddRoute(machine);
        break;
    }
  }

  function actionLabel(kind: MachineNextActionKind, compact = false): string {
    switch (kind) {
      case "pair":
        return compact ? gt`Pair` : gt`Pair a machine`;
      case "open-project":
        if (primaryProject) {
          return compact ? primaryProject.title : gt`Open ${{ project: primaryProject.title }}`;
        }
        return gt`Open workspace`;
      case "routes":
        return compact ? gt`Routes` : gt`Check routes`;
      case "settings":
        return compact ? gt`Settings` : gt`Manage in Settings`;
      case "add-route":
        return gt`Add route`;
    }
  }

  function actionIcon(kind: MachineNextActionKind, size = 15) {
    switch (kind) {
      case "pair":
        return <Link2Icon size={size} strokeWidth={2} aria-hidden="true" />;
      case "open-project":
        return <FolderGit2Icon size={size} strokeWidth={2} aria-hidden="true" />;
      case "routes":
        return <RouteIcon size={size} strokeWidth={2} aria-hidden="true" />;
      case "settings":
        return <SettingsIcon size={size} strokeWidth={2} aria-hidden="true" />;
      case "add-route":
        return <PlusIcon size={size} strokeWidth={2} aria-hidden="true" />;
    }
  }

  const nextNote = (() => {
    if (inventory.length <= 1 && machine.environment.entry.enabled && machine.connected) {
      return gt`Pair a second machine to run agents across devices.`;
    }
    if (!machine.environment.entry.enabled) {
      return gt`This machine is disabled. Re-enable it in Connections settings.`;
    }
    if (machine.environment.connection.awaitingApproval) {
      return gt`Approve this device on the host to finish connecting.`;
    }
    if (
      machine.environment.connection.phase === "error" ||
      machine.environment.connection.phase === "unsupported"
    ) {
      return gt`Check routes or Connections settings to restore this connection.`;
    }
    if (machine.connected && primaryProject) {
      return gt`Open ${{ project: primaryProject.title }} or inspect routes and access for this machine.`;
    }
    if (machine.connected) {
      return gt`Add an alternate route or pair another machine whenever you are ready.`;
    }
    return gt`Check routes or add an SSH path to reach ${{ machine: machine.label }}.`;
  })();

  const inspectorEyebrow = machine.environment.connection.awaitingApproval
    ? gt`Approval`
    : !machine.environment.entry.enabled
      ? gt`Disabled`
      : machine.environment.connection.phase === "error" ||
          machine.environment.connection.phase === "unsupported"
        ? gt`Connection`
        : gt`Selected`;

  const inspectorEnd = machine.primary ? gt`Primary server` : machine.platform || undefined;

  const colMachineLabel = gt`Machine`;
  const colSystemLabel = gt`System`;
  const colRouteLabel = gt`Route`;
  const colWorkspaceLabel = gt`Workspace`;
  const colRunsLabel = gt`Runs`;

  const tableEyebrowEnd = primary
    ? gt`Primary: ${{ name: primary.label }}`
    : gt`${{ count: inventory.length }} saved`;

  const heroSub = selectedError
    ? selectedError
    : machine.connected
      ? [
          machine.route || selectedStatusTitle,
          machine.running > 0 ? gt`${{ count: machine.running }} running` : gt`Idle`,
        ].join(" · ")
      : selectedStatusTitle;

  const pairSlotEtch = gt`OPEN SLOT · PAIR`;
  const singlePrimaryFirst = actionPlan.primary === "pair" && inventory.length <= 1;

  return (
    <>
      <section data-mc-stage="" data-mm-view="map-stage" aria-label={gt`Network map`}>
        <div data-mm="stage-head">
          <div data-mm="over">
            <p data-mm="over-eyebrow">{gt`Network map`}</p>
            <p data-mm="over-meta">{summaryText}</p>
          </div>
          <button
            type="button"
            data-mc-button=""
            data-mm="stage-add"
            onClick={() => onView("pair")}
          >
            <PlusIcon size={14} strokeWidth={2.2} aria-hidden="true" />
            <span>{gt`Add machine`}</span>
          </button>
        </div>

        <div data-mm="canvas-shell">
          <div data-mm="canvas">
            <div data-mm="diagram-frame">
              <svg data-mm-svg="grid" viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} aria-hidden="true">
                {GRID_LINES.map((line) => (
                  <path key={line.d} d={line.d} data-mm-grid={line.major ? "major" : "minor"} />
                ))}
              </svg>

              {/* Cables, invite pad, node anchors, and selection corner brackets */}
              <svg data-mm-svg="back" viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} aria-hidden="true">
                {inviteRouteD ? (
                  <g data-mm-cable="pending">
                    <path d={inviteRouteD} data-mm="cable-base" />
                    <path d={inviteRouteD} data-mm="cable-core" />
                  </g>
                ) : null}

                {routeSegments.map((segment) => (
                  <g key={segment.key} data-mm-cable={segment.kind}>
                    <path d={segment.d} data-mm="cable-base" />
                    {segment.kind === "ok" || segment.kind === "ssh" ? (
                      <path d={segment.d} data-mm="cable-glow" />
                    ) : null}
                    <path d={segment.d} data-mm="cable-core" />
                    {segment.kind === "ok" || segment.kind === "ssh" ? (
                      <path d={segment.d} data-mm="cable-stripe" />
                    ) : null}
                  </g>
                ))}

                {invitePlinth ? (
                  <g data-mm="invite-pad">
                    <path d={invitePlinth.left} data-mm="plinth-left" />
                    <path d={invitePlinth.right} data-mm="plinth-right" />
                    <path d={invitePlinth.top} data-mm="plinth-top" />
                    <path d={invitePlinth.topRim} data-mm="plinth-rim" />
                    <g transform={invitePlinth.etchTransform}>
                      <text
                        x={2}
                        y={invitePlinth.etchHeight * 0.78}
                        data-mm="plinth-etch"
                        fontSize={invitePlinth.etchFontSize}
                        letterSpacing={invitePlinth.etchLetterSpacing}
                      >
                        {pairSlotEtch}
                      </text>
                    </g>
                  </g>
                ) : null}

                {paintOrderNodes.map((node) => (
                  <circle
                    key={`anchor-${node.machine.id}`}
                    cx={node.slot.cx}
                    cy={node.slot.cy}
                    r={4}
                    data-mm="node-anchor"
                    data-mm-anchor={node.linkKind}
                  />
                ))}

                {placedNodes
                  .filter((node) => node.isSelected)
                  .map((node) => (
                    <path
                      key={`brackets-${node.machine.id}`}
                      d={cornerBracketsPath(node.artBox, 10, 16)}
                      data-mm-brackets={node.linkKind}
                    />
                  ))}
              </svg>

              {/* Hardware artwork in painter's order */}
              {inviteArtBox ? (
                <div
                  data-mm="hw"
                  style={artBoxStyle(inviteArtBox)}
                  aria-hidden="true"
                  onClick={() => onView("pair")}
                >
                  <MachineArt kind="ticket" tone="invite" />
                </div>
              ) : null}

              {paintOrderNodes.map((node) => (
                <div
                  key={`hw-${node.machine.id}`}
                  data-mm="hw"
                  style={artBoxStyle(node.artBox)}
                  aria-hidden="true"
                  onClick={() => onSelect(node.machine.id)}
                >
                  <MachineArt kind={node.machine.kind} tone={node.tone} />
                </div>
              ))}

              {/* Lead lines linking tag cards to machine plinth edges */}
              <svg
                data-mm-svg="leads"
                viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
                aria-hidden="true"
              >
                {mapWindow.showInviteSlot ? (
                  <g data-mm-lead="pending">
                    <path
                      d={`M${SINGLE_INVITE_SLOT.leadFrom.x} ${SINGLE_INVITE_SLOT.leadFrom.y} L${SINGLE_INVITE_SLOT.leadTo.x} ${SINGLE_INVITE_SLOT.leadTo.y}`}
                      data-mm="lead-line"
                      strokeDasharray="4 3"
                    />
                    <circle
                      cx={SINGLE_INVITE_SLOT.leadTo.x}
                      cy={SINGLE_INVITE_SLOT.leadTo.y}
                      r={2.8}
                      data-mm="lead-dot"
                    />
                  </g>
                ) : null}
                {placedNodes.map((node) => (
                  <g key={`lead-${node.machine.id}`} data-mm-lead={node.linkKind}>
                    <path
                      d={`M${node.slot.leadFrom.x} ${node.slot.leadFrom.y} L${node.slot.leadTo.x} ${node.slot.leadTo.y}`}
                      data-mm="lead-line"
                    />
                    <circle
                      cx={node.slot.leadTo.x}
                      cy={node.slot.leadTo.y}
                      r={2.8}
                      data-mm="lead-dot"
                    />
                  </g>
                ))}
              </svg>

              {/* Mobile compact index pins over hardware */}
              {mapWindow.showInviteSlot ? (
                <span
                  data-mm-pin="invite"
                  style={{
                    left: pctX(SINGLE_INVITE_SLOT.cx),
                    top: pctY(SINGLE_INVITE_SLOT.cy - 28),
                  }}
                  aria-hidden="true"
                >
                  +
                </span>
              ) : null}
              {placedNodes.map((node) => (
                <span
                  key={`pin-${node.machine.id}`}
                  data-mm-pin={node.isSelected ? "sel" : ""}
                  style={{
                    left: pctX(node.slot.cx),
                    top: pctY(node.artBox.t - 4),
                  }}
                  aria-hidden="true"
                >
                  {node.code}
                </span>
              ))}

              {/* Route pills on desktop */}
              {mapWindow.showInviteSlot && SINGLE_INVITE_SLOT.pillAnchor ? (
                <div
                  data-mm="pill-at"
                  style={{
                    left: pctX(SINGLE_INVITE_SLOT.pillAnchor.x),
                    top: pctY(SINGLE_INVITE_SLOT.pillAnchor.y),
                  }}
                >
                  <button type="button" data-mm-pill="pending" onClick={() => onView("pair")}>
                    <Link2Icon size={12} strokeWidth={2} aria-hidden="true" />
                    <span>{gt`Pair machine`}</span>
                  </button>
                </div>
              ) : null}

              {routeSegments.map((segment) => (
                <div
                  key={`pill-${segment.key}`}
                  data-mm="pill-at"
                  style={{
                    left: pctX(segment.pillPoint.x),
                    top: pctY(segment.pillPoint.y),
                  }}
                >
                  <span data-mm-pill={segment.kind}>
                    <LinkStatusIcon machine={segment.machine} linkKind={segment.kind} size={12} />
                    <span>{pillLabelFor(segment.machine, segment.kind)}</span>
                  </span>
                </div>
              ))}
            </div>

            {/* Single set of accessible tag cards: floating on desktop, responsive grid below diagram under 900px */}
            <div data-mm="tags">
              {placedNodes.map((node) => {
                const sub = tagSubtitleFor(node.machine);
                const codeParts = [node.code];
                if (node.machine.platform) codeParts.push(node.machine.platform);
                if (isMachineLoopback(node.machine)) codeParts.push(gt`Local`);
                return (
                  <button
                    key={node.machine.id}
                    type="button"
                    data-mm-tag={node.linkKind}
                    data-selected={node.isSelected ? "true" : "false"}
                    style={slotTagStyle(node.slot)}
                    aria-pressed={node.isSelected}
                    onClick={() => onSelect(node.machine.id)}
                  >
                    <span data-mm="tag-code">{codeParts.join(" · ")}</span>
                    <span data-mm="tag-title">
                      <HardwareIcon kind={node.machine.kind} size={15} />
                      <span data-mm="tag-name">{node.machine.label}</span>
                    </span>
                    {sub ? <span data-mm="tag-sub">{sub}</span> : null}
                    <span data-mm="tag-status" data-mm-tone={node.linkKind}>
                      <LinkStatusIcon machine={node.machine} linkKind={node.linkKind} size={12} />
                      <span>{statusSummaryFor(node.machine, node.linkKind)}</span>
                    </span>
                  </button>
                );
              })}

              {mapWindow.showInviteSlot ? (
                <button
                  type="button"
                  data-mm-tag="invite"
                  style={slotTagStyle(SINGLE_INVITE_SLOT)}
                  onClick={() => onView("pair")}
                >
                  <span data-mm="tag-code">{gt`Open slot · Add device`}</span>
                  <span data-mm="tag-title">
                    <Link2Icon size={15} strokeWidth={2} aria-hidden="true" />
                    <span data-mm="tag-name">{gt`Connect another machine`}</span>
                  </span>
                  <span data-mm="tag-sub">{gt`Pair a laptop, desktop, or server`}</span>
                  <span data-mm="tag-status" data-mm-tone="pending">
                    <PlusIcon size={12} strokeWidth={2.2} aria-hidden="true" />
                    <span>{gt`Open pairing setup`}</span>
                  </span>
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <div data-mm="stage-foot">
          {mapWindow.totalPages > 1 ? (
            <div data-mm="pager" role="group" aria-label={gt`Focused machines on map`}>
              <span data-mm="pager-label">
                {gt`${{ shown: mapWindow.visible.length }} of ${{ total: inventory.length }} on map`}
              </span>
              <button
                type="button"
                data-mm="pager-btn"
                aria-label={gt`Previous machines`}
                onClick={() => handleStepPage(-1)}
              >
                <ChevronLeftIcon size={14} strokeWidth={2} aria-hidden="true" />
              </button>
              <span data-mm="pager-label">
                {gt`${{ page: mapWindow.pageIndex + 1 }}/${{ pages: mapWindow.totalPages }}`}
              </span>
              <button
                type="button"
                data-mm="pager-btn"
                aria-label={gt`Next machines`}
                onClick={() => handleStepPage(1)}
              >
                <ChevronRightIcon size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <span />
          )}

          <div data-mm="legend" aria-label={gt`Connection legend`}>
            <span data-mm="legend-item">
              <i data-mm-legend-line="ok" aria-hidden="true" />
              <span>{gt`Connected`}</span>
            </span>
            <span data-mm="legend-item">
              <i data-mm-legend-line="ssh" aria-hidden="true" />
              <span>{gt`SSH`}</span>
            </span>
            <span data-mm="legend-item">
              <i data-mm-legend-line="pending" aria-hidden="true" />
              <span>
                {mapWindow.showInviteSlot
                  ? gt`Add machine`
                  : counts.awaitingApproval > 0
                    ? gt`Approval`
                    : gt`Connecting`}
              </span>
            </span>
            <span data-mm="legend-item">
              <i data-mm-legend-line="off" aria-hidden="true" />
              <span>{gt`Offline`}</span>
            </span>
          </div>
        </div>
      </section>

      <section data-mc-deck="" data-mm-view="map-deck" aria-label={gt`Machines details`}>
        {/* Zone 1: Live machines inventory table */}
        <div data-mm-col="table">
          <Eyebrow label={gt`Machines`} end={tableEyebrowEnd} />
          <div data-mm="table-wrap" tabIndex={0} role="region" aria-labelledby={tableCaptionId}>
            <table data-mm="table">
              <caption id={tableCaptionId} data-mm="sr-only">
                {gt`Machines in your workspace`}
              </caption>
              <thead>
                <tr>
                  <th scope="col" data-mm-th="machine">
                    {colMachineLabel}
                  </th>
                  <th scope="col" data-mm-th="system">
                    {colSystemLabel}
                  </th>
                  <th scope="col" data-mm-th="route">
                    {colRouteLabel}
                  </th>
                  <th scope="col" data-mm-th="workspace">
                    {colWorkspaceLabel}
                  </th>
                  <th scope="col" data-mm-th="runs">
                    {colRunsLabel}
                  </th>
                </tr>
              </thead>
              <tbody>
                {inventory.map((entry) => {
                  const linkKind = resolveMachineLinkKind(entry);
                  const isSelected = entry.id === machine.id;
                  const projects = resolveMachineProjects(entry);
                  const topProject = projects[0] ?? null;
                  const rowState = isSelected
                    ? linkKind === "pending"
                      ? "selected-pending"
                      : "selected"
                    : linkKind === "off"
                      ? "muted"
                      : "";

                  const badgeText = isMachineLoopback(entry)
                    ? gt`This device`
                    : entry.primary
                      ? gt`Primary`
                      : !entry.environment.entry.enabled
                        ? gt`Disabled`
                        : null;

                  return (
                    <tr key={entry.id} data-mm-row={rowState} onClick={() => onSelect(entry.id)}>
                      <th scope="row">
                        <button
                          type="button"
                          data-mm="row-btn"
                          aria-pressed={isSelected}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelect(entry.id);
                          }}
                        >
                          <HardwareIcon kind={entry.kind} size={15} />
                          <span data-mm="row-name">
                            <strong>{entry.label}</strong>
                            {badgeText ? <small>{badgeText}</small> : null}
                          </span>
                        </button>
                      </th>
                      <td data-label={colSystemLabel}>
                        {entry.platform || <span data-mm="dim">-</span>}
                      </td>
                      <td data-label={colRouteLabel}>
                        <span data-mm="cell-status" data-mm-tone={linkKind}>
                          <LinkStatusIcon machine={entry} linkKind={linkKind} size={13} />
                          <span>{routeCellLabel(entry, linkKind)}</span>
                        </span>
                      </td>
                      <td data-label={colWorkspaceLabel}>
                        {topProject ? topProject.title : <span data-mm="dim">-</span>}
                      </td>
                      <td data-label={colRunsLabel} data-mm="runs">
                        {entry.connected ? entry.running : <span data-mm="dim">-</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {inventory.length <= 1 ? (
            <button type="button" data-mm="invite-row" onClick={() => onView("pair")}>
              <span data-mm="invite-row-lead">
                <Link2Icon size={14} strokeWidth={2} aria-hidden="true" />
                <span>{gt`Connect another machine`}</span>
              </span>
              <span data-mm="dim">{gt`Pair`}</span>
            </button>
          ) : null}
        </div>

        {/* Zone 2: Selected machine hero & 3-row readout */}
        <div data-mm-col="inspector">
          <Eyebrow
            label={inspectorEyebrow}
            end={inspectorEnd}
            accent={selectedLinkKind === "pending" ? "amber" : "accent"}
          />
          <div data-mm="hero">
            <div data-mm="hero-thumb" data-mm-thumb={selectedLinkKind}>
              <MachineArt kind={machine.kind} tone={selectedTone} />
            </div>
            <div data-mm="hero-copy">
              <h2 data-mm="hero-title">{machine.label}</h2>
              <p data-mm="hero-sub">{heroSub}</p>
            </div>
          </div>

          <dl data-mm="read">
            <dt>{gt`Route`}</dt>
            <dd>
              <LinkStatusIcon machine={machine} linkKind={selectedLinkKind} size={13} />
              <span data-mm="read-text">{machine.route || selectedStatusTitle}</span>
              {selectedHost ? <span data-mm="read-mono">{selectedHost}</span> : null}
            </dd>
            <dt>{gt`Project`}</dt>
            <dd>
              {primaryProject ? (
                <>
                  <button
                    type="button"
                    data-mm="proj-link"
                    onClick={() => onOpenProject(primaryProject, primaryProjectThread)}
                  >
                    <FolderGit2Icon size={13} strokeWidth={2} aria-hidden="true" />
                    <span>{primaryProject.title}</span>
                  </button>
                  {selectedProjects.length > 1 ? (
                    <select
                      data-mm="proj-link"
                      aria-label={gt`Open another project`}
                      value=""
                      onChange={(event) => {
                        const project = selectedProjects.find(
                          (item) => item.id === event.currentTarget.value,
                        );
                        if (project)
                          onOpenProject(
                            project,
                            resolveLatestThreadForProject(machine, project.id),
                          );
                      }}
                    >
                      <option value="" disabled>
                        {gt`+${{ count: selectedProjects.length - 1 }}`}
                      </option>
                      {selectedProjects.slice(1).map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.title}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </>
              ) : (
                <span data-mm="dim">{gt`No projects yet`}</span>
              )}
            </dd>
            <dt>{gt`Activity`}</dt>
            <dd>
              <span data-mm="read-text">
                {machine.connected
                  ? gt`${{ runs: machine.running }} running · ${plural(
                      { threads: machine.threads.length },
                      {
                        one: part`${{ threads: machine.threads.length }} thread`,
                        other: part`${{ threads: machine.threads.length }} threads`,
                      },
                    )}`
                  : machine.environment.connection.awaitingApproval
                    ? gt`Approval required on host`
                    : selectedStatusTitle}
              </span>
            </dd>
          </dl>
        </div>

        {/* Zone 3: Contextual Next actions with guaranteed add/pair affordance */}
        <div data-mm-col="action">
          <Eyebrow
            label={gt`Next`}
            accent={selectedLinkKind === "pending" || singlePrimaryFirst ? "amber" : "accent"}
          />
          <p data-mm="next-note" data-mm-tone={selectedLinkKind === "pending" ? "pending" : "ok"}>
            <ShieldCheckIcon size={15} strokeWidth={1.9} aria-hidden="true" />
            <span>{nextNote}</span>
          </p>

          <div data-mm="actions">
            <button
              type="button"
              data-mc-button="primary"
              data-mm="go"
              onClick={() => runAction(actionPlan.primary)}
            >
              {actionIcon(actionPlan.primary, 16)}
              <span data-mm="go-label">{actionLabel(actionPlan.primary)}</span>
              <span data-mm="go-key" aria-hidden="true">
                <CornerDownLeftIcon size={12} strokeWidth={2.2} />
              </span>
            </button>

            <div data-mm="secondary-row">
              {actionPlan.secondary.map((kind, idx) => (
                <button
                  key={kind}
                  type="button"
                  data-mc-button={idx === 1 ? "ghost" : ""}
                  onClick={() => runAction(kind)}
                >
                  {actionIcon(kind, 13)}
                  <span>{actionLabel(kind, true)}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
