import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { reviewCommentRangeText } from "~/lib/composerContextRecords";
import { CornerDownLeft, MessageCircle, Pencil, Pin, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { isMacPlatform } from "~/lib/utils";

import { Button } from "~/components/ui/button";
import {
  PullRequestMarkdownTextarea,
  type PullRequestCompletionScope,
} from "~/components/pullRequest/PullRequestMarkdownTextarea";
import {
  SpeechTextField,
  TextFieldDictationCover,
  TextFieldSpeechControls,
  type TextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { markdownProseDirection } from "~/textDirection";

import { isCommentSubmitShortcut } from "./commentSubmitShortcut";

interface DiffCommentSecondaryAction {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly allowEmpty?: boolean;
  readonly onAction: (text: string) => void;
}

interface DiffCommentAnnotationProps {
  pin?: { label: string; editing: boolean; onEdit: () => void } | undefined;
  /** With an environment, the draft can be dictated; its project supplies vocabulary. */
  environmentId?: EnvironmentId | undefined;
  projectId?: ProjectId | null | undefined;
  ownerKey?: string;
  kind: "draft" | "comment";
  rangeLabel: string;
  text: string;
  onTextChange?: (text: string) => void;
  onCancel: () => void;
  onComment: (text: string) => void;
  onDelete?: () => void;
  placeholder?: string;
  submitLabel?: string;
  pending?: boolean;
  secondaryAction?: DiffCommentSecondaryAction;
  focusOnMount?: boolean;
  /** Set only for pull request comments, where `@` completes the repository's users. */
  completionScope?: PullRequestCompletionScope | null;
}

export function DiffCommentAnnotation({
  pin,
  environmentId,
  projectId,
  ownerKey,
  kind,
  rangeLabel,
  text,
  onTextChange,
  onCancel,
  onComment,
  onDelete,
  placeholder,
  submitLabel,
  pending = false,
  secondaryAction,
  focusOnMount = true,
  completionScope = null,
}: DiffCommentAnnotationProps) {
  const gt = useGT();
  const messages = useMessages();
  const [localDraftText, setLocalDraftText] = useState("");
  const displayedText = kind === "draft" && !onTextChange ? localDraftText : text;
  const trimmedText = displayedText.trim();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const pinMode = Boolean(pin);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the draft textarea on the next animation frame after mount
  useLayoutEffect(() => {
    if (kind !== "draft" || !focusOnMount) return;
    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
      if (pinMode)
        textareaRef.current
          ?.closest("[data-diff-comment-annotation]")
          ?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusOnMount, kind, pinMode]);

  if (kind === "comment" && pin) {
    return (
      <div
        data-diff-comment-annotation
        className="cr-pin-saved"
        contentEditable={false}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="cr-pin-bar">
          <span className="cr-pin-icon">
            <Pin size={13} />
          </span>
          <strong>
            <T>You</T>
          </strong>
          <span>{pin.label}</span>
          <small>
            <T>Draft</T>
          </small>
          <button type="button" onClick={pin.onEdit} aria-label={gt`Edit pin`}>
            <Pencil size={14} />
          </button>
          <button type="button" onClick={onDelete} aria-label={gt`Delete pin`}>
            <Trash2 size={14} />
          </button>
        </div>
        <p dir={markdownProseDirection(displayedText)}>{displayedText}</p>
      </div>
    );
  }

  if (kind === "comment") {
    return (
      <div
        data-diff-comment-annotation
        className="group/comment flex min-w-0 items-start gap-2.5 border-s-2 border-primary/55 bg-primary/[0.045] px-3 py-2.5 font-sans text-foreground selection:bg-primary selection:text-primary-foreground"
        contentEditable={false}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <MessageCircle className="size-3.5 h-5 shrink-0 text-primary/70" aria-hidden="true" />
        <p
          className="min-w-0 flex-1 whitespace-pre-wrap text-sm leading-5"
          dir={markdownProseDirection(displayedText)}
        >
          {displayedText}
        </p>
        {onDelete ? (
          <span className="-my-1 -mr-1 flex shrink-0 opacity-0 transition-opacity group-hover/comment:opacity-100 focus-within:opacity-100 max-sm:opacity-100">
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Delete comment`}
              onClick={onDelete}
            >
              <Trash2 className="size-3" />
            </Button>
          </span>
        ) : null}
      </div>
    );
  }

  const submit = (
    speech: TextFieldSpeech | undefined,
    action: (text: string) => void,
    allowEmpty = false,
  ) => {
    const finish = (value: string) => {
      if (!pending && (allowEmpty || value.trim())) action(value.trim());
    };
    if (speech) speech.submitAfterDictation(finish);
    else finish(displayedText);
  };

  const shortcut = `${isMacPlatform(navigator.platform) ? "⌘" : "Ctrl"} + Enter`;

  // Escape cancels from the text and from the buttons beside it, instead of closing the panel.
  const handleFormKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    speech: TextFieldSpeech | undefined,
  ) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (speech && speech.state.phase !== "idle") speech.cancel();
    else onCancel();
  };

  const handleDraftKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    speech: TextFieldSpeech | undefined,
  ) => {
    // Unclaimed, an IME Escape would close the right panel sheet or leave the pull requests page.
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (isCommentSubmitShortcut(event, trimmedText, pending, speech?.blocksSubmission)) {
      event.preventDefault();
      event.stopPropagation();
      submit(speech, onComment);
    }
  };

  // Pierre hides native carets and selection; textarea comments need their own visible feedback.
  const renderDraft = (speech?: TextFieldSpeech) =>
    pin ? (
      <form
        className="cr-pin-editor"
        data-diff-comment-annotation
        contentEditable={false}
        aria-label={gt`Pin feedback`}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => handleFormKeyDown(event, speech)}
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          submit(speech, onComment);
        }}
      >
        <div className="cr-pin-bar">
          <span className="cr-pin-icon">
            <Pin size={13} />
          </span>
          <strong>{pin.editing ? gt`Edit pin` : gt`Pin feedback`}</strong>
          <span>{pin.label}</span>
          <button type="button" aria-label={gt`Cancel pin`} onClick={onCancel}>
            <X size={15} />
          </button>
        </div>
        <TextFieldDictationCover speech={speech}>
          <textarea
            ref={textareaRef}
            rows={2}
            name="feedback"
            placeholder={gt`What should change here?`}
            aria-label={gt`Feedback for selected lines`}
            readOnly={speech?.freezesEditor}
            value={displayedText}
            dir={markdownProseDirection(displayedText)}
            onChange={(event) => (onTextChange ?? setLocalDraftText)(event.currentTarget.value)}
            onKeyDown={(event) => handleDraftKeyDown(event, speech)}
          />
        </TextFieldDictationCover>
        <div className="cr-pin-actions">
          <span>
            <T>Review pins to add them to your chat draft</T>
          </span>
          {speech ? <TextFieldSpeechControls speech={speech} disabled={pending} /> : null}
          <button type="button" className="cr-pin-cancel" onClick={onCancel}>
            <T>Cancel</T>
          </button>
          {secondaryAction ? (
            <button
              type="button"
              className="cr-pin-cancel"
              disabled={
                speech?.preparing ||
                pending ||
                (!speech?.blocksSubmission && !secondaryAction.allowEmpty && !trimmedText)
              }
              onClick={() => submit(speech, secondaryAction.onAction, secondaryAction.allowEmpty)}
            >
              {secondaryAction.label}
            </button>
          ) : null}
          <button
            type="submit"
            className="cr-pin-submit"
            disabled={speech?.preparing || pending || (!speech?.blocksSubmission && !trimmedText)}
          >
            {pin.editing ? gt`Save pin` : gt`Pin comment`}
            <CornerDownLeft size={14} />
          </button>
        </div>
      </form>
    ) : (
      <div
        data-diff-comment-annotation
        className="px-3 py-2 font-sans text-foreground caret-foreground selection:bg-primary selection:text-primary-foreground"
        contentEditable={false}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => handleFormKeyDown(event, speech)}
      >
        <TextFieldDictationCover speech={speech}>
          <PullRequestMarkdownTextarea
            ref={textareaRef}
            completionScope={completionScope}
            readOnly={speech?.freezesEditor}
            autoFocus={focusOnMount}
            size="sm"
            value={displayedText}
            dir={markdownProseDirection(displayedText)}
            placeholder={placeholder ?? gt`Add a comment…`}
            aria-label={gt`Comment on lines ${{ rangeLabel: reviewCommentRangeText(rangeLabel, messages) }}`}
            onValueChange={onTextChange ?? setLocalDraftText}
            onFocus={(event) => {
              const end = event.currentTarget.value.length;
              event.currentTarget.setSelectionRange(end, end);
            }}
            onKeyDown={(event) => handleDraftKeyDown(event, speech)}
          />
        </TextFieldDictationCover>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <span className="mr-auto text-3xs text-muted-foreground/70">{shortcut}</span>
          {speech ? <TextFieldSpeechControls speech={speech} disabled={pending} /> : null}
          <Button variant="ghost-muted" size="xs" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          {secondaryAction ? (
            <Button
              size="xs"
              variant="outline"
              disabled={
                speech?.preparing ||
                pending ||
                (!speech?.blocksSubmission && !secondaryAction.allowEmpty && !trimmedText)
              }
              onClick={() => submit(speech, secondaryAction.onAction, secondaryAction.allowEmpty)}
            >
              {secondaryAction.icon}
              {secondaryAction.label}
            </Button>
          ) : null}
          <Button
            size="xs"
            disabled={speech?.preparing || pending || (!speech?.blocksSubmission && !trimmedText)}
            onClick={() => submit(speech, onComment)}
          >
            {submitLabel ?? gt({ context: "verb, submit button" })`Comment`}
          </Button>
        </div>
      </div>
    );

  return environmentId ? (
    <SpeechTextField
      environmentId={environmentId}
      projectId={projectId}
      ownerKey={ownerKey ?? rangeLabel}
      text={displayedText}
      textareaRef={textareaRef}
      onTextChange={onTextChange ?? setLocalDraftText}
      disabled={pending}
    >
      {renderDraft}
    </SpeechTextField>
  ) : (
    renderDraft()
  );
}
