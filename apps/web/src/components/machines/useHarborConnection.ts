import { secondTick } from "@t3tools/client-runtime/clock";
import { connectionRouteId, usableRoutes } from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import type { HarborConnection } from "./HarborTypes";
import { isSelfHostedMachineView, probeKey } from "./MachineRoutes.logic";
import type { ActiveRouteCheck, MachineWorkspaceProps } from "./types";
import {
  deriveHarborRetryState,
  resolveActiveLatencyMs,
  resolveHarborError,
  routeRetryResultError,
  toHarborRoute,
  type VersionedActiveRouteCheck,
} from "./useHarborConnection.logic";
import { useMachineRoutes } from "./useMachineRoutes";

const noopSubscribe = () => () => {};
const getNull = () => null;

export function useHarborConnection(props: MachineWorkspaceProps): HarborConnection {
  const { machine } = props;
  const messages = useMessages();
  const prepared = usePreparedConnection(machine.id);
  const retryNow = useAtomCommand(environmentCatalog.retryNow, {
    reportFailure: false,
    reportDefect: false,
  });
  const retryRoute = useAtomCommand(environmentCatalog.retryRoute, {
    reportFailure: false,
    reportDefect: false,
  });

  const [activeCheck, setActiveCheck] = useState<VersionedActiveRouteCheck | null>(null);
  const [switchingState, setSwitchingState] = useState<{
    readonly machineId: string;
    readonly routeId: string;
  } | null>(null);
  const [retryingMachineId, setRetryingMachineId] = useState<string | null>(null);
  const [routeErrorState, setRouteErrorState] = useState<{
    readonly machineId: string;
    readonly routeId: string;
    readonly message: string;
  } | null>(null);

  const mountedRef = useRef(true);
  const activeMachineIdRef = useRef<string>(machine.id);
  const generationRef = useRef(0);
  const actionSeqRef = useRef(0);
  const inFlightMachineRef = useRef<string | null>(null);

  const handleActiveCheck = (check: ActiveRouteCheck | null) => {
    setActiveCheck(check === null ? null : { ...check, generation: generationRef.current });
  };

  const machineRoutes = useMachineRoutes({
    ...props,
    onActiveCheck: handleActiveCheck,
  });

  const {
    routes: presentedRoutes,
    probesByKey,
    relayStatus,
    selectedRouteId,
    selectRoute,
    isChecking,
    diagnosis,
    connectionState,
    desktopBridgeAvailable,
    canRetry: canRetrySaved,
    retestRoutes,
  } = machineRoutes;
  const canRetry =
    canRetrySaved ||
    (isSelfHostedMachineView(machine) &&
      !machine.connected &&
      machine.environment.entry.enabled &&
      machine.environment.connection.phase !== "unsupported");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- track mount, active machine, and session generation so async probe/switch settlements never apply across machines or sessions
  useEffect(() => {
    mountedRef.current = true;
    activeMachineIdRef.current = machine.id;
    generationRef.current = connectionState.generation;
    return () => {
      mountedRef.current = false;
    };
  }, [machine.id, connectionState.generation]);

  const usableRouteIds = new Set(
    usableRoutes(machine.environment.entry).map((route) => connectionRouteId(route.target)),
  );
  const activeRouteId =
    machine.connected && Option.isSome(prepared) ? connectionRouteId(prepared.value.target) : null;
  const activeKey = activeRouteId === null ? null : probeKey(machine.id, activeRouteId);
  const openingRouteId =
    !machine.connected && connectionState.phase === "connecting" && Option.isSome(prepared)
      ? connectionRouteId(prepared.value.target)
      : null;
  const switchingRouteId = switchingState?.machineId === machine.id ? switchingState.routeId : null;

  const routes = presentedRoutes.map((presented) =>
    toHarborRoute({
      machine,
      presented,
      probe: probesByKey[probeKey(machine.id, presented.entry.id)],
      usableRouteIds,
      desktopBridgeAvailable,
      relayStatus,
      switchingRouteId,
      openingRouteId,
      resolve: messages,
    }),
  );

  const selected = routes.find((route) => route.id === selectedRouteId) ?? routes[0] ?? null;

  const nowMs = useSyncExternalStore(
    !machine.connected ? secondTick.subscribe : noopSubscribe,
    !machine.connected ? secondTick.getSnapshot : getNull,
    getNull,
  );
  const { attempt, maxAttempts, retrySeconds } = deriveHarborRetryState({
    connected: machine.connected,
    connectionState,
    nowMs,
  });

  const activeLatencyMs = resolveActiveLatencyMs({
    connected: machine.connected,
    activeKey,
    generation: connectionState.generation,
    activeCheck,
  });

  const routeError =
    routeErrorState !== null &&
    routeErrorState.machineId === machine.id &&
    routeErrorState.routeId === selected?.id &&
    !(machine.connected && activeRouteId === routeErrorState.routeId)
      ? routeErrorState.message
      : null;

  const error = resolveHarborError({
    connected: machine.connected,
    routeError,
    diagnosisHeadline: diagnosis?.headline ?? null,
    machine,
    resolve: messages,
  });

  const busy = isChecking || switchingRouteId !== null || retryingMachineId === machine.id;

  const select = (id: string) => {
    selectRoute(id);
    if (
      routeErrorState !== null &&
      routeErrorState.machineId === machine.id &&
      routeErrorState.routeId !== id
    ) {
      setRouteErrorState(null);
    }
  };

  const probe = () => {
    if (routeErrorState?.machineId === machine.id) {
      setRouteErrorState(null);
    }
    retestRoutes(undefined, { retryIfDisconnected: false });
  };

  const retry = () => {
    if (!canRetry || inFlightMachineRef.current === machine.id) return;
    const machineId = machine.id;
    const seq = ++actionSeqRef.current;
    inFlightMachineRef.current = machineId;
    setRetryingMachineId(machineId);
    setRouteErrorState((previous) => (previous?.machineId === machineId ? null : previous));
    void retryNow(machineId).finally(() => {
      if (inFlightMachineRef.current === machineId && actionSeqRef.current === seq) {
        inFlightMachineRef.current = null;
      }
      if (!mountedRef.current || activeMachineIdRef.current !== machineId) return;
      if (actionSeqRef.current !== seq) return;
      setRetryingMachineId(null);
    });
  };

  const applySelectedRoute = () => {
    if (
      selected === null ||
      !selected.usable ||
      !canRetry ||
      !usableRouteIds.has(selected.id) ||
      inFlightMachineRef.current === machine.id
    ) {
      return;
    }
    const machineId = machine.id;
    const hostLabel = machine.label;
    const routeId = selected.id;
    const routeName = selected.name;
    const seq = ++actionSeqRef.current;
    inFlightMachineRef.current = machineId;
    setSwitchingState({ machineId, routeId });
    setRouteErrorState((previous) => (previous?.machineId === machineId ? null : previous));

    void retryRoute({ environmentId: machineId, routeId })
      .then((result) => {
        if (!mountedRef.current || activeMachineIdRef.current !== machineId) return;
        if (actionSeqRef.current !== seq) return;
        if (AsyncResult.isFailure(result)) {
          setRouteErrorState({
            machineId,
            routeId,
            message: messages(
              msg`Could not switch ${{ host: hostLabel }} to ${{ route: routeName }}.`,
            ),
          });
          return;
        }
        const message = routeRetryResultError({
          result: result.value,
          routeName,
          hostLabel,
          resolve: messages,
        });
        if (message !== null) {
          setRouteErrorState({ machineId, routeId, message });
        }
      })
      .finally(() => {
        if (inFlightMachineRef.current === machineId && actionSeqRef.current === seq) {
          inFlightMachineRef.current = null;
        }
        if (!mountedRef.current || activeMachineIdRef.current !== machineId) return;
        if (actionSeqRef.current !== seq) return;
        setSwitchingState(null);
      });
  };

  return {
    offlineClockMs: nowMs,
    routes,
    selected,
    select,
    useRoute: applySelectedRoute,
    probe,
    retry,
    canRetry,
    busy,
    attempt,
    maxAttempts,
    retrySeconds,
    activeLatencyMs,
    error,
  };
}
