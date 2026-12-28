import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import {
  type DesignFrameCommand,
  type DesignMove,
  designFrameCommandMessage,
  designFrameFragment,
  type DesignSelection,
  readDesignFrameEvent,
} from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import { ImageOffIcon } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { useFrameShortcuts } from "~/hooks/useFrameShortcuts";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { postMessageFrom } from "~/lib/postMessageFrom";
import { randomUUID } from "~/lib/utils";
import type { DesignPinView } from "../preview/DesignPins";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Spinner } from "../ui/spinner";
import { type DesignDevice, designViewport } from "./Design.logic";
import type { DesignStudio } from "./designStudio";

interface FramedPage {
  readonly key: string;
  /** The version, or "draft", whose place in the page this frame reports. */
  readonly source: string;
  readonly src: string;
  readonly nonce: string;
}

interface Frames {
  readonly shown: FramedPage | null;
  readonly next: FramedPage | null;
}

// A rejected move reloads the same URL and revision. The replacement must have its own nonce.
const loadPage = (shown: FramedPage | null, key: string, source: string, url: string): Frames => {
  if (shown?.key === key) return { shown, next: null };
  const nonce = randomUUID();
  const page = { key, source, nonce, src: `${url.split("#", 1)[0]}${designFrameFragment(nonce)}` };
  return shown === null ? { shown: page, next: null } : { shown, next: page };
};

// By identity, so a late message from a replaced frame can't uncover a newer one.
const reveal =
  (page: FramedPage) =>
  (current: Frames): Frames =>
    current.next === page ? { shown: page, next: null } : current;

// Only the draft shows values that are not saved: a saved version looks as it was saved.
const DRAFT = "draft";
const draftKey = (revision: number) => `${DRAFT}:${revision}`;
/** No page has it, so the frame that carries it is replaced. */
const OUTDATED = "outdated";

// A page that never reports in must not pin the one before it.
const SWAP_TIMEOUT_MS = 5_000;

export interface DesignFrameHandle {
  /** What the frame shows now, in the page's own pixels. */
  readonly readView: () => DesignPinView | null;
  /** Shows token values that are not saved, on every revision of the draft until null puts each one back. */
  readonly previewTokens: (tokens: Readonly<Record<string, string | null>>) => void;
  /** The value is saved: what is on screen stays, and the next revision brings its own. */
  readonly settleToken: (name: string, value: string) => void;
  /** Stops outlining the chosen element. */
  readonly clearSelection: () => void;
  /** Chooses an element as a click on it would, and scrolls to it. */
  readonly select: (designId: string) => void;
  /** Moves the chosen element one place among its siblings. */
  readonly step: (later: boolean) => void;
  /** Shows one sentence beside the chosen element. */
  readonly note: (text: string | null) => void;
}

export interface DesignChoice {
  /** The user asked to type in it. */
  readonly edit: boolean;
  /** The same choice again, after a move or a new page. */
  readonly restored: boolean;
}

/** `exact` is false when the page on screen lacks another change saved with the move. */
export interface DesignMoved {
  readonly revision: number;
  readonly exact: boolean;
}

/** The draft or saved version the studio shows, loaded from its signed address. */
export function DesignFrame({
  studio,
  device,
  inert,
  selecting,
  movable,
  onSelect,
  onMove,
  onMoveEnd,
  ref,
}: {
  readonly studio: Pick<DesignStudio, "threadRef" | "state" | "viewing">;
  readonly device: DesignDevice;
  readonly inert: boolean;
  /** Clicks choose an element to edit instead of using the page. */
  readonly selecting: boolean;
  /** Chosen elements can be dragged to another place. */
  readonly movable: boolean;
  readonly onSelect: (element: DesignSelection | null, choice: DesignChoice) => void;
  /** Saves a move the page already shows, made at `revision`. Null puts the page back. */
  readonly onMove: (move: DesignMove, revision: number) => Promise<DesignMoved | null>;
  readonly onMoveEnd: (later: boolean) => void;
  readonly ref: RefObject<DesignFrameHandle | null>;
}) {
  const gt = useGT();
  const { environmentId, threadId } = studio.threadRef;
  const snapshotId = studio.viewing?.id;
  // A move's answer can arrive before the state it caused.
  const [moved, setMoved] = useState(0);
  const revision = Math.max(studio.state?.revision ?? 0, moved);
  const resource: AssetResource = {
    _tag: "design-document",
    threadId,
    // A saved version never changes, so later edits of the draft must not load it again.
    ...(snapshotId === undefined ? { revision } : { snapshotId, revision: 0 }),
  };
  const url = useAssetUrlState(environmentId, resource);
  const refreshUrl = useAssetUrlRefresh(environmentId, resource);
  return (
    <SandboxedPage
      ref={ref}
      environmentId={environmentId}
      source={snapshotId ?? DRAFT}
      pageKey={snapshotId ?? draftKey(revision)}
      address={url._tag === "Success" ? url.url : null}
      failure={
        url._tag === "Failure" && url.waiting !== true ? (
          <Empty size="compact">
            <EmptyHeader>
              <ImageOffIcon aria-hidden="true" />
              <EmptyTitle>{gt`This design could not be loaded`}</EmptyTitle>
              <EmptyDescription>
                {gt`Check the connection to this machine, then try again.`}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void refreshUrl().catch(() => undefined)}
              >
                {gt`Try again`}
              </Button>
            </EmptyContent>
          </Empty>
        ) : null
      }
      title={studio.viewing ? gt`Design D${{ number: studio.viewing.number }}` : gt`Design draft`}
      device={device}
      inert={inert}
      selecting={selecting}
      movable={movable}
      onSelect={onSelect}
      onMove={async (move, shownKey) => {
        const saved = await onMove(move, Number(shownKey.slice(DRAFT.length + 1)));
        if (saved === null) return null;
        if (!saved.exact) return shownKey;
        setMoved(saved.revision);
        return draftKey(saved.revision);
      }}
      onMoveEnd={onMoveEnd}
    />
  );
}

/**
 * Prototypes in a sandboxed frame. They run under an opaque origin with no network, and their
 * messages count only from that frame's window and with that frame's nonce.
 */
export function SandboxedPage({
  environmentId,
  source,
  pageKey: key,
  address,
  failure,
  title,
  device,
  inert,
  selecting = false,
  movable = false,
  onSelect,
  onMove,
  onMoveEnd,
  ref,
}: {
  readonly environmentId: EnvironmentId;
  /** The version, or "draft". Its place in the page carries over to its next revision. */
  readonly source: string;
  /** Changes with the content. A renewed address alone does not load the page again. */
  readonly pageKey: string;
  readonly address: string | null;
  readonly failure: ReactNode;
  readonly title: string;
  readonly device: DesignDevice;
  readonly inert: boolean;
  readonly selecting?: boolean;
  readonly movable?: boolean;
  readonly onSelect?: (element: DesignSelection | null, choice: DesignChoice) => void;
  /** Answers the key of the content the frame then shows, or null when the move was not saved. */
  readonly onMove?: (move: DesignMove, shownKey: string) => Promise<string | null>;
  readonly onMoveEnd?: (later: boolean) => void;
  readonly ref: RefObject<DesignFrameHandle | null>;
}) {
  const gt = useGT();
  const [frames, setFrames] = useState<Frames>({
    shown: null,
    next: null,
  });
  if (address !== null && (frames.next ?? frames.shown)?.key !== key) {
    setFrames(loadPage(frames.shown, key, source, address));
  }
  const { shown, next } = frames;

  const box = useRef<HTMLDivElement>(null);
  const shownFrame = useRef<HTMLIFrameElement>(null);
  const nextFrame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const viewport = designViewport(device, size);
  const scale = viewport?.scale ?? 1;
  // Each version keeps its own place, and a new revision of the draft keeps the draft's.
  const scrolls = useRef(new Map<string, { readonly x: number; readonly y: number }>());
  const previewed = useRef(new Map<string, string>());
  const chosen = useRef<string | null>(null);
  /** By frame: the content it shows after the moves made in it; null once one was not saved. */
  const contents = useRef(new Map<string, string | null>());
  const moves = useRef(Promise.resolve());
  /** A drag, or moves on their way: a new page waits, so it can't take the old one from under them. */
  const busy = useRef({ dragging: false, moving: 0 });
  const waiting = useRef<FramedPage | null>(null);
  const view = useOwnerWindow();
  const shortcuts = useFrameShortcuts(environmentId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the space the page is fitted into
  useLayoutEffect(() => {
    if (!box.current) return;
    return observeResize(box.current, ([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
  }, []);

  const tell = (frame: HTMLIFrameElement | null, page: FramedPage, command: DesignFrameCommand) => {
    if (frame?.contentWindow)
      postMessageFrom(view, frame.contentWindow, designFrameCommandMessage(page.nonce, command));
  };
  const uncover = useEffectEvent((page: FramedPage) => {
    const old = shownFrame.current;
    const focused = old !== null && old.ownerDocument.activeElement === old;
    // At once, so the keys that scroll the page have no gap in which they go nowhere.
    flushSync(() => setFrames(reveal(page)));
    if (focused) shownFrame.current?.focus({ preventScroll: true });
    if (selecting && chosen.current !== null)
      tell(shownFrame.current, page, {
        type: "select",
        designId: chosen.current,
        again: true,
      });
  });
  const uncoverWhenFree = useEffectEvent((page: FramedPage) => {
    if (busy.current.dragging || busy.current.moving > 0) waiting.current = page;
    else uncover(page);
  });
  const release = useEffectEvent(() => {
    const page = waiting.current;
    if (page === null || busy.current.dragging || busy.current.moving > 0) return;
    waiting.current = null;
    uncover(page);
  });
  const replaceShown = (page: FramedPage) => {
    contents.current.set(page.nonce, null);
    setFrames((current) =>
      current.shown?.nonce === page.nonce && current.next === null
        ? { shown: { ...current.shown, key: OUTDATED }, next: null }
        : current,
    );
  };
  /** One at a time, each on top of what the one before it left. */
  const saveMove = useEffectEvent((page: FramedPage, move: DesignMove) => {
    if (!movable || !onMove) {
      replaceShown(page);
      return;
    }
    busy.current.moving += 1;
    const save = async () => {
      const from = contents.current.get(page.nonce);
      if (from === null) return;
      const to = await onMove(move, from ?? page.key);
      if (to === null) {
        replaceShown(page);
        return;
      }
      contents.current.set(page.nonce, to);
      setFrames((current) =>
        current.shown?.nonce === page.nonce
          ? {
              shown: { ...current.shown, key: to },
              next: current.next?.key === to ? null : current.next,
            }
          : current,
      );
    };
    moves.current = moves.current
      .then(save)
      .catch(() => replaceShown(page))
      .then(() => {
        busy.current.moving -= 1;
        release();
      });
  });
  const onMessage = useEffectEvent((event: MessageEvent) => {
    const pages = [
      { page: shown, frame: shownFrame.current },
      { page: next, frame: nextFrame.current },
    ];
    const sender = pages.find(
      ({ frame }) => frame !== null && event.source === frame.contentWindow,
    );
    if (!sender?.page || !sender.frame) return;
    const { page, frame } = sender;
    const message = readDesignFrameEvent(event.data, page.nonce);
    if (message === undefined) {
      shortcuts.replay(frame, event.data);
      return;
    }
    if (message.type === "scroll") {
      if (page === shown) scrolls.current.set(page.source, { x: message.x, y: message.y });
    } else if (message.type === "element") {
      if (page !== shown || !selecting) return;
      chosen.current = message.element?.designId ?? null;
      onSelect?.(message.element, { edit: message.edit, restored: message.restored });
    } else if (message.type === "move") {
      if (page === shown) saveMove(page, message);
    } else if (message.type === "move-end") {
      if (page === shown && selecting) onMoveEnd?.(message.later);
    } else if (message.type === "dragging") {
      if (page !== shown) return;
      busy.current.dragging = message.active;
      release();
    } else if (frame.contentWindow) {
      const place = scrolls.current.get(page.source);
      if (place) tell(frame, page, { type: "scroll-to", ...place });
      if (selecting) {
        tell(frame, page, { type: "select-mode", enabled: true, movable, scale });
        if (chosen.current !== null)
          tell(frame, page, { type: "select", designId: chosen.current, again: true });
      }
      if (page.source === DRAFT && previewed.current.size > 0)
        tell(frame, page, {
          type: "preview-tokens",
          tokens: Object.fromEntries(previewed.current),
        });
      postMessageFrom(view, frame.contentWindow, shortcuts.message);
      // Two frames let the page paint before it is uncovered.
      if (page === next)
        view.requestAnimationFrame(() => view.requestAnimationFrame(() => uncoverWhenFree(page)));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the sandboxed page's messages from its first one, on the window that shows it
  useLayoutEffect(() => {
    const listener = (event: MessageEvent) => onMessage(event);
    view.addEventListener("message", listener);
    return () => view.removeEventListener("message", listener);
  }, [view]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts changed shortcuts to the sandboxed page's window
  useEffect(() => {
    const target = shownFrame.current?.contentWindow;
    if (target) postMessageFrom(view, target, shortcuts.message);
  }, [view, shortcuts.message]);
  const setSelecting = useEffectEvent(
    (mode: Extract<DesignFrameCommand, { type: "select-mode" }>) => {
      if (!shown) return;
      tell(shownFrame.current, shown, mode);
      if (mode.enabled && chosen.current !== null)
        tell(shownFrame.current, shown, {
          type: "select",
          designId: chosen.current,
          again: true,
        });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the sandboxed page whether clicks choose and move elements; a page that loads later is told when it is ready
  useEffect(
    () => setSelecting({ type: "select-mode", enabled: selecting, movable, scale }),
    [selecting, movable, scale],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- swaps in a page whose first message never arrives
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => uncoverWhenFree(next), SWAP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [next]);

  useImperativeHandle(ref, () => ({
    readView: () => {
      if (viewport === null || shown?.key !== key) return null;
      const place = scrolls.current.get(source);
      return {
        width: viewport.width,
        height: viewport.height,
        scrollX: place?.x ?? 0,
        scrollY: place?.y ?? 0,
      };
    },
    previewTokens: (tokens) => {
      for (const [name, value] of Object.entries(tokens)) {
        if (value === null) previewed.current.delete(name);
        else previewed.current.set(name, value);
      }
      if (shown?.source === DRAFT)
        tell(shownFrame.current, shown, { type: "preview-tokens", tokens });
    },
    settleToken: (name, value) => {
      if (previewed.current.get(name) === value) previewed.current.delete(name);
    },
    clearSelection: () => {
      chosen.current = null;
      if (shown && selecting)
        tell(shownFrame.current, shown, { type: "select", designId: null, again: true });
    },
    select: (designId) => {
      chosen.current = designId;
      if (shown && selecting)
        tell(shownFrame.current, shown, { type: "select", designId, again: false });
    },
    step: (later) => {
      if (shown && movable) tell(shownFrame.current, shown, { type: "step", later });
    },
    note: (text) => {
      if (shown) tell(shownFrame.current, shown, { type: "note", text });
    },
  }));

  return (
    <div ref={box} className="cq-design-stage" data-device={device}>
      {failure !== null && shown?.key !== key ? (
        failure
      ) : viewport === null || shown === null ? (
        <div role="status" className="cq-design-loading">
          <Spinner aria-hidden="true" />
          <span className="sr-only">{gt`Loading the design`}</span>
        </div>
      ) : (
        <div
          className="cq-design-page"
          inert={inert}
          style={{
            width: Math.floor(viewport.width * viewport.scale),
            height: Math.floor(viewport.height * viewport.scale),
          }}
        >
          {/* The page on screen stays last: it paints on top, and moving it would reload it. */}
          {[next, shown].map((page) =>
            page === null ? null : (
              <iframe
                key={page.nonce}
                ref={page === shown ? shownFrame : nextFrame}
                src={page.src}
                title={title}
                // Never allow-same-origin: the opaque origin keeps the page out of the app's session.
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                className="cq-design-iframe"
                inert={page !== shown}
                aria-hidden={page !== shown || undefined}
                style={{
                  width: viewport.width,
                  height: viewport.height,
                  transform: `scale(${viewport.scale})`,
                }}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}
