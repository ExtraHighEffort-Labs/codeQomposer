import {
  RunId,
  ThreadId,
  type PreviewVersion,
  type PreviewVersionVariant,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { frameFor, framesAligned, primaryDevice, sizeColumn } from "./CompareSizes.logic";

const capture = (
  id: string,
  device: PreviewVersionVariant["device"],
  region: PreviewVersionVariant["region"],
  [width, height]: readonly [number, number],
  scrollY: number | null = region === "top" ? 0 : 1640,
): PreviewVersionVariant => ({ id, device, region, width, height, scrollX: 0, scrollY });

const version = (
  number: number,
  original: Partial<Pick<PreviewVersion, "width" | "height" | "scrollX" | "scrollY">> = {},
  captures?: readonly PreviewVersionVariant[],
): PreviewVersion => ({
  id: `v${number}`,
  threadId: ThreadId.make("thread"),
  runId: RunId.make(`run-${number}`),
  tabId: "tab",
  runtime: "server",
  profileId: null,
  root: "",
  route: "/",
  port: 5173,
  siteKey: "site",
  version: number,
  branch: null,
  checkpoint: null,
  width: 1280,
  height: 800,
  scrollX: 0,
  scrollY: 0,
  createdAt: `2026-12-17T14:${10 + number}:00.000Z`,
  ...original,
  ...(captures ? { captures } : {}),
});

const DESKTOP = [1280, 800] as const;
const TABLET = [820, 1180] as const;
const PHONE = [390, 844] as const;

describe("comparing sizes", () => {
  it("files a capture under the device its width lays the page out for", () => {
    expect(
      [1440, 1280, 1024, 1023, 820, 600, 599, 390].map((width) =>
        primaryDevice({ id: "a", width, height: 800, scrollX: 0, scrollY: 0 }),
      ),
    ).toEqual(["desktop", "desktop", "desktop", "tablet", "tablet", "tablet", "phone", "phone"]);
  });

  it("shows the saved view at its own device, the top elsewhere, and never a top for a footer", () => {
    const scrolled = version(3, { width: 1037, height: 720, scrollY: 520 }, [
      capture("d-top", "desktop", "top", DESKTOP),
      capture("t-top", "tablet", "top", TABLET),
      capture("t-foot", "tablet", "footer", TABLET),
      capture("p-top", "phone", "top", PHONE),
    ]);
    const original = { id: "v3", width: 1037, height: 720, scrollX: 0, scrollY: 520 };
    expect(frameFor(scrolled, "desktop", "current")).toEqual(original);
    expect(frameFor(scrolled, "tablet", "current")?.id).toBe("t-top");
    expect(frameFor(scrolled, "desktop", "top")?.id).toBe("d-top");
    expect(frameFor(scrolled, "tablet", "footer")).toEqual({
      id: "t-foot",
      width: 820,
      height: 1180,
      scrollX: 0,
      scrollY: 1640,
    });
    expect(frameFor(scrolled, "phone", "footer")).toBeNull();
    expect(frameFor(scrolled, "desktop", "footer")).toBeNull();

    // Saved before extra captures existed: the original is the top only if it was taken there.
    const legacyTop = version(1);
    expect(frameFor(legacyTop, "desktop", "top")?.id).toBe("v1");
    expect(frameFor(legacyTop, "tablet", "current")).toBeNull();
    expect(frameFor(legacyTop, "desktop", "footer")).toBeNull();
    expect(frameFor(version(2, { scrollY: 300 }), "desktop", "top")).toBeNull();
    expect(frameFor(version(2, { scrollY: null }), "desktop", "top")).toBeNull();
  });

  it("draws one divider only over the same size at a known, equal scroll", () => {
    const at = (scrollX: number | null, scrollY: number | null, width = 390) => ({
      id: "a",
      width,
      height: 844,
      scrollX,
      scrollY,
    });
    expect(framesAligned(at(0, 0), at(0, 0), "top")).toBe(true);
    expect(framesAligned(at(0, 400), at(0, 400), "current")).toBe(true);
    expect(framesAligned(at(0, 0), null, "top")).toBe(false);
    expect(framesAligned(null, null, "footer")).toBe(false);
    expect(framesAligned(at(0, 0), at(0, 0, 412), "top")).toBe(false);
    expect(framesAligned(at(0, 0), at(0, 12), "current")).toBe(false);
    expect(framesAligned(at(null, null), at(null, null), "current")).toBe(false);
    expect(framesAligned(at(0, null), at(0, null), "top")).toBe(false);
    // Footers meet at their bottoms, whatever height each page scrolled to get there.
    expect(framesAligned(at(0, 1640), at(0, 2210), "footer")).toBe(true);
    expect(framesAligned(at(0, null), at(0, 2210), "footer")).toBe(true);
    expect(framesAligned(at(null, 1640), at(null, 2210), "footer")).toBe(false);
    expect(framesAligned(at(0, 1640), at(24, 1640), "footer")).toBe(false);
  });

  it("explains a missing divider and offers a fresh capture only where one can line it up", () => {
    const legacy = version(1);
    const latest = version(3, {}, [
      capture("t-foot", "tablet", "footer", TABLET),
      capture("p-foot", "phone", "footer", PHONE, 2210),
    ]);
    expect(sizeColumn(legacy, latest, "phone", "footer")).toEqual({
      device: "phone",
      before: null,
      after: { id: "p-foot", width: 390, height: 844, scrollX: 0, scrollY: 2210 },
      aligned: false,
      issue: "before",
      width: 390,
      height: 844,
      // Version 1 can't be captured again, so nothing can meet Version 3 here.
      matchable: false,
    });

    const older = version(2, {}, [capture("p2-foot", "phone", "footer", PHONE)]);
    const newerMissing = version(3, {}, [capture("t-foot", "tablet", "footer", TABLET)]);
    expect(sizeColumn(older, newerMissing, "phone", "footer")).toMatchObject({
      issue: "after",
      width: 390,
      matchable: true,
    });
    // Chosen deliberately the other way round, the newer version is still the one to capture.
    expect(sizeColumn(newerMissing, older, "phone", "footer")).toMatchObject({
      issue: "before",
      matchable: true,
    });
    expect(sizeColumn(older, newerMissing, "tablet", "footer")).toMatchObject({
      issue: "before",
      matchable: false,
    });
    expect(sizeColumn(legacy, newerMissing, "phone", "top")).toMatchObject({
      before: null,
      after: null,
      issue: "both",
      width: 390,
      height: 844,
      matchable: false,
    });

    const wide = version(4, { width: 1440, height: 900 });
    expect(sizeColumn(legacy, wide, "desktop", "current")).toMatchObject({
      issue: "size",
      width: 1440,
      height: 900,
      // The saved view is matched at the top, where Version 1's own capture was taken.
      matchable: true,
    });
    expect(sizeColumn(version(1, { scrollY: 90 }), wide, "desktop", "current")).toMatchObject({
      issue: "size",
      matchable: false,
    });
    // Two different sizes share one box that holds each at the same scale.
    expect(sizeColumn(wide, version(5, { height: 1000 }), "desktop", "current")).toMatchObject({
      issue: "size",
      width: 1440,
      height: 1000,
    });
    expect(
      sizeColumn(version(1, { scrollY: 90 }), version(5, { scrollY: 0 }), "desktop", "current"),
    ).toMatchObject({ issue: "scroll", matchable: false });
    expect(sizeColumn(legacy, version(5), "desktop", "current")).toMatchObject({
      aligned: true,
      issue: null,
      matchable: false,
    });

    // D5 is only a picture of the design, so the app's first version is still the one to capture.
    const design: PreviewVersion = {
      ...version(5, {}, [capture("d-phone", "phone", "top", PHONE)]),
      source: { kind: "design", snapshotId: "snapshot", number: 5 },
    };
    expect(sizeColumn(design, version(1), "phone", "top").matchable).toBe(true);
    expect(sizeColumn(version(1), design, "phone", "top").matchable).toBe(true);
  });
});
