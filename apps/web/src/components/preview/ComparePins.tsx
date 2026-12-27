import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { fitImageAttachmentSize } from "@t3tools/client-runtime/image-attachment-size";
import {
  AuthOrchestrationOperateScope,
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  type DesignPinSource,
  type PreviewVersion,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT, mSource, msg, plural, part } from "gt-react";
import {
  CornerDownLeft,
  MapPinPlus,
  MessageSquarePlus,
  SendHorizontal,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  Fragment,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createStore, useStore } from "zustand";

import { interfaceFontSizeAtom, interfaceScale } from "~/appearanceFonts";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { observeResize } from "~/lib/observeResize";
import { randomUUID } from "~/lib/utils";
import { readThreadPreviewState } from "~/previewStateStore";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { Spinner } from "../ui/spinner";
import {
  beginSending,
  clearPins,
  EMPTY_PIN_DRAFT,
  finishSending,
  keepPinDraft,
  latestPinDraft,
  movePin,
  nudgedSpot,
  openPin,
  pinDraftKey,
  pinPageLabel,
  pinPlacement,
  pinReadiness,
  pinRegion,
  placePin,
  removePin,
  restorePins,
  spotIn,
  writeNote,
  type ComparePin,
  type PinDraft,
  type PinDraftEntry,
  type PinOutcome,
  type PinRegion,
  type PinSpot,
} from "./ComparePins.logic";
import type { CompareFeedback, CompareImage } from "./compareTypes";
import {
  captureFrame,
  prepareFrameAnnotation,
  type FramePage,
  type FramePin,
  type PreviewFrame,
} from "./previewFrame";
import { useVersionNames } from "./versionNames";
import "./ComparePins.css";

type DraftTarget = Omit<PinDraftEntry, "draft">;
type ChangeDraft = (change: (draft: PinDraft) => PinDraft) => void;
type Translate = ReturnType<typeof useGT>;
type Placement = ReturnType<typeof pinPlacement>;

// In memory only, so closing the comparison or switching pictures keeps unsent notes.
const pinDrafts = createStore<{ readonly entries: ReadonlyMap<string, PinDraftEntry> }>()(() => ({
  entries: new Map(),
}));

const readDraft = (key: string) => pinDrafts.getState().entries.get(key)?.draft ?? EMPTY_PIN_DRAFT;

function changeDraft(key: string, target: DraftTarget, change: (draft: PinDraft) => PinDraft) {
  pinDrafts.setState((state) => {
    const current = state.entries.get(key)?.draft ?? EMPTY_PIN_DRAFT;
    const draft = change(current);
    return draft === current
      ? state
      : { entries: keepPinDraft(state.entries, key, { ...target, draft }) };
  });
}

/** Draws the notes on the capture at its own pixel size, fitted within the attachment edge. */
async function annotate(
  page: FramePage,
  src: string,
  pins: readonly FramePin[],
  versionId: string,
) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) return null;
  let frame: PreviewFrame | null = { ...page, src, width, height };
  if (fitImageAttachmentSize({ width, height })) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0);
    frame = await captureFrame(page, canvas);
  }
  return frame && prepareFrameAnnotation(frame, pins, versionId);
}

async function sendPins({
  threadRef,
  version,
  image,
  key,
  target,
  design,
  onSend,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  image: CompareImage;
  design: DesignPinSource | undefined;
  key: string;
  target: DraftTarget;
  onSend: (payload: CompareFeedback) => Promise<boolean>;
}) {
  const permitted = () =>
    readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const before = readDraft(key);
  if (!permitted()) return;
  changeDraft(key, target, beginSending);
  const draft = readDraft(key);
  if (draft === before || draft.status !== "sending") return;
  const page: FramePage = {
    runtimeTabId: previewRuntimeTabId(
      threadRef,
      readThreadPreviewState(threadRef).serverEpoch,
      version.tabId,
    ),
    url: pinPageLabel(version),
    title: design ? comparedPage(version, design) : null,
  };
  const payload = await annotate(page, image.src, draft.pins, version.id).catch(() => null);
  let outcome: PinOutcome = payload ? "unsent" : "unprepared";
  if (payload && permitted()) {
    outcome = (await onSend(payload).catch(() => false)) ? "sent" : "unsent";
  }
  changeDraft(key, target, (current) => finishSending(current, outcome));
}

/** Tells the agent, in English, which design the live page is measured against. */
const comparedPage = (version: PreviewVersion, design: DesignPinSource) =>
  mSource(
    msg`${{ page: pinPageLabel(version) }}, compared with its design reference D${{ number: String(design.number) }}`,
  );

function regionName(gt: Translate, region: PinRegion) {
  switch (region) {
    case "top-left":
      return gt`Top left`;
    case "top":
      return gt`Top`;
    case "top-right":
      return gt`Top right`;
    case "left":
      return gt`Left`;
    case "center":
      return gt`Center`;
    case "right":
      return gt`Right`;
    case "bottom-left":
      return gt`Bottom left`;
    case "bottom":
      return gt`Bottom`;
    case "bottom-right":
      return gt`Bottom right`;
  }
}

function spotStyle(spot: PinSpot) {
  return { "--cpin-x": spot.x, "--cpin-y": spot.y } as CSSProperties;
}

function placementData({ side, block, leanLeft }: Placement) {
  return { "data-side": side, "data-block": block, "data-lean": leanLeft ? "" : undefined };
}

/**
 * Numbered notes pinned on the exact After capture, sent through `onSend` as one annotated
 * picture. Drafts belong to that capture, so switching mode, pair or size and coming back finds
 * them again. `canvas` fills its nearest positioned ancestor; `aside` sits in the filmstrip.
 */
export function useComparePins({
  threadRef,
  version,
  image,
  active,
  agentLabel,
  design,
  onSend,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  image: CompareImage | null;
  active: boolean;
  /** Null adds the notes to the chat's draft instead of sending them. */
  agentLabel: string | null;
  /** The design on the other side. The notes are still about the page. */
  design: DesignPinSource | undefined;
  onSend: (payload: CompareFeedback) => Promise<boolean>;
}): { canvas: ReactNode; aside: ReactNode; count: number } {
  const permitted = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const scope = scopedThreadKey(threadRef);
  const key = image ? pinDraftKey(scope, version.id, image.id) : null;
  const draft = useStore(
    pinDrafts,
    (state) =>
      (key === null
        ? latestPinDraft(state.entries, scope, version.id)
        : state.entries.get(key)?.draft) ?? EMPTY_PIN_DRAFT,
  );
  const count = draft.pins.length;
  if (!active || !image || key === null) return { canvas: null, aside: null, count };
  const target: DraftTarget = { scope, versionId: version.id, captureId: image.id };
  const change: ChangeDraft = (update) => changeDraft(key, target, update);
  return {
    canvas: (
      <PinCanvas
        key={key}
        version={version}
        image={image}
        draft={draft}
        permitted={permitted}
        onChange={change}
      />
    ),
    aside: (
      <PinAside
        version={version}
        draft={draft}
        permitted={permitted}
        agentLabel={agentLabel}
        onChange={change}
        onSend={() => void sendPins({ threadRef, version, image, design, key, target, onSend })}
      />
    ),
    count,
  };
}

function PinCanvas({
  version,
  image,
  draft,
  permitted,
  onChange,
}: {
  version: PreviewVersion;
  image: CompareImage;
  draft: PinDraft;
  permitted: boolean;
  onChange: ChangeDraft;
}) {
  const gt = useGT();
  const hintId = useId();
  const helpId = useId();
  const noteId = useId();
  const root = useRef<HTMLDivElement>(null);
  const stillRef = useRef<HTMLDivElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const [stillSize, setStillSize] = useState({ width: image.width, height: image.height });
  const scale = interfaceScale(useAtomValue(interfaceFontSizeAtom));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pins flip by the picture's laid-out size, which only the DOM knows
  useLayoutEffect(() => {
    const still = stillRef.current;
    if (!still) return;
    const measure = () => {
      const { offsetWidth: width, offsetHeight: height } = still;
      if (!width || !height) return;
      setStillSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    measure();
    return observeResize(still, measure);
  }, []);
  const room = { width: stillSize.width / scale, height: stillSize.height / scale };
  const placement = (pin: ComparePin) => pinPlacement(pin, room);
  const editable = permitted && draft.status !== "sending";
  const names = useVersionNames();
  const named = names.special(version) ? names.name(version) : null;
  const number = String(version.version);
  const ratio = image.width > 0 && image.height > 0 ? image.width / image.height : 1.6;
  const page = pinPageLabel(version);
  const open = draft.pins.find((pin) => pin.id === draft.openId) ?? null;
  const pinName = (pin: ComparePin, index: number) =>
    gt`Note ${{ number: String(index + 1) }}, ${{ region: regionName(gt, pinRegion(pin)) }}`;
  const heading = (pin: ComparePin, index: number) =>
    `${index + 1} · ${regionName(gt, pinRegion(pin))}`;

  function focus(selector: string) {
    // Runs after React commits the change that adds or reveals the target.
    queueMicrotask(() =>
      root.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }),
    );
  }
  const pinSelector = (id: string) => `[data-cpin-pin="${CSS.escape(id)}"]`;
  function close(id: string) {
    const kept = draft.pins.find((pin) => pin.id === id)?.note.trim();
    onChange((current) => openPin(current, null));
    focus(kept ? pinSelector(id) : "[data-cpin-plane]");
  }
  function place(spot: PinSpot) {
    if (!editable) return;
    onChange((current) => placePin(current, spot, randomUUID(), new Date().toISOString()));
    focus("[data-cpin-field]");
  }
  function openNote(id: string) {
    if (!editable) return;
    onChange((current) => openPin(current, id));
    focus("[data-cpin-field]");
  }
  function remove(id: string) {
    if (!editable) return;
    onChange((current) => removePin(current, id));
    focus("[data-cpin-plane]");
  }

  return (
    <div
      ref={root}
      data-cpin-canvas=""
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || !open) return;
        // The dialog closes on an Escape left alone; an open note closes first.
        event.preventDefault();
        event.stopPropagation();
        close(open.id);
      }}
    >
      <div ref={stillRef} data-cpin-still="" style={{ "--cpin-ratio": ratio } as CSSProperties}>
        <img
          data-cpin-image=""
          src={image.src}
          alt={
            named === null
              ? gt`After: Version ${{ number }} of ${{ page }}`
              : gt`After: ${{ version: named }}, ${{ page }}`
          }
          draggable={false}
          decoding="async"
        />
        <button
          type="button"
          data-cpin-plane=""
          aria-label={
            named === null
              ? gt`Pin a note on Version ${{ number }}`
              : gt`Pin a note on ${{ version: named }}`
          }
          aria-describedby={hintId}
          disabled={!editable}
          onClick={(event) => {
            const spot =
              event.detail === 0
                ? { x: 0.5, y: 0.5 }
                : spotIn(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
            if (spot) place(spot);
          }}
        />
        <p data-cpin-hint="" id={hintId}>
          <MapPinPlus aria-hidden="true" />
          <b>{permitted ? gt`Pinning on After` : gt`Notes on After`}</b>
          <span>
            {permitted
              ? gt`${{ version: named ?? gt`Version ${{ number }}` }} · click to add a note`
              : gt`${{ version: named ?? gt`Version ${{ number }}` }} · view only`}
          </span>
        </p>
        <span hidden id={helpId}>
          {gt`Arrow keys move the pin, with Shift for bigger steps. Delete removes it.`}
        </span>
        {open && <i data-cpin-target="" aria-hidden="true" style={spotStyle(open)} />}
        {draft.pins.map((pin, index) =>
          pin === open ? null : (
            <NoteCard
              key={pin.id}
              pin={pin}
              placement={placement(pin)}
              textId={`${noteId}-${index}`}
              heading={heading(pin, index)}
              onOpen={() => openNote(pin.id)}
            />
          ),
        )}
        {draft.pins.map((pin, index) => (
          <Fragment key={pin.id}>
            <PinMarker
              pin={pin}
              placement={placement(pin)}
              number={index + 1}
              label={pinName(pin, index)}
              describedBy={pin === open ? helpId : `${noteId}-${index} ${helpId}`}
              open={pin === open}
              editable={editable}
              onMove={(spot) => onChange((current) => movePin(current, pin.id, spot))}
              onMoved={(spot) => setAnnouncement(pinName({ ...pin, ...spot }, index))}
              onOpen={() => openNote(pin.id)}
              onRemove={() => remove(pin.id)}
            />
            {pin === open && (
              <NoteEditor
                pin={pin}
                placement={placement(pin)}
                number={index + 1}
                heading={heading(pin, index)}
                editable={editable}
                onWrite={(note) => onChange((current) => writeNote(current, pin.id, note))}
                onDone={() => close(pin.id)}
                onRemove={() => remove(pin.id)}
              />
            )}
          </Fragment>
        ))}
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

function PinMarker({
  pin,
  placement,
  number,
  label,
  describedBy,
  open,
  editable,
  onMove,
  onMoved,
  onOpen,
  onRemove,
}: {
  pin: ComparePin;
  placement: Placement;
  number: number;
  label: string;
  describedBy: string;
  open: boolean;
  editable: boolean;
  onMove: (spot: PinSpot) => void;
  onMoved: (spot: PinSpot) => void;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    box: DOMRect;
    from: PinSpot;
    spot: PinSpot | null;
  } | null>(null);
  const dragged = useRef(false);
  const [dragging, setDragging] = useState(false);
  return (
    <button
      type="button"
      data-cpin-pin={pin.id}
      data-open={open ? "" : undefined}
      data-lean={placement.leanLeft ? "" : undefined}
      data-hang={placement.hang ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      aria-label={label}
      aria-describedby={describedBy}
      aria-expanded={open}
      // Stays focusable while read-only, so its note can still be read.
      aria-disabled={editable ? undefined : true}
      style={spotStyle(pin)}
      onPointerDown={(event) => {
        dragged.current = false;
        if (!editable || drag.current || !event.isPrimary || event.button !== 0) return;
        const box = event.currentTarget.parentElement?.getBoundingClientRect();
        if (!box?.width || !box.height) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          box,
          from: { x: pin.x, y: pin.y },
          spot: null,
        };
      }}
      onPointerMove={(event) => {
        const origin = drag.current;
        if (!origin || origin.pointerId !== event.pointerId) return;
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        if (!origin.spot && Math.hypot(dx, dy) < 4) return;
        if (!origin.spot) setDragging(true);
        origin.spot = spotIn(
          origin.box,
          origin.box.left + origin.from.x * origin.box.width + dx,
          origin.box.top + origin.from.y * origin.box.height + dy,
        );
        if (origin.spot) onMove(origin.spot);
      }}
      onLostPointerCapture={(event) => {
        const origin = drag.current;
        if (origin?.pointerId !== event.pointerId) return;
        drag.current = null;
        if (!origin.spot) return;
        dragged.current = true;
        setDragging(false);
        onMoved(origin.spot);
      }}
      onClick={() => {
        if (dragged.current) dragged.current = false;
        else onOpen();
      }}
      onKeyDown={(event) => {
        if (!editable || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          onRemove();
          return;
        }
        const spot = nudgedSpot(pin, event.key, event.shiftKey);
        if (!spot) return;
        event.preventDefault();
        event.stopPropagation();
        onMove(spot);
        onMoved(spot);
      }}
    >
      {number}
    </button>
  );
}

function NoteCard({
  pin,
  placement,
  textId,
  heading,
  onOpen,
}: {
  pin: ComparePin;
  placement: Placement;
  textId: string;
  heading: string;
  onOpen: () => void;
}) {
  const gt = useGT();
  const time = useRelativeTimeState(pin.createdAt);
  return (
    // Pointer shortcut only: each pin is the keyboard and screen reader control for its note.
    <div
      data-cpin-note=""
      {...placementData(placement)}
      style={spotStyle(pin)}
      aria-hidden="true"
      onClick={onOpen}
    >
      <small>
        <span>{heading}</span>
        <span>{time.status === "relative" ? gt`You · ${{ time: time.label }}` : gt`You`}</span>
      </small>
      <span data-cpin-note-text="" id={textId}>
        {pin.note}
      </span>
    </div>
  );
}

function NoteEditor({
  pin,
  placement,
  number,
  heading,
  editable,
  onWrite,
  onDone,
  onRemove,
}: {
  pin: ComparePin;
  placement: Placement;
  number: number;
  heading: string;
  editable: boolean;
  onWrite: (note: string) => void;
  onDone: () => void;
  onRemove: () => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const written = pin.note.trim() !== "";
  return (
    <div
      data-cpin-note=""
      data-editing=""
      {...placementData(placement)}
      style={spotStyle(pin)}
      role="group"
      aria-labelledby={headingId}
    >
      <small id={headingId}>
        <span>{heading}</span>
        <span>{gt`Editing`}</span>
      </small>
      <textarea
        data-cpin-field=""
        rows={2}
        aria-label={gt`Note ${{ number: String(number) }}`}
        placeholder={gt`What should change here?`}
        maxLength={COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS}
        disabled={!editable}
        value={pin.note}
        onChange={(event) => onWrite(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          // IME confirmation, including Safari's late keydown after compositionend.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (written) onDone();
        }}
      />
      <div data-cpin-edit-foot="">
        <span aria-hidden="true">
          <kbd>
            <CornerDownLeft />
          </kbd>
          {gt`to save`}
        </span>
        <button
          type="button"
          data-cpin-icon=""
          aria-label={gt`Remove note ${{ number: String(number) }}`}
          disabled={!editable}
          onClick={onRemove}
        >
          <Trash2 aria-hidden="true" />
        </button>
        <button
          type="button"
          data-cpin-button="mint"
          disabled={!editable || !written}
          onClick={onDone}
        >
          {gt`Save note`}
        </button>
      </div>
    </div>
  );
}

function PinAside({
  version,
  draft,
  permitted,
  agentLabel,
  onChange,
  onSend,
}: {
  version: PreviewVersion;
  draft: PinDraft;
  permitted: boolean;
  agentLabel: string | null;
  onChange: ChangeDraft;
  onSend: () => void;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const count = draft.pins.length;
  const { ready, unwritten, tooLong } = pinReadiness(draft.pins);
  const sending = draft.status === "sending";
  const canSend = permitted && ready && !sending;
  const agent = agentLabel;
  // Without an agent label the notes join the chat's draft instead of sending on their own.
  const words =
    agent === null
      ? {
          action: gt`Add to draft`,
          ready: gt`Ready for your draft`,
          busy: gt`Adding to your draft…`,
          done: gt`Added to your draft`,
          failed: gt`Couldn't add to your draft`,
          how: gt`They join your draft as one annotated picture.`,
          went: gt`They're in your draft as one annotated picture.`,
          blocked: gt`Add notes from a session with permission.`,
        }
      : {
          action: gt`Send to ${{ agent }}`,
          ready: gt`Ready for ${{ agent }}`,
          busy: gt`Sending to ${{ agent }}…`,
          done: gt`Sent to ${{ agent }}`,
          failed: gt`Couldn't send to ${{ agent }}`,
          how: gt`They go as one follow-up message.`,
          went: gt`They went as one follow-up message.`,
          blocked: gt`Send notes from a session with permission.`,
        };
  const removed =
    draft.removed &&
    gt`${plural(
      { count: draft.removed.count },
      {
        one: part`Removed ${{ count: draft.removed.count }} note.`,
        other: part`Removed ${{ count: draft.removed.count }} notes.`,
      },
    )}`;
  let title: string;
  let detail: string;
  if (!permitted) {
    title = gt`View only`;
    detail = words.blocked;
  } else if (sending) {
    title = words.busy;
    detail = words.how;
  } else if (draft.status === "unprepared" || draft.status === "unsent") {
    title = draft.status === "unsent" ? words.failed : gt`Couldn't prepare your notes`;
    detail = gt`Your notes are still here. Try again.`;
  } else if (count === 0) {
    title = draft.status === "sent" ? words.done : gt`No notes yet`;
    detail =
      removed ||
      (draft.status === "sent"
        ? words.went
        : names.special(version)
          ? gt`Click ${{ version: names.name(version) }} to pin a note.`
          : gt`Click Version ${{ number: String(version.version) }} to pin a note.`);
  } else if (unwritten >= 0) {
    title = gt`Write note ${{ number: String(unwritten + 1) }}`;
    detail = gt`Every pin needs a note before it can go.`;
  } else if (tooLong) {
    title = gt`Shorten your notes`;
    detail = gt`Together they go over ${{ max: COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS.toLocaleString() }} characters.`;
  } else {
    title = words.ready;
    detail = removed || words.how;
  }
  return (
    <section data-cpin-aside="" aria-label={gt`Notes on After`}>
      <p data-cpin-kicker="">
        <i aria-hidden="true" />
        {count > 0
          ? gt`${plural(
              { count },
              {
                one: part`${{ count }} note on After`,
                other: part`${{ count }} notes on After`,
              },
            )}`
          : gt`Notes on After`}
      </p>
      <div data-cpin-status="" role="status">
        <p data-cpin-title="">{title}</p>
        <p data-cpin-detail="">{detail}</p>
      </div>
      <div data-cpin-actions="">
        <button
          type="button"
          data-cpin-button="mint"
          // Focus stays here through sending and after the notes go.
          aria-disabled={canSend ? undefined : true}
          onClick={() => {
            if (canSend) onSend();
          }}
        >
          {sending ? (
            <Spinner size="sm" aria-hidden="true" />
          ) : agent === null ? (
            <MessageSquarePlus aria-hidden="true" />
          ) : (
            <SendHorizontal aria-hidden="true" />
          )}
          {words.action}
        </button>
        {draft.removed && !sending ? (
          <button type="button" data-cpin-button="ghost" onClick={() => onChange(restorePins)}>
            <Undo2 aria-hidden="true" />
            {gt`Undo`}
          </button>
        ) : (
          <button
            type="button"
            data-cpin-button="ghost"
            disabled={!permitted || count === 0 || sending}
            onClick={() => onChange(clearPins)}
          >
            {gt`Clear`}
          </button>
        )}
      </div>
    </section>
  );
}
