import { observeResize } from "~/lib/observeResize";

const NEAR_END = 48;

/**
 * Keeps `scroller` at its end while `content` grows, until the person scrolls up or opens a
 * `[data-studio-toggle]`, which must stay under the pointer.
 */
export function followLatest(
  scroller: HTMLElement,
  content: HTMLElement,
  onAway: (away: boolean) => void,
) {
  const listeners = new AbortController();
  const { signal } = listeners;
  const fromEnd = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  let following = true;
  let last = scroller.scrollTop;

  scroller.addEventListener(
    "scroll",
    () => {
      if (fromEnd() <= 1) following = true;
      // Only a move up is the person's: content that grew also leaves the end behind.
      else if (scroller.scrollTop < last - 1) following = false;
      last = scroller.scrollTop;
      onAway(!following && fromEnd() > NEAR_END);
    },
    { passive: true, signal },
  );
  scroller.addEventListener(
    "click",
    ({ target }) => {
      if ((target as Element | null)?.closest?.("[data-studio-toggle]")) following = false;
    },
    { capture: true, signal },
  );
  const stopObserving = observeResize([scroller, content], () => {
    if (following) scroller.scrollTop = scroller.scrollHeight;
    else if (fromEnd() <= 1) following = true;
    onAway(!following && fromEnd() > NEAR_END);
  });
  return () => {
    listeners.abort();
    stopObserving();
  };
}
