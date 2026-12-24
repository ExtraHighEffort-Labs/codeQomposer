import {
  connectionRouteId,
  connectionRouteKind,
  connectionRoutes,
  isLearned,
  routeHttpBaseUrl,
  sendsTokenInClear,
  type ConnectionRoute,
  type ConnectionRouteKind,
  type ConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type {
  AdvertisedEndpoint,
  AdvertisedEndpointStatus,
  DesktopSshEnvironmentTarget,
} from "@t3tools/contracts";
import type { RelayEnvironmentStatusResponse } from "@t3tools/contracts/relay";
import * as Option from "effect/Option";
import { mSource, msg } from "gt-react";

import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import type { MessageResolver } from "~/i18n/messages";
import type { Machine } from "./types";

function formatSshTarget(target: DesktopSshEnvironmentTarget): string {
  const authority = target.username ? `${target.username}@${target.hostname}` : target.hostname;
  return target.port ? `${authority}:${target.port}` : authority;
}

export type MachineRouteProtocol =
  | "tailscale"
  | "lan"
  | "vpn"
  | "loopback"
  | "public"
  | "relay"
  | "ssh";

export type MachineRouteTone = "ok" | "amber" | "ssh" | "off";

export type MachineRouteState =
  | "in_use"
  | "reachable"
  | "checking"
  | "unavailable"
  | "refused"
  | "blocked"
  | "needs_setup"
  | "unchecked";

export type MachineRouteSource = "saved" | "learned" | "advertised" | "direct_hint" | "primary";

export type RouteProbeFailureReason =
  | "timeout"
  | "network"
  | "http_error"
  | "invalid_response"
  | "mixed_content";

export type RouteProbeResult =
  | {
      readonly status: "checking";
      readonly checkedAtMs: number;
      readonly samples: readonly number[];
    }
  | {
      readonly status: "reachable";
      readonly latencyMs: number;
      readonly checkedAtMs: number;
      readonly samples: readonly number[];
    }
  | {
      readonly status: "mismatch";
      readonly latencyMs: number;
      readonly checkedAtMs: number;
      readonly samples: readonly number[];
    }
  | {
      readonly status: "unreachable";
      readonly reason: RouteProbeFailureReason;
      readonly httpStatus?: number;
      readonly checkedAtMs: number;
      readonly samples: readonly number[];
    };

export interface MachineRouteEntry {
  readonly id: string;
  readonly protocol: MachineRouteProtocol;
  readonly label: string;
  readonly address: string | null;
  readonly probeUrl: string | null;
  readonly source: MachineRouteSource;
  readonly active: boolean;
  readonly refused: boolean;
  readonly blockedInsecure: boolean;
  readonly advertisedStatus?: AdvertisedEndpointStatus;
  readonly compatibilityNote?: string | null;
  readonly sshTarget?: DesktopSshEnvironmentTarget | null;
}

export interface PresentedMachineRoute {
  readonly entry: MachineRouteEntry;
  readonly state: MachineRouteState;
  readonly tone: MachineRouteTone;
  readonly resultLabel: string;
  readonly note: string;
  readonly summary: string;
  readonly guidance: readonly string[];
  readonly latencyMs: number | null;
  readonly samples: readonly number[];
  readonly meterBars: 0 | 1 | 2 | 3 | 4 | 5;
  readonly canProbe: boolean;
  readonly checkedAtMs: number | null;
}

const MAX_LATENCY_SAMPLES = 10;

export function appendLatencySample(
  previous: readonly number[],
  latencyMs: number,
): readonly number[] {
  const safeMs = Math.max(1, Math.round(latencyMs));
  const next = [...previous, safeMs];
  return next.length > MAX_LATENCY_SAMPLES ? next.slice(next.length - MAX_LATENCY_SAMPLES) : next;
}

/** Strips path, query, hash, and userinfo so tokens or credentials never leak into UI or probes. */
export function sanitizeEndpointOrigin(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username.length > 0 || url.password.length > 0) return null;
  return url.origin;
}

export function canProbeEndpointUrl(raw: string, pageProtocol: string | null): boolean {
  const origin = sanitizeEndpointOrigin(raw);
  if (origin === null) return false;
  if (pageProtocol === "https:" && origin.startsWith("http:")) return false;
  return true;
}

function formatEndpointHost(raw: string | null): string | null {
  if (raw === null) return null;
  const origin = sanitizeEndpointOrigin(raw);
  if (origin === null) return null;
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

export function redactUrlSecrets(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>]+/giu, (match) => {
    const origin = sanitizeEndpointOrigin(match);
    if (origin !== null) return origin;
    try {
      const url = new URL(match);
      return url.origin;
    } catch {
      return match.split(/[?#]/u)[0] ?? match;
    }
  });
}

function isWslMachine(machine: Machine): boolean {
  return isDesktopLocalConnectionTarget(machine.environment.entry.target);
}

/** Only associates desktop-managed WSL environments with the primary host, never unrelated remotes. */
export function findRelatedWslMachines(input: {
  readonly machine: Machine;
  readonly machines: readonly Machine[];
}): readonly Machine[] {
  if (isWslMachine(input.machine)) return [];
  const isHost =
    input.machine.primary ||
    input.machine.environment.entry.target._tag === "PrimaryConnectionTarget";
  if (!isHost) return [];
  return input.machines.filter(
    (candidate) => candidate.id !== input.machine.id && isWslMachine(candidate),
  );
}

export function findWslHostMachine(input: {
  readonly machine: Machine;
  readonly primary: Machine | null;
}): Machine | null {
  if (!isWslMachine(input.machine)) return null;
  if (input.primary === null || input.primary.id === input.machine.id) return null;
  return input.primary;
}

export function isSelfHostedMachineView(machine: Machine): boolean {
  return machine.environment.entry.target._tag === "PrimaryConnectionTarget";
}

export function canRetryMachineConnection(machine: Machine): boolean {
  return (
    machine.environment.entry.target._tag !== "PrimaryConnectionTarget" &&
    machine.environment.entry.enabled &&
    machine.environment.connection.phase !== "unsupported"
  );
}

function protocolFromRouteKind(kind: ConnectionRouteKind): MachineRouteProtocol {
  return kind === "tailnet" ? "tailscale" : kind;
}

function protocolFromAdvertised(endpoint: AdvertisedEndpoint): MachineRouteProtocol {
  if (
    endpoint.id.startsWith("tailscale-") ||
    endpoint.provider.id === "tailscale" ||
    endpoint.reachability === "private-network"
  ) {
    return endpoint.id.startsWith("tailscale-") || endpoint.provider.id === "tailscale"
      ? "tailscale"
      : "vpn";
  }
  return endpoint.reachability;
}

function protocolLabel(
  protocol: MachineRouteProtocol,
  endpointHost: string | null,
  resolve: MessageResolver,
): string {
  switch (protocol) {
    case "tailscale":
      return "Tailscale";
    case "lan":
      return resolve(msg("Local network"));
    case "vpn":
      return "VPN";
    case "loopback":
      return resolve(msg("This device"));
    case "public":
      return endpointHost ?? resolve(msg("Direct link"));
    case "relay":
      return resolve(msg("Hosted relay"));
    case "ssh":
      return "SSH";
  }
}

function routeSourceRank(entry: MachineRouteEntry): number {
  if (entry.active) return 0;
  switch (entry.source) {
    case "primary":
      return 1;
    case "saved":
      return 2;
    case "learned":
      return 3;
    case "advertised":
      return 4;
    case "direct_hint":
      return 5;
  }
}

export function buildMachineRouteEntries(input: {
  readonly machine: Machine;
  readonly activeTarget: ConnectionTarget | null;
  readonly advertisedEndpoints?: readonly AdvertisedEndpoint[];
  readonly pageProtocol: string | null;
  readonly resolve?: MessageResolver;
}): readonly MachineRouteEntry[] {
  const resolve = input.resolve ?? mSource;
  const { machine, activeTarget, pageProtocol } = input;
  const entry = machine.environment.entry;
  const savedRoutes: readonly ConnectionRoute[] = connectionRoutes(entry);
  const activeRouteId =
    activeTarget !== null && machine.connected ? connectionRouteId(activeTarget) : null;
  const seenOrigins = new Set<string>();
  const rows: MachineRouteEntry[] = [];

  for (const route of savedRoutes) {
    const id = connectionRouteId(route.target);
    const kind = connectionRouteKind(route);
    const protocol = protocolFromRouteKind(kind);
    const rawUrl = routeHttpBaseUrl(route);
    const origin = rawUrl !== null ? sanitizeEndpointOrigin(rawUrl) : null;
    if (origin !== null) seenOrigins.add(origin);

    const profile = Option.getOrNull(route.profile);
    const sshTarget =
      route.target._tag === "SshConnectionTarget" && profile?._tag === "SshConnectionProfile"
        ? profile.target
        : null;
    const blockedInsecure = sendsTokenInClear(savedRoutes, route);
    const isPrimary = entry.target._tag === "PrimaryConnectionTarget" && id === "primary";
    const address = sshTarget !== null ? formatSshTarget(sshTarget) : origin;
    const probeUrl =
      origin !== null && !blockedInsecure && canProbeEndpointUrl(origin, pageProtocol)
        ? origin
        : null;

    rows.push({
      id,
      protocol,
      label: protocolLabel(protocol, formatEndpointHost(origin), resolve),
      address,
      probeUrl,
      source: isPrimary ? "primary" : isLearned(route) ? "learned" : "saved",
      active: activeRouteId === id,
      refused: machine.environment.refusedRouteIds.includes(id),
      blockedInsecure,
      sshTarget,
    });
  }

  // Only primary desktop endpoints belong to the primary machine, never to a remote host.
  if (machine.primary && input.advertisedEndpoints !== undefined) {
    for (const endpoint of input.advertisedEndpoints) {
      const origin = sanitizeEndpointOrigin(endpoint.httpBaseUrl);
      if (origin === null || seenOrigins.has(origin)) continue;
      seenOrigins.add(origin);
      const protocol = protocolFromAdvertised(endpoint);
      const mixedContentBlocked =
        pageProtocol === "https:" && origin.startsWith("http:")
          ? resolve(msg("Blocked on HTTPS page"))
          : endpoint.compatibility.hostedHttpsApp === "mixed-content-blocked"
            ? resolve(msg("HTTP only"))
            : null;
      const probeUrl =
        endpoint.status !== "unavailable" && canProbeEndpointUrl(origin, pageProtocol)
          ? origin
          : null;
      rows.push({
        id: `advertised:${endpoint.id}`,
        protocol,
        label: protocolLabel(protocol, formatEndpointHost(origin), resolve),
        address: origin,
        probeUrl,
        source: "advertised",
        active: false,
        refused: false,
        blockedInsecure: false,
        advertisedStatus: endpoint.status,
        compatibilityNote: mixedContentBlocked,
      });
    }
  }

  const directEndpoints = machine.environment.serverConfig?.directEndpoints ?? [];
  for (const hint of directEndpoints) {
    const origin = sanitizeEndpointOrigin(hint.httpBaseUrl);
    if (origin === null || seenOrigins.has(origin)) continue;
    seenOrigins.add(origin);
    const protocol: MachineRouteProtocol = hint.kind === "tailnet" ? "tailscale" : "lan";
    rows.push({
      id: `hint:${hint.kind}:${origin}`,
      protocol,
      label: protocolLabel(protocol, formatEndpointHost(origin), resolve),
      address: origin,
      probeUrl: canProbeEndpointUrl(origin, pageProtocol) ? origin : null,
      source: "direct_hint",
      active: false,
      refused: false,
      blockedInsecure: false,
      compatibilityNote:
        pageProtocol === "https:" && origin.startsWith("http:")
          ? resolve(msg("Blocked on HTTPS page"))
          : null,
    });
  }

  return rows.toSorted((left, right) => routeSourceRank(left) - routeSourceRank(right));
}

export function latencyMeterBars(latencyMs: number | null): 0 | 1 | 2 | 3 | 4 | 5 {
  if (latencyMs === null || !Number.isFinite(latencyMs)) return 0;
  if (latencyMs <= 15) return 5;
  if (latencyMs <= 40) return 4;
  if (latencyMs <= 100) return 3;
  if (latencyMs <= 250) return 2;
  return 1;
}

export function sparklinePoints(
  samples: readonly number[],
  width: number,
  height: number,
): string | null {
  if (samples.length < 2) return null;
  const padX = 2;
  const padY = 3;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  const span = max - min;
  return samples
    .map((value, index) => {
      const x = padX + (index / (samples.length - 1)) * innerW;
      const ratio = span === 0 ? 0.5 : (value - min) / span;
      const y = padY + (1 - ratio) * innerH;
      return `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`;
    })
    .join(" ");
}

function failureReasonNote(
  probe: Extract<RouteProbeResult, { readonly status: "unreachable" }>,
  resolve: MessageResolver,
): { readonly note: string; readonly summary: string; readonly guidance: readonly string[] } {
  switch (probe.reason) {
    case "timeout":
      return {
        note: resolve(msg("Timed out")),
        summary: resolve(msg("No answer before the check timed out.")),
        guidance: [
          resolve(msg("Make sure the host is awake and reachable on this network.")),
          resolve(msg("Check firewall rules or try another route.")),
        ],
      };
    case "http_error":
      return {
        note:
          probe.httpStatus === undefined
            ? resolve(msg("HTTP error"))
            : resolve(msg`HTTP ${{ status: probe.httpStatus }}`),
        summary: resolve(msg("The address answered with an unexpected HTTP status.")),
        guidance: [
          resolve(msg("Check that codeQomposer is running behind this address.")),
          resolve(msg("Verify reverse proxy or tunnel settings.")),
        ],
      };
    case "invalid_response":
      return {
        note: resolve(msg("Invalid answer")),
        summary: resolve(msg("This address did not return valid host metadata.")),
        guidance: [
          resolve(msg("Confirm this address points to codeQomposer.")),
          resolve(msg("Pair again if the server address changed.")),
        ],
      };
    case "mixed_content":
      return {
        note: resolve(msg("Blocked on HTTPS")),
        summary: resolve(msg("Browsers block plain HTTP checks from an HTTPS page.")),
        guidance: [
          resolve(msg("Use an HTTPS address such as Tailscale Serve or Hosted relay.")),
          resolve(msg("Open this app from the desktop app to test local HTTP routes.")),
        ],
      };
    case "network":
      return {
        note: resolve(msg("Unreachable")),
        summary: resolve(msg("Could not reach this address from this device.")),
        guidance: [
          resolve(msg("Confirm both machines can reach each other on this route.")),
          resolve(msg("Add a Tailscale or SSH route as a backup.")),
        ],
      };
  }
}

export function presentMachineRoute(input: {
  readonly entry: MachineRouteEntry;
  readonly probe: RouteProbeResult | undefined;
  readonly machine: Machine;
  readonly relayStatus: RelayEnvironmentStatusResponse | null;
  readonly hasDesktopBridge: boolean;
  readonly connectionState: SupervisorConnectionState;
  readonly resolve?: MessageResolver;
}): PresentedMachineRoute {
  const resolve = input.resolve ?? mSource;
  const { entry, probe, machine, relayStatus, hasDesktopBridge, connectionState } = input;
  const samples = probe?.samples ?? [];
  const checkedAtMs = probe?.checkedAtMs ?? null;
  const canProbe = entry.probeUrl !== null;

  if (entry.blockedInsecure) {
    return {
      entry,
      state: "blocked",
      tone: "amber",
      resultLabel: resolve(msg("Blocked")),
      note: resolve(msg("Plain HTTP refused")),
      summary: resolve(msg("This route will not send a paired credential over plain HTTP.")),
      guidance: [
        resolve(msg("Use an HTTPS address or Tailscale for this machine.")),
        resolve(msg("Pair this HTTP address directly only on a trusted local network.")),
      ],
      latencyMs: null,
      samples,
      meterBars: 0,
      canProbe: false,
      checkedAtMs,
    };
  }

  if (entry.refused) {
    return {
      entry,
      state: "refused",
      tone: "amber",
      resultLabel: resolve(msg("Sign-in refused")),
      note: resolve(msg("Pair again")),
      summary: resolve(msg("The host refused this device's sign-in on this route.")),
      guidance: [
        resolve(msg("Pair this route again with a fresh invitation link.")),
        resolve(msg("Check Access settings on the host if this device was revoked.")),
      ],
      latencyMs: probe?.status === "reachable" ? probe.latencyMs : null,
      samples,
      meterBars: latencyMeterBars(probe?.status === "reachable" ? probe.latencyMs : null),
      canProbe,
      checkedAtMs,
    };
  }

  if (probe?.status === "checking") {
    return {
      entry,
      state: "checking",
      tone: entry.protocol === "ssh" ? "ssh" : "off",
      resultLabel: resolve(msg("Checking…")),
      note: resolve(msg("Running test")),
      summary: resolve(msg("Checking host identity and round-trip latency.")),
      guidance: [resolve(msg("Wait a moment for this route check to finish."))],
      latencyMs: null,
      samples,
      meterBars: 0,
      canProbe,
      checkedAtMs,
    };
  }

  if (probe?.status === "mismatch") {
    return {
      entry,
      state: "unavailable",
      tone: "amber",
      resultLabel: resolve(msg("Different host")),
      note: resolve(msg("Identity mismatch")),
      summary: resolve(
        msg`Another server answered at this address, so it is not trusted for ${{ host: machine.label }}.`,
      ),
      guidance: [
        resolve(msg("Do not pair over this address until you confirm which host owns it.")),
        resolve(msg("Switch networks or update the saved route in Connections.")),
      ],
      latencyMs: null,
      samples: [],
      meterBars: 0,
      canProbe,
      checkedAtMs,
    };
  }

  if (probe?.status === "unreachable") {
    const failed = failureReasonNote(probe, resolve);
    const lanHint =
      entry.protocol === "lan"
        ? [resolve(msg`Join the same local network as ${{ host: machine.label }}.`)]
        : [];
    return {
      entry,
      state: entry.active ? "in_use" : "unavailable",
      tone: "amber",
      resultLabel: entry.active ? resolve(msg("Check failed")) : resolve(msg("Unavailable")),
      note: failed.note,
      summary: failed.summary,
      guidance: [...lanHint, ...failed.guidance],
      latencyMs: null,
      samples,
      meterBars: 0,
      canProbe,
      checkedAtMs,
    };
  }

  if (probe?.status === "reachable") {
    const note = entry.active
      ? resolve(msg("In use"))
      : entry.source === "direct_hint"
        ? resolve(msg("Identity verified"))
        : entry.source === "learned"
          ? resolve(msg("Found automatically"))
          : resolve(msg("Ready"));
    return {
      entry,
      state: entry.active ? "in_use" : "reachable",
      tone: "ok",
      resultLabel: entry.active ? resolve(msg("Connected")) : resolve(msg("Reachable")),
      note,
      summary: entry.active
        ? resolve(
            msg`Verified connection currently carrying traffic to ${{ host: machine.label }}.`,
          )
        : resolve(msg("Host identity matched during the latest manual check.")),
      guidance:
        entry.source === "direct_hint"
          ? [resolve(msg("Add this address as a saved route to use it for failover."))]
          : [resolve(msg("Run Retest anytime to measure current round-trip latency."))],
      latencyMs: probe.latencyMs,
      samples,
      meterBars: latencyMeterBars(probe.latencyMs),
      canProbe,
      checkedAtMs,
    };
  }

  if (entry.protocol === "ssh") {
    const authFailed =
      connectionState.lastFailure?.reason === "authentication" ||
      connectionState.lastFailure?.reason === "permission";
    if (!hasDesktopBridge && !entry.active) {
      return {
        entry,
        state: "needs_setup",
        tone: "ssh",
        resultLabel: resolve(msg("Desktop only")),
        note: resolve(msg("SSH tunnel")),
        summary: resolve(msg("SSH routes are opened by the desktop app.")),
        guidance: [
          resolve(msg("Open codeQomposer Desktop to connect or test this SSH route.")),
          resolve(msg("Use Tailscale or Hosted relay from a browser.")),
        ],
        latencyMs: null,
        samples,
        meterBars: 0,
        canProbe: false,
        checkedAtMs,
      };
    }
    return {
      entry,
      state: entry.active ? "in_use" : authFailed ? "needs_setup" : "unchecked",
      tone: entry.active ? "ok" : "ssh",
      resultLabel: entry.active
        ? resolve(msg("Connected"))
        : authFailed
          ? resolve(msg("Auth failed"))
          : resolve(msg("SSH route")),
      note: entry.active
        ? resolve(msg("In use"))
        : authFailed
          ? resolve(msg("Check SSH key"))
          : resolve(msg("Checks on connect")),
      summary: entry.active
        ? resolve(msg("Connected through a managed SSH tunnel."))
        : resolve(msg("Managed SSH tunnel. Use Retry connection to verify it.")),
      guidance: [
        resolve(msg("SSH routes do not expose an HTTP probe URL to the browser.")),
        resolve(msg("Update the host alias, user, or port through Add route if needed.")),
      ],
      latencyMs: null,
      samples,
      meterBars: 0,
      canProbe: false,
      checkedAtMs,
    };
  }

  if (entry.protocol === "relay") {
    const offline = relayStatus?.status === "offline";
    return {
      entry,
      state: entry.active ? "in_use" : offline ? "unavailable" : "unchecked",
      tone: entry.active ? "ok" : offline ? "amber" : "off",
      resultLabel: entry.active
        ? resolve(msg("Connected"))
        : offline
          ? resolve(msg("Offline"))
          : resolve(msg("Relay ready")),
      note: entry.active
        ? resolve(msg("In use"))
        : offline
          ? resolve(msg("Tunnel offline"))
          : resolve(msg("Checks on connect")),
      summary: entry.active
        ? resolve(msg("Connected through Hosted relay."))
        : offline
          ? resolve(msg("Hosted relay reported this host's tunnel offline."))
          : resolve(msg("Fallback encrypted route through Hosted relay.")),
      guidance: offline
        ? [
            resolve(
              msg`Make sure ${{ host: machine.label }} is awake and codeQomposer is running.`,
            ),
            resolve(msg("Add a Tailscale or local network route to connect directly.")),
          ]
        : [
            resolve(msg("Add a direct route for lower latency when on the same network.")),
            resolve(msg("Use Retry connection if the host is not connected.")),
          ],
      latencyMs: null,
      samples,
      meterBars: 0,
      canProbe: false,
      checkedAtMs,
    };
  }

  if (entry.advertisedStatus === "unavailable") {
    return {
      entry,
      state: "unavailable",
      tone: "amber",
      resultLabel: resolve(msg("Unavailable")),
      note: entry.compatibilityNote ?? resolve(msg("Not advertised")),
      summary: resolve(msg`This endpoint is currently unavailable on ${{ host: machine.label }}.`),
      guidance: [resolve(msg("Open Connections settings to turn on network access or Tailscale."))],
      latencyMs: null,
      samples,
      meterBars: 0,
      canProbe: false,
      checkedAtMs,
    };
  }

  return {
    entry,
    state: entry.active ? "in_use" : "unchecked",
    tone: entry.active ? "ok" : "off",
    resultLabel: entry.active ? resolve(msg("Connected")) : resolve(msg("Not tested")),
    note: entry.active
      ? resolve(msg("In use"))
      : (entry.compatibilityNote ??
        (entry.source === "direct_hint"
          ? resolve(msg("Unverified hint"))
          : entry.source === "learned"
            ? resolve(msg("Found automatically"))
            : resolve(msg("Manual check")))),
    summary: entry.active
      ? resolve(
          msg`Active connection to ${{ host: machine.label }}. Run Retest to measure latency.`,
        )
      : entry.compatibilityNote !== null && entry.compatibilityNote !== undefined
        ? resolve(msg("Open this app over desktop or HTTPS to probe this address."))
        : entry.source === "direct_hint"
          ? resolve(msg("Reported by the host. Run Retest to verify identity."))
          : resolve(msg("Run Retest to check reachability and latency.")),
    guidance:
      entry.source === "primary"
        ? [
            resolve(msg("Run Retest to verify this server responds and measure latency.")),
            resolve(msg("Open Connections settings to share this machine with another device.")),
          ]
        : [
            resolve(msg`Run Retest to verify this address answers as ${{ host: machine.label }}.`),
            resolve(msg("Add backup routes in Connections so switching networks stays fast.")),
          ],
    latencyMs: null,
    samples,
    meterBars: 0,
    canProbe,
    checkedAtMs,
  };
}

export function resolveSelectedRouteId(
  routes: readonly MachineRouteEntry[],
  selectedId: string | null,
): string | null {
  if (selectedId !== null && routes.some((route) => route.id === selectedId)) {
    return selectedId;
  }
  return routes.find((route) => route.active)?.id ?? routes[0]?.id ?? null;
}

export function selectPrimaryProject(machine: Machine): {
  readonly project: EnvironmentProject;
  readonly thread: EnvironmentThreadShell | undefined;
} | null {
  const project = machine.projects[0];
  if (project === undefined) return null;
  const thread = machine.threads.find((candidate) => candidate.projectId === project.id);
  return { project, thread };
}

export function formatRelativeCheckedAt(
  checkedAtMs: number | null,
  nowMs: number,
  resolve: MessageResolver = mSource,
): string {
  if (checkedAtMs === null) return resolve(msg("Not tested yet"));
  const deltaSeconds = Math.max(0, Math.floor((nowMs - checkedAtMs) / 1_000));
  if (deltaSeconds < 10) return resolve(msg("Tested just now"));
  if (deltaSeconds < 60) return resolve(msg`Tested ${{ seconds: deltaSeconds }}s ago`);
  const deltaMinutes = Math.floor(deltaSeconds / 60);
  if (deltaMinutes < 60) return resolve(msg`Tested ${{ minutes: deltaMinutes }}m ago`);
  return resolve(msg`Tested ${{ hours: Math.floor(deltaMinutes / 60) }}h ago`);
}

export function probeKey(machineId: string, routeId: string): string {
  return `${machineId}\n${routeId}`;
}

export function classifyProbeError(error: unknown): {
  readonly reason: RouteProbeFailureReason;
  readonly httpStatus?: number;
} {
  if (typeof error === "object" && error !== null && "_tag" in error) {
    const tag = (error as { readonly _tag?: unknown })._tag;
    if (tag === "RemoteEnvironmentAuthTimeoutError") return { reason: "timeout" };
    if (tag === "RemoteEnvironmentAuthInvalidJsonError") return { reason: "invalid_response" };
    if (tag === "RemoteEnvironmentAuthUndeclaredStatusError") {
      const status = (error as { readonly status?: unknown }).status;
      return typeof status === "number"
        ? { reason: "http_error", httpStatus: status }
        : { reason: "http_error" };
    }
  }
  return { reason: "network" };
}
