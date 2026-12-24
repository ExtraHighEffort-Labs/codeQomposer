export const THREAD_SNAPSHOT_IDLE_TTL_MS = 5 * 60_000;
/** Maximum idle thread snapshots retained in memory per registry for warm switching. */
export const THREAD_RESUME_CACHE_MAX_IDLE_THREADS = 12;
/** Minimum recent idle threads kept even when large, so rapid A->B->A switching stays warm. */
export const THREAD_RESUME_CACHE_MIN_IDLE_THREADS = 2;
/** Total turn-item budget across idle cached threads beyond the minimum warm pair. */
export const THREAD_RESUME_CACHE_MAX_IDLE_TURN_ITEMS = 4_000;
