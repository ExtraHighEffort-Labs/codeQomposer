import { useGT, useMessages, plural, part } from "gt-react";
import {
  FileCodeIcon,
  MousePointerClickIcon,
  PencilLineIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import {
  previewAnnotationContextLabel,
  reviewCommentRangeText,
} from "~/lib/composerContextRecords";
import { formatTerminalContextLabel } from "~/lib/terminalContext";
import {
  type ComposerDraftContextRecords,
  ComposerPreviewAnnotationDetails,
  ComposerReviewCommentDetails,
} from "../composerContextPresentation";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { previewAnnotationNotes } from "~/lib/previewAnnotationNotes";
import type { AnnotationNoteActions } from "./annotationNotes";
import "./WorkspaceDraftContext.css";

export function WorkspaceDraftContext(props: {
  markers: ReadonlyMap<string, string>;
  records: ComposerDraftContextRecords;
  noteActions: AnnotationNoteActions;
  onRemove: (id: string) => void;
  onOpenFile: (path: string, line: number, commentId: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const references = Array.from(props.markers, ([id, marker]) => {
    const entry = props.records.get(id);
    const review = entry?.kind === "review-comment" ? entry.record : null;
    const preview = entry?.kind === "preview-annotation" ? entry.record : null;
    const terminal = entry?.kind === "terminal" ? entry.record : null;
    const notes = preview && previewAnnotationNotes(preview);
    const element = preview?.elements[0]?.element;
    const crop =
      preview?.screenshot?.dataUrl ||
      (entry?.kind === "preview-annotation" && entry.screenshot?.previewUrl);
    const label = review
      ? review.filePath.split(/[\\/]/u).at(-1) || review.filePath
      : preview
        ? previewAnnotationContextLabel(preview, messages)
        : terminal
          ? formatTerminalContextLabel(terminal)
          : marker;
    const file = review?.sectionId === `file:${review?.filePath}` ? review : null;
    const line = file ? file.startIndex + 1 : null;
    const range =
      review &&
      (file && file.startIndex === file.endIndex
        ? gt`Line ${{ line: file.startIndex + 1 }}`
        : reviewCommentRangeText(review.rangeLabel, messages));
    const excerpt = review?.diff || terminal?.text;
    const summary = (
      <>
        {crop && <img src={crop} alt="" />}
        <span data-cq-draft-copy="">
          <span data-cq-draft-title="">
            <b>{marker}</b>
            {review ? (
              <FileCodeIcon aria-hidden />
            ) : terminal ? (
              <TerminalIcon aria-hidden />
            ) : (
              <MousePointerClickIcon aria-hidden />
            )}
            <strong>
              {notes && notes.length > 1
                ? gt`${plural(
                    { count: notes.length },
                    {
                      one: part`${{ count: notes.length }} note`,
                      other: part`${{ count: notes.length }} notes`,
                    },
                  )}`
                : label}
            </strong>
            {range && <span>{range}</span>}
          </span>
          {preview && (
            <span data-cq-draft-target="">
              {[
                element?.componentName,
                element?.selector || element?.tagName,
                URL.parse(preview.pageUrl)?.host || preview.pageTitle,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
          {notes &&
            notes.length > 1 &&
            notes.map((note) => (
              <span data-cq-draft-note="" key={note.id}>
                #{note.number} {note.text}
              </span>
            ))}
          {excerpt && <code>{excerpt.trim().slice(0, 480)}</code>}
          {review?.text && <span data-cq-draft-note="">{review.text}</span>}
        </span>
      </>
    );
    return (
      <div data-cq-draft-row="" key={id}>
        {file && line !== null ? (
          <button
            type="button"
            data-cq-draft-open=""

            aria-label={gt`Open ${{ path: file.filePath }} at line ${{ line }}`}
            onClick={() => props.onOpenFile(file.filePath, line, file.id)}
          >
            {summary}
          </button>
        ) : (
          <Popover>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-cq-draft-open=""
                  aria-label={gt`${{ label }}. Show details`}
                />
              }
            >
              {summary}
            </PopoverTrigger>
            <PopoverPopup side="top" width="lg" padding="compact">
              <PopoverTitle className="sr-only">{label}</PopoverTitle>
              {review && <ComposerReviewCommentDetails comment={review} />}
              {entry?.kind === "preview-annotation" && (
                <ComposerPreviewAnnotationDetails
                  annotation={entry.record}
                  screenshot={entry.screenshot}
                  noteActions={props.noteActions}
                />
              )}
              {terminal && (
                <pre
                  tabIndex={0}
                  className="max-h-80 overflow-auto whitespace-pre-wrap p-3 text-xs"
                >
                  {terminal.text}
                </pre>
              )}
            </PopoverPopup>
          </Popover>
        )}
        <button
          type="button"
          data-cq-draft-remove=""
          disabled={props.noteActions.disabled}
          aria-label={gt`Remove ${{ label }} from draft`}
          onClick={() => props.onRemove(id)}
        >
          <XIcon aria-hidden />
        </button>
      </div>
    );
  });
  return (
    <div data-workspace-draft="">
      {Array.from(props.markers.keys()).some(
        (id) => props.records.get(id)?.kind === "review-comment",
      ) && (
        <div data-cq-draft-heading="">
          <PencilLineIcon aria-hidden />
          <strong>{gt`Draft`}</strong>
          {gt`not sent`}
        </div>
      )}
      {references}
    </div>
  );
}
