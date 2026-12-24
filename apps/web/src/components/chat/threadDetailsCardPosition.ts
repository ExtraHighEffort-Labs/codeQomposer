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
/** The window, and the strip at its top that native window controls draw over. */
interface CardViewport extends Size {
  readonly top: number;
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
    left: Math.round(Math.max(0, Math.min(point.left, viewport.width - card.width))),
    top: Math.round(Math.max(viewport.top, Math.min(point.top, viewport.height - card.height))),
  };
}

export function resolveCardPoint(
  position: ThreadDetailsCardPosition,
  card: Size,
  viewport: CardViewport,
) {
  const left = position.side === "left" ? position.x : viewport.width - card.width - position.x;
  return clampCardPoint({ left, top: position.y }, card, viewport);
}

export function toCardPosition(
  point: Point,
  card: Size,
  viewport: CardViewport,
): ThreadDetailsCardPosition {
  const side = point.left + card.width / 2 <= viewport.width / 2 ? "left" : "right";
  return {
    side,
    x: side === "left" ? point.left : viewport.width - card.width - point.left,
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
      left: snap(point.left, 0, viewport.width - card.width),
      top: snap(point.top, viewport.top, viewport.height - card.height),
    },
    card,
    viewport,
  );
}
