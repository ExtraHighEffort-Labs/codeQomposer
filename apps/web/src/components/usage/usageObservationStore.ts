import type { EnvironmentId } from "@t3tools/contracts";
import {
  decodeEnvironmentObservations,
  getSafeLocalStorage,
  readEnvironmentObservations,
  removeEnvironmentObservations,
  USAGE_OBSERVATIONS_STORAGE_PREFIX,
  writeEnvironmentObservations,
  type UsageObservationEnvState,
  EMPTY_USAGE_OBSERVATION_ENV_STATE,
} from "./usageObservations.logic";
const envCache = new Map<string, UsageObservationEnvState>();
const listenersByEnv = new Map<string, Set<() => void>>();
let storageListenerAttached = false;

function notifyEnvironment(environmentId: string): void {
  const listeners = listenersByEnv.get(environmentId);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

export function readCachedEnvironment(environmentId: string): UsageObservationEnvState {
  const cached = envCache.get(environmentId);
  if (cached !== undefined) return cached;
  const loaded = readEnvironmentObservations(getSafeLocalStorage(), environmentId);
  envCache.set(environmentId, loaded);
  return loaded;
}

export function commitEnvironment(environmentId: string, next: UsageObservationEnvState): void {
  envCache.set(environmentId, next);
  writeEnvironmentObservations(getSafeLocalStorage(), environmentId, next);
  notifyEnvironment(environmentId);
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key === null) {
    const affected = [...new Set([...envCache.keys(), ...listenersByEnv.keys()])];
    envCache.clear();
    for (const environmentId of affected) notifyEnvironment(environmentId);
    return;
  }
  if (!event.key.startsWith(USAGE_OBSERVATIONS_STORAGE_PREFIX)) return;
  let environmentId: string;
  try {
    environmentId = decodeURIComponent(event.key.slice(USAGE_OBSERVATIONS_STORAGE_PREFIX.length));
  } catch {
    return;
  }
  envCache.set(environmentId, decodeEnvironmentObservations(event.newValue));
  notifyEnvironment(environmentId);
}

function ensureStorageListener(): void {
  if (storageListenerAttached) return;
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  window.addEventListener("storage", handleStorageEvent);
  storageListenerAttached = true;
}

function maybeDetachStorageListener(): void {
  if (!storageListenerAttached || listenersByEnv.size > 0) return;
  if (typeof window === "undefined" || typeof window.removeEventListener !== "function") return;
  window.removeEventListener("storage", handleStorageEvent);
  storageListenerAttached = false;
}

export function subscribeEnvironment(environmentId: string, onChange: () => void): () => void {
  ensureStorageListener();
  let listeners = listenersByEnv.get(environmentId);
  if (!listeners) {
    listeners = new Set();
    listenersByEnv.set(environmentId, listeners);
  }
  listeners.add(onChange);
  return () => {
    const current = listenersByEnv.get(environmentId);
    if (!current) return;
    current.delete(onChange);
    if (current.size === 0) {
      listenersByEnv.delete(environmentId);
      maybeDetachStorageListener();
    }
  };
}

export function clearUsageObservations(environmentId: EnvironmentId): void {
  envCache.set(environmentId, EMPTY_USAGE_OBSERVATION_ENV_STATE);
  removeEnvironmentObservations(getSafeLocalStorage(), environmentId);
  notifyEnvironment(environmentId);
}
