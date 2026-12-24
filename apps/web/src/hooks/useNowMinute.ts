import { minuteTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

const subscribeNever = () => () => {};

/** The current minute. While `enabled` is false it never re-renders the caller by itself. */
export function useNowMinute(enabled = true): string {
  return useSyncExternalStore(
    enabled ? minuteTick.subscribe : subscribeNever,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
}
