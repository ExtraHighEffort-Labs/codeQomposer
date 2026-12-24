import {
  type ConnectionRoute,
  type ConnectionTarget,
  connectionRouteId,
  connectionRouteKind,
  connectionRoutes,
} from "@t3tools/client-runtime/connection";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/shell";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import {
  resolveThreadActivityTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  type DesktopEnvironmentBootstrap,
  type DesktopSshEnvironmentTarget,
  type EnvironmentId,
  type ExecutionEnvironmentDescriptor,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { mSource, msg } from "gt-react";

import {
  desktopLocalBackendId,
  isDesktopLocalConnectionTarget,
} from "../../connection/desktopLocal";
import type { MessageResolver } from "../../i18n/messages";
import type { EnvironmentPresentation } from "../../state/environments";
import { wslDistributionOf } from "../ProjectFolderPicker.logic";
import type { Machine, MachineArtKind } from "./types";

const GENERIC_LOCAL_ENVIRONMENT_LABELS = new Set(["local", "local environment"]);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const USERINFO_PREFIX_PATTERN = /^[^\s@:]+:[^\s@]+@/;
const USER_AT_HOST_PATTERN =
  /^[^\s@]+@(?:(?:\d{1,3}(?:\.\d{1,3}){3}|[^\s@]+\.[^\s@]+|\[[^\]]+\])(?::\d+)?|[^\s@:]+:\d+)$/;

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function formatSshTarget(target: DesktopSshEnvironmentTarget): string {
  const authority = target.username ? `${target.username}@${target.hostname}` : target.hostname;
  return target.port ? `${authority}:${target.port}` : authority;
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

function sanitizeMachineLabel(
  raw: string | null | undefined,
  options: {
    readonly environmentId: EnvironmentId;
    readonly displayUrl: string | null;
    readonly isPrimary: boolean;
    readonly sshTarget: DesktopSshEnvironmentTarget | null;
  },
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed === options.environmentId) return null;
  if (CONTROL_CHAR_PATTERN.test(trimmed)) return null;
  if (trimmed.includes("://") || /[?#]/.test(trimmed)) return null;
  if (USERINFO_PREFIX_PATTERN.test(trimmed) || USER_AT_HOST_PATTERN.test(trimmed)) return null;
  if (options.displayUrl !== null) {
    const normalizedLabel = stripTrailingSlashes(trimmed).toLowerCase();
    const normalizedUrl = stripTrailingSlashes(options.displayUrl).toLowerCase();
    if (normalizedLabel === normalizedUrl) return null;
  }
  if (options.sshTarget !== null) {
    const lower = trimmed.toLowerCase();
    const withPort = formatSshTarget(options.sshTarget).toLowerCase();
    const withoutPort = (
      options.sshTarget.username
        ? `${options.sshTarget.username}@${options.sshTarget.hostname}`
        : ""
    ).toLowerCase();
    if (lower === withPort || (withoutPort !== "" && lower === withoutPort)) {
      return null;
    }
  }
  if (options.isPrimary && GENERIC_LOCAL_ENVIRONMENT_LABELS.has(trimmed.toLowerCase())) {
    return null;
  }
  return trimmed;
}

export function resolveMachineLabel(
  input: {
    readonly environment: EnvironmentPresentation;
    readonly descriptor: ExecutionEnvironmentDescriptor | null;
    readonly isPrimary: boolean;
    readonly isWsl: boolean;
    readonly wslDistribution: string | null;
  },
  resolve: MessageResolver = mSource,
): string {
  const profile = Option.getOrNull(input.environment.entry.profile);
  const sshTarget = profile?._tag === "SshConnectionProfile" ? profile.target : null;
  const options = {
    environmentId: input.environment.environmentId,
    displayUrl: input.environment.displayUrl,
    isPrimary: input.isPrimary,
    sshTarget,
  };
  for (const candidate of [
    input.environment.label,
    input.environment.serverConfig?.environment.label,
    input.descriptor?.label,
  ]) {
    const safe = sanitizeMachineLabel(candidate, options);
    if (safe !== null) return safe;
  }
  if (input.isPrimary) return resolve(msg("Primary server"));
  if (input.isWsl) {
    return input.wslDistribution ? resolve(msg`WSL (${{ distro: input.wslDistribution }})`) : "WSL";
  }
  if (input.environment.entry.target._tag === "SshConnectionTarget") {
    return resolve(msg("SSH host"));
  }
  return resolve(msg("Remote machine"));
}

export function resolveMachinePlatform(
  input: {
    readonly environment: EnvironmentPresentation;
    readonly descriptor: ExecutionEnvironmentDescriptor | null;
    readonly isWsl: boolean;
    readonly wslDistribution: string | null;
  },
  resolve: MessageResolver = mSource,
): string {
  if (input.isWsl) {
    return input.wslDistribution
      ? resolve(msg`Linux · WSL (${{ distro: input.wslDistribution }})`)
      : resolve(msg("Linux · WSL"));
  }
  const os =
    input.environment.serverConfig?.environment.platform.os ??
    input.descriptor?.platform.os ??
    null;
  switch (os) {
    case "darwin":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return resolve(msg("Unknown"));
  }
}

export function resolveMachineKind(input: {
  readonly environment: EnvironmentPresentation;
  readonly descriptor: ExecutionEnvironmentDescriptor | null;
  readonly isWsl: boolean;
}): MachineArtKind {
  if (input.isWsl) return "wsl";
  const machineKind = resolveEnvironmentMachineKind(
    input.environment.serverConfig ??
      (input.descriptor === null ? null : { environment: input.descriptor }),
  );
  switch (machineKind) {
    case "laptop":
      return "laptop";
    case "desktop":
      return "desktop";
    case "mac-studio":
    case "mac-mini":
      return "studio";
    case "linux":
    case "cloud":
    case "server":
      return "server";
  }
}

function labelForRoute(route: ConnectionRoute, resolve: MessageResolver): string {
  if (isDesktopLocalConnectionTarget(route.target)) return "WSL";
  switch (connectionRouteKind(route)) {
    case "relay":
      return resolve(msg("Hosted relay"));
    case "loopback":
      return resolve(msg("This device"));
    case "lan":
      return "LAN";
    case "tailnet":
      return "Tailscale";
    case "vpn":
      return "VPN";
    case "ssh":
      return "SSH";
    case "public":
      return resolve(msg("Remote link"));
  }
}

function labelForTargetWithoutProfile(
  target: ConnectionTarget,
  isClientHost: boolean,
  resolve: MessageResolver,
): string {
  switch (target._tag) {
    case "RelayConnectionTarget":
      return resolve(msg("Hosted relay"));
    case "SshConnectionTarget":
      return "SSH";
    case "PrimaryConnectionTarget":
      return isClientHost
        ? resolve(msg("This device"))
        : labelForRoute({ target, profile: Option.none() }, resolve);
    case "BearerConnectionTarget":
      return isDesktopLocalConnectionTarget(target) ? "WSL" : resolve(msg("Connected"));
  }
}

export function resolveMachineRoute(
  input: {
    readonly environment: EnvironmentPresentation;
    readonly activeTarget: ConnectionTarget | null;
    readonly isClientHost: boolean;
    readonly isWsl: boolean;
  },
  resolve: MessageResolver = mSource,
): string {
  const { entry, connection } = input.environment;
  if (connection.phase === "unsupported") {
    return resolve(msg("Client not supported"));
  }
  if (!entry.enabled) {
    return resolve(msg("Disabled"));
  }
  switch (connection.phase) {
    case "offline":
      return resolve(msg("Offline"));
    case "error":
      return resolve(msg("Connection failed"));
    case "connecting":
      return resolve(msg("Connecting"));
    case "reconnecting":
      return connection.awaitingApproval
        ? resolve(msg("Waiting for approval"))
        : resolve(msg("Reconnecting"));
    case "available":
      return resolve(msg("Not connected"));
    case "connected": {
      const routes = connectionRoutes(entry);
      if (entry.target._tag === "PrimaryConnectionTarget") {
        if (input.isClientHost) return resolve(msg("This device"));
        const effective = input.activeTarget ?? entry.target;
        if (effective._tag === "PrimaryConnectionTarget") {
          return labelForRoute({ target: effective, profile: Option.none() }, resolve);
        }
        const matched = routes.find(
          (route) => connectionRouteId(route.target) === connectionRouteId(effective),
        );
        return matched !== undefined
          ? labelForRoute(matched, resolve)
          : labelForTargetWithoutProfile(effective, false, resolve);
      }
      if (input.activeTarget !== null) {
        const activeId = connectionRouteId(input.activeTarget);
        const matched = routes.find((route) => connectionRouteId(route.target) === activeId);
        return matched !== undefined
          ? labelForRoute(matched, resolve)
          : labelForTargetWithoutProfile(input.activeTarget, input.isClientHost, resolve);
      }
      if (input.isWsl) return "WSL";
      if (routes.length === 1) {
        const only = routes[0]!;
        if (only.target._tag === "BearerConnectionTarget" && Option.isNone(only.profile)) {
          return resolve(msg("Connected"));
        }
        return labelForRoute(only, resolve);
      }
      return resolve(msg("Connected"));
    }
  }
}

function isThreadSettled(thread: EnvironmentThreadShell): boolean {
  return (
    thread.settledOverride === "settled" ||
    (thread.settledOverride === null && thread.settledAt !== null)
  );
}

function threadNeedsAttention(thread: EnvironmentThreadShell): boolean {
  return (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.hasActionableProposedPlan ||
    thread.pendingSubagentRequest != null
  );
}

// Higher tiers rank first: active runtime > waiting on user > unsettled > settled.
function threadJumpPriority(thread: EnvironmentThreadShell): number {
  if (threadRuntimeIsActive(thread.runtime)) return 3;
  if (threadNeedsAttention(thread)) return 2;
  return isThreadSettled(thread) ? 0 : 1;
}

function threadJumpTimestampMs(thread: EnvironmentThreadShell): number {
  return (
    toSortableTimestamp(resolveThreadActivityTimestamp(thread) ?? undefined) ??
    toSortableTimestamp(thread.createdAt) ??
    Number.NEGATIVE_INFINITY
  );
}

function projectOwnTimestampMs(project: EnvironmentProject): number {
  return (
    toSortableTimestamp(project.updatedAt) ??
    toSortableTimestamp(project.createdAt) ??
    Number.NEGATIVE_INFINITY
  );
}

function selectMachineProjectsAndThreads(input: {
  readonly environmentId: EnvironmentId;
  readonly enabled: boolean;
  readonly projects: readonly EnvironmentProject[];
  readonly visibleThreads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
}): {
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly running: number;
} {
  if (!input.enabled) {
    return { projects: [], threads: [], running: 0 };
  }

  const archivedProjectIds = new Set<string>();
  const activeProjects: EnvironmentProject[] = [];
  for (const project of input.projects) {
    if (project.environmentId !== input.environmentId) continue;
    if (project.archivedAt != null) {
      archivedProjectIds.add(project.id);
    } else {
      activeProjects.push(project);
    }
  }

  const rankedThreads = input.visibleThreads
    .filter(
      (thread) =>
        thread.environmentId === input.environmentId &&
        thread.deletedAt === null &&
        thread.archivedAt === null &&
        !archivedProjectIds.has(thread.projectId) &&
        !isShownUnderParent(
          { environmentId: input.environmentId, threadId: thread.id },
          thread.lineage,
          input.delegatedUnderParent,
        ),
    )
    .map((thread) => ({
      thread,
      priority: threadJumpPriority(thread),
      timestampMs: threadJumpTimestampMs(thread),
    }))
    .toSorted(
      (left, right) =>
        right.priority - left.priority ||
        right.timestampMs - left.timestampMs ||
        compareCodeUnits(left.thread.id, right.thread.id),
    );

  const bestThreadByProject = new Map<string, (typeof rankedThreads)[number]>();
  let running = 0;
  for (const entry of rankedThreads) {
    if (threadRuntimeIsActive(entry.thread.runtime)) running += 1;
    if (!bestThreadByProject.has(entry.thread.projectId)) {
      bestThreadByProject.set(entry.thread.projectId, entry);
    }
  }

  const sortedProjects = activeProjects
    .map((project) => {
      const bestThread = bestThreadByProject.get(project.id);
      return {
        project,
        priority: bestThread === undefined ? -1 : bestThread.priority,
        isNotScratch: project.isScratch === true ? 0 : 1,
        timestampMs:
          bestThread === undefined ? projectOwnTimestampMs(project) : bestThread.timestampMs,
        isPinned: project.pinnedAt != null ? 1 : 0,
      };
    })
    .toSorted(
      (left, right) =>
        right.priority - left.priority ||
        right.isNotScratch - left.isNotScratch ||
        right.timestampMs - left.timestampMs ||
        right.isPinned - left.isPinned ||
        compareCodeUnits(left.project.title, right.project.title) ||
        compareCodeUnits(left.project.id, right.project.id),
    )
    .map(({ project }) => project);

  return {
    projects: sortedProjects,
    threads: rankedThreads.map(({ thread }) => thread),
    running,
  };
}

function findDesktopBootstrap(
  environment: EnvironmentPresentation,
  backendId: string | null,
  bootstraps: readonly DesktopEnvironmentBootstrap[],
): DesktopEnvironmentBootstrap | null {
  if (backendId === null) return null;
  return (
    bootstraps.find((candidate) => candidate.id === backendId) ??
    (environment.displayUrl === null
      ? null
      : (bootstraps.find((candidate) => candidate.httpBaseUrl === environment.displayUrl) ?? null))
  );
}

export interface BuildMachinesInput {
  readonly environments: readonly EnvironmentPresentation[];
  readonly projects: readonly EnvironmentProject[];
  readonly visibleThreads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly activeTargetsById: ReadonlyMap<EnvironmentId, ConnectionTarget | null>;
  readonly descriptorsById: ReadonlyMap<EnvironmentId, ExecutionEnvironmentDescriptor | null>;
  readonly clientHostEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly isDesktopRenderer: boolean;
  readonly bootstraps: readonly DesktopEnvironmentBootstrap[];
  readonly primaryRunningDistro: string | null;
  readonly resolve?: MessageResolver;
}

export function buildMachines(input: BuildMachinesInput): {
  readonly machines: readonly Machine[];
  readonly primary: Machine | null;
} {
  const resolve = input.resolve ?? mSource;
  const rankedMachines = input.environments.map((environment) => {
    const { entry, environmentId } = environment;
    const isPrimary = entry.target._tag === "PrimaryConnectionTarget";
    const isDesktopLocal = isDesktopLocalConnectionTarget(entry.target);
    const backendId = desktopLocalBackendId(entry.target);
    const bootstrap = input.isDesktopRenderer
      ? findDesktopBootstrap(environment, backendId, input.bootstraps)
      : null;
    const runningDistro = input.isDesktopRenderer
      ? isPrimary
        ? input.primaryRunningDistro
        : (bootstrap?.runningDistro ?? null)
      : null;
    const wslDistribution = wslDistributionOf(backendId, runningDistro);
    const isWsl = isDesktopLocal || wslDistribution !== null;
    const descriptor = input.descriptorsById.get(environmentId) ?? null;
    const enabled = entry.enabled && entry.unsupportedReason === undefined;
    const connected = enabled && environment.connection.phase === "connected";
    const activeTarget = connected ? (input.activeTargetsById.get(environmentId) ?? null) : null;
    const isClientHost = input.clientHostEnvironmentIds.has(environmentId);

    const { projects, threads, running } = selectMachineProjectsAndThreads({
      environmentId,
      enabled,
      projects: input.projects,
      visibleThreads: input.visibleThreads,
      delegatedUnderParent: input.delegatedUnderParent,
    });

    const machine: Machine = {
      id: environmentId,
      label: resolveMachineLabel(
        { environment, descriptor, isPrimary, isWsl, wslDistribution },
        resolve,
      ),
      environment,
      platform: resolveMachinePlatform(
        { environment, descriptor, isWsl, wslDistribution },
        resolve,
      ),
      kind: resolveMachineKind({ environment, descriptor, isWsl }),
      primary: isPrimary,
      connected,
      route: resolveMachineRoute({ environment, activeTarget, isClientHost, isWsl }, resolve),
      running,
      projects,
      threads,
    };

    return {
      machine,
      sortGroup: isPrimary ? 0 : isDesktopLocal ? 1 : enabled ? 2 : 3,
    };
  });

  rankedMachines.sort(
    (left, right) =>
      left.sortGroup - right.sortGroup ||
      left.machine.label.localeCompare(right.machine.label, undefined, { sensitivity: "base" }) ||
      compareCodeUnits(left.machine.id, right.machine.id),
  );

  const names = new Set<string>();
  const machines = rankedMachines.map(({ machine }) => {
    let label = machine.label;
    let suffix = 2;
    while (names.has(label.toLowerCase())) {
      label = `${machine.label} · ${suffix++}`;
    }
    names.add(label.toLowerCase());
    return label === machine.label ? machine : { ...machine, label };
  });
  return {
    machines,
    primary: machines.find((machine) => machine.primary) ?? null,
  };
}
