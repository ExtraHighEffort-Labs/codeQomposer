import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type PreviewAnnotationPayload,
  type PreviewAnnotationRect,
  type PreviewAnnotationRegionTarget,
} from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";

import { releaseCanvasMemory, releaseImageElement } from "~/browser/canvasMemory";
import type { ComposerImageAttachment } from "~/composerDraftStore";
import type { MessageResolver } from "~/i18n/messages";
import { readFileAsDataUrl } from "~/lib/imageCompression";
import { capturePreviewAnnotationScreenshot } from "~/lib/previewAnnotation";
import { hasFramePins } from "~/lib/previewAnnotationNotes";
import { readComposerImageBytes } from "../chat/composerAttachmentFiles";
import type { CompareFeedback } from "./compareTypes";
import type { FeedbackDraft } from "./feedbackTypes";
import { PIN_INK, pinColor } from "./pinColors";
import {
  badgePoint,
  FEEDBACK_PIN_COLORS,
  type FeedbackRefusal,
  feedbackRefusal,
  feedbackSizes,
  isArea,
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

const frameRadius = (width: number, height: number) =>
  Math.max(8, Math.min(24, Math.min(width, height) / 30));

// Include the offset badge, its outline and the line back to the target.
const frameReach = (radius: number) => Math.ceil(radius * 2.6) + 3;

function paintFramePin(
  ctx: CanvasRenderingContext2D,
  { x, y }: PreviewAnnotationRect,
  radius: number,
  number: number | null,
) {
  const { width, height } = ctx.canvas;
  const cx = Math.max(radius + 2, Math.min(width - radius - 2, x + radius));
  const cy = Math.max(
    radius + 2,
    Math.min(height - radius - 2, y + (y > height / 2 ? -1 : 1) * radius * 1.6),
  );
  const cover = number === null;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(cx, cy);
  ctx.lineWidth = cover ? 6 : 3;
  ctx.lineCap = cover ? "round" : "butt";
  ctx.strokeStyle = cover ? FEEDBACK_PIN_COLORS.mask : "#151719";
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = cover ? FEEDBACK_PIN_COLORS.mask : "#ffd43b";
  ctx.fill();
  ctx.stroke();
  if (cover) return;
  ctx.font = `bold ${radius}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#151719";
  ctx.fillText(String(number), cx, cy);
}

export function markUpFrame(
  ctx: CanvasRenderingContext2D,
  regions: readonly PreviewAnnotationRegionTarget[],
  m: MessageResolver,
): string {
  const radius = frameRadius(ctx.canvas.width, ctx.canvas.height);
  const under = copyUnderPins(ctx.canvas, regions, frameReach(radius), m);
  for (const [index, { rect }] of regions.entries()) paintFramePin(ctx, rect, radius, index + 1);
  return under;
}

function paintPin(
  ctx: CanvasRenderingContext2D,
  { x, y }: { readonly x: number; readonly y: number },
  radius: number,
  number: number,
) {
  const ring = pinRing(radius);
  const label = String(number);
  ctx.beginPath();
  ctx.arc(x, y, radius + ring + 1, 0, Math.PI * 2);
  ctx.fillStyle = FEEDBACK_PIN_COLORS.edge;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, radius + ring, 0, Math.PI * 2);
  ctx.fillStyle = FEEDBACK_PIN_COLORS.ring;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = pinColor(number);
  ctx.fill();
  ctx.font = `800 ${Math.round(radius * (label.length > 1 ? 0.9 : 1.05))}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = PIN_INK;
  ctx.fillText(label, x, y + 0.5);
}

const AREA_LINE = 2;
const AREA_TINT = 0.15;

/** A light tint with a two-tone outline, so the page stays readable and the edge shows on any color. */
function paintArea(ctx: CanvasRenderingContext2D, rect: PreviewAnnotationRect, number: number) {
  const color = pinColor(number);
  const { x, y, width, height } = rect;
  ctx.globalAlpha = AREA_TINT;
  ctx.fillStyle = color;
  ctx.fillRect(x, y, width, height);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = FEEDBACK_PIN_COLORS.edge;
  ctx.lineWidth = AREA_LINE + 2;
  ctx.strokeRect(x, y, width, height);
  ctx.strokeStyle = color;
  ctx.lineWidth = AREA_LINE;
  ctx.strokeRect(x, y, width, height);
}

/** The pixels a region is drawn on: its number, and its area with the outline. */
function drawnOn(rect: PreviewAnnotationRect, reach: number, width: number, height: number) {
  const { x, y } = badgePoint(rect, reach, width, height);
  const badge = { x: x - reach, y: y - reach, width: reach * 2, height: reach * 2 };
  if (!isArea(rect)) return [badge];
  const edge = AREA_LINE;
  return [
    badge,
    {
      x: rect.x - edge,
      y: rect.y - edge,
      width: rect.width + edge * 2,
      height: rect.height + edge * 2,
    },
  ];
}

/**
 * Draws numbers and areas on a picture whose redacted boxes are transparent, then fills those
 * boxes solid, so an area can never tint or outline them. Answers the pixels it drew on.
 */
function markUp(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  regions: readonly PreviewAnnotationRegionTarget[],
  m: MessageResolver,
): string {
  const { width, height } = canvas;
  const radius = pinRadius(width, height);
  const reach = pinReach(radius);
  const areas = regions.some(({ rect }) => isArea(rect));
  const underAreas = areas ? copyUnderAreas(canvas, regions, reach, m) : null;
  ctx.globalCompositeOperation = "source-atop";
  for (const [index, { rect }] of regions.entries())
    if (isArea(rect)) paintArea(ctx, rect, index + 1);
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = FEEDBACK_PIN_COLORS.mask;
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = "source-over";
  const under = underAreas ?? copyUnderPins(canvas, regions, reach, m);
  for (const [index, { rect }] of regions.entries())
    paintPin(ctx, badgePoint(rect, reach, width, height), radius, index + 1);
  return under;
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

/** A picture of the same size holding only what the regions are drawn on. Redacted boxes stay clear. */
function copyUnderAreas(
  clean: HTMLCanvasElement,
  regions: readonly PreviewAnnotationRegionTarget[],
  reach: number,
  m: MessageResolver,
): string {
  const kept = document.createElement("canvas");
  try {
    kept.width = clean.width;
    kept.height = clean.height;
    const ctx = kept.getContext("2d");
    if (!ctx) throw refusalError("unsupported-image", m);
    ctx.beginPath();
    for (const { rect } of regions)
      for (const box of drawnOn(rect, reach, clean.width, clean.height))
        ctx.rect(box.x, box.y, box.width, box.height);
    ctx.clip();
    ctx.drawImage(clean, 0, 0);
    return kept.toDataURL("image/png");
  } finally {
    releaseCanvasMemory(kept);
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
        // Clear pixels come to mean redacted ones, so the page itself must have none.
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, plan.width, plan.height);
        ctx.drawImage(image, 0, 0, plan.width, plan.height);
        for (const { x, y, width, height } of plan.masks) ctx.clearRect(x, y, width, height);
        underPins = markUp(canvas, ctx, plan.regions, m);
        dataUrl = canvas.toDataURL("image/png");
      } finally {
        releaseCanvasMemory(canvas);
      }
      const annotation: PreviewAnnotationPayload = {
        id: draft.id,
        sourceVersionId: draft.versionId,
        ...(draft.design ? { design: draft.design } : {}),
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
    const areas = before.regions.some(({ rect }) => isArea(rect));
    const frame = !areas && hasFramePins(before.comment);
    const reach = frame
      ? frameReach(frameRadius(width, height))
      : pinReach(pinRadius(width, height));
    // Without the page beneath an area, taking it off would mean hiding the page there.
    if (areas && (strip?.naturalWidth !== width || strip.naturalHeight !== height))
      throw refusalError("unsupported-image", m);
    const side = reach * 2;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw refusalError("unsupported-image", m);
    ctx.drawImage(image, 0, 0);
    const kept = new Set(after.regions.map(({ id }) => id));
    for (const [index, { id, rect }] of before.regions.entries()) {
      if (areas) {
        for (const box of drawnOn(rect, reach, width, height))
          ctx.clearRect(box.x, box.y, box.width, box.height);
      } else if (strip) {
        const [left, top] = [rect.x - reach, rect.y - reach];
        ctx.clearRect(left, top, side, side);
        ctx.drawImage(strip, index * side, 0, side, side, left, top, side, side);
      } else if (!kept.has(id)) {
        if (frame) {
          paintFramePin(ctx, rect, frameRadius(width, height), null);
          continue;
        }
        ctx.beginPath();
        ctx.arc(rect.x, rect.y, reach, 0, Math.PI * 2);
        ctx.fillStyle = FEEDBACK_PIN_COLORS.mask;
        ctx.fill();
      }
    }
    if (areas && strip) ctx.drawImage(strip, 0, 0);
    const underPins = frame
      ? markUpFrame(ctx, after.regions, m)
      : markUp(canvas, ctx, after.regions, m);
    const prepared = await withPicture(
      {
        ...after,
        screenshot: {
          dataUrl: canvas.toDataURL("image/png"),
          width,
          height,
          cropRect: before.screenshot?.cropRect ?? { x: 0, y: 0, width, height },
          ...(strip && { underPins }),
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
