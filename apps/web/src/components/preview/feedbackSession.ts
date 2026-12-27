import type {
  DesignPinSource,
  PreviewAnnotationContextRecord,
  PreviewVersion,
  RunId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createStore } from "zustand";
import { randomUUID } from "~/lib/utils";
import { type AcceptedFeedback, unansweredFeedback } from "../chat/reviewedFeedbackSend";
import type { CompareFeedback } from "./compareTypes";
import { elementAt, movedPin, type PinPlace, placeOf, withArea, withPlace } from "./feedbackAreas";
import {
  loadFeedbackDraft,
  loadFeedbackReceipts,
  removeFeedbackDraft,
  saveFeedbackDraft,
  saveFeedbackReceipt,
} from "./feedbackStorage";
import { deliveredPins, FEEDBACK_LIMITS, feedbackReceipt } from "./feedbackStorage.logic";
import { receiptAsSent } from "./FeedbackResults.logic";
import type {
  FeedbackDraft,
  FeedbackHints,
  FeedbackPin,
  FeedbackReceipt,
  FeedbackRect,
} from "./feedbackTypes";
import { prepareFeedback, safeFeedbackAddress } from "./prepareFeedback";
import type { PreviewFrame } from "./previewFrame";

interface Session {
  ready: boolean;
  draft: FeedbackDraft | null;
  mode: "edit" | "resume" | "review";
  selected: string | null;
  showPins: boolean;
  removed: { pin: FeedbackPin; index: number } | null;
  /** Earlier places of pins whose area changed since the last removal, newest last. */
  reshaped: readonly { readonly id: string; readonly place: PinPlace }[];
  receipts: readonly FeedbackReceipt[];
  saved: boolean;
  storageError: boolean;
  busy: boolean;
  error: string | null;
  prepared: CompareFeedback | null;
}

export type FeedbackSubmit = (payload: CompareFeedback, send: boolean) => Promise<RunId | null>;

/**
 * What a retry turned out to be: `earlier` when the server had already kept a different version,
 * `unclear` when it may have. Null when this review is what went, or nothing did.
 */
export type FeedbackRetry = "earlier" | "unclear" | null;

export interface FeedbackSource {
  readonly frame: PreviewFrame;
  readonly tabId: string | null;
  readonly version: PreviewVersion | null;
  /** Set when the frame is a design; `snapshotId` is null for its working draft. */
  readonly design?: DesignPinSource & { readonly snapshotId: string | null };
  readonly hints?: FeedbackHints;
  readonly pins?: readonly FeedbackPin[];
}

const closed = {
  draft: null,
  mode: "resume",
  selected: null,
  showPins: true,
  removed: null,
  reshaped: [],
  saved: false,
  busy: false,
  error: null,
  prepared: null,
} as const;

const KEPT_PLACES = 50;

// A conversation can remount before delivery and its local receipt have committed.
const deliveries = new Map<string, Promise<void>>();
// When IndexedDB refuses both writes, keep only the acknowledgement for the matching saved draft.
const acknowledgements = new Map<string, Pick<FeedbackReceipt, "id" | "runId" | "sentAt">>();

export function createFeedbackSession(
  ref: ScopedThreadRef,
  accepted: (id: string) => AcceptedFeedback | null = () => null,
) {
  const key = scopedThreadKey(ref);
  const store = createStore<Session>(() => ({
    ...closed,
    ready: false,
    receipts: [],
    storageError: false,
  }));
  const read = store.getState;
  const set = store.setState;
  let loading: Promise<void> | undefined;
  let preparation = 0;

  async function restore() {
    await deliveries.get(key);
    const [draftResult, history] = await Promise.allSettled([
      loadFeedbackDraft(ref),
      loadFeedbackReceipts(ref),
    ]);
    const receipts = history.status === "fulfilled" ? history.value : [];
    const draft = draftResult.status === "fulfilled" ? draftResult.value : null;
    const filed = receipts.some((item) => item.id === draft?.id);
    const ack = acknowledgements.get(key);
    const delivery = draft?.delivery ?? (ack && ack.id === draft?.id ? ack : undefined);
    if (ack && draftResult.status === "fulfilled" && (filed || ack.id !== draft?.id)) {
      acknowledgements.delete(key);
    }
    const pending = draft?.pins.length && !filed && !delivery ? draft : null;
    set({
      receipts,
      draft: pending,
      saved: !!pending,
      storageError: draftResult.status === "rejected" || history.status === "rejected",
    });
    if (draft && delivery && !filed) await fileDelivery(draft, delivery);
    set({ ready: true });
  }

  function persist(draft: FeedbackDraft) {
    const write = saveFeedbackDraft(ref, draft);
    void write.then(
      () => {
        if (read().draft === draft) set({ saved: true, storageError: false });
      },
      () => {
        if (read().draft === draft) set({ saved: false, storageError: true });
      },
    );
  }

  function start({ frame, tabId, version, design, hints, pins }: FeedbackSource) {
    const current = read();
    if (
      !current.ready ||
      current.busy ||
      current.draft ||
      (version && version.threadId !== ref.threadId)
    )
      return false;
    const url = safeFeedbackAddress(frame.url);
    const draft: FeedbackDraft = {
      id: randomUUID(),
      frame: { ...frame, url, title: null },
      tabId,
      versionId: design ? design.snapshotId : (version?.id ?? null),
      versionNumber: version?.version ?? null,
      ...(design ? { design: { number: design.number } } : {}),
      capturedAt: new Date().toISOString(),
      hints: hints ?? { elements: [], fields: [] },
      pins: pins ?? [],
      masks: [],
      hideSensitive: true,
      includeAddress: url !== "about:blank",
      includeElements: !!hints?.elements.length,
    };
    set({ ...closed, mode: "edit", draft });
    if (draft.pins.length) persist(draft);
    return true;
  }

  function edit(draft: FeedbackDraft, extra: Partial<Session> = {}) {
    const current = read();
    if (current.busy || current.draft?.id !== draft.id || current.draft.frame !== draft.frame)
      return;
    set({ draft, saved: false, prepared: null, error: null, ...extra });
    persist(draft);
  }

  function changePin(id: string, change: (pin: FeedbackPin) => FeedbackPin) {
    const { draft, mode } = read();
    if (!draft || mode !== "edit") return;
    edit({ ...draft, pins: draft.pins.map((pin) => (pin.id === id ? change(pin) : pin)) });
  }

  function reshape(id: string, change: (pin: FeedbackPin, hints: FeedbackHints) => FeedbackPin) {
    const { draft, mode, reshaped } = read();
    const pin = draft?.pins.find((item) => item.id === id);
    if (!draft || !pin || mode !== "edit") return;
    const next = change(pin, draft.hints);
    if (next === pin) return;
    edit(
      { ...draft, pins: draft.pins.map((item) => (item === pin ? next : item)) },
      pin.area || next.area
        ? { reshaped: [...reshaped.slice(1 - KEPT_PLACES), { id, place: placeOf(pin) }] }
        : {},
    );
  }

  function place(x: number, y: number, area?: FeedbackRect) {
    const { draft, mode } = read();
    if (!draft || mode !== "edit" || draft.pins.length >= FEEDBACK_LIMITS.pins) return;
    const { elements } = draft.hints;
    const spot: FeedbackPin = {
      id: randomUUID(),
      x,
      y,
      note: "",
      hidden: false,
      element: elementAt(elements, { x, y }),
    };
    const pin = area ? withArea(spot, area, elements) : spot;
    edit({ ...draft, pins: [...draft.pins, pin] }, { selected: pin.id, showPins: true });
  }
  function move(id: string, x: number, y: number) {
    reshape(id, (pin, { elements }) => movedPin(pin, { x, y }, elements));
  }
  /** Sets the area a pin's note is about, or takes it away with null. */
  function mark(id: string, area: FeedbackRect | null) {
    reshape(id, (pin, { elements }) => withArea(pin, area, elements));
  }
  function remove(id: string) {
    const { draft, selected, mode } = read();
    if (!draft || mode !== "edit") return;
    const index = draft.pins.findIndex((p) => p.id === id);
    const pin = draft.pins[index];
    if (!pin) return;
    edit(
      { ...draft, pins: draft.pins.filter((item) => item.id !== id) },
      { removed: { pin, index }, reshaped: [], selected: selected === id ? null : selected },
    );
  }
  function undo() {
    const { draft, removed, reshaped, mode } = read();
    const last = reshaped.at(-1);
    if (draft && last && mode === "edit") {
      const pins = draft.pins.map((pin) => (pin.id === last.id ? withPlace(pin, last.place) : pin));
      edit({ ...draft, pins }, { reshaped: reshaped.slice(0, -1) });
      return;
    }
    if (!draft || !removed || mode !== "edit" || draft.pins.length >= FEEDBACK_LIMITS.pins) return;
    const pins = draft.pins.slice();
    pins.splice(removed.index, 0, removed.pin);
    edit({ ...draft, pins }, { selected: removed.pin.id, removed: null });
  }

  function discard(id: string) {
    const { draft, busy } = read();
    if (busy || !draft || draft.id !== id) return;
    set(closed);
    void removeFeedbackDraft(ref, id).catch(() => set({ storageError: true }));
  }
  function pause() {
    const { draft, busy } = read();
    if (!draft || busy) return;
    if (!draft.pins.length) discard(draft.id);
    else set({ mode: "resume", selected: null, prepared: null, error: null });
  }
  function resume() {
    if (read().draft && !read().busy) set({ mode: "edit", prepared: null, error: null });
  }

  async function review(draft: FeedbackDraft, failure: string) {
    const current = read();
    if (
      current.busy ||
      !current.draft ||
      current.draft.id !== draft.id ||
      draft.frame !== current.draft.frame
    )
      return;
    if (draft !== current.draft) edit(draft, { reshaped: [] });
    const ticket = ++preparation;
    set({ mode: "review", prepared: null, error: null });
    const valid = () =>
      ticket === preparation && read().draft === draft && read().mode === "review";
    try {
      const prepared = await prepareFeedback(draft);
      if (valid()) set({ prepared });
    } catch (err) {
      if (valid()) set({ error: err instanceof Error ? err.message : failure });
    }
  }

  async function keepReceipt(receipt: FeedbackReceipt) {
    const rest = read().receipts.filter((entry) => entry.id !== receipt.id);
    set({ receipts: [receipt, ...rest].slice(0, FEEDBACK_LIMITS.receiptsPerThread) });
    try {
      await saveFeedbackReceipt(ref, receipt);
      return true;
    } catch {
      set({ storageError: true });
      return false;
    }
  }

  async function fileDelivery(
    draft: FeedbackDraft,
    delivery: NonNullable<FeedbackDraft["delivery"]>,
    record?: PreviewAnnotationContextRecord,
  ) {
    let receipt = feedbackReceipt(draft, delivery);
    if (record && draft.attempts) {
      const uncertain = { ...receipt, attempts: draft.attempts };
      receipt = receiptAsSent(uncertain, record) ?? uncertain;
    }
    if (await keepReceipt(receipt)) {
      acknowledgements.delete(key);
      await removeFeedbackDraft(ref, draft.id).catch(() => set({ storageError: true }));
    } else if (!draft.delivery) {
      // Reopening may retry storage, never the already acknowledged submission.
      try {
        await saveFeedbackDraft(ref, { ...draft, delivery });
        acknowledgements.delete(key);
      } catch {
        acknowledgements.set(key, { ...delivery, id: draft.id });
      }
    }
  }

  async function deliver(
    payload: CompareFeedback,
    send: boolean,
    submit: FeedbackSubmit,
    failure: string,
  ): Promise<FeedbackRetry> {
    const { draft, mode, busy, prepared } = read();
    if (
      !draft ||
      busy ||
      deliveries.has(key) ||
      mode !== "review" ||
      !prepared ||
      prepared !== payload ||
      payload.annotation.id !== draft.id
    )
      return null;
    const done = Promise.withResolvers<void>();
    deliveries.set(key, done.promise);
    const { comment } = prepared.annotation;
    const { masks, hideSensitive, includeAddress, includeElements } = draft;
    const choices = JSON.stringify([masks, hideSensitive, includeAddress, includeElements]);
    const earlier = (draft.attempts ?? []).filter(
      (attempt) => attempt.comment !== comment || attempt.choices !== choices,
    );
    const sending: FeedbackDraft = {
      ...draft,
      attempts: [...earlier, { comment, pins: deliveredPins(draft), choices }].slice(
        -FEEDBACK_LIMITS.attempts,
      ),
    };
    const unanswered = unansweredFeedback(draft.id);
    set({ draft: sending, busy: true, error: null });
    // Kept before sending, so a reload mid-send still knows what may have arrived.
    if (send) persist(sending);
    try {
      const arrived = () => (send ? accepted(draft.id) : null);
      let found = arrived();
      const runId = found ? found.runId : await submit(prepared, send);
      found ??= arrived();
      await fileDelivery(
        sending,
        { runId: runId ?? found?.runId ?? null, sentAt: new Date().toISOString() },
        found?.record,
      );
      set(closed);
      if (found && found.record.comment !== comment) return "earlier";
      const rivals = found ? earlier.filter((attempt) => attempt.comment === comment) : earlier;
      return send && rivals.length > 0 ? "unclear" : null;
    } catch (err) {
      if (read().draft === sending) {
        const latest = unansweredFeedback(draft.id);
        const mayHaveArrived = latest !== undefined && latest !== unanswered;
        set({
          draft: mayHaveArrived ? sending : draft,
          busy: false,
          error: err instanceof Error ? err.message : failure,
        });
        if (send && !mayHaveArrived) persist(draft);
      }
      return null;
    } finally {
      deliveries.delete(key);
      done.resolve();
    }
  }

  return {
    ref,
    store,
    load: () => (loading ??= restore()),
    start,
    place,
    move,
    mark,
    remove,
    undo,
    discard,
    pause,
    resume,
    changePin,
    review,
    deliver,
    keepReceipt,
  };
}
