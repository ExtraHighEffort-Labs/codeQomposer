import type { PointerEvent as ReactPointerEvent } from "react";

import { observeResize } from "../../lib/observeResize";
import { isPressMove } from "../../lib/pressPointer";
import {
  clampCardPoint,
  MIN_CARD_HEIGHT,
  MIN_CARD_WIDTH,
  resizeCard,
  resolveCardPoint,
  snapCardPoint,
  toCardPosition,
  type CardEdge,
  type ThreadDetailsCardPosition,
} from "./threadDetailsCardPosition";

type Point = ReturnType<typeof clampCardPoint>;

interface CardSpace {
  readonly top: number;
  readonly workspace: Element | null;
  readonly inset?: number;
}

const viewportOf = (element: Element, space: CardSpace) => {
  const view = element.ownerDocument.defaultView!;
  const rect = space.workspace?.getBoundingClientRect();
  const left = Math.max(0, Math.ceil(rect?.left ?? 0));
  const top = Math.max(space.top, Math.ceil((rect?.top ?? 0) + (space.inset ?? 0)));
  return {
    left,
    top,
    right: Math.max(
      left,
      Math.min(
        element.ownerDocument.documentElement.clientWidth,
        Math.floor(rect?.right ?? Infinity),
      ),
    ),
    bottom: Math.max(top, Math.min(view.innerHeight, Math.floor(rect?.bottom ?? Infinity))),
  };
};

function sizeLayer(
  layer: HTMLElement,
  size: { readonly width?: number; readonly height?: number } | null,
) {
  layer.style.width =
    size?.width === undefined
      ? "var(--td-auto-width, var(--td-default-width))"
      : `${Math.max(MIN_CARD_WIDTH, size.width)}px`;
  layer.style.setProperty(
    "--td-height",
    size?.height === undefined ? "100dvh" : `${Math.max(MIN_CARD_HEIGHT, size.height)}px`,
  );
}

const sizeOf = (element: HTMLElement) => ({
  width: element.offsetWidth,
  height: element.offsetHeight,
});
const translate = (point: Point) => `translate3d(${point.left}px, ${point.top}px, 0)`;

// A held Escape repeats after its drag is over, and would stop the agent.
function swallowEscapeRepeats(view: Window) {
  const swallow = (event: KeyboardEvent) => {
    if (event.key === "Escape" && event.repeat) {
      event.preventDefault();
      event.stopPropagation();
    } else view.removeEventListener("keydown", swallow, true);
  };
  view.addEventListener("keydown", swallow, true);
}

/**
 * One DOM node holds the card wherever it shows, so moving the card keeps what is in it: an open
 * dialog, a typed message, focus.
 */
export function createThreadDetailsCardDock(doc: Document, onHeld: (held: boolean) => void) {
  const node = doc.createElement("div");
  node.className = "contents";
  let focused: HTMLElement | null = null;
  return {
    node,
    /** Ref of the place that shows the card now. */
    slot(place: HTMLElement | null) {
      if (!place) return;
      place.append(node);
      focused?.focus({ preventScroll: true });
      focused = null;
      onHeld(true);
      return () => {
        // Leaving a place drops focus; the next one gives it back.
        const active = doc.activeElement as HTMLElement | null;
        focused = active && node.contains(active) ? active : null;
        onHeld(false);
      };
    },
  };
}

/**
 * Moves the thread details card. Pointer moves write the transform straight to the DOM, so React
 * renders only when a drag starts and ends.
 */
export function createThreadDetailsCardDrag() {
  // The fixed layer that holds a moved card; absent while the card is in its normal place.
  let layer: HTMLElement | null = null;
  let dragPoint: Point | null = null;
  let resizing: { width?: number; height?: number } | null = null;
  // Read once per drag, and again only after the window or the card changes size.
  let measured: {
    readonly size: ReturnType<typeof sizeOf>;
    readonly viewport: ReturnType<typeof viewportOf>;
  } | null = null;
  // Set from a press until its drop, or until a canceled drag has glided back.
  let busy = false;
  // Ends the press in flight without saving.
  let abort: (() => void) | null = null;

  /** Sends the layer to `to`, then calls `done` once it is there. */
  const glideTo = (to: Point | null, done: () => void) => {
    if (layer && to) layer.style.transform = translate(to);
    // The layer's own transition carries it; with reduced motion there is nothing to wait for.
    const running = layer?.getAnimations?.() ?? [];
    void Promise.allSettled(running.map((animation) => animation.finished)).then(done);
  };

  return {
    /** Ref of the fixed layer. Keeps it on screen as the window or the card changes size. */
    attach(
      element: HTMLElement | null,
      position: ThreadDetailsCardPosition | null,
      space: CardSpace,
    ) {
      if (!element) return;
      layer = element;
      const place = () => {
        measured = null;
        const viewport = viewportOf(element, space);
        element.style.maxWidth = `${viewport.right - viewport.left}px`;
        element.style.setProperty("--td-max-height", `${viewport.bottom - viewport.top}px`);
        sizeLayer(element, resizing ?? position);
        const size = sizeOf(element);
        const point = dragPoint
          ? clampCardPoint(dragPoint, size, viewport)
          : position && resolveCardPoint(position, size, viewport);
        // A new layer is empty until the card arrives, a moment before the first paint.
        if (!point || size.height === 0) return;
        // It must appear in place rather than slide in from the window's corner.
        const fresh = !element.style.transform;
        if (fresh) element.style.transition = "none";
        element.style.transform = translate(point);
        if (fresh) {
          void element.offsetWidth;
          element.style.transition = "";
        }
      };
      element.toggleAttribute("data-dragging", dragPoint !== null);
      place();
      const view = element.ownerDocument.defaultView!;
      view.addEventListener("resize", place);
      const stopObserving = observeResize(
        space.workspace ? [element, space.workspace] : element,
        place,
      );
      return () => {
        stopObserving();
        view.removeEventListener("resize", place);
        if (layer === element) layer = null;
      };
    },

    /** Ref of the card: a drag ends when the card goes away. */
    card(element: HTMLElement | null) {
      if (!element) return;
      return () => abort?.();
    },

    begin(
      event: ReactPointerEvent<HTMLElement>,
      input: CardSpace & {
        readonly edge?: CardEdge | undefined;
        readonly position?: ThreadDetailsCardPosition | null;
        readonly onLift: () => void;
        readonly onDrop: (position: ThreadDetailsCardPosition) => void;
        /** The drag ended without a release, and the card is back where it started. */
        readonly onCancel: () => void;
      },
    ) {
      if (busy || event.button !== 0 || event.isPrimary === false) return;
      const { edge } = input;
      const target = event.target as Element;
      // A popup opened from the header bubbles its presses here through React.
      if (!event.currentTarget.contains(target)) return;
      // Buttons in the header keep their clicks; only the move handle among them drags.
      if (
        !edge &&
        target.closest("button, a, input") &&
        !target.closest("[data-thread-details-move]")
      )
        return;
      const card = event.currentTarget.closest<HTMLElement>("[data-thread-details-card]");
      if (!card) return;
      const doc = card.ownerDocument;
      const view = doc.defaultView!;
      const start = card.getBoundingClientRect();
      const press = { pointerId: event.pointerId, pointerType: event.pointerType };
      const originX = event.clientX;
      const originY = event.clientY;
      const threshold = event.pointerType === "mouse" ? 4 : 8;
      const cursor = edge ? `${edge}-resize` : "grabbing";
      const previousCursor = doc.body.style.cursor;
      const previousSelect = doc.body.style.userSelect;
      const listening = new AbortController();
      const { signal } = listening;
      busy = true;
      measured = null;

      /** Stops listening and returns where the card was dragged to, if it was. */
      const end = () => {
        listening.abort();
        abort = null;
        const point = dragPoint;
        dragPoint = null;
        resizing = null;
        if (point) {
          try {
            doc.documentElement.releasePointerCapture(press.pointerId);
          } catch {}
          doc.body.style.userSelect = previousSelect;
          doc.body.style.cursor = previousCursor;
          layer?.removeAttribute("data-dragging");
        }
        return point;
      };
      const drop = () => {
        const dimensions = resizing;
        const released = end();
        busy = false;
        if (!released) return;
        const size = layer
          ? sizeOf(layer)
          : { width: dimensions?.width ?? start.width, height: dimensions?.height ?? start.height };
        const viewport = viewportOf(doc.documentElement, input);
        const settled = dimensions
          ? clampCardPoint(released, size, viewport)
          : snapCardPoint(released, size, viewport);
        if (layer) layer.style.transform = translate(settled);
        input.onDrop({
          ...input.position,
          ...dimensions,
          ...toCardPosition(settled, size, viewport),
        });
      };
      const cancel = () => {
        if (!end()) {
          busy = false;
          return;
        }
        if (layer && edge) sizeLayer(layer, input.position ?? null);
        glideTo(start, () => {
          busy = false;
          input.onCancel();
        });
      };
      abort = cancel;

      const move = (moveEvent: PointerEvent) => {
        if (!isPressMove(press, moveEvent)) return;
        // A release over a native view or another window leaves only this trace.
        if ((moveEvent.buttons & 1) === 0) return drop();
        const deltaX = moveEvent.clientX - originX;
        const deltaY = moveEvent.clientY - originY;
        const lifting = dragPoint === null;
        if (lifting && Math.hypot(deltaX, deltaY) < threshold) return;
        measured ??= {
          size: layer ? sizeOf(layer) : start,
          viewport: viewportOf(doc.documentElement, input),
        };
        if (edge) {
          const next = resizeCard(start, edge, deltaX, deltaY, measured.viewport);
          const horizontal = edge.includes("w") || edge.includes("e");
          const vertical = edge.includes("n") || edge.includes("s");
          resizing = {
            ...input.position,
            ...(horizontal ? { width: next.width } : {}),
            ...(vertical ? { height: next.height } : {}),
          };
          if (layer) sizeLayer(layer, resizing);
          dragPoint = clampCardPoint(
            next,
            {
              width: horizontal ? next.width : measured.size.width,
              height: vertical ? next.height : measured.size.height,
            },
            measured.viewport,
          );
        } else {
          dragPoint = clampCardPoint(
            { left: start.left + deltaX, top: start.top + deltaY },
            measured.size,
            measured.viewport,
          );
        }
        if (lifting) {
          // The root keeps the pointer: lifting the card moves the element that was pressed.
          try {
            doc.documentElement.setPointerCapture(press.pointerId);
          } catch {}
          doc.body.style.userSelect = "none";
          doc.body.style.cursor = cursor;
          layer?.setAttribute("data-dragging", "");
          input.onLift();
        }
        if (layer) layer.style.transform = translate(dragPoint);
      };
      const release = (endEvent: PointerEvent) => {
        if (endEvent.pointerId === press.pointerId) drop();
      };
      const interrupt = (endEvent: PointerEvent) => {
        if (endEvent.pointerId === press.pointerId) cancel();
      };
      view.addEventListener("pointermove", move, { signal });
      view.addEventListener("pointerup", release, { signal });
      view.addEventListener("pointercancel", interrupt, { signal });
      view.addEventListener("blur", cancel, { signal });
      doc.documentElement.addEventListener(
        "lostpointercapture",
        (lost) => {
          // A touch press hands its own capture to the root, which bubbles here too.
          if (lost.target === doc.documentElement) interrupt(lost);
        },
        { signal },
      );
      view.addEventListener(
        "keydown",
        (keyEvent) => {
          if (keyEvent.key !== "Escape" || !dragPoint) return;
          // Ahead of the chat's shortcuts, where Escape stops the agent.
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          swallowEscapeRepeats(view);
          cancel();
        },
        { capture: true, signal },
      );
    },

    resizeBy(
      card: HTMLElement,
      position: ThreadDetailsCardPosition | null,
      step: { readonly x: number; readonly y: number },
      space: CardSpace,
    ) {
      const viewport = viewportOf(card, space);
      const size = sizeOf(layer ?? card);
      const from = position
        ? resolveCardPoint(position, size, viewport)
        : card.getBoundingClientRect();
      const width = step.x
        ? Math.min(viewport.right - viewport.left, Math.max(MIN_CARD_WIDTH, size.width + step.x))
        : size.width;
      const height = step.y
        ? Math.min(viewport.bottom - viewport.top, Math.max(MIN_CARD_HEIGHT, size.height + step.y))
        : size.height;
      const point = clampCardPoint(from, { width, height }, viewport);
      return {
        position: {
          ...position,
          ...toCardPosition(point, { width, height }, viewport),
          ...(step.x ? { width } : { height }),
        },
        width,
        height,
      };
    },

    /** The position one keyboard step away and the room left that way, or null at the edge. */
    nudge(
      card: HTMLElement,
      position: ThreadDetailsCardPosition | null,
      step: { readonly x: number; readonly y: number },
      space: CardSpace,
    ) {
      const size = sizeOf(layer ?? card);
      const viewport = viewportOf(card, space);
      // From the saved place, not the drawn one, which may still be gliding there.
      const from = position
        ? resolveCardPoint(position, size, viewport)
        : card.getBoundingClientRect();
      const to = clampCardPoint(
        { left: from.left + step.x, top: from.top + step.y },
        size,
        viewport,
      );
      if (to.left === Math.round(from.left) && to.top === Math.round(from.top)) return null;
      const room =
        step.x < 0
          ? to.left - viewport.left
          : step.x > 0
            ? viewport.right - size.width - to.left
            : step.y < 0
              ? to.top - viewport.top
              : viewport.bottom - size.height - to.top;
      return {
        position: { ...position, ...toCardPosition(to, size, viewport) },
        room: Math.max(0, Math.round(room)),
      };
    },

    /** Glides a moved card back to `home` before `done` puts it there for good. */
    glide(home: ((width: number) => Point) | null, done: () => void) {
      glideTo(home && layer ? home(layer.offsetWidth) : null, done);
    },
  };
}
