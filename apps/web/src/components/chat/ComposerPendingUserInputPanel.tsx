import {
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type {
  QuestionAnswerRoute,
  ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import type { RuntimeRequestId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, plural, part } from "gt-react";
import { Check, Clock3, FileImage, FileText, Paperclip, Pencil, X } from "lucide-react";
import {
  memo,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isMacPlatform } from "~/lib/utils";
import { isEditableFocused } from "~/lib/editableFocus";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { isInSideChatPane } from "~/lib/sideChatPane";
import { markdownFieldsDirection, markdownProseDirection, textDirection } from "~/textDirection";
import { useComposerDraftStore } from "../../composerDraftStore";
import { formatBytes } from "../../lib/formatBytes";
import { questionAttachmentDraftId } from "../../questionAttachments";
import type { PendingUserInput } from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BackgroundThreadContext } from "./backgroundThread";
import { questionSummary } from "./ComposerPendingUserInputPanel.logic";
import { useQuestionOptionPreview } from "./QuestionOptionPreview";
import { RequestCollapsed, RequestHeader } from "./RequestFrame";

interface PendingUserInputPanelProps {
  pendingUserInputs: PendingUserInput[];
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  disabled?: boolean;
  unavailableReason?: string | null;
  respondingRequestIds: RuntimeRequestId[];
  answers: Record<string, PendingUserInputDraftAnswer>;
  questionIndex: number;
  /** False when the option could not be taken; the panel then neither selects nor advances. */
  onToggleOption: (questionId: string, optionValue: string) => boolean;
  onAdvance: () => void;
  onDismiss?: ((requestId: RuntimeRequestId) => void) | undefined;
  onCollapse?: (() => void) | undefined;
  onStep?: ((index: number) => void) | undefined;
  reviewing?: boolean;
  turnFinished?: boolean;
  embedded?: boolean;
  /** The provider to name, when the answer's route is worth saying. */
  receivingProvider?: string | undefined;
  answerBlocked?: QuestionAnswerRoute["blocked"];
  receiverBusy?: QuestionAnswerRoute["busy"];
}

export const ComposerPendingUserInputPanel = memo(function ComposerPendingUserInputPanel({
  pendingUserInputs,
  ...props
}: PendingUserInputPanelProps) {
  const prompt = pendingUserInputs[0];
  if (!prompt) return null;
  return <QuestionCard key={prompt.requestId} prompt={prompt} {...props} />;
});

function revealStep(button: HTMLButtonElement | null) {
  const row = button?.parentElement;
  if (row && row.scrollWidth > row.clientWidth) {
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function QuestionCard({
  prompt,
  cwd,
  threadRef,
  disabled,
  unavailableReason,
  respondingRequestIds,
  answers,
  questionIndex,
  onToggleOption,
  onAdvance,
  onDismiss,
  onCollapse,
  onStep,
  reviewing = false,
  turnFinished,
  embedded,
  receivingProvider,
  answerBlocked,
  receiverBusy,
}: Omit<PendingUserInputPanelProps, "pendingUserInputs"> & { prompt: PendingUserInput }) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState<string | null>(null);
  const focusStep = useRef<"title" | "options" | null>(null);
  const { questions } = prompt;
  const index = Math.max(0, Math.min(questions.length - 1, questionIndex));
  const active = questions[index];
  if (!active) return null;
  const responding =
    prompt.responseCapability !== "not_resumable" &&
    respondingRequestIds.includes(prompt.requestId);
  const locked = !!disabled || responding || prompt.responseCapability === "not_resumable";
  const asyncQuestion =
    prompt.responseMode === "message" || prompt.responseCapability === "message";
  const direction = markdownFieldsDirection(
    questions.flatMap((question) => [
      question.header,
      question.question,
      ...question.options.flatMap((option) => [option.label, option.description ?? ""]),
    ]),
  );
  const steps = questions.map((question) => ({
    ...questionSummary(question, answers[question.id]),
    id: question.id,
    header: question.header,
  }));
  const move = (next: number) => {
    if (!onStep || responding || (!reviewing && next === index)) return;
    focusStep.current = "title";
    onStep(next);
  };
  if (collapsed === active.id) {
    return (
      <RequestCollapsed
        kind={asyncQuestion ? "async" : "question"}
        title={<span dir={markdownProseDirection(active.question)}>{active.question}</span>}
        onExpand={() => setCollapsed(null)}
      />
    );
  }
  const firstLine = active.question.split(/\r?\n/, 1)[0] ?? "";
  // Keep rich Markdown intact when the first line contains code, links or block syntax.
  const plain = firstLine && !/[`*_[\]<>$|~\\]|https?:\/\/|^(?:#+|[-+>]|\d+[.)])\s/.test(firstLine);
  const heading = plain ? firstLine : active.header;
  const detail = plain
    ? active.question.slice(firstLine.length).replace(/^[\r\n]+/, "")
    : active.question;
  const collapse = onCollapse ?? (() => setCollapsed(active.id));
  const turnNote = !unavailableReason &&
    (receiverBusy || (asyncQuestion && turnFinished !== undefined)) && (
      <p className="cq-rq-async" role="status">
        <Clock3 size={16} aria-hidden />
        {answerBlocked === "moved"
          ? gt`Switch back to the original provider to answer this question.`
          : answerBlocked === "unavailable"
            ? gt`${{ provider: receivingProvider }} provider is unavailable.`
            : receiverBusy
              ? gt`Your answer will go to ${{ provider: receivingProvider }} because it is still working.`
              : receivingProvider
                ? turnFinished
                  ? gt`The turn finished. Your answer will start a new one with ${{ provider: receivingProvider }}.`
                  : gt`Your answer will go to ${{ provider: receivingProvider }}.`
                : turnFinished
                  ? gt`The turn finished. Your answer will start a new one.`
                  : gt`Work continues. Your answer will join this turn.`}
      </p>
    );
  return (
    <div
      className={embedded ? "cq-rq-question" : "cq-rq-card cq-rq-question"}
      dir={direction}
      data-pending-user-input-toggle="expanded"
      aria-busy={responding}
    >
      <RequestHeader
        kind={asyncQuestion ? "async" : "question"}
        {...(!responding ? { onCollapse: collapse } : {})}
      >
        {questions.length > 1 ? (
          <div role="group" className="cq-rq-steps" aria-label={gt`Question progress`}>
            {steps.map((step, i) => {
              const current = i === index && !reviewing;
              const done = step.complete && (!step.skipped || reviewing || i < index);
              return (
                <button
                  key={step.id}
                  ref={current ? revealStep : undefined}
                  type="button"
                  disabled={!onStep || responding}
                  aria-label={gt`Question ${{ number: i + 1 }}, ${{ header: step.header }}`}
                  aria-current={current ? "step" : undefined}
                  data-done={done}
                  onClick={() => move(i)}
                >
                  <i aria-hidden>{done && !current ? <Check size={12} /> : i + 1}</i>
                  <span dir={textDirection(step.header)}>
                    {step.header}
                    {step.attachmentCount > 0 && " · " + step.attachmentCount}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          active.header !== heading && (
            <span className="cq-rq-question-topic" dir={textDirection(active.header)}>
              {active.header}
            </span>
          )
        )}
        {prompt.dismissible && onDismiss && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="cq-rq-question-icon"
                  aria-label={gt`Dismiss question without answering`}
                  disabled={locked}
                  data-pending-user-input-dismiss
                  onClick={() => onDismiss(prompt.requestId)}
                />
              }
            >
              <X size={16} aria-hidden />
            </TooltipTrigger>
            <TooltipPopup>{gt`Dismiss question without answering`}</TooltipPopup>
          </Tooltip>
        )}
      </RequestHeader>
      <div
        key={reviewing ? "review" : "question:" + active.id}
        className="cq-rq-page"
        ref={(node) => {
          const focus = focusStep.current;
          if (!node || !focus) return;
          focusStep.current = null;
          const option =
            focus === "options" &&
            (node.querySelector<HTMLElement>('.cq-rq-choice[aria-pressed="true"]') ??
              node.querySelector<HTMLElement>(".cq-rq-choice"));
          (option || node.querySelector<HTMLElement>(".cq-rq-title"))?.focus();
        }}
      >
        {unavailableReason && (
          <p role="status" className="cq-rq-unavailable">
            {unavailableReason}
          </p>
        )}
        {reviewing ? (
          <>
            <h2 className="cq-rq-title" tabIndex={-1}>
              {gt`Review your answers`}
            </h2>
            <div className="cq-rq-summary">
              {steps.map((step, i) => (
                <div key={step.id}>
                  <div>
                    <strong dir={textDirection(step.header)}>{step.header}</strong>
                    {(step.text || step.skipped) && (
                      <p dir={textDirection(step.text)}>{step.skipped ? gt`Skipped` : step.text}</p>
                    )}
                    {step.attachmentCount > 0 && (
                      <ReviewFiles
                        threadRef={threadRef}
                        requestId={prompt.requestId}
                        questionId={step.id}
                        count={step.attachmentCount}
                      />
                    )}
                  </div>
                  {onStep && (
                    <button
                      type="button"
                      className="cq-rq-question-icon"
                      disabled={responding}
                      aria-label={gt`Edit ${{ header: step.header }}`}
                      onClick={() => move(i)}
                    >
                      <Pencil size={16} aria-hidden />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {receivingProvider && turnNote}
          </>
        ) : (
          <fieldset className="cq-rq-question-body">
            <legend className="cq-rq-title" tabIndex={-1} dir={markdownProseDirection(heading)}>
              {heading}
            </legend>
            {detail && (
              <ChatMarkdown
                className="cq-rq-copy"
                text={detail}
                cwd={cwd}
                threadRef={threadRef}
                lineBreaks
              />
            )}
            {turnNote}
            {active.options.length > 0 && (
              <QuestionChoices
                question={active}
                answer={answers[active.id]}
                cwd={cwd}
                threadRef={threadRef}
                disabled={locked}
                onSelect={(value) => onToggleOption(active.id, value)}
                onAdvance={
                  !embedded && !active.multiSelect && index + 1 < questions.length
                    ? (optionsHadFocus) => {
                        // The focused option goes away with its question.
                        focusStep.current = optionsHadFocus ? "options" : null;
                        onAdvance();
                      }
                    : undefined
                }
              />
            )}
          </fieldset>
        )}
      </div>
    </div>
  );
}

function ReviewFiles({
  threadRef,
  requestId,
  questionId,
  count,
}: {
  threadRef: ScopedThreadRef;
  requestId: RuntimeRequestId;
  questionId: string;
  count: number;
}) {
  const gt = useGT();
  const key = questionAttachmentDraftId(
    threadRef.environmentId,
    threadRef.threadId,
    requestId,
    questionId,
  );
  const draft = useComposerDraftStore((store) => store.getComposerDraft(key));
  const files = draft ? [...draft.images, ...draft.files] : [];
  const label = gt`${plural(
    { count },
    {
      one: part`${{ count }} attachment`,
      other: part`${{ count }} attachments`,
    },
  )}`;
  return (
    <div className="cq-rq-summary-files" role="group" aria-label={label}>
      {files.length === count ? (
        files.map((file) => {
          const Icon = file.type === "image" ? FileImage : FileText;
          return (
            <span key={file.id}>
              <Icon size={15} aria-hidden />
              <bdi>{file.name}</bdi>
              <small>{formatBytes(file.sizeBytes)}</small>
            </span>
          );
        })
      ) : (
        <span>
          <Paperclip size={15} aria-hidden />
          {label}
        </span>
      )}
    </div>
  );
}

function QuestionChoices({
  question,
  answer,
  cwd,
  threadRef,
  disabled,
  onSelect,
  onAdvance,
}: {
  question: ThreadUserInputQuestion;
  answer: PendingUserInputDraftAnswer | undefined;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  disabled: boolean;
  onSelect: (value: string) => boolean;
  onAdvance: ((optionsHadFocus: boolean) => void) | undefined;
}) {
  const optionsRef = useRef<HTMLDivElement>(null);
  // The panel's own window: a thread pop-out has its own keys and focus.
  const ownerDocument = useOwnerWindow().document;
  const backgroundThread = use(BackgroundThreadContext);
  const preview = useQuestionOptionPreview({
    question,
    answer,
    threadRef,
    cwd,
    disabled,
    onSelect,
    inChat: true,
  });
  const choose = (value: string) => {
    if (disabled || preview.open) return;
    if (!onSelect(value)) return;
    onAdvance?.(optionsRef.current?.contains(ownerDocument.activeElement) ?? false);
  };
  const shortcutCount =
    disabled || preview.open || backgroundThread ? 0 : Math.min(question.options.length, 9);
  const answerBoxFocused = useSyncExternalStore(
    (onChange) => subscribeToDocumentFocus(ownerDocument, onChange),
    () => isComposerEditorElement(ownerDocument.activeElement),
  );
  const shortcutPrefix =
    shortcutCount > 0 && answerBoxFocused ? (isMacPlatform(navigator.platform) ? "⌥" : "Alt+") : "";
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const target = event.target;
    if (isInSideChatPane(target)) return;
    // Focus starts in the answer box, where a bare digit types, so a modifier selects there.
    let digit: number;
    if (isComposerEditorElement(target)) {
      digit = answerBoxShortcutDigit(event);
    } else {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (isEditableFocused(target)) return;
      if (
        isElementOfAnyWindow(target) &&
        target.closest(
          '[role="dialog"], [aria-modal="true"], [role="menu"], [role="combobox"], [data-slot$="popup"]',
        )
      )
        return;
      digit = /^[1-9]$/.test(event.key) ? Number(event.key) : Number.NaN;
    }
    const option = question.options[digit - 1];
    if (!option) return;
    event.preventDefault();
    if (event.repeat) return;
    choose(option.value ?? option.label);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for digit shortcuts only in the foreground question with no open preview
  useEffect(() => {
    if (shortcutCount === 0) return;
    ownerDocument.addEventListener("keydown", shortcut);
    return () => ownerDocument.removeEventListener("keydown", shortcut);
  }, [shortcutCount, ownerDocument]);

  return (
    <div
      ref={optionsRef}
      className="cq-rq-options"
      data-visual={preview.visual}
      data-pending-user-input-options={shortcutCount > 0 ? shortcutCount : undefined}
    >
      {question.options.map((option, i) => {
        const value = option.value ?? option.label;
        const checked = isPendingUserInputOptionSelected(question, answer, value);
        return (
          <div className="cq-rq-option" key={value} data-selected={checked}>
            {preview.thumbnail(option)}
            <button
              type="button"
              className="cq-rq-choice"
              aria-pressed={checked}
              aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
              disabled={disabled}
              onClick={() => choose(value)}
            >
              <span className="cq-rq-check" data-multiple={question.multiSelect} aria-hidden>
                {checked && <Check size={13} strokeWidth={2.8} />}
              </span>
              <span>
                <strong dir={textDirection(option.label)}>{option.label}</strong>
                {option.description && option.description !== option.label && (
                  <small dir={textDirection(option.description)}>{option.description}</small>
                )}
              </span>
              {i < 9 && <kbd aria-hidden>{`${shortcutPrefix}${i + 1}`}</kbd>}
            </button>
            {preview.zoom(option)}
          </div>
        );
      })}
      {preview.dialog}
    </div>
  );
}

function isComposerEditorElement(target: EventTarget | null): boolean {
  return (
    isElementOfAnyWindow(target) &&
    !isInSideChatPane(target) &&
    target.closest('[data-testid="composer-editor"]') !== null
  );
}

function subscribeToDocumentFocus(doc: Document, onChange: () => void) {
  doc.addEventListener("focusin", onChange);
  doc.addEventListener("focusout", onChange);
  return () => {
    doc.removeEventListener("focusin", onChange);
    doc.removeEventListener("focusout", onChange);
  };
}

// Option+digit, plus Control+digit on macOS; the digit comes from event.code. Numpad is excluded
// (Alt+numpad enters character codes on Windows). On macOS, Option+digit that types printable
// ASCII (UK `#`, German `[`) keeps typing; AZERTY Alt+Digit1 reports `&` off macOS and still picks.
function answerBoxShortcutDigit(event: globalThis.KeyboardEvent): number {
  if (event.metaKey || event.shiftKey) return Number.NaN;
  const isMac = isMacPlatform(navigator.platform);
  const optionDigit = event.altKey && !event.ctrlKey;
  const controlDigit = event.ctrlKey && !event.altKey && isMac;
  if (!optionDigit && !controlDigit) return Number.NaN;
  if (optionDigit && isMac && /^[!-/:-~]$/.test(event.key)) return Number.NaN;
  const match = /^Digit([1-9])$/.exec(event.code);
  return match ? Number(match[1]) : Number.NaN;
}
