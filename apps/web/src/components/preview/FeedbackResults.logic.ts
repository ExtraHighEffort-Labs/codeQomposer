import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { PreviewAnnotationContextRecord } from "@t3tools/contracts";
import { pinReplies } from "@t3tools/shared/previewFeedback";

import { previewAnnotationNotes } from "~/lib/previewAnnotationNotes";
import type { FeedbackPin, FeedbackReceipt, FeedbackRect } from "./feedbackTypes";

export type PinReviewState = "approved" | "answered" | "pending";

export interface PinReview {
  readonly id: string;
  readonly number: number;
  readonly title: string | null;
  readonly request: string;
  /** Lines of the reply that name this pin, or null when none does. */
  readonly reply: string | null;
  readonly state: PinReviewState;
}

export { pinReplies };

export function pinReviews(
  receipt: FeedbackReceipt,
  response: string,
  numbered = true,
): readonly PinReview[] {
  const ids = receipt.pinIds ?? receipt.pins.map(({ id }) => id);
  const replies = pinReplies(response, ids, numbered);
  const accepted = new Set(receipt.accepted);
  return receipt.pins.map((pin) => {
    const index = ids.indexOf(pin.id);
    const reply = replies[index] ?? null;
    return {
      id: pin.id,
      number: index + 1,
      title: pin.element?.label.trim() || null,
      request: pin.note.trim(),
      reply,
      state: accepted.has(pin.id) ? "approved" : reply ? "answered" : "pending",
    };
  });
}

/** Approves or reopens one pin, keeping the receipt's pin order and dropping ids it no longer has. */
export function toggleAccepted(receipt: FeedbackReceipt, id: string): readonly string[] {
  const accepted = new Set(receipt.accepted);
  if (accepted.has(id)) accepted.delete(id);
  else accepted.add(id);
  return receipt.pins.filter((pin) => accepted.has(pin.id)).map((pin) => pin.id);
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * The part of the image to show in a `box`-shaped thumbnail: the pinned element with some room
 * around it, or the area around the point. Fractions of the image, with the box's pixel shape.
 */
export function pinCrop(
  pin: Pick<FeedbackPin, "x" | "y" | "element" | "area">,
  image: { readonly width: number; readonly height: number },
  box: { readonly width: number; readonly height: number },
): FeedbackRect {
  const shape = image.width / image.height / (box.width / box.height);
  const rect = pin.area ?? pin.element?.rect;
  let width = rect ? Math.max(rect.width * 1.25, rect.height * 1.25 * shape, 0.16) : 0.24;
  if (width * shape > 1) width = 1 / shape;
  width = Math.min(width, 1);
  const height = width * shape;
  const cx = rect ? rect.x + rect.width / 2 : pin.x;
  const cy = rect ? rect.y + rect.height / 2 : pin.y;
  return {
    x: clamp(cx - width / 2, 0, 1 - width),
    y: clamp(cy - height / 2, 0, 1 - height),
    width,
    height,
  };
}

function matchesFeedbackReceipt(receipt: FeedbackReceipt, record: PreviewAnnotationContextRecord) {
  if (record.annotationId !== receipt.id) return false;
  if (record.sourceVersionId === undefined) return true;
  if (record.sourceVersionId !== receipt.versionId || !record.regions?.length) return false;
  const sent = new Set(record.regions.map(({ id }) => id));
  const pins = receipt.pinIds ?? receipt.pins.map((pin) => pin.id);
  // Notes of a review added to a draft can be removed there before the message goes out.
  const ids = receipt.runId === null ? pins.filter((id) => sent.has(id)) : pins;
  return (
    record.regions.length === ids.length &&
    record.regions.every((region, index) => region.id === ids[index])
  );
}

/** The receipt with only the notes its message carries, worded as they were sent. */
function withSentNotes(
  receipt: FeedbackReceipt,
  { comment, regions = [], sourceVersionId }: PreviewAnnotationContextRecord,
): FeedbackReceipt {
  const notes = sourceVersionId === undefined ? null : previewAnnotationNotes({ comment, regions });
  if (!notes || receipt.runId !== null) return receipt;
  const texts = new Map(notes.map(({ id, text }) => [id, text]));
  if (
    receipt.pins.length === notes.length &&
    receipt.pins.every((pin) => texts.get(pin.id) === pin.note.trim())
  )
    return receipt;
  return {
    ...receipt,
    pins: receipt.pins.flatMap((pin) => {
      const note = texts.get(pin.id);
      return note === undefined ? [] : [{ ...pin, note }];
    }),
    pinIds: notes.map(({ id }) => id),
  };
}

/** The receipt as the server's copy proves it, or null when that copy is not one sent from here. */
export function receiptAsSent(
  receipt: FeedbackReceipt,
  record: PreviewAnnotationContextRecord,
): FeedbackReceipt | null {
  const { attempts, ...rest } = receipt;
  if (!attempts)
    return matchesFeedbackReceipt(receipt, record) ? withSentNotes(receipt, record) : null;
  const sent = attempts.find(({ comment }) => comment === record.comment);
  if (!sent) return null;
  const settled = { ...rest, pins: sent.pins, pinIds: sent.pins.map(({ id }) => id) };
  return matchesFeedbackReceipt(settled, record) ? settled : null;
}

/**
 * What the thread shows was sent. An uncertain receipt is null until exactly one version is there;
 * one added to a draft stays as it is.
 */
export function receiptInThread(
  receipt: FeedbackReceipt,
  projection: Pick<ThreadStructure, "turnItems"> | null,
): FeedbackReceipt | null {
  if (!receipt.attempts && receipt.runId) return receipt;
  const found = new Map<string, FeedbackReceipt>();
  for (const item of projection?.turnItems ?? []) {
    if (item.type !== "user_message" || (receipt.runId && receipt.runId !== item.runId)) continue;
    for (const record of item.context?.records ?? []) {
      if ("payload" in record || record.kind !== "preview-annotation") continue;
      const settled = receiptAsSent(receipt, record);
      if (settled) found.set(record.comment, settled);
    }
  }
  if (found.size === 1) return [...found.values()][0]!;
  return receipt.attempts ? null : receipt;
}

/**
 * The run that answered this feedback: the receipt's own, or for feedback added to a draft, the run
 * of the one sent message carrying this exact annotation. Anything less certain is no answer.
 */
export function feedbackRunForReceipt(
  receipt: FeedbackReceipt,
  projection: Pick<ThreadStructure, "turnItems"> | null,
): string | null {
  if (!projection) return receipt.runId;
  const runs = new Set<string>();
  for (const item of projection.turnItems) {
    if (item.type !== "user_message" || !item.runId) continue;
    if (receipt.runId && receipt.runId !== item.runId) continue;
    for (const record of item.context?.records ?? []) {
      if (
        "payload" in record ||
        record.kind !== "preview-annotation" ||
        record.annotationId !== receipt.id
      )
        continue;
      if (matchesFeedbackReceipt(receipt, record)) runs.add(item.runId);
      else if (receipt.runId) return null;
    }
  }
  if (receipt.runId) return receipt.runId;
  return runs.size === 1 ? [...runs][0]! : null;
}
