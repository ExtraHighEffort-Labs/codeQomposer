import { useGT } from "gt-react";
import {
  Globe,
  Image as ImageIcon,
  MessageSquarePlus,
  MousePointerClick,
  Move,
  Snowflake,
  X,
} from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { formatShortTimestamp } from "~/timestampFormat";
import {
  canvasHint,
  elementAt,
  elementTitle,
  keyedBounds,
  nudge,
  spotOn,
  visiblePins,
  type CanvasSpot,
} from "./FeedbackCanvas.logic";
import {
  sharedPins,
  type FeedbackDraft,
  type FeedbackElement,
  type FeedbackRect,
} from "./feedbackTypes";
import "./FeedbackCanvas.css";

interface Drag {
  readonly pointerId: number;
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly box: DOMRect;
  readonly from: CanvasSpot;
  spot: CanvasSpot | null;
  cancelled: boolean;
}

const spotStyle = (spot: CanvasSpot) => ({ "--fbc-x": spot.x, "--fbc-y": spot.y }) as CSSProperties;
const rectStyle = (rect: FeedbackRect) =>
  ({
    "--fbc-x": rect.x,
    "--fbc-y": rect.y,
    "--fbc-w": rect.width,
    "--fbc-h": rect.height,
  }) as CSSProperties;

function Bound({
  element,
  tone,
  label,
}: {
  element: FeedbackElement;
  tone: "soft" | "on" | "snap";
  label?: string;
}) {
  return (
    <i
      data-fbc-bound={tone}
      data-flip={element.rect.y < 0.05 ? "" : undefined}
      aria-hidden="true"
      style={rectStyle(element.rect)}
    >
      {label ? <b>{label}</b> : null}
    </i>
  );
}

/**
 * The frozen Preview picture where feedback pins are placed, moved and reviewed. It fills its
 * nearest positioned ancestor and owns no draft state: every change goes back through callbacks,
 * and a drag reports its spot only on release. Review shows the burned picture alone.
 */
export function FeedbackCanvas({
  draft,
  selected,
  showPins,
  review,
  reviewSrc,
  onPlace,
  onMove,
  onSelect,
  onRemove,
  onClose,
  onComments,
}: {
  draft: FeedbackDraft;
  selected: string | null;
  showPins: boolean;
  review: boolean;
  reviewSrc: string | null;
  onPlace: (x: number, y: number) => void;
  onMove: (id: string, x: number, y: number) => void;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
  onComments: () => void;
}) {
  const gt = useGT();
  const helpId = useId();
  const pinHelpId = useId();
  const root = useRef<HTMLElement>(null);
  const plane = useRef<HTMLButtonElement>(null);
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const [dragSpot, setDragSpot] = useState<{ id: string; spot: CanvasSpot } | null>(null);
  const [hover, setHover] = useState<CanvasSpot | null>(null);
  const [cursor, setCursor] = useState<CanvasSpot | null>(null);
  const [tipsHidden, setTipsHidden] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const { frame, hints, pins } = draft;
  const ratio = frame.width > 0 && frame.height > 0 ? frame.width / frame.height : 1.6;
  const time = formatShortTimestamp(draft.capturedAt, timestampFormat);
  const version = draft.versionNumber === null ? null : `V${draft.versionNumber}`;
  const shown = visiblePins(pins, showPins, selected);
  const hiddenCount = pins.length - visiblePins(pins, showPins, null).length;
  const hint = canvasHint(pins.length, hiddenCount);
  const count = String(review ? sharedPins(pins).length : pins.length);
  const selectedPin = pins.find((pin) => pin.id === selected) ?? null;
  const bounds = review ? [] : keyedBounds(hints.elements);
  const probe = dragSpot?.spot ?? hover ?? cursor;
  const target = review ? null : probe ? elementAt(hints.elements, probe) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the canvas moves keyboard focus onto the picture once, so Enter adds a pin
  useEffect(() => {
    if (!review) plane.current?.focus({ preventScroll: true });
  }, [review]);

  function where(spot: CanvasSpot) {
    const element = elementAt(hints.elements, spot);
    return element ? elementTitle(element) : gt`empty space`;
  }

  function focusPlane() {
    // Runs after the parent commits the change that removes the focused pin.
    queueMicrotask(() => plane.current?.focus({ preventScroll: true }));
  }

  function cancelDrag() {
    const current = drag.current;
    if (!current) return false;
    current.cancelled = true;
    dragged.current = true;
    const pin = root.current?.querySelector<HTMLElement>(
      `[data-feedback-pin="${CSS.escape(current.id)}"]`,
    );
    if (pin?.hasPointerCapture(current.pointerId)) pin.releasePointerCapture(current.pointerId);
    drag.current = null;
    setDragSpot(null);
    return true;
  }

  function onRootKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (!cancelDrag()) onClose();
  }

  function onPlaneKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = nudge(cursor ?? { x: 0.5, y: 0.5 }, event.key, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    setCursor(next);
    setAnnouncement(where(next));
  }

  function onPinPointerDown(event: PointerEvent<HTMLButtonElement>, id: string, from: CanvasSpot) {
    dragged.current = false;
    if (drag.current || !event.isPrimary || event.button !== 0) return;
    const box = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!box?.width || !box.height) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      id,
      x: event.clientX,
      y: event.clientY,
      box,
      from,
      spot: null,
      cancelled: false,
    };
  }

  function onPinPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.spot && Math.hypot(dx, dy) < 4) return;
    const spot = spotOn(
      current.box,
      current.box.left + current.from.x * current.box.width + dx,
      current.box.top + current.from.y * current.box.height + dy,
    );
    if (!spot) return;
    current.spot = spot;
    setDragSpot({ id: current.id, spot });
  }

  function onPinLostCapture(event: PointerEvent<HTMLButtonElement>, number: number) {
    const current = drag.current;
    if (current && current.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragSpot(null);
    if (!current?.spot || current.cancelled) return;
    dragged.current = true;
    onMove(current.id, current.spot.x, current.spot.y);
    setAnnouncement(
      gt`Pin ${{ number: String(number) }} moved to ${{ where: where(current.spot) }}`,
    );
  }

  function onPinKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    id: string,
    from: CanvasSpot,
    number: number,
  ) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onRemove(id);
      setAnnouncement(gt`Pin ${{ number: String(number) }} removed`);
      focusPlane();
      return;
    }
    const spot = nudge(from, event.key, event.shiftKey);
    if (!spot) return;
    event.preventDefault();
    onMove(id, spot.x, spot.y);
    setAnnouncement(gt`Pin ${{ number: String(number) }} moved to ${{ where: where(spot) }}`);
  }

  const address = frame.url && frame.url !== "about:blank" ? frame.url : gt`Preview`;
  const draggingPin = dragSpot ? pins.find((pin) => pin.id === dragSpot.id) : undefined;

  return (
    <section
      ref={root}
      data-fbc=""
      data-review={review ? "" : undefined}
      aria-label={review ? gt`Feedback picture` : gt`Frozen preview for feedback`}
      onKeyDown={onRootKeyDown}
    >
      <div data-fbc-bar="">
        <span data-fbc-address="">
          <Globe aria-hidden="true" />
          <span>{address}</span>
          {version ? <em>{version}</em> : null}
        </span>
        <span data-fbc-frozen="">
          <Snowflake aria-hidden="true" />
          {gt`Frozen`}
          {time ? <span>{time}</span> : null}
        </span>
        <button
          type="button"
          data-fbc-button="comment"
          aria-label={gt`Comments, ${{ count }}`}
          onClick={onComments}
        >
          <MessageSquarePlus aria-hidden="true" />
          <span>{gt`Comment`}</span>
          <em aria-hidden="true">{count}</em>
        </button>
        <button type="button" data-fbc-button="live" onClick={onClose}>
          <span>{gt`Back to live`}</span>
          <kbd aria-hidden="true">Esc</kbd>
        </button>
      </div>

      <div data-fbc-view="">
        <div data-fbc-stage="" style={{ "--fbc-ratio": ratio } as CSSProperties}>
          {review ? (
            reviewSrc ? (
              <img
                data-fbc-image=""
                src={reviewSrc}
                alt={gt`The picture to share, with ${{ count }} pins drawn on it`}
                draggable={false}
                decoding="async"
              />
            ) : (
              <p data-fbc-wait="" role="status">
                {gt`Preparing the picture…`}
              </p>
            )
          ) : (
            <>
              <img
                data-fbc-image=""
                src={frame.src}
                alt={gt`Frozen preview of ${{ address }}`}
                draggable={false}
                decoding="async"
              />
              <button
                ref={plane}
                type="button"
                data-fbc-plane=""
                aria-label={gt`Add a pin to the frozen preview`}
                aria-describedby={helpId}
                onPointerMove={(event) => {
                  if (event.pointerType === "mouse" || event.pointerType === "pen")
                    setHover(
                      spotOn(
                        event.currentTarget.getBoundingClientRect(),
                        event.clientX,
                        event.clientY,
                      ),
                    );
                }}
                onPointerLeave={() => setHover(null)}
                onBlur={() => setCursor(null)}
                onKeyDown={onPlaneKeyDown}
                onClick={(event) => {
                  const spot =
                    event.detail === 0
                      ? (cursor ?? { x: 0.5, y: 0.5 })
                      : spotOn(
                          event.currentTarget.getBoundingClientRect(),
                          event.clientX,
                          event.clientY,
                        );
                  if (spot) onPlace(spot.x, spot.y);
                }}
              />
              {bounds.map(({ key, element }) =>
                element === target ? null : <Bound key={key} element={element} tone="soft" />,
              )}
              {selectedPin?.element && selectedPin.element !== target ? (
                <Bound
                  element={selectedPin.element}
                  tone="on"
                  label={elementTitle(selectedPin.element)}
                />
              ) : null}
              {target ? (
                <Bound
                  element={target}
                  tone={dragSpot ? "snap" : "on"}
                  label={elementTitle(target)}
                />
              ) : null}
              {cursor ? (
                <i data-fbc-cursor="" aria-hidden="true" style={spotStyle(cursor)} />
              ) : null}
              {draggingPin && dragSpot ? (
                <>
                  <svg
                    data-fbc-trail=""
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <line
                      x1={draggingPin.x * 100}
                      y1={draggingPin.y * 100}
                      x2={dragSpot.spot.x * 100}
                      y2={dragSpot.spot.y * 100}
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  <i data-fbc-ghost="" aria-hidden="true" style={spotStyle(draggingPin)}>
                    {pins.indexOf(draggingPin) + 1}
                  </i>
                </>
              ) : null}
              {shown.map(({ pin, number }) => {
                const spot = dragSpot?.id === pin.id ? dragSpot.spot : pin;
                const note = pin.note.trim();
                return (
                  <button
                    key={pin.id}
                    type="button"
                    data-feedback-pin={pin.id}
                    data-selected={pin.id === selected ? "" : undefined}
                    data-hidden={pin.hidden || !showPins ? "" : undefined}
                    data-dragging={dragSpot?.id === pin.id ? "" : undefined}
                    aria-label={
                      note
                        ? gt`Pin ${{ number: String(number) }}: ${{ note }}`
                        : gt`Pin ${{ number: String(number) }}, no comment yet`
                    }
                    aria-describedby={pinHelpId}
                    style={spotStyle(spot)}
                    onPointerDown={(event) => onPinPointerDown(event, pin.id, pin)}
                    onPointerMove={onPinPointerMove}
                    onLostPointerCapture={(event) => onPinLostCapture(event, number)}
                    onKeyDown={(event) => onPinKeyDown(event, pin.id, pin, number)}
                    onClick={() => {
                      if (dragged.current) dragged.current = false;
                      else onSelect(pin.id);
                    }}
                  >
                    {number}
                  </button>
                );
              })}
            </>
          )}
          {review ? (
            <>
              {(["tl", "tr", "bl", "br"] as const).map((corner) => (
                <i key={corner} data-fbc-mark={corner} aria-hidden="true" />
              ))}
              <p data-fbc-caption="">
                <ImageIcon aria-hidden="true" />
                {gt`Screenshot ends here`}
                <span>
                  {draft.hideSensitive && draft.hints.fields.length > 0
                    ? gt`${{ width: String(frame.width) }} × ${{ height: String(frame.height) }} · Detected fields covered`
                    : gt`${{ width: String(frame.width) }} × ${{ height: String(frame.height) }}`}
                </span>
              </p>
            </>
          ) : null}
        </div>

        {review ? null : (
          <>
            <span hidden id={helpId}>
              {gt`Arrow keys choose a spot, with Shift for bigger steps. Enter adds a pin there. Escape goes back to live.`}
            </span>
            <span hidden id={pinHelpId}>
              {gt`Enter opens its comment. Arrow keys move it, with Shift for bigger steps. Delete removes it.`}
            </span>
            {tipsHidden ? null : (
              <div data-fbc-hint="">
                {hint === "place" ? (
                  <>
                    <MousePointerClick aria-hidden="true" />
                    <span>{gt`Click anywhere to pin a comment`}</span>
                  </>
                ) : hint === "hidden" ? (
                  <>
                    <MousePointerClick aria-hidden="true" />
                    <span>{gt`Markers are hidden · click to add another`}</span>
                  </>
                ) : (
                  <>
                    <Move aria-hidden="true" />
                    <span>{gt`Drag a pin to move its comment`}</span>
                  </>
                )}
                <i data-fbc-dot="" aria-hidden="true" />
                <kbd aria-hidden="true">Esc</kbd>
                <span>{gt`Back to live`}</span>
                <button
                  type="button"
                  data-fbc-hint-close=""
                  aria-label={gt`Hide tip`}
                  onClick={() => {
                    setTipsHidden(true);
                    plane.current?.focus({ preventScroll: true });
                  }}
                >
                  <X aria-hidden="true" />
                </button>
              </div>
            )}
          </>
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </section>
  );
}
