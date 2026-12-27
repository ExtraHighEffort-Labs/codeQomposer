import type { DesignPinSource } from "@t3tools/contracts";

import type { FramePin, PreviewFrame } from "./previewFrame";

export interface FeedbackRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FeedbackElement {
  readonly tag: string;
  readonly label: string;
  readonly rect: FeedbackRect;
  readonly styles: Readonly<Record<string, string>>;
  /** The element's `data-od-id`, on a design only. */
  readonly designId?: string;
}

export interface FeedbackHints {
  readonly elements: readonly FeedbackElement[];
  readonly fields: readonly FeedbackRect[];
}

export interface FeedbackPin extends FramePin {
  readonly hidden: boolean;
  readonly element: FeedbackElement | null;
  /** The part of the picture the note is about. The pin then sits on its top left corner. */
  readonly area?: FeedbackRect;
}

/** Hidden pins stay on this device. Shared numbers count only these. */
export function sharedPins(pins: readonly FeedbackPin[]): readonly FeedbackPin[] {
  return pins.filter((pin) => !pin.hidden);
}

/** One version handed over for sending, matched to the server's copy by its exact comment. */
export interface FeedbackAttempt {
  readonly comment: string;
  readonly pins: readonly FeedbackPin[];
  /** Covered areas and sharing choices, which the server's copy cannot show. */
  readonly choices: string;
}

// Points and rectangles are fractions of this exact frozen image, independent of display size.
export interface FeedbackDraft {
  readonly id: string;
  /** Acknowledged delivery retained here until the receipt can be filed. */
  readonly delivery?: Pick<FeedbackReceipt, "runId" | "sentAt">;
  /** Versions that may already have reached the server. */
  readonly attempts?: readonly FeedbackAttempt[];
  readonly frame: PreviewFrame;
  /** The saved Preview version, or the saved design when `design` is set. */
  readonly versionId: string | null;
  /** A Preview version's number. A design's own number is in `design`. */
  readonly versionNumber: number | null;
  readonly design?: DesignPinSource;
  readonly tabId: string | null;
  readonly capturedAt: string;
  readonly hints: FeedbackHints;
  readonly pins: readonly FeedbackPin[];
  readonly masks: readonly FeedbackRect[];
  readonly hideSensitive: boolean;
  readonly includeAddress: boolean;
  readonly includeElements: boolean;
}

export interface FeedbackReceipt {
  readonly id: string;
  /** Screenshot order, independent of the current list order. Older receipts used list order. */
  readonly pinIds?: readonly string[];
  /** Present while it is unknown which version the server kept; `pins` is then the last one tried. */
  readonly attempts?: readonly FeedbackAttempt[];
  readonly versionId: string | null;
  readonly versionNumber: number | null;
  readonly design?: DesignPinSource;
  readonly pins: readonly FeedbackPin[];
  readonly sentAt: string;
  readonly runId: string | null;
  readonly accepted: readonly string[];
}
