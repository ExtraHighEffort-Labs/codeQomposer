import {
  applyMove,
  describe,
  elementAt,
  movedBy,
  neighborsOf,
  placeAt,
  stamped,
  stepOf,
  textAt,
} from "./designElements.js";

const HOVERED = "data-t3-design-hovered";
const SELECTED = "data-t3-design-selected";
const DRAGGED = "data-t3-design-dragged";
const PAGE_STYLE = `[${HOVERED}]{outline:1px dashed #3b82f6!important;outline-offset:2px;cursor:default}[${SELECTED}]{outline:2px solid #3b82f6!important;outline-offset:2px}[${DRAGGED}]{opacity:.4!important}html[${DRAGGED}]{opacity:1!important}html[${DRAGGED}] *{cursor:grabbing!important}`;
const TOOLS_STYLE = `div{position:fixed;box-sizing:border-box;top:0;left:0;pointer-events:none}div[hidden]{display:none}
.unit{border:calc(1px*var(--s)) dashed #2563eb;border-radius:calc(3px*var(--s))}
.grip{display:grid;place-items:center;width:calc(24px*var(--s));height:calc(24px*var(--s));border-radius:calc(6px*var(--s));background:#2563eb;box-shadow:0 0 0 calc(1px*var(--s)) #fff;pointer-events:auto;cursor:grab}
.grip svg{width:calc(14px*var(--s));height:calc(14px*var(--s))}
.line{border-radius:99px;background:#2563eb;box-shadow:0 0 0 calc(1px*var(--s)) #fff}
.ghost{border:calc(1.5px*var(--s)) solid #2563eb;border-radius:calc(4px*var(--s));background:rgb(37 99 235/12%)}
.note{max-width:calc(280px*var(--s));padding:calc(6px*var(--s)) calc(10px*var(--s));border-radius:calc(6px*var(--s));background:#111827;color:#fff;font:calc(12.5px*var(--s))/1.4 system-ui,sans-serif}`;
const DOTS =
  '<svg viewBox="0 0 14 14" fill="#fff"><circle cx="4.5" cy="2.5" r="1.3"/><circle cx="9.5" cy="2.5" r="1.3"/><circle cx="4.5" cy="7" r="1.3"/><circle cx="9.5" cy="7" r="1.3"/><circle cx="4.5" cy="11.5" r="1.3"/><circle cx="9.5" cy="11.5" r="1.3"/></svg>';
const DRAG_START = 4;
const SCROLL_EDGE = 48;
const SCROLL_STEP = 14;

const mark = (name, element) => {
  for (const marked of document.querySelectorAll(`[${name}]`)) marked.removeAttribute(name);
  element?.setAttribute(name, "");
};

/** Choosing, moving and naming elements on the page, by pointer or keyboard. */
export function createDesignCanvas(send) {
  let enabled = false;
  let movable = false;
  /** App pixels per page pixel, inverted: the tools keep their size on a page shown smaller. */
  let scale = 1;
  let selected = null;
  let press = null;
  let drag = null;
  let dropped = false;
  let hovering = 0;

  const host = document.createElement("t3-design-tools");
  host.style.cssText =
    "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important";
  host.setAttribute("aria-hidden", "true");
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>${TOOLS_STYLE}</style>`;
  const [unitBox, ghost, line, note, grip] = ["unit", "ghost", "line", "note", "grip"].map(
    (name) => {
      const part = document.createElement("div");
      part.className = name;
      part.hidden = true;
      root.append(part);
      return part;
    },
  );
  grip.innerHTML = DOTS;

  const put = (part, x, y, width, height) => {
    part.hidden = false;
    part.style.transform = `translate(${x}px,${y}px)`;
    if (width !== undefined) part.style.width = `${width}px`;
    if (height !== undefined) part.style.height = `${height}px`;
  };

  const layout = () => {
    const unit = movable && selected?.isConnected ? movedBy(selected) : null;
    grip.hidden = unit === null || drag !== null;
    unitBox.hidden = unit === null || unit === selected;
    if (unit) {
      const { left, top, width, height } = unit.getBoundingClientRect();
      const size = 24 * scale;
      const gap = 6 * scale;
      const beside = left - size - gap;
      if (!unitBox.hidden) put(unitBox, left - gap / 2, top - gap / 2, width + gap, height + gap);
      if (!grip.hidden) {
        if (beside >= 0) put(grip, beside, top + Math.min((height - size) / 2, gap));
        else {
          // Text mostly starts on the other side.
          const end = Math.min(left + width, document.documentElement.clientWidth) - size - 2;
          put(grip, Math.max(end, 2), Math.max(top - size / 2, 2));
        }
      }
    }
    if (!note.hidden && selected?.isConnected) {
      const { left, top, bottom } = selected.getBoundingClientRect();
      const { width, height } = note.getBoundingClientRect();
      const below = bottom + 8 * scale;
      put(
        note,
        Math.max(4, Math.min(left, innerWidth - width - 4)),
        below + height <= innerHeight ? below : Math.max(4, top - height - 8 * scale),
      );
    }
  };
  const resized = new ResizeObserver(layout);

  const report = (extra = {}) => send({ type: "element", element: describe(selected), ...extra });
  const choose = (element) => {
    selected = element;
    mark(SELECTED, element);
    note.hidden = true;
    resized.disconnect();
    if (element) {
      resized.observe(element);
      resized.observe(document.documentElement);
    }
    layout();
  };

  const move = (unit, step) => {
    applyMove(unit, step);
    const siblings = [unit, ...neighborsOf(unit, unit.parentElement)];
    const before = siblings.filter(
      (one) => one.compareDocumentPosition(unit) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).length;
    unit.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    layout();
    send({
      type: "move",
      designId: unit.dataset.odId,
      place: step.place,
      targetId: step.target.dataset.odId,
      position: before + 1,
      count: siblings.length,
    });
    report({ restored: true });
  };
  const step = (later) => {
    if (!movable || drag || !selected) return;
    const unit = movedBy(selected);
    const next = stepOf(unit, later);
    if (next) move(unit, next);
    else send({ type: "move-end", later });
  };

  /** Ends a drag, with the move it made. The app may replace the page as soon as it hears so. */
  const stop = (drop = false) => {
    if (!drag) return;
    const { unit, x, y, frame } = drag;
    const place = drop ? placeAt(unit, x, y, scale, host) : null;
    cancelAnimationFrame(frame);
    drag = null;
    press = null;
    dropped = true;
    ghost.hidden = true;
    line.hidden = true;
    mark(DRAGGED, null);
    if (place) move(unit, place);
    else layout();
    send({ type: "dragging", active: false });
  };
  const scrollerAt = (x, y) => {
    for (
      let node = document.elementFromPoint(x, y);
      node && node !== document.body && node !== document.documentElement;
      node = node.parentElement
    ) {
      if (
        node.scrollHeight > node.clientHeight + 1 &&
        /auto|scroll/.test(getComputedStyle(node).overflowY)
      )
        return { node, ...node.getBoundingClientRect().toJSON() };
    }
    return { node: window, top: 0, bottom: innerHeight };
  };
  const tick = () => {
    const { unit, x, y, from } = drag;
    const { node, top, bottom } = scrollerAt(x, y);
    const edge = Math.min(SCROLL_EDGE * scale, (bottom - top) / 4);
    const pull = y < top + edge ? y - top - edge : y > bottom - edge ? y - bottom + edge : 0;
    if (pull !== 0) {
      const amount = Math.max(-1, Math.min(1, pull / edge)) * SCROLL_STEP * scale;
      node.scrollBy({ top: amount, behavior: "instant" });
    }
    drag.place = placeAt(unit, x, y, scale, host);
    if (drag.place) {
      const { line: gap } = drag.place;
      const thick = 4 * scale;
      if (gap.row) put(line, gap.x - thick / 2, gap.y, thick, gap.length);
      else put(line, gap.x, gap.y - thick / 2, gap.length, thick);
    } else line.hidden = true;
    put(ghost, x - from.x, y - from.y, from.width, from.height);
    drag.frame = requestAnimationFrame(tick);
  };
  const start = ({ clientX, clientY, pointerId }) => {
    const { element, unit, x, y } = press;
    if (element && !selected?.contains(element)) {
      choose(element);
      report();
    }
    const { left, top, width, height } = unit.getBoundingClientRect();
    const shown = {
      width: Math.min(width, 260 * scale),
      height: Math.min(height, 120 * scale),
    };
    drag = {
      unit,
      x: clientX,
      y: clientY,
      place: null,
      frame: 0,
      from: {
        ...shown,
        x: Math.min(Math.max(x - left, 0), shown.width),
        y: Math.min(Math.max(y - top, 0), shown.height),
      },
    };
    mark(HOVERED, null);
    mark(DRAGGED, unit);
    document.documentElement.setAttribute(DRAGGED, "");
    document.documentElement.setPointerCapture(pointerId);
    layout();
    send({ type: "dragging", active: true });
    tick();
  };

  const listen = (type, handler) =>
    window.addEventListener(type, (event) => enabled && handler(event), true);
  listen("pointerdown", (event) => {
    dropped = false;
    press = null;
    if (event.button !== 0 || !event.isPrimary || event.pointerType === "touch") return;
    const { clientX: x, clientY: y } = event;
    const { clientWidth, clientHeight } = document.documentElement;
    if (x >= clientWidth || y >= clientHeight) return;
    const onGrip = event.target === host;
    const element = onGrip ? null : elementAt(x, y, host);
    const unit = movedBy(onGrip || selected?.contains(element) ? selected : element);
    press = { id: event.pointerId, element, unit, x, y };
  });
  // Keeps a press from selecting text or typing into the page's own fields.
  listen("mousedown", (event) => {
    event.preventDefault();
    window.focus();
  });
  for (const type of ["selectstart", "dragstart"]) {
    listen(type, (event) => event.preventDefault());
  }
  listen("pointermove", (event) => {
    const { clientX: x, clientY: y } = event;
    if (drag) {
      if (event.pointerId === press?.id) [drag.x, drag.y] = [x, y];
      return;
    }
    if (press && event.buttons & 1) {
      const far = Math.hypot(x - press.x, y - press.y) > DRAG_START * scale;
      if (far && movable && press.unit?.isConnected && event.pointerId === press.id) start(event);
      return;
    }
    if (event.pointerType === "touch") return;
    hovering ||= requestAnimationFrame(() => {
      hovering = 0;
      if (enabled && !drag) mark(HOVERED, elementAt(x, y, host));
    });
  });
  listen("pointerup", ({ clientX, clientY }) => {
    if (drag) [drag.x, drag.y] = [clientX, clientY];
    stop(true);
    press = null;
  });
  for (const type of ["pointercancel", "lostpointercapture"]) listen(type, () => stop());
  window.addEventListener("blur", () => stop());
  document.documentElement.addEventListener("pointerleave", () => mark(HOVERED, null));

  listen("click", (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const { clientX: x, clientY: y } = event;
    const onGrip = event.target === host;
    const under = onGrip ? textAt(x, y, host) : null;
    // The grip can lie over words the user means.
    if (dropped || (onGrip && under === null)) return;
    // A click from the keyboard has no place.
    if (event.detail === 0 && x === 0 && y === 0) choose(stamped(event.target));
    else choose(under ?? elementAt(x, y, host));
    report();
  });
  listen("dblclick", (event) => {
    event.preventDefault();
    if (selected && !dropped && event.target !== host) report({ edit: true });
  });
  listen("keydown", (event) => {
    if (event.isComposing) return;
    const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
    const plain = !altKey && !ctrlKey && !metaKey && !shiftKey;
    if (key === "Escape" && plain && drag) stop();
    else if (!selected || drag) return;
    else if (altKey && !ctrlKey && !metaKey && !shiftKey && /^Arrow(?:Up|Down)$/.test(key))
      step(key === "ArrowDown");
    else if (key === "Enter" && plain) report({ edit: true });
    else if (key === "Escape" && plain) {
      choose(null);
      report();
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  });

  window.addEventListener("scroll", () => selected && layout(), { capture: true, passive: true });
  window.addEventListener("resize", () => selected && layout());

  document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = PAGE_STYLE;
    document.head.append(style);
    document.documentElement.append(host);
  });

  return {
    setMode: (command) => {
      enabled = command.enabled === true;
      movable = enabled && command.movable === true;
      scale = command.scale > 0 ? 1 / command.scale : 1;
      host.style.setProperty("--s", String(scale));
      mark(HOVERED, null);
      if (!movable) stop();
      if (enabled) layout();
      else choose(null);
    },
    select: ({ designId, again }) => {
      if (!enabled || drag) return;
      const element =
        designId === null
          ? null
          : document.querySelector(`[data-od-id="${CSS.escape(String(designId))}"]`);
      choose(element);
      if (designId === null) return;
      if (!again) element?.scrollIntoView({ block: "nearest", behavior: "instant" });
      report({ restored: again === true });
    },
    step,
    note: (text) => {
      note.hidden = !text;
      note.textContent = text ?? "";
      layout();
    },
  };
}
