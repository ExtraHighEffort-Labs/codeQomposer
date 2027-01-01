import {
  filmFrames,
  versionMatches,
} from "@t3tools/client-runtime/state/preview-version-selectors";
import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, Var, plural, part } from "gt-react";
import {
  ArrowLeftRightIcon,
  BookmarkIcon,
  ChevronsDownIcon,
  ChevronsUpIcon,
  GripVerticalIcon,
  ImageOffIcon,
  PenToolIcon,
  RotateCcwIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { announce } from "~/lib/announce";
import { observeIntersection } from "~/lib/observeIntersection";
import { observeResize } from "~/lib/observeResize";
import { useQuietThreadProjection } from "~/state/entities";
import { formatShortTimestamp } from "~/timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  DRAG_THRESHOLD_PX,
  edgeSpeed,
  filmMark,
  filmPair,
  type FilmPair,
  type FilmRole,
  isOpeningPair,
  nearerHandle,
  nearestSlot,
  otherRole,
  placeHandle,
  revealScroll,
  stepHandle,
} from "./CompareFilmstrip.logic";
import { ApproveButton } from "../GitApprove";
import { roveIndex } from "./CompareShell.logic";
import {
  dayHeading,
  historyDays,
  openDayKeys,
  RECENT_VERSIONS,
  type HistoryDay,
} from "./PreviewVersionHistory.logic";
import { type EarlierRequests, useVersionRequests } from "./useVersionRequests";
import { useVersionNames } from "./versionNames";
import { usePreviewVersionImage } from "./usePreviewVersions";
import "./CompareFilmstrip.css";

const ANNOUNCE_SOURCE = "compare-filmstrip";
const RESIZE_THRESHOLD_PX = 24;
const REVEAL_MARGIN_PX = 20;

type FrameState = "before" | "after" | "lift" | "was" | "dim";

interface ShownDrag {
  readonly role: FilmRole;
  readonly from: number;
  readonly over: number;
}

interface LiveDrag {
  readonly role: FilmRole;
  readonly pointerId: number;
  readonly startX: number;
  readonly from: number;
  /** The strip as it was when the drag began, so a list refresh mid-drag can't shift the drop. */
  readonly ids: readonly string[];
  readonly centers: readonly number[];
  readonly handle: HTMLElement;
  readonly reel: HTMLElement;
  readonly scroller: HTMLElement;
  moved: boolean;
  over: number;
  x: number;
  frame: number;
  time: number;
}

interface LiveResize {
  readonly pointerId: number;
  readonly y: number;
  done: boolean;
}

function frameState(
  slot: number,
  shown: FilmPair | null,
  drag: ShownDrag | null,
): { readonly state: FrameState; readonly tint: FilmRole | null } {
  const moving = drag !== null && drag.over !== drag.from;
  if (moving && slot === drag.over) return { state: "lift", tint: drag.role };
  if (shown?.before === slot) return { state: "before", tint: null };
  if (shown?.after === slot) return { state: "after", tint: null };
  if (moving && slot === drag.from) return { state: "was", tint: drag.role };
  return { state: "dim", tint: null };
}

function pointerSlot(drag: LiveDrag): { readonly x: number; readonly over: number } {
  const first = drag.centers[0] ?? 0;
  const last = drag.centers.at(-1) ?? first;
  const x = Math.min(Math.max(drag.x - drag.reel.getBoundingClientRect().left, first), last);
  return { x, over: nearestSlot(x, drag.centers) };
}

/** Keeps the film moving under a handle held near or past its edge, one frame at a time. */
function scrollNearEdge(
  drag: LiveDrag,
  time: number,
  live: RefObject<LiveDrag | null>,
  follow: (drag: LiveDrag) => void,
) {
  drag.frame = 0;
  if (live.current !== drag) return;
  const view = drag.scroller.getBoundingClientRect();
  const speed = edgeSpeed(drag.x, view.left, view.right);
  if (speed === 0) {
    drag.time = 0;
    return;
  }
  drag.scroller.scrollLeft += speed * (drag.time ? Math.min(time - drag.time, 48) : 16);
  drag.time = time;
  follow(drag);
  drag.frame = requestAnimationFrame((next) => scrollNearEdge(drag, next, live, follow));
}

/**
 * The saved versions of one site as a strip of real miniatures, oldest first, with a Before
 * handle and an After handle that pick the pair: drag them, click a version, use the arrow keys
 * on a handle, or press B or A on a version. Older days start folded, and a search looks through
 * every version. Nothing here changes files or versions.
 */
export function CompareFilmstrip({
  threadRef,
  versions,
  before,
  after,
  liveId,
  referenceId,
  onPair,
  onReset,
  onReference,
  onBackToDesign,
  approve,
  aside,
  expanded,
  onExpandedChange,
}: {
  threadRef: ScopedThreadRef;
  versions: readonly PreviewVersion[];
  before: PreviewVersion;
  after: PreviewVersion;
  liveId: string | null;
  referenceId: string | null;
  onPair: (before: PreviewVersion, after: PreviewVersion) => void;
  onReset: () => void;
  onReference: () => void;
  /** Takes the reference control's place while a design is compared: it can't be a site's reference. */
  onBackToDesign: () => void;
  /** Null when no built design can be approved. Starting it leaves the comparison. */
  approve: { readonly onStart: () => void; readonly onReview: (() => void) | null } | null;
  aside?: ReactNode;
  expanded: boolean;
  onExpandedChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [drag, setDrag] = useState<ShownDrag | null>(null);
  const [armed, setArmed] = useState<FilmRole | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [folds, setFolds] = useState<Readonly<Record<string, boolean>>>({});
  const live = useRef<LiveDrag | null>(null);
  const resize = useRef<LiveResize | null>(null);
  const lastMoved = useRef<FilmRole>("after");
  const filmRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const projection = useQuietThreadProjection(threadRef);
  const { promptFor, earlier } = useVersionRequests(threadRef, projection?.projection ?? null);
  const pages = versions.filter((version) => version.source === undefined);
  const days = historyDays(pages, null, null);
  const defaultOpen = openDayKeys(days, []);
  const dayOpen = (key: string) => folds[key] ?? defaultOpen.has(key);
  const searching = query.trim() !== "";
  const listed = searching
    ? pages.filter((version) => versionMatches(version, promptFor(version)?.text ?? null, query))
    : days
        .filter((day) => dayOpen(day.key))
        .flatMap((day) => day.entries.map((entry) => entry.version));
  const listedIds = new Set(listed.map((version) => version.id));
  const film = filmFrames(versions, (version) => listedIds.has(version.id), [
    before.id,
    after.id,
    liveId,
    referenceId,
  ]);
  const newerCount = new Map(versions.map((version, index) => [version.id, index]));
  const pair = filmPair(film, before, after);
  const shown = pair && drag ? placeHandle(pair, drag.role, drag.over) : pair;
  const beforeSlot = pair?.before ?? -1;
  const afterSlot = pair?.after ?? -1;

  const reveal = useEffectEvent(() => {
    const scroller = filmRef.current;
    if (!scroller || live.current || beforeSlot < 0 || afterSlot < 0) return;
    const box = scroller.getBoundingClientRect();
    const span = (slot: number) => {
      const frame = scroller.querySelector(`[data-film="frame"][data-slot="${slot}"]`);
      if (!frame) return null;
      const rect = frame.getBoundingClientRect();
      const start = rect.left - box.left + scroller.scrollLeft - REVEAL_MARGIN_PX;
      return { start, end: start + rect.width + REVEAL_MARGIN_PX * 2 };
    };
    const beforeSpan = span(beforeSlot);
    const afterSpan = span(afterSlot);
    if (!beforeSpan || !afterSpan) return;
    const scroll = revealScroll(
      {
        start: Math.min(beforeSpan.start, afterSpan.start),
        end: Math.max(beforeSpan.end, afterSpan.end),
      },
      lastMoved.current === "before" ? beforeSpan : afterSpan,
      scroller.scrollLeft,
      scroller.clientWidth,
    );
    if (scroll !== scroller.scrollLeft) scroller.scrollLeft = scroll;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the film so a newly chosen pair is in view
  useEffect(() => {
    if (beforeSlot !== afterSlot) reveal();
  }, [beforeSlot, afterSlot]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- frames resize with the window height, the strip's mode and new versions, which can carry the pair out of view
  useEffect(() => {
    const scroller = filmRef.current;
    if (!scroller) return;
    const reel = scroller.firstElementChild;
    return observeResize(reel ? [scroller, reel] : scroller, () => reveal());
  }, []);

  const names = useVersionNames();
  const time = (version: PreviewVersion) =>
    formatShortTimestamp(version.createdAt, timestampFormat);
  const comparing = (first: PreviewVersion, second: PreviewVersion) =>
    announce(
      names.special(first) || names.special(second)
        ? gt`Comparing ${{ before: names.name(first) }} with ${{ after: names.name(second) }}`
        : gt`Comparing Version ${{ before: first.version }} with Version ${{ after: second.version }}`,
      ANNOUNCE_SOURCE,
    );

  const choose = (next: FilmPair, role: FilmRole) => {
    setArmed(null);
    if (!pair || (next.before === pair.before && next.after === pair.after)) return;
    const nextBefore = film[next.before];
    const nextAfter = film[next.after];
    if (!nextBefore || !nextAfter) return;
    lastMoved.current = role;
    onPair(nextBefore, nextAfter);
    comparing(nextBefore, nextAfter);
  };

  const opening = isOpeningPair(versions, before, after);
  const restore = () => {
    const [latest, previous] = versions;
    if (opening || !latest || !previous) return;
    setArmed(null);
    lastMoved.current = "after";
    onReset();
    comparing(previous, latest);
  };
  const swap = () => {
    setArmed(null);
    onPair(after, before);
    comparing(after, before);
  };

  const arm = (role: FilmRole) => {
    const next = armed === role ? null : role;
    setArmed(next);
    if (next === "before") announce(gt`Choose a version for Before`, ANNOUNCE_SOURCE);
    else if (next === "after") announce(gt`Choose a version for After`, ANNOUNCE_SOURCE);
  };
  const pick = (slot: number) => {
    if (!pair) return;
    const role = armed ?? nearerHandle(pair, slot);
    if (role) choose(placeHandle(pair, role, slot), role);
  };
  const step = (role: FilmRole, value: number) => {
    if (!pair) return;
    const slot = stepHandle(pair[role], value, pair[otherRole(role)], film.length);
    choose(
      role === "before"
        ? { before: slot, after: pair.after }
        : { before: pair.before, after: slot },
      role,
    );
  };

  const frameKey = (event: KeyboardEvent<HTMLOListElement>) => {
    if (!(event.target instanceof HTMLElement) || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const frame = event.target.closest<HTMLElement>('[data-film="frame"]');
    if (!frame) return;
    const slot = Number(frame.dataset.slot);
    const key = event.key.toLowerCase();
    if (key === "b" || key === "a") {
      if (!pair) return;
      event.preventDefault();
      const role = key === "b" ? "before" : "after";
      choose(placeHandle(pair, role, slot), role);
      return;
    }
    const next =
      key === "arrowleft"
        ? slot - 1
        : key === "arrowright"
          ? slot + 1
          : key === "home"
            ? 0
            : key === "end"
              ? film.length - 1
              : null;
    if (next === null || next < 0 || next >= film.length) return;
    event.preventDefault();
    event.currentTarget
      .querySelector<HTMLElement>(`[data-film="frame"][data-slot="${next}"]`)
      ?.focus();
  };

  const focusFound = () => {
    const slot = film.findIndex((version) => version.id === listed[0]?.id);
    if (slot < 0) return;
    filmRef.current
      ?.querySelector<HTMLElement>(`[data-film="frame"][data-slot="${slot}"]`)
      ?.focus();
  };

  const follow = (current: LiveDrag) => {
    const { x, over } = pointerSlot(current);
    current.handle.style.setProperty(
      "--film-drag",
      `${x - (current.centers[current.from] ?? x)}px`,
    );
    if (over === current.over) return;
    current.over = over;
    setDrag({ role: current.role, from: current.from, over });
  };
  const startDrag = (role: FilmRole, event: PointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    const reel = handle.parentElement;
    const scroller = filmRef.current;
    if (event.button !== 0 || live.current || !pair || !reel || !scroller) return;
    // Without this the press would move focus off the slider the handle draws.
    event.preventDefault();
    handle.querySelector("input")?.focus({ preventScroll: true });
    const origin = reel.getBoundingClientRect().left;
    const centers = Array.from(reel.querySelectorAll('[data-film="frame"]'), (frame) => {
      const rect = frame.getBoundingClientRect();
      return rect.left - origin + rect.width / 2;
    });
    handle.setPointerCapture(event.pointerId);
    live.current = {
      role,
      pointerId: event.pointerId,
      startX: event.clientX,
      from: pair[role],
      ids: film.map((version) => version.id),
      centers,
      handle,
      reel,
      scroller,
      moved: false,
      over: pair[role],
      x: event.clientX,
      frame: 0,
      time: 0,
    };
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const current = live.current;
    if (!current || event.pointerId !== current.pointerId) return;
    current.x = event.clientX;
    if (!current.moved) {
      if (Math.abs(current.x - current.startX) < DRAG_THRESHOLD_PX) return;
      current.moved = true;
      setArmed(null);
      setDrag({ role: current.role, from: current.from, over: current.over });
    }
    follow(current);
    if (!current.frame)
      current.frame = requestAnimationFrame((time) => scrollNearEdge(current, time, live, follow));
  };
  const stopDrag = (commit: boolean) => {
    const current = live.current;
    if (!current) return;
    live.current = null;
    cancelAnimationFrame(current.frame);
    current.handle.style.removeProperty("--film-drag");
    if (current.handle.hasPointerCapture(current.pointerId))
      current.handle.releasePointerCapture(current.pointerId);
    setDrag(null);
    if (!current.moved) {
      if (commit) arm(current.role);
      return;
    }
    const slot = film.findIndex((version) => version.id === current.ids[current.over]);
    if (commit && pair && slot >= 0) {
      choose(placeHandle(pair, current.role, slot), current.role);
      return;
    }
    const kept = film[current.from];
    if (!kept) return;
    announce(
      names.special(kept)
        ? current.role === "before"
          ? gt`Before stays on ${{ version: names.name(kept) }}`
          : gt`After stays on ${{ version: names.name(kept) }}`
        : current.role === "before"
          ? gt`Before stays on Version ${{ number: kept.version }}`
          : gt`After stays on Version ${{ number: kept.version }}`,
      ANNOUNCE_SOURCE,
    );
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (event.pointerId === live.current?.pointerId) stopDrag(commit);
  };

  const startResize = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0 || resize.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resize.current = { pointerId: event.pointerId, y: event.clientY, done: false };
  };
  const moveResize = (event: PointerEvent<HTMLSpanElement>) => {
    const gesture = resize.current;
    if (!gesture || gesture.pointerId !== event.pointerId || gesture.done) return;
    const travel = event.clientY - gesture.y;
    if (expanded ? travel > RESIZE_THRESHOLD_PX : travel < -RESIZE_THRESHOLD_PX) {
      gesture.done = true;
      onExpandedChange(!expanded);
    }
  };
  const endResize = (event: PointerEvent<HTMLSpanElement>, commit: boolean) => {
    const gesture = resize.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    resize.current = null;
    if (commit && !gesture.done && Math.abs(event.clientY - gesture.y) < DRAG_THRESHOLD_PX)
      onExpandedChange(!expanded);
  };

  const cancel = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || (!live.current && !armed))
      return;
    // Handled here, Escape ends the drag or the pick instead of closing the comparison.
    event.preventDefault();
    event.stopPropagation();
    if (live.current) stopDrag(false);
    else setArmed(null);
  };

  const focusedSlot = film.findIndex((version) => version.id === focusedId);
  const roving = focusedSlot >= 0 ? focusedSlot : afterSlot >= 0 ? afterSlot : film.length - 1;
  const ghostShown =
    drag !== null &&
    shown !== null &&
    drag.over !== drag.from &&
    shown[otherRole(drag.role)] !== drag.from;
  const ghostVersion = drag ? film[drag.from] : undefined;
  const low = shown ? Math.min(shown.before, shown.after) : 0;
  const high = shown ? Math.max(shown.before, shown.after) : 0;
  const note = (version: PreviewVersion) => {
    if (version.source) return gt`Saved design`;
    const count = newerCount.get(version.id) ?? 0;
    const mark = filmMark(count);
    const isLive = version.id === liveId;
    if (mark === "latest") return isLive ? gt`Latest, live in Preview` : gt`Latest version`;
    if (mark === "previous") return isLive ? gt`Previous, live in Preview` : gt`Previous version`;
    if (isLive) return gt`Live in Preview`;
    return gt`${plural(
      { count },
      {
        one: part`${{ count }} version before the latest`,
        other: part`${{ count }} versions before the latest`,
      },
    )}`;
  };
  const sideNote = (version: PreviewVersion) => {
    const design = version.source ? null : names.designOf(version.runId);
    return design === null
      ? note(version)
      : gt`From D${{ number: design }} · ${{ note: note(version) }}`;
  };
  const side = (role: FilmRole) => {
    const slot = shown?.[role];
    const version = slot === undefined ? undefined : film[slot];
    if (slot === undefined || !version) return null;
    return (
      <FilmSide
        role={role}
        version={version}
        time={time(version)}
        note={sideNote(version)}
        reference={version.id === referenceId}
      />
    );
  };

  let status: ReactNode = null;
  if (expanded) {
    const shownBefore = shown ? film[shown.before] : undefined;
    const shownAfter = shown ? film[shown.after] : undefined;
    if (
      drag &&
      shownBefore &&
      shownAfter &&
      (names.special(shownBefore) || names.special(shownAfter))
    ) {
      status = gt`Release to compare ${{ before: names.name(shownBefore) }} with ${{ after: names.name(shownAfter) }}`;
    } else if (drag && shownBefore && shownAfter) {
      status =
        drag.role === "before" ? (
          <T>
            Release to compare{" "}
            <strong>
              Version <Var>{shownBefore.version}</Var>
            </strong>{" "}
            with Version <Var>{shownAfter.version}</Var>
          </T>
        ) : (
          <T>
            Release to compare Version <Var>{shownBefore.version}</Var> with{" "}
            <strong>
              Version <Var>{shownAfter.version}</Var>
            </strong>
          </T>
        );
    } else if (armed === "before") {
      status = (
        <T>
          Choose a version for <strong>Before</strong>
        </T>
      );
    } else if (armed === "after") {
      status = (
        <T>
          Choose a version for <strong>After</strong>
        </T>
      );
    } else {
      status = <T>Drag Before or After to another version</T>;
    }
  }

  return (
    <section
      ref={(node) => {
        dialogRef.current = node?.closest("dialog") ?? null;
      }}
      data-film="strip"
      data-expanded={expanded ? "" : undefined}
      data-dragging={drag ? "" : undefined}
      aria-label={gt`Versions to compare`}
      onKeyDown={cancel}
    >
      <span
        data-film="grip"
        aria-hidden="true"
        onPointerDown={startResize}
        onPointerMove={moveResize}
        onPointerUp={(event) => endResize(event, true)}
        onPointerCancel={(event) => endResize(event, false)}
        onLostPointerCapture={(event) => endResize(event, false)}
      />
      {(pages.length > RECENT_VERSIONS || searching) && (
        <FilmFind
          query={query}
          onQuery={setQuery}
          searching={searching}
          found={listed.length}
          days={days}
          dayOpen={dayOpen}
          onDay={(key, open) => setFolds((current) => ({ ...current, [key]: open }))}
          earlier={pages.some((version) => promptFor(version) === null) ? earlier : null}
          onLeave={focusFound}
        />
      )}
      <div data-film="deck" data-armed={armed ?? undefined} data-aside={aside ? "" : undefined}>
        {expanded ? (
          <div data-film="head">
            <h2 data-film="title">{gt`Pick two versions`}</h2>
            <p data-film="status" data-role={drag?.role ?? armed ?? undefined}>
              {status}
            </p>
          </div>
        ) : (
          side("before")
        )}
        <div data-film="tools">
          <FilmTool
            label={gt`Compare previous and latest`}
            tone="quiet"
            disabled={opening}
            portal={dialogRef}
            onClick={restore}
          >
            <RotateCcwIcon aria-hidden="true" />
            <span>{gt`Previous and latest`}</span>
          </FilmTool>
          <FilmTool label={gt`Swap Before and After`} portal={dialogRef} onClick={swap}>
            <ArrowLeftRightIcon aria-hidden="true" />
            <span>{gt({ context: "exchanges the two compared versions" })`Swap`}</span>
          </FilmTool>
          {before.source || after.source ? (
            <>
              <FilmTool label={gt`Back to Design`} portal={dialogRef} onClick={onBackToDesign}>
                <PenToolIcon aria-hidden="true" />
                <span>{gt`Back to Design`}</span>
              </FilmTool>
              {approve ? (
                <ApproveButton
                  render={<button type="button" data-film="tool" />}
                  moreRender={<button type="button" data-film="tool" />}
                  {...approve}
                />
              ) : null}
            </>
          ) : (
            <FilmTool
              label={gt`Choose the reference version`}
              portal={dialogRef}
              onClick={() => {
                setArmed(null);
                onReference();
              }}
            >
              <BookmarkIcon aria-hidden="true" />
              <span>
                {gt({ context: "the saved version new versions are compared with" })`Reference`}
              </span>
            </FilmTool>
          )}
          <FilmTool
            label={expanded ? gt`Show smaller versions` : gt`Show larger versions`}
            portal={dialogRef}
            onClick={() => onExpandedChange(!expanded)}
          >
            {expanded ? (
              <ChevronsDownIcon aria-hidden="true" />
            ) : (
              <ChevronsUpIcon aria-hidden="true" />
            )}
            <span>
              {expanded
                ? gt({ context: "shrinks the strip of versions" })`Smaller`
                : gt({ context: "enlarges the strip of versions" })`Larger`}
            </span>
          </FilmTool>
        </div>
        <div ref={filmRef} data-film="film">
          <div
            data-film="reel"
            style={
              {
                "--film-count": film.length,
                "--film-low": low,
                "--film-high": high,
              } as CSSProperties
            }
          >
            <i data-film="track" aria-hidden="true" />
            {shown ? (
              <i
                data-film="range"
                data-reversed={shown.before > shown.after ? "" : undefined}
                aria-hidden="true"
              />
            ) : null}
            <ol data-film="frames" aria-label={gt`Saved versions`} onKeyDown={frameKey}>
              {film.map((version, slot) => {
                const { state, tint } = frameState(slot, shown, drag);
                return (
                  <FilmFrame
                    key={version.id}
                    threadRef={threadRef}
                    version={version}
                    slot={slot}
                    state={state}
                    tint={tint}
                    taken={
                      shown?.before === slot ||
                      shown?.after === slot ||
                      (ghostShown && drag?.from === slot)
                    }
                    mark={version.source ? null : filmMark(newerCount.get(version.id) ?? 0)}
                    live={version.id === liveId}
                    reference={version.id === referenceId}
                    focusable={slot === roving}
                    expanded={expanded}
                    time={time(version)}
                    onPick={pick}
                    onFocusVersion={setFocusedId}
                  />
                );
              })}
            </ol>
            {ghostShown && drag && ghostVersion ? (
              <span
                data-film="ghost"
                data-role={drag.role}
                style={{ "--film-i": drag.from } as CSSProperties}
                aria-hidden="true"
              >
                <GripVerticalIcon />
                <RoleName role={drag.role} />
                <em>{names.tag(ghostVersion)}</em>
              </span>
            ) : null}
            {pair && shown
              ? (["before", "after"] as const).map((role) => {
                  const version = film[shown[role]];
                  const value = film[pair[role]];
                  if (!version || !value) return null;
                  return (
                    <FilmHandle
                      key={role}
                      role={role}
                      // A dragged handle stays anchored where it started and follows the pointer's offset.
                      slot={drag?.role === role ? drag.from : shown[role]}
                      value={pair[role]}
                      count={film.length}
                      version={version}
                      valueText={
                        names.special(value)
                          ? gt`${{ version: names.name(value) }}, ${{ time: time(value) }}`
                          : gt`Version ${{ number: value.version }}, ${{ time: time(value) }}`
                      }
                      state={drag?.role === role ? "lift" : armed === role ? "armed" : "rest"}
                      onStep={(next) => step(role, next)}
                      onPointerDown={(event) => startDrag(role, event)}
                      onPointerMove={moveDrag}
                      onPointerUp={(event) => endDrag(event, true)}
                      onPointerCancel={(event) => endDrag(event, false)}
                    />
                  );
                })
              : null}
          </div>
        </div>
        {aside ? <div data-film="aside">{aside}</div> : expanded ? null : side("after")}
      </div>
    </section>
  );
}

/** Finds versions to compare: a search, and the days they were saved on. */
function FilmFind({
  query,
  onQuery,
  searching,
  found,
  days,
  dayOpen,
  onDay,
  earlier,
  onLeave,
}: {
  query: string;
  onQuery: (query: string) => void;
  searching: boolean;
  found: number;
  days: readonly HistoryDay[];
  dayOpen: (key: string) => boolean;
  onDay: (key: string, open: boolean) => void;
  earlier: EarlierRequests | null;
  /** Moves focus from the search to the newest version it found. */
  onLeave: () => void;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  const inputRef = useRef<HTMLInputElement>(null);
  const [focusedDay, setFocusedDay] = useState<string | null>(null);
  const tabDay = days.some((day) => day.key === focusedDay) ? focusedDay : days[0]?.key;
  return (
    <div data-film="find">
      <input
        ref={inputRef}
        type="search"
        data-film="search"
        value={query}
        aria-label={gt`Search versions by request, route or URL`}
        placeholder={gt`Search request, route or URL`}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && query !== "") {
            event.preventDefault();
            event.stopPropagation();
            onQuery("");
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            onLeave();
          }
        }}
      />
      <span role="status" data-film="found">
        {searching
          ? gt`${plural(
              { count: found },
              {
                one: part`${{ count: found }} match`,
                other: part`${{ count: found }} matches`,
              },
            )}`
          : null}
      </span>
      {searching ? (
        <>
          <button
            type="button"
            data-film="day"
            onClick={() => {
              onQuery("");
              inputRef.current?.focus();
            }}
          >
            {gt`Clear search`}
          </button>
          {earlier && (
            <button
              type="button"
              data-film="day"
              aria-disabled={earlier.loading || undefined}
              onClick={earlier.loading ? undefined : earlier.load}
            >
              {earlier.loading
                ? gt`Loading earlier requests…`
                : earlier.failed
                  ? gt`Couldn’t load earlier requests. Retry`
                  : gt`Load earlier requests`}
            </button>
          )}
        </>
      ) : days.length > 1 ? (
        <div
          role="toolbar"
          data-film="days"
          aria-label={gt`Days shown`}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            const chips = Array.from(event.currentTarget.querySelectorAll("button"));
            const next = roveIndex(
              event.key,
              chips.findIndex((chip) => chip === event.target),
              chips.length,
              "horizontal",
              getComputedStyle(event.currentTarget).direction === "rtl",
            );
            if (next === null) return;
            event.preventDefault();
            chips[next]?.focus();
          }}
        >
          {days.map((day) => {
            const heading = dayHeading(new Date(day.at), nowMs);
            const name =
              heading.relative === "today"
                ? gt`Today`
                : heading.relative === "yesterday"
                  ? gt`Yesterday`
                  : (heading.date ?? heading.name);
            const count = day.entries.length;
            const open = dayOpen(day.key);
            return (
              <button
                key={day.key}
                type="button"
                data-film="day"
                aria-pressed={open}
                tabIndex={day.key === tabDay ? 0 : -1}
                onFocus={() => setFocusedDay(day.key)}
                onClick={() => onDay(day.key, !open)}
              >
                {gt`${{ day: name }} · ${plural(
                  { count },
                  {
                    one: part`${{ count }} version`,
                    other: part`${{ count }} versions`,
                  },
                )}`}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function RoleName({ role }: { role: FilmRole }) {
  const gt = useGT();
  return role === "before"
    ? gt({ context: "the version a comparison starts from" })`Before`
    : gt({ context: "the version a comparison shows changes in" })`After`;
}

function FilmTool({
  label,
  tone,
  disabled = false,
  portal,
  onClick,
  children,
}: {
  label: string;
  tone?: "quiet";
  disabled?: boolean;
  portal: RefObject<HTMLDialogElement | null>;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-film="tool"
            data-tone={tone}
            aria-label={label}
            aria-disabled={disabled || undefined}
            onClick={disabled ? undefined : onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      {/* A modal comparison makes the page behind it inert, popups portaled there included. */}
      <TooltipPopup portalContainer={portal}>{label}</TooltipPopup>
    </Tooltip>
  );
}

function FilmSide({
  role,
  version,
  time,
  note,
  reference,
}: {
  role: FilmRole;
  version: PreviewVersion;
  time: string;
  note: string;
  reference: boolean;
}) {
  const gt = useGT();
  const names = useVersionNames();
  return (
    <div data-film="side" data-role={role}>
      <p data-film="kicker">
        <i aria-hidden="true" />
        <RoleName role={role} />
      </p>
      <p data-film="name">
        <b>{names.short(version)}</b>
        <time dateTime={version.createdAt}>{time}</time>
      </p>
      <p data-film="note">{note}</p>
      <p data-film="foot">
        {reference ? (
          <span data-film="chip">
            <BookmarkIcon aria-hidden="true" fill="currentColor" />
            {gt({ context: "the saved version new versions are compared with" })`Reference`}
          </span>
        ) : role === "before" ? (
          <span data-film="hint">
            {gt`Pick Before`}
            <kbd data-film="key">B</kbd>
          </span>
        ) : (
          <span data-film="hint">
            <kbd data-film="key">A</kbd>
            {gt`Pick After`}
          </span>
        )}
      </p>
    </div>
  );
}

function FilmFrame({
  threadRef,
  version,
  slot,
  state,
  tint,
  taken,
  mark,
  live,
  reference,
  focusable,
  expanded,
  time,
  onPick,
  onFocusVersion,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  slot: number;
  state: FrameState;
  tint: FilmRole | null;
  taken: boolean;
  mark: "latest" | "previous" | null;
  live: boolean;
  reference: boolean;
  focusable: boolean;
  expanded: boolean;
  time: string;
  onPick: (slot: number) => void;
  onFocusVersion: (id: string) => void;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const factsId = useId();
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  const image = usePreviewVersionImage(threadRef, near ? version.id : null);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const src = image.src !== null && image.src !== brokenSrc ? image.src : null;
  const failed = src === null && (image.error !== null || image.src !== null);
  const number = version.version;
  const markName =
    mark === "latest"
      ? gt({ context: "the newest saved version" })`Latest`
      : mark === "previous"
        ? gt({ context: "the saved version just before the newest" })`Previous`
        : null;
  const facts = [
    state === "before"
      ? gt({ context: "the version a comparison starts from" })`Before`
      : state === "after"
        ? gt({ context: "the version a comparison shows changes in" })`After`
        : null,
    live ? gt`Live` : null,
    markName,
    reference
      ? gt({ context: "the saved version new versions are compared with" })`Reference`
      : null,
  ].filter((fact) => fact !== null);
  return (
    <li
      data-film="cell"
      // Load miniatures near the film viewport and release offscreen readers so the LRU cache bounds memory.
      ref={(node) => {
        if (!node || typeof IntersectionObserver === "undefined") return;
        return observeIntersection(node, (entry) => setNear(entry.isIntersecting), {
          root: node.closest('[data-film="film"]'),
          rootMargin: "0px 240px",
        });
      }}
    >
      {expanded ? (
        <span data-film="edge" aria-hidden="true">
          {names.special(version) ? names.tag(version) : String(number).padStart(2, "0")} · {time}
          {markName ? <em> · {markName}</em> : null}
        </span>
      ) : null}
      <button
        type="button"
        data-film="frame"
        data-slot={slot}
        data-state={state}
        data-tint={tint ?? undefined}
        tabIndex={focusable ? 0 : -1}
        aria-label={
          names.special(version)
            ? gt`${{ version: names.name(version) }}, ${{ time }}`
            : gt`Version ${{ number }}, ${{ time }}`
        }
        aria-describedby={facts.length > 0 ? factsId : undefined}
        aria-keyshortcuts="B A"
        onClick={() => onPick(slot)}
        onFocus={() => onFocusVersion(version.id)}
      >
        {src !== null ? (
          <img
            src={src}
            alt=""
            decoding="async"
            draggable={false}
            onError={() => setBrokenSrc(src)}
          />
        ) : failed ? (
          <ImageOffIcon data-film="missing" aria-hidden="true" />
        ) : null}
        <span data-film="vnum" aria-hidden="true">
          {names.tag(version)}
        </span>
        {live ? (
          <span data-film="live" aria-hidden="true">
            <i />
            {gt`Live`}
          </span>
        ) : null}
        {reference ? (
          <span data-film="ribbon" aria-hidden="true">
            <BookmarkIcon fill="currentColor" />
          </span>
        ) : null}
      </button>
      {facts.length > 0 ? (
        <span id={factsId} hidden>
          {facts.join(". ")}
        </span>
      ) : null}
      {failed ? (
        <button
          type="button"
          data-film="retry"
          aria-label={
            names.special(version)
              ? gt`Retry ${{ version: names.name(version) }} picture`
              : gt`Retry Version ${{ number }} screenshot`
          }
          onClick={() => {
            setBrokenSrc(null);
            image.retry();
          }}
        >
          {gt`Retry`}
        </button>
      ) : null}
      {expanded ? null : (
        <span data-film="slot" data-taken={taken ? "" : undefined} aria-hidden="true">
          {names.tag(version)}
          <span>{time}</span>
        </span>
      )}
    </li>
  );
}

function FilmHandle({
  role,
  slot,
  value,
  count,
  version,
  valueText,
  state,
  onStep,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  role: FilmRole;
  slot: number;
  value: number;
  count: number;
  version: PreviewVersion;
  valueText: string;
  state: "rest" | "lift" | "armed";
  onStep: (value: number) => void;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
}) {
  const gt = useGT();
  const names = useVersionNames();
  return (
    <div
      data-film="handle"
      data-role={role}
      data-state={state}
      style={{ "--film-i": slot } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      onContextMenu={(event) => event.preventDefault()}
    >
      <span data-film="pill" aria-hidden="true">
        <i data-film="notch" />
        <GripVerticalIcon />
        <span>
          <RoleName role={role} />
        </span>
        <em>{names.tag(version)}</em>
      </span>
      <input
        type="range"
        data-film="input"
        min={0}
        max={count - 1}
        step={1}
        value={value}
        aria-label={role === "before" ? gt`Before version` : gt`After version`}
        aria-valuetext={valueText}
        onChange={(event) => onStep(Number(event.currentTarget.value))}
      />
    </div>
  );
}
