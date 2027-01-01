import type { HeadroomSettings, HostResourcesSnapshot } from "@t3tools/contracts";

const MiB = 1024 * 1024;

export interface HeadroomLimits {
  readonly maxAgents: number;
  readonly maxHeavyJobs: number;
  /** Ceiling the OS enforces on one heavy job, not room it needs to start. */
  readonly memoryMiB: number;
  readonly reservedMiB: number;
  /** Room above the reserve that another heavy job needs. Its cap can be higher or lower. */
  readonly heavyStartMiB: number;
  readonly cpuPercent: number;
  readonly cpuCount: number;
  readonly prioritizeActiveProject: boolean;
}

const MIN_JOB_MIB = 1536;
const FULL_JOB_MIB = 4096;
const MIB_PER_WORKER = 768;

const profiles = {
  lightweight: {
    maxAgents: 3,
    maxHeavyJobs: 1,
    memoryMiB: 2048,
    heavyStartMiB: MIN_JOB_MIB,
    reservedMiB: 4096,
    cpuPercent: 65,
  },
  balanced: {
    maxAgents: 6,
    maxHeavyJobs: 2,
    memoryMiB: 4096,
    heavyStartMiB: MIN_JOB_MIB,
    reservedMiB: 3072,
    cpuPercent: 80,
  },
  performance: {
    maxAgents: 12,
    maxHeavyJobs: 4,
    memoryMiB: 8192,
    heavyStartMiB: MIN_JOB_MIB,
    reservedMiB: 2048,
    cpuPercent: 90,
  },
} as const;

export interface Occupancy {
  agents: number;
  heavy: number;
  allocatedMiB: number;
  freshMiB: number;
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.max(minimum, Math.min(maximum, value));

// A live reading already accounts for resident jobs. Don't subtract their limits twice.
const roomMiB = (host: HostResourcesSnapshot, used: Occupancy) =>
  Math.min(
    Math.floor(host.availableMemoryBytes / MiB) - used.freshMiB,
    Math.floor(host.totalMemoryBytes / MiB) - used.allocatedMiB,
  );

/**
 * One job never takes over half of what is free unless a full-size job needs it, so a second can
 * follow. Every step here must keep the cap from falling as free memory rises.
 */
function adaptiveLimits(
  total: number,
  cores: number,
  host: HostResourcesSnapshot,
  used: Occupancy,
  aged: boolean,
  enabled: boolean,
): HeadroomLimits {
  const maxHeavyJobs = clamp(Math.min(Math.floor(cores / 4), Math.floor(total / 8192)), 1, 6);
  const largestMiB = clamp(Math.floor(total / 5), 256, 8192);
  const smallestMiB = Math.min(MIN_JOB_MIB, largestMiB);
  const fullMiB = Math.min(FULL_JOB_MIB, largestMiB);
  const available = Math.floor(host.availableMemoryBytes / MiB);
  const reservedMiB = Math.min(
    clamp(Math.floor(available / 4), 2048, 4096),
    Math.max(256, Math.floor(total / 4)),
  );
  const usable = roomMiB(host, used) - reservedMiB;
  const shareMiB = maxHeavyJobs > 1 ? Math.floor(usable / 2) : usable;
  // With Headroom off a job starts whatever is free, so a cap sized to that would only kill it.
  const memoryMiB = enabled
    ? clamp(Math.min(usable, Math.max(fullMiB, shareMiB)), smallestMiB, largestMiB)
    : largestMiB;
  // A job that runs for hours must not hold back an old wait that a smaller cap would fit.
  const nextMiB = aged ? Math.max(smallestMiB, Math.floor(fullMiB / 2)) : fullMiB;
  const cpuCount = Math.floor((cores * 80) / (100 * maxHeavyJobs));
  return {
    maxAgents: clamp(Math.min(cores, Math.floor(total / 2048)), 1, 24),
    maxHeavyJobs,
    memoryMiB,
    reservedMiB,
    heavyStartMiB: used.heavy === 0 ? smallestMiB : nextMiB,
    cpuPercent: 80,
    // A smaller cap cannot hold as many workers.
    cpuCount: Math.max(1, Math.min(cpuCount, Math.floor(memoryMiB / MIB_PER_WORKER))),
    prioritizeActiveProject: true,
  };
}

/** Adaptive depends on the work already running and the wait's age, so read it for each request. */
export function headroomLimits(
  config: HeadroomSettings,
  host: HostResourcesSnapshot,
  used: Occupancy,
  aged = false,
): HeadroomLimits {
  const total = Math.max(512, Math.floor(host.totalMemoryBytes / MiB));
  const cores = Math.max(1, host.cpuCount);
  const preset = config.preset;
  if (preset === "adaptive") {
    return adaptiveLimits(total, cores, host, used, aged, config.enabled);
  }
  const profile = preset === "custom" ? config : profiles[preset];
  const reservedMiB =
    preset === "custom"
      ? profile.reservedMiB
      : Math.min(profile.reservedMiB, Math.floor(total / 3));
  const memoryMiB =
    preset === "custom"
      ? profile.memoryMiB
      : Math.min(profile.memoryMiB, Math.max(256, Math.floor((total - reservedMiB) / 2)));
  const firstMiB = Math.min(profile.heavyStartMiB, memoryMiB);
  return {
    maxAgents: profile.maxAgents,
    maxHeavyJobs: profile.maxHeavyJobs,
    memoryMiB,
    reservedMiB,
    // The first job never waits for its whole cap. One beside it needs room for a full-size job.
    heavyStartMiB:
      used.heavy === 0 ? firstMiB : Math.max(firstMiB, Math.min(FULL_JOB_MIB, memoryMiB)),
    cpuPercent: profile.cpuPercent,
    cpuCount: Math.max(1, Math.floor((cores * profile.cpuPercent) / (100 * profile.maxHeavyJobs))),
    prioritizeActiveProject: preset !== "custom" || config.prioritizeActiveProject,
  };
}

// Rounded away from each other, so a wait never shows as much available as needed.
const availableGb = (mib: number) => (Math.floor((Math.max(0, mib) * 10) / 1024) / 10).toFixed(1);
const neededGb = (mib: number) => (Math.ceil((mib * 10) / 1024) / 10).toFixed(1);

// Charge each newly granted lease immediately. The OS sample can predate the entire burst.
export function waitReason(
  kind: "heavy" | "agent",
  host: HostResourcesSnapshot,
  limits: HeadroomLimits,
  used: Occupancy,
  override: boolean,
): string | undefined {
  const heavy = kind === "heavy";
  const active = heavy ? used.heavy : used.agents;
  const max = heavy ? limits.maxHeavyJobs : limits.maxAgents;
  if (active >= max + (override ? 1 : 0)) {
    const slot = heavy ? "heavy job" : "agent";
    return `${active}/${max} ${slot} ${max === 1 ? "slot" : "slots"} in use · starts automatically`;
  }
  const room = roomMiB(host, used);
  const reserve = override ? Math.min(limits.reservedMiB, 512) : limits.reservedMiB;
  const start = heavy
    ? Math.min(limits.heavyStartMiB, override ? limits.memoryMiB : Infinity)
    : 128;
  if (room < reserve + start) {
    const held =
      used.freshMiB > 0 ? ` · ${neededGb(used.freshMiB)} GB held for work that just started` : "";
    return `Needs more free memory · ${availableGb(room)} GB available, ${neededGb(reserve + start)} GB required (${neededGb(reserve)} GB reserve + ${neededGb(start)} GB to start)${held} · starts automatically`;
  }
  if (!override && host.cpuUtilization !== null && host.cpuUtilization * 100 >= limits.cpuPercent) {
    return `CPU at ${Math.round(host.cpuUtilization * 100)}% · target ${limits.cpuPercent}% · starts automatically`;
  }
  return undefined;
}
