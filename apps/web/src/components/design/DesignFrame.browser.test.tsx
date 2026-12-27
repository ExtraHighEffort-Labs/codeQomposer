import { EnvironmentId } from "@t3tools/contracts";
import { designBridge, type DesignMove, type DesignSelection } from "@t3tools/shared/htmlRender";
import { createRef, type RefObject } from "react";
import { expect, it, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { type DesignChoice, type DesignFrameHandle, SandboxedPage } from "./DesignFrame";

const html = `<!doctype html><html><head><script>${designBridge}</script></head><body style="height:4000px"></body></html>`;

function Stage({
  revision,
  address,
  handle,
}: {
  revision: number;
  address: string;
  handle: RefObject<DesignFrameHandle | null>;
}) {
  return (
    <div style={{ display: "flex", width: 640, height: 480 }}>
      <SandboxedPage
        ref={handle}
        environmentId={EnvironmentId.make("local")}
        source="draft"
        pageKey={`draft:${revision}`}
        address={address}
        failure={null}
        title="Design draft"
        device="desktop"
        inert={false}
      />
    </div>
  );
}

it("keeps the reader's place across revisions and believes only the frame that shows the page", async () => {
  const address = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  using _page = { [Symbol.dispose]: () => URL.revokeObjectURL(address) };
  const handle = createRef<DesignFrameHandle>();
  await using screen = await render(<Stage revision={1} address={address} handle={handle} />);
  const sandboxed = await vi.waitFor(() => {
    const frame = screen.container.querySelector("iframe");
    if (frame === null) throw new Error("The frame is drawn once its box has a size.");
    return frame;
  });
  expect(sandboxed.getAttribute("sandbox")).toBe("allow-scripts");
  const nonce = new URL(sandboxed.src).hash.split("=")[1];
  const scroll = (value: string | undefined, y: number) => ({
    jsonrpc: "2.0",
    method: "t3/notifications/design",
    nonce: value,
    params: { type: "scroll", x: 0, y },
  });

  // This window knows the nonce here, but it is not the frame.
  const forged = scroll(nonce, 900);
  const delivered = new Promise<void>((resolve) => {
    const listener = (event: MessageEvent) => {
      if (event.source !== window) return;
      window.removeEventListener("message", listener);
      resolve();
    };
    window.addEventListener("message", listener);
  });
  window.postMessage(forged, "*");
  await delivered;
  expect(handle.current?.readView()?.scrollY).toBe(0);

  const command = {
    jsonrpc: "2.0",
    method: "t3/design/command",
    params: { type: "scroll-to", x: 0, y: 300 },
  };
  await vi.waitFor(() => {
    // Repeated because the page may still be loading.
    sandboxed.contentWindow!.postMessage({ ...command, nonce }, "*");
    expect(handle.current?.readView()?.scrollY).toBe(300);
  });

  sandboxed.focus();
  await screen.rerender(<Stage revision={2} address={address} handle={handle} />);
  // The old page stays until the new one is ready, so nothing blank shows in between.
  expect(sandboxed.isConnected).toBe(true);
  await vi.waitFor(() => {
    expect(sandboxed.isConnected).toBe(false);
    // Still in the design, so a keyboard reader's arrow keys keep scrolling it.
    expect(document.activeElement).toBe(screen.container.querySelector("iframe"));
    expect(handle.current?.readView()?.scrollY).toBe(300);
  });
});

const ROW = 40;
const plans = `<!doctype html><html><head><script>${designBridge}</script><style>
body{margin:0}table{border-spacing:0}td{box-sizing:border-box;width:100px;height:${ROW}px;padding:0}
tr{position:relative}button::after{content:"";position:absolute;inset:0}
nav{display:flex}nav a{width:100px;height:${ROW}px}#slot{height:100px}
#slot a{display:block}section{padding:100px 0}p{margin:0;height:20px}
</style></head><body><table data-od-id="table"><tbody>${["Lite", "Pro", "Max", "Team", "Ultra"]
  .map(
    (name, row) =>
      `<tr data-od-id="row-${row}"><td data-od-id="name-${row}">${name}</td><td data-od-id="price-${row}">$6</td><td data-od-id="more-${row}"><button data-od-id="open-${row}">&gt;</button></td></tr>`,
  )
  .join("")}</tbody></table>
<nav data-od-id="nav"><a data-od-id="link-0" href="#a">A</a><a data-od-id="link-1" href="#b">B</a><a data-od-id="link-2" href="#c">C</a></nav>
<div data-od-id="slot" id="slot"></div>
<section data-od-id="band"><div data-od-id="column"><p data-od-id="words">Words</p></div></section></body></html>`;

it("chooses the text under a stretched button and moves elements by drag and by key", async () => {
  const address = URL.createObjectURL(new Blob([plans], { type: "text/html" }));
  using _page = { [Symbol.dispose]: () => URL.revokeObjectURL(address) };
  const onSelect = vi.fn<(element: DesignSelection | null, choice: DesignChoice) => void>();
  const onMove = vi.fn<(move: DesignMove, shownKey: string) => Promise<string | null>>(
    async (_move, shownKey) => shownKey,
  );
  await using screen = await render(
    <div style={{ display: "flex", width: 640, height: 480 }}>
      <SandboxedPage
        ref={createRef<DesignFrameHandle>()}
        environmentId={EnvironmentId.make("local")}
        source="draft"
        pageKey="draft:1"
        address={address}
        failure={null}
        title="Design draft"
        device="desktop"
        inert={false}
        selecting
        movable
        onSelect={onSelect}
        onMove={onMove}
      />
    </div>,
  );
  const sandboxed = await vi.waitFor(() => {
    const frame = screen.container.querySelector("iframe");
    if (frame === null) throw new Error("The frame is drawn once its box has a size.");
    return frame;
  });
  const mouse = (
    type: "mousePressed" | "mouseMoved" | "mouseReleased",
    [x, y]: readonly [number, number],
    clickCount = 1,
  ) => {
    const box = sandboxed.getBoundingClientRect();
    const scale = box.width / sandboxed.offsetWidth;
    const outer = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    return cdp().send("Input.dispatchMouseEvent", {
      type,
      x: outer.left + box.left + x * scale,
      y: outer.top + box.top + y * scale,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount,
    });
  };
  const click = async (at: readonly [number, number], clickCount = 1) => {
    await mouse("mousePressed", at, clickCount);
    await mouse("mouseReleased", at, clickCount);
  };
  const press = (key: string, windowsVirtualKeyCode: number, modifiers = 0) =>
    cdp().send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      code: key,
      modifiers,
      windowsVirtualKeyCode,
    });
  const drag = async (from: readonly [number, number], to: readonly [number, number]) => {
    await mouse("mousePressed", from);
    await mouse("mouseMoved", [from[0] + 12, from[1] + 12]);
    await mouse("mouseMoved", to);
  };
  const moves = () =>
    onMove.mock.calls.map(([{ designId, place, targetId }]) => `${designId} ${place} ${targetId}`);

  const price = [105, ROW * 1.5] as const;
  await vi.waitFor(async () => {
    // Repeated because the page may still be loading.
    await click(price);
    expect(onSelect.mock.lastCall).toMatchObject([
      { designId: "price-1", text: "$6", blocked: null, earlier: true, later: true },
      { edit: false },
    ]);
  });
  await click(price);
  await click(price, 2);
  await vi.waitFor(() => expect(onSelect.mock.lastCall?.[1].edit).toBe(true));

  await drag(price, [150, ROW * 3.8]);
  await mouse("mouseReleased", [150, ROW * 3.8]);
  await vi.waitFor(() => expect(moves()).toEqual(["row-1 after row-3"]));

  await press("ArrowUp", 38, 1);
  await vi.waitFor(() => expect(moves().at(-1)).toBe("row-1 before row-3"));

  const links = ROW * 5.5;
  await drag([20, links], [280, links]);
  await mouse("mouseReleased", [280, links]);
  await vi.waitFor(() => expect(moves().at(-1)).toBe("link-0 after link-2"));

  await drag([20, links], [150, ROW * 6 + 50]);
  await press("Escape", 27);
  await mouse("mouseReleased", [150, ROW * 6 + 50]);
  await drag([120, links], [150, ROW * 6 + 50]);
  await mouse("mouseReleased", [150, ROW * 6 + 50]);
  await vi.waitFor(() => expect(moves().slice(3)).toEqual(["link-2 inside slot"]));

  // The space around a centered column drops into the column, not beside it.
  await drag([4, ROW * 6 + 8], [300, ROW * 6 + 270]);
  await mouse("mouseReleased", [300, ROW * 6 + 270]);
  await vi.waitFor(() => expect(moves().at(-1)).toBe("link-2 after words"));
  expect(sandboxed.isConnected).toBe(true);

  // A move that was not saved puts the page back.
  onMove.mockResolvedValueOnce(null);
  await drag([20, links], [180, links]);
  await mouse("mouseReleased", [180, links]);
  await vi.waitFor(() => expect(sandboxed.isConnected).toBe(false));
});
