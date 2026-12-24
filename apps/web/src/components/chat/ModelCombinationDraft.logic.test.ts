import { ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { cropOrigin, pinFrame } from "./ModelCombinationDraft.logic";

it("keeps a pin on the exact capture even when another frame has identical dimensions", () => {
  const threadId = ThreadId.make("left");
  const size = { width: 1280, height: 800 };
  const version = {
    id: "original",
    threadId,
    version: 1,
    ...size,
    captures: [
      {
        id: "detail",
        device: "desktop" as const,
        region: "top" as const,
        scrollX: 0,
        scrollY: 0,
        ...size,
      },
    ],
  };
  const pin = {
    id: "pin",
    threadId,
    versionId: version.id,
    version: 1,
    frameId: "detail",
    x: 0,
    y: 1,
    note: "",
    ...size,
  };
  expect(pinFrame(pin, version)).toBe("detail");
  expect(pinFrame({ ...pin, frameId: "original" }, version)).toBe("original");
  expect(pinFrame(pin, { ...version, captures: [] })).toBeNull();
  expect(pinFrame(pin, { ...version, id: "replacement" })).toBeNull();
  expect(pinFrame(pin, { ...version, threadId: ThreadId.make("right") })).toBeNull();
  expect(pinFrame({ ...pin, width: 390 }, version)).toBeNull();
  expect([0, 0.5, 1].map((x) => cropOrigin(x, 1280, 320))).toEqual([0, 480, 960]);
});
