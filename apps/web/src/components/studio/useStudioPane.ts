import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isStudioPaneSurface,
  studioPaneExit,
  studioPaneOf,
  withStudioPane,
} from "@t3tools/client-runtime/state/panel-navigation";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { type RouterHistory, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";

function paneStore(history: RouterHistory) {
  let thread = studioPaneOf(history.location.state);
  return {
    subscribe: history.subscribe,
    read: () => {
      // The address changes before the next page shows, and until then this one stays as it is.
      if (history.location.pathname.startsWith("/projects/"))
        thread = studioPaneOf(history.location.state);
      return thread;
    },
  };
}

/**
 * The chat whose panel shows beside the Team chat. It is kept in the page's history entry, so Back
 * returns to the Team chat, and Back from a chat opened from the panel returns to the panel.
 */
export function useStudioPane(environmentId: EnvironmentId) {
  const { history } = useRouter();
  const [store] = useState(() => paneStore(history));
  const threadId = useSyncExternalStore(store.subscribe, store.read);
  const threadRef =
    threadId === null ? null : scopeThreadRef(environmentId, ThreadId.make(threadId));
  const surface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, threadRef),
  );
  const beside =
    threadRef && surface && isStudioPaneSurface(surface) ? { threadRef, surface } : null;
  const opener = useRef<HTMLElement | null>(null);
  const afterClose = useRef<(() => void) | null>(null);
  const leaving = useRef<string | undefined>(undefined);

  function open(thread: ThreadId, from?: HTMLElement | null) {
    if (thread === threadId) return;
    const { href, state } = history.location;
    if (threadId === null) {
      const active = from ?? document.activeElement;
      opener.current = active instanceof HTMLElement ? active : null;
      history.push(href, withStudioPane(state, thread));
    } else {
      history.replace(href, withStudioPane(state, thread));
    }
  }

  /** Returns to the Team chat, then runs `after` in place of returning focus. */
  function close(after?: () => void) {
    const { href, state } = history.location;
    const exit = studioPaneExit(state);
    if (exit === null) return after?.();
    // Stepping back takes a moment, and a second press must not leave the page as well.
    if (leaving.current === state.__TSR_key) return;
    leaving.current = state.__TSR_key;
    afterClose.current = after ?? null;
    if (exit === "back") history.back();
    else history.replace(href, withStudioPane(state, null));
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns DOM focus once the panel that held it has left the page, however it was closed
  useLayoutEffect(() => {
    if (threadId !== null) return;
    const after = afterClose.current;
    const button = opener.current;
    afterClose.current = null;
    opener.current = null;
    leaving.current = undefined;
    if (after) after();
    else if (button?.isConnected && history.location.pathname.startsWith("/projects/"))
      button.focus({ preventScroll: true });
  }, [threadId, history]);

  // A chat left on a tab the Room cannot show would make the next Back appear to do nothing.
  const [arrivedEmpty] = useState(threadId !== null && beside === null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- steps the browser's history off an entry that shows nothing, once on arrival
  useEffect(() => {
    if (arrivedEmpty && studioPaneExit(history.location.state) === "back") history.back();
  }, [arrivedEmpty, history]);

  return { beside, open, close };
}
