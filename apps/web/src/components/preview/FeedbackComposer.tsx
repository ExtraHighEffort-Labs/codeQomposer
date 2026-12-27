import { useGT, useLocale, plural, part } from "gt-react";
import {
  ArrowUp,
  Bookmark,
  Eye,
  EyeOff,
  Lock,
  MessageSquarePlus,
  SquareDashed,
  SquareDashedMousePointer,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, type KeyboardEvent } from "react";

import { isMacPlatform } from "~/lib/utils";
import { Kbd } from "../ui/kbd";
import { feedbackReadiness, mayBeSent, thumbCrop, thumbLayout } from "./FeedbackComposer.logic";
import { designName } from "./designName";
import { areaAround, type PinPlace } from "./feedbackAreas";
import {
  sharedPins,
  type FeedbackDraft,
  type FeedbackPin,
  type FeedbackRect,
} from "./feedbackTypes";
import { pinStyle } from "./pinColors";
import { FEEDBACK_LIMITS } from "./feedbackStorage.logic";
import "./FeedbackComposer.css";

type Translate = ReturnType<typeof useGT>;

export interface FeedbackComposerProps {
  readonly draft: FeedbackDraft;
  readonly selected: string | null;
  readonly showPins: boolean;
  readonly resume: boolean;
  readonly saved: boolean;
  readonly removed: FeedbackPin | null;
  /** The last area change that can be undone, with the pin's place before it. */
  readonly reshaped: { readonly id: string; readonly place: PinPlace } | null;
  readonly onSelect: (id: string) => void;
  readonly onArea: (id: string, area: FeedbackRect | null) => void;
  readonly onNote: (id: string, note: string) => void;
  readonly onHide: (id: string) => void;
  readonly onShowPins: () => void;
  readonly onRemove: (id: string) => void;
  readonly onUndo: () => void;
  readonly onReview: () => void;
  readonly onResume: () => void;
  readonly onClose: () => void;
  readonly onDiscard: () => void;
}

const isTextField = (target: EventTarget) =>
  target instanceof HTMLElement && target.matches("textarea, input, [contenteditable='true']");

function versionName(gt: Translate, draft: FeedbackDraft) {
  if (draft.design)
    return draft.design.number === null ? gt`the design draft` : designName(gt, draft.design);
  return draft.versionNumber === null
    ? gt`this page`
    : gt`V${{ number: String(draft.versionNumber) }}`;
}

function frozenTime(capturedAt: string, locale: string | undefined) {
  const at = new Date(capturedAt);
  return Number.isNaN(at.getTime())
    ? null
    : at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

function hiddenText(gt: Translate, draft: FeedbackDraft, pin: FeedbackPin) {
  return mayBeSent(draft, pin.id) ? gt`Hidden, but may already be sent` : gt`Hidden, won’t be sent`;
}

function PinThumb({ draft, pin }: { draft: FeedbackDraft; pin: FeedbackPin }) {
  const layout = thumbLayout(thumbCrop(draft.frame, pin), pin);
  return (
    <span data-feedback-thumb="" aria-hidden="true">
      <img src={draft.frame.src} alt="" draggable={false} style={layout.image} />
      {layout.area ? <i data-area="" style={layout.area} /> : null}
      <i style={layout.spot} />
    </span>
  );
}

function PinRow({
  draft,
  pin,
  number,
  active,
  onSelect,
  onNote,
  onArea,
  onHide,
  onRemove,
  onSubmit,
}: {
  draft: FeedbackDraft;
  pin: FeedbackPin;
  number: number;
  active: boolean;
  onSelect: (id: string) => void;
  onNote: (id: string, note: string) => void;
  onArea: (id: string, area: FeedbackRect | null) => void;
  onHide: (id: string) => void;
  onRemove: (id: string) => void;
  onSubmit: () => void;
}) {
  const gt = useGT();
  const errorId = useId();
  const label = pin.element?.label.trim() || null;
  const blank = !pin.note.trim();
  const flagged = blank && !active && !pin.hidden;
  const n = String(number);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      onSubmit();
    }
  };

  return (
    <li
      data-feedback-row={pin.id}
      data-active={active ? "" : undefined}
      data-hidden={pin.hidden ? "" : undefined}
      style={pinStyle(number)}
    >
      <button
        type="button"
        data-feedback-badge=""
        aria-label={gt`Select comment ${{ number: n }}`}
        aria-current={active ? "true" : undefined}
        onClick={() => onSelect(pin.id)}
      >
        {n}
      </button>
      <PinThumb draft={draft} pin={pin} />
      <div data-feedback-body="">
        <div data-feedback-label="">
          <b>{label ?? gt`Pin ${{ number: n }}`}</b>
          {pin.element ? <code>{pin.element.tag}</code> : null}
          {pin.area ? <em>{gt`Area`}</em> : null}
          {pin.hidden ? <em>{hiddenText(gt, draft, pin)}</em> : null}
        </div>
        <textarea
          data-feedback-note={pin.id}
          rows={1}
          maxLength={FEEDBACK_LIMITS.note}
          value={pin.note}
          required={!pin.hidden}
          aria-label={
            label ? gt`Comment ${{ number: n }} on ${{ label }}` : gt`Comment ${{ number: n }}`
          }
          aria-invalid={flagged ? true : undefined}
          aria-describedby={flagged ? errorId : undefined}
          placeholder={gt`What should change here?`}
          onFocus={() => {
            if (!active) onSelect(pin.id);
          }}
          onChange={(event) => onNote(pin.id, event.target.value)}
          onKeyDown={onKeyDown}
        />
        {flagged ? (
          <span id={errorId} data-feedback-error="">
            {gt`Add a note, or remove this pin.`}
          </span>
        ) : null}
      </div>
      <div data-feedback-actions="">
        <button
          type="button"
          aria-label={
            pin.area
              ? gt`Remove the area of comment ${{ number: n }}`
              : gt`Mark an area for comment ${{ number: n }}`
          }
          onClick={() => onArea(pin.id, pin.area ? null : areaAround(pin))}
        >
          <SquareDashed aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-pressed={pin.hidden}
          aria-label={
            pin.hidden
              ? gt`Show pin ${{ number: n }} and include it`
              : gt`Hide pin ${{ number: n }} and leave it out`
          }
          onClick={() => onHide(pin.id)}
        >
          {pin.hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
        </button>
        <button
          type="button"
          data-tone="danger"
          aria-label={gt`Remove comment ${{ number: n }}`}
          onClick={() => onRemove(pin.id)}
        >
          <Trash2 aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}

function ReviewButton({
  count,
  ready,
  describedBy,
  label,
  onReview,
}: {
  count: number;
  ready: boolean;
  describedBy: string | undefined;
  label?: string;
  onReview: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-feedback-button="review"
      aria-disabled={ready ? undefined : true}
      aria-describedby={describedBy}
      onClick={() => {
        if (ready) onReview();
      }}
    >
      <ArrowUp aria-hidden="true" />
      {label ??
        (count === 0
          ? gt`Review`
          : gt`${plural(
              { count },
              {
                one: part`Review ${{ count }} comment`,
                other: part`Review ${{ count }} comments`,
              },
            )}`)}
    </button>
  );
}

function ResumeCard({
  draft,
  saved,
  onResume,
  onReview,
  onDiscard,
}: Pick<FeedbackComposerProps, "draft" | "saved" | "onResume" | "onReview" | "onDiscard">) {
  const gt = useGT();
  const reasonId = useId();
  const count = draft.pins.length;
  const readiness = feedbackReadiness(draft.pins);
  const ready = readiness.status === "ready";
  const version = versionName(gt, draft);
  const slips = draft.pins.slice(0, 3);
  return (
    <section data-feedback-composer="resume" aria-labelledby={`${reasonId}-title`}>
      {slips.length > 0 ? (
        <div data-feedback-stack="" data-count={Math.min(count, 3)}>
          <ol>
            {slips.map((pin, index) => (
              <li key={pin.id} style={pinStyle(index + 1)}>
                <span data-feedback-badge="" aria-hidden="true">
                  {index + 1}
                </span>
                <b>{pin.element?.label.trim() || gt`Pin ${{ number: String(index + 1) }}`}</b>
                <span>
                  {pin.hidden ? hiddenText(gt, draft, pin) : pin.note.trim() || gt`No note yet`}
                </span>
              </li>
            ))}
          </ol>
          {count > 3 ? (
            <span data-feedback-more="">{gt`and ${{ count: String(count - 3) }} more`}</span>
          ) : null}
        </div>
      ) : null}
      <div data-feedback-resume-head="">
        <h3 id={`${reasonId}-title`}>
          {count === 0
            ? gt`No comments on ${{ version }} yet`
            : gt`${plural(
                { count },
                {
                  one: part`${{ count }} unsent comment on ${{ version }}`,
                  other: part`${{ count }} unsent comments on ${{ version }}`,
                },
              )}`}
        </h3>
        <span>
          {saved ? <Lock aria-hidden="true" /> : <Bookmark aria-hidden="true" />}
          {draft.attempts
            ? saved
              ? gt`Saved on this device. An earlier send may have arrived.`
              : gt`Not saved yet. An earlier send may have arrived.`
            : saved
              ? gt`Saved on this device. Nothing has been sent.`
              : gt`Not saved yet. Nothing has been sent.`}
        </span>
      </div>
      <div data-feedback-resume-actions="">
        <button type="button" data-feedback-button="ink" onClick={onResume}>
          <MessageSquarePlus aria-hidden="true" />
          {gt`Resume`}
        </button>
        <ReviewButton
          count={sharedPins(draft.pins).length}
          ready={ready}
          describedBy={ready ? undefined : reasonId}
          label={gt`Review and send`}
          onReview={onReview}
        />
        <button type="button" data-feedback-button="quiet" onClick={onDiscard}>
          {gt`Discard`}
        </button>
      </div>
      {ready ? null : (
        <p id={reasonId} data-feedback-reason="">
          {readinessText(gt, readiness, !!draft.design)}
        </p>
      )}
    </section>
  );
}

function readinessText(
  gt: Translate,
  readiness: ReturnType<typeof feedbackReadiness>,
  onDesign: boolean,
) {
  if (readiness.status === "empty")
    return onDesign ? gt`Pin something on the design first.` : gt`Pin something in Preview first.`;
  if (readiness.status === "hidden")
    return gt`Every pin is hidden, so there’s nothing to send. Show one to review it.`;
  if (readiness.status === "unwritten")
    return gt`${plural(
      { count: readiness.numbers.length },
      {
        one: part`Write a note for pin ${{ list: readiness.numbers.join(", ") }}.`,
        other: part`Write notes for pins ${{ list: readiness.numbers.join(", ") }}.`,
      },
    )}`;
  return "";
}

function areaChange(
  gt: Translate,
  draft: FeedbackDraft,
  { id, place }: NonNullable<FeedbackComposerProps["reshaped"]>,
) {
  const index = draft.pins.findIndex((pin) => pin.id === id);
  const number = String(index + 1);
  if (!place.area) return gt`Marked an area for comment ${{ number }}`;
  return draft.pins[index]?.area
    ? gt`Changed the area of comment ${{ number }}`
    : gt`Removed the area of comment ${{ number }}`;
}

/** Pinned comments on a frozen Preview frame, shown just above the chat composer. */
export function FeedbackComposer(props: FeedbackComposerProps) {
  const {
    draft,
    selected,
    showPins,
    resume,
    removed,
    reshaped,
    onSelect,
    onNote,
    onArea,
    onHide,
    onShowPins,
    onRemove,
    onUndo,
    onReview,
    onClose,
  } = props;
  const gt = useGT();
  const locale = useLocale();
  const titleId = useId();
  const reasonId = useId();
  const root = useRef<HTMLElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus to the note of a newly selected pin, an external system.
  useEffect(() => {
    if (resume || selected === null) return;
    const field = root.current?.querySelector<HTMLTextAreaElement>(
      `[data-feedback-note="${CSS.escape(selected)}"]`,
    );
    if (field && document.activeElement !== field) field.focus();
  }, [resume, selected]);

  if (resume) return <ResumeCard {...props} />;

  const count = draft.pins.length;
  const shared = sharedPins(draft.pins).length;
  const readiness = feedbackReadiness(draft.pins);
  const ready = readiness.status === "ready";
  const version = versionName(gt, draft);
  const time = frozenTime(draft.capturedAt, locale);
  const undoKey = isMacPlatform(navigator.platform) ? "⌘Z" : gt`Ctrl Z`;
  const review = () => {
    if (ready) onReview();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (
      (removed || reshaped) &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z" &&
      !isTextField(event.target)
    ) {
      event.preventDefault();
      event.stopPropagation();
      onUndo();
    }
  };

  return (
    <section
      ref={root}
      data-feedback-composer="edit"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
    >
      <header data-feedback-head="">
        <MessageSquarePlus aria-hidden="true" />
        <h3 id={titleId}>
          {count === 0
            ? gt`Commenting on ${{ version }}`
            : gt`${plural(
                { count },
                {
                  one: part`${{ count }} comment on ${{ version }}`,
                  other: part`${{ count }} comments on ${{ version }}`,
                },
              )}`}
        </h3>
        {time ? <span>{gt`Frozen ${{ time }}`}</span> : null}
        <button
          type="button"
          data-feedback-toggle=""
          aria-pressed={showPins}
          disabled={count === 0}
          onClick={onShowPins}
        >
          {showPins ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
          {showPins ? gt`Markers shown` : gt`Markers hidden`}
        </button>
      </header>

      {count > 0 ? (
        <ol data-feedback-list="" aria-label={gt`Comments`}>
          {draft.pins.map((pin, index) => (
            <PinRow
              key={pin.id}
              draft={draft}
              pin={pin}
              number={index + 1}
              active={pin.id === selected}
              onSelect={onSelect}
              onNote={onNote}
              onArea={onArea}
              onHide={onHide}
              onRemove={onRemove}
              onSubmit={review}
            />
          ))}
        </ol>
      ) : null}

      <p data-feedback-hint="">
        <SquareDashedMousePointer aria-hidden="true" />
        {count >= FEEDBACK_LIMITS.pins
          ? gt`Review these comments before adding more pins.`
          : draft.design
            ? gt`Drag over the design to mark an area, or click to pin a spot`
            : gt`Drag over Preview to mark an area, or click to pin a spot`}
      </p>

      {shared > 0 && shared < count ? (
        <p data-feedback-hint="">
          <EyeOff aria-hidden="true" />
          {gt`Hidden pins aren’t sent. The others are numbered from 1 in review.`}
        </p>
      ) : null}

      {removed || reshaped ? (
        <div data-feedback-toast="" role="status">
          {reshaped ? <SquareDashed aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
          <span>
            {reshaped
              ? areaChange(gt, draft, reshaped)
              : removed?.element?.label.trim()
                ? gt`Removed the comment on ${{ label: removed.element.label.trim() }}`
                : gt`Removed a comment`}
          </span>
          <button type="button" onClick={onUndo}>
            <Undo2 aria-hidden="true" />
            {gt`Undo`}
            <Kbd variant="outline">{undoKey}</Kbd>
          </button>
        </div>
      ) : null}

      <footer data-feedback-foot="">
        <button type="button" data-feedback-button="quiet" onClick={onClose}>
          <X aria-hidden="true" />
          {draft.design ? gt`Back to design` : gt`Back to live`}
        </button>
        {ready ? null : (
          <span id={reasonId} data-feedback-reason="">
            {readinessText(gt, readiness, !!draft.design)}
          </span>
        )}
        <ReviewButton
          count={shared}
          ready={ready}
          describedBy={ready ? undefined : reasonId}
          onReview={onReview}
        />
      </footer>
    </section>
  );
}
