import {
  connectionRouteKind,
  connectionRoutes,
  type ConnectionRouteKind,
} from "@t3tools/client-runtime/connection";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";

import type { Machine, MachineArtKind } from "./types";

export const MAP_WIDTH = 1234;
export const MAP_HEIGHT = 500;
const MAP_WINDOW_FLANKS = 3;

const GRID_CX = 600;
const GRID_CY = 52;
const GRID_U = 10;
const C30 = Math.sqrt(3) / 2;

export type MachineLinkKind = "ok" | "ssh" | "pending" | "off";
export type MachineArtTone = "active" | "invite" | "offline" | "ssh";
export type MachineNextActionKind = "pair" | "open-project" | "routes" | "settings" | "add-route";

export interface IsoPoint {
  readonly x: number;
  readonly y: number;
}

export interface PlinthBox {
  readonly left: string;
  readonly right: string;
  readonly top: string;
  readonly topRim: string;
  readonly cornerRim: string;
  readonly etchTransform: string;
  readonly etchHeight: number;
  readonly etchFontSize: number;
  readonly etchLetterSpacing: number;
  readonly bb: {
    readonly l: number;
    readonly r: number;
    readonly t: number;
    readonly b: number;
  };
}

export interface MapSlotSpec {
  readonly key: string;
  readonly cx: number;
  readonly cy: number;
  readonly pw: number;
  readonly pd: number;
  readonly ph: number;
  readonly pk: number;
  readonly artW: number;
  readonly artH: number;
  readonly artLift: number;
  readonly tagX: number;
  readonly tagY: number;
  readonly tagWidth: number;
  readonly leadFrom: IsoPoint;
  readonly leadTo: IsoPoint;
  readonly pillAnchor?: IsoPoint;
  readonly isHub?: boolean;
}

export interface MapWindow {
  readonly anchor: Machine;
  readonly visible: readonly Machine[];
  readonly totalPages: number;
  readonly pageIndex: number;
  readonly hiddenCount: number;
  readonly showInviteSlot: boolean;
}

export interface MachineSummaryCounts {
  readonly total: number;
  readonly connected: number;
  readonly ssh: number;
  readonly pending: number;
  readonly offline: number;
  readonly disabled: number;
  readonly awaitingApproval: number;
}

export interface NextActionPlan {
  readonly primary: MachineNextActionKind;
  readonly secondary: readonly MachineNextActionKind[];
}

const r = (value: number) => Math.round(value * 10) / 10;
const r3 = (value: number) => Math.round(value * 1000) / 1000;

function isoProject(cx: number, cy: number, u: number) {
  return (gx: number, gy: number, gz = 0): IsoPoint => ({
    x: cx + (gx - gy) * C30 * u,
    y: cy + ((gx + gy) / 2 - gz) * u,
  });
}

function isoUnproject(cx: number, cy: number, u: number) {
  return (sx: number, sy: number): readonly [number, number] => {
    const a = (sx - cx) / (C30 * u);
    const b = (2 * (sy - cy)) / u;
    return [(a + b) / 2, (b - a) / 2];
  };
}

const stageProject = isoProject(GRID_CX, GRID_CY, GRID_U);
const stageUnproject = isoUnproject(GRID_CX, GRID_CY, GRID_U);

function pts(points: readonly IsoPoint[]): string {
  return points.map((p) => `${r(p.x)} ${r(p.y)}`).join(" L");
}

function affineMatrix(
  project: (x: number, y: number, z?: number) => IsoPoint,
  origin: readonly [number, number, number],
  du: readonly [number, number, number],
  dv: readonly [number, number, number],
): string {
  const a = project(origin[0], origin[1], origin[2]);
  const b = project(origin[0] + du[0], origin[1] + du[1], origin[2] + du[2]);
  const c = project(origin[0] + dv[0], origin[1] + dv[1], origin[2] + dv[2]);
  return `matrix(${r3(b.x - a.x)} ${r3(b.y - a.y)} ${r3(c.x - a.x)} ${r3(c.y - a.y)} ${r(a.x)} ${r(a.y)})`;
}

export function buildPlinth(slot: MapSlotSpec): PlinthBox {
  const ox = slot.cx - (slot.pw / 2 - slot.pd / 2) * C30 * slot.pk;
  const oy = slot.cy - ((slot.pw / 2 + slot.pd / 2) / 2) * slot.pk;
  const P = isoProject(ox, oy, slot.pk);
  const ph = slot.ph;

  const t0 = P(0, 0, 0);
  const t1 = P(slot.pw, 0, 0);
  const t2 = P(slot.pw, slot.pd, 0);
  const t3 = P(0, slot.pd, 0);
  const b1 = P(slot.pw, 0, -ph);
  const b2 = P(slot.pw, slot.pd, -ph);
  const b3 = P(0, slot.pd, -ph);

  const artTop = slot.cy + slot.artLift - slot.artH;
  const xs = [t0.x, t1.x, t2.x, t3.x, slot.cx - slot.artW / 2, slot.cx + slot.artW / 2];
  const ys = [t0.y, t1.y, b2.y, b3.y, artTop];

  return {
    left: `M${pts([b3, b2, t2, t3])}Z`,
    right: `M${pts([b1, b2, t2, t1])}Z`,
    top: `M${pts([t0, t1, t2, t3])}Z`,
    topRim: `M${pts([t3, t2, t1])}`,
    cornerRim: `M${pts([b2, t2])}`,
    etchTransform: affineMatrix(P, [0, slot.pd, 0], [1, 0, 0], [0, 0, -1]),
    etchHeight: ph,
    etchFontSize: r3(7.4 / slot.pk),
    etchLetterSpacing: r3(1.1 / slot.pk),
    bb: {
      l: r(Math.min(...xs)),
      r: r(Math.max(...xs)),
      t: r(Math.min(...ys)),
      b: r(Math.max(...ys)),
    },
  };
}

export function buildGridLines(g0 = -24, g1 = 66, h0 = -8, h1 = 72, step = 4) {
  const lines: Array<{ readonly d: string; readonly major: boolean }> = [];
  for (let gx = g0; gx <= g1; gx += step) {
    lines.push({
      d: `M${pts([stageProject(gx, h0), stageProject(gx, h1)])}`,
      major: gx % 20 === 0,
    });
  }
  for (let gy = h0; gy <= h1; gy += step) {
    lines.push({
      d: `M${pts([stageProject(g0, gy), stageProject(g1, gy)])}`,
      major: gy % 20 === 0,
    });
  }
  return lines;
}

export function roundedIsoPath(waypoints: readonly (readonly [number, number])[]): string {
  if (waypoints.length === 0) return "";
  const projected = waypoints.map(([gx, gy]) => stageProject(gx, gy));
  if (projected.length === 1) {
    return `M${r(projected[0]!.x)} ${r(projected[0]!.y)}`;
  }
  let d = `M${r(projected[0]!.x)} ${r(projected[0]!.y)}`;
  for (let k = 1; k < projected.length - 1; k++) {
    const a = projected[k - 1]!;
    const b = projected[k]!;
    const c = projected[k + 1]!;
    const la = Math.hypot(b.x - a.x, b.y - a.y);
    const lc = Math.hypot(c.x - b.x, c.y - b.y);
    if (la === 0 || lc === 0) {
      d += ` L${r(b.x)} ${r(b.y)}`;
      continue;
    }
    const q = Math.min(16, la / 2, lc / 2);
    const p1x = b.x - ((b.x - a.x) / la) * q;
    const p1y = b.y - ((b.y - a.y) / la) * q;
    const p2x = b.x + ((c.x - b.x) / lc) * q;
    const p2y = b.y + ((c.y - b.y) / lc) * q;
    d += ` L${r(p1x)} ${r(p1y)} Q${r(b.x)} ${r(b.y)} ${r(p2x)} ${r(p2y)}`;
  }
  const last = projected.at(-1)!;
  return `${d} L${r(last.x)} ${r(last.y)}`;
}

export function cornerBracketsPath(
  bb: { readonly l: number; readonly r: number; readonly t: number; readonly b: number },
  pad = 10,
  length = 16,
): string {
  const l = bb.l - pad;
  const rr = bb.r + pad;
  const t = bb.t - pad;
  const b = bb.b + pad;
  return [
    `M${r(l)} ${r(t + length)}V${r(t)}H${r(l + length)}`,
    `M${r(rr - length)} ${r(t)}H${r(rr)}V${r(t + length)}`,
    `M${r(rr)} ${r(b - length)}V${r(b)}H${r(rr - length)}`,
    `M${r(l + length)} ${r(b)}H${r(l)}V${r(b - length)}`,
  ].join("");
}

export function routeWaypointsBetween(from: MapSlotSpec, to: MapSlotSpec, index: number) {
  const a = stageUnproject(from.cx, from.cy);
  const b = stageUnproject(to.cx, to.cy);
  if (from.key === "single-hub" || from.key === "pair-hub") {
    return [a, [a[0] + 4, b[1] + 16] as const, b] as const;
  }
  if (index === 0) {
    return [[a[0] + 2, a[1] - 2] as const, [a[0] + 2, b[1]] as const, b] as const;
  }
  if (index === 1) {
    return [[a[0], a[1] + 2.5] as const, [b[0], a[1] + 2.5] as const, b] as const;
  }
  return [a, [b[0], a[1]] as const, b] as const;
}

export function routePillPoint(from: MapSlotSpec, to: MapSlotSpec, index: number): IsoPoint {
  if (to.pillAnchor) return to.pillAnchor;
  const waypoints = routeWaypointsBetween(from, to, index);
  const mid = waypoints[1] ?? waypoints[0];
  return stageProject(mid[0], mid[1]);
}

const SINGLE_HUB_SLOT: MapSlotSpec = {
  key: "single-hub",
  cx: 382,
  cy: 344,
  pw: 48,
  pd: 32,
  ph: 2.3,
  pk: 3.1,
  artW: 248,
  artH: 232,
  artLift: 64,
  tagX: 68,
  tagY: 96,
  tagWidth: 214,
  leadFrom: { x: 282, y: 162 },
  leadTo: { x: 332, y: 274 },
  isHub: true,
};

export const SINGLE_INVITE_SLOT: MapSlotSpec = {
  key: "single-invite",
  cx: 940,
  cy: 266,
  pw: 52,
  pd: 30,
  ph: 2.0,
  pk: 2.85,
  artW: 162,
  artH: 102,
  artLift: 16,
  tagX: 562,
  tagY: 82,
  tagWidth: 228,
  leadFrom: { x: 790, y: 138 },
  leadTo: { x: 874, y: 224 },
  pillAnchor: { x: 652, y: 246 },
};

const PAIR_SLOTS: readonly MapSlotSpec[] = [
  {
    key: "pair-hub",
    cx: 378,
    cy: 346,
    pw: 44,
    pd: 30,
    ph: 2.2,
    pk: 3.1,
    artW: 232,
    artH: 220,
    artLift: 64,
    tagX: 524,
    tagY: 336,
    tagWidth: 204,
    leadFrom: { x: 524, y: 376 },
    leadTo: { x: 468, y: 356 },
    isHub: true,
  },
  {
    key: "pair-peer",
    cx: 932,
    cy: 256,
    pw: 54,
    pd: 28,
    ph: 2.1,
    pk: 2.8,
    artW: 260,
    artH: 236,
    artLift: 58,
    tagX: 566,
    tagY: 76,
    tagWidth: 214,
    leadFrom: { x: 780, y: 128 },
    leadTo: { x: 862, y: 202 },
    pillAnchor: { x: 629, y: 241 },
  },
];

const QUAD_SLOTS: readonly MapSlotSpec[] = [
  {
    key: "quad-hub",
    cx: 626,
    cy: 386,
    pw: 42,
    pd: 28,
    ph: 2.2,
    pk: 3.05,
    artW: 216,
    artH: 210,
    artLift: 64,
    tagX: 758,
    tagY: 326,
    tagWidth: 202,
    leadFrom: { x: 758, y: 368 },
    leadTo: { x: 700, y: 352 },
    isHub: true,
  },
  {
    key: "quad-tr",
    cx: 984,
    cy: 252,
    pw: 54,
    pd: 28,
    ph: 2.1,
    pk: 2.75,
    artW: 258,
    artH: 234,
    artLift: 58,
    tagX: 608,
    tagY: 66,
    tagWidth: 214,
    leadFrom: { x: 822, y: 118 },
    leadTo: { x: 904, y: 194 },
    pillAnchor: { x: 804, y: 294 },
  },
  {
    key: "quad-bl",
    cx: 178,
    cy: 392,
    pw: 42,
    pd: 30,
    ph: 2.1,
    pk: 2.75,
    artW: 204,
    artH: 184,
    artLift: 60,
    tagX: 294,
    tagY: 352,
    tagWidth: 192,
    leadFrom: { x: 294, y: 390 },
    leadTo: { x: 242, y: 364 },
    pillAnchor: { x: 472, y: 314 },
  },
  {
    key: "quad-tl",
    cx: 198,
    cy: 194,
    pw: 48,
    pd: 26,
    ph: 2.0,
    pk: 2.55,
    artW: 208,
    artH: 186,
    artLift: 52,
    tagX: 318,
    tagY: 72,
    tagWidth: 204,
    leadFrom: { x: 318, y: 110 },
    leadTo: { x: 264, y: 144 },
    pillAnchor: { x: 408, y: 260 },
  },
];

export function selectSlotLayout(visibleCount: number): readonly MapSlotSpec[] {
  if (visibleCount <= 1) return [SINGLE_HUB_SLOT];
  if (visibleCount === 2) return PAIR_SLOTS;
  if (visibleCount === 3) return QUAD_SLOTS.slice(0, 3);
  return QUAD_SLOTS;
}

const MACHINE_ART_DIMS: Record<MachineArtKind, { readonly w: number; readonly h: number }> = {
  laptop: { w: 219.6, h: 216.2 },
  desktop: { w: 297.8, h: 272 },
  server: { w: 205.1, h: 181.5 },
  studio: { w: 211.3, h: 192.6 },
  ipad: { w: 135.8, h: 184.7 },
  ticket: { w: 109.2, h: 67.5 },
  wsl: { w: 103, h: 95 },
};

export interface ArtBox {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
  readonly w: number;
  readonly h: number;
}

export function resolveArtBox(slot: MapSlotSpec, kind: MachineArtKind): ArtBox {
  const dims = MACHINE_ART_DIMS[kind];
  const scale = resolveMachineArtScale(kind);
  const fit = Math.min((slot.artW * scale) / dims.w, (slot.artH * scale) / dims.h);
  const w = r(dims.w * fit);
  const h = r(dims.h * fit);
  const l = r(slot.cx - w / 2);
  const t = r(slot.cy + slot.artLift - h);
  return { l, t, r: r(l + w), b: r(t + h), w, h };
}

function resolveMachineArtScale(kind: MachineArtKind): number {
  switch (kind) {
    case "desktop":
      return 1;
    case "laptop":
      return 0.96;
    case "server":
      return 0.94;
    case "studio":
      return 0.96;
    case "ipad":
      return 0.88;
    case "wsl":
      return 0.72;
    case "ticket":
      return 0.72;
  }
}

export function machinePrimaryRouteKind(machine: Machine): ConnectionRouteKind | null {
  const routes = connectionRoutes(machine.environment.entry);
  const first = routes[0];
  return first ? connectionRouteKind(first) : null;
}

export function isMachineLoopback(machine: Machine): boolean {
  return machinePrimaryRouteKind(machine) === "loopback";
}

function isMachineSshRoute(machine: Machine): boolean {
  return machinePrimaryRouteKind(machine) === "ssh" || /\bssh\b/i.test(machine.route);
}

export function resolveMachineLinkKind(machine: Machine): MachineLinkKind {
  const { entry, connection } = machine.environment;
  if (!entry.enabled) return "off";
  if (connection.awaitingApproval) return "pending";
  if (machine.connected) {
    return isMachineSshRoute(machine) ? "ssh" : "ok";
  }
  if (connection.phase === "connecting" || connection.phase === "reconnecting") {
    return "pending";
  }
  return "off";
}

export function resolveMachineArtTone(kind: MachineLinkKind): MachineArtTone {
  switch (kind) {
    case "ok":
      return "active";
    case "ssh":
      return "ssh";
    case "pending":
      return "invite";
    case "off":
      return "offline";
  }
}

export function resolveMachineSlotCode(index: number): string {
  return `M-${String(index + 1).padStart(2, "0")}`;
}

export function resolveMachineProjects(machine: Machine): readonly EnvironmentProject[] {
  const active = machine.projects.filter((project) => !project.archivedAt);
  return active.length > 0 ? active : machine.projects;
}

export function resolveLatestThreadForProject(
  machine: Machine,
  projectId: EnvironmentProject["id"],
): EnvironmentThreadShell | undefined {
  return machine.threads.find((thread) => thread.projectId === projectId);
}

export function resolveMapWindow(
  machines: readonly Machine[],
  primary: Machine | null,
  selectedId: EnvironmentId,
  requestedPage: number | null,
): MapWindow {
  const anchor =
    (primary && machines.find((entry) => entry.id === primary.id)) ??
    machines.find((entry) => entry.primary) ??
    machines[0]!;
  const others = machines.filter((entry) => entry.id !== anchor.id);

  if (others.length === 0) {
    return {
      anchor,
      visible: [anchor],
      totalPages: 1,
      pageIndex: 0,
      hiddenCount: 0,
      showInviteSlot: true,
    };
  }

  const totalPages = Math.max(1, Math.ceil(others.length / MAP_WINDOW_FLANKS));
  const selectedOtherIndex = others.findIndex((entry) => entry.id === selectedId);
  const defaultPage =
    selectedOtherIndex >= 0 ? Math.floor(selectedOtherIndex / MAP_WINDOW_FLANKS) : 0;
  const rawPage = requestedPage ?? defaultPage;
  const pageIndex = ((rawPage % totalPages) + totalPages) % totalPages;
  const start = pageIndex * MAP_WINDOW_FLANKS;
  const windowOthers = others.slice(start, start + MAP_WINDOW_FLANKS);
  const visible = [anchor, ...windowOthers];

  return {
    anchor,
    visible,
    totalPages,
    pageIndex,
    hiddenCount: Math.max(0, others.length - windowOthers.length),
    showInviteSlot: false,
  };
}

export function resolveMachineSummaryCounts(machines: readonly Machine[]): MachineSummaryCounts {
  let connected = 0;
  let ssh = 0;
  let pending = 0;
  let offline = 0;
  let disabled = 0;
  let awaitingApproval = 0;

  for (const machine of machines) {
    if (!machine.environment.entry.enabled) disabled += 1;
    if (machine.environment.connection.awaitingApproval) awaitingApproval += 1;
    const link = resolveMachineLinkKind(machine);
    if (link === "ok") connected += 1;
    else if (link === "ssh") ssh += 1;
    else if (link === "pending") pending += 1;
    else offline += 1;
  }

  return {
    total: machines.length,
    connected,
    ssh,
    pending,
    offline,
    disabled,
    awaitingApproval,
  };
}

export function resolveNextAction(machine: Machine, machinesCount: number): NextActionPlan {
  const projects = resolveMachineProjects(machine);
  const hasProject = projects.length > 0;
  const { entry, connection } = machine.environment;

  if (machinesCount <= 1 && entry.enabled && machine.connected) {
    return {
      primary: "pair",
      secondary: hasProject ? ["open-project", "add-route"] : ["routes", "add-route"],
    };
  }
  if (!entry.enabled) {
    return {
      primary: "settings",
      secondary: ["pair", "add-route"],
    };
  }
  if (
    connection.awaitingApproval ||
    connection.phase === "error" ||
    connection.phase === "unsupported"
  ) {
    return {
      primary: "routes",
      secondary: ["settings", "pair"],
    };
  }
  if (machine.connected && hasProject) {
    return {
      primary: "open-project",
      secondary: ["pair", "add-route"],
    };
  }
  if (machine.connected) {
    return {
      primary: "add-route",
      secondary: ["pair", "routes"],
    };
  }
  return {
    primary: "routes",
    secondary: ["pair", "add-route"],
  };
}

export function displayHostLabel(machine: Machine): string | null {
  const raw = machine.environment.displayUrl;
  if (!raw) return null;
  try {
    return new URL(raw).host || raw;
  } catch {
    return raw;
  }
}
