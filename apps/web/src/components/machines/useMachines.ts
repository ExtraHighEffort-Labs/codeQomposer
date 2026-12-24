import { useAtomValue } from "@effect/atom-react";
import type { ConnectionTarget, PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  type EnvironmentId,
  type ExecutionEnvironmentDescriptor,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useMessages } from "gt-react";

import { useDesktopLocalBootstraps } from "../../connection/useDesktopLocalBootstraps";
import { isClientHostEnvironment } from "../../state/clientHostEnvironment";
import { useDelegatedUnderParent, useProjects, useVisibleThreadShells } from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments, useRelayEnvironmentDiscovery } from "../../state/environments";
import { hostEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentSession } from "../../state/session";
import { buildMachines } from "./machines.logic";
import type { Machine } from "./types";

const preparedConnectionsAtom = environmentAtomList(
  "machines-prepared-connections",
  environmentSession.preparedConnectionValueAtom,
);

function readPrimaryRunningDistro(): string | null {
  try {
    return (
      window.desktopBridge
        ?.getLocalEnvironmentBootstraps?.()
        .find((bootstrap) => bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID)?.runningDistro ?? null
    );
  } catch {
    return null;
  }
}

export function useMachines(): {
  readonly machines: readonly Machine[];
  readonly primary: Machine | null;
  readonly ready: boolean;
} {
  const resolve = useMessages();
  const { environments, isReady } = useEnvironments();
  const projects = useProjects();
  const visibleThreads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const relayDiscovery = useRelayEnvironmentDiscovery();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const bootstraps = useDesktopLocalBootstraps();
  const isDesktopRenderer = typeof window !== "undefined" && window.desktopBridge !== undefined;
  const primaryRunningDistro = isDesktopRenderer ? readPrimaryRunningDistro() : null;

  // Skip disabled and unsupported entries so reading their prepared state does not wake them.
  const enabledIds = environments
    .filter((env) => env.entry.enabled && env.entry.unsupportedReason === undefined)
    .map((env) => env.environmentId);
  const preparedList = useAtomValue(preparedConnectionsAtom(environmentIdsKey(enabledIds)));

  const activeTargetsById = new Map<EnvironmentId, ConnectionTarget | null>();
  const descriptorsById = new Map<EnvironmentId, ExecutionEnvironmentDescriptor | null>();
  const clientHostEnvironmentIds = new Set<EnvironmentId>();

  const preparedById = new Map<EnvironmentId, PreparedConnection | null>();
  enabledIds.forEach((environmentId, index) => {
    const entry = preparedList[index];
    preparedById.set(environmentId, entry ? Option.getOrNull(entry) : null);
  });

  for (const environment of environments) {
    const id = environment.environmentId;
    const prepared = preparedById.get(id) ?? null;
    if (environment.connection.phase === "connected" && prepared !== null) {
      activeTargetsById.set(id, prepared.target);
    }
    const discoveredDescriptor =
      Option.getOrNull(relayDiscovery.environments.get(id)?.status ?? Option.none())?.descriptor ??
      null;
    descriptorsById.set(id, prepared?.descriptor ?? discoveredDescriptor);
    if (
      isClientHostEnvironment(id, hostEnvironmentId, environment.entry.target, isDesktopRenderer)
    ) {
      clientHostEnvironmentIds.add(id);
    }
  }

  const { machines, primary } = buildMachines({
    environments,
    projects,
    visibleThreads,
    delegatedUnderParent,
    activeTargetsById,
    descriptorsById,
    clientHostEnvironmentIds,
    isDesktopRenderer,
    bootstraps,
    primaryRunningDistro,
    resolve,
  });

  return { machines, primary, ready: isReady };
}
