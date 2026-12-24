import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type PreviewAnnotationPayload,
  type PreviewAnnotationRegionTarget,
} from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";

import { releaseCanvasMemory, releaseImageElement } from "~/browser/canvasMemory";
import type { ComposerImageAttachment } from "~/composerDraftStore";
import type { MessageResolver } from "~/i18n/messages";
import { readFileAsDataUrl } from "~/lib/imageCompression";
import { capturePreviewAnnotationScreenshot } from "~/lib/previewAnnotation";
import { readComposerImageBytes } from "../chat/composerAttachmentFiles";
import type { CompareFeedback } from "./compareTypes";
import type { FeedbackDraft } from "./feedbackTypes";
import {
  FEEDBACK_PIN_COLORS,
  type FeedbackPaint,
  type FeedbackRefusal,
  feedbackRefusal,
  feedbackSizes,
  pinRadius,
  planFeedback,
} from "./prepareFeedback.logic";

export { safeFeedbackAddress } from "./prepareFeedback.logic";

function refusalError(refusal: FeedbackRefusal, m: MessageResolver): Error {
  switch (refusal) {
    case "no-pins":
      return new Error(m(msg("Add at least one pin before sending feedback.")));
    case "all-hidden":
      return new Error(m(msg("Every pin is hidden. Show at least one before sending feedback.")));
    case "empty-note":
      return new Error(m(msg("Write a note for every pin before sending feedback.")));
    case "comment-too-long":
      return new Error(m(msg("These notes are too long to send together. Shorten some notes.")));
    case "unsupported-image":
      return new Error(
        m(msg("This snapshot can't be marked up. Take a new snapshot and try again.")),
      );
    case "image-too-large":
      return new Error(m(msg("This snapshot is too large to send. Try a smaller window size.")));
  }
}

const pinRing = (radius: number) => Math.max(2, Math.round(radius / 6));

/** Half the side of a square that holds a whole pin, antialiased edge included. */
const pinReach = (radius: number) => radius + pinRing(radius) + 2;

function paint(ctx: CanvasRenderingContext2D, item: FeedbackPaint) {
  if (item.kind === "mask") {
    ctx.fillStyle = FEEDBACK_PIN_COLORS.mask;
    ctx.fillRect(item.rect.x, item.rect.y, item.rect.width, item.rect.height);
    return;
  }
  const ring = pinRing(item.radius);
  ctx.beginPath();
  ctx.arc(item.x, item.y, item.radius + ring + 1, 0, Math.PI * 2);
  ctx.fillStyle = FEEDBACK_PIN_COLORS.edge;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(item.x, item.y, item.radius + ring, 0, Math.PI * 2);
  ctx.fillStyle = FEEDBACK_PIN_COLORS.ring;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(item.x, item.y, item.radius, 0, Math.PI * 2);
  ctx.fillStyle = FEEDBACK_PIN_COLORS.fill;
  ctx.fill();
  ctx.font = `800 ${Math.round(item.radius * (item.label.length > 1 ? 0.9 : 1.05))}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = FEEDBACK_PIN_COLORS.label;
  ctx.fillText(item.label, item.x, item.y + 0.5);
}

async function decodeFrame(src: string, m: MessageResolver): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
  } catch {
    throw refusalError("unsupported-image", m);
  }
  if (!image.naturalWidth || !image.naturalHeight) throw refusalError("unsupported-image", m);
  return image;
}

/** Copies the picture beneath each pin side by side, so a pin can be taken off again later. */
function copyUnderPins(
  clean: HTMLCanvasElement,
  regions: readonly PreviewAnnotationRegionTarget[],
  reach: number,
  m: MessageResolver,
): string {
  const side = reach * 2;
  const strip = document.createElement("canvas");
  try {
    strip.width = side * regions.length;
    strip.height = side;
    const ctx = strip.getContext("2d");
    if (!ctx) throw refusalError("unsupported-image", m);
    for (const [index, { rect }] of regions.entries()) {
      const left = rect.x - reach;
      ctx.drawImage(clean, left, rect.y - reach, side, side, index * side, 0, side, side);
    }
    return strip.toDataURL("image/png");
  } finally {
    releaseCanvasMemory(strip);
  }
}

/** Null when the picture is over the size limit. */
async function withPicture(
  annotation: PreviewAnnotationPayload,
  m: MessageResolver,
): Promise<CompareFeedback | null> {
  const result = capturePreviewAnnotationScreenshot(annotation);
  if (result.status !== "captured") throw refusalError("unsupported-image", m);
  const { file } = result;
  if (file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) return null;
  await readComposerImageBytes(file);
  const attachment: ComposerImageAttachment = {
    type: "image",
    id: annotation.id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: annotation.screenshot!.dataUrl,
    file,
  };
  return { annotation, attachment };
}

/** Builds the marked-up PNG and annotation sent to the agent; throws a readable Error. */
export async function prepareFeedback(draft: FeedbackDraft): Promise<CompareFeedback> {
  const m = await getMessages();
  const refusal = feedbackRefusal(draft);
  if (refusal) throw refusalError(refusal, m);
  const image = await decodeFrame(draft.frame.src, m);
  const createdAt = new Date().toISOString();
  try {
    for (const size of feedbackSizes(draft.frame.width, draft.frame.height)) {
      const plan = planFeedback(draft, size, createdAt);
      if (plan === "comment-too-long") throw refusalError(plan, m);
      const canvas = document.createElement("canvas");
      let dataUrl: string;
      let underPins: string;
      try {
        canvas.width = plan.width;
        canvas.height = plan.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw refusalError("unsupported-image", m);
        ctx.drawImage(image, 0, 0, plan.width, plan.height);
        // Masks are painted first so pin labels stay readable and nothing beneath them survives.
        for (const item of plan.paints) if (item.kind === "mask") paint(ctx, item);
        const reach = pinReach(pinRadius(plan.width, plan.height));
        underPins = copyUnderPins(canvas, plan.regions, reach, m);
        for (const item of plan.paints) if (item.kind === "pin") paint(ctx, item);
        dataUrl = canvas.toDataURL("image/png");
      } finally {
        releaseCanvasMemory(canvas);
      }
      const annotation: PreviewAnnotationPayload = {
        id: draft.id,
        sourceVersionId: draft.versionId,
        pageUrl: plan.pageUrl,
        pageTitle: plan.pageTitle,
        createdAt,
        comment: plan.comment,
        elements: plan.elements,
        styleChanges: [],
        strokes: [],
        regions: plan.regions,
        screenshot: {
          dataUrl,
          width: plan.width,
          height: plan.height,
          cropRect: { x: 0, y: 0, width: plan.width, height: plan.height },
          underPins,
        },
      };
      const prepared = await withPicture(annotation, m);
      if (prepared) return prepared;
    }
    throw refusalError("image-too-large", m);
  } finally {
    releaseImageElement(image);
  }
}

/**
 * Draws the picture again with only the pins `after` keeps. Pictures without saved pixels beneath
 * their pins get a removed pin covered instead. Throws when the picture cannot be redrawn.
 */
export async function redrawFeedback(
  picture: ComposerImageAttachment,
  before: PreviewAnnotationPayload,
  after: PreviewAnnotationPayload,
): Promise<CompareFeedback> {
  const m = await getMessages();
  const saved = before.screenshot?.underPins;
  const canvas = document.createElement("canvas");
  let image: HTMLImageElement | undefined;
  let strip: HTMLImageElement | undefined;
  try {
    image = await decodeFrame(await readFileAsDataUrl(picture.file), m);
    if (saved) strip = await decodeFrame(saved, m);
    const { naturalWidth: width, naturalHeight: height } = image;
    const drawn = before.screenshot;
    if (drawn && (drawn.width !== width || drawn.height !== height))
      throw refusalError("unsupported-image", m);
    const radius = pinRadius(width, height);
    const reach = pinReach(radius);
    const side = reach * 2;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw refusalError("unsupported-image", m);
    ctx.drawImage(image, 0, 0);
    const kept = new Set(after.regions.map(({ id }) => id));
    for (const [index, { id, rect }] of before.regions.entries()) {
      if (strip) {
        const [left, top] = [rect.x - reach, rect.y - reach];
        ctx.clearRect(left, top, side, side);
        ctx.drawImage(strip, index * side, 0, side, side, left, top, side, side);
      } else if (!kept.has(id)) {
        ctx.beginPath();
        ctx.arc(rect.x, rect.y, reach, 0, Math.PI * 2);
        ctx.fillStyle = FEEDBACK_PIN_COLORS.mask;
        ctx.fill();
      }
    }
    const underPins = strip && copyUnderPins(canvas, after.regions, reach, m);
    for (const [index, { rect }] of after.regions.entries())
      paint(ctx, { kind: "pin", x: rect.x, y: rect.y, radius, label: String(index + 1) });
    const prepared = await withPicture(
      {
        ...after,
        screenshot: {
          dataUrl: canvas.toDataURL("image/png"),
          width,
          height,
          cropRect: before.screenshot?.cropRect ?? { x: 0, y: 0, width, height },
          ...(underPins && { underPins }),
        },
      },
      m,
    );
    if (!prepared) throw refusalError("image-too-large", m);
    return prepared;
  } finally {
    releaseCanvasMemory(canvas);
    if (image) releaseImageElement(image);
    if (strip) releaseImageElement(strip);
  }
}
