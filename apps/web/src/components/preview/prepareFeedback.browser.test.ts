import type { PreviewAnnotationPayload } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { previewAnnotationNotes, withPreviewAnnotationNotes } from "~/lib/previewAnnotationNotes";
import type { FeedbackDraft } from "./feedbackTypes";
import { prepareFeedback, redrawFeedback } from "./prepareFeedback";
import { prepareFrameAnnotation } from "./previewFrame";

const WIDTH = 480;
const HEIGHT = 360;
const MASK = [0x22, 0x23, 0x2a, 255];

/** A page where every pixel differs from its neighbours, so a misplaced copy shows. */
function pagePicture() {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d")!;
  const pixels = ctx.createImageData(WIDTH, HEIGHT);
  for (let index = 0; index < WIDTH * HEIGHT; index++) {
    pixels.data.set([index % 251, (index * 7) % 241, (index >> 8) % 256, 255], index * 4);
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL("image/png");
}

function review(hidden: readonly string[] = []): FeedbackDraft {
  const pins = [
    { id: "corner", x: 0, y: 0 },
    { id: "covered", x: 0.5, y: 0.5 },
    // Overlaps the covered pin, so taking either off must not cut into the other.
    { id: "beside", x: 0.53, y: 0.5 },
  ];
  return {
    id: "review",
    frame: {
      runtimeTabId: "tab",
      url: "http://localhost:5173/",
      title: "Orders",
      src: pagePicture(),
      width: WIDTH,
      height: HEIGHT,
    },
    versionId: "v3",
    versionNumber: 3,
    tabId: null,
    capturedAt: "2026-12-20T10:00:00.000Z",
    hints: { elements: [], fields: [] },
    pins: pins.map((pin) => ({
      ...pin,
      note: `Fix ${pin.id}`,
      hidden: hidden.includes(pin.id),
      element: null,
    })),
    masks: [{ x: 0.42, y: 0.4, width: 0.13, height: 0.2 }],
    hideSensitive: true,
    includeAddress: true,
    includeElements: true,
  };
}

const without = (annotation: PreviewAnnotationPayload, id: string) =>
  withPreviewAnnotationNotes(
    annotation,
    previewAnnotationNotes(annotation)!.filter((note) => note.id !== id),
  );

async function picture(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0);
  return ctx;
}

async function pixel(src: string, x: number, y: number) {
  const ctx = await picture(src);
  return [...ctx.getImageData(x, y, 1, 1).data];
}

it("redraws the picture as if removed pins had never been shared", async () => {
  let current = await prepareFeedback(review());
  const removed: string[] = [];
  for (const id of ["covered", "corner"]) {
    removed.push(id);
    current = await redrawFeedback(
      current.attachment,
      current.annotation,
      without(current.annotation, id),
    );
    const expected = await prepareFeedback(review(removed));
    expect(current.annotation).toEqual({
      ...expected.annotation,
      createdAt: current.annotation.createdAt,
    });
    expect(current.attachment.previewUrl).toBe(expected.attachment.previewUrl);
    expect(await current.attachment.file.arrayBuffer()).toEqual(
      await expected.attachment.file.arrayBuffer(),
    );
  }
});

it("restores Compare callouts and renumbers overlapping pins after each removal", async () => {
  const { frame, pins } = review();
  const prepare = async (kept: typeof pins) => {
    const result = await prepareFrameAnnotation(frame, kept, "v3");
    if (!result) throw new Error("Expected a marked frame");
    return result;
  };
  let current = await prepare(pins);
  const older = { ...current.annotation, screenshot: null };
  const covered = await redrawFeedback(current.attachment, older, without(older, "corner"));
  expect(await pixel(covered.attachment.previewUrl, 14, 20)).toEqual(MASK);

  let kept = pins;
  for (const id of ["covered", "corner"]) {
    kept = kept.filter((pin) => pin.id !== id);
    current = await redrawFeedback(
      current.attachment,
      current.annotation,
      without(current.annotation, id),
    );
    const expected = await prepare(kept);
    expect(current.annotation.comment).toBe(expected.annotation.comment);
    expect(current.annotation.screenshot?.underPins).toBe(
      expected.annotation.screenshot?.underPins,
    );
    const actual = await picture(current.attachment.previewUrl);
    const fresh = await picture(expected.attachment.previewUrl);
    expect(actual.canvas.toDataURL()).toBe(fresh.canvas.toDataURL());
  }
});

it("keeps masked pixels out of what it saves beneath the pins", async () => {
  const { annotation } = await prepareFeedback(review(["corner", "beside"]));
  expect(await pixel(annotation.screenshot!.underPins!, 10, 10)).toEqual(MASK);
});

it("tints an area so the page stays readable, never over redacted pixels", async () => {
  const draft = review(["corner", "covered", "beside"]);
  const area = { x: 0, y: 0.3, width: 0.8, height: 0.5 };
  const pins = [
    { ...draft.pins[0]!, id: "area", hidden: false, x: area.x, y: area.y, area },
    { ...draft.pins[1]!, id: "spot", hidden: false, x: 0.9, y: 0.1 },
  ];
  const marked = await prepareFeedback({ ...draft, pins });
  const { previewUrl } = marked.attachment;
  const clear = await pixel(draft.frame.src, 60, 200);
  const tinted = await pixel(previewUrl, 60, 200);
  expect(tinted).not.toEqual(clear);
  for (const [index, value] of tinted.entries())
    expect(Math.abs(value - clear[index]!)).toBeLessThan(45);
  // The area runs across the redacted box, which must stay one solid color.
  expect(await pixel(previewUrl, 230, 180)).toEqual(MASK);
  expect(await pixel(previewUrl, 203, 145)).toEqual(MASK);
  expect(await pixel(marked.annotation.screenshot!.underPins!, 230, 180)).toEqual([0, 0, 0, 0]);

  for (const id of ["area", "spot"]) {
    const redrawn = await redrawFeedback(
      marked.attachment,
      marked.annotation,
      without(marked.annotation, id),
    );
    const expected = await prepareFeedback({ ...draft, pins: pins.filter((pin) => pin.id !== id) });
    expect(redrawn.annotation.screenshot).toEqual(expected.annotation.screenshot);
  }
});

it("covers a removed pin when the pixels beneath it were not kept", async () => {
  const { annotation, attachment } = await prepareFeedback(review(["beside"]));
  const older = { ...annotation, screenshot: null };
  const redrawn = await redrawFeedback(attachment, older, without(older, "corner"));
  expect(await pixel(redrawn.attachment.previewUrl, 2, 2)).toEqual(MASK);
  expect(await pixel(redrawn.attachment.previewUrl, 60, 60)).toEqual(
    await pixel(attachment.previewUrl, 60, 60),
  );
  expect(redrawn.annotation.screenshot?.underPins).toBeUndefined();

  const resized = { ...annotation, screenshot: { ...annotation.screenshot!, width: WIDTH / 2 } };
  await expect(redrawFeedback(attachment, resized, without(resized, "corner"))).rejects.toThrow(
    "can't be marked up",
  );
});
