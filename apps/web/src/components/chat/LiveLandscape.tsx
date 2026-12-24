import { useState, useSyncExternalStore } from "react";

function subscribeToVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

export function useLiveMotion(working: boolean, finished: boolean, hidden: boolean) {
  const visible = useSyncExternalStore(
    subscribeToVisibility,
    () => !document.hidden,
    () => false,
  );
  const [paused, setPaused] = useState(false);
  return {
    paused,
    toggle: () => setPaused((value) => !value),
    state: finished ? "finished" : working && visible && !hidden && !paused ? "running" : "paused",
  };
}
