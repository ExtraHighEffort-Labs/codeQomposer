// Both synchronous IPC answers last for the window load. Changing the setting relaunches desktop.
const turnedOffAtLoad = new WeakMap<object, boolean>();
const unavailableAtLoad = new WeakMap<object, boolean>();

/** The setting: whether this computer's server is turned off in this desktop app. */
export function isLocalEnvironmentTurnedOff(): boolean {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (!bridge) return false;
  let turnedOff = turnedOffAtLoad.get(bridge);
  if (turnedOff === undefined) {
    turnedOff = bridge.getLocalEnvironmentEnabled() === false;
    turnedOffAtLoad.set(bridge, turnedOff);
  }
  return turnedOff;
}

/**
 * Whether this window opened from startup recovery while this computer's server could not start.
 * It works with saved connections until the next load, as with the server turned off: the answer
 * is read once per load, so the server starting meanwhile changes nothing until the person reloads.
 */
export function isLocalEnvironmentUnavailable(): boolean {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (!bridge) return false;
  let unavailable = unavailableAtLoad.get(bridge);
  if (unavailable === undefined) {
    unavailable = bridge.getLocalEnvironmentUnavailable?.() === true;
    unavailableAtLoad.set(bridge, unavailable);
  }
  return unavailable;
}

/** Whether this window runs without this computer's server: turned off, or unavailable at load. */
export function isLocalEnvironmentDisabled(): boolean {
  return isLocalEnvironmentTurnedOff() || isLocalEnvironmentUnavailable();
}
