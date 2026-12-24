import {
  phoneWheelNavigation,
  type createPhoneInteraction,
} from "@t3tools/client-runtime/device/phone-interaction";

/** Safari reports cumulative pinch scale instead of Ctrl-wheel. */
export function bindPhoneTrackpad(
  canvas: Pick<
    HTMLCanvasElement,
    "addEventListener" | "removeEventListener" | "getBoundingClientRect"
  >,
  interaction: Pick<ReturnType<typeof createPhoneInteraction>, "navigate" | "endWheel">,
) {
  let pinching = false;
  let orbitActive = false;
  let orbitTimer: ReturnType<typeof setTimeout> | null = null;
  const endOrbit = () => {
    if (orbitTimer) clearTimeout(orbitTimer);
    orbitTimer = null;
    if (!orbitActive) return;
    orbitActive = false;
    interaction.endWheel();
  };
  const consume = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const wheel = (event: WheelEvent) => {
    consume(event);
    if (pinching) return;
    // A pinch is consumed so it cannot zoom the page; the 3D phone has no zoom.
    if (event.ctrlKey) return endOrbit();
    if ("momentum" in event && event.momentum === true) {
      endOrbit();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const navigation = phoneWheelNavigation({
      width: rect.width,
      height: rect.height,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
    });
    if (navigation && interaction.navigate(navigation)) {
      orbitActive = true;
      if (orbitTimer) clearTimeout(orbitTimer);
      orbitTimer = setTimeout(endOrbit, 1200);
    }
  };
  const start = (event: Event) => {
    consume(event);
    endOrbit();
    pinching = true;
  };
  const end = (event: Event) => {
    consume(event);
    pinching = false;
  };
  canvas.addEventListener("wheel", wheel, { passive: false });
  canvas.addEventListener("gesturestart", start, { passive: false });
  canvas.addEventListener("gesturechange", consume, { passive: false });
  canvas.addEventListener("gestureend", end, { passive: false });
  return {
    endOrbit,
    cancel() {
      endOrbit();
      pinching = false;
    },
    dispose() {
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("gesturestart", start);
      canvas.removeEventListener("gesturechange", consume);
      canvas.removeEventListener("gestureend", end);
      endOrbit();
    },
  };
}
