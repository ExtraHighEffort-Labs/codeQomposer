import { ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { comparisonPartner, pinMatches, pinPosition } from "./ModelComparisonPreview.logic";

it("preserves the chosen partner unless active or removed, including one surviving run", () => {
  const first = ThreadId.make("A"),
    second = ThreadId.make("B"),
    third = ThreadId.make("C");
  expect(comparisonPartner([first, second, third], second, third)).toBe(third);
  expect(comparisonPartner([second, third], third, third)).toBe(second);
  expect(comparisonPartner([first, second], first, third)).toBe(second);
  expect(comparisonPartner([first], first, third)).toBeUndefined();
});
it("anchors pins to the scaled image and rejects gutters and detached frames", () => {
  const rect = { left: 40, top: 112, width: 640, height: 400 };
  expect(pinPosition(rect, 200, 412)).toEqual({ x: 0.25, y: 0.75 });
  expect(pinPosition(rect, 200, 111)).toBeNull();
  expect(pinPosition({ ...rect, width: 0 }, 40, 112)).toBeNull();
});
it("isolates reused version numbers by thread, saved image and viewport", () => {
  const version = {
    id: "image",
    threadId: ThreadId.make("A"),
    version: 1,
    width: 1280,
    height: 800,
  };
  const pin = {
    ...version,
    id: "pin",
    versionId: version.id,
    frameId: version.id,
    x: 0.2,
    y: 0.8,
    note: "",
  };
  expect(pinMatches(pin, version)).toBe(true);
  expect(pinMatches(pin, { ...version, threadId: ThreadId.make("B") })).toBe(false);
  expect(pinMatches(pin, { ...version, id: "other" })).toBe(false);
  expect(pinMatches({ ...pin, frameId: "footer" }, version)).toBe(false);
  expect(pinMatches(pin, { ...version, width: 800 })).toBe(false);
});
