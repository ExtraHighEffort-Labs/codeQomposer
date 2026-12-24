import type { ComposerContextRecord, KnownComposerContextRecord } from "@t3tools/contracts";
import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";
import { asKnownContextRecord } from "~/lib/composerContextRecords";
import type { ChatImageAttachment } from "../../types";
import type { FeedbackPin, FeedbackReceipt } from "../preview/feedbackTypes";
import { receiptAsSent } from "../preview/FeedbackResults.logic";

type PreviewAnnotationRecord = Extract<KnownComposerContextRecord, { kind: "preview-annotation" }>;

export interface SentFeedbackMatch {
  readonly receipt: FeedbackReceipt;
  readonly record: PreviewAnnotationRecord;
  readonly image: ChatImageAttachment;
}

/**
 * A message shows the sent-feedback card only when exactly one of its referenced annotations
 * is a receipt sent from here, linked to the local or uploaded screenshot.
 * Anything ambiguous keeps the ordinary chips.
 */
export function matchSentFeedback(input: {
  readonly receipts: readonly FeedbackReceipt[];
  readonly records: readonly ComposerContextRecord[];
  readonly referencedContextIds: ReadonlySet<string>;
  readonly images: readonly ChatImageAttachment[];
}): SentFeedbackMatch | null {
  if (input.receipts.length === 0) return null;
  const recordsById = new Map(input.records.map((record) => [record.contextId, record]));
  const matches = input.records.flatMap((candidate) => {
    const record = asKnownContextRecord(candidate);
    if (record?.kind !== "preview-annotation") return [];
    if (!input.referencedContextIds.has(record.contextId)) return [];
    const receipts = input.receipts.flatMap((receipt) => receiptAsSent(receipt, record) ?? []);
    let imageId = record.annotationId;
    if (record.screenshotContextId !== undefined) {
      const screenshot = asKnownContextRecord(recordsById.get(record.screenshotContextId));
      if (screenshot?.kind !== "image") return [];
      if (
        screenshot.attachmentId !== imageId &&
        screenshot.contextId !== toKindScopedComposerContextId("image", record.annotationId)
      )
        return [];
      imageId = screenshot.attachmentId;
    }
    const images = input.images.filter((image) => image.id === imageId);
    const receipt = receipts[0];
    const image = images[0];
    if (receipts.length !== 1 || images.length !== 1 || !receipt || !image) return [];
    if (receipt.pins.length === 0) return [];
    return [{ receipt, record, image }];
  });
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

const SHORT_NAME_WORDS = 3;
const SHORT_NAME_CHARS = 22;

function clip(text: string, max: number) {
  const chars = Array.from(text);
  return chars.length <= max
    ? text
    : `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

export interface SentFeedbackNote {
  readonly number: number;
  readonly shortName: string;
  /** False when the short name is only the start of the note, so it need not repeat. */
  readonly named: boolean;
  readonly note: string;
}

/** Every sent pin in order; numbers match the picture. Older receipts can hold hidden pins that were sent. */
export function sentFeedbackNotes(pins: readonly FeedbackPin[]): SentFeedbackNote[] {
  return pins.map((pin, index) => {
    const note = pin.note.trim();
    const label = pin.element?.label.replace(/\s+/g, " ").trim() ?? "";
    if (label)
      return { number: index + 1, shortName: clip(label, SHORT_NAME_CHARS), named: true, note };
    const words = note.replace(/\s+/g, " ").split(" ").slice(0, SHORT_NAME_WORDS).join(" ");
    return {
      number: index + 1,
      shortName: clip(words.replace(/[.,;:!?]+$/, ""), SHORT_NAME_CHARS),
      named: false,
      note,
    };
  });
}

/** Pin spots on the thumbnail, in % of the picture, kept just inside its edges. */
export function sentFeedbackSpot(pin: Pick<FeedbackPin, "x" | "y">) {
  const inside = (value: number) =>
    `${Math.min(96, Math.max(4, Number.isFinite(value) ? value * 100 : 50))}%`;
  return { left: inside(pin.x), top: inside(pin.y) };
}
