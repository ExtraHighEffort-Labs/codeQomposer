import { COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowRight, ChevronsLeftRight, ImagePlus, MapPinPlus, Trash2, X } from "lucide-react";
import { useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { randomUUID } from "~/lib/utils";
import { StudioTool } from "./StudioTool";
import { pinComment, type FramePin, type PreviewFrame } from "./previewFrame";

export function frameSize(frame: Pick<PreviewFrame, "width" | "height">): CSSProperties {
  return {
    aspectRatio: `${frame.width} / ${frame.height}`,
    width: `min(100cqw, ${(100 * frame.width) / frame.height}cqh)`,
  };
}

type ComparedFrame = Pick<PreviewFrame, "src" | "width" | "height">;

export function FrameComparison({
  before,
  after,
  labels,
  onUse,
  onPin,
  children,
}: {
  before: ComparedFrame;
  after: ComparedFrame;
  labels?: { readonly before: string; readonly after: string } | undefined;
  onUse?: (() => void) | undefined;
  onPin: (() => void) | undefined;
  children?: React.ReactNode;
}) {
  const gt = useGT();
  const beforeLabel = labels?.before ?? gt`Before`;
  const afterLabel = labels?.after ?? gt`After`;
  const sameSize = before.width === after.width && before.height === after.height;
  const [position, setPosition] = useState(sameSize ? 50 : 0);
  const frame = position === 100 ? before : after;
  const split = position > 0 && position < 100;
  return (
    <>
      <div className="cq-frame-field">
        <div className="cq-still" style={frameSize(frame)}>
          <img
            src={frame.src}
            alt={position === 100 ? beforeLabel : afterLabel}
            draggable={false}
          />
          {sameSize && (
            <>
              {split && (
                <img
                  src={before.src}
                  draggable={false}
                  alt={beforeLabel}
                  style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
                />
              )}
              {split && (
                <div className="cq-wipe-labels" aria-hidden>
                  <span>{beforeLabel}</span>
                  <span>{afterLabel}</span>
                </div>
              )}
              <input
                className="cq-wipe"
                aria-label={gt`Compare frames`}
                aria-valuetext={gt`${{ value: String(position) }}% before`}
                type="range"
                min="0"
                max="100"
                value={position}
                onChange={(event) => setPosition(event.currentTarget.valueAsNumber)}
                onDoubleClick={() => setPosition(50)}
              />
              <span className="cq-wipe-line" style={{ left: `${position}%` }} aria-hidden>
                <span>
                  <ChevronsLeftRight />
                </span>
              </span>
            </>
          )}
        </div>
      </div>
      <div className="cq-studio-below">
        {!sameSize && (
          <p role="status">{gt`Different frame sizes. Switch between views to compare.`}</p>
        )}
        <div className="cq-studio-dock">
          <div className="cq-studio-segment" role="group" aria-label={gt`Compare frames`}>
            <button type="button" aria-pressed={position === 100} onClick={() => setPosition(100)}>
              {beforeLabel}
            </button>
            {sameSize && (
              <button type="button" aria-pressed={split} onClick={() => setPosition(50)}>
                {gt`Split`}
              </button>
            )}
            <button type="button" aria-pressed={position === 0} onClick={() => setPosition(0)}>
              {afterLabel}
            </button>
          </div>
          {onPin && (
            <StudioTool className="cq-studio-ink" onClick={onPin} label={gt`Pin on after`}>
              <MapPinPlus />
              <span>{gt`Pin on after`}</span>
            </StudioTool>
          )}
          {onUse && (
            <StudioTool onClick={onUse} hint={gt`Use after as new baseline`} label={gt`Keep after`}>
              <ImagePlus />
              <span>{gt`Keep after`}</span>
            </StudioTool>
          )}
          {children}
        </div>
      </div>
    </>
  );
}

export interface PinnedFrame {
  readonly frame: PreviewFrame;
  readonly pins: readonly FramePin[];
  readonly seed: string;
}

const bound = (value: number) => Math.min(1, Math.max(0, value));

function FramePinMarker({
  x,
  y,
  note,
  label,
  active,
  disabled,
  plane,
  onSelect,
  onMove,
  onActivate,
  children,
}: {
  x: number;
  y: number;
  note: string;
  label: string;
  active: boolean;
  disabled: boolean;
  plane: RefObject<HTMLElement | null>;
  onSelect: () => void;
  onMove: (x: number, y: number) => void;
  onActivate: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    frame: DOMRect;
    from: { x: number; y: number };
    moved: boolean;
  } | null>(null);
  return (
    <button
      type="button"
      disabled={disabled}
      className="cq-frame-pin"
      data-left={x > 0.5}
      data-below={y < 0.35}
      aria-pressed={active}
      aria-label={label}
      aria-description={note || gt`Use arrow keys to move this pin.`}
      style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
      onPointerDown={(event) => {
        if (disabled || drag.current || !event.isPrimary || event.button !== 0) return;
        const box = plane.current?.getBoundingClientRect();
        if (!box?.width || !box.height) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          frame: box,
          from: { x, y },
          moved: false,
        };
        onSelect();
      }}
      onPointerMove={(event) => {
        const origin = drag.current;
        if (disabled || !origin || origin.pointerId !== event.pointerId) return;
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        if (!origin.moved && Math.hypot(dx, dy) < 3) return;
        origin.moved = true;
        onMove(
          bound(origin.from.x + dx / origin.frame.width),
          bound(origin.from.y + dy / origin.frame.height),
        );
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
      }}
      onClick={() => {
        onSelect();
        onActivate();
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 0.05 : 0.01;
        const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
        const dy = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
        if (!dx && !dy) return;
        event.preventDefault();
        event.stopPropagation();
        onSelect();
        onMove(bound(x + dx), bound(y + dy));
      }}
    >
      <span>
        <b>{children}</b>
        {active && note.trim() && <span>{note}</span>}
      </span>
    </button>
  );
}

export function FrameNotes({
  review,
  toReferences,
  onEdit,
  onAdd,
  onDiscard,
  busy,
}: {
  review: PinnedFrame;
  toReferences: boolean;
  onEdit: (pins: readonly FramePin[]) => void;
  onAdd: () => void;
  onDiscard: () => void;
  busy: boolean;
}) {
  const gt = useGT();
  const { frame, pins, seed } = review;
  const [selected, select] = useState(pins.at(-1)?.id);
  const active = pins.find((pin) => pin.id === selected) ?? pins.at(-1);
  const input = useRef<HTMLTextAreaElement>(null);
  const target = useRef<HTMLButtonElement>(null);

  function place(x: number, y: number) {
    const blank = pins.find((pin) => !pin.note.trim());
    const pin = {
      id: blank?.id ?? randomUUID(),
      x: bound(x),
      y: bound(y),
      note: pins.length ? "" : seed,
    };
    onEdit(blank ? pins.map((entry) => (entry === blank ? pin : entry)) : [...pins, pin]);
    select(pin.id);
    queueMicrotask(() => input.current?.focus({ preventScroll: true }));
  }
  function edit(next: FramePin) {
    onEdit(pins.map((pin) => (pin.id === next.id ? next : pin)));
  }
  const tooLong = pinComment(pins).length > COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS;
  const ready = pins.length > 0 && !tooLong && pins.every((pin) => pin.note.trim());
  const placeLabel = gt`Choose a spot on the frame`;
  const referenceLabel = toReferences ? gt`Add to references` : null;
  return (
    <>
      <div className="cq-frame-field">
        <div className="cq-still" style={frameSize(frame)}>
          <img src={frame.src} alt="" draggable={false} />
          <button
            className="cq-pin-plane"
            type="button"
            ref={target}
            aria-label={placeLabel}
            disabled={busy}
            onClick={(event) => {
              if (event.detail === 0) {
                place(0.5, 0.5);
                return;
              }
              const box = event.currentTarget.getBoundingClientRect();
              place((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
            }}
          />
          {pins.map((pin, index) => (
            <FramePinMarker
              key={pin.id}
              x={pin.x}
              y={pin.y}
              note={pin.note}
              label={gt`Pin ${{ number: String(index + 1) }}`}
              active={pin === active}
              disabled={busy}
              plane={target}
              onSelect={() => select(pin.id)}
              onMove={(x, y) => edit({ ...pin, x, y })}
              onActivate={() => input.current?.focus({ preventScroll: true })}
            >
              {index + 1}
            </FramePinMarker>
          ))}
        </div>
      </div>
      <div className="cq-studio-below">
        {tooLong && <p role="alert">{gt`Shorten your notes to add this frame.`}</p>}
        <div className="cq-studio-dock cq-note-dock">
          <StudioTool label={gt`Discard frame`} onClick={onDiscard} disabled={busy}>
            <X />
          </StudioTool>
          {active ? (
            <>
              <b>{pins.indexOf(active) + 1}</b>
              <textarea
                ref={input}
                rows={1}
                aria-label={gt`Feedback`}
                placeholder={gt`What should change here?`}
                disabled={busy}
                value={active.note}
                onChange={(event) => edit({ ...active, note: event.currentTarget.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && !event.shiftKey) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (ready && (event.ctrlKey || event.metaKey)) onAdd();
                    else target.current?.focus({ preventScroll: true });
                  }
                }}
              />
              <StudioTool
                disabled={busy}
                label={gt`Remove pin`}
                onClick={() => {
                  onEdit(pins.filter((pin) => pin.id !== active.id));
                  target.current?.focus({ preventScroll: true });
                }}
              >
                <Trash2 />
              </StudioTool>
              <StudioTool
                className="cq-studio-ink"
                disabled={!ready || busy}
                label={referenceLabel ?? gt`Add frame to chat`}
                onClick={onAdd}
              >
                <span>{referenceLabel ?? gt`Add to chat`}</span>
                <ArrowRight />
              </StudioTool>
            </>
          ) : (
            <span className="cq-pin-hint">
              <MapPinPlus />
              <span>{seed || placeLabel}</span>
            </span>
          )}
        </div>
      </div>
    </>
  );
}
