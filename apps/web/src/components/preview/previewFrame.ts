import { fitImageAttachmentSize } from "@t3tools/client-runtime/image-attachment-size";
import {
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type PreviewAnnotationPayload,
} from "@t3tools/contracts";
import { releaseCanvasMemory, releaseImageElement } from "~/browser/canvasMemory";
import type { ComposerImageAttachment } from "~/composerDraftStore";
import { capturePreviewAnnotationScreenshot } from "~/lib/previewAnnotation";
import { randomUUID } from "~/lib/utils";
import { readComposerImageBytes } from "../chat/composerAttachmentFiles";

export interface FramePage {
  readonly runtimeTabId: string;
  readonly url: string;
  readonly title: string | null;
}

export interface PreviewFrame extends FramePage {
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

export interface FramePin {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly note: string;
}

interface PreviewGuest extends HTMLElement {
  capturePage?: () => Promise<{ isEmpty(): boolean; toDataURL(): string }>;
}

function canvasPng(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Missing preview frame"));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  });
}

export async function captureFrame(
  page: FramePage,
  stream?: HTMLCanvasElement | null,
): Promise<PreviewFrame | null> {
  if (stream === null) return null;
  let source: HTMLImageElement | HTMLCanvasElement;
  let ownedImage: HTMLImageElement | null = null;
  if (stream) {
    source = stream;
  } else {
    const guest = document.querySelector<PreviewGuest>(
      `[data-preview-viewport="${CSS.escape(page.runtimeTabId)}"] webview`,
    );
    const frame = await guest?.capturePage?.();
    if (!frame || frame.isEmpty() || !guest?.isConnected) return null;
    ownedImage = new Image();
    ownedImage.src = frame.toDataURL();
    source = ownedImage;
    try {
      await ownedImage.decode();
    } catch {
      releaseImageElement(ownedImage);
      return null;
    }
  }
  try {
    const width = source.width;
    const height = source.height;
    if (!width || !height) return null;
    const size = fitImageAttachmentSize({ width, height });
    if (!size) {
      return {
        ...page,
        width,
        height,
        src: source instanceof HTMLCanvasElement ? await canvasPng(source) : source.src,
      };
    }
    const canvas = document.createElement("canvas");
    try {
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(source, 0, 0, size.width, size.height);
      return { ...page, ...size, src: await canvasPng(canvas) };
    } finally {
      releaseCanvasMemory(canvas);
    }
  } finally {
    releaseImageElement(ownedImage);
  }
}

export function pinComment(pins: readonly FramePin[]) {
  return pins
    .map(
      (pin, index) =>
        `#${index + 1} (${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%) ${pin.note.trim()}`,
    )
    .join("\n");
}

export async function prepareFrameAnnotation(
  frame: PreviewFrame,
  pins: readonly FramePin[],
  sourceVersionId: string | null = null,
) {
  const comment = pinComment(pins);
  if (
    !comment ||
    comment.length > COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS ||
    pins.some((pin) => !pin.note.trim())
  )
    return null;
  const { width, height } = frame;
  const canvas = document.createElement("canvas");
  const image = new Image();
  let dataUrl: string;
  let regions: Array<{
    readonly id: string;
    readonly rect: { x: number; y: number; width: number; height: number };
  }>;
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    image.src = frame.src;
    await image.decode();
    ctx.drawImage(image, 0, 0);
    const radius = Math.max(8, Math.min(24, Math.min(width, height) / 30));
    regions = pins.map((pin, i) => {
      const x = Math.round(pin.x * (width - 1)),
        y = Math.round(pin.y * (height - 1));
      const cx = Math.max(radius + 2, Math.min(width - radius - 2, x + radius));
      const cy = Math.max(
        radius + 2,
        Math.min(height - radius - 2, y + (y > height / 2 ? -1 : 1) * radius * 1.6),
      );
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(cx, cy);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#151719";
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = "#ffd43b";
      ctx.fill();
      ctx.stroke();
      ctx.font = `bold ${radius}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#151719";
      ctx.fillText(String(i + 1), cx, cy);
      return { id: pin.id, rect: { x, y, width: 1, height: 1 } };
    });
    dataUrl = await canvasPng(canvas);
  } finally {
    releaseImageElement(image);
    releaseCanvasMemory(canvas);
  }
  const annotation: PreviewAnnotationPayload = {
    id: randomUUID(),
    sourceVersionId,
    pageUrl: frame.url,
    pageTitle: frame.title?.slice(0, 2048) ?? null,
    createdAt: new Date().toISOString(),
    comment,
    elements: [],
    styleChanges: [],
    strokes: [],
    regions,
    screenshot: {
      dataUrl,
      width,
      height,
      cropRect: { x: 0, y: 0, width, height },
    },
  };
  const result = capturePreviewAnnotationScreenshot(annotation);
  if (result.status !== "captured" || result.file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
    return null;
  const file = result.file;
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
