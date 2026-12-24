import { useAtomValue } from "@effect/atom-react";
import { connectionDiagnosisText, hasRelayRoute } from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthAccessReadScope, type AdvertisedEndpoint } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, useMessages, plural, part } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { runtime } from "~/lib/runtime";
import {
  desktopNetworkAccessStateAtom,
  type DesktopNetworkAccessSnapshot,
} from "~/state/desktopNetworkAccess";
import { useRelayEnvironmentDiscovery } from "~/state/environments";
import { environmentSession, usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useConnectionDiagnosis } from "../settings/ConnectionDiagnosisDetails";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  appendLatencySample,
  buildMachineRouteEntries,
  canProbeEndpointUrl,
  canRetryMachineConnection,
  classifyProbeError,
  findRelatedWslMachines,
  findWslHostMachine,
  isSelfHostedMachineView,
  presentMachineRoute,
  probeKey,
  redactUrlSecrets,
  resolveSelectedRouteId,
  sanitizeEndpointOrigin,
  selectPrimaryProject,
  type RouteProbeResult,
} from "./MachineRoutes.logic";
import type { MachineRoutesProps } from "./types";

const ROUTE_PROBE_TIMEOUT_MS = 2_500;
const EMPTY_DESKTOP_ACCESS_ATOM = Atom.make(AsyncResult.initial<DesktopNetworkAccessSnapshot>());
const EMPTY_ENDPOINTS: readonly AdvertisedEndpoint[] = [];

function currentPageProtocol(): string | null {
  return typeof window === "undefined" ? null : window.location.protocol;
}

function currentPageOrigin(): string | null {
  return typeof window === "undefined" ? null : window.location.origin;
}

function hasDesktopBridge(): boolean {
  return typeof window !== "undefined" && window.desktopBridge !== undefined;
}

export function useMachineRoutes(props: MachineRoutesProps) {
  const { machine, machines, primary, onActiveCheck } = props;
  const messages = useMessages();
  const desktopBridgeAvailable = hasDesktopBridge();
  const pageProtocol = currentPageProtocol();
  const pageOrigin = currentPageOrigin();

  const prepared = usePreparedConnection(machine.id);
  const activeTarget = machine.connected && Option.isSome(prepared) ? prepared.value.target : null;

  const { diagnosis, state: connectionState } = useConnectionDiagnosis(machine.environment);
  const relayDiscovery = useRelayEnvironmentDiscovery();
  const relayStatus = hasRelayRoute(machine.environment.entry)
    ? Option.getOrNull(relayDiscovery.environments.get(machine.id)?.status ?? Option.none())
    : null;

  const shouldReadDesktopAccess = desktopBridgeAvailable && machine.primary;
  const desktopAccessResult = useAtomValue(
    shouldReadDesktopAccess ? desktopNetworkAccessStateAtom : EMPTY_DESKTOP_ACCESS_ATOM,
  );
  const advertisedEndpoints = shouldReadDesktopAccess
    ? (AsyncResult.getOrElse(desktopAccessResult, () => null)?.advertisedEndpoints ??
      EMPTY_ENDPOINTS)
    : EMPTY_ENDPOINTS;

  const sessionStateResult = useAtomValue(environmentSession.sessionStateAtom(machine.id));
  const accessDenied = machine.connected
    ? sessionDeniesScope(sessionStateResult, AuthAccessReadScope)
    : false;

  const retryNow = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "connection diagnostics",
      unavailableMessage: msg("Clipboard API is unavailable while copying connection diagnostics."),
      failureMessage: msg("Failed to copy connection diagnostics to the clipboard."),
    },
    onError: (error) =>
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: messages(msg("Could not copy diagnostics")),
          description: error.message,
        }),
      ),
  });

  const routeEntries = buildMachineRouteEntries({
    machine,
    activeTarget,
    advertisedEndpoints,
    pageProtocol,
    resolve: messages,
  });

  const [selectedByMachine, setSelectedByMachine] = useState<Record<string, string>>({});
  const [probesByKey, setProbesByKey] = useState<Record<string, RouteProbeResult>>({});
  const [announcement, setAnnouncement] = useState("");

  const activeMachineIdRef = useRef<string>(machine.id);
  const tokensRef = useRef<Map<string, number>>(new Map());
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- abort in-flight route probe requests on machine switch or unmount so stale answers never land
  useEffect(() => {
    mountedRef.current = true;
    activeMachineIdRef.current = machine.id;
    const controllers = controllersRef.current;
    const tokens = tokensRef.current;
    return () => {
      mountedRef.current = false;
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      tokens.clear();
    };
  }, [machine.id]);

  const presentedRoutes = routeEntries.map((entry) =>
    presentMachineRoute({
      entry,
      probe: probesByKey[probeKey(machine.id, entry.id)],
      machine,
      relayStatus,
      hasDesktopBridge: desktopBridgeAvailable,
      connectionState,
      resolve: messages,
    }),
  );

  const selectedRouteId = resolveSelectedRouteId(
    routeEntries,
    selectedByMachine[machine.id] ?? null,
  );
  const selectedRoute =
    presentedRoutes.find((route) => route.entry.id === selectedRouteId) ??
    presentedRoutes[0] ??
    null;

  const isChecking = presentedRoutes.some((route) => route.state === "checking");
  const lastTestedAtMs = presentedRoutes.reduce<number | null>((latest, route) => {
    if (route.checkedAtMs === null) return latest;
    return latest === null ? route.checkedAtMs : Math.max(latest, route.checkedAtMs);
  }, null);

  const selectRoute = (routeId: string) => {
    setSelectedByMachine((previous) => ({ ...previous, [machine.id]: routeId }));
  };

  const retryConnection = () => {
    if (!canRetryMachineConnection(machine)) return;
    void retryNow(machine.id);
  };

  const retestRoutes = (
    targetIds?: readonly string[],
    options?: { readonly retryIfDisconnected?: boolean },
  ) => {
    const retryIfDisconnected = options?.retryIfDisconnected ?? true;
    const requested = targetIds === undefined ? null : new Set(targetIds);
    const targets = routeEntries.filter((entry) => requested === null || requested.has(entry.id));
    const probeTargets = targets.filter(
      (entry) => entry.probeUrl !== null && canProbeEndpointUrl(entry.probeUrl, pageProtocol),
    );

    if (probeTargets.length === 0) {
      if (retryIfDisconnected && canRetryMachineConnection(machine) && !machine.connected) {
        retryConnection();
        setAnnouncement(messages(msg`Retrying connection to ${{ host: machine.label }}.`));
      }
      return;
    }

    const machineId = machine.id;
    const machineLabel = machine.label;
    const startedAtWall = Date.now();
    const outcomes: Array<"reachable" | "unavailable"> = [];
    let completed = 0;

    for (const target of probeTargets) {
      const origin = target.probeUrl === null ? null : sanitizeEndpointOrigin(target.probeUrl);
      if (origin === null) continue;
      const key = probeKey(machineId, target.id);
      if (target.active) onActiveCheck(null);
      const previousController = controllersRef.current.get(key);
      if (previousController !== undefined) previousController.abort();

      const controller = new AbortController();
      controllersRef.current.set(key, controller);
      const token = ++requestSeqRef.current;
      tokensRef.current.set(key, token);

      setProbesByKey((previous) => ({
        ...previous,
        [key]: {
          status: "checking",
          checkedAtMs: startedAtWall,
          samples: previous[key]?.samples ?? [],
        },
      }));

      const sameOrigin = pageOrigin !== null && origin === pageOrigin;
      const startedAtPerf = performance.now();

      const effect = fetchRemoteEnvironmentDescriptor({
        httpBaseUrl: origin,
        timeoutMs: ROUTE_PROBE_TIMEOUT_MS,
      }).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          cache: "no-store",
          credentials: sameOrigin ? "same-origin" : "omit",
          signal: controller.signal,
        }),
      );

      void runtime.runPromiseExit(effect).then((exit) => {
        if (!mountedRef.current) return;
        if (activeMachineIdRef.current !== machineId) return;
        if (tokensRef.current.get(key) !== token) return;
        controllersRef.current.delete(key);

        const elapsedMs = Math.max(1, Math.round(performance.now() - startedAtPerf));
        const checkedAtMs = Date.now();

        if (Exit.isSuccess(exit)) {
          const matchesHost = exit.value.environmentId === machineId;
          if (target.active && matchesHost) {
            onActiveCheck({ key, checkedAtMs, latencyMs: elapsedMs });
          }
          outcomes.push(matchesHost ? "reachable" : "unavailable");
          setProbesByKey((previous) => {
            const priorSamples = previous[key]?.samples ?? [];
            return {
              ...previous,
              [key]: matchesHost
                ? {
                    status: "reachable",
                    latencyMs: elapsedMs,
                    checkedAtMs,
                    samples: appendLatencySample(priorSamples, elapsedMs),
                  }
                : {
                    status: "mismatch",
                    latencyMs: elapsedMs,
                    checkedAtMs,
                    samples: [],
                  },
            };
          });
        } else {
          outcomes.push("unavailable");
          const failure = classifyProbeError(
            Option.getOrUndefined(Cause.findErrorOption(exit.cause)),
          );
          setProbesByKey((previous) => ({
            ...previous,
            [key]: {
              status: "unreachable",
              ...failure,
              checkedAtMs,
              samples: previous[key]?.samples ?? [],
            },
          }));
        }

        completed += 1;
        if (completed === probeTargets.length) {
          const reachableCount = outcomes.filter((item) => item === "reachable").length;
          const unavailableCount = outcomes.length - reachableCount;
          setAnnouncement(
            messages(
              msg`Tested ${plural(
                { total: outcomes.length },
                {
                  one: part`${{ total: outcomes.length }} route`,
                  other: part`${{ total: outcomes.length }} routes`,
                },
              )} to ${{ host: machineLabel }}. ${{ reachable: reachableCount }} reachable, ${{ unavailable: unavailableCount }} unavailable.`,
            ),
          );
        }
      });
    }

    if (
      retryIfDisconnected &&
      canRetryMachineConnection(machine) &&
      !machine.connected &&
      requested === null
    ) {
      retryConnection();
    }
  };

  const copyDiagnostics = () => {
    if (diagnosis === null) return;
    copyToClipboard(redactUrlSecrets(connectionDiagnosisText(machine.label, diagnosis)), undefined);
  };

  const wslMachines = findRelatedWslMachines({ machine, machines });
  const wslHostMachine = findWslHostMachine({ machine, primary });
  const isSelfHosted = isSelfHostedMachineView(machine);
  const canRetry = canRetryMachineConnection(machine);
  const primaryProject = selectPrimaryProject(machine);

  return {
    routes: presentedRoutes,
    probesByKey,
    relayStatus,
    selectedRoute,
    selectedRouteId,
    selectRoute,
    isChecking,
    lastTestedAtMs,
    announcement,
    diagnosis,
    connectionState,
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
  };
}
