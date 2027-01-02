/**
 * Registers the web app's worker, which shows alerts and the reconnecting page.
 *
 * Pages opened over plain HTTP have no service workers, and private windows can refuse one. The app
 * runs without it there, so neither is an error.
 */
export async function registerPwaWorker(
  serviceWorker: Pick<ServiceWorkerContainer, "register"> | undefined,
): Promise<ServiceWorkerRegistration | null> {
  try {
    // Web Push registers this same address; a query or option here would make the two replace each other.
    return (await serviceWorker?.register("/sw.js")) ?? null;
  } catch {
    return null;
  }
}
