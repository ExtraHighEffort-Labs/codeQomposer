import { observeResize } from "./observeResize";

/**
 * The kinds of motion a stylesheet cannot start by itself. Durations and curves are the ones in
 * styles/motion.css. None is waited for, and each is skipped where they could not be seen.
 */
function token(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** A view whose element stays while what it shows is replaced: it fades in from what it replaced. */
export function playViewChange(element: HTMLElement) {
  if (document.visibilityState !== "visible" || typeof element.animate !== "function") return;
  const duration = Number.parseFloat(token("--motion-base"));
  if (!(duration > 0)) return;
  // From half, not from nothing: the conversation is already there, and an empty frame would blink.
  element.animate(
    { opacity: [0.5, 1] },
    { duration, easing: token("--ease-out") || "ease-out", id: "mh-view-change" },
  );
}

/**
 * A ref for the one child of a scroll area that is as tall as its content: the area glides to its
 * new height, where it would jump each time the content grows or shrinks.
 */
export function glideContentHeight(content: HTMLElement | null) {
  const area = content?.parentElement;
  if (!content || !area || typeof area.animate !== "function") return;
  let height: number | null = null;
  let glide: Animation | null = null;
  const settle = () => {
    glide?.cancel();
    glide = null;
    area.style.removeProperty("overflow-y");
  };
  const stopObserving = observeResize(content, () => {
    const from = glide ? area.offsetHeight : height;
    settle();
    height = area.offsetHeight;
    const duration = Number.parseFloat(token("--motion-size"));
    if (from === null || from === height || !(duration > 0)) return;
    // Content that fits at the end needs no scrollbar on the way there.
    if (area.scrollHeight <= area.clientHeight) area.style.overflowY = "hidden";
    glide = area.animate(
      { height: [`${from}px`, `${height}px`] },
      { duration, easing: token("--ease-drawer") || "ease-out", id: "mh-content-height" },
    );
    glide.onfinish = settle;
  });
  // The window can change the area's height while its content stays the same.
  const remeasure = () => {
    settle();
    height = area.offsetHeight;
  };
  window.addEventListener("resize", remeasure);
  return () => {
    window.removeEventListener("resize", remeasure);
    stopObserving();
    settle();
  };
}

let crossfade: ViewTransition | null = null;

/** Runs `change` under one cross-fade of the whole window, or at once where that is not wanted. */
export function crossfadeWindow(change: () => void) {
  if (
    typeof document === "undefined" ||
    typeof document.startViewTransition !== "function" ||
    document.visibilityState !== "visible" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    change();
    return;
  }
  // A second change finishes the first one's picture at once; only the last one fades.
  crossfade?.skipTransition();
  const root = document.documentElement;
  root.dataset.themeCrossfade = "";
  const transition = document.startViewTransition(change);
  crossfade = transition;
  const settle = () => {
    if (crossfade !== transition) return;
    crossfade = null;
    delete root.dataset.themeCrossfade;
  };
  // A skipped transition rejects `ready`; the change itself has been made either way.
  transition.ready.catch(() => undefined);
  transition.finished.then(settle, settle);
}
