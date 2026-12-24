import { describe, expect, it } from "vite-plus/test";

import { createThreadDetailsCardDrag } from "./threadDetailsCardDrag";

const send = (target: EventTarget, type: string, fields: object = {}) => {
  const event = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, ...fields });
  target.dispatchEvent(event);
  return event;
};

/** A card pressed by its header and already dragged, over a stand-in window. */
function lift() {
  const view = Object.assign(new EventTarget(), { innerHeight: 900 });
  const root = Object.assign(new EventTarget(), {
    clientWidth: 1600,
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
  });
  const body = { style: { removeProperty: () => {} } };
  const doc = { defaultView: view, documentElement: root, body };
  Object.assign(root, { ownerDocument: doc });
  const card = {
    ownerDocument: doc,
    getBoundingClientRect: () => ({ left: 1000, top: 100, width: 300, height: 400 }),
  };
  const header = { contains: () => true, closest: () => card };
  const drag = createThreadDetailsCardDrag();
  let finish: (outcome: "saved" | "cancelled") => void;
  const outcome = new Promise((resolve) => {
    finish = resolve;
  });
  const press = { pointerType: "mouse", button: 0, buttons: 1, clientX: 1100, clientY: 120 };
  drag.begin(
    { ...press, pointerId: 1, currentTarget: header, target: { closest: () => null } } as never,
    {
      top: 40,
      onLift: () => {},
      onDrop: () => finish("saved"),
      onCancel: () => finish("cancelled"),
    },
  );
  send(view, "pointermove", { ...press, clientX: 900 });
  return { drag, view, root, outcome };
}

describe("thread details card drag", () => {
  it("saves where the pointer is released", async () => {
    const { view, outcome } = lift();
    send(view, "pointerup");
    expect(await outcome).toBe("saved");
  });

  it.each<[string, (drag: ReturnType<typeof lift>) => void]>([
    ["a cancelled pointer", ({ view }) => send(view, "pointercancel")],
    ["the window losing focus", ({ view }) => send(view, "blur")],
    ["lost pointer capture", ({ root }) => send(root, "lostpointercapture")],
    ["the card going away", ({ drag }) => drag.card({} as never)?.()],
    ["Escape", ({ view }) => send(view, "keydown", { key: "Escape" })],
  ])("saves nothing after %s", async (_, interrupt) => {
    const lifted = lift();
    interrupt(lifted);
    send(lifted.view, "pointerup");
    expect(await lifted.outcome).toBe("cancelled");
  });

  it("keeps a drag's Escape, and its repeats, from stopping the agent", () => {
    const { view } = lift();
    expect(send(view, "keydown", { key: "Escape" }).defaultPrevented).toBe(true);
    expect(send(view, "keydown", { key: "Escape", repeat: true }).defaultPrevented).toBe(true);
    expect(send(view, "keydown", { key: "Escape", repeat: false }).defaultPrevented).toBe(false);
  });
});
