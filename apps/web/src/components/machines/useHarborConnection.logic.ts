import {
  connectionErrorText,
  type EnvironmentSupervisor,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { RelayEnvironmentStatusResponse } from "@t3tools/contracts/relay";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import type { HarborRoute } from "./HarborTypes";
import {
  canRetryMachineConnection,
  type PresentedMachineRoute,
  type RouteProbeResult,
} from "./MachineRoutes.logic";
import type { ActiveRouteCheck, Machine } from "./types";

export interface VersionedActiveRouteCheck extends ActiveRouteCheck {
  readonly generation: number;
}

export function isHarborRouteUsable(input: {
  readonly machine: Machine;
  readonly presented: PresentedMachineRoute;
  readonly probe: RouteProbeResult | undefined;
  readonly usableRouteIds: ReadonlySet<string>;
  readonly desktopBridgeAvailable: boolean;
  readonly relayStatus: RelayEnvironmentStatusResponse | null;
}): boolean {
  const { machine, presented, probe, usableRouteIds, desktopBridgeAvailable, relayStatus } = input;
  const { entry } = presented;
  if (!canRetryMachineConnection(machine)) return false;
  if (!usableRouteIds.has(entry.id)) return false;
  if (entry.blockedInsecure || entry.refused) return false;
  if (entry.active && machine.connected) return false;
  if (
    probe?.status === "checking" ||
    probe?.status === "mismatch" ||
    probe?.status === "unreachable"
  ) {
    return false;
  }
  if (entry.protocol === "ssh") return !machine.connected && desktopBridgeAvailable;
  if (entry.protocol === "relay") {
    return !machine.connected && relayStatus?.status !== "offline";
  }
  return presented.canProbe;
}

function resolveHarborRouteTone(input: {
  readonly presented: PresentedMachineRoute;
  readonly probe: RouteProbeResult | undefined;
  readonly machineConnected: boolean;
  readonly pendingSwitch: boolean;
  readonly opening: boolean;
}): HarborRoute["tone"] {
  const { presented, probe, machineConnected, pendingSwitch, opening } = input;
  if (pendingSwitch || opening || probe?.status === "checking") return "pending";
  if (presented.state === "in_use") {
    return probe?.status === "unreachable" || probe?.status === "mismatch"
      ? "failed"
      : machineConnected && presented.tone === "ok"
        ? "ok"
        : "idle";
  }
  if (presented.state === "reachable") return "ok";
  if (
    presented.state === "blocked" ||
    presented.state === "refused" ||
    presented.state === "unavailable"
  ) {
    return "failed";
  }
  return "idle";
}

export function toHarborRoute(input: {
  readonly machine: Machine;
  readonly presented: PresentedMachineRoute;
  readonly probe: RouteProbeResult | undefined;
  readonly usableRouteIds: ReadonlySet<string>;
  readonly desktopBridgeAvailable: boolean;
  readonly relayStatus: RelayEnvironmentStatusResponse | null;
  readonly switchingRouteId: string | null;
  readonly openingRouteId: string | null;
  readonly resolve?: MessageResolver;
}): HarborRoute {
  const resolve = input.resolve ?? mSource;
  const {
    machine,
    presented,
    probe,
    usableRouteIds,
    desktopBridgeAvailable,
    relayStatus,
    switchingRouteId,
    openingRouteId,
  } = input;
  const { entry } = presented;
  const pendingSwitch = switchingRouteId === entry.id;
  const opening = !machine.connected && openingRouteId === entry.id;
  if (
    entry.source === "primary" &&
    !machine.connected &&
    !pendingSwitch &&
    !opening &&
    presented.state === "unchecked"
  ) {
    return {
      id: entry.id,
      name: entry.label,
      status: resolve(msg("Offline")),
      note: resolve(msg("Current address")),
      tone: "failed",
      latencyMs: null,
      usable: false,
    };
  }
  const isUnpaired = entry.source === "advertised" || entry.source === "direct_hint";
  const usable =
    !pendingSwitch &&
    isHarborRouteUsable({
      machine,
      presented,
      probe,
      usableRouteIds,
      desktopBridgeAvailable,
      relayStatus,
    });
  const status = pendingSwitch
    ? machine.connected
      ? resolve(msg("Checking…"))
      : resolve(msg("Connecting…"))
    : opening
      ? resolve(msg("Connecting…"))
      : presented.resultLabel;
  const note =
    pendingSwitch && machine.connected
      ? resolve(msg("Verifying before switching"))
      : isUnpaired && probe?.status === "reachable"
        ? resolve(msg("Not paired"))
        : presented.note;

  return {
    id: entry.id,
    name: entry.label,
    status,
    note,
    tone: resolveHarborRouteTone({
      presented,
      probe,
      machineConnected: machine.connected,
      pendingSwitch,
      opening,
    }),
    latencyMs: probe?.status === "reachable" ? presented.latencyMs : null,
    usable,
  };
}

export function deriveHarborRetryState(input: {
  readonly connected: boolean;
  readonly connectionState: SupervisorConnectionState;
  readonly nowMs: number | null;
}): {
  readonly attempt: number | null;
  readonly maxAttempts: number | null;
  readonly retrySeconds: number | null;
} {
  const { connected, connectionState, nowMs } = input;
  if (connected) {
    return { attempt: null, maxAttempts: null, retrySeconds: null };
  }
  const attempt = connectionState.attempt > 0 ? connectionState.attempt : null;
  const retryAt = connectionState.retryAt;
  const remainingMs = retryAt !== null && nowMs !== null ? retryAt - nowMs : 0;
  const retrySeconds = remainingMs > 0 ? Math.ceil(remainingMs / 1_000) : null;
  return {
    attempt,
    maxAttempts: null,
    retrySeconds,
  };
}

export function resolveActiveLatencyMs(input: {
  readonly connected: boolean;
  readonly activeKey: string | null;
  readonly generation: number;
  readonly activeCheck: VersionedActiveRouteCheck | null;
}): number | null {
  const { connected, activeKey, generation, activeCheck } = input;
  if (!connected || activeKey === null || activeCheck === null) return null;
  if (activeCheck.key !== activeKey || activeCheck.generation !== generation) return null;
  return activeCheck.latencyMs;
}

export function routeRetryResultError(input: {
  readonly result: EnvironmentSupervisor.RouteRetryResult;
  readonly routeName: string;
  readonly hostLabel: string;
  readonly resolve?: MessageResolver;
}): string | null {
  const resolve = input.resolve ?? mSource;
  const { result, routeName, hostLabel } = input;
  switch (result) {
    case "retrying":
    case "switched":
    case "already_active":
      return null;
    case "unavailable":
      return resolve(
        msg`${{ route: routeName }} did not verify as ${{ host: hostLabel }}. Kept the current connection.`,
      );
    case "refused":
      return resolve(
        msg`${{ host: hostLabel }} refused sign-in on ${{ route: routeName }}. Pair this route again.`,
      );
    case "unprepared":
      return resolve(
        msg`Could not prepare ${{ route: routeName }} for ${{ host: hostLabel }}. Kept the current connection.`,
      );
    case "unchecked":
      return resolve(msg`${{ route: routeName }} cannot be verified while already connected.`);
    case "ignored":
      return resolve(msg`${{ route: routeName }} is not available as a paired route.`);
  }
}

export function resolveHarborError(input: {
  readonly connected: boolean;
  readonly routeError: string | null;
  readonly diagnosisHeadline: string | null;
  readonly machine: Machine;
  readonly resolve?: MessageResolver;
}): string | null {
  const resolve = input.resolve ?? mSource;
  if (input.routeError !== null) return input.routeError;
  if (input.connected) return null;
  return (
    input.diagnosisHeadline ?? connectionErrorText(input.machine.environment.connection, resolve)
  );
}
