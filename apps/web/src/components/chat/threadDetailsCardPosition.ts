import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { THREAD_DETAILS_CARD_GAP } from "./threadDetailsCardLayout";

const SNAP_DISTANCE = 24;
const STORAGE_KEY = "t3code:thread-details:card-position";

// The distance from the nearer side, so a card left at the right edge stays there in a wider window.
const StoredPosition = Schema.NullOr(
  Schema.Struct({
    side: Schema.Literals(["left", "right"]),
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.optionalKey(Schema.Finite),
    height: Schema.optionalKey(Schema.Finite),
  }),
);
export type ThreadDetailsCardPosition = NonNullable<typeof StoredPosition.Type>;

interface Point {
  readonly left: number;
  readonly top: number;
}
interface Size {
  readonly width: number;
  readonly height: number;
}
/** The visible workspace in window coordinates. */
interface CardViewport {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export const CARD_EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;
export type CardEdge = (typeof CARD_EDGES)[number];
export const MIN_CARD_WIDTH = 272;
export const MIN_CARD_HEIGHT = 144;

function resizeAxis(
  origin: number,
  length: number,
  delta: number,
  leading: boolean,
  trailing: boolean,
  min: number,
  max: number,
  minimum: number,
) {
  const anchor = Math.round(leading ? origin + length : origin);
  const fixed = Math.min(max, Math.max(min, anchor));
  const requested = Math.round(length + (leading ? -delta : trailing ? delta : 0));
  const available = leading ? fixed - min : max - fixed;
  const size = Math.min(available, Math.max(minimum, requested));
  return [leading ? fixed - size : fixed, size] as const;
}

export function resizeCard(
  start: Point & Size,
  edge: CardEdge,
  dx: number,
  dy: number,
  bounds: CardViewport,
) {
  const [left, width] = resizeAxis(
    start.left,
    start.width,
    dx,
    edge.includes("w"),
    edge.includes("e"),
    bounds.left,
    bounds.right,
    MIN_CARD_WIDTH,
  );
  const [top, height] = resizeAxis(
    start.top,
    start.height,
    dy,
    edge.includes("n"),
    edge.includes("s"),
    bounds.top,
    bounds.bottom,
    MIN_CARD_HEIGHT,
  );
  return { left, top, width, height };
}

// Each window keeps its own place; storage only hands the last one to a window that has none yet.
const places = new WeakMap<Window, ThreadDetailsCardPosition | null>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

function placeIn(view: Window) {
  let place = places.get(view);
  if (place === undefined) {
    place = readLocalStorageValue(STORAGE_KEY, null, StoredPosition);
    places.set(view, place);
  }
  return place;
}

/** Where the user left the card in this window; null while it is in its normal place. */
export function useThreadDetailsCardPosition(view: Window) {
  const getSnapshot = () => placeIn(view);
  const position = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const setPosition = (next: ThreadDetailsCardPosition | null) => {
    places.set(view, next);
    writeLocalStorageValue(STORAGE_KEY, next, null, StoredPosition);
    for (const listener of listeners) listener();
  };
  return [position, setPosition] as const;
}

export function clampCardPoint(point: Point, card: Size, viewport: CardViewport): Point {
  return {
    left: Math.round(Math.max(viewport.left, Math.min(point.left, viewport.right - card.width))),
    top: Math.round(Math.max(viewport.top, Math.min(point.top, viewport.bottom - card.height))),
  };
}

export function resolveCardPoint(
  position: ThreadDetailsCardPosition,
  card: Size,
  viewport: CardViewport,
) {
  const left =
    position.side === "left"
      ? viewport.left + position.x
      : viewport.right - card.width - position.x;
  return clampCardPoint({ left, top: position.y }, card, viewport);
}

export function toCardPosition(
  point: Point,
  card: Size,
  viewport: CardViewport,
): ThreadDetailsCardPosition {
  const side =
    point.left + card.width / 2 <= (viewport.left + viewport.right) / 2 ? "left" : "right";
  return {
    side,
    x: side === "left" ? point.left - viewport.left : viewport.right - card.width - point.left,
    y: point.top,
  };
}

/** A card released near an edge settles beside it. */
export function snapCardPoint(point: Point, card: Size, viewport: CardViewport) {
  const snap = (value: number, start: number, end: number) =>
    value - start <= SNAP_DISTANCE
      ? start + THREAD_DETAILS_CARD_GAP
      : end - value <= SNAP_DISTANCE
        ? end - THREAD_DETAILS_CARD_GAP
        : value;
  return clampCardPoint(
    {
      left: snap(point.left, viewport.left, viewport.right - card.width),
      top: snap(point.top, viewport.top, viewport.bottom - card.height),
    },
    card,
    viewport,
  );
}
