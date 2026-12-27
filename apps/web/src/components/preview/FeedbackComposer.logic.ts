import {
  sharedPins,
  type FeedbackDraft,
  type FeedbackPin,
  type FeedbackRect,
} from "./feedbackTypes";

/** Row thumbnails are 64 by 40, so crops keep that shape. */
const THUMB_ASPECT = 1.6;
const MIN_CROP_PX = 160;
const AROUND_POINT_PX = 280;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** A crop of the frozen frame around a pin, as fractions of the frame, in the thumbnail's shape. */
export function thumbCrop(
  frame: { readonly width: number; readonly height: number },
  pin: Pick<FeedbackPin, "x" | "y" | "element" | "area">,
  aspect = THUMB_ASPECT,
): FeedbackRect {
  const { width: fw, height: fh } = frame;
  if (fw <= 0 || fh <= 0) return { x: 0, y: 0, width: 1, height: 1 };
  const rect = pin.area ?? pin.element?.rect;
  const cx = (rect ? rect.x + rect.width / 2 : pin.x) * fw;
  const cy = (rect ? rect.y + rect.height / 2 : pin.y) * fh;
  let w = rect
    ? Math.max(rect.width * fw * 1.25, rect.height * fh * 1.25 * aspect, MIN_CROP_PX)
    : AROUND_POINT_PX;
  let h = w / aspect;
  if (w > fw) {
    w = fw;
    h = w / aspect;
  }
  if (h > fh) {
    h = fh;
    w = h * aspect;
  }
  const x = clamp(cx - w / 2, 0, fw - w);
  const y = clamp(cy - h / 2, 0, fh - h);
  return { x: x / fw, y: y / fh, width: w / fw, height: h / fh };
}

/** Places the frame, the pin's spot and any area inside a thumbnail showing `crop`, in %. */
export function thumbLayout(crop: FeedbackRect, pin: Pick<FeedbackPin, "x" | "y" | "area">) {
  const { area } = pin;
  return {
    ...(area
      ? {
          area: {
            left: `${((area.x - crop.x) / crop.width) * 100}%`,
            top: `${((area.y - crop.y) / crop.height) * 100}%`,
            width: `${(area.width / crop.width) * 100}%`,
            height: `${(area.height / crop.height) * 100}%`,
          },
        }
      : {}),
    image: {
      width: `${100 / crop.width}%`,
      height: `${100 / crop.height}%`,
      left: `${(-crop.x / crop.width) * 100}%`,
      top: `${(-crop.y / crop.height) * 100}%`,
    },
    spot: {
      left: `${clamp((pin.x - crop.x) / crop.width, 0, 1) * 100}%`,
      top: `${clamp((pin.y - crop.y) / crop.height, 0, 1) * 100}%`,
    },
  };
}

/** Whether a send that never got an answer may already have carried this pin. */
export function mayBeSent(draft: Pick<FeedbackDraft, "attempts">, id: string): boolean {
  return !!draft.attempts?.some(({ pins }) => pins.some((pin) => pin.id === id));
}

export type FeedbackReadiness =
  | { readonly status: "empty" }
  | { readonly status: "hidden" }
  | { readonly status: "unwritten"; readonly numbers: readonly number[] }
  | { readonly status: "ready"; readonly count: number };

/** Review needs at least one shown pin and a written note on every shown pin. */
export function feedbackReadiness(pins: readonly FeedbackPin[]): FeedbackReadiness {
  if (pins.length === 0) return { status: "empty" };
  const count = sharedPins(pins).length;
  if (count === 0) return { status: "hidden" };
  const numbers = pins.flatMap((pin, index) => (pin.hidden || pin.note.trim() ? [] : [index + 1]));
  return numbers.length > 0 ? { status: "unwritten", numbers } : { status: "ready", count };
}
