const GLIDE_ID = "mh-toggle-glide";

function milliseconds(value: string) {
  const amount = Number.parseFloat(value);
  // A minified stylesheet can write 320ms as .32s.
  return value.trim().endsWith("ms") ? amount : amount * 1000;
}

function stopGlide(toggle: HTMLElement) {
  for (const animation of toggle.getAnimations({ subtree: true })) {
    if (animation.id === GLIDE_ID) animation.cancel();
  }
}

function glide(from: HTMLElement, to: HTMLElement) {
  if (document.visibilityState !== "visible" || typeof to.animate !== "function") return;
  const style = getComputedStyle(to);
  const duration = milliseconds(style.getPropertyValue("--motion-spring"));
  if (!(duration > 0) || !to.offsetWidth || !to.offsetHeight) return;
  if (from.offsetParent !== to.offsetParent) return;

  // A marker still on its way carries on from where it is.
  const moved = new DOMMatrixReadOnly(getComputedStyle(from, "::before").transform);
  const x = from.offsetLeft + moved.e - to.offsetLeft;
  const y = from.offsetTop + moved.f - to.offsetTop;
  const scaleX = (from.offsetWidth * moved.a) / to.offsetWidth;
  const scaleY = (from.offsetHeight * moved.d) / to.offsetHeight;
  stopGlide(from);
  stopGlide(to);

  to.animate(
    {
      opacity: [1, 1],
      transform: [`translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})`, "none"],
    },
    {
      duration,
      easing: style.getPropertyValue("--ease-spring").trim() || "ease-out",
      id: GLIDE_ID,
      pseudoElement: "::before",
    },
  );
}

/** A ref for a group of toggles: its marker glides from the segment let go to the one chosen. */
export function glidePressedToggle(group: HTMLElement | null) {
  if (!group || typeof MutationObserver === "undefined") return;
  // Sees the change however it was made, and runs before the browser paints it.
  const observer = new MutationObserver((records) => {
    const before = new Map<HTMLElement, boolean>();
    for (const { target, oldValue } of records) {
      if (target instanceof HTMLElement && !before.has(target)) {
        before.set(target, oldValue !== null);
      }
    }
    const changed = [...before].filter(
      ([toggle, pressed]) =>
        toggle.hasAttribute("data-glides") && toggle.hasAttribute("data-pressed") !== pressed,
    );
    const from = changed.filter(([, pressed]) => pressed);
    const to = changed.filter(([, pressed]) => !pressed);
    if (from.length === 1 && to.length === 1) glide(from[0]![0], to[0]![0]);
  });
  observer.observe(group, {
    attributeFilter: ["data-pressed"],
    attributeOldValue: true,
    subtree: true,
  });
  return () => observer.disconnect();
}
