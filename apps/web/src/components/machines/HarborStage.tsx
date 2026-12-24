import { useGT } from "gt-react";
import {
  AnchorIcon,
  BotIcon,
  CameraIcon,
  CameraOffIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  Clock3Icon,
  CpuIcon,
  FileCode2Icon,
  FolderGit2Icon,
  HistoryIcon,
  HouseIcon,
  LaptopIcon,
  LoaderIcon,
  LockIcon,
  MapPinIcon,
  MessagesSquareIcon,
  MonitorIcon,
  MoveRightIcon,
  PanelsTopLeftIcon,
  PencilLineIcon,
  PlaneTakeoffIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldCheckIcon,
  SquareTerminalIcon,
  TabletIcon,
  TimerResetIcon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import type { CSSProperties } from "react";

import chartArt from "./art/harbor-chart.svg";
import panoramaArt from "./art/harbor-panorama.svg";
import piersArt from "./art/harbor-piers.svg";
import studioLost from "./art/harbor-studio-lost.svg";
import studioOnline from "./art/harbor-studio-on.svg";
import "./HarborStage.css";
import type { HarborProps, HarborRoute } from "./HarborTypes";
import { MachineArt } from "./MachineArt";
import type { Machine, MachineArtKind } from "./types";

const CHART_WIDTH = 826;
const CHART_HEIGHT = 460;
const MAX_CHART_ROUTES = 4;

const INK = "#193732";
const SEA = "#116457";
const TERRA = "#a44223";
const IVORY = "#fbf7ec";
const MUTED_ARC = "#7f8f86";

const SHORT_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

type ChartLaneId = "south" | "bay" | "north" | "mid";

interface ChartLane {
  readonly id: ChartLaneId;
  readonly fullPath: string;
  readonly activePath?: string;
  readonly restPath?: string;
  readonly splitStart?: string;
  readonly splitEnd?: string;
  readonly breakPoint: { readonly x: number; readonly y: number };
  readonly endpoint: { readonly x: number; readonly y: number };
  readonly pillLeft: number;
  readonly pillTop: number;
}

const CHART_LANES: Readonly<Record<ChartLaneId, ChartLane>> = {
  south: {
    id: "south",
    fullPath: "M150 344L690 356",
    splitStart: "M150 344L410 352",
    splitEnd: "M450 353L690 356",
    breakPoint: { x: 430, y: 352 },
    endpoint: { x: 690, y: 356 },
    pillLeft: 330,
    pillTop: 370,
  },
  bay: {
    id: "bay",
    fullPath:
      "M118 318C160 250 226 182 300 150 380 116 470 110 540 130 620 152 680 200 708 250C722 276 726 300 724 326",
    activePath: "M118 318C160 250 226 182 300 150 380 116 470 110 540 130 620 152 680 200 708 250",
    restPath: "M708 250C722 276 726 300 724 326",
    breakPoint: { x: 448, y: 122 },
    endpoint: { x: 708, y: 252 },
    pillLeft: 262,
    pillTop: 168,
  },
  north: {
    id: "north",
    fullPath: "M96 296C108 150 230 42 420 38 610 34 730 118 748 300",
    breakPoint: { x: 420, y: 38 },
    endpoint: { x: 748, y: 300 },
    pillLeft: 438,
    pillTop: 12,
  },
  mid: {
    id: "mid",
    fullPath: "M108 308C136 205 232 98 416 90 598 82 710 162 732 312",
    breakPoint: { x: 416, y: 90 },
    endpoint: { x: 732, y: 312 },
    pillLeft: 446,
    pillTop: 74,
  },
};

const LANE_FILL_ORDER: readonly ChartLaneId[] = ["south", "bay", "north", "mid"];

interface AssignedRoute {
  readonly route: HarborRoute;
  readonly index: number;
  readonly lane: ChartLane;
}

function formatClockTime(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  return SHORT_TIME_FORMATTER.format(ms);
}

function fileBasename(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

function inferKindFromLabel(label: string, fallback: MachineArtKind): MachineArtKind {
  const lower = label.toLowerCase();
  if (/\b(ipad|tablet|iphone|android|phone|mobile)\b/.test(lower)) return "ipad";
  if (/\b(laptop|macbook|notebook|thinkpad|book)\b/.test(lower)) return "laptop";
  if (/\b(server|vps|droplet|node|rack)\b/.test(lower)) return "server";
  if (/\b(desktop|workstation|tower|pc)\b/.test(lower)) return "desktop";
  if (/\b(studio|imac|mac)\b/.test(lower)) return "studio";
  return fallback;
}

function resolveDeviceKind(
  machines: readonly Machine[],
  label: string,
  fallback: MachineArtKind,
): MachineArtKind {
  const trimmed = label.trim().toLowerCase();
  if (trimmed.length > 0) {
    const match = machines.find((entry) => entry.label.trim().toLowerCase() === trimmed);
    if (match) return match.kind;
  }
  return inferKindFromLabel(label, fallback);
}

function DeviceIcon({
  kind,
  size = 14,
}: {
  readonly kind: MachineArtKind;
  readonly size?: number;
}) {
  switch (kind) {
    case "laptop":
      return <LaptopIcon size={size} strokeWidth={1.7} aria-hidden="true" />;
    case "ipad":
      return <TabletIcon size={size} strokeWidth={1.7} aria-hidden="true" />;
    case "server":
      return <ServerIcon size={size} strokeWidth={1.7} aria-hidden="true" />;
    case "wsl":
      return <SquareTerminalIcon size={size} strokeWidth={1.7} aria-hidden="true" />;
    case "desktop":
    case "studio":
    case "ticket":
      return <MonitorIcon size={size} strokeWidth={1.7} aria-hidden="true" />;
  }
}

function matchesLaneKeyword(route: HarborRoute, laneId: ChartLaneId): boolean {
  const text = `${route.id} ${route.name}`;
  switch (laneId) {
    case "south":
      return /\b(lan|local)\b/i.test(text);
    case "bay":
      return /\b(tailscale|vpn|wireguard|overlay|direct)\b/i.test(text);
    case "north":
      return /\b(ssh|tunnel|relay)\b/i.test(text);
    case "mid":
      return false;
  }
}

function assignChartRoutes(routes: readonly HarborRoute[]): AssignedRoute[] {
  const visible = routes.slice(0, MAX_CHART_ROUTES);
  if (visible.length === 0) return [];
  if (visible.length === 1) {
    return [{ route: visible[0]!, index: 0, lane: CHART_LANES.bay }];
  }
  if (visible.length === 2) {
    const firstIsSouth = visible[0]!.tone === "failed" || matchesLaneKeyword(visible[0]!, "south");
    return [
      { route: visible[0]!, index: 0, lane: firstIsSouth ? CHART_LANES.south : CHART_LANES.bay },
      { route: visible[1]!, index: 1, lane: firstIsSouth ? CHART_LANES.bay : CHART_LANES.south },
    ];
  }

  const byLane = new Map<ChartLaneId, { route: HarborRoute; index: number }>();
  const usedIndices = new Set<number>();

  for (const laneId of ["south", "bay", "north"] as const) {
    const matchIndex = visible.findIndex(
      (route, index) => !usedIndices.has(index) && matchesLaneKeyword(route, laneId),
    );
    if (matchIndex !== -1) {
      byLane.set(laneId, { route: visible[matchIndex]!, index: matchIndex });
      usedIndices.add(matchIndex);
    }
  }

  for (const laneId of LANE_FILL_ORDER) {
    if (byLane.has(laneId)) continue;
    const nextIndex = visible.findIndex((_, index) => !usedIndices.has(index));
    if (nextIndex === -1) break;
    byLane.set(laneId, { route: visible[nextIndex]!, index: nextIndex });
    usedIndices.add(nextIndex);
  }

  return Array.from(byLane.entries()).map(([laneId, entry]) => ({
    route: entry.route,
    index: entry.index,
    lane: CHART_LANES[laneId],
  }));
}

function routeDrawRank(tone: HarborRoute["tone"], selected: boolean): number {
  if (selected) return 4;
  switch (tone) {
    case "ok":
      return 3;
    case "pending":
      return 2;
    case "failed":
      return 1;
    case "idle":
      return 0;
  }
}

function RouteArc({
  entry,
  selected,
}: {
  readonly entry: AssignedRoute;
  readonly selected: boolean;
}) {
  const { lane, route } = entry;
  const strokeWidth = selected ? 3.2 : 2.2;

  if (route.tone === "failed") {
    if (lane.splitStart && lane.splitEnd) {
      return (
        <g>
          {selected ? (
            <path
              d={lane.splitStart}
              fill="none"
              stroke={IVORY}
              strokeWidth={6}
              strokeLinecap="round"
              opacity={0.75}
            />
          ) : null}
          <path
            d={lane.splitStart}
            fill="none"
            stroke={TERRA}
            strokeWidth={selected ? 2.6 : 2}
            strokeLinecap="round"
            strokeDasharray="7 6"
          />
          <path
            d={lane.splitEnd}
            fill="none"
            stroke={TERRA}
            strokeWidth={2}
            strokeLinecap="round"
            strokeDasharray="7 6"
            opacity={0.35}
          />
          <circle
            cx={lane.breakPoint.x}
            cy={lane.breakPoint.y}
            r={12}
            fill={IVORY}
            stroke={TERRA}
            strokeWidth={1.6}
          />
          <path
            d={`M${lane.breakPoint.x - 5} ${lane.breakPoint.y - 5}l10 10M${lane.breakPoint.x + 5} ${lane.breakPoint.y - 5}l-10 10`}
            fill="none"
            stroke={TERRA}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        </g>
      );
    }

    return (
      <g>
        {selected ? (
          <path
            d={lane.fullPath}
            fill="none"
            stroke={IVORY}
            strokeWidth={5.5}
            strokeLinecap="round"
            opacity={0.7}
          />
        ) : null}
        <path
          d={lane.fullPath}
          fill="none"
          stroke={TERRA}
          strokeWidth={selected ? 2.4 : 1.9}
          strokeLinecap="round"
          strokeDasharray="7 6"
          opacity={0.75}
        />
        <circle
          cx={lane.breakPoint.x}
          cy={lane.breakPoint.y}
          r={11}
          fill={IVORY}
          stroke={TERRA}
          strokeWidth={1.6}
        />
        <path
          d={`M${lane.breakPoint.x - 4.5} ${lane.breakPoint.y - 4.5}l9 9M${lane.breakPoint.x + 4.5} ${lane.breakPoint.y - 4.5}l-9 9`}
          fill="none"
          stroke={TERRA}
          strokeWidth={1.7}
          strokeLinecap="round"
        />
      </g>
    );
  }

  if (route.tone === "pending") {
    const solidPath = lane.activePath ?? lane.fullPath;
    return (
      <g>
        {lane.restPath ? (
          <path
            d={lane.restPath}
            fill="none"
            stroke={SEA}
            strokeWidth={2.6}
            strokeLinecap="round"
            strokeDasharray="1 6"
          />
        ) : null}
        <path
          d={solidPath}
          fill="none"
          stroke={IVORY}
          strokeWidth={6}
          strokeLinecap="round"
          opacity={0.7}
        />
        <path
          d={solidPath}
          fill="none"
          stroke={SEA}
          strokeWidth={selected ? 3.2 : 2.6}
          strokeLinecap="round"
        />
        <circle
          cx={lane.endpoint.x}
          cy={lane.endpoint.y}
          r={13}
          fill="none"
          stroke={SEA}
          strokeWidth={1.4}
          opacity={0.5}
        />
        <circle
          cx={lane.endpoint.x}
          cy={lane.endpoint.y}
          r={21}
          fill="none"
          stroke={SEA}
          strokeWidth={1}
          opacity={0.25}
        />
        <circle cx={lane.endpoint.x} cy={lane.endpoint.y} r={5} fill={SEA} />
      </g>
    );
  }

  if (route.tone === "ok") {
    return (
      <g>
        <path
          d={lane.fullPath}
          fill="none"
          stroke={IVORY}
          strokeWidth={6}
          strokeLinecap="round"
          opacity={0.7}
        />
        <path
          d={lane.fullPath}
          fill="none"
          stroke={SEA}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
        />
        <circle cx={lane.endpoint.x} cy={lane.endpoint.y} r={4.5} fill={SEA} />
      </g>
    );
  }

  return (
    <g>
      {selected ? (
        <path
          d={lane.fullPath}
          fill="none"
          stroke={IVORY}
          strokeWidth={4.5}
          strokeLinecap="round"
          opacity={0.75}
        />
      ) : null}
      <path
        d={lane.fullPath}
        fill="none"
        stroke={selected ? INK : MUTED_ARC}
        strokeWidth={selected ? 1.8 : 1.3}
        strokeLinecap="round"
        strokeDasharray="2 6"
      />
    </g>
  );
}

function StepIcon({ tone }: { readonly tone: HarborRoute["tone"] }) {
  switch (tone) {
    case "failed":
      return <XIcon size={13} strokeWidth={2} aria-hidden="true" />;
    case "pending":
      return <LoaderIcon size={13} strokeWidth={2} aria-hidden="true" />;
    case "ok":
      return <CheckIcon size={13} strokeWidth={2.2} aria-hidden="true" />;
    case "idle":
      return <Clock3Icon size={13} strokeWidth={2} aria-hidden="true" />;
  }
}

function ViewerArt({ kind, online = false }: { kind: MachineArtKind; online?: boolean }) {
  return kind === "studio" ? (
    <img src={online ? studioOnline : studioLost} alt="" draggable={false} />
  ) : (
    <MachineArt kind={kind} tone="active" />
  );
}

function OfflineStage(props: HarborProps) {
  const gt = useGT();
  const viewerKind = resolveDeviceKind(props.machines, props.viewer, "studio");
  const sinceTime = formatClockTime(props.lostAtMs);
  const lastSeenTime = formatClockTime(props.lastSeenMs);
  const activeFile = props.file ?? props.evidence.lastFile;
  const activeFileName = activeFile ? fileBasename(activeFile.path) : null;

  const lede = (() => {
    if (lastSeenTime && props.canEdit) {
      return gt`${{ viewer: props.viewer }} last heard from ${{ host: props.machine.label }} at ${{ time: lastSeenTime }}. You can keep typing while we reconnect.`;
    }
    if (lastSeenTime && !props.canEdit) {
      return gt`${{ viewer: props.viewer }} last heard from ${{ host: props.machine.label }} at ${{ time: lastSeenTime }}. You can review the saved view while we reconnect.`;
    }
    if (props.canEdit) {
      return gt`${{ viewer: props.viewer }} has no confirmed contact time with ${{ host: props.machine.label }}. You can keep typing while we reconnect.`;
    }
    return gt`${{ viewer: props.viewer }} has no confirmed contact time with ${{ host: props.machine.label }}. You can review the saved view while we reconnect.`;
  })();

  const retryTagText = (() => {
    if (props.connection.retrySeconds !== null) {
      return gt`Next try in ${{ seconds: props.connection.retrySeconds }}s`;
    }
    if (props.connection.busy) {
      return gt`Reconnecting…`;
    }
    if (props.connection.canRetry) {
      return gt`Waiting to retry`;
    }
    return null;
  })();

  const activityIncludesFile =
    activeFileName !== null && props.evidence.activity.includes(activeFileName);
  const activityIncludesLine =
    activeFile !== null &&
    activeFile.line !== null &&
    props.evidence.activity.includes(String(activeFile.line));

  return (
    <section data-harbor-stage="offline">
      <img data-harbor-part="bg" src={panoramaArt} alt="" draggable={false} />

      <div data-harbor-part="copy">
        <div data-harbor-part="eyebrow" data-tone="terra">
          <UnplugIcon size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>{gt`${{ host: props.machine.label }} · unreachable`}</span>
        </div>
        <h1 data-harbor-part="heading">
          {sinceTime ? gt`Connection lost at ${{ time: sinceTime }}` : gt`Connection lost`}
        </h1>
        <p data-harbor-part="lede">{lede}</p>
        <div data-harbor-part="tags">
          <span data-harbor-part="tag">
            <PencilLineIcon size={13} strokeWidth={1.8} aria-hidden="true" />
            {props.canEdit ? gt`Draft kept on ${{ viewer: props.viewer }}` : gt`Read-only view`}
          </span>
          <span data-harbor-part="tag" data-tone="terra">
            <LockIcon size={13} strokeWidth={1.8} aria-hidden="true" />
            {gt`Changes on hold`}
          </span>
          {retryTagText ? (
            <span data-harbor-part="tag">
              <TimerResetIcon size={13} strokeWidth={1.8} aria-hidden="true" />
              {retryTagText}
            </span>
          ) : null}
        </div>
        {props.connection.error ? (
          <p data-harbor-part="inline-error" role="alert">
            <CircleAlertIcon size={14} strokeWidth={1.8} aria-hidden="true" />
            <span>{props.connection.error}</span>
          </p>
        ) : null}
      </div>

      <figure data-harbor-part="saved">
        <div data-harbor-part="saved-head">
          <HistoryIcon size={14} strokeWidth={1.8} aria-hidden="true" />
          <b>{gt`Saved view`}</b>
          <span data-harbor-part="grow" />
          <span data-harbor-part="mono" data-harbor-dim="true">
            {lastSeenTime ?? gt`No saved time`}
          </span>
        </div>
        <div data-harbor-part="saved-shot">
          {props.previewSrc ? (
            <>
              <img
                data-harbor-part="saved-img"
                src={props.previewSrc}
                alt={
                  props.previewName
                    ? gt`Saved preview of ${{ name: props.previewName }}`
                    : gt`Saved preview`
                }
                draggable={false}
              />
              <span data-harbor-part="stamp">
                <CameraIcon size={12} strokeWidth={1.8} aria-hidden="true" />
                {gt`Saved preview`}
              </span>
              {props.previewName ? (
                <span data-harbor-part="preview-pill">{props.previewName}</span>
              ) : null}
            </>
          ) : (
            <div data-harbor-part="saved-empty">
              <CameraOffIcon size={14} strokeWidth={1.7} aria-hidden="true" />
              <span>
                {props.previewName
                  ? gt`No saved preview image for ${{ name: props.previewName }}`
                  : gt`No saved preview captured`}
              </span>
            </div>
          )}
        </div>
        <dl data-harbor-part="saved-rows">
          <div data-harbor-part="saved-row">
            <dt>
              <BotIcon size={14} strokeWidth={1.7} aria-hidden="true" />
              <span>{props.evidence.agent || gt`Agent`}</span>
            </dt>
            <dd>
              {activeFile && activeFileName ? (
                props.evidence.activity ? (
                  <>
                    {props.evidence.activity}
                    {!activityIncludesFile ? (
                      <>
                        {" "}
                        · <code>{activeFileName}</code>
                      </>
                    ) : null}
                    {activeFile.line !== null && !activityIncludesLine ? (
                      <> · {activeFile.line}</>
                    ) : null}
                  </>
                ) : (
                  <>
                    <code>{activeFileName}</code>
                    {activeFile.line !== null ? <> · {activeFile.line}</> : null}
                  </>
                )
              ) : (
                props.evidence.activity ||
                (props.evidence.loaded ? gt`No saved activity` : gt`Not loaded yet`)
              )}
            </dd>
          </div>
          <div data-harbor-part="saved-row">
            <dt>
              <SquareTerminalIcon size={14} strokeWidth={1.7} aria-hidden="true" />
              <span>{gt`Last run`}</span>
            </dt>
            <dd>
              {props.evidence.command ? (
                <>
                  <code>{props.evidence.command.title}</code>
                  {props.evidence.command.status ? <> · {props.evidence.command.status}</> : null}
                </>
              ) : props.evidence.loaded ? (
                gt`No command recorded`
              ) : (
                gt`No saved command`
              )}
            </dd>
          </div>
          <div data-harbor-part="saved-row" data-tone={props.receipt ? "known" : "unknown"}>
            <dt>
              {props.receipt ? (
                <ReceiptTextIcon size={14} strokeWidth={1.7} aria-hidden="true" />
              ) : (
                <CircleHelpIcon size={14} strokeWidth={1.7} aria-hidden="true" />
              )}
              <span>{gt`Receipt`}</span>
            </dt>
            <dd>
              {props.receipt
                ? props.receipt
                : props.evidence.command
                  ? gt`Still unconfirmed`
                  : gt`No receipt evidence`}
            </dd>
          </div>
        </dl>
      </figure>

      <div data-harbor-part="landscape-row">
        <span data-harbor-part="dev" data-harbor-slot="offline-viewer">
          <ViewerArt kind={viewerKind} />
        </span>
        <span data-harbor-part="dev" data-faded="true" data-harbor-slot="offline-host">
          <MachineArt kind={props.machine.kind} tone="offline" />
        </span>
        <div data-harbor-part="plate" data-harbor-slot="offline-viewer-plate">
          <DeviceIcon kind={viewerKind} />
          <b>{props.viewer}</b>
          <span>{gt`This device`}</span>
        </div>
        <div data-harbor-part="plate" data-harbor-slot="offline-host-plate">
          <b>{props.machine.label}</b>
          {props.machine.platform ? <span>{props.machine.platform}</span> : null}
          <DeviceIcon kind={props.machine.kind} />
        </div>
        <div data-harbor-part="break-pill">
          <UnplugIcon size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>
            {lastSeenTime ? gt`Last seen ${{ time: lastSeenTime }}` : gt`Connection lost`}
          </span>
        </div>
      </div>
    </section>
  );
}

function RoutesStage(props: HarborProps) {
  const gt = useGT();
  const viewerKind = resolveDeviceKind(props.machines, props.viewer, "studio");
  const selectedId = props.connection.selected?.id ?? null;
  const assigned = assignChartRoutes(props.connection.routes);
  const orderedArcs = assigned
    .slice()
    .sort(
      (a, b) =>
        routeDrawRank(a.route.tone, a.route.id === selectedId) -
        routeDrawRank(b.route.tone, b.route.id === selectedId),
    );

  const eyebrowText = (() => {
    if (props.connection.attempt !== null && props.connection.maxAttempts !== null) {
      return gt`Reconnecting · attempt ${{ attempt: props.connection.attempt }} of ${{ max: props.connection.maxAttempts }}`;
    }
    if (props.connection.busy) {
      return gt`Checking routes`;
    }
    if (props.connection.attempt !== null) {
      return gt`Reconnecting · attempt ${{ attempt: props.connection.attempt }}`;
    }
    if (props.machine.connected) {
      return gt`Routes to ${{ host: props.machine.label }}`;
    }
    return gt`Reconnecting`;
  })();

  const lede = (() => {
    const selected = props.connection.selected;
    if (props.connection.routes.length === 0) {
      return gt`No saved routes were reported for ${{ host: props.machine.label }} from ${{ viewer: props.viewer }}.`;
    }
    if (selected?.tone === "ok" && selected.latencyMs !== null) {
      return gt`${{ route: selected.name }} replies in ${{ ms: selected.latencyMs }} ms. Select a route on the chart to inspect or switch.`;
    }
    if (selected?.tone === "pending" && selected.latencyMs !== null) {
      return gt`${{ route: selected.name }} replies in ${{ ms: selected.latencyMs }} ms and is waiting to be verified.`;
    }
    if (selected) {
      return selected.note
        ? gt`${{ route: selected.name }}: ${{ status: selected.status }}. ${{ note: selected.note }}`
        : gt`${{ route: selected.name }}: ${{ status: selected.status }}.`;
    }
    return gt`Choose an available route on the chart to reconnect to ${{ host: props.machine.label }}.`;
  })();

  return (
    <section data-harbor-stage="routes">
      <div data-harbor-part="copy">
        <div data-harbor-part="eyebrow" data-tone={props.machine.connected ? "green" : "ochre"}>
          {props.machine.connected ? (
            <CircleCheckIcon size={14} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <RefreshCwIcon size={14} strokeWidth={1.8} aria-hidden="true" />
          )}
          <span>{eyebrowText}</span>
        </div>
        <h1 data-harbor-part="heading">
          {props.machine.connected
            ? gt`Routes to ${{ host: props.machine.label }}`
            : gt`Finding a way back to ${{ host: props.machine.label }}`}
        </h1>
        <p data-harbor-part="lede">{lede}</p>

        <ol data-harbor-part="steps" aria-label={gt`Available routes`}>
          {props.connection.routes.length === 0 ? (
            <li data-harbor-part="step-item">
              <div data-harbor-part="step-empty">{gt`No routes available`}</div>
            </li>
          ) : (
            props.connection.routes.map((route) => {
              const isSelected = route.id === selectedId;
              const subtitle = route.note || (route.latencyMs !== null ? route.status : "");
              const meta =
                route.latencyMs !== null ? gt`${{ ms: route.latencyMs }} ms` : route.status;
              return (
                <li key={route.id} data-harbor-part="step-item">
                  <button
                    type="button"
                    data-harbor-part="step-btn"
                    data-tone={route.tone}
                    data-selected={isSelected ? "true" : "false"}
                    aria-pressed={isSelected}
                    onClick={() => props.connection.select(route.id)}
                  >
                    <span data-harbor-part="step-dot">
                      <StepIcon tone={route.tone} />
                    </span>
                    <span data-harbor-part="step-text">
                      <b>{route.name}</b>
                      {subtitle ? <span>{subtitle}</span> : null}
                    </span>
                    {meta ? <span data-harbor-part="step-meta">{meta}</span> : null}
                  </button>
                </li>
              );
            })
          )}
        </ol>

        {props.connection.error ? (
          <p data-harbor-part="inline-error" role="alert">
            <CircleAlertIcon size={14} strokeWidth={1.8} aria-hidden="true" />
            <span>{props.connection.error}</span>
          </p>
        ) : null}

        <div data-harbor-part="note">
          <ShieldCheckIcon size={16} strokeWidth={1.8} aria-hidden="true" />
          <p>
            <b>{gt`Receipt comes first.`}</b>{" "}
            {props.receipt ? (
              props.receipt
            ) : props.evidence.command ? (
              <>
                {gt`Once connected, ${{ viewer: props.viewer }} checks whether`}{" "}
                <code>{props.evidence.command.title}</code>{" "}
                {gt`arrived. It never sends it again on its own.`}
              </>
            ) : (
              gt`Once connected, ${{ viewer: props.viewer }} checks the host state before sending anything again.`
            )}
          </p>
        </div>
      </div>

      <div data-harbor-part="chart-wrap">
        <img data-harbor-part="chart-img" src={chartArt} alt="" draggable={false} />
        <svg
          data-harbor-part="chart-overlay"
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          aria-hidden="true"
        >
          {orderedArcs.map((entry) => (
            <RouteArc key={entry.route.id} entry={entry} selected={entry.route.id === selectedId} />
          ))}
        </svg>

        <span data-harbor-part="dev" data-harbor-slot="chart-viewer">
          <ViewerArt kind={viewerKind} />
        </span>
        <span data-harbor-part="dev" data-harbor-slot="chart-host">
          <MachineArt
            kind={props.machine.kind}
            tone={props.machine.connected ? "active" : "offline"}
          />
        </span>

        {assigned.map((entry) => {
          const isSelected = entry.route.id === selectedId;
          const detail =
            entry.route.latencyMs !== null
              ? entry.route.status
                ? gt`${{ ms: entry.route.latencyMs }} ms · ${{ status: entry.route.status }}`
                : gt`${{ ms: entry.route.latencyMs }} ms`
              : entry.route.status;
          const leftPct = (entry.lane.pillLeft / CHART_WIDTH) * 100;
          const topPct = (entry.lane.pillTop / CHART_HEIGHT) * 100;
          const pillStyle: CSSProperties = {
            left: `${leftPct}%`,
            top: `${topPct}%`,
            maxWidth: `${Math.max(24, 98 - leftPct)}%`,
          };
          return (
            <button
              key={entry.route.id}
              type="button"
              data-harbor-part="route-pill"
              data-tone={entry.route.tone}
              data-selected={isSelected ? "true" : "false"}
              aria-pressed={isSelected}
              style={pillStyle}
              onClick={() => props.connection.select(entry.route.id)}
            >
              <em>{`R${entry.index + 1}`}</em>
              <b>{entry.route.name}</b>
              {detail ? <span>{detail}</span> : null}
            </button>
          );
        })}

        <span data-harbor-part="pin" data-harbor-slot="pin-viewer">
          <b>{props.viewer}</b>
          <span>{gt`This device`}</span>
        </span>
        <span data-harbor-part="pin" data-harbor-slot="pin-host">
          <b>{props.machine.label}</b>
          {props.machine.platform ? <span>{props.machine.platform}</span> : null}
        </span>
        <span data-harbor-part="scale">{gt`Routes from ${{ viewer: props.viewer }}`}</span>
      </div>
    </section>
  );
}

function SwitchStage(props: HarborProps) {
  const gt = useGT();
  const viewerKind = resolveDeviceKind(props.machines, props.viewer, "studio");
  const destinationKind = props.destination
    ? resolveDeviceKind(props.machines, props.destination.label, "laptop")
    : "laptop";
  const handoffTime = formatClockTime(props.sinceMs);
  const routeName = props.connection.selected?.name ?? props.machine.route;
  const latencyMs =
    props.connection.activeLatencyMs ?? props.connection.selected?.latencyMs ?? null;

  const eyebrowText = (() => {
    if (!props.machine.connected) {
      return gt`Host unreachable`;
    }
    if (routeName && latencyMs !== null) {
      return gt`Back online · ${{ route: routeName }} ${{ ms: latencyMs }} ms`;
    }
    if (routeName) {
      return gt`Back online · ${{ route: routeName }}`;
    }
    return gt`Back online`;
  })();

  const trimmedDraft = props.draft.trim();
  const draftIncluded = trimmedDraft.length > 0 && props.includeDraft && props.canIncludeDraft;

  return (
    <section data-harbor-stage="switch">
      <img data-harbor-part="bg" src={piersArt} alt="" draggable={false} />

      <div data-harbor-part="copy">
        <div data-harbor-part="eyebrow" data-tone={props.machine.connected ? "green" : "terra"}>
          {props.machine.connected ? (
            <CircleCheckIcon size={14} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <UnplugIcon size={14} strokeWidth={1.8} aria-hidden="true" />
          )}
          <span>{eyebrowText}</span>
        </div>
        <h1 data-harbor-part="heading">
          {props.destination
            ? gt`Continue on ${{ destination: props.destination.label }}`
            : gt`Choose a device to continue`}
        </h1>
        <p data-harbor-part="lede">
          {props.destination
            ? gt`Open ${{ thread: props.thread.title }} on ${{ destination: props.destination.label }} with your workspace state. Choose whether to take your draft.`
            : gt`Pick a paired device to receive ${{ thread: props.thread.title }} and your selected workspace state.`}
        </p>
      </div>

      <article data-harbor-part="ticket">
        <div data-harbor-part="tk-main">
          <div data-harbor-part="tk-top">
            <span data-harbor-part="tk-kicker">{gt`Handoff · workspace state`}</span>
            {handoffTime ? (
              <span data-harbor-part="mono" data-harbor-dim="true">
                {handoffTime}
              </span>
            ) : null}
          </div>
          <h2 data-harbor-part="tk-route">
            <span>{props.viewer}</span>
            <MoveRightIcon size={18} strokeWidth={1.8} aria-hidden="true" />
            <span>{props.destination ? props.destination.label : gt`Choose device`}</span>
          </h2>
          <div data-harbor-part="tk-row">
            <MessagesSquareIcon size={15} strokeWidth={1.7} aria-hidden="true" />
            <span data-harbor-part="tk-k">{gt`Conversation`}</span>
            <span data-harbor-part="tk-v">{props.thread.title}</span>
          </div>
          <div data-harbor-part="tk-row">
            <FileCode2Icon size={15} strokeWidth={1.7} aria-hidden="true" />
            <span data-harbor-part="tk-k">{gt`Open file`}</span>
            <span data-harbor-part="tk-v">
              {props.file ? (
                <>
                  <code>{fileBasename(props.file.path)}</code>
                  {props.file.line !== null ? (
                    <> · {gt`line ${{ line: props.file.line }}`}</>
                  ) : null}
                </>
              ) : (
                <span data-harbor-part="dim">{gt`None selected`}</span>
              )}
            </span>
          </div>
          <div data-harbor-part="tk-row">
            <PanelsTopLeftIcon size={15} strokeWidth={1.7} aria-hidden="true" />
            <span data-harbor-part="tk-k">
              {props.savedPreviewOnly ? gt`Snapshot` : gt`Preview`}
            </span>
            <span data-harbor-part="tk-v">
              {props.previewName ? (
                props.previewName
              ) : props.previewTabId ? (
                gt`Open tab`
              ) : (
                <span data-harbor-part="dim">{gt`No preview open`}</span>
              )}
            </span>
          </div>
          <div data-harbor-part="tk-row">
            <PencilLineIcon size={15} strokeWidth={1.7} aria-hidden="true" />
            <span data-harbor-part="tk-k">{gt`Draft`}</span>
            <span data-harbor-part="tk-v">
              {trimmedDraft.length > 0 ? (
                <span data-harbor-part="tk-draft">{gt`“${{ draft: trimmedDraft }}”`}</span>
              ) : (
                <span data-harbor-part="dim">{gt`No draft`}</span>
              )}
            </span>
            {trimmedDraft.length > 0 ? (
              <div data-harbor-part="tk-choice">
                {draftIncluded ? (
                  <span data-harbor-part="tag" data-tone="green" data-size="small">
                    <CheckIcon size={12} strokeWidth={2.2} aria-hidden="true" />
                    {gt`Included · unsent`}
                  </span>
                ) : (
                  <span data-harbor-part="tag" data-size="small">
                    {gt`Kept on ${{ viewer: props.viewer }}`}
                  </span>
                )}
              </div>
            ) : null}
          </div>
        </div>

        <div data-harbor-part="tk-stub">
          <span data-harbor-part="tk-kicker">{gt`Stays on`}</span>
          <b data-harbor-part="tk-host">
            <DeviceIcon kind={props.machine.kind} size={15} />
            <span>{props.machine.label}</span>
          </b>
          <ul data-harbor-part="tk-list">
            <li>
              <FolderGit2Icon size={14} strokeWidth={1.7} aria-hidden="true" />
              <span>{gt`Files`}</span>
            </li>
            <li>
              <CpuIcon size={14} strokeWidth={1.7} aria-hidden="true" />
              <span>{gt`Running processes`}</span>
            </li>
            <li>
              <BotIcon size={14} strokeWidth={1.7} aria-hidden="true" />
              <span>{props.evidence.agent || gt`Agent session`}</span>
            </li>
          </ul>
          <span data-harbor-part="seal">
            <AnchorIcon size={14} strokeWidth={1.8} aria-hidden="true" />
            <span>{gt`Files stay at home`}</span>
          </span>
        </div>
      </article>

      <div data-harbor-part="landscape-row">
        <span data-harbor-part="dev" data-harbor-slot="switch-viewer">
          <ViewerArt kind={viewerKind} online />
        </span>
        <span
          data-harbor-part="dev"
          data-faded={props.destination ? undefined : "true"}
          data-harbor-slot="switch-dest"
        >
          <MachineArt kind={destinationKind} tone={props.destination ? "active" : "offline"} />
        </span>
        <div data-harbor-part="plate" data-harbor-slot="switch-viewer-plate">
          <PlaneTakeoffIcon size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>{gt`Departure`}</span>
          <b>{props.viewer}</b>
        </div>
        <div data-harbor-part="plate" data-harbor-slot="switch-dest-plate">
          <span>{gt`Arrival`}</span>
          <b>{props.destination ? props.destination.label : gt`Not chosen`}</b>
          <MapPinIcon size={14} strokeWidth={1.8} aria-hidden="true" />
        </div>
        <div data-harbor-part="plate" data-quiet="true" data-harbor-slot="switch-home-plate">
          <b>{props.machine.label}</b>
          <span>{gt`stays home`}</span>
          <HouseIcon size={14} strokeWidth={1.7} aria-hidden="true" />
        </div>
      </div>
    </section>
  );
}

export function HarborStage(props: HarborProps) {
  switch (props.screen) {
    case "offline":
      return <OfflineStage {...props} />;
    case "routes":
      return <RoutesStage {...props} />;
    case "switch":
      return <SwitchStage {...props} />;
    case "host":
    case "catchup":
      return null;
  }
}
