import {
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  type PreviewAnnotationPayload,
} from "@t3tools/contracts";
import { translatableError } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react";

import {
  type ComposerImageAttachment,
  type ComposerThreadTarget,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { releaseAttachmentUpload } from "../../lib/attachmentUploadQueue";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import {
  previewAnnotationNotes,
  withPreviewAnnotationNotes,
} from "../../lib/previewAnnotationNotes";
import { pendingDraftWork } from "./pendingDraftWork";

/** Changes to one note of a review in the draft. They throw an Error a person can read. */
export interface AnnotationNoteActions {
  readonly disabled: boolean;
  readonly edit: (annotationId: string, noteId: string, text: string) => void;
  /** Resolves to a way to put the note back, or null when its whole review went with it. */
  readonly remove: (annotationId: string, noteId: string) => Promise<(() => void) | null>;
}

function readReview(target: ComposerThreadTarget, annotationId: string) {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  const annotation = draft?.previewAnnotations.find(({ id }) => id === annotationId);
  const notes = annotation && previewAnnotationNotes(annotation);
  if (!notes) throw translatableError(msg("This note is no longer in the draft."));
  return { annotation, notes, image: draft?.images.find(({ id }) => id === annotationId) };
}

function replaceReview(
  target: ComposerThreadTarget,
  previous: PreviewAnnotationPayload,
  next: PreviewAnnotationPayload,
  picture?: { readonly image: ComposerImageAttachment; readonly dataUrl: string },
) {
  useComposerDraftStore.getState().replacePreviewAnnotation(target, previous, next, picture);
  // The picture keeps its id, so an upload of the old one would otherwise be sent in its place.
  if (picture) releaseAttachmentUpload(picture.image.id);
}

export function editAnnotationNote(
  target: ComposerThreadTarget,
  annotationId: string,
  noteId: string,
  text: string,
): void {
  const { annotation, notes } = readReview(target, annotationId);
  const next = withPreviewAnnotationNotes(
    annotation,
    notes.map((note) => (note.id === noteId ? { ...note, text } : note)),
  );
  if (next.comment.length > COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS)
    throw translatableError(msg("These notes are too long to send together. Shorten some notes."));
  if (next.comment !== annotation.comment) replaceReview(target, annotation, next);
}

/**
 * Takes a note out of a review and its pin off the picture, and returns a way to put them back.
 * Returns null and changes nothing for the only note, where the caller removes the whole review.
 */
export async function removeAnnotationNote(
  target: ComposerThreadTarget,
  annotationId: string,
  noteId: string,
): Promise<(() => void) | null> {
  const before = readReview(target, annotationId);
  if (before.notes.length < 2) return null;
  const without = ({ annotation, notes }: Pick<typeof before, "annotation" | "notes">) =>
    withPreviewAnnotationNotes(
      annotation,
      notes.filter(({ id }) => id !== noteId),
    );
  const targetKey = composerTargetKey(target);
  // Sending has to wait until the picture no longer shows the pin.
  pendingDraftWork.begin(targetKey);
  try {
    const drawn = before.image && {
      before: { image: before.image, dataUrl: await readFileAsDataUrl(before.image.file) },
      after: await redraw(before.image, before.annotation, without(before)),
    };
    const latest = readReview(target, annotationId);
    if (drawn) {
      const { annotation, attachment } = drawn.after;
      replaceReview(
        target,
        latest.annotation,
        { ...without(latest), screenshot: annotation.screenshot },
        { image: attachment, dataUrl: attachment.previewUrl },
      );
    } else {
      replaceReview(target, latest.annotation, without(latest));
    }
    return () =>
      replaceReview(
        target,
        readReview(target, annotationId).annotation,
        latest.annotation,
        drawn?.before,
      );
  } finally {
    pendingDraftWork.end(targetKey);
  }
}

async function redraw(
  image: ComposerImageAttachment,
  before: PreviewAnnotationPayload,
  after: PreviewAnnotationPayload,
) {
  try {
    const { redrawFeedback } = await import("../preview/prepareFeedback");
    return await redrawFeedback(image, before, after);
  } catch {
    throw translatableError(
      msg("This note’s pin can’t be taken off the picture. Remove the whole review instead."),
    );
  }
}
