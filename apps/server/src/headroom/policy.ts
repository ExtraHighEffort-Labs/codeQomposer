import type { HeadroomSettings, HostResourcesSnapshot } from "@t3tools/contracts";

const MiB = 1024 * 1024;

export interface HeadroomLimits {
  readonly maxAgents: number;
  readonly maxHeavyJobs: number;
  readonly memoryMiB: number;
  readonly reservedMiB: number;
  readonly cpuPercent: number;
  readonly cpuCount: number;
  readonly prioritizeActiveProject: boolean;
}

const profiles = {
  lightweight: {
    maxAgents: 3,
    maxHeavyJobs: 1,
    memoryMiB: 2048,
    reservedMiB: 4096,
    cpuPercent: 65,
  },
  balanced: { maxAgents: 6, maxHeavyJobs: 2, memoryMiB: 4096, reservedMiB: 8192, cpuPercent: 80 },
  performance: {
    maxAgents: 12,
    maxHeavyJobs: 4,
    memoryMiB: 8192,
    reservedMiB: 8192,
    cpuPercent: 90,
  },
} as const;

export function headroomLimits(
  config: HeadroomSettings,
  host: HostResourcesSnapshot,
): HeadroomLimits {
  const total = Math.max(512, Math.floor(host.totalMemoryBytes / MiB));
  const cores = Math.max(1, host.cpuCount);
  const preset = config.preset;
  const profile =
    preset === "custom"
      ? config
      : preset === "adaptive"
        ? {
            maxAgents: Math.max(1, Math.min(24, cores, Math.floor(total / 2048))),
            maxHeavyJobs: Math.max(1, Math.min(6, Math.floor(cores / 4), Math.floor(total / 8192))),
            memoryMiB: Math.max(256, Math.min(8192, Math.floor(total / 5))),
            reservedMiB: Math.max(256, Math.min(8192, Math.floor(total / 4))),
            cpuPercent: 80,
          }
        : profiles[preset];
  const reservedMiB =
    preset === "custom"
      ? profile.reservedMiB
      : Math.min(profile.reservedMiB, Math.floor(total / 3));
  const memoryMiB =
    preset === "custom"
      ? profile.memoryMiB
      : Math.min(profile.memoryMiB, Math.max(256, Math.floor((total - reservedMiB) / 2)));
  return {
    maxAgents: profile.maxAgents,
    maxHeavyJobs: profile.maxHeavyJobs,
    memoryMiB,
    reservedMiB,
    cpuPercent: profile.cpuPercent,
    cpuCount: Math.max(1, Math.floor((cores * profile.cpuPercent) / (100 * profile.maxHeavyJobs))),
    prioritizeActiveProject: preset !== "custom" || config.prioritizeActiveProject,
  };
}

export interface Occupancy {
  agents: number;
  heavy: number;
  allocatedMiB: number;
  freshMiB: number;
}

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
  const available = Math.floor(host.availableMemoryBytes / MiB);
  const total = Math.floor(host.totalMemoryBytes / MiB);
  // A live reading already accounts for resident jobs. Don't subtract their limits twice.
  const room = Math.min(available - used.freshMiB, total - used.allocatedMiB);
  const reserve = override ? Math.min(limits.reservedMiB, 512) : limits.reservedMiB;
  if (room < reserve + (heavy ? limits.memoryMiB : 128)) {
    return `Low memory · ${Math.max(0, room)} MiB available · starts automatically`;
  }
  if (!override && host.cpuUtilization !== null && host.cpuUtilization * 100 >= limits.cpuPercent) {
    return `CPU at ${Math.round(host.cpuUtilization * 100)}% · target ${limits.cpuPercent}% · starts automatically`;
  }
  return undefined;
}
