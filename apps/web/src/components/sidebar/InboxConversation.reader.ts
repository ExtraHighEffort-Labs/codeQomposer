import { stepThreadFindIndex } from "../chat/threadFind";
import { collectThreadFindRanges } from "../chat/threadFindHighlights";

// Named apart from the chat's own find, which can still be open behind the Inbox.
const MATCHES = "fi-chat-matches";
const CURRENT = "fi-chat-current";
// Blink rebuilds every painted range on each DOM change, so only the ones near the current are.
const PAINTED = 800;
/** Room the find bar takes at the top of the conversation. */
const BAR = 64;

/** The chat behind the Inbox can hold the same message, so ids here get their own prefix. */
export const rowId = (id: string) => `inbox:${id}`;

const IDLE = { query: "", total: 0, index: 0, moves: 0 };

/** Scrolls one conversation: holds the reader's place, and finds and marks words in it. */
export function createConversationReader() {
  let stream: HTMLElement | null = null;
  let found: ReturnType<typeof collectThreadFindRanges> = [];
  // `moves` counts the reader's own searches and steps, the only ones worth announcing.
  let state = IDLE;
  let observer: MutationObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let opening = false;
  let top = "";
  const listeners = new Set<() => void>();

  function set(next: typeof IDLE) {
    state = next;
    for (const listener of listeners) listener();
  }

  function paint() {
    const current = found[state.index];
    stream?.querySelector("[data-found]")?.removeAttribute("data-found");
    current?.range.startContainer.parentElement
      ?.closest("[data-timeline-row-id]")
      ?.setAttribute("data-found", "");
    if (typeof Highlight === "undefined") return;
    if (!current) {
      CSS.highlights.delete(MATCHES);
      CSS.highlights.delete(CURRENT);
      return;
    }
    const start = Math.max(0, state.index - PAINTED / 2);
    const near = found.slice(start, start + PAINTED).filter((one) => one !== current);
    CSS.highlights.set(MATCHES, new Highlight(...near.map((one) => one.range)));
    CSS.highlights.set(CURRENT, new Highlight(current.range));
  }

  function show() {
    const range = found[state.index]?.range;
    const words = range?.startContainer.parentElement;
    if (!stream || !range || !words) return;
    let fold = words.closest("[hidden]");
    while (fold && stream.contains(fold)) {
      fold.dispatchEvent(new Event("beforematch"));
      fold = fold.parentElement?.closest("[hidden]") ?? null;
    }
    // Brings a match inside a wide table or code block into view sideways.
    words.scrollIntoView({ block: "nearest", inline: "nearest" });
    const view = stream.getBoundingClientRect();
    const match = range.getBoundingClientRect();
    opening = match.height === 0;
    if (!opening && (match.top < view.top + BAR || match.bottom > view.bottom - 24))
      stream.scrollTop += match.top - view.top - view.height / 3;
  }

  /** Messages can arrive or unfold while the bar is open. The reader stays on the same match. */
  function refresh() {
    timer = undefined;
    const kept = found[state.index];
    found = stream ? collectThreadFindRanges(stream, state.query) : [];
    const same = found.findIndex(
      (one) => one.rowId === kept?.rowId && one.occurrence === kept.occurrence,
    );
    const index = same === -1 ? Math.min(state.index, Math.max(0, found.length - 1)) : same;
    if (index !== state.index || found.length !== state.total)
      set({ ...state, index, total: found.length });
    paint();
    if (opening) show();
  }

  function stop() {
    observer?.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = undefined;
    found = [];
    opening = false;
  }

  function clear() {
    stop();
    if (state.query) set({ ...IDLE, moves: state.moves });
    paint();
  }

  return {
    attach(element: HTMLElement | null) {
      stream = element;
      return () => {
        clear();
        stream = null;
        top = "";
      };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => state,
    focus() {
      stream?.focus({ preventScroll: true });
    },
    /** Names the first message shown. Browsers hold the reader's place when it changes, except at the very top. */
    startsAt(first: string) {
      const before = top;
      top = first;
      if (!stream || !before || before === first) return;
      const { activeElement, body } = stream.ownerDocument;
      // The button that asked for them can be gone, and the Inbox needs focus inside for Escape.
      if (activeElement === body) stream.focus({ preventScroll: true });
      if (stream.scrollTop > 0 && CSS.supports("overflow-anchor", "auto")) return;
      const rows = [...stream.querySelectorAll("[data-timeline-row-id]")];
      const edge = (id: string) =>
        rows
          .find((row) => row.getAttribute("data-timeline-row-id") === rowId(id))
          ?.getBoundingClientRect().top ?? 0;
      stream.scrollTop += edge(before) - edge(first);
    },
    search(query: string) {
      if (!stream) return;
      stop();
      const typed = query.trim() ? query : "";
      found = collectThreadFindRanges(stream, typed);
      const { top } = stream.getBoundingClientRect();
      const next = found.findIndex(({ range }) => range.getBoundingClientRect().bottom > top);
      set({
        query,
        total: found.length,
        index: next === -1 ? Math.max(0, found.length - 1) : next,
        moves: state.moves + 1,
      });
      paint();
      show();
      if (!typed) return;
      observer = new MutationObserver(() => {
        timer ??= setTimeout(refresh, 120);
      });
      observer.observe(stream, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["hidden"],
      });
    },
    step(delta: number) {
      if (found.length === 0) return;
      set({
        ...state,
        index: stepThreadFindIndex(state.index, found.length, delta),
        moves: state.moves + 1,
      });
      paint();
      show();
    },
    clear,
  };
}

export type ConversationReader = ReturnType<typeof createConversationReader>;

/** Opens a conversation with what waits on screen: whole if it fits, else from its top. */
export function startAtRequest(talk: HTMLElement | null) {
  const stream = talk?.parentElement;
  if (!talk || !stream) return;
  const request = talk.querySelector('[data-part="request"]');
  if (!request) {
    stream.scrollTop = stream.scrollHeight;
    return;
  }
  const view = stream.getBoundingClientRect();
  const card = request.getBoundingClientRect();
  const gap = 24;
  stream.scrollTop +=
    card.height + gap * 2 > view.height
      ? card.top - view.top - gap
      : card.bottom - view.bottom + gap;
}
