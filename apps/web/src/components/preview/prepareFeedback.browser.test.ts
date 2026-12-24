import type { PreviewAnnotationPayload } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { previewAnnotationNotes, withPreviewAnnotationNotes } from "~/lib/previewAnnotationNotes";
import type { FeedbackDraft } from "./feedbackTypes";
import { prepareFeedback, redrawFeedback } from "./prepareFeedback";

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

async function pixel(src: string, x: number, y: number) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0);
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

it("keeps masked pixels out of what it saves beneath the pins", async () => {
  const { annotation } = await prepareFeedback(review(["corner", "beside"]));
  expect(await pixel(annotation.screenshot!.underPins!, 10, 10)).toEqual(MASK);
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
