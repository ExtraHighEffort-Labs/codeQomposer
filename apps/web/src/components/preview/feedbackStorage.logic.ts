import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  DesignElementId,
  DesignPinSource,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  sharedPins,
  type FeedbackAttempt,
  type FeedbackDraft,
  type FeedbackElement,
  type FeedbackHints,
  type FeedbackPin,
  type FeedbackReceipt,
  type FeedbackRect,
} from "./feedbackTypes";
import type { PreviewFrame } from "./previewFrame";

export const FEEDBACK_LIMITS = {
  srcChars: 14_000_000,
  totalSrcChars: 48_000_000,
  drafts: 8,
  draftRows: 200,
  receiptThreads: 100,
  receiptsPerThread: 50,
  removedIdsPerThread: 16,
  pins: 50,
  masks: 200,
  hints: 2_000,
  note: 8_000,
  attempts: 8,
  choices: 40_000,
} as const;

const VERSION = 1;

// The draft row keeps metadata and recently removed ids; the screenshot lives in its own row so edits skip rewriting it.
interface DraftRow {
  readonly v: typeof VERSION;
  readonly updatedAt: number;
  readonly removed: readonly string[];
  readonly draft: StoredDraft | null;
}

interface StoredDraft extends Omit<FeedbackDraft, "frame"> {
  readonly frame: Omit<PreviewFrame, "src">;
  readonly srcLength: number;
}

interface ImageRow {
  readonly v: typeof VERSION;
  readonly id: string;
  readonly src: string;
}

interface ReceiptsRow {
  readonly v: typeof VERSION;
  readonly updatedAt: number;
  readonly items: readonly FeedbackReceipt[];
}

export interface FeedbackRows {
  readonly draft: unknown;
  readonly receipts: unknown;
}

// undefined leaves a row alone, null deletes it.
export interface FeedbackWrite {
  readonly draft?: unknown;
  readonly image?: unknown;
  readonly receipts?: unknown;
}

export interface FeedbackSweep {
  readonly drafts: readonly string[];
  readonly receipts: readonly string[];
}

// Every method is one atomic transaction; decide runs inside it, after its reads.
export interface FeedbackBackend {
  read(key: string): Promise<FeedbackRows & { readonly image: unknown }>;
  update(key: string, decide: (rows: FeedbackRows) => FeedbackWrite): Promise<void>;
  sweep(
    decide: (
      drafts: ReadonlyMap<string, unknown>,
      receipts: ReadonlyMap<string, unknown>,
    ) => FeedbackSweep,
  ): Promise<void>;
}

type Unknowns = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Unknowns {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

function nullableText(value: unknown, max: number): value is string | null {
  return value === null || text(value, max);
}

function fraction(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

function count(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

function list<A>(value: unknown, max: number, read: (item: unknown) => A | null): A[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const items: A[] = [];
  for (const item of value) {
    const parsed = read(item);
    if (parsed === null) return null;
    items.push(parsed);
  }
  return items;
}

const isDesignPinSource = Schema.is(DesignPinSource);
const isDesignElementId = Schema.is(DesignElementId);

function readDesign(value: unknown): { design?: DesignPinSource } {
  return isDesignPinSource(value) ? { design: { number: value.number } } : {};
}

function readRect(value: unknown): FeedbackRect | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (!fraction(x) || !fraction(y) || !fraction(width) || !fraction(height)) return null;
  return { x, y, width, height };
}

function readElement(value: unknown): FeedbackElement | null {
  if (!isRecord(value) || !text(value.tag, 64) || !text(value.label, 512)) return null;
  const rect = readRect(value.rect);
  if (!rect || !isRecord(value.styles)) return null;
  const entries = Object.entries(value.styles);
  if (entries.length > 64) return null;
  const styles: Record<string, string> = {};
  for (const [key, style] of entries) {
    if (key.length > 64 || !text(style, 512)) return null;
    styles[key] = style;
  }
  const { designId } = value;
  return {
    tag: value.tag,
    label: value.label,
    rect,
    styles,
    ...(isDesignElementId(designId) ? { designId } : {}),
  };
}

function readPin(value: unknown): FeedbackPin | null {
  if (!isRecord(value) || !id(value.id) || !fraction(value.x) || !fraction(value.y)) return null;
  if (!text(value.note, FEEDBACK_LIMITS.note) || typeof value.hidden !== "boolean") return null;
  const element = value.element === null ? null : readElement(value.element);
  if (value.element !== null && !element) return null;
  const area = readRect(value.area);
  return {
    id: value.id,
    x: value.x,
    y: value.y,
    note: value.note,
    hidden: value.hidden,
    element,
    ...(area ? { area } : {}),
  };
}

function readAttempt(value: unknown): FeedbackAttempt | null {
  if (!isRecord(value) || !text(value.comment, COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS))
    return null;
  if (!text(value.choices, FEEDBACK_LIMITS.choices)) return null;
  const pins = list(value.pins, FEEDBACK_LIMITS.pins, readPin);
  return pins ? { comment: value.comment, pins, choices: value.choices } : null;
}

function readAttempts(value: unknown): { attempts?: readonly FeedbackAttempt[] } {
  const attempts = list(value, FEEDBACK_LIMITS.attempts, readAttempt);
  return attempts?.length ? { attempts } : {};
}

function readHints(value: unknown): FeedbackHints | null {
  if (!isRecord(value)) return null;
  const elements = list(value.elements, FEEDBACK_LIMITS.hints, readElement);
  const fields = list(value.fields, FEEDBACK_LIMITS.hints, readRect);
  return elements && fields ? { elements, fields } : null;
}

function withoutUserInfo(url: string) {
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  if (!parsed.username && !parsed.password) return url;
  parsed.username = "";
  parsed.password = "";
  return parsed.href;
}

function readFrameMeta(value: unknown): Omit<PreviewFrame, "src"> | null {
  if (
    !isRecord(value) ||
    !text(value.runtimeTabId, 1_024) ||
    !value.runtimeTabId ||
    !text(value.url, 8_192)
  )
    return null;
  if (!nullableText(value.title, 2_048)) return null;
  if (!count(value.width, 32_768) || !count(value.height, 32_768)) return null;
  if (value.width === 0 || value.height === 0) return null;
  return {
    runtimeTabId: value.runtimeTabId,
    url: withoutUserInfo(value.url),
    title: value.title,
    width: value.width,
    height: value.height,
  };
}

const IMAGE_SRC = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

function isImageSrc(value: unknown): value is string {
  return text(value, FEEDBACK_LIMITS.srcChars) && IMAGE_SRC.test(value);
}

function readDraftFields(value: unknown): Omit<StoredDraft, "frame" | "srcLength"> | null {
  if (!isRecord(value) || !id(value.id) || !nullableText(value.versionId, 128)) return null;
  if (value.versionNumber !== null && !count(value.versionNumber, Number.MAX_SAFE_INTEGER))
    return null;
  if (!nullableText(value.tabId, 128) || !text(value.capturedAt, 64)) return null;
  const { hideSensitive, includeAddress, includeElements } = value;
  if (
    typeof hideSensitive !== "boolean" ||
    typeof includeAddress !== "boolean" ||
    typeof includeElements !== "boolean"
  )
    return null;
  const hints = readHints(value.hints);
  const pins = list(value.pins, FEEDBACK_LIMITS.pins, readPin);
  const masks = list(value.masks, FEEDBACK_LIMITS.masks, readRect);
  if (!hints || !pins || !masks) return null;
  let delivery: FeedbackDraft["delivery"];
  if (value.delivery !== undefined) {
    if (!isRecord(value.delivery)) return null;
    const { sentAt, runId } = value.delivery;
    if (!text(sentAt, 64) || !nullableText(runId, 128)) return null;
    delivery = { sentAt, runId };
  }
  return {
    id: value.id,
    ...(delivery ? { delivery } : {}),
    ...readAttempts(value.attempts),
    versionId: value.versionId,
    versionNumber: value.versionNumber,
    ...readDesign(value.design),
    tabId: value.tabId,
    capturedAt: value.capturedAt,
    hints,
    pins,
    masks,
    hideSensitive,
    includeAddress,
    includeElements,
  };
}

// Rebuilds a draft from known fields only, so nothing else the caller attached reaches storage.
function readFeedbackDraft(value: unknown, knownImage?: string): FeedbackDraft | null {
  if (!isRecord(value) || !isRecord(value.frame)) return null;
  const src = value.frame.src;
  if (typeof src !== "string" || (src !== knownImage && !isImageSrc(src))) return null;
  const fields = readDraftFields(value);
  const frame = readFrameMeta(value.frame);
  return fields && frame ? { ...fields, frame: { ...frame, src } } : null;
}

function readFeedbackReceipt(value: unknown): FeedbackReceipt | null {
  if (!isRecord(value) || !id(value.id) || !nullableText(value.versionId, 128)) return null;
  if (value.versionNumber !== null && !count(value.versionNumber, Number.MAX_SAFE_INTEGER))
    return null;
  if (!text(value.sentAt, 64) || !nullableText(value.runId, 128)) return null;
  const pins = list(value.pins, FEEDBACK_LIMITS.pins, readPin);
  const accepted = list(value.accepted, FEEDBACK_LIMITS.pins, (item) => (id(item) ? item : null));
  if (!pins || !accepted) return null;
  const pinIds = list(value.pinIds, FEEDBACK_LIMITS.pins, (item) => (id(item) ? item : null));
  if (
    value.pinIds !== undefined &&
    (!pinIds ||
      pinIds.length !== pins.length ||
      new Set(pinIds).size !== pins.length ||
      pins.some((pin) => !pinIds.includes(pin.id)))
  )
    return null;
  return {
    id: value.id,
    ...(pinIds ? { pinIds } : {}),
    ...readAttempts(value.attempts),
    versionId: value.versionId,
    versionNumber: value.versionNumber,
    ...readDesign(value.design),
    pins,
    sentAt: value.sentAt,
    runId: value.runId,
    accepted,
  };
}

/** The pins as this draft hands them over. */
export function deliveredPins(
  draft: Pick<FeedbackDraft, "pins" | "includeElements">,
): readonly FeedbackPin[] {
  const pins = sharedPins(draft.pins);
  return draft.includeElements ? pins : pins.map((pin) => ({ ...pin, element: null }));
}

export function feedbackReceipt(
  draft: Omit<FeedbackDraft, "frame">,
  delivery: NonNullable<FeedbackDraft["delivery"]>,
): FeedbackReceipt {
  const pins = deliveredPins(draft);
  const { attempts = [] } = draft;
  const uncertain = new Set(attempts.map(({ comment }) => comment)).size > 1;
  return {
    id: draft.id,
    pinIds: pins.map((pin) => pin.id),
    ...(uncertain ? { attempts } : {}),
    versionId: draft.versionId,
    versionNumber: draft.versionNumber,
    ...(draft.design ? { design: draft.design } : {}),
    pins,
    sentAt: delivery.sentAt,
    runId: delivery.runId,
    accepted: [],
  };
}

function readStoredDraft(value: unknown): StoredDraft | null {
  if (!isRecord(value) || !count(value.srcLength, FEEDBACK_LIMITS.srcChars)) return null;
  const fields = readDraftFields(value);
  const frame = readFrameMeta(value.frame);
  return fields && frame ? { ...fields, frame, srcLength: value.srcLength } : null;
}

function readDraftRow(value: unknown): DraftRow {
  const empty: DraftRow = { v: VERSION, updatedAt: 0, removed: [], draft: null };
  if (!isRecord(value) || value.v !== VERSION || typeof value.updatedAt !== "number") return empty;
  const removed = list(value.removed, FEEDBACK_LIMITS.removedIdsPerThread, (item) =>
    id(item) ? item : null,
  );
  return {
    v: VERSION,
    updatedAt: value.updatedAt,
    removed: removed ?? [],
    draft: value.draft === null ? null : readStoredDraft(value.draft),
  };
}

function readReceiptsRow(value: unknown): ReceiptsRow {
  if (!isRecord(value) || value.v !== VERSION || !Array.isArray(value.items)) {
    return { v: VERSION, updatedAt: 0, items: [] };
  }
  const items = value.items
    .slice(-FEEDBACK_LIMITS.receiptsPerThread)
    .map(readFeedbackReceipt)
    .filter((item) => item !== null);
  return { v: VERSION, updatedAt: Number(value.updatedAt) || 0, items };
}

function withRemoved(removed: readonly string[], draftId: string) {
  return [...removed.filter((item) => item !== draftId), draftId].slice(
    -FEEDBACK_LIMITS.removedIdsPerThread,
  );
}

function planFeedbackSweep(
  drafts: ReadonlyMap<string, unknown>,
  receipts: ReadonlyMap<string, unknown>,
  keep: string | null,
): FeedbackSweep {
  const dropDrafts = new Set<string>();
  const rows = [...drafts]
    .map(([key, value]) => ({ key, row: readDraftRow(value) }))
    .toSorted(
      (a, b) =>
        Number(b.key === keep) - Number(a.key === keep) || b.row.updatedAt - a.row.updatedAt,
    );
  let kept = 0;
  let chars = 0;
  for (const { key, row } of rows) {
    if (!row.draft) continue;
    kept += 1;
    chars += row.draft.srcLength;
    if (key !== keep && (kept > FEEDBACK_LIMITS.drafts || chars > FEEDBACK_LIMITS.totalSrcChars)) {
      dropDrafts.add(key);
    }
  }
  for (const { key } of rows.slice(FEEDBACK_LIMITS.draftRows)) {
    if (key !== keep) dropDrafts.add(key);
  }
  const dropReceipts = [...receipts]
    .map(([key, value]) => ({ key, row: readReceiptsRow(value) }))
    .toSorted(
      (a, b) =>
        Number(b.key === keep) - Number(a.key === keep) || b.row.updatedAt - a.row.updatedAt,
    )
    .slice(FEEDBACK_LIMITS.receiptThreads)
    .map(({ key }) => key)
    .filter((key) => key !== keep);
  return { drafts: [...dropDrafts], receipts: dropReceipts };
}

export function createFeedbackStorage(backend: FeedbackBackend, now: () => number = Date.now) {
  const tails = new Map<string, Promise<unknown>>();
  const writtenSrc = new Map<string, { readonly id: string; readonly src: string }>();

  function withReceipt(rows: FeedbackRows, receipt: FeedbackReceipt): ReceiptsRow {
    const items = readReceiptsRow(rows.receipts).items.filter((item) => item.id !== receipt.id);
    return {
      v: VERSION,
      updatedAt: now(),
      items: [...items, receipt].slice(-FEEDBACK_LIMITS.receiptsPerThread),
    };
  }

  function serialize<A>(key: string, task: () => Promise<A>): Promise<A> {
    const run = (tails.get(key) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => undefined);
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  }

  // Bounding storage is housekeeping: the save it follows has already committed, and the next sweep retries.
  function sweep(keep: string) {
    return backend
      .sweep((drafts, receipts) => {
        const drop = planFeedbackSweep(drafts, receipts, keep);
        for (const key of drop.drafts) writtenSrc.delete(key);
        return drop;
      })
      .catch(() => undefined);
  }

  function loadFeedbackDraft(ref: ScopedThreadRef): Promise<FeedbackDraft | null> {
    const key = scopedThreadKey(ref);
    return serialize(key, async () => {
      const rows = await backend.read(key);
      const stored = readDraftRow(rows.draft).draft;
      const image = rows.image;
      if (!stored || !isRecord(image) || image.v !== VERSION || image.id !== stored.id) return null;
      if (typeof image.src !== "string" || image.src.length !== stored.srcLength) return null;
      const { srcLength: _, ...draft } = stored;
      const loaded = readFeedbackDraft({ ...draft, frame: { ...draft.frame, src: image.src } });
      if (loaded) writtenSrc.set(key, { id: loaded.id, src: loaded.frame.src });
      return loaded;
    });
  }

  function saveFeedbackDraft(ref: ScopedThreadRef, input: FeedbackDraft): Promise<void> {
    const key = scopedThreadKey(ref);
    const draft = readFeedbackDraft(input, writtenSrc.get(key)?.src);
    if (!draft) return Promise.reject(new Error("Preview feedback draft is not valid to keep."));
    return serialize(key, async () => {
      const { src, ...frame } = draft.frame;
      const written = writtenSrc.get(key);
      let wroteImage = false;
      await backend.update(key, (rows) => {
        wroteImage = false;
        const row = readDraftRow(rows.draft);
        if (row.removed.includes(draft.id)) return {};
        const current = row.draft;
        if (current?.delivery && current.id === draft.id) return {};
        const sameImage =
          current?.id === draft.id &&
          current.srcLength === src.length &&
          written?.id === draft.id &&
          written.src === src;
        const removed =
          current && current.id !== draft.id ? withRemoved(row.removed, current.id) : row.removed;
        const next: DraftRow = {
          v: VERSION,
          updatedAt: now(),
          removed,
          draft: { ...draft, frame, srcLength: src.length },
        };
        wroteImage = !sameImage;
        if (sameImage) return { draft: next };
        const image: ImageRow = { v: VERSION, id: draft.id, src };
        if (
          current?.delivery &&
          !readReceiptsRow(rows.receipts).items.some((item) => item.id === current.id)
        ) {
          return {
            draft: next,
            image,
            receipts: withReceipt(rows, feedbackReceipt(current, current.delivery)),
          };
        }
        return { draft: next, image };
      });
      if (!wroteImage) return;
      writtenSrc.set(key, { id: draft.id, src });
      await sweep(key);
    });
  }

  function removeFeedbackDraft(ref: ScopedThreadRef, draftId: string): Promise<void> {
    const key = scopedThreadKey(ref);
    return serialize(key, async () => {
      await backend.update(key, (rows) => {
        const row = readDraftRow(rows.draft);
        const matches = row.draft?.id === draftId;
        const next: DraftRow = {
          v: VERSION,
          updatedAt: now(),
          removed: withRemoved(row.removed, draftId),
          draft: matches ? null : row.draft,
        };
        return matches ? { draft: next, image: null } : { draft: next };
      });
      if (writtenSrc.get(key)?.id === draftId) writtenSrc.delete(key);
    });
  }

  function loadFeedbackReceipts(ref: ScopedThreadRef): Promise<readonly FeedbackReceipt[]> {
    const key = scopedThreadKey(ref);
    return serialize(key, async () => readReceiptsRow((await backend.read(key)).receipts).items);
  }

  function saveFeedbackReceipt(ref: ScopedThreadRef, input: FeedbackReceipt): Promise<void> {
    const key = scopedThreadKey(ref);
    const receipt = readFeedbackReceipt(input);
    if (!receipt)
      return Promise.reject(new Error("Preview feedback receipt is not valid to keep."));
    return serialize(key, async () => {
      await backend.update(key, (rows) => ({ receipts: withReceipt(rows, receipt) }));
      await sweep(key);
    });
  }

  // Forgets every draft and receipt whose thread key matches, e.g. one environment's data.
  async function clearFeedback(matches: (key: string) => boolean): Promise<void> {
    await Promise.all([...tails].filter(([key]) => matches(key)).map(([, tail]) => tail));
    for (const key of writtenSrc.keys()) if (matches(key)) writtenSrc.delete(key);
    await backend.sweep((drafts, receipts) => ({
      drafts: [...drafts.keys()].filter(matches),
      receipts: [...receipts.keys()].filter(matches),
    }));
  }

  return {
    loadFeedbackDraft,
    saveFeedbackDraft,
    removeFeedbackDraft,
    loadFeedbackReceipts,
    saveFeedbackReceipt,
    clearFeedback,
  };
}
