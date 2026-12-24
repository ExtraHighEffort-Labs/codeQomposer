import type { EnvironmentId } from "@t3tools/contracts";

const cleanups = new Set<(environmentId: EnvironmentId) => void>();

/**
 * For stores that read the connection runtime: `platform.ts` builds that runtime, so it cannot
 * import them, and an import() there scatters the main bundle into more startup chunks.
 */
export function onEnvironmentDataCleared(cleanup: (environmentId: EnvironmentId) => void): void {
  cleanups.add(cleanup);
}

export function clearRegisteredEnvironmentData(environmentId: EnvironmentId): void {
  for (const cleanup of cleanups) cleanup(environmentId);
}
