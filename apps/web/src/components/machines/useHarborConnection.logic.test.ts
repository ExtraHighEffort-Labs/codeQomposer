import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionProfile,
  BearerConnectionTarget,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionProfile,
  SshConnectionTarget,
  connectionRouteId,
  usableRoutes,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMachineRouteEntries,
  presentMachineRoute,
  probeKey,
  type RouteProbeResult,
} from "./MachineRoutes.logic";
import type { Machine } from "./types";
import {
  deriveHarborRetryState,
  isHarborRouteUsable,
  resolveActiveLatencyMs,
  resolveHarborError,
  routeRetryResultError,
  toHarborRoute,
} from "./useHarborConnection.logic";

const REMOTE_ID = EnvironmentId.make("remote-host");
const PRIMARY_ID = EnvironmentId.make("primary-host");

const tailscaleTarget = new BearerConnectionTarget({
  environmentId: REMOTE_ID,
  label: "HomeStudio",
  connectionId: "tailscale-1",
});
const tailscaleProfile = new BearerConnectionProfile({
  connectionId: "tailscale-1",
  environmentId: REMOTE_ID,
  label: "HomeStudio",
  httpBaseUrl: "https://homestudio.tail1234.ts.net/",
  wsBaseUrl: "wss://homestudio.tail1234.ts.net/",
  network: "tailscale",
});
const learnedClearTarget = new BearerConnectionTarget({
  environmentId: REMOTE_ID,
  label: "HomeStudio",
  connectionId: `learned:${REMOTE_ID}:http://192.168.1.25:3773@tailscale-1`,
});
const learnedClearProfile = new BearerConnectionProfile({
  connectionId: learnedClearTarget.connectionId,
  environmentId: REMOTE_ID,
  label: "HomeStudio",
  httpBaseUrl: "http://192.168.1.25:3773/",
  wsBaseUrl: "ws://192.168.1.25:3773/",
  learned: true,
});
const relayTarget = new RelayConnectionTarget({
  environmentId: REMOTE_ID,
  label: "HomeStudio",
});
const sshTarget = new SshConnectionTarget({
  environmentId: REMOTE_ID,
  label: "HomeStudio",
  connectionId: "ssh-1",
});
const sshProfile = new SshConnectionProfile({
  connectionId: "ssh-1",
  environmentId: REMOTE_ID,
  label: "HomeStudio",
  target: { alias: "desktop", hostname: "homestudio.local", username: "dev", port: 22 },
});

function makeRemoteMachine(overrides?: {
  readonly connected?: boolean;
  readonly enabled?: boolean;
  readonly refusedRouteIds?: readonly string[];
  readonly primary?: boolean;
  readonly unsupportedReason?: string;
}): Machine {
  const connected = overrides?.connected ?? false;
  return {
    id: REMOTE_ID,
    label: "HomeStudio",
    platform: "Windows 11",
    kind: "desktop",
    primary: overrides?.primary ?? false,
    connected,
    route: connected ? "Tailscale" : "Offline",
    running: 0,
    projects: [],
    threads: [],
    environment: {
      environmentId: REMOTE_ID,
      label: "HomeStudio",
      displayUrl: null,
      relayManaged: true,
      pinned: false,
      refusedRouteIds: overrides?.refusedRouteIds ?? [],
      serverConfig: {
        environment: {
          environmentId: REMOTE_ID,
          label: "HomeStudio",
          platform: { os: "win32", arch: "x64" },
          serverVersion: "0.0.28",
          capabilities: { repositoryIdentity: true },
        },
        cwd: "C:/Dev",
        keybindingsConfigPath: "",
        keybindings: [],
        availableEditors: [],
        directEndpoints: [{ httpBaseUrl: "http://192.168.1.99:3773/", kind: "lan" }],
      } as unknown as Machine["environment"]["serverConfig"],
      connection: {
        phase: overrides?.unsupportedReason
          ? "unsupported"
          : connected
            ? "connected"
            : "reconnecting",
        error: null,
        traceId: null,
      },
      entry: {
        target: tailscaleTarget,
        profile: Option.some(tailscaleProfile),
        alternateRoutes: [
          { target: learnedClearTarget, profile: Option.some(learnedClearProfile) },
          { target: sshTarget, profile: Option.some(sshProfile) },
          { target: relayTarget, profile: Option.none() },
        ],
        enabled: overrides?.enabled ?? true,
        ...(overrides?.unsupportedReason === undefined
          ? {}
          : { unsupportedReason: overrides.unsupportedReason }),
      },
    },
  };
}

function makePrimaryMachine(): Machine {
  const target = new PrimaryConnectionTarget({
    environmentId: PRIMARY_ID,
    label: "Studio Mac",
    httpBaseUrl: "http://127.0.0.1:3773/",
    wsBaseUrl: "ws://127.0.0.1:3773/",
  });
  return {
    id: PRIMARY_ID,
    label: "Studio Mac",
    platform: "macOS",
    kind: "studio",
    primary: true,
    connected: true,
    route: "This device",
    running: 0,
    projects: [],
    threads: [],
    environment: {
      environmentId: PRIMARY_ID,
      label: "Studio Mac",
      displayUrl: null,
      relayManaged: false,
      pinned: false,
      refusedRouteIds: [],
      serverConfig: null,
      connection: { phase: "connected", error: null, traceId: null },
      entry: { target, profile: Option.none(), enabled: true },
    },
  };
}

function presentRoutes(
  machine: Machine,
  options?: {
    readonly activeTarget?: typeof tailscaleTarget | typeof relayTarget | null;
    readonly probes?: Record<string, RouteProbeResult>;
    readonly desktopBridgeAvailable?: boolean;
    readonly relayOffline?: boolean;
    readonly switchingRouteId?: string | null;
    readonly openingRouteId?: string | null;
    readonly connectionState?: SupervisorConnectionState;
    readonly pageProtocol?: string | null;
  },
) {
  const entries = buildMachineRouteEntries({
    machine,
    activeTarget: options?.activeTarget ?? null,
    pageProtocol: options?.pageProtocol ?? "http:",
  });
  const usableRouteIds = new Set(
    usableRoutes(machine.environment.entry).map((route) => connectionRouteId(route.target)),
  );
  const relayStatus = options?.relayOffline ? ({ status: "offline" } as const) : null;
  const connectionState = options?.connectionState ?? AVAILABLE_CONNECTION_STATE;
  const desktopBridgeAvailable = options?.desktopBridgeAvailable ?? false;

  return entries.map((entry) => {
    const probe = options?.probes?.[entry.id];
    const presented = presentMachineRoute({
      entry,
      probe,
      machine,
      relayStatus: relayStatus as never,
      hasDesktopBridge: desktopBridgeAvailable,
      connectionState,
    });
    return {
      entry,
      presented,
      probe,
      harbor: toHarborRoute({
        machine,
        presented,
        probe,
        usableRouteIds,
        desktopBridgeAvailable,
        relayStatus: relayStatus as never,
        switchingRouteId: options?.switchingRouteId ?? null,
        openingRouteId: options?.openingRouteId ?? null,
      }),
      usable: isHarborRouteUsable({
        machine,
        presented,
        probe,
        usableRouteIds,
        desktopBridgeAvailable,
        relayStatus: relayStatus as never,
      }),
    };
  });
}

describe("useHarborConnection logic", () => {
  it("keeps unpaired, clear-text, refused, mismatched, unreachable, and unavailable routes non-usable", () => {
    const disconnected = makeRemoteMachine({
      connected: false,
      refusedRouteIds: ["tailscale-1"],
    });
    const rows = presentRoutes(disconnected, {
      desktopBridgeAvailable: false,
      relayOffline: true,
      probes: {
        "hint:lan:http://192.168.1.99:3773": {
          status: "reachable",
          latencyMs: 14,
          checkedAtMs: 1_000,
          samples: [14],
        },
      },
    });
    const byId = new Map(rows.map((row) => [row.entry.id, row]));

    expect(byId.get("tailscale-1")?.usable).toBe(false);
    expect(byId.get(learnedClearTarget.connectionId)?.usable).toBe(false);
    expect(byId.get("ssh-1")?.usable).toBe(false);
    expect(byId.get("relay")?.usable).toBe(false);
    expect(byId.get("hint:lan:http://192.168.1.99:3773")?.harbor).toMatchObject({
      usable: false,
      note: "Not paired",
      latencyMs: 14,
    });

    const probeFailed = presentRoutes(makeRemoteMachine({ connected: false }), {
      desktopBridgeAvailable: true,
      probes: {
        "tailscale-1": {
          status: "mismatch",
          latencyMs: 22,
          checkedAtMs: 1_000,
          samples: [],
        },
      },
    });
    const mismatchRow = probeFailed.find((row) => row.entry.id === "tailscale-1")!;
    expect(mismatchRow.harbor).toMatchObject({
      usable: false,
      tone: "failed",
      latencyMs: null,
    });
    expect(probeFailed.find((row) => row.entry.id === "ssh-1")?.usable).toBe(true);
    expect(probeFailed.find((row) => row.entry.id === "relay")?.usable).toBe(true);

    const unreachableRows = presentRoutes(makeRemoteMachine({ connected: false }), {
      probes: {
        "tailscale-1": {
          status: "unreachable",
          reason: "timeout",
          checkedAtMs: 1_000,
          samples: [],
        },
      },
    });
    expect(unreachableRows.find((row) => row.entry.id === "tailscale-1")?.harbor).toMatchObject({
      usable: false,
      tone: "failed",
      latencyMs: null,
    });

    const primary = makePrimaryMachine();
    const primaryRows = presentRoutes(primary);
    expect(primaryRows.every((row) => !row.usable)).toBe(true);
    const offlinePrimary = presentRoutes({ ...primary, connected: false });
    expect(offlinePrimary.find((row) => row.entry.source === "primary")?.harbor).toMatchObject({
      usable: false,
      tone: "failed",
      status: "Offline",
    });
  });

  it("blocks switching onto the active route or unverified relay/ssh while connected", () => {
    const connected = makeRemoteMachine({ connected: true });
    const rows = presentRoutes(connected, {
      activeTarget: relayTarget,
      desktopBridgeAvailable: true,
      switchingRouteId: "tailscale-1",
      probes: {
        "tailscale-1": {
          status: "reachable",
          latencyMs: 24,
          checkedAtMs: 2_000,
          samples: [24],
        },
      },
    });
    const byId = new Map(rows.map((row) => [row.entry.id, row]));

    expect(byId.get("relay")?.harbor).toMatchObject({
      usable: false,
      tone: "ok",
    });
    expect(byId.get("ssh-1")?.usable).toBe(false);
    expect(byId.get("tailscale-1")?.harbor).toMatchObject({
      tone: "pending",
      status: "Checking…",
      note: "Verifying before switching",
      usable: false,
      latencyMs: 24,
    });
  });

  it("derives honest attempt and countdown values with no fake max attempts", () => {
    const backoff: SupervisorConnectionState = {
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "backoff",
      attempt: 2,
      retryAt: 10_500,
    };

    expect(
      deriveHarborRetryState({ connected: false, connectionState: backoff, nowMs: 2_000 }),
    ).toEqual({
      attempt: 2,
      maxAttempts: null,
      retrySeconds: 9,
    });
    expect(
      deriveHarborRetryState({ connected: false, connectionState: backoff, nowMs: 11_000 }),
    ).toEqual({
      attempt: 2,
      maxAttempts: null,
      retrySeconds: null,
    });
    expect(
      deriveHarborRetryState({ connected: true, connectionState: backoff, nowMs: 2_000 }),
    ).toEqual({
      attempt: null,
      maxAttempts: null,
      retrySeconds: null,
    });
    expect(
      deriveHarborRetryState({
        connected: false,
        connectionState: { ...AVAILABLE_CONNECTION_STATE, attempt: 0, retryAt: null },
        nowMs: 2_000,
      }),
    ).toEqual({
      attempt: null,
      maxAttempts: null,
      retrySeconds: null,
    });
  });

  it("returns active latency only for the current connected route and session generation", () => {
    const key = probeKey(REMOTE_ID, "tailscale-1");
    const check = { key, checkedAtMs: 5_000, latencyMs: 24, generation: 2 };

    expect(
      resolveActiveLatencyMs({
        connected: true,
        activeKey: key,
        generation: 2,
        activeCheck: check,
      }),
    ).toBe(24);
    expect(
      resolveActiveLatencyMs({
        connected: false,
        activeKey: key,
        generation: 2,
        activeCheck: check,
      }),
    ).toBe(null);
    expect(
      resolveActiveLatencyMs({
        connected: true,
        activeKey: probeKey(REMOTE_ID, "relay"),
        generation: 2,
        activeCheck: check,
      }),
    ).toBe(null);
    expect(
      resolveActiveLatencyMs({
        connected: true,
        activeKey: key,
        generation: 3,
        activeCheck: check,
      }),
    ).toBe(null);
  });

  it("prefers explicit route switch errors and falls back to diagnosis or connection error", () => {
    const machine = makeRemoteMachine({ connected: false });
    const fallbackError = new ConnectionTransientError({
      reason: "timeout",
      detail: "Timed out.",
    });
    const withError: Machine = {
      ...machine,
      environment: {
        ...machine.environment,
        connection: { phase: "reconnecting", error: fallbackError.detail, traceId: null },
      },
    };

    expect(
      routeRetryResultError({
        result: "switched",
        routeName: "Tailscale",
        hostLabel: "HomeStudio",
      }),
    ).toBeNull();
    expect(
      routeRetryResultError({
        result: "unavailable",
        routeName: "Tailscale",
        hostLabel: "HomeStudio",
      }),
    ).toContain("Tailscale");
    expect(
      resolveHarborError({
        connected: true,
        routeError: "Tailscale did not verify as HomeStudio. Kept the current connection.",
        diagnosisHeadline: "Ignored",
        machine: withError,
      }),
    ).toBe("Tailscale did not verify as HomeStudio. Kept the current connection.");
    expect(
      resolveHarborError({
        connected: false,
        routeError: null,
        diagnosisHeadline: "HomeStudio did not answer in time",
        machine: withError,
      }),
    ).toBe("HomeStudio did not answer in time");
    expect(
      resolveHarborError({
        connected: false,
        routeError: null,
        diagnosisHeadline: null,
        machine: withError,
      }),
    ).toBe("Timed out.");
    expect(
      resolveHarborError({
        connected: true,
        routeError: null,
        diagnosisHeadline: "Stale",
        machine: withError,
      }),
    ).toBeNull();
  });
});
