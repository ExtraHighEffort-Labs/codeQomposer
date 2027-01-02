export function popoverOpen(element: HTMLElement | null) {
  try {
    return element?.matches(":popover-open") ?? false;
  } catch {
    return false;
  }
}

/** Without anchor positioning a popover would sit centred in the window, so place it under its button. */
export function placeWithoutAnchor(popover: HTMLElement, trigger: HTMLElement) {
  if (typeof CSS === "undefined" || CSS.supports("position-area", "block-end")) return;
  const button = trigger.getBoundingClientRect();
  const box = popover.getBoundingClientRect();
  const below = button.bottom + 6 + box.height <= window.innerHeight;
  popover.style.top = `${below ? button.bottom + 6 : Math.max(8, button.top - 6 - box.height)}px`;
  popover.style.left = `${Math.max(8, Math.min(button.right - box.width, window.innerWidth - box.width - 8))}px`;
}
