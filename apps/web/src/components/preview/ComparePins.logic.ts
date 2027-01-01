import { versionPage } from "@t3tools/client-runtime/state/preview-version-selectors";
import {
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  type PreviewVersion,
} from "@t3tools/contracts";
import { pinComment, type FramePin } from "./previewFrame";

/** A spot on a capture, as fractions of its width and height. */
export interface PinSpot {
  readonly x: number;
  readonly y: number;
}

export interface ComparePin extends FramePin {
  readonly createdAt: string;
}

export type PinOutcome = "sent" | "unprepared" | "unsent";

export interface PinDraft {
  readonly pins: readonly ComparePin[];
  /** The pin whose note is open for editing. */
  readonly openId: string | null;
  readonly status: "idle" | "sending" | PinOutcome;
  /** What the last removal took, restorable until the next change. */
  readonly removed: {
    readonly pins: readonly ComparePin[];
    readonly openId: string | null;
    readonly count: number;
  } | null;
}

/** One draft per exact capture, so a pin never lands on a different picture. */
export interface PinDraftEntry {
  readonly scope: string;
  readonly versionId: string;
  readonly captureId: string;
  readonly draft: PinDraft;
}

export const EMPTY_PIN_DRAFT: PinDraft = { pins: [], openId: null, status: "idle", removed: null };
export const PIN_DRAFT_LIMIT = 24;
// Composer context records keep a page address of at most 2,048 characters.
const PAGE_LABEL_MAX = 2_048;

const unit = (value: number) =>
  Number.isFinite(value) ? Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000 : 0.5;
const written = (pin: FramePin) => pin.note.trim() !== "";

export function pinDraftKey(scope: string, versionId: string, captureId: string) {
  return JSON.stringify([scope, versionId, captureId]);
}

/** Reuses an unwritten pin, so a stray click moves it instead of leaving an empty note behind. */
export function placePin(draft: PinDraft, spot: PinSpot, id: string, createdAt: string): PinDraft {
  if (draft.status === "sending") return draft;
  const blank = draft.pins.find((pin) => !written(pin));
  const pin: ComparePin = blank
    ? { ...blank, x: unit(spot.x), y: unit(spot.y) }
    : { id, x: unit(spot.x), y: unit(spot.y), note: "", createdAt };
  return {
    pins: blank ? draft.pins.map((entry) => (entry === blank ? pin : entry)) : [...draft.pins, pin],
    openId: pin.id,
    status: "idle",
    removed: null,
  };
}

/** Opens one note, or none; a pin left without a note is dropped. */
export function openPin(draft: PinDraft, id: string | null): PinDraft {
  if (draft.status === "sending" || draft.openId === id) return draft;
  const pins = draft.pins.filter((pin) => pin.id === id || written(pin));
  return { ...draft, pins, openId: pins.some((pin) => pin.id === id) ? id : null };
}

function changePin(draft: PinDraft, id: string, change: (pin: ComparePin) => ComparePin) {
  if (draft.status === "sending") return draft;
  let changed = false;
  const pins = draft.pins.map((pin) => {
    if (pin.id !== id) return pin;
    const next = change(pin);
    changed ||= next !== pin;
    return next;
  });
  return changed ? { ...draft, pins, status: "idle" as const, removed: null } : draft;
}

export function movePin(draft: PinDraft, id: string, spot: PinSpot): PinDraft {
  const x = unit(spot.x);
  const y = unit(spot.y);
  return changePin(draft, id, (pin) => (pin.x === x && pin.y === y ? pin : { ...pin, x, y }));
}

export function writeNote(draft: PinDraft, id: string, note: string): PinDraft {
  const text = note.slice(0, COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS);
  return changePin(draft, id, (pin) => (pin.note === text ? pin : { ...pin, note: text }));
}

export function removePin(draft: PinDraft, id: string): PinDraft {
  const target = draft.pins.find((pin) => pin.id === id);
  if (draft.status === "sending" || !target) return draft;
  return {
    pins: draft.pins.filter((pin) => pin !== target),
    openId: draft.openId === id ? null : draft.openId,
    status: "idle",
    removed: written(target) ? { pins: draft.pins, openId: draft.openId, count: 1 } : null,
  };
}

export function clearPins(draft: PinDraft): PinDraft {
  if (draft.status === "sending" || draft.pins.length === 0) return draft;
  const count = draft.pins.filter(written).length;
  return {
    pins: [],
    openId: null,
    status: "idle",
    removed: count ? { pins: draft.pins, openId: draft.openId, count } : null,
  };
}

export function restorePins(draft: PinDraft): PinDraft {
  if (draft.status === "sending" || !draft.removed) return draft;
  return { pins: draft.removed.pins, openId: draft.removed.openId, status: "idle", removed: null };
}

/** Whether the notes can go as they are, and if not, the first reason. */
export function pinReadiness(pins: readonly FramePin[]) {
  const unwritten = pins.findIndex((pin) => !written(pin));
  const tooLong = pinComment(pins).length > COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS;
  return { ready: pins.length > 0 && unwritten < 0 && !tooLong, unwritten, tooLong };
}

export function beginSending(draft: PinDraft): PinDraft {
  return draft.status === "sending" || !pinReadiness(draft.pins).ready
    ? draft
    : { ...draft, openId: null, status: "sending", removed: null };
}

export function finishSending(draft: PinDraft, outcome: PinOutcome): PinDraft {
  if (draft.status !== "sending") return draft;
  return outcome === "sent"
    ? { pins: [], openId: null, status: "sent", removed: null }
    : { ...draft, status: outcome };
}

/** Keeps the most recently changed drafts; one that is still sending always stays. */
export function keepPinDraft(
  entries: ReadonlyMap<string, PinDraftEntry>,
  key: string,
  entry: PinDraftEntry,
): ReadonlyMap<string, PinDraftEntry> {
  const next = new Map(entries);
  next.delete(key);
  const { draft } = entry;
  if (draft.pins.length > 0 || draft.removed || draft.status !== "idle") next.set(key, entry);
  for (const [oldKey, old] of next) {
    if (next.size <= PIN_DRAFT_LIMIT) break;
    if (old.draft.status !== "sending") next.delete(oldKey);
  }
  return next;
}

/** The version's most recently changed draft, while its capture is still loading. */
export function latestPinDraft(
  entries: ReadonlyMap<string, PinDraftEntry>,
  scope: string,
  versionId: string,
): PinDraft | null {
  let latest: PinDraft | null = null;
  for (const entry of entries.values()) {
    if (entry.scope === scope && entry.versionId === versionId) latest = entry.draft;
  }
  return latest;
}

export function nudgedSpot(spot: PinSpot, key: string, coarse: boolean): PinSpot | null {
  const step = coarse ? 0.05 : 0.01;
  const dx = key === "ArrowRight" ? step : key === "ArrowLeft" ? -step : 0;
  const dy = key === "ArrowDown" ? step : key === "ArrowUp" ? -step : 0;
  return dx || dy ? { x: unit(spot.x + dx), y: unit(spot.y + dy) } : null;
}

export function spotIn(
  box: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  clientX: number,
  clientY: number,
): PinSpot | null {
  if (!(box.width > 0 && box.height > 0)) return null;
  return { x: unit((clientX - box.left) / box.width), y: unit((clientY - box.top) / box.height) };
}

const REGIONS = [
  "top-left",
  "top",
  "top-right",
  "left",
  "center",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right",
] as const;
export type PinRegion = (typeof REGIONS)[number];

export function pinRegion(spot: PinSpot): PinRegion {
  const third = (value: number) => (value < 1 / 3 ? 0 : value < 2 / 3 ? 1 : 2);
  return REGIONS[third(spot.y) * 3 + third(spot.x)]!;
}

/** The pin's head with its ring, and where a note beside it starts above the spot, in sheet px. */
const PIN_HEAD = 34;
const NOTE_BESIDE_TOP = 43;

/**
 * Which way a pin leans and where its note sits, so both stay on the picture. `still` is the
 * picture's size in the stylesheet's px: a head flips only when it would leave the picture.
 */
export function pinPlacement(spot: PinSpot, still: { width: number; height: number }) {
  const fromTop = spot.y * still.height;
  return {
    side: spot.x > 0.5 ? ("left" as const) : ("right" as const),
    block:
      fromTop < NOTE_BESIDE_TOP
        ? ("under" as const)
        : spot.y > 0.5
          ? ("above" as const)
          : ("below" as const),
    leanLeft: (1 - spot.x) * still.width < PIN_HEAD,
    hang: fromTop < PIN_HEAD,
  };
}

/** The page as a local address without origin secrets: the route schema allows no query. */
export function pinPageLabel(version: Pick<PreviewVersion, "root" | "route" | "port">): string {
  const page = versionPage(version);
  const label = (page.origin ?? "") + page.path;
  return label.length > PAGE_LABEL_MAX ? `${label.slice(0, PAGE_LABEL_MAX - 1)}…` : label;
}
