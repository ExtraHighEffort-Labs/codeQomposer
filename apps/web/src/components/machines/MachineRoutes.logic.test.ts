import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionProfile,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionProfile,
  SshConnectionTarget,
} from "@t3tools/client-runtime/connection";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, type AdvertisedEndpoint } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  appendLatencySample,
  buildMachineRouteEntries,
  canProbeEndpointUrl,
  canRetryMachineConnection,
  classifyProbeError,
  findRelatedWslMachines,
  findWslHostMachine,
  formatRelativeCheckedAt,
  latencyMeterBars,
  presentMachineRoute,
  redactUrlSecrets,
  resolveSelectedRouteId,
  sanitizeEndpointOrigin,
  selectPrimaryProject,
  sparklinePoints,
} from "./MachineRoutes.logic";
import type { Machine } from "./types";

const PRIMARY_ID = EnvironmentId.make("primary-env");
const REMOTE_ID = EnvironmentId.make("remote-env");
const WSL_ID = EnvironmentId.make("wsl-env");

function makeMachine(overrides: Partial<Machine> & { readonly id: EnvironmentId }): Machine {
  return {
    label: "Workstation",
    platform: "Windows 11",
    kind: "desktop",
    primary: false,
    connected: true,
    route: "Local",
    running: 0,
    projects: [],
    threads: [],
    environment: {
      environmentId: overrides.id,
      label: overrides.label ?? "Workstation",
      displayUrl: null,
      relayManaged: false,
      pinned: false,
      refusedRouteIds: [],
      serverConfig: null,
      connection: { phase: "connected", error: null, traceId: null },
      entry: {
        target: new PrimaryConnectionTarget({
          environmentId: overrides.id,
          label: overrides.label ?? "Workstation",
          httpBaseUrl: "http://127.0.0.1:3773/",
          wsBaseUrl: "ws://127.0.0.1:3773/",
        }),
        profile: Option.none(),
        enabled: true,
      },
    },
    ...overrides,
  };
}

function makeRemoteMachine(input?: {
  readonly id?: EnvironmentId;
  readonly connected?: boolean;
  readonly refusedRouteIds?: readonly string[];
}): Machine {
  const id = input?.id ?? REMOTE_ID;
  const connected = input?.connected ?? true;
  const tailscaleTarget = new BearerConnectionTarget({
    environmentId: id,
    label: "Build Box",
    connectionId: "conn-ts",
  });
  const tailscaleProfile = new BearerConnectionProfile({
    connectionId: "conn-ts",
    environmentId: id,
    label: "Build Box",
    httpBaseUrl: "https://build.tail.ts.net/api?token=secret-value",
    wsBaseUrl: "wss://build.tail.ts.net/",
    network: "tailscale",
  });
  const sshTarget = new SshConnectionTarget({
    environmentId: id,
    label: "Build Box",
    connectionId: "conn-ssh",
  });
  const sshProfile = new SshConnectionProfile({
    connectionId: "conn-ssh",
    environmentId: id,
    label: "Build Box",
    target: {
      alias: "build-alias",
      hostname: "build.internal",
      username: "dev",
      port: 2222,
    },
  });
  const learnedHttpTarget = new BearerConnectionTarget({
    environmentId: id,
    label: "Build Box",
    connectionId: "learned:remote-env:http://192.168.1.50:3773@conn-ts",
  });
  const learnedHttpProfile = new BearerConnectionProfile({
    connectionId: "learned:remote-env:http://192.168.1.50:3773@conn-ts",
    environmentId: id,
    label: "Build Box",
    httpBaseUrl: "http://192.168.1.50:3773/",
    wsBaseUrl: "ws://192.168.1.50:3773/",
    learned: true,
  });

  return makeMachine({
    id,
    label: "Build Box",
    platform: "Linux",
    kind: "server",
    primary: false,
    connected,
    route: "Tailscale",
    environment: {
      environmentId: id,
      label: "Build Box",
      displayUrl: "https://build.tail.ts.net/",
      relayManaged: true,
      pinned: false,
      refusedRouteIds: input?.refusedRouteIds ?? [],
      serverConfig: null,
      connection: {
        phase: connected ? "connected" : "offline",
        error: null,
        traceId: null,
      },
      entry: {
        target: tailscaleTarget,
        profile: Option.some(tailscaleProfile),
        alternateRoutes: [
          { target: sshTarget, profile: Option.some(sshProfile) },
          { target: learnedHttpTarget, profile: Option.some(learnedHttpProfile) },
          {
            target: new RelayConnectionTarget({ environmentId: id, label: "Build Box" }),
            profile: Option.none(),
          },
        ],
        enabled: true,
      },
    },
  });
}

function makeWslMachine(): Machine {
  return makeMachine({
    id: WSL_ID,
    label: "Ubuntu in WSL",
    platform: "Linux",
    kind: "wsl",
    primary: false,
    connected: true,
    route: "WSL",
    environment: {
      environmentId: WSL_ID,
      label: "Ubuntu in WSL",
      displayUrl: "http://127.0.0.1:4100/",
      relayManaged: false,
      pinned: false,
      refusedRouteIds: [],
      serverConfig: null,
      connection: { phase: "connected", error: null, traceId: null },
      entry: {
        target: new BearerConnectionTarget({
          environmentId: WSL_ID,
          label: "Ubuntu in WSL",
          connectionId: "local:wsl-ubuntu",
        }),
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId: "local:wsl-ubuntu",
            environmentId: WSL_ID,
            label: "Ubuntu in WSL",
            httpBaseUrl: "http://127.0.0.1:4100/",
            wsBaseUrl: "ws://127.0.0.1:4100/",
          }),
        ),
        enabled: true,
      },
    },
  });
}

describe("endpoint safety and redaction", () => {
  it.each([
    ["https://build.tail.ts.net/api?token=secret#frag", "https://build.tail.ts.net"],
    ["http://192.168.1.20:3773/path", "http://192.168.1.20:3773"],
    ["https://user:pass@build.tail.ts.net/", null],
    ["ssh://build.internal", null],
    ["not-a-url", null],
  ] as const)("sanitizes %s to %s", (raw, expected) => {
    expect(sanitizeEndpointOrigin(raw)).toBe(expected);
  });

  it("blocks plain HTTP probes on HTTPS pages to avoid mixed content", () => {
    expect(canProbeEndpointUrl("http://192.168.1.20:3773/", "https:")).toBe(false);
    expect(canProbeEndpointUrl("https://build.tail.ts.net/", "https:")).toBe(true);
    expect(canProbeEndpointUrl("http://192.168.1.20:3773/", "http:")).toBe(true);
    expect(canProbeEndpointUrl("http://user:pw@192.168.1.20:3773/", "http:")).toBe(false);
  });

  it("strips query tokens and credentials from URLs inside diagnostic text", () => {
    expect(redactUrlSecrets("Failed reaching https://user:pw@host.test/pair?token=abc#x now")).toBe(
      "Failed reaching https://host.test now",
    );
  });
});

describe("buildMachineRouteEntries and presentMachineRoute", () => {
  it("strips token queries, blocks plain-HTTP learned token routes, and separates SSH and relay", () => {
    const remote = makeRemoteMachine();
    const activeTarget = remote.environment.entry.target;
    const foreignAdvertised: AdvertisedEndpoint = {
      id: "desktop-lan:http://10.0.0.9:3773",
      label: "Primary LAN",
      provider: { id: "desktop-core", label: "Desktop", kind: "core", isAddon: false },
      httpBaseUrl: "http://10.0.0.9:3773/",
      wsBaseUrl: "ws://10.0.0.9:3773/",
      reachability: "lan",
      compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
      source: "desktop-core",
      status: "available",
    };

    const entries = buildMachineRouteEntries({
      machine: remote,
      activeTarget,
      advertisedEndpoints: [foreignAdvertised],
      pageProtocol: "https:",
    });

    expect(entries.some((entry) => entry.id.startsWith("advertised:"))).toBe(false);
    expect(entries.map((entry) => entry.protocol)).toEqual(["tailscale", "ssh", "relay", "lan"]);

    const tailscale = entries[0]!;
    expect(tailscale.active).toBe(true);
    expect(tailscale.address).toBe("https://build.tail.ts.net");
    expect(tailscale.probeUrl).toBe("https://build.tail.ts.net");

    const ssh = entries[1]!;
    expect(ssh.address).toBe("dev@build.internal:2222");
    expect(ssh.probeUrl).toBeNull();

    const relay = entries[2]!;
    expect(relay.probeUrl).toBeNull();

    const learnedLan = entries[3]!;
    expect(learnedLan.blockedInsecure).toBe(true);
    expect(learnedLan.probeUrl).toBeNull();

    const blockedView = presentMachineRoute({
      entry: learnedLan,
      probe: undefined,
      machine: remote,
      relayStatus: null,
      hasDesktopBridge: true,
      connectionState: AVAILABLE_CONNECTION_STATE,
    });
    expect(blockedView.state).toBe("blocked");
    expect(blockedView.canProbe).toBe(false);

    const sshBrowserView = presentMachineRoute({
      entry: ssh,
      probe: undefined,
      machine: remote,
      relayStatus: null,
      hasDesktopBridge: false,
      connectionState: AVAILABLE_CONNECTION_STATE,
    });
    expect(sshBrowserView.state).toBe("needs_setup");
    expect(sshBrowserView.tone).toBe("ssh");
  });

  it("treats identity mismatch and refused routes as untrusted warnings without leaking latency", () => {
    const remote = makeRemoteMachine({ refusedRouteIds: ["conn-ts"] });
    const [tailscale] = buildMachineRouteEntries({
      machine: remote,
      activeTarget: null,
      pageProtocol: "https:",
    });

    const refused = presentMachineRoute({
      entry: tailscale!,
      probe: { status: "mismatch", latencyMs: 19, checkedAtMs: 1_000, samples: [] },
      machine: remote,
      relayStatus: null,
      hasDesktopBridge: true,
      connectionState: AVAILABLE_CONNECTION_STATE,
    });
    expect(refused.state).toBe("refused");
    expect(refused.latencyMs).toBeNull();

    const unrefused = makeRemoteMachine();
    const [tsClean] = buildMachineRouteEntries({
      machine: unrefused,
      activeTarget: null,
      pageProtocol: "https:",
    });
    const mismatch = presentMachineRoute({
      entry: tsClean!,
      probe: { status: "mismatch", latencyMs: 19, checkedAtMs: 1_000, samples: [12, 19] },
      machine: unrefused,
      relayStatus: null,
      hasDesktopBridge: true,
      connectionState: AVAILABLE_CONNECTION_STATE,
    });
    expect(mismatch.state).toBe("unavailable");
    expect(mismatch.note).toBe("Identity mismatch");
    expect(mismatch.latencyMs).toBeNull();
    expect(mismatch.samples).toEqual([]);
  });

  it("deduplicates primary advertised endpoints matching the primary origin", () => {
    const primary = makeMachine({ id: PRIMARY_ID, primary: true });
    const entries = buildMachineRouteEntries({
      machine: primary,
      activeTarget: primary.environment.entry.target,
      advertisedEndpoints: [
        {
          id: "desktop-loopback:3773",
          label: "This machine",
          provider: { id: "desktop-core", label: "Desktop", kind: "core", isAddon: false },
          httpBaseUrl: "http://127.0.0.1:3773/",
          wsBaseUrl: "ws://127.0.0.1:3773/",
          reachability: "loopback",
          compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
          source: "desktop-core",
          status: "available",
        },
        {
          id: "tailscale-magicdns:host.ts.net",
          label: "Tailscale HTTPS",
          provider: { id: "tailscale", label: "Tailscale", kind: "private-network", isAddon: true },
          httpBaseUrl: "https://host.ts.net/",
          wsBaseUrl: "wss://host.ts.net/",
          reachability: "private-network",
          compatibility: { hostedHttpsApp: "compatible", desktopApp: "compatible" },
          source: "desktop-addon",
          status: "available",
        },
      ],
      pageProtocol: "http:",
    });

    expect(entries.map((entry) => entry.address)).toEqual([
      "http://127.0.0.1:3773",
      "https://host.ts.net",
    ]);
    expect(entries[1]?.protocol).toBe("tailscale");
  });
});

describe("WSL relationship separation", () => {
  it("attaches WSL environments only to the primary host and links WSL back to its host", () => {
    const primary = makeMachine({ id: PRIMARY_ID, label: "HomeStudio", primary: true });
    const remote = makeRemoteMachine();
    const wsl = makeWslMachine();
    const machines = [primary, remote, wsl];

    expect(findRelatedWslMachines({ machine: primary, machines })).toEqual([wsl]);
    expect(findRelatedWslMachines({ machine: remote, machines })).toEqual([]);
    expect(findRelatedWslMachines({ machine: wsl, machines })).toEqual([]);
    expect(findWslHostMachine({ machine: wsl, primary })).toBe(primary);
    expect(findWslHostMachine({ machine: remote, primary })).toBeNull();
  });
});

describe("selection, metrics, and probe classification", () => {
  it("selects active route by default and falls back when a selected route disappears", () => {
    const remote = makeRemoteMachine();
    const entries = buildMachineRouteEntries({
      machine: remote,
      activeTarget: remote.environment.entry.target,
      pageProtocol: "https:",
    });
    expect(resolveSelectedRouteId(entries, null)).toBe("conn-ts");
    expect(resolveSelectedRouteId(entries, "conn-ssh")).toBe("conn-ssh");
    expect(resolveSelectedRouteId(entries, "deleted-route")).toBe("conn-ts");
  });

  it("caps latency samples, computes signal bars, and omits fake sparklines below 2 samples", () => {
    const samples = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(appendLatencySample(samples, 110.4)).toEqual([20, 30, 40, 50, 60, 70, 80, 90, 100, 110]);
    expect(latencyMeterBars(12)).toBe(5);
    expect(latencyMeterBars(28)).toBe(4);
    expect(latencyMeterBars(95)).toBe(3);
    expect(latencyMeterBars(220)).toBe(2);
    expect(latencyMeterBars(420)).toBe(1);
    expect(latencyMeterBars(null)).toBe(0);
    expect(sparklinePoints([], 100, 20)).toBeNull();
    expect(sparklinePoints([24], 100, 20)).toBeNull();
    expect(sparklinePoints([24, 24], 100, 20)).toBe("2,10 98,10");
  });

  it("classifies descriptor errors without exposing raw bodies or credentials", () => {
    expect(classifyProbeError({ _tag: "RemoteEnvironmentAuthTimeoutError" })).toEqual({
      reason: "timeout",
    });
    expect(classifyProbeError({ _tag: "RemoteEnvironmentAuthInvalidJsonError" })).toEqual({
      reason: "invalid_response",
    });
    expect(
      classifyProbeError({ _tag: "RemoteEnvironmentAuthUndeclaredStatusError", status: 502 }),
    ).toEqual({ reason: "http_error", httpStatus: 502 });
    expect(classifyProbeError(new Error("boom"))).toEqual({ reason: "network" });
  });

  it("disables supervisor retry for primary local targets and selects matching project thread", () => {
    const primary = makeMachine({ id: PRIMARY_ID, primary: true });
    const remote = makeRemoteMachine({ connected: false });
    expect(canRetryMachineConnection(primary)).toBe(false);
    expect(canRetryMachineConnection(remote)).toBe(true);

    const p1 = { id: ProjectId.make("p1"), title: "North Pier" } as EnvironmentProject;
    const tOther = { projectId: ProjectId.make("p2"), branch: "other" } as EnvironmentThreadShell;
    const tMatch = {
      projectId: ProjectId.make("p1"),
      branch: "feat/ferry",
    } as EnvironmentThreadShell;
    const machineWithProjects = makeMachine({
      id: PRIMARY_ID,
      projects: [p1],
      threads: [tOther, tMatch],
    });
    expect(selectPrimaryProject(machineWithProjects)).toEqual({ project: p1, thread: tMatch });
    expect(formatRelativeCheckedAt(10_000, 14_000)).toBe("Tested just now");
    expect(formatRelativeCheckedAt(10_000, 42_000)).toBe("Tested 32s ago");
  });
});
