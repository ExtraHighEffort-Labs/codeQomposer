import { describe, expect, it } from "vite-plus/test";

import { createThreadDetailsCardDrag } from "./threadDetailsCardDrag";
import type { CardEdge, ThreadDetailsCardPosition } from "./threadDetailsCardPosition";

const send = (target: EventTarget, type: string, fields: object = {}) => {
  const event = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, ...fields });
  target.dispatchEvent(event);
  return event;
};

/** A card already dragged over a stand-in window. */
function lift(edge?: CardEdge, position: ThreadDetailsCardPosition | null = null) {
  const view = Object.assign(new EventTarget(), { innerHeight: 900 });
  const root = Object.assign(new EventTarget(), {
    clientWidth: 1600,
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
  });
  const body = { style: { cursor: "", userSelect: "" } };
  const doc = { defaultView: view, documentElement: root, body };
  Object.assign(root, { ownerDocument: doc });
  const card = {
    ownerDocument: doc,
    getBoundingClientRect: () => ({ left: 1000, top: 100, width: 300, height: 400 }),
  };
  const header = { contains: () => true, closest: () => card };
  const drag = createThreadDetailsCardDrag();
  let saved: ThreadDetailsCardPosition | undefined;
  let finish: (outcome: "saved" | "cancelled") => void;
  const outcome = new Promise((resolve) => {
    finish = resolve;
  });
  const press = { pointerType: "mouse", button: 0, buttons: 1, clientX: 1100, clientY: 120 };
  drag.begin(
    { ...press, pointerId: 1, currentTarget: header, target: { closest: () => null } } as never,
    {
      top: 40,
      workspace: {
        getBoundingClientRect: () => ({ left: 350, right: 1350, top: 80, bottom: 780 }),
      } as never,
      edge,
      position,
      onLift: () => {},
      onDrop: (position) => {
        saved = position;
        finish("saved");
      },
      onCancel: () => finish("cancelled"),
    },
  );
  send(view, "pointermove", { ...press, clientX: 900 });
  return { drag, view, root, outcome, saved: () => saved };
}

describe("thread details card drag", () => {
  it("saves where the pointer is released", async () => {
    const { view, outcome } = lift();
    send(view, "pointerup");
    expect(await outcome).toBe("saved");
    const resize = lift("nw");
    send(resize.view, "pointermove", { clientX: 0, clientY: 0, buttons: 1 });
    send(resize.view, "pointerup");
    expect(resize.saved()).toEqual({ side: "left", x: 0, y: 80, width: 950, height: 420 });
    const move = lift(undefined, resize.saved());
    send(move.view, "pointerup");
    expect(move.saved()).toMatchObject({ width: 950, height: 420 });
    const widthOnly = lift("w");
    send(widthOnly.view, "pointerup");
    expect(widthOnly.saved()).toEqual({ side: "right", x: 50, y: 100, width: 500 });
  });

  it.each<[string, (drag: ReturnType<typeof lift>) => void]>([
    ["a cancelled pointer", ({ view }) => send(view, "pointercancel")],
    ["the window losing focus", ({ view }) => send(view, "blur")],
    ["lost pointer capture", ({ root }) => send(root, "lostpointercapture")],
    ["the card going away", ({ drag }) => drag.card({} as never)?.()],
    ["Escape", ({ view }) => send(view, "keydown", { key: "Escape" })],
  ])("saves nothing after %s", async (_, interrupt) => {
    for (const lifted of [lift(), lift("se")]) {
      interrupt(lifted);
      send(lifted.view, "pointerup");
      expect(await lifted.outcome).toBe("cancelled");
      expect(lifted.saved()).toBeUndefined();
    }
  });

  it("keeps a drag's Escape, and its repeats, from stopping the agent", () => {
    const { view } = lift();
    expect(send(view, "keydown", { key: "Escape" }).defaultPrevented).toBe(true);
    expect(send(view, "keydown", { key: "Escape", repeat: true }).defaultPrevented).toBe(true);
    expect(send(view, "keydown", { key: "Escape", repeat: false }).defaultPrevented).toBe(false);
  });
});
