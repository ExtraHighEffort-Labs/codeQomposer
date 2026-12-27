import { fitImageAttachmentSize } from "@t3tools/client-runtime/image-attachment-size";
import {
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  type PreviewAnnotationElementTarget,
  type PreviewAnnotationRect,
  type PreviewAnnotationRegionTarget,
} from "@t3tools/contracts";

import { designPinPage } from "./designPins.logic";
import {
  sharedPins,
  type FeedbackDraft,
  type FeedbackElement,
  type FeedbackPin,
  type FeedbackRect,
} from "./feedbackTypes";

export const NEUTRAL_FEEDBACK_ADDRESS = "about:blank";
const ADDRESS_MAX_CHARS = 2048;
const TITLE_MAX_CHARS = 2048;
const STYLE_VALUE_MAX_CHARS = 120;
const FEEDBACK_MAX_ENCODE_ATTEMPTS = 4;
const DOWNSCALE_STEP = 0.75;

export const FEEDBACK_PIN_COLORS = {
  ring: "#fffaf2",
  edge: "#00000073",
  mask: "#22232a",
} as const;

const SAFE_PROTOCOLS = new Set(["http:", "https:"]);
const SAFE_TAG = /^[a-z][a-z0-9-]{0,63}$/;
const ALLOWED_STYLES = new Set([
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-decoration",
  "text-transform",
  "display",
  "position",
  "width",
  "height",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
  "margin",
  "padding",
  "gap",
  "flex-direction",
  "justify-content",
  "align-items",
  "border",
  "border-color",
  "border-width",
  "border-style",
  "border-radius",
  "box-shadow",
  "opacity",
  "overflow",
  "z-index",
]);

// Segments that look like credentials or signed tokens end the shared path.
function isPrivatePathSegment(segment: string): boolean {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return true;
  }
  if (/[=@;~]/.test(decoded)) return true;
  if (decoded.length >= 24 && /\d/.test(decoded) && /^[A-Za-z0-9_\-.+/]+$/.test(decoded))
    return true;
  return /^[A-Fa-f0-9]{16,}$/.test(decoded);
}

export function safeFeedbackAddress(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return NEUTRAL_FEEDBACK_ADDRESS;
  }
  if (!SAFE_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) return NEUTRAL_FEEDBACK_ADDRESS;
  const kept: string[] = [];
  for (const segment of parsed.pathname.split("/").slice(1)) {
    if (isPrivatePathSegment(segment)) break;
    kept.push(segment);
  }
  const address = `${parsed.protocol}//${parsed.host}/${kept.join("/")}`;
  return address.length > ADDRESS_MAX_CHARS ? `${parsed.protocol}//${parsed.host}/` : address;
}

function safeElementTag(tag: string): string {
  const normalized = tag.trim().toLowerCase();
  return SAFE_TAG.test(normalized) ? normalized : "element";
}

export function safeElementStyles(styles: Readonly<Record<string, string>>): string {
  return Object.entries(styles)
    .flatMap(([property, raw]) => {
      const name = property.trim().toLowerCase();
      const value = String(raw).trim();
      if (!ALLOWED_STYLES.has(name) || !value || value.length > STYLE_VALUE_MAX_CHARS) return [];
      if (/[\n\r;{}<>\\]|url\(|:\/\/|expression\(|image-set\(|@import/i.test(value)) return [];
      return [`${name}: ${value};`];
    })
    .join("\n");
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** Covers every pixel the fraction rectangle touches, so a mask never leaves a sliver. */
export function coverRect(
  rect: FeedbackRect,
  width: number,
  height: number,
): PreviewAnnotationRect {
  const left = clamp01(Math.min(rect.x, rect.x + rect.width));
  const top = clamp01(Math.min(rect.y, rect.y + rect.height));
  const right = clamp01(Math.max(rect.x, rect.x + rect.width));
  const bottom = clamp01(Math.max(rect.y, rect.y + rect.height));
  const x = Math.max(0, Math.floor(left * width) - 1);
  const y = Math.max(0, Math.floor(top * height) - 1);
  return {
    x,
    y,
    width: Math.min(width, Math.ceil(right * width) + 1) - x,
    height: Math.min(height, Math.ceil(bottom * height) + 1) - y,
  };
}

function boundsRect(rect: FeedbackRect, width: number, height: number): PreviewAnnotationRect {
  const x = Math.round(clamp01(rect.x) * width);
  const y = Math.round(clamp01(rect.y) * height);
  return {
    x,
    y,
    width: Math.round(clamp01(rect.x + rect.width) * width) - x,
    height: Math.round(clamp01(rect.y + rect.height) * height) - y,
  };
}

/** Where a pin sits: one point, or the area its note is about, whose corner is then that point. */
function pinRect(pin: FeedbackPin, width: number, height: number): PreviewAnnotationRect {
  if (!pin.area) return { ...pinPoint(pin, width, height), width: 1, height: 1 };
  const rect = boundsRect(pin.area, width, height);
  return { ...rect, width: Math.max(2, rect.width), height: Math.max(2, rect.height) };
}

export const isArea = ({ width, height }: PreviewAnnotationRect) => width > 1 || height > 1;

/** Where a number is drawn. An area's sits just off its corner, whole even at the picture's edge. */
export function badgePoint(
  rect: PreviewAnnotationRect,
  reach: number,
  width: number,
  height: number,
) {
  if (!isArea(rect)) return { x: rect.x, y: rect.y };
  const off = Math.round(reach / 2);
  return {
    x: Math.max(reach, Math.min(width - reach, rect.x - off)),
    y: Math.max(reach, Math.min(height - reach, rect.y - off)),
  };
}

function pinPoint(pin: { readonly x: number; readonly y: number }, w: number, h: number) {
  return { x: Math.round(clamp01(pin.x) * (w - 1)), y: Math.round(clamp01(pin.y) * (h - 1)) };
}

export function pinRadius(width: number, height: number): number {
  return Math.max(9, Math.min(18, Math.round(Math.min(width, height) / 40)));
}

export type FeedbackRefusal =
  | "no-pins"
  | "all-hidden"
  | "empty-note"
  | "comment-too-long"
  | "unsupported-image"
  | "image-too-large";

export function feedbackRefusal(draft: FeedbackDraft): FeedbackRefusal | null {
  if (draft.pins.length === 0) return "no-pins";
  const pins = sharedPins(draft.pins);
  if (pins.length === 0) return "all-hidden";
  if (pins.some((pin) => !pin.note.trim())) return "empty-note";
  const { width, height, src } = draft.frame;
  if (!(width > 0 && height > 0) || !/^data:image\/(png|jpeg|webp);base64,/i.test(src))
    return "unsupported-image";
  return null;
}

/** Sizes to try, largest first: the attachment edge cap, then shrinking until the bytes fit. */
export function feedbackSizes(width: number, height: number) {
  const first = fitImageAttachmentSize({ width, height }) ?? { width, height };
  return Array.from({ length: FEEDBACK_MAX_ENCODE_ATTEMPTS }, (_unused, step) => {
    const scale = DOWNSCALE_STEP ** step;
    return {
      width: Math.max(1, Math.round(first.width * scale)),
      height: Math.max(1, Math.round(first.height * scale)),
    };
  });
}

export interface FeedbackPlan {
  readonly width: number;
  readonly height: number;
  /** Redacted boxes. Regions are drawn around these, never over them. */
  readonly masks: readonly PreviewAnnotationRect[];
  readonly comment: string;
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly regions: readonly PreviewAnnotationRegionTarget[];
  readonly elements: readonly PreviewAnnotationElementTarget[];
}

function includedElement(draft: FeedbackDraft, element: FeedbackElement | null) {
  return draft.includeElements ? element : null;
}

function feedbackComment(draft: FeedbackDraft, width: number, height: number): string {
  return sharedPins(draft.pins)
    .map((pin, index) => {
      const place = pinRect(pin, width, height);
      const area = isArea(place)
        ? ` area [${place.x},${place.y} ${place.width}×${place.height} px]`
        : "";
      const element = includedElement(draft, pin.element);
      const bounds = element && boundsRect(element.rect, width, height);
      const tag =
        element && bounds
          ? ` <${safeElementTag(element.tag)}> [${bounds.x},${bounds.y} ${bounds.width}×${bounds.height} px]`
          : "";
      return `#${index + 1} (${place.x}, ${place.y} px)${area}${tag} ${pin.note.trim()}`;
    })
    .join("\n");
}

/** Everything sent is derived here; nothing from the frame passes through except masked pixels. */
export function planFeedback(
  draft: FeedbackDraft,
  size: { readonly width: number; readonly height: number },
  pickedAt: string,
): FeedbackPlan | "comment-too-long" {
  const { width, height } = size;
  const comment = feedbackComment(draft, width, height);
  if (comment.length > COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS) return "comment-too-long";
  const pageUrl = draft.includeAddress
    ? safeFeedbackAddress(draft.frame.url)
    : NEUTRAL_FEEDBACK_ADDRESS;
  const pageTitle = draft.design
    ? designPinPage(draft.design)
    : draft.includeAddress && pageUrl !== NEUTRAL_FEEDBACK_ADDRESS
      ? draft.frame.title?.trim().slice(0, TITLE_MAX_CHARS) || null
      : null;
  const pins = sharedPins(draft.pins);
  const covered = draft.hideSensitive ? [...draft.masks, ...draft.hints.fields] : draft.masks;
  const masks = covered.map((rect) => coverRect(rect, width, height));
  const regions = pins.map((pin) => ({ id: pin.id, rect: pinRect(pin, width, height) }));
  const elements = pins.flatMap((pin): PreviewAnnotationElementTarget[] => {
    const element = includedElement(draft, pin.element);
    if (!element) return [];
    return [
      {
        id: pin.id,
        rect: boundsRect(element.rect, width, height),
        element: {
          pageUrl,
          pageTitle,
          tagName: safeElementTag(element.tag),
          selector: element.designId ? `[data-od-id="${element.designId}"]` : null,
          htmlPreview: "",
          componentName: null,
          source: null,
          stack: [],
          styles: safeElementStyles(element.styles),
          pickedAt,
        },
      },
    ];
  });
  return { width, height, masks, comment, pageUrl, pageTitle, regions, elements };
}
