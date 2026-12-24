import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  type ConnectionRoute,
  type ConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionProfile,
  SshConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  type DesktopEnvironmentBootstrap,
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentPresentation } from "../../state/environments";
import { makeThreadFixture } from "../../test-fixtures";
import { buildMachines, resolveMachineLabel, resolveMachineRoute } from "./machines.logic";

const ENV_PRIMARY = EnvironmentId.make("env-primary");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const ENV_WSL = EnvironmentId.make("env-wsl");
const ENV_SSH = EnvironmentId.make("env-ssh");
const ENV_DISABLED = EnvironmentId.make("env-disabled");
const ENV_UNSUPPORTED = EnvironmentId.make("env-unsupported");

function makeDescriptor(
  environmentId: EnvironmentId,
  overrides: Partial<ExecutionEnvironmentDescriptor> = {},
): ExecutionEnvironmentDescriptor {
  return {
    environmentId,
    label: "Host",
    platform: { os: "linux", arch: "x64", machine: "server" },
    serverVersion: "0.0.27",
    capabilities: { repositoryIdentity: true },
    ...overrides,
  };
}

function makeEnvPresentation(input: {
  readonly environmentId: EnvironmentId;
  readonly target: ConnectionTarget;
  readonly profile?: Option.Option<BearerConnectionProfile | SshConnectionProfile>;
  readonly alternateRoutes?: ReadonlyArray<ConnectionRoute>;
  readonly enabled?: boolean;
  readonly unsupportedReason?: string;
  readonly phase?: EnvironmentPresentation["connection"]["phase"];
  readonly awaitingApproval?: true;
  readonly displayUrl?: string | null;
  readonly relayManaged?: boolean;
  readonly serverConfig?: EnvironmentPresentation["serverConfig"];
}): EnvironmentPresentation {
  return {
    environmentId: input.environmentId,
    label: input.target.label,
    displayUrl: input.displayUrl ?? null,
    relayManaged: input.relayManaged ?? false,
    pinned: false,
    entry: {
      target: input.target,
      profile: input.profile ?? Option.none(),
      ...(input.alternateRoutes ? { alternateRoutes: input.alternateRoutes } : {}),
      enabled: input.enabled ?? true,
      ...(input.unsupportedReason !== undefined
        ? { unsupportedReason: input.unsupportedReason }
        : {}),
    },
    connection: {
      phase: input.phase ?? "connected",
      error: null,
      traceId: null,
      ...(input.awaitingApproval ? { awaitingApproval: true as const } : {}),
    },
    serverConfig: input.serverConfig ?? null,
    refusedRouteIds: [],
  };
}

function makeProject(
  environmentId: EnvironmentId,
  id: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject {
  return {
    environmentId,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/work/${id}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeThread(
  environmentId: EnvironmentId,
  projectId: string,
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    ...makeThreadFixture({
      environmentId,
      projectId: ProjectId.make(projectId),
      id: ThreadId.make(id),
      title: id,
    }),
    updatedAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeRuntime(status: NonNullable<EnvironmentThreadShell["runtime"]>["status"]) {
  return {
    status,
    activeRunId: status === "idle" ? null : RunId.make("run-1"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
}

function makeTailscaleRoute(environmentId: EnvironmentId, label: string): ConnectionRoute {
  return {
    target: new BearerConnectionTarget({
      environmentId,
      label,
      connectionId: "ts-1",
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: "ts-1",
        environmentId,
        label,
        httpBaseUrl: "https://box.tailnet.ts.net/",
        wsBaseUrl: "wss://box.tailnet.ts.net/",
        network: "tailscale",
      }),
    ),
  };
}

function makeRelayRoute(environmentId: EnvironmentId, label: string): ConnectionRoute {
  return {
    target: new RelayConnectionTarget({
      environmentId,
      label,
    }),
    profile: Option.none(),
  };
}

describe("resolveMachineRoute", () => {
  it("reports the actual active transport for multi-route environments without guessing", () => {
    const tailscale = makeTailscaleRoute(ENV_REMOTE, "HomeStudio");
    const relay = makeRelayRoute(ENV_REMOTE, "HomeStudio");
    const environment = makeEnvPresentation({
      environmentId: ENV_REMOTE,
      target: tailscale.target,
      profile: tailscale.profile,
      alternateRoutes: [relay],
      relayManaged: true,
      phase: "connected",
    });

    expect(
      resolveMachineRoute({
        environment,
        activeTarget: relay.target,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Hosted relay");

    expect(
      resolveMachineRoute({
        environment,
        activeTarget: tailscale.target,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Tailscale");

    expect(
      resolveMachineRoute({
        environment,
        activeTarget: null,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Connected");
  });

  it("distinguishes primary on client host from primary reached remotely", () => {
    const tailnetPrimary = makeEnvPresentation({
      environmentId: ENV_PRIMARY,
      target: new PrimaryConnectionTarget({
        environmentId: ENV_PRIMARY,
        label: "Local",
        httpBaseUrl: "https://my-host.ts.net/",
        wsBaseUrl: "wss://my-host.ts.net/",
      }),
      phase: "connected",
    });
    const publicPrimary = makeEnvPresentation({
      environmentId: ENV_PRIMARY,
      target: new PrimaryConnectionTarget({
        environmentId: ENV_PRIMARY,
        label: "Local",
        httpBaseUrl: "https://code.example.com/",
        wsBaseUrl: "wss://code.example.com/",
      }),
      phase: "connected",
    });

    expect(
      resolveMachineRoute({
        environment: tailnetPrimary,
        activeTarget: tailnetPrimary.entry.target,
        isClientHost: true,
        isWsl: false,
      }),
    ).toBe("This device");

    expect(
      resolveMachineRoute({
        environment: tailnetPrimary,
        activeTarget: tailnetPrimary.entry.target,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Tailscale");

    expect(
      resolveMachineRoute({
        environment: publicPrimary,
        activeTarget: publicPrimary.entry.target,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Remote link");
  });

  it("maps disabled, unsupported, offline, approval, and private-safe SSH routes", () => {
    const sshProfile = new SshConnectionProfile({
      connectionId: "ssh-1",
      environmentId: ENV_SSH,
      label: "Build Box",
      target: { alias: "build", hostname: "10.0.0.5", username: "alice", port: 2222 },
    });
    const sshEnv = makeEnvPresentation({
      environmentId: ENV_SSH,
      target: new SshConnectionTarget({
        environmentId: ENV_SSH,
        label: "Build Box",
        connectionId: "ssh-1",
      }),
      profile: Option.some(sshProfile),
      phase: "connected",
    });

    expect(
      resolveMachineRoute({
        environment: sshEnv,
        activeTarget: sshEnv.entry.target,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("SSH");

    expect(
      resolveMachineRoute({
        environment: makeEnvPresentation({
          environmentId: ENV_DISABLED,
          target: sshEnv.entry.target,
          enabled: false,
          phase: "connected",
        }),
        activeTarget: sshEnv.entry.target,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Disabled");

    expect(
      resolveMachineRoute({
        environment: makeEnvPresentation({
          environmentId: ENV_UNSUPPORTED,
          target: sshEnv.entry.target,
          enabled: false,
          unsupportedReason: "Update required",
          phase: "unsupported",
        }),
        activeTarget: null,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Client not supported");

    expect(
      resolveMachineRoute({
        environment: makeEnvPresentation({
          environmentId: ENV_REMOTE,
          target: sshEnv.entry.target,
          phase: "offline",
        }),
        activeTarget: null,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Offline");

    expect(
      resolveMachineRoute({
        environment: makeEnvPresentation({
          environmentId: ENV_REMOTE,
          target: sshEnv.entry.target,
          phase: "reconnecting",
          awaitingApproval: true,
        }),
        activeTarget: null,
        isClientHost: false,
        isWsl: false,
      }),
    ).toBe("Waiting for approval");
  });
});

describe("resolveMachineLabel", () => {
  it("falls back to private-safe labels instead of exposing urls, credentials, or ids", () => {
    const sshProfile = new SshConnectionProfile({
      connectionId: "ssh-1",
      environmentId: ENV_SSH,
      label: "alice@build-box",
      target: { alias: "build", hostname: "build-box", username: "alice", port: 22 },
    });
    expect(
      resolveMachineLabel({
        environment: makeEnvPresentation({
          environmentId: ENV_SSH,
          target: new SshConnectionTarget({
            environmentId: ENV_SSH,
            label: "alice@build-box",
            connectionId: "ssh-1",
          }),
          profile: Option.some(sshProfile),
        }),
        descriptor: null,
        isPrimary: false,
        isWsl: false,
        wslDistribution: null,
      }),
    ).toBe("SSH host");

    expect(
      resolveMachineLabel({
        environment: makeEnvPresentation({
          environmentId: ENV_REMOTE,
          target: new RelayConnectionTarget({
            environmentId: ENV_REMOTE,
            label: "https://secret@example.com/pair?token=abc",
          }),
        }),
        descriptor: makeDescriptor(ENV_REMOTE, { label: ENV_REMOTE }),
        isPrimary: false,
        isWsl: false,
        wslDistribution: null,
      }),
    ).toBe("Remote machine");

    expect(
      resolveMachineLabel({
        environment: makeEnvPresentation({
          environmentId: ENV_PRIMARY,
          target: new PrimaryConnectionTarget({
            environmentId: ENV_PRIMARY,
            label: "Local",
            httpBaseUrl: "http://127.0.0.1:3773/",
            wsBaseUrl: "ws://127.0.0.1:3773/",
          }),
        }),
        descriptor: makeDescriptor(ENV_PRIMARY, { label: "Local environment" }),
        isPrimary: true,
        isWsl: false,
        wslDistribution: null,
      }),
    ).toBe("Primary server");

    expect(
      resolveMachineLabel({
        environment: makeEnvPresentation({
          environmentId: ENV_WSL,
          target: new BearerConnectionTarget({
            environmentId: ENV_WSL,
            label: "   ",
            connectionId: "local:wsl:Ubuntu",
          }),
        }),
        descriptor: null,
        isPrimary: false,
        isWsl: true,
        wslDistribution: "Ubuntu",
      }),
    ).toBe("WSL (Ubuntu)");
  });
});

describe("buildMachines", () => {
  it("handles primary WSL on desktop, remote per-machine OS, offline descriptor, and disabled isolation", () => {
    const primaryEnv = makeEnvPresentation({
      environmentId: ENV_PRIMARY,
      target: new PrimaryConnectionTarget({
        environmentId: ENV_PRIMARY,
        label: "Local",
        httpBaseUrl: "http://127.0.0.1:3773/",
        wsBaseUrl: "ws://127.0.0.1:3773/",
      }),
      phase: "connected",
    });
    const wslEnv = makeEnvPresentation({
      environmentId: ENV_WSL,
      target: new BearerConnectionTarget({
        environmentId: ENV_WSL,
        label: "Ubuntu",
        connectionId: "local:wsl:default",
      }),
      displayUrl: "http://127.0.0.1:4100/",
      phase: "connected",
    });
    const relayEnv = makeEnvPresentation({
      environmentId: ENV_REMOTE,
      target: new RelayConnectionTarget({
        environmentId: ENV_REMOTE,
        label: "Dev PC",
      }),
      phase: "offline",
    });
    const disabledEnv = makeEnvPresentation({
      environmentId: ENV_DISABLED,
      target: new RelayConnectionTarget({
        environmentId: ENV_DISABLED,
        label: "Old Box",
      }),
      enabled: false,
      phase: "connected",
    });

    const bootstraps: readonly DesktopEnvironmentBootstrap[] = [
      {
        id: "wsl:default",
        label: "Ubuntu",
        runningDistro: "Debian",
        httpBaseUrl: "http://127.0.0.1:4100/",
        wsBaseUrl: "ws://127.0.0.1:4100/",
        bootstrapToken: "tok",
      },
    ];

    const result = buildMachines({
      environments: [disabledEnv, relayEnv, wslEnv, primaryEnv],
      projects: [makeProject(ENV_DISABLED, "stale-proj"), makeProject(ENV_REMOTE, "studio-proj")],
      visibleThreads: [
        makeThread(ENV_DISABLED, "stale-proj", "stale-thread", {
          runtime: makeRuntime("running"),
        }),
      ],
      delegatedUnderParent: new Set(),
      activeTargetsById: new Map([
        [ENV_PRIMARY, primaryEnv.entry.target],
        [ENV_WSL, wslEnv.entry.target],
        [ENV_DISABLED, disabledEnv.entry.target],
      ]),
      descriptorsById: new Map([
        [
          ENV_PRIMARY,
          makeDescriptor(EnvironmentId.make(PRIMARY_LOCAL_ENVIRONMENT_ID), {
            label: "Dev PC",
            platform: { os: "windows", arch: "x64", machine: "desktop" },
          }),
        ],
        [
          ENV_REMOTE,
          makeDescriptor(ENV_REMOTE, {
            label: "Studio",
            platform: { os: "darwin", arch: "arm64", machine: "mac-studio" },
          }),
        ],
      ]),
      clientHostEnvironmentIds: new Set([ENV_PRIMARY]),
      isDesktopRenderer: true,
      bootstraps,
      primaryRunningDistro: "Ubuntu",
    });

    expect(result.primary?.id).toBe(ENV_PRIMARY);
    expect(result.machines.map((m) => m.id)).toEqual([
      ENV_PRIMARY,
      ENV_WSL,
      ENV_REMOTE,
      ENV_DISABLED,
    ]);

    const [primary, wsl, remote, disabled] = result.machines;
    expect(primary).toMatchObject({
      label: "Dev PC",
      platform: "Linux · WSL (Ubuntu)",
      kind: "wsl",
      route: "This device",
      connected: true,
    });
    expect(wsl).toMatchObject({
      platform: "Linux · WSL (Debian)",
      kind: "wsl",
      route: "WSL",
      connected: true,
    });
    expect(remote).toMatchObject({
      label: "Dev PC · 2",
      platform: "macOS",
      kind: "studio",
      route: "Offline",
      connected: false,
      projects: [expect.objectContaining({ id: "studio-proj" })],
    });
    expect(disabled).toMatchObject({
      connected: false,
      route: "Disabled",
      running: 0,
      projects: [],
      threads: [],
    });

    const remoteViewer = buildMachines({
      environments: [primaryEnv],
      projects: [],
      visibleThreads: [],
      delegatedUnderParent: new Set(),
      activeTargetsById: new Map([[ENV_PRIMARY, primaryEnv.entry.target]]),
      descriptorsById: new Map(),
      clientHostEnvironmentIds: new Set(),
      isDesktopRenderer: false,
      bootstraps,
      primaryRunningDistro: "Ubuntu",
    });
    expect(remoteViewer.machines[0]).toMatchObject({
      label: "Primary server",
      platform: "Unknown",
      kind: "server",
      route: "This device",
    });
  });

  it("ranks active top-level visible non-archived work first and excludes archived or child work", () => {
    const env = makeEnvPresentation({
      environmentId: ENV_REMOTE,
      target: new RelayConnectionTarget({ environmentId: ENV_REMOTE, label: "Box" }),
      phase: "connected",
    });

    const projects: readonly EnvironmentProject[] = [
      makeProject(ENV_REMOTE, "archived-proj", {
        archivedAt: "2026-02-01T00:00:00.000Z",
        updatedAt: "2026-02-01T00:00:00.000Z",
      }),
      makeProject(ENV_REMOTE, "recent-settled-proj", {
        updatedAt: "2026-02-02T00:00:00.000Z",
      }),
      makeProject(ENV_REMOTE, "scratch-idle", {
        isScratch: true,
        updatedAt: "2026-02-03T00:00:00.000Z",
      }),
      makeProject(ENV_REMOTE, "active-proj", {
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ];

    const threads: readonly EnvironmentThreadShell[] = [
      makeThread(ENV_REMOTE, "archived-proj", "t-in-archived-proj", {
        runtime: makeRuntime("running"),
        updatedAt: "2026-02-05T00:00:00.000Z",
      }),
      makeThread(ENV_REMOTE, "recent-settled-proj", "t-archived", {
        archivedAt: "2026-02-05T00:00:00.000Z",
        runtime: makeRuntime("running"),
        updatedAt: "2026-02-05T00:00:00.000Z",
      }),
      makeThread(ENV_REMOTE, "recent-settled-proj", "t-subagent", {
        lineage: {
          rootThreadId: ThreadId.make("t-settled"),
          parentThreadId: ThreadId.make("t-settled"),
          relationshipToParent: "subagent",
        },
        runtime: makeRuntime("running"),
        updatedAt: "2026-02-05T00:00:00.000Z",
      }),
      makeThread(ENV_REMOTE, "recent-settled-proj", "t-delegated", {
        runtime: makeRuntime("running"),
        updatedAt: "2026-02-05T00:00:00.000Z",
      }),
      makeThread(ENV_REMOTE, "recent-settled-proj", "t-settled", {
        settledAt: "2026-02-04T00:00:00.000Z",
        updatedAt: "2026-02-04T00:00:00.000Z",
      }),
      makeThread(ENV_REMOTE, "recent-settled-proj", "t-reopened", {
        settledAt: "2026-01-10T00:00:00.000Z",
        settledOverride: "active",
        updatedAt: "2026-01-10T00:00:00.000Z",
      }),
      makeThread(ENV_REMOTE, "scratch-idle", "t-scratch-idle", {
        updatedAt: "2026-02-03T00:00:00.000Z",
      }),
      makeThread(ENV_REMOTE, "active-proj", "t-active", {
        runtime: makeRuntime("running"),
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ];

    const result = buildMachines({
      environments: [env],
      projects,
      visibleThreads: threads,
      delegatedUnderParent: new Set([
        threadKey({ environmentId: ENV_REMOTE, threadId: ThreadId.make("t-delegated") }),
      ]),
      activeTargetsById: new Map([[ENV_REMOTE, env.entry.target]]),
      descriptorsById: new Map(),
      clientHostEnvironmentIds: new Set(),
      isDesktopRenderer: false,
      bootstraps: [],
      primaryRunningDistro: null,
    });

    expect(result.primary).toBeNull();
    const machine = result.machines[0]!;
    expect(machine.running).toBe(1);
    expect(machine.projects.map((p) => p.id)).toEqual([
      "active-proj",
      "recent-settled-proj",
      "scratch-idle",
    ]);
    expect(machine.threads.map((t) => t.id)).toEqual([
      "t-active",
      "t-scratch-idle",
      "t-reopened",
      "t-settled",
    ]);
  });
});
