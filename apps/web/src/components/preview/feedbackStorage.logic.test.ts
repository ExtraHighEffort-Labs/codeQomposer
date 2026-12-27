import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createFeedbackStorage,
  FEEDBACK_LIMITS,
  feedbackReceipt,
  type FeedbackBackend,
  type FeedbackWrite,
} from "./feedbackStorage.logic";
import type { FeedbackDraft, FeedbackReceipt } from "./feedbackTypes";

const ref = (env: string, thread: string) => ({
  environmentId: EnvironmentId.make(env),
  threadId: ThreadId.make(thread),
});
const threadA = ref("env-1", "thread-a");

const SRC = "data:image/png;base64,iVBORw0KGgo=";

function draft(id: string, overrides: Partial<FeedbackDraft> = {}): FeedbackDraft {
  return {
    id,
    frame: {
      runtimeTabId: "tab-1",
      url: "http://localhost:5173/pricing",
      title: "Pricing",
      src: SRC,
      width: 1280,
      height: 800,
    },
    versionId: "v-3",
    versionNumber: 3,
    tabId: "tab-1",
    capturedAt: "2026-12-18T10:00:00.000Z",
    hints: { elements: [], fields: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }] },
    pins: [
      {
        id: "pin-1",
        x: 0.5,
        y: 0.25,
        note: "Make this bolder",
        hidden: false,
        element: null,
        area: { x: 0.5, y: 0.25, width: 0.2, height: 0.1 },
      },
    ],
    masks: [],
    hideSensitive: true,
    includeAddress: false,
    includeElements: true,
    ...overrides,
  };
}

function receipt(id: string): FeedbackReceipt {
  return {
    id,
    versionId: "v-3",
    versionNumber: 3,
    pins: draft("d").pins,
    sentAt: "2026-12-18T10:05:00.000Z",
    runId: null,
    accepted: ["pin-1"],
  };
}

type Store = Map<string, unknown>;
interface ImageRow {
  readonly id: string;
  readonly src: string;
}

// Stands in for IndexedDB: each call clones in and out and applies its writes all at once.
function memoryBackend() {
  const stores = { draft: new Map(), image: new Map(), receipts: new Map() } satisfies Record<
    string,
    Store
  >;
  const imageWrites: string[] = [];
  let failNext = false;
  const put = (store: Store, key: string, value: unknown) => {
    if (value === null) store.delete(key);
    else if (value !== undefined) store.set(key, structuredClone(value));
  };
  const backend: FeedbackBackend = {
    async read(key) {
      return structuredClone({
        draft: stores.draft.get(key),
        image: stores.image.get(key),
        receipts: stores.receipts.get(key),
      });
    },
    async update(key, decide) {
      await Promise.resolve();
      if (failNext) {
        failNext = false;
        throw new Error("QuotaExceededError");
      }
      const write: FeedbackWrite = decide(
        structuredClone({ draft: stores.draft.get(key), receipts: stores.receipts.get(key) }),
      );
      put(stores.draft, key, write.draft);
      put(stores.image, key, write.image);
      put(stores.receipts, key, write.receipts);
      if (write.image) imageWrites.push(key);
    },
    async sweep(decide) {
      const drop = decide(structuredClone(stores.draft), structuredClone(stores.receipts));
      for (const key of drop.drafts) {
        stores.draft.delete(key);
        stores.image.delete(key);
      }
      for (const key of drop.receipts) stores.receipts.delete(key);
    },
  };
  return {
    backend,
    stores,
    imageWrites,
    failNextUpdate: () => {
      failNext = true;
    },
  };
}

function setup() {
  const memory = memoryBackend();
  let clock = 0;
  const storage = createFeedbackStorage(memory.backend, () => ++clock);
  return { ...memory, storage };
}

describe("feedback storage", () => {
  it("restores the exact screenshot and edits, keeping only known fields", async () => {
    const { storage } = setup();
    const saved = {
      ...draft("d1"),
      headers: { cookie: "secret" },
      frame: { ...draft("d1").frame, url: "https://me:pw@example.test/a?b=1" },
    };
    await storage.saveFeedbackDraft(threadA, saved);

    const loaded = await storage.loadFeedbackDraft(threadA);

    expect(loaded).toEqual({
      ...draft("d1"),
      frame: { ...draft("d1").frame, url: "https://example.test/a?b=1" },
    });
    expect(loaded?.frame.src).toBe(SRC);
    expect(await storage.loadFeedbackDraft(ref("env-1", "thread-b"))).toBeNull();
  });

  it("keeps which design and element a pin is on, through a reload and into its receipt", async () => {
    const { storage } = setup();
    const element = {
      tag: "section",
      label: "hero",
      rect: { x: 0, y: 0, width: 1, height: 0.5 },
      styles: {},
      designId: "hero",
    };
    const pins = [{ ...draft("d").pins[0]!, element }];
    const saved = draft("d2", { pins, versionNumber: null, design: { number: 2 } });
    await storage.saveFeedbackDraft(threadA, saved);
    expect(await storage.loadFeedbackDraft(threadA)).toEqual(saved);

    const sent = feedbackReceipt(saved, { runId: null, sentAt: "2026-12-18T10:05:00.000Z" });
    await storage.saveFeedbackReceipt(threadA, sent);
    expect(await storage.loadFeedbackReceipts(threadA)).toEqual([sent]);
    expect(sent).toMatchObject({ design: { number: 2 }, pins });
  });

  it("writes the screenshot once per draft, not on every edit", async () => {
    const { storage, imageWrites } = setup();
    for (const note of ["M", "Ma", "Mak", "Make it pop"]) {
      void storage.saveFeedbackDraft(
        threadA,
        draft("d1", { pins: [{ ...draft("d1").pins[0]!, note }] }),
      );
    }
    await storage.saveFeedbackDraft(threadA, draft("d2"));

    expect(imageWrites).toEqual([scopedThreadKey(threadA), scopedThreadKey(threadA)]);
    expect((await storage.loadFeedbackDraft(threadA))?.id).toBe("d2");
  });

  it.each([
    {
      name: "removing a replaced draft keeps the new one",
      run: async (s: ReturnType<typeof setup>["storage"]) => {
        await s.saveFeedbackDraft(threadA, draft("old"));
        await s.saveFeedbackDraft(threadA, draft("new"));
        await s.removeFeedbackDraft(threadA, "old");
      },
      expected: "new",
    },
    {
      name: "a late save of a sent draft does not bring it back",
      run: async (s: ReturnType<typeof setup>["storage"]) => {
        await s.saveFeedbackDraft(threadA, draft("sent"));
        await s.removeFeedbackDraft(threadA, "sent");
        await s.saveFeedbackDraft(threadA, draft("sent"));
      },
      expected: null,
    },
    {
      name: "a late save of a replaced draft does not overwrite the new one",
      run: async (s: ReturnType<typeof setup>["storage"]) => {
        await s.saveFeedbackDraft(threadA, draft("old"));
        await s.saveFeedbackDraft(threadA, draft("new"));
        await s.saveFeedbackDraft(threadA, draft("old", { pins: [] }));
      },
      expected: "new",
    },
    {
      name: "a removal queued before a save does not drop that save",
      run: async (s: ReturnType<typeof setup>["storage"]) => {
        await s.saveFeedbackDraft(threadA, draft("old"));
        void s.removeFeedbackDraft(threadA, "old");
        await s.saveFeedbackDraft(threadA, draft("new"));
      },
      expected: "new",
    },
  ])("$name", async ({ run, expected }) => {
    const { storage } = setup();
    await run(storage);
    expect((await storage.loadFeedbackDraft(threadA))?.id ?? null).toBe(expected);
  });

  it.each([
    { name: "image from another draft", corrupt: (image: ImageRow) => ({ ...image, id: "other" }) },
    {
      name: "truncated image",
      corrupt: (image: ImageRow) => ({ ...image, src: image.src.slice(0, -2) }),
    },
    { name: "missing image", corrupt: () => undefined },
  ])("reads $name as no draft", async ({ corrupt }) => {
    const { storage, stores } = setup();
    await storage.saveFeedbackDraft(threadA, draft("d1"));
    const key = scopedThreadKey(threadA);
    const next = corrupt(stores.image.get(key) as ImageRow);
    if (next === undefined) stores.image.delete(key);
    else stores.image.set(key, next);

    expect(await storage.loadFeedbackDraft(threadA)).toBeNull();
  });

  it.each([
    {
      name: "pin outside the image",
      value: draft("d1", { pins: [{ ...draft("d1").pins[0]!, x: 1.5 }] }),
    },
    {
      name: "non-image source",
      value: draft("d1", { frame: { ...draft("d1").frame, src: "javascript:alert(1)" } }),
    },
    { name: "empty id", value: draft("") },
  ])("refuses to keep a draft with $name", async ({ value }) => {
    const { storage, stores } = setup();
    await expect(storage.saveFeedbackDraft(threadA, value)).rejects.toThrow("not valid");
    expect(stores.draft.size).toBe(0);
  });

  it("reports a failed write and keeps serving later calls for the thread", async () => {
    const { storage, failNextUpdate } = setup();
    failNextUpdate();
    await expect(storage.saveFeedbackDraft(threadA, draft("d1"))).rejects.toThrow("Quota");
    await storage.saveFeedbackDraft(threadA, draft("d1"));
    expect((await storage.loadFeedbackDraft(threadA))?.id).toBe("d1");
  });

  it("keeps an acknowledged draft across late edits and files its receipt before replacement", async () => {
    const { storage } = setup();
    const delivery = { runId: "run-9", sentAt: "2026-12-18T10:05:00.000Z" };
    await storage.saveFeedbackDraft(threadA, draft("sent", { delivery }));
    await storage.saveFeedbackDraft(threadA, draft("sent", { pins: [] }));
    expect(await storage.loadFeedbackDraft(threadA)).toEqual(draft("sent", { delivery }));
    await storage.saveFeedbackDraft(threadA, draft("new"));
    expect((await storage.loadFeedbackDraft(threadA))?.id).toEqual("new");
    expect(await storage.loadFeedbackReceipts(threadA)).toMatchObject([
      { ...receipt("sent"), ...delivery, accepted: [], pinIds: ["pin-1"] },
    ]);
  });

  it("keeps a hidden pin private in the draft and out of the receipt it files", async () => {
    const { storage } = setup();
    const [shown] = draft("sent").pins;
    const pins = [{ ...shown!, id: "private", note: "Not yet", hidden: true }, shown!];
    const delivery = { runId: "run-9", sentAt: "2026-12-18T10:05:00.000Z" };
    await storage.saveFeedbackDraft(threadA, draft("sent", { pins, delivery }));
    expect((await storage.loadFeedbackDraft(threadA))?.pins).toEqual(pins);
    await storage.saveFeedbackDraft(threadA, draft("new"));
    expect(await storage.loadFeedbackReceipts(threadA)).toMatchObject([
      { id: "sent", pinIds: ["pin-1"], pins: [shown] },
    ]);
  });

  it("keeps what an unanswered send carried until the receipt can name one version", async () => {
    const { storage, stores } = setup();
    const [shown] = draft("sent").pins;
    const first = { comment: "#1 both", pins: [shown!, { ...shown!, id: "p2" }], choices: "[]" };
    const last = { comment: "#1 one", pins: [shown!], choices: "[]" };
    const delivery = { runId: null, sentAt: "2026-12-18T10:05:00.000Z" };
    const saved = draft("sent", { attempts: [first, last], delivery });
    await storage.saveFeedbackDraft(threadA, saved);
    expect(await storage.loadFeedbackDraft(threadA)).toEqual(saved);
    await storage.saveFeedbackDraft(threadA, draft("alone", { attempts: [last], delivery }));
    await storage.saveFeedbackDraft(threadA, draft("new"));
    const receipts = await storage.loadFeedbackReceipts(threadA);
    expect(receipts.map(({ id, attempts }) => [id, attempts])).toEqual([
      ["sent", [first, last]],
      ["alone", undefined],
    ]);

    const key = scopedThreadKey(threadA);
    stores.receipts.set(key, { v: 1, updatedAt: 1, items: [{ ...receipts[0], attempts: "?" }] });
    const { attempts: _, ...plain } = receipts[0]!;
    expect(await storage.loadFeedbackReceipts(threadA)).toEqual([plain]);
  });

  it("still loads an older receipt whose hidden pin was sent", async () => {
    const { storage, stores } = setup();
    const [shown] = draft("d").pins;
    const older = { ...receipt("old"), pins: [shown!, { ...shown!, id: "pin-2", hidden: true }] };
    stores.receipts.set(scopedThreadKey(threadA), { v: 1, updatedAt: 1, items: [older] });
    expect(await storage.loadFeedbackReceipts(threadA)).toEqual([older]);
  });

  it("evicts the oldest other drafts past the limit and rewrites an evicted screenshot", async () => {
    const { storage, imageWrites } = setup();
    const threads = Array.from({ length: FEEDBACK_LIMITS.drafts + 1 }, (_, i) =>
      ref("env-1", `t${i}`),
    );
    for (const thread of threads) await storage.saveFeedbackDraft(thread, draft("d"));

    expect(await storage.loadFeedbackDraft(threads[0]!)).toBeNull();
    expect((await storage.loadFeedbackDraft(threads.at(-1)!))?.id).toBe("d");

    imageWrites.length = 0;
    await storage.saveFeedbackDraft(threads[0]!, draft("d"));
    expect(imageWrites).toEqual([scopedThreadKey(threads[0]!)]);
    expect((await storage.loadFeedbackDraft(threads[0]!))?.frame.src).toBe(SRC);
  });

  it("keeps a bounded, de-duplicated receipt history and drops invalid entries", async () => {
    const { storage, stores } = setup();
    const total = FEEDBACK_LIMITS.receiptsPerThread + 2;
    for (let i = 0; i < total; i++) await storage.saveFeedbackReceipt(threadA, receipt(`r${i}`));
    await storage.saveFeedbackReceipt(threadA, { ...receipt(`r${total - 1}`), runId: "run-9" });

    const receipts = await storage.loadFeedbackReceipts(threadA);
    expect(receipts).toHaveLength(FEEDBACK_LIMITS.receiptsPerThread);
    expect(receipts[0]?.id).toBe("r2");
    expect(receipts.at(-1)).toEqual({ ...receipt(`r${total - 1}`), runId: "run-9" });

    const key = scopedThreadKey(threadA);
    const row = stores.receipts.get(key) as { items: unknown[] };
    stores.receipts.set(key, { ...row, items: [{ id: 7 }, ...row.items.slice(-1)] });
    expect((await storage.loadFeedbackReceipts(threadA)).map((r) => r.id)).toEqual([
      `r${total - 1}`,
    ]);
  });

  it("clears one environment's feedback, waiting for its pending writes", async () => {
    const { storage } = setup();
    const other = ref("env-2", "thread-a");
    await storage.saveFeedbackDraft(other, draft("keep"));
    await storage.saveFeedbackReceipt(threadA, receipt("r1"));
    void storage.saveFeedbackDraft(threadA, draft("pending"));

    await storage.clearFeedback((key) => key.startsWith("env-1:"));

    expect(await storage.loadFeedbackDraft(threadA)).toBeNull();
    expect(await storage.loadFeedbackReceipts(threadA)).toEqual([]);
    expect((await storage.loadFeedbackDraft(other))?.id).toBe("keep");
  });
});
