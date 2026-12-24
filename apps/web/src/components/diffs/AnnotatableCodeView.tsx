import type {
  AnnotationSide,
  CodeViewDiffItem,
  CodeViewItem,
  DiffLineAnnotation,
  FileDiffMetadata,
  SelectedLineRange,
  SelectionSide,
} from "@pierre/diffs";
import type { CodeViewHandle, CodeViewProps } from "@pierre/diffs/react";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { Lightbulb, Pin, X, QuoteIcon } from "lucide-react";
import { useEffect, useState, type ReactNode, type Ref } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { fnv1a32, resolveFileDiffPath, resolveFileDiffPreviousPath } from "~/lib/diffRendering";
import {
  buildDiffReviewComment,
  diffSelectionBottom,
  relocateDiffReviewComment,
  resolveDiffReviewPosition,
  restoreDiffReviewCommentRange,
  type ReviewCommentContext,
} from "~/reviewCommentContext";

import { nextFileCommentId } from "../files/fileCommentAnnotations";
import { DiffCommentAnnotation } from "./DiffCommentAnnotation";
import { StyledDiffCodeView, type StyledDiffCodeViewOptions } from "./StyledDiffCodeView";
import { formatReviewPinRange, type ReviewPin, type ReviewPins } from "./reviewPins";
import { hunkRange } from "./changesViewer";

function ChangesHunkSummary({ fileDiff }: { fileDiff: FileDiffMetadata }) {
  const hunk = fileDiff.hunks[0];
  if (!hunk) return null;
  return (
    <div className="cr-viewer-hunk" dir="ltr">
      <code>{hunkRange(hunk)}</code>
      {hunk.hunkContext && <span>{hunk.hunkContext}</span>}
    </div>
  );
}

interface PinSuggestion {
  fileKey: string;
  line: number;
  title: string;
  note: string;
  onPin: () => void;
  onDismiss: () => void;
}

function InlineSuggestion({ suggestion }: { suggestion: PinSuggestion }) {
  const gt = useGT();
  return (
    <div
      className="cr-pin-slot"
      data-diff-comment-annotation
      contentEditable={false}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="cr-pin-hint">
        <span className="cr-pin-icon">
          <Lightbulb size={17} />
        </span>
        <div>
          <div className="cr-pin-suggestion-title">
            <strong>{suggestion.title}</strong>
            <small>
              <T>Review suggestion</T>
            </small>
          </div>
          <p>{suggestion.note}</p>
        </div>
        <button
          className="cr-pin-suggest"
          type="button"
          onClick={suggestion.onPin}
          aria-label={gt`Pin this`}
        >
          <Pin size={14} />
          <span>
            <T>Pin this</T>
          </span>
        </button>
        <button type="button" aria-label={gt`Dismiss suggestion`} onClick={suggestion.onDismiss}>
          <X size={15} />
        </button>
      </div>
    </div>
  );
}

interface DiffCommentAnnotationEntry {
  pin?: ReviewPin;
  id: string;
  kind: "draft" | "comment";
  range: SelectedLineRange;
  rangeLabel: string;
  text: string;
}

interface DiffCommentAnnotationGroup {
  entries: DiffCommentAnnotationEntry[];
  suggestion?: boolean;
  imagePath?: string;
}

type DiffCommentLineAnnotation = DiffLineAnnotation<DiffCommentAnnotationGroup>;
export type AnnotatableCodeViewHandle = CodeViewHandle<DiffCommentAnnotationGroup, undefined>;
const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

interface DraftTextStore {
  readonly get: (entryId: string) => string;
  readonly set: (entryId: string, text: string) => void;
  readonly clear: (entryId?: string) => void;
}

function createDraftTextStore(): DraftTextStore {
  let activeId: string | null = null;
  let activeText = "";
  return {
    get: (entryId) => (activeId === entryId ? activeText : ""),
    set: (entryId, text) => {
      activeId = entryId;
      activeText = text;
    },
    clear: (entryId) => {
      if (entryId === undefined || activeId === entryId) {
        activeId = null;
        activeText = "";
      }
    },
  };
}

interface DiffCommentDraftComposerProps {
  readonly entryId: string;
  readonly draftTextStore: DraftTextStore;
  readonly environmentId?: EnvironmentId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly ownerKey: string;
  readonly rangeLabel: string;
  readonly onCancel: (entryId: string) => void;
  readonly onSubmit: (entryId: string, text: string) => void;
}

function DiffCommentDraftComposer({
  entryId,
  draftTextStore,
  environmentId,
  projectId,
  ownerKey,
  rangeLabel,
  onCancel,
  onSubmit,
}: DiffCommentDraftComposerProps) {
  const gt = useGT();
  const [text, setText] = useState(() => draftTextStore.get(entryId));
  const handleTextChange = (nextText: string) => {
    draftTextStore.set(entryId, nextText);
    setText(nextText);
  };
  return (
    <DiffCommentAnnotation
      environmentId={environmentId}
      projectId={projectId}
      ownerKey={ownerKey}
      kind="draft"
      rangeLabel={rangeLabel}
      text={text}
      onTextChange={handleTextChange}
      onCancel={() => onCancel(entryId)}
      onComment={(submittedText) => onSubmit(entryId, submittedText)}
      onDelete={() => onCancel(entryId)}
      secondaryAction={{
        label: gt({
          context: "verb, quotes selected code into the prompt",
        })`Quote`,
        icon: <QuoteIcon className="size-3" aria-hidden="true" />,
        allowEmpty: true,
        onAction: (submittedText) => onSubmit(entryId, submittedText),
      }}
    />
  );
}

function annotationSide(range: SelectedLineRange): AnnotationSide {
  return (range.endSide ?? range.side) === "deletions" ? "deletions" : "additions";
}

/** A pin on the lines it quotes, which a refreshed diff can move. */
function followPin(fileDiff: FileDiffMetadata, pin: ReviewPin): ReviewPin {
  const moved = relocateDiffReviewComment(fileDiff, pin);
  // The text is still being typed, so it keeps the spaces the rebuilt comment trims.
  return moved?.selection ? { ...pin, ...moved, selection: moved.selection, text: pin.text } : pin;
}

function draftAnnotation(comment: ReviewCommentContext): DiffCommentLineAnnotation | null {
  const range = comment.selection;
  if (!range) return null;
  return {
    side: annotationSide(range),
    lineNumber: range.end,
    metadata: {
      entries: [{ id: comment.id, kind: "draft", range, rangeLabel: comment.rangeLabel, text: "" }],
    },
  };
}

function pushAnnotationEntry(
  annotations: DiffCommentLineAnnotation[],
  range: SelectedLineRange,
  entry: DiffCommentAnnotationEntry,
): void {
  const side = annotationSide(range);
  const existing = annotations.find(
    (annotation) => annotation.side === side && annotation.lineNumber === range.end,
  );
  if (existing) {
    existing.metadata.entries.push(entry);
    return;
  }
  annotations.push({
    side,
    lineNumber: range.end,
    metadata: { entries: [entry] },
  });
}

interface AnnotatableCodeViewProps {
  pins?: ReviewPins | undefined;
  suggestion?: PinSuggestion | undefined;
  environmentId?: EnvironmentId | undefined;
  projectId?: ProjectId | null | undefined;
  codeViewKey: string;
  files: ReadonlyArray<{
    fileDiff: FileDiffMetadata;
    filePath: string;
    fileKey: string;
    fileVersion: number;
    collapsed: boolean;
  }>;
  pendingFiles: ReadonlyArray<FileDiffMetadata>;
  sectionId: string;
  sectionTitle: string;
  composerDraftTarget: ScopedThreadRef | DraftId;
  options: StyledDiffCodeViewOptions<DiffCommentAnnotationGroup>;
  viewerRef?: Ref<AnnotatableCodeViewHandle>;
  onScroll?: CodeViewProps<DiffCommentAnnotationGroup, undefined>["onScroll"];
  className?: string;
  renderCodeViewFooter?: () => ReactNode;
  unsafeCSSExtra?: string;
  renderHeaderMetadata?: (fileDiff: FileDiffMetadata, fileKey: string) => ReactNode;
  renderHeaderFilenameSuffix: (fileDiff: FileDiffMetadata, fileKey: string) => ReactNode;
  renderHeaderPrefix: (
    fileDiff: FileDiffMetadata,
    fileKey: string,
    collapsed: boolean,
  ) => ReactNode;
  onFileCollapsedChange: (fileKey: string, collapsed: boolean) => void;
  /** Git sends no patch for an image, so its row can show the file at this path instead. */
  imagePreviewPath?: (fileDiff: FileDiffMetadata) => string | null;
  renderImagePreview?: (path: string) => ReactNode;
}

interface DiffSelectionContext {
  item: CodeViewItem<DiffCommentAnnotationGroup>;
}

export function AnnotatableCodeView({
  pins,
  suggestion,
  environmentId,
  projectId,
  codeViewKey,
  files,
  pendingFiles,
  sectionId,
  sectionTitle,
  composerDraftTarget,
  options,
  viewerRef,
  onScroll,
  className,
  renderCodeViewFooter,
  unsafeCSSExtra,
  renderHeaderMetadata,
  renderHeaderFilenameSuffix,
  renderHeaderPrefix,
  onFileCollapsedChange,
  imagePreviewPath,
  renderImagePreview,
}: AnnotatableCodeViewProps) {
  const messages = useMessages();
  const gt = useGT();
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const setReviewComments = useComposerDraftStore((store) => store.setReviewComments);
  const reviewComments = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.reviewComments ?? EMPTY_REVIEW_COMMENTS,
  );
  const [selectedLines, setSelectedLines] = useState<{
    id: string;
    range: SelectedLineRange;
  } | null>(null);
  const [draft, setDraft] = useState<{
    fileKey: string;
    filePath: string;
    previousFilePath: string;
    fileVersion: number;
    comment: ReviewCommentContext;
  } | null>(null);
  const [draftTextStore] = useState(createDraftTextStore);

  const filesByKey = new Map(files.map((file) => [file.fileKey, file]));
  const selectedFileDiff = selectedLines ? filesByKey.get(selectedLines.id)?.fileDiff : undefined;
  if (selectedLines && selectedFileDiff && !draft && options.diffStyle === "unified") {
    // Pierre pins the + to the lower endpoint. Stacked context rows have no left-side gutter.
    const bottom = diffSelectionBottom(selectedFileDiff, selectedLines.range);
    if (
      bottom.side === "deletions" &&
      resolveDiffReviewPosition(selectedFileDiff, bottom.lineNumber, bottom.side)?.kind !==
        "deleted"
    ) {
      setSelectedLines(null);
    }
  }
  if (
    draft !== null &&
    !filesByKey.has(draft.fileKey) &&
    // Lazy placeholders have provisional change types, so match both paths instead.
    !pendingFiles.some(
      (file) =>
        resolveFileDiffPath(file) === draft.filePath &&
        resolveFileDiffPreviousPath(file) === draft.previousFilePath,
    )
  ) {
    setDraft(null);
    setSelectedLines(null);
  }
  const pinDraftFile = pins?.draft ? filesByKey.get(pins.draft.fileKey) : undefined;
  const pinDraft =
    pins?.draft && pinDraftFile ? followPin(pinDraftFile.fileDiff, pins.draft) : null;
  if (pinDraft && selectedLines) setSelectedLines(null);
  const localNotes =
    pins?.notes.filter((note) => note.scopeKey === pins.scopeKey && note.id !== pinDraft?.id) ?? [];
  if (pinDraft) localNotes.push(pinDraft);
  const stagedIds = new Set(pins?.notes.map((note) => note.id));
  const draftFile = draft ? filesByKey.get(draft.fileKey) : undefined;
  if (draft && draftFile && draftFile.fileVersion !== draft.fileVersion) {
    // A refresh can move the quoted lines; keep the draft on them, not on their old line numbers.
    const moved = relocateDiffReviewComment(draftFile.fileDiff, draft.comment);
    setDraft({ ...draft, fileVersion: draftFile.fileVersion, comment: moved ?? draft.comment });
    if (moved?.selection && selectedLines?.id === draft.fileKey) {
      setSelectedLines({ id: draft.fileKey, range: moved.selection });
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queued comments live in the composer draft store; a refreshed diff moves the lines they quote, so their label and excerpt follow
  useEffect(() => {
    if (reviewComments.length === 0) return;
    let hasSectionDiffComment = false;
    for (const comment of reviewComments) {
      if (comment.sectionId === sectionId && (comment.fenceLanguage ?? "diff") === "diff") {
        hasSectionDiffComment = true;
        break;
      }
    }
    if (!hasSectionDiffComment) return;
    const filesByPath = new Map<string, (typeof files)[number]>();
    for (const candidate of files) {
      if (!filesByPath.has(candidate.filePath)) filesByPath.set(candidate.filePath, candidate);
    }
    let moved = false;
    const next = reviewComments.map((comment) => {
      if (comment.sectionId !== sectionId || (comment.fenceLanguage ?? "diff") !== "diff") {
        return comment;
      }
      const file = filesByPath.get(comment.filePath);
      if (!file) return comment;
      const relocated = relocateDiffReviewComment(file.fileDiff, comment);
      if (!relocated || relocated.diff === comment.diff) return comment;
      moved = true;
      return { ...comment, ...relocated };
    });
    if (moved) setReviewComments(composerDraftTarget, next);
  }, [composerDraftTarget, files, reviewComments, sectionId, setReviewComments]);

  const draftEntry = draft ? draftAnnotation(draft.comment) : null;
  const commentsByFilePath =
    reviewComments.length === 0 ? null : new Map<string, Array<(typeof reviewComments)[number]>>();
  if (commentsByFilePath !== null) {
    for (const comment of reviewComments) {
      if (
        stagedIds.has(comment.id) ||
        comment.sectionId !== sectionId ||
        (comment.fenceLanguage ?? "diff") !== "diff" ||
        comment.text.trim().length === 0
      ) {
        continue;
      }
      const existing = commentsByFilePath.get(comment.filePath);
      if (existing) existing.push(comment);
      else commentsByFilePath.set(comment.filePath, [comment]);
    }
  }
  const items: CodeViewDiffItem<DiffCommentAnnotationGroup>[] = files.map(
    ({ fileDiff, filePath, fileKey, fileVersion, collapsed }) => {
      const annotations: DiffCommentLineAnnotation[] = [];
      for (const comment of commentsByFilePath?.get(filePath) ?? []) {
        const range = restoreDiffReviewCommentRange(fileDiff, comment);
        if (!range) continue;
        pushAnnotationEntry(annotations, range, {
          id: comment.id,
          kind: "comment",
          range,
          rangeLabel: comment.rangeLabel,
          text: comment.text,
        });
      }
      if (draftEntry !== null && draft?.fileKey === fileKey) annotations.push(draftEntry);
      for (const note of localNotes) {
        if (note.fileKey !== fileKey || note.filePath !== filePath) continue;
        const pin = followPin(fileDiff, note);
        pushAnnotationEntry(annotations, pin.selection, {
          id: pin.id,
          pin,
          kind: note === pinDraft ? "draft" : "comment",
          range: pin.selection,
          rangeLabel: pin.rangeLabel,
          text: note === pinDraft ? "" : pin.text,
        });
      }
      const suggestionLine = suggestion?.fileKey === fileKey ? suggestion.line : null;
      if (
        !collapsed &&
        suggestionLine !== null &&
        !annotations.some(
          (annotation) =>
            annotation.side === "additions" && annotation.lineNumber === suggestionLine,
        )
      ) {
        annotations.push({
          side: "additions",
          lineNumber: suggestionLine,
          metadata: { entries: [], suggestion: true },
        });
      }
      const summary =
        options.changesLayout &&
        !collapsed &&
        fileDiff.hunks[0] &&
        !fileDiff.hunks[0].collapsedBefore;
      if (summary) {
        annotations.unshift({
          side: fileDiff.type === "deleted" ? "deletions" : "additions",
          lineNumber: 0,
          metadata: { entries: [] },
        });
      }
      const imagePath = imagePreviewPath?.(fileDiff) ?? null;
      if (imagePath !== null) {
        annotations.unshift({
          side: "additions",
          lineNumber: 0,
          metadata: { entries: [], imagePath },
        });
      }
      annotations.sort((a, b) => a.lineNumber - b.lineNumber);
      let versionInput = `${fileVersion}:${collapsed ? "1" : "0"}:${summary ? 1 : 0}:${imagePath ?? ""}:${suggestionLine ?? ""}`;
      for (const annotation of annotations) {
        for (const entry of annotation.metadata.entries) {
          versionInput += `:${entry.id}:${entry.kind}:${entry.rangeLabel}:${entry.text}`;
        }
      }
      return {
        id: fileKey,
        type: "diff",
        fileDiff,
        annotations,
        collapsed,
        version: fnv1a32(versionInput),
      };
    },
  );

  const removeEntry = (entryId: string) => {
    setSelectedLines(null);
    if (draft?.comment.id === entryId) {
      draftTextStore.clear(entryId);
      setDraft(null);
    } else {
      removeReviewComment(composerDraftTarget, entryId);
    }
  };
  const removeEntryStable = useStableCallback(removeEntry);

  const submitEntry = (entryId: string, text: string) => {
    if (draft?.comment.id !== entryId) return;
    draftTextStore.clear(entryId);
    addReviewComment(composerDraftTarget, { ...draft.comment, text: text.trim() });
    setSelectedLines(null);
    setDraft(null);
  };
  const submitEntryStable = useStableCallback(submitEntry);

  const beginComment = (range: SelectedLineRange | null, context: DiffSelectionContext) => {
    if (!range) return;
    const item = context.item;
    const file = filesByKey.get(item.id);
    if (item.type !== "diff" || !file) return;
    if (pins) {
      pins.begin({ fileKey: item.id, fileDiff: item.fileDiff, range });
      setSelectedLines(null);
      return;
    }
    const id = nextFileCommentId();
    const filePath = resolveFileDiffPath(item.fileDiff);
    const comment = buildDiffReviewComment({
      id,
      sectionId,
      sectionTitle,
      filePath,
      fileDiff: item.fileDiff,
      range,
      text: "",
    });
    if (!comment) return;
    draftTextStore.clear();
    setDraft({
      fileKey: item.id,
      filePath,
      previousFilePath: resolveFileDiffPreviousPath(item.fileDiff),
      fileVersion: file.fileVersion,
      comment,
    });
  };

  const navigate = (button: HTMLButtonElement, id: string, key: string, extend: boolean) => {
    const root = button.closest("diffs-container")?.shadowRoot;
    if (!root) return;
    const previous = selectedLines?.id === id ? selectedLines.range : null;
    const columns = root.querySelectorAll("[data-code]");
    const side = previous?.endSide ?? previous?.side;
    const column =
      columns.length === 1
        ? columns[0]
        : (root.querySelector(
            key === "ArrowLeft" || (key !== "ArrowRight" && side === "deletions")
              ? "[data-code][data-deletions]"
              : "[data-code][data-additions]",
          ) ?? columns[0]);
    const lines = Array.from(column?.querySelectorAll<HTMLElement>("[data-column-number]") ?? []);
    const lineSide = (el: HTMLElement): SelectionSide =>
      el.dataset.lineType === "change-deletion" || column?.hasAttribute("data-deletions")
        ? "deletions"
        : "additions";
    const i = lines.findIndex(
      (el) =>
        Number(el.dataset.columnNumber) === previous?.end &&
        (columns.length > 1 || lineSide(el) === side),
    );
    const index =
      key === "Home"
        ? 0
        : key === "End"
          ? lines.length - 1
          : key === "ArrowDown"
            ? i + 1
            : key === "ArrowUp"
              ? i - 1
              : i;
    const el = lines[Math.min(lines.length - 1, Math.max(0, index))];
    if (!el) return;
    const line = Number(el.dataset.columnNumber);
    const endSide = lineSide(el);
    const anchor = extend && previous ? previous : { start: line, side: endSide };
    const range = { start: anchor.start, side: anchor.side ?? endSide, end: line, endSide };
    setSelectedLines({ id, range });
    el.scrollIntoView({ block: "nearest" });
    return range;
  };

  return (
    <StyledDiffCodeView<DiffCommentAnnotationGroup>
      key={codeViewKey}
      {...(viewerRef ? { viewerRef } : {})}
      {...(onScroll ? { onScroll } : {})}
      {...(className ? { className } : {})}
      {...(unsafeCSSExtra ? { unsafeCSSExtra } : {})}
      {...(renderHeaderMetadata
        ? {
            renderHeaderMetadata: (item: CodeViewItem<DiffCommentAnnotationGroup>) =>
              item.type === "diff" ? renderHeaderMetadata(item.fileDiff, item.id) : null,
          }
        : {})}
      {...(renderCodeViewFooter ? { renderCodeViewFooter } : {})}
      items={items}
      selectedLines={pinDraft ? { id: pinDraft.fileKey, range: pinDraft.selection } : selectedLines}
      onSelectedLinesChange={setSelectedLines}
      options={{
        ...options,
        enableGutterUtility: draft === null && !pins?.draft,
        enableLineSelection: draft === null && !pins?.draft,
        ...(pins ? { onLineSelectionEnd: beginComment } : {}),
        onGutterUtilityClick: beginComment,
        onItemCollapsedChange: (_item, nextItem) =>
          onFileCollapsedChange(nextItem.id, nextItem.collapsed === true),
      }}
      renderHeaderFilenameSuffix={(item) =>
        item.type === "diff" ? (
          <>
            {renderHeaderFilenameSuffix(item.fileDiff, item.id)}
            {pins && !pins.draft && !item.collapsed && item.fileDiff.hunks.length > 0 && (
              <button
                type="button"
                className="cr-pin-keyboard"
                aria-label={gt`Pin feedback`}
                aria-description={gt`Use the arrow keys to move, Shift to extend and Enter to pin.`}
                onFocus={(e) => {
                  navigate(e.currentTarget, item.id, "Home", false);
                }}
                onBlur={() => setSelectedLines(null)}
                onKeyDown={(e) => {
                  if (
                    !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(
                      e.key,
                    )
                  )
                    return;
                  e.preventDefault();
                  e.stopPropagation();
                  navigate(e.currentTarget, item.id, e.key, e.shiftKey);
                }}
                onClick={(event) => {
                  const range =
                    selectedLines?.id === item.id
                      ? selectedLines.range
                      : navigate(event.currentTarget, item.id, "Home", false);
                  if (range) beginComment(range, { item });
                }}
              >
                <Pin size={14} />
                <span>
                  <T>Pin feedback</T>
                </span>
              </button>
            )}
          </>
        ) : null
      }
      renderHeaderPrefix={(item) =>
        item.type === "diff"
          ? renderHeaderPrefix(item.fileDiff, item.id, item.collapsed === true)
          : null
      }
      renderAnnotation={(...[annotation, file]) => {
        if (annotation.metadata.imagePath !== undefined)
          return renderImagePreview?.(annotation.metadata.imagePath) ?? null;
        if (annotation.lineNumber === 0 && "hunks" in file)
          return <ChangesHunkSummary fileDiff={file} />;
        if (annotation.metadata.suggestion)
          return suggestion ? <InlineSuggestion suggestion={suggestion} /> : null;
        const hasDraft = annotation.metadata.entries.some((entry) => entry.kind === "draft");
        return (
          <div
            className={
              pins
                ? "cr-pin-slot"
                : hasDraft
                  ? "py-1"
                  : "divide-y divide-border/30 border-y border-border/30"
            }
          >
            {annotation.metadata.entries.map((entry) => {
              const ownerKey = JSON.stringify([
                environmentId,
                composerDraftTarget,
                codeViewKey,
                entry.id,
              ]);
              if (entry.kind === "draft" && !entry.pin) {
                return (
                  <DiffCommentDraftComposer
                    key={entry.id}
                    entryId={entry.id}
                    draftTextStore={draftTextStore}
                    environmentId={environmentId}
                    projectId={projectId}
                    ownerKey={ownerKey}
                    rangeLabel={entry.rangeLabel}
                    onCancel={removeEntryStable}
                    onSubmit={submitEntryStable}
                  />
                );
              }
              const pin = entry.pin;
              if (pins && pin) {
                const saved = pins.notes.some((note) => note.id === entry.id);
                return (
                  <DiffCommentAnnotation
                    key={entry.id}
                    environmentId={environmentId}
                    projectId={projectId}
                    ownerKey={ownerKey}
                    kind={entry.kind}
                    rangeLabel={entry.rangeLabel}
                    pin={{
                      editing: entry.kind === "draft" && saved,
                      label: formatReviewPinRange(pin.selection, messages),
                      onEdit: () => pins.edit(pin),
                    }}
                    text={entry.kind === "draft" ? (pinDraft?.text ?? "") : entry.text}
                    onTextChange={pins.change}
                    onCancel={pins.cancel}
                    onComment={pins.save}
                    onDelete={() => pins.remove(entry.id)}
                    {...(entry.kind === "draft" && !saved
                      ? {
                          secondaryAction: {
                            label: gt({
                              context: "verb, quotes selected code into the prompt",
                            })`Quote`,
                            icon: <QuoteIcon className="size-3" aria-hidden="true" />,
                            allowEmpty: true,
                            onAction: pins.quote,
                          },
                        }
                      : {})}
                  />
                );
              }
              return (
                <DiffCommentAnnotation
                  key={entry.id}
                  environmentId={environmentId}
                  projectId={projectId}
                  ownerKey={ownerKey}
                  kind="comment"
                  rangeLabel={entry.rangeLabel}
                  text={entry.text}
                  onCancel={() => removeEntryStable(entry.id)}
                  onComment={(text) => submitEntryStable(entry.id, text)}
                  onDelete={() => removeEntryStable(entry.id)}
                />
              );
            })}
          </div>
        );
      }}
    />
  );
}
