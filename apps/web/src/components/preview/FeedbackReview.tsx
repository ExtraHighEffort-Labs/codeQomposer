import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { useGT, plural, part } from "gt-react";
import {
  ArrowLeft,
  ArrowUp,
  Check,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  Link2,
  ListOrdered,
  Paperclip,
  PencilLine,
  Scan,
  SquareDashed,
  Tags,
  Undo2,
} from "lucide-react";
import { Fragment, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { withoutNotePlaces } from "~/lib/previewAnnotationNotes";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import {
  addMask,
  dropIndex,
  frameSize,
  movePinTo,
  noteTitle,
  removeMask,
  replaceMask,
  restoreOrder,
  shareSummary,
  undoMask,
} from "./FeedbackReview.logic";
import { designName } from "./designName";
import {
  areaAround,
  moveArea,
  nudgeArea,
  type PicturePoint,
  type PinPlace,
  placeOf,
  rectBetween,
  sameRect,
  withArea,
  withPlace,
} from "./feedbackAreas";
import {
  sharedPins,
  type FeedbackDraft,
  type FeedbackPin,
  type FeedbackRect,
} from "./feedbackTypes";
import { pinStyle } from "./pinColors";
import "./FeedbackReview.css";
import { mayBeSent } from "./FeedbackComposer.logic";
import { FEEDBACK_LIMITS } from "./feedbackStorage.logic";

type Translate = ReturnType<typeof useGT>;

export interface FeedbackReviewProps {
  readonly draft: FeedbackDraft;
  /** The exact annotated picture that goes; null while it is prepared or when it failed. */
  readonly reviewSrc: string | null;
  /** Null when there is no agent to send to, so only Add to chat can work. */
  readonly agentLabel: string | null;
  /** The chat composer's own draft, which stays as it is either way. */
  readonly existingText: string;
  readonly busy: boolean;
  readonly canSend: boolean;
  readonly canAdd: boolean;
  readonly error: string | null;
  readonly onChange: (draft: FeedbackDraft) => void;
  readonly onBack: () => void;
  readonly onDiscard: () => void;
  readonly onAdd: () => void;
  readonly onSend: () => void;
}

const pointOn = (box: DOMRect, clientX: number, clientY: number): PicturePoint | null =>
  box.width > 0 && box.height > 0
    ? { x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height }
    : null;

const rectStyle = (rect: FeedbackRect) =>
  ({
    "--fbr-x": rect.x,
    "--fbr-y": rect.y,
    "--fbr-w": rect.width,
    "--fbr-h": rect.height,
  }) as CSSProperties;

/** Focuses a box once React has drawn it, scrolling the picture into view. */
function focusBox(selector: string) {
  queueMicrotask(() =>
    document.querySelector<HTMLElement>(`[data-fbr-still] ${selector}`)?.focus(),
  );
}

function focusReview(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true });
}

/** The draft as it reads in the composer: a reference is a small named item, never its link. */
function KeptDraft({ text }: { text: string }) {
  const references = collectComposerContextReferences(text);
  return (
    <q>
      {references.map((reference, index) => (
        <Fragment key={reference.start}>
          {assistantCitationsToPlainText(
            text.slice(references[index - 1]?.end ?? 0, reference.start),
          )}
          <b>
            {reference.kind === "image" && <ImageIcon aria-hidden="true" />}
            {withoutNotePlaces(reference.label)}
          </b>
        </Fragment>
      ))}
      {assistantCitationsToPlainText(text.slice(references.at(-1)?.end ?? 0))}
    </q>
  );
}

/**
 * The last look at pinned feedback before it goes: the one annotated picture, the notes in the
 * order they will be read, and exactly what is shared. Fills the chat column; the parent owns
 * preparing the picture, validation, discard confirmation and both actions.
 */
export function FeedbackReview({
  draft,
  reviewSrc,
  agentLabel,
  existingText,
  busy,
  canSend,
  canAdd,
  error,
  onChange,
  onBack,
  onDiscard,
  onAdd,
  onSend,
}: FeedbackReviewProps) {
  const gt = useGT();
  const titleId = useId();
  const summary = shareSummary(draft);
  const hiddenCount = draft.pins.length - summary.pins;
  const kept = existingText.trim();
  const agent = agentLabel;
  const sendReady = agent !== null && canSend && !busy;
  const addReady = canAdd && !busy;

  return (
    <section data-feedback-review="" aria-labelledby={titleId} aria-busy={busy || undefined}>
      <header data-fbr-head="">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Back to your notes`}
          ref={focusReview}
          disabled={busy}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
        <h2 id={titleId}>{gt`Review feedback`}</h2>
        {agent !== null && <span data-fbr-for="">{gt`for ${{ agent }}`}</span>}
        <span data-fbr-grow="" />
        <Button variant="ghost-destructive" size="sm" disabled={busy} onClick={onDiscard}>
          {gt`Discard`}
        </Button>
      </header>

      <div data-fbr-body="">
        <ReviewPicture
          draft={draft}
          reviewSrc={reviewSrc}
          busy={busy}
          error={error}
          onChange={onChange}
        />
        <NoteOrder draft={draft} locked={busy} onChange={onChange} />
        {hiddenCount > 0 && (
          <p data-fbr-held="">
            <EyeOff aria-hidden="true" />
            <span>
              {gt`${plural(
                { count: hiddenCount },
                {
                  one: part`${{ count: hiddenCount }} hidden comment isn’t shared. It’s deleted once you send or add this review.`,
                  other: part`${{ count: hiddenCount }} hidden comments aren’t shared. They’re deleted once you send or add this review.`,
                },
              )}`}
              {draft.pins.some((pin) => pin.hidden && mayBeSent(draft, pin.id)) && (
                <> {gt`An earlier send that got no answer may already include hidden comments.`}</>
              )}
            </span>
          </p>
        )}

        <div data-fbr-share="">
          <h3 data-fbr-kicker="">
            {agent === null ? gt`What gets shared` : gt`What ${{ agent }} gets`}
          </h3>
          <ul data-fbr-rows="">
            <li data-fbr-row="">
              <ImageIcon aria-hidden="true" />
              <b>{gt`This picture`}</b>
              <span>
                {summary.masks > 0
                  ? gt`${plural(
                      { count: summary.masks },
                      {
                        one: part`pins drawn on it, ${{ count: summary.masks }} area redacted`,
                        other: part`pins drawn on it, ${{ count: summary.masks }} areas redacted`,
                      },
                    )}`
                  : gt`pins drawn on it`}
              </span>
              <Check data-fbr-yes="" aria-label={gt`Included`} />
            </li>
            <li data-fbr-row="">
              <ListOrdered aria-hidden="true" />
              <b>
                {gt`${plural(
                  { count: summary.pins },
                  {
                    one: part`${{ count: summary.pins }} comment`,
                    other: part`${{ count: summary.pins }} comments`,
                  },
                )}`}
              </b>
              <span>{gt`in this order`}</span>
              <Check data-fbr-yes="" aria-label={gt`Included`} />
            </li>
            <ShareChoice
              icon={<Tags aria-hidden="true" />}
              title={gt`Element details`}
              detail={
                summary.withElements === 0
                  ? gt`None found for these pins`
                  : summary.withElements === summary.pins
                    ? gt`Tag, bounds and styles for each pin`
                    : gt`Tag, bounds and styles for ${{ found: summary.withElements }} of ${{ count: summary.pins }} pins`
              }
              checked={summary.elementsShared}
              disabled={busy || summary.withElements === 0}
              onChange={(includeElements) => onChange({ ...draft, includeElements })}
            />
            {draft.design ? null : (
              <ShareChoice
                icon={<Link2 aria-hidden="true" />}
                title={gt`Page address`}
                detail={
                  draft.frame.url === "about:blank"
                    ? gt`No shareable page address`
                    : draft.frame.url
                }
                checked={draft.includeAddress}
                disabled={busy || draft.frame.url === "about:blank"}
                onChange={(includeAddress) => onChange({ ...draft, includeAddress })}
              />
            )}
          </ul>
        </div>

        <div data-fbr-share="">
          <h3 data-fbr-kicker="">{gt`Privacy`}</h3>
          <PrivacyChoice draft={draft} fields={summary.fields} locked={busy} onChange={onChange} />
          <RedactChoice draft={draft} locked={busy} onChange={onChange} />
        </div>
      </div>

      <footer data-fbr-foot="">
        {kept && (
          <p data-fbr-kept="">
            <PencilLine aria-hidden="true" />
            <span>
              {gt`Draft kept`} · <KeptDraft text={kept} />
            </span>
          </p>
        )}
        {busy && (
          <p data-fbr-status="" role="status">
            <Spinner size="sm" aria-hidden="true" />
            {gt`Preparing your feedback…`}
          </p>
        )}
        {error !== null && !busy && (
          <p data-fbr-error="" role="alert">
            {error}
          </p>
        )}
        <div data-fbr-choice="">
          <button
            type="button"
            data-fbr-action="add"
            // Stays focusable while unavailable, so its hint can still be read.
            aria-disabled={addReady ? undefined : true}
            aria-describedby={`${titleId}-add`}
            onClick={() => {
              if (addReady) onAdd();
            }}
          >
            <Paperclip aria-hidden="true" />
            {gt`Add to chat`}
          </button>
          <button
            type="button"
            data-fbr-action="send"
            aria-disabled={sendReady ? undefined : true}
            aria-describedby={`${titleId}-send`}
            onClick={() => {
              if (sendReady) onSend();
            }}
          >
            <ArrowUp aria-hidden="true" />
            {gt`Send feedback`}
          </button>
          <span id={`${titleId}-add`}>
            {kept ? gt`Adds a copy to your draft` : gt`Starts your chat draft with it`}
          </span>
          <span id={`${titleId}-send`}>
            {agent === null ? gt`No agent to send to here` : gt`Sends only this review`}
          </span>
        </div>
      </footer>
    </section>
  );
}

function ShareChoice({
  icon,
  title,
  detail,
  checked,
  disabled,
  onChange,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <li data-fbr-row="" data-off={checked ? undefined : ""}>
      {icon}
      <label htmlFor={id}>
        <b>{title}</b>
        <span>{detail}</span>
      </label>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onChange(next === true)}
      />
    </li>
  );
}

function PrivacyChoice({
  draft,
  fields,
  locked,
  onChange,
}: {
  draft: FeedbackDraft;
  fields: number;
  locked: boolean;
  onChange: (draft: FeedbackDraft) => void;
}) {
  const gt = useGT();
  const id = useId();
  const none = fields === 0;
  return (
    <div data-fbr-private="">
      <EyeOff aria-hidden="true" />
      <label htmlFor={id}>
        <b>{gt`Hide sensitive details`}</b>
        <span>
          {none
            ? gt`No form fields found on this picture. Redact anything else below.`
            : gt`${plural(
                { count: fields },
                {
                  one: part`Cover ${{ count: fields }} detected form field.`,
                  other: part`Cover ${{ count: fields }} detected form fields.`,
                },
              )} Check the picture for other private details.`}
        </span>
      </label>
      <Switch
        id={id}
        checked={draft.hideSensitive && !none}
        disabled={locked || none}
        onCheckedChange={(hideSensitive) => onChange({ ...draft, hideSensitive })}
      />
    </div>
  );
}

/** The only way to black something out, kept apart from marking what a note is about. */
function RedactChoice({
  draft,
  locked,
  onChange,
}: {
  draft: FeedbackDraft;
  locked: boolean;
  onChange: (draft: FeedbackDraft) => void;
}) {
  const gt = useGT();
  const helpId = useId();
  const [announcement, setAnnouncement] = useState("");
  const count = draft.masks.length;
  return (
    <div data-fbr-redact="">
      <div data-fbr-tools="">
        <button
          type="button"
          data-fbr-tool="redact"
          disabled={locked || count >= FEEDBACK_LIMITS.masks}
          aria-describedby={helpId}
          onClick={() => {
            onChange(addMask(draft));
            setAnnouncement(gt`Redacted area ${{ number: count + 1 }} added`);
            focusBox(`[data-fbr-mask="${count}"]`);
          }}
        >
          <i data-fbr-swatch="" aria-hidden="true" />
          {gt`Redact private info`}
        </button>
        <button
          type="button"
          data-fbr-tool=""
          aria-label={gt`Undo the last redaction`}
          disabled={locked || count === 0}
          onClick={() => {
            onChange(undoMask(draft));
            setAnnouncement(gt`Redacted area ${{ number: count }} removed`);
          }}
        >
          <Undo2 aria-hidden="true" />
          {gt`Undo`}
        </button>
      </div>
      <p id={helpId}>
        {gt`Puts a solid black box on the picture. What’s under it is never sent. Move and resize it to fit.`}
      </p>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

function ReviewPicture({
  draft,
  reviewSrc,
  busy,
  error,
  onChange,
}: {
  draft: FeedbackDraft;
  reviewSrc: string | null;
  busy: boolean;
  error: string | null;
  onChange: (draft: FeedbackDraft) => void;
}) {
  const gt = useGT();
  const helpId = useId();
  const areaButton = useRef<HTMLButtonElement>(null);
  const drawing = useRef<{ pointerId: number; box: DOMRect; from: PicturePoint } | null>(null);
  const [sketch, setSketch] = useState<FeedbackRect | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [undo, setUndo] = useState<readonly { id: string; place: PinPlace }[]>([]);
  const [announcement, setAnnouncement] = useState("");
  // The last picture stays up, faded, while the next one is drawn.
  const [shownSrc, setShownSrc] = useState(reviewSrc);
  if (reviewSrc !== null && reviewSrc !== shownSrc) setShownSrc(reviewSrc);
  const summary = shareSummary(draft);
  const { frame } = draft;
  const ratio = frame.width > 0 && frame.height > 0 ? frame.width / frame.height : 1.6;
  const size = frameSize(frame);
  const src = reviewSrc ?? (error === null ? shownSrc : null);
  const pins = sharedPins(draft.pins);
  const target =
    pins.find((pin) => pin.id === picked) ?? pins.find((pin) => !pin.area) ?? pins.at(-1);
  const targetNumber = target ? pins.indexOf(target) + 1 : 0;

  function setPin(pin: FeedbackPin, next: FeedbackPin) {
    onChange({ ...draft, pins: draft.pins.map((item) => (item === pin ? next : item)) });
  }
  function mark(pin: FeedbackPin, area: FeedbackRect | null) {
    setUndo((steps) => [...steps.slice(-49), { id: pin.id, place: placeOf(pin) }]);
    setPin(pin, withArea(pin, area, draft.hints.elements));
  }
  function add(area: FeedbackRect) {
    if (!target) return;
    mark(target, area);
    setPicked(null);
    setAnnouncement(gt`Area marked for note ${{ number: targetNumber }}`);
    focusBox(`[data-fbr-area="${CSS.escape(target.id)}"]`);
  }
  function undoArea() {
    const last = undo.at(-1);
    const pin = last && draft.pins.find((item) => item.id === last.id);
    if (!last || !pin) return;
    setUndo(undo.slice(0, -1));
    setPin(pin, withPlace(pin, last.place));
    setAnnouncement(gt`Area change undone`);
  }

  return (
    <figure
      data-fbr-picture=""
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.shiftKey &&
          !event.altKey &&
          event.key.toLowerCase() === "z" &&
          !busy &&
          undo.length > 0
        ) {
          event.preventDefault();
          event.stopPropagation();
          undoArea();
        }
      }}
    >
      <div
        data-fbr-still=""
        data-stale={src !== null && reviewSrc === null ? "" : undefined}
        style={{ "--fbr-ratio": ratio } as CSSProperties}
      >
        {src !== null ? (
          <img
            src={src}
            alt={gt`The picture that goes, with ${plural(
              { count: summary.pins },
              {
                one: part`${{ count: summary.pins }} pin`,
                other: part`${{ count: summary.pins }} pins`,
              },
            )} drawn on it`}
            draggable={false}
            decoding="async"
          />
        ) : (
          <div data-fbr-pending="">
            {error === null ? (
              <>
                <Spinner size="sm" aria-hidden="true" />
                {gt`Preparing the picture…`}
              </>
            ) : (
              error
            )}
          </div>
        )}
        {!busy && src !== null && target && (
          <div
            data-fbr-plane=""
            aria-hidden="true"
            onPointerDown={(event) => {
              if (drawing.current || !event.isPrimary || event.button !== 0) return;
              const box = event.currentTarget.getBoundingClientRect();
              const from = pointOn(box, event.clientX, event.clientY);
              if (!from) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              drawing.current = { pointerId: event.pointerId, box, from };
            }}
            onPointerMove={(event) => {
              const start = drawing.current;
              if (start?.pointerId !== event.pointerId) return;
              const to = pointOn(start.box, event.clientX, event.clientY);
              setSketch(to && rectBetween(start.from, to));
            }}
            onPointerUp={(event) => {
              const start = drawing.current;
              if (start?.pointerId !== event.pointerId) return;
              drawing.current = null;
              setSketch(null);
              const to = pointOn(start.box, event.clientX, event.clientY);
              const rect = to && rectBetween(start.from, to);
              if (rect) add(rect);
            }}
            onLostPointerCapture={(event) => {
              if (drawing.current?.pointerId !== event.pointerId) return;
              drawing.current = null;
              setSketch(null);
            }}
          />
        )}
        {!busy &&
          pins.map((pin, index) =>
            pin.area ? (
              <PictureBox
                key={pin.id}
                area={pin.id}
                label={gt`Area for note ${{ number: index + 1 }}`}
                rect={pin.area}
                number={index + 1}
                helpId={helpId}
                onMove={(rect) => mark(pin, rect)}
                onRemove={() => {
                  mark(pin, null);
                  setAnnouncement(gt`Area for note ${{ number: index + 1 }} removed`);
                  queueMicrotask(() => areaButton.current?.focus({ preventScroll: true }));
                }}
              />
            ) : null,
          )}
        {!busy &&
          draft.masks.map((mask, index) => (
            <PictureBox
              // Boxes have no ids; their order is their identity, as Undo takes the last.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              mask={index}
              label={gt`Redacted area ${{ number: index + 1 }}`}
              rect={mask}
              helpId={helpId}
              onMove={(rect) => onChange(replaceMask(draft, index, rect))}
              onRemove={() => {
                onChange(removeMask(draft, index));
                setAnnouncement(gt`Redacted area ${{ number: index + 1 }} removed`);
                queueMicrotask(() =>
                  document
                    .querySelector<HTMLElement>('[data-fbr-tool="redact"]')
                    ?.focus({ preventScroll: true }),
                );
              }}
            />
          ))}
        {sketch && (
          <i
            data-fbr-sketch=""
            aria-hidden="true"
            style={{ ...rectStyle(sketch), ...pinStyle(targetNumber) }}
          >
            <b>{targetNumber}</b>
          </i>
        )}
      </div>
      <figcaption data-fbr-caption="">
        <ImageIcon aria-hidden="true" />
        <span>
          {draft.design
            ? draft.design.number === null
              ? gt`1 picture · Design draft at ${{ size }}`
              : gt`1 picture · Design ${{ name: designName(gt, draft.design) }} at ${{ size }}`
            : draft.versionNumber === null
              ? gt`1 picture · ${{ size }}`
              : gt`1 picture · V${{ number: draft.versionNumber }} at ${{ size }}`}
        </span>
        {summary.fieldsBlurred && (
          <span data-fbr-fields="">
            <Scan aria-hidden="true" />
            {gt`Detected fields covered`}
          </span>
        )}
      </figcaption>
      <div data-fbr-tools="">
        <button
          ref={areaButton}
          type="button"
          data-fbr-tool=""
          disabled={busy || !target}
          aria-describedby={helpId}
          onClick={() => {
            if (target?.area) focusBox(`[data-fbr-area="${CSS.escape(target.id)}"]`);
            else if (target) add(areaAround(target));
          }}
        >
          <SquareDashed aria-hidden="true" />
          {gt`Mark an area`}
        </button>
        {pins.length > 1 && (
          <div role="group" data-fbr-targets="" aria-label={gt`Note the area is for`}>
            {pins.map((pin, index) => (
              <button
                key={pin.id}
                type="button"
                data-fbr-num=""
                aria-pressed={pin === target}
                aria-label={gt`Mark for note ${{ number: index + 1 }}`}
                style={pinStyle(index + 1)}
                onClick={() => setPicked(pin.id)}
              >
                {index + 1}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          data-fbr-tool=""
          aria-label={gt`Undo the last area change`}
          disabled={busy || undo.length === 0}
          onClick={undoArea}
        >
          <Undo2 aria-hidden="true" />
          {gt`Undo`}
        </button>
        <span>
          {gt`Drag on the picture to show what note ${{ number: targetNumber }} is about. The page stays visible under it.`}
        </span>
        <span hidden id={helpId}>
          {gt`Arrow keys move a box, with Shift for bigger steps. Alt with arrow keys resizes it. Delete removes it.`}
        </span>
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </figure>
  );
}

/** A box on the picture that is sent: the area of a note, or a redaction. */
function PictureBox({
  area,
  mask,
  label,
  rect,
  number,
  helpId,
  onMove,
  onRemove,
}: {
  area?: string;
  mask?: number;
  label: string;
  rect: FeedbackRect;
  number?: number;
  helpId: string;
  onMove: (rect: FeedbackRect) => void;
  onRemove: () => void;
}) {
  const [moving, setMoving] = useState<FeedbackRect | null>(null);
  const drag = useRef<{
    pointerId: number;
    box: DOMRect;
    x: number;
    y: number;
    resize: boolean;
  } | null>(null);
  function position(pointerId: number, clientX: number, clientY: number) {
    const origin = drag.current;
    if (origin?.pointerId !== pointerId) return null;
    const { box, resize } = origin;
    const dx = (clientX - origin.x) / box.width;
    const dy = (clientY - origin.y) / box.height;
    if (!resize) return moveArea(rect, rect.x + dx, rect.y + dy);
    const corner = { x: rect.x + rect.width + dx, y: rect.y + rect.height + dy };
    return corner.x > rect.x && corner.y > rect.y ? (rectBetween(rect, corner) ?? rect) : rect;
  }
  return (
    <button
      type="button"
      data-fbr-area={area}
      data-fbr-mask={mask}
      data-moving={moving ? "" : undefined}
      aria-label={label}
      aria-describedby={helpId}
      style={{ ...rectStyle(moving ?? rect), ...(number ? pinStyle(number) : {}) }}
      onPointerDown={(event) => {
        if (drag.current || !event.isPrimary || event.button !== 0) return;
        const box = event.currentTarget.parentElement?.getBoundingClientRect();
        if (!box?.width || !box.height) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          box,
          x: event.clientX,
          y: event.clientY,
          resize: event.target !== event.currentTarget,
        };
      }}
      onPointerMove={(event) => {
        const next = position(event.pointerId, event.clientX, event.clientY);
        if (next) setMoving(next);
      }}
      onPointerUp={(event) => {
        const next = position(event.pointerId, event.clientX, event.clientY);
        if (!next) return;
        drag.current = null;
        setMoving(null);
        // Re-encode the picture once on drop, never on each pointer movement.
        if (!sameRect(next, rect)) onMove(next);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = null;
        setMoving(null);
      }}
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey) return;
        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          onRemove();
          return;
        }
        const next = nudgeArea(rect, event.key, { coarse: event.shiftKey, resize: event.altKey });
        if (!next) return;
        event.preventDefault();
        if (!sameRect(next, rect)) onMove(next);
      }}
    >
      <i data-fbr-grip="" aria-hidden="true" />
    </button>
  );
}

function NoteOrder({
  draft,
  locked,
  onChange,
}: {
  draft: FeedbackDraft;
  locked: boolean;
  onChange: (draft: FeedbackDraft) => void;
}) {
  const gt = useGT();
  const helpId = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const [grab, setGrab] = useState<{ id: string; order: readonly string[] } | null>(null);
  const [drag, setDrag] = useState<{ id: string; dy: number; to: number } | null>(null);
  const dragRef = useRef<{ id: string; pointerId: number; y: number; from: number } | null>(null);
  // React moving a row blurs its focused handle; that blur must not drop a picked-up note.
  const moving = useRef(false);
  const [announcement, setAnnouncement] = useState("");
  const pins = sharedPins(draft.pins);
  const count = pins.length;
  const label = (index: number) => {
    const pin = pins[index]!;
    return noteName(gt, index + 1, noteTitle(pin) ?? pin.note);
  };

  function announce(message: string) {
    // Cleared first so a repeated message is read again.
    setAnnouncement("");
    queueMicrotask(() => setAnnouncement(message));
  }
  function focusHandle(id: string) {
    moving.current = true;
    queueMicrotask(() => {
      moving.current = false;
      listRef.current?.querySelector<HTMLElement>(`[data-fbr-handle="${CSS.escape(id)}"]`)?.focus();
    });
  }
  function moveTo(from: number, to: number) {
    const next = movePinTo(draft, from, to);
    if (next === draft) return;
    const id = pins[from]!.id;
    onChange(next);
    const at = sharedPins(next.pins).findIndex((pin) => pin.id === id);
    announce(gt`Moved to ${{ position: at + 1 }} of ${{ count }}`);
    focusHandle(id);
  }
  function midpoints() {
    const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-fbr-note]") ?? [];
    return Array.from(rows, (row) => row.offsetTop + row.offsetHeight / 2);
  }
  function endDrag(pointerId: number, commit: boolean) {
    const origin = dragRef.current;
    if (origin?.pointerId !== pointerId) return;
    dragRef.current = null;
    const target = drag?.to ?? origin.from;
    setDrag(null);
    if (commit && target !== origin.from) moveTo(origin.from, target);
  }

  if (count === 0) return null;
  return (
    <div data-fbr-order-wrap="">
      <ol
        ref={listRef}
        data-fbr-order=""
        aria-label={gt`Notes, in the order they will be read`}
        data-dragging={drag ? "" : undefined}
      >
        {pins.map((pin, index) => {
          const title = noteTitle(pin);
          const grabbed = grab?.id === pin.id;
          const lifted = drag?.id === pin.id;
          return (
            <li
              key={pin.id}
              data-fbr-note=""
              data-grabbed={grabbed ? "" : undefined}
              data-lifted={lifted ? "" : undefined}
              data-drop-before={
                drag && !lifted && drag.to === index && dropAbove(drag, index, pins)
                  ? ""
                  : undefined
              }
              data-drop-after={
                drag && !lifted && drag.to === index && !dropAbove(drag, index, pins)
                  ? ""
                  : undefined
              }
              style={lifted ? ({ "--fbr-dy": `${drag.dy}px` } as CSSProperties) : undefined}
            >
              <span data-fbr-num="" aria-hidden="true" style={pinStyle(index + 1)}>
                {index + 1}
              </span>
              <div data-fbr-note-text="">
                {(title || pin.area) && (
                  <small>
                    {title}
                    {title && pin.area ? " · " : null}
                    {pin.area ? gt`Area` : null}
                  </small>
                )}
                <p>{pin.note}</p>
              </div>
              {count > 1 && (
                <button
                  type="button"
                  data-fbr-handle={pin.id}
                  aria-label={gt`Reorder ${{ note: label(index) }}`}
                  aria-describedby={helpId}
                  aria-pressed={grabbed}
                  disabled={locked}
                  onPointerDown={(event) => {
                    if (dragRef.current || !event.isPrimary || event.button !== 0) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    dragRef.current = {
                      id: pin.id,
                      pointerId: event.pointerId,
                      y: event.clientY,
                      from: index,
                    };
                  }}
                  onPointerMove={(event) => {
                    const origin = dragRef.current;
                    if (origin?.pointerId !== event.pointerId) return;
                    const dy = event.clientY - origin.y;
                    if (!drag && Math.abs(dy) < 4) return;
                    const mids = midpoints();
                    const row = event.currentTarget.closest<HTMLElement>("[data-fbr-note]");
                    const pointer = (row ? row.offsetTop + row.offsetHeight / 2 : 0) + dy;
                    setDrag({ id: origin.id, dy, to: dropIndex(mids, origin.from, pointer) });
                  }}
                  onPointerUp={(event) => endDrag(event.pointerId, true)}
                  onLostPointerCapture={(event) => endDrag(event.pointerId, false)}
                  onBlur={() => {
                    // Leaving the handle drops a picked-up note where it is.
                    if (grabbed && !moving.current) setGrab(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.ctrlKey || event.metaKey) return;
                    const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
                    if (step && (grabbed || event.altKey)) {
                      event.preventDefault();
                      moveTo(index, index + step);
                      return;
                    }
                    if (event.key === "Home" && grabbed) {
                      event.preventDefault();
                      moveTo(index, 0);
                      return;
                    }
                    if (event.key === "End" && grabbed) {
                      event.preventDefault();
                      moveTo(index, count - 1);
                      return;
                    }
                    if (event.key === " " || event.key === "Enter") {
                      event.preventDefault();
                      if (grabbed) {
                        setGrab(null);
                        announce(gt`Dropped at ${{ position: index + 1 }} of ${{ count }}`);
                      } else {
                        setGrab({ id: pin.id, order: draft.pins.map((entry) => entry.id) });
                        announce(
                          gt`Picked up ${{ note: label(index) }}. Arrow keys move it, Space drops it, Escape cancels.`,
                        );
                      }
                      return;
                    }
                    if (event.key === "Escape" && grabbed) {
                      event.preventDefault();
                      event.stopPropagation();
                      onChange(restoreOrder(draft, grab.order));
                      setGrab(null);
                      announce(gt`Reorder cancelled`);
                      focusHandle(pin.id);
                    }
                  }}
                >
                  <GripVertical aria-hidden="true" />
                </button>
              )}
              {grabbed && (
                <span data-fbr-keys="" aria-hidden="true">
                  {gt`Arrows to move · Space to drop · Esc to cancel`}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <span hidden id={helpId}>
        {gt`Press Space to pick up, then arrow keys to move. Alt with arrow keys moves it directly.`}
      </span>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

/** Whether the drop line sits above the row at the target, depending on drag direction. */
function dropAbove(drag: { id: string; to: number }, index: number, pins: FeedbackDraft["pins"]) {
  const from = pins.findIndex((pin) => pin.id === drag.id);
  return index < from;
}

function noteName(gt: Translate, number: number, text: string) {
  const short = text.length > 48 ? `${text.slice(0, 47)}…` : text;
  return gt`note ${{ number }}, ${{ text: short }}`;
}
