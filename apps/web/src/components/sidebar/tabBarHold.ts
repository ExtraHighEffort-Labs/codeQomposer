/**
 * The phone tab bar hides while the page takes text. Pressing something else ends that before the
 * click, and the returning bar would push the pressed button away, so it waits for the press to end.
 */
export function holdTabBarThroughPress(bar: HTMLElement | null) {
  if (!bar) return;
  const { ownerDocument } = bar;
  let release: ReturnType<typeof setTimeout> | undefined;
  const hold = () => {
    clearTimeout(release);
    if (getComputedStyle(bar).display === "none") bar.dataset.held = "";
  };
  const letGo = () => {
    clearTimeout(release);
    // A press sends its click right after mouseup, before any timer.
    release = setTimeout(() => delete bar.dataset.held);
  };
  // Touch sends mousedown only for a completed tap, so scrolling and cancelled taps hold nothing.
  ownerDocument.addEventListener("mousedown", hold, true);
  ownerDocument.addEventListener("mouseup", letGo, true);
  ownerDocument.addEventListener("pointercancel", letGo, true);
  return () => {
    clearTimeout(release);
    ownerDocument.removeEventListener("mousedown", hold, true);
    ownerDocument.removeEventListener("mouseup", letGo, true);
    ownerDocument.removeEventListener("pointercancel", letGo, true);
  };
}
