import { useGT } from "gt-react";
import {
  Globe,
  Image as ImageIcon,
  MessageSquarePlus,
  MousePointerClick,
  PencilRuler,
  Snowflake,
  SquareDashedMousePointer,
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
  elementTitle,
  keyedBounds,
  nudge,
  spotOn,
  visiblePins,
  type CanvasSpot,
} from "./FeedbackCanvas.logic";
import { designName } from "./designName";
import {
  areaAround,
  elementAt,
  holds,
  moveArea,
  nudgeArea,
  rectBetween,
  sameRect,
} from "./feedbackAreas";
import { FEEDBACK_LIMITS } from "./feedbackStorage.logic";
import {
  sharedPins,
  type FeedbackDraft,
  type FeedbackElement,
  type FeedbackPin,
  type FeedbackRect,
} from "./feedbackTypes";
import { pinStyle } from "./pinColors";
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

/** A box being drawn, or the area of one pin being moved or resized. */
interface AreaDrag {
  readonly pointerId: number;
  readonly target: HTMLElement;
  readonly box: DOMRect;
  readonly id: string | null;
  readonly x: number;
  readonly y: number;
  readonly from: { readonly corner: CanvasSpot } | { readonly area: FeedbackRect };
  moved: boolean;
}

function draggedArea(drag: AreaDrag, clientX: number, clientY: number): FeedbackRect | null {
  const { box, from } = drag;
  if ("area" in from)
    return moveArea(
      from.area,
      from.area.x + (clientX - drag.x) / box.width,
      from.area.y + (clientY - drag.y) / box.height,
    );
  const spot = spotOn(box, clientX, clientY);
  return spot && rectBetween(from.corner, spot);
}

/** The corners that resize an area, each with the corner that stays put. The number has the other. */
const GRIPS = [
  { corner: "tr", keeps: ({ x, y, height }: FeedbackRect) => ({ x, y: y + height }) },
  { corner: "bl", keeps: ({ x, y, width }: FeedbackRect) => ({ x: x + width, y }) },
  { corner: "br", keeps: ({ x, y }: FeedbackRect) => ({ x, y }) },
] as const;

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
 * The frozen Preview picture where feedback pins and areas are placed, moved and reviewed. It fills its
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
  onPlaceArea,
  onMove,
  onArea,
  onUndo,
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
  onPlaceArea: (area: FeedbackRect) => void;
  onMove: (id: string, x: number, y: number) => void;
  onArea: (id: string, area: FeedbackRect) => void;
  onUndo: () => void;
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
  const areaDrag = useRef<AreaDrag | null>(null);
  const drew = useRef(false);
  const [sketch, setSketch] = useState<{ id: string | null; area: FeedbackRect } | null>(null);
  const [hover, setHover] = useState<CanvasSpot | null>(null);
  const [cursor, setCursor] = useState<CanvasSpot | null>(null);
  const [tipsHidden, setTipsHidden] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const { frame, hints, pins } = draft;
  const ratio = frame.width > 0 && frame.height > 0 ? frame.width / frame.height : 1.6;
  const time = formatShortTimestamp(draft.capturedAt, timestampFormat);
  const { design } = draft;
  const version = design
    ? designName(gt, design)
    : draft.versionNumber === null
      ? null
      : `V${draft.versionNumber}`;
  const shown = visiblePins(pins, showPins, selected);
  const hiddenCount = pins.length - visiblePins(pins, showPins, null).length;
  const hint = canvasHint(pins.length, hiddenCount);
  const count = String(review ? sharedPins(pins).length : pins.length);
  const selectedPin = pins.find((pin) => pin.id === selected) ?? null;
  const bounds = review ? [] : keyedBounds(hints.elements);
  const probe = dragSpot?.spot ?? hover ?? cursor;
  const target = review || sketch ? null : probe ? elementAt(hints.elements, probe) : null;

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

  function startArea(
    event: PointerEvent<HTMLElement>,
    id: string | null,
    from: AreaDrag["from"] | null,
  ) {
    drew.current = false;
    if (areaDrag.current || !event.isPrimary || event.button !== 0 || !from) return;
    const box = plane.current?.getBoundingClientRect();
    if (!box?.width || !box.height) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    areaDrag.current = {
      pointerId: event.pointerId,
      target: event.currentTarget,
      box,
      id,
      x: event.clientX,
      y: event.clientY,
      from,
      moved: false,
    };
  }

  function onAreaMove(event: PointerEvent<HTMLElement>) {
    const current = areaDrag.current;
    if (current?.pointerId !== event.pointerId) return false;
    if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 4)
      return true;
    current.moved = true;
    setHover(null);
    const area = draggedArea(current, event.clientX, event.clientY);
    setSketch(area && { id: current.id, area });
    return true;
  }

  function onAreaUp(event: PointerEvent<HTMLElement>) {
    const current = areaDrag.current;
    if (current?.pointerId !== event.pointerId) return;
    areaDrag.current = null;
    setSketch(null);
    const area = current.moved ? draggedArea(current, event.clientX, event.clientY) : null;
    if (!area) return;
    // The click that follows a drag must not add a pin as well.
    drew.current = true;
    if (current.id === null) {
      onPlaceArea(area);
      setAnnouncement(gt`Area ${{ number: String(pins.length + 1) }} added`);
    } else if (!("area" in current.from) || !sameRect(area, current.from.area)) {
      onArea(current.id, area);
    }
  }

  function onAreaLost(event: PointerEvent<HTMLElement>) {
    if (areaDrag.current?.pointerId !== event.pointerId) return;
    areaDrag.current = null;
    setSketch(null);
  }

  function cancelArea() {
    const current = areaDrag.current;
    if (!current) return false;
    areaDrag.current = null;
    drew.current = true;
    setSketch(null);
    if (current.target.hasPointerCapture(current.pointerId))
      current.target.releasePointerCapture(current.pointerId);
    return true;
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
    if (
      !review &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "z"
    ) {
      event.preventDefault();
      event.stopPropagation();
      onUndo();
      return;
    }
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (!cancelArea() && !cancelDrag()) onClose();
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

  function onPinKeyDown(event: KeyboardEvent<HTMLButtonElement>, pin: FeedbackPin, number: number) {
    if (event.ctrlKey || event.metaKey) return;
    const { id } = pin;
    if (event.altKey) {
      if (!event.key.startsWith("Arrow")) return;
      event.preventDefault();
      const area = pin.area
        ? nudgeArea(pin.area, event.key, { coarse: event.shiftKey, resize: true })
        : areaAround(pin);
      if (!area) return;
      onArea(id, area);
      setAnnouncement(
        pin.area
          ? gt`Area ${{ number: String(number) }} resized`
          : gt`Area ${{ number: String(number) }} added`,
      );
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onRemove(id);
      setAnnouncement(gt`Pin ${{ number: String(number) }} removed`);
      focusPlane();
      return;
    }
    const spot = nudge(pin, event.key, event.shiftKey);
    if (!spot) return;
    event.preventDefault();
    onMove(id, spot.x, spot.y);
    setAnnouncement(gt`Pin ${{ number: String(number) }} moved to ${{ where: where(spot) }}`);
  }

  const address = design
    ? gt({ context: "source of the frozen picture, beside its name such as D2" })`Design`
    : frame.url && frame.url !== "about:blank"
      ? frame.url
      : gt`Preview`;
  const backLabel = design ? gt`Back to design` : gt`Back to live`;
  const draggingPin = dragSpot
    ? pins.find((pin) => pin.id === dragSpot.id && !pin.area)
    : undefined;
  const drawing = sketch?.id === null ? sketch.area : null;
  const heldArea = selectedPin?.area ?? null;
  const areaOf = (pin: FeedbackPin) => {
    if (sketch?.id === pin.id) return sketch.area;
    return pin.area && dragSpot?.id === pin.id
      ? moveArea(pin.area, dragSpot.spot.x, dragSpot.spot.y)
      : (pin.area ?? null);
  };

  return (
    <section
      ref={root}
      data-fbc=""
      data-review={review ? "" : undefined}
      aria-label={
        review
          ? gt`Feedback picture`
          : design
            ? gt`Frozen design for feedback`
            : gt`Frozen preview for feedback`
      }
      onKeyDown={onRootKeyDown}
    >
      <div data-fbc-bar="">
        <span data-fbc-address="">
          {design ? <PencilRuler aria-hidden="true" /> : <Globe aria-hidden="true" />}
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
          <span>{backLabel}</span>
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
                alt={
                  design
                    ? gt`Frozen picture of the design, ${{ name: version ?? "" }}`
                    : gt`Frozen preview of ${{ address }}`
                }
                draggable={false}
                decoding="async"
              />
              <button
                ref={plane}
                type="button"
                data-fbc-plane=""
                data-over-area={
                  !drawing && heldArea && hover && holds(heldArea, hover) ? "" : undefined
                }
                aria-label={
                  design ? gt`Add a pin to the frozen design` : gt`Add a pin to the frozen preview`
                }
                aria-describedby={helpId}
                onPointerDown={(event) => {
                  const spot = spotOn(
                    event.currentTarget.getBoundingClientRect(),
                    event.clientX,
                    event.clientY,
                  );
                  if (selectedPin?.area && spot && holds(selectedPin.area, spot))
                    startArea(event, selectedPin.id, { area: selectedPin.area });
                  else
                    startArea(
                      event,
                      null,
                      spot && pins.length < FEEDBACK_LIMITS.pins ? { corner: spot } : null,
                    );
                }}
                onPointerUp={onAreaUp}
                onLostPointerCapture={onAreaLost}
                onPointerMove={(event) => {
                  if (onAreaMove(event)) return;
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
                  if (drew.current && event.detail !== 0) {
                    drew.current = false;
                    return;
                  }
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
              {selectedPin?.element && !selectedPin.area && selectedPin.element !== target ? (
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
              {shown.map(({ pin, number }) => {
                const area = areaOf(pin);
                return area ? (
                  <i
                    key={pin.id}
                    data-fbc-area=""
                    data-selected={pin.id === selected ? "" : undefined}
                    data-hidden={pin.hidden || !showPins ? "" : undefined}
                    aria-hidden="true"
                    style={{ ...rectStyle(area), ...pinStyle(number) }}
                  />
                ) : null;
              })}
              {drawing ? (
                <>
                  <i
                    data-fbc-area=""
                    data-selected=""
                    aria-hidden="true"
                    style={{ ...rectStyle(drawing), ...pinStyle(pins.length + 1) }}
                  />
                  <i
                    data-fbc-next=""
                    aria-hidden="true"
                    style={{ ...spotStyle(drawing), ...pinStyle(pins.length + 1) }}
                  >
                    {pins.length + 1}
                  </i>
                </>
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
                const area = areaOf(pin);
                const spot = area ?? (dragSpot?.id === pin.id ? dragSpot.spot : pin);
                const note = pin.note.trim();
                return (
                  <button
                    key={pin.id}
                    type="button"
                    data-feedback-pin={pin.id}
                    data-selected={pin.id === selected ? "" : undefined}
                    data-hidden={pin.hidden || !showPins ? "" : undefined}
                    data-on-area={area ? "" : undefined}
                    data-dragging={dragSpot?.id === pin.id ? "" : undefined}
                    aria-label={
                      area
                        ? note
                          ? gt`Pin ${{ number: String(number) }}, with an area: ${{ note }}`
                          : gt`Pin ${{ number: String(number) }}, with an area, no comment yet`
                        : note
                          ? gt`Pin ${{ number: String(number) }}: ${{ note }}`
                          : gt`Pin ${{ number: String(number) }}, no comment yet`
                    }
                    aria-describedby={pinHelpId}
                    style={{ ...spotStyle(spot), ...pinStyle(number) }}
                    onPointerDown={(event) => onPinPointerDown(event, pin.id, pin)}
                    onPointerMove={onPinPointerMove}
                    onLostPointerCapture={(event) => onPinLostCapture(event, number)}
                    onKeyDown={(event) => onPinKeyDown(event, pin, number)}
                    onClick={() => {
                      if (dragged.current) dragged.current = false;
                      else onSelect(pin.id);
                    }}
                  >
                    {number}
                  </button>
                );
              })}
              {selectedPin?.area && !drawing && !dragSpot
                ? GRIPS.map(({ corner, keeps }) => {
                    const area = areaOf(selectedPin) ?? selectedPin.area!;
                    return (
                      <i
                        key={corner}
                        data-fbc-grip={corner}
                        aria-hidden="true"
                        style={{
                          ...spotStyle({
                            x: corner === "bl" ? area.x : area.x + area.width,
                            y: corner === "tr" ? area.y : area.y + area.height,
                          }),
                          ...pinStyle(pins.indexOf(selectedPin) + 1),
                        }}
                        onPointerDown={(event) =>
                          startArea(event, selectedPin.id, { corner: keeps(selectedPin.area!) })
                        }
                        onPointerMove={onAreaMove}
                        onPointerUp={onAreaUp}
                        onLostPointerCapture={onAreaLost}
                      />
                    );
                  })
                : null}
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
              {design
                ? gt`Arrow keys choose a spot, with Shift for bigger steps. Enter adds a pin there. Escape goes back to the design.`
                : gt`Arrow keys choose a spot, with Shift for bigger steps. Enter adds a pin there. Escape goes back to live.`}
            </span>
            <span hidden id={pinHelpId}>
              {gt`Enter opens its comment. Arrow keys move it, with Shift for bigger steps. Alt with arrow keys marks an area or resizes it. Delete removes it.`}
            </span>
            {tipsHidden ? null : (
              <div data-fbc-hint="">
                {hint === "place" ? (
                  <>
                    <SquareDashedMousePointer aria-hidden="true" />
                    <span>{gt`Drag to mark an area, or click to pin a spot`}</span>
                  </>
                ) : hint === "hidden" ? (
                  <>
                    <MousePointerClick aria-hidden="true" />
                    <span>{gt`Markers are hidden · drag or click to add another`}</span>
                  </>
                ) : (
                  <>
                    <SquareDashedMousePointer aria-hidden="true" />
                    <span>{gt`Drag to mark another area, or click to pin a spot`}</span>
                  </>
                )}
                <i data-fbc-dot="" aria-hidden="true" />
                <kbd aria-hidden="true">Esc</kbd>
                <span>{backLabel}</span>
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
