import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { previewAnnotationContextRecord } from "~/lib/composerContextRecords";
import type { ChatImageAttachment } from "../../types";
import {
  claimReviewedFeedback,
  reviewedFeedbackIds,
  settleReviewedFeedback,
} from "../chat/reviewedFeedbackSend";
import { matchSentFeedback } from "../chat/SentFeedback.logic";
import type { CompareFeedback } from "./compareTypes";
import { createFeedbackSession, type FeedbackSubmit } from "./feedbackSession";
import * as storage from "./feedbackStorage";
import { prepareFeedback } from "./prepareFeedback";
import { planFeedback } from "./prepareFeedback.logic";

vi.mock(import("./feedbackStorage"), () => ({
  loadFeedbackDraft: vi.fn(),
  loadFeedbackReceipts: vi.fn(),
  removeFeedbackDraft: vi.fn(),
  saveFeedbackDraft: vi.fn(),
  saveFeedbackReceipt: vi.fn(),
}));
vi.mock(import("./prepareFeedback"), async () => ({
  safeFeedbackAddress: (await import("./prepareFeedback.logic")).safeFeedbackAddress,
  prepareFeedback: vi.fn(),
}));

const thread = { environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("pier") };
const source = {
  frame: {
    runtimeTabId: "preview",
    url: "http://localhost:3000/booking?session=private",
    title: "Private",
    width: 600,
    height: 400,
    src: "data:image/png;base64,AA==",
  },
  tabId: "tab",
  version: null,
  hints: {
    fields: [],
    elements: [
      { label: "Heading", tag: "h1", rect: { x: 0, y: 0, width: 0.5, height: 0.5 }, styles: {} },
    ],
  },
};

function setup() {
  vi.mocked(storage.loadFeedbackDraft).mockReset().mockResolvedValue(null);
  vi.mocked(storage.loadFeedbackReceipts).mockReset().mockResolvedValue([]);
  vi.mocked(storage.removeFeedbackDraft).mockReset().mockResolvedValue(undefined);
  vi.mocked(storage.saveFeedbackDraft).mockReset().mockResolvedValue(undefined);
  vi.mocked(storage.saveFeedbackReceipt).mockReset().mockResolvedValue(undefined);
  vi.mocked(prepareFeedback).mockReset();
  return createFeedbackSession(thread);
}

function payload(id: string, src: string): CompareFeedback {
  const file = new File(["image"], "feedback.png", { type: "image/png" });
  return {
    annotation: {
      id,
      pageUrl: "about:blank",
      pageTitle: null,
      comment: "test",
      elements: [],
      regions: [],
      strokes: [],
      styleChanges: [],
      screenshot: null,
      createdAt: "2026-12-18T12:00:00Z",
    },
    attachment: {
      type: "image",
      id,
      name: file.name,
      file,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: src,
    },
  };
}

describe("review in a conversation", () => {
  it("preserves later edits across undo and resumes the original snapshot before accepting another", async () => {
    const session = setup();
    expect(session.start(source)).toBe(false);
    await session.load();
    session.start(source);
    session.place(0.3, 0.4);
    session.place(0.8, 0.4);
    const read = session.store.getState;
    const [first, second] = read().draft!.pins;
    expect(first?.element?.tag).toBe("h1");
    session.move(first!.id, 0.6, 0.7);
    session.remove(first!.id);
    session.changePin(second!.id, (pin) => ({ ...pin, note: "Newest edit" }));
    session.undo();
    session.pause();
    expect(read().draft!.pins).toMatchObject([
      { x: 0.6, y: 0.7, element: null },
      { note: "Newest edit" },
    ]);
    const last = vi.mocked(storage.saveFeedbackDraft).mock.calls.at(-1)![1];
    expect(last.frame).toMatchObject({
      url: "http://localhost:3000/booking",
      title: null,
      src: source.frame.src,
    });
    vi.mocked(storage.loadFeedbackDraft).mockResolvedValueOnce(last);
    const reopened = createFeedbackSession(thread);
    await reopened.load();
    expect(reopened.start({ ...source, frame: { ...source.frame, src: "other" } })).toBe(false);
    expect(reopened.store.getState()).toMatchObject({ mode: "resume", saved: true, draft: last });
  });

  it("takes back changes to an area one at a time, before an earlier removal", async () => {
    const session = setup();
    await session.load();
    session.start(source);
    session.place(0.9, 0.9);
    const pins = () => session.store.getState().draft!.pins;
    session.remove(pins()[0]!.id);
    const area = { x: 0.05, y: 0.05, width: 0.4, height: 0.4 };
    session.place(area.x, area.y, area);
    expect(pins()).toMatchObject([{ x: 0.05, y: 0.05, area, element: { tag: "h1" } }]);
    const { id } = pins()[0]!;
    session.changePin(id, (pin) => ({ ...pin, note: "Kept" }));
    session.move(id, 0.9, 0.9);
    expect(pins()).toMatchObject([{ x: 0.6, y: 0.6, area: { ...area, x: 0.6, y: 0.6 } }]);
    session.mark(id, null);
    expect(pins()[0]).not.toHaveProperty("area");
    session.undo();
    session.undo();
    expect(pins()).toMatchObject([{ note: "Kept", area, element: { tag: "h1" } }]);
    session.undo();
    expect(pins()).toHaveLength(2);
  });

  it("rejects late images, keeps a refused review and dispatches its exact retry just once", async () => {
    const session = setup();
    const read = session.store.getState;
    await session.load();
    session.start(source);
    session.place(0.2, 0.1);
    session.changePin(read().selected!, (pin) => ({ ...pin, note: "Change the heading" }));
    const draft = read().draft!;
    const original = payload(draft.id, "original");
    const covered = payload(draft.id, "masked");
    const pending = Promise.withResolvers<CompareFeedback>();
    vi.mocked(prepareFeedback).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(covered);
    const first = session.review(draft, "failed");
    await session.review(
      { ...draft, masks: [{ x: 0, y: 0, width: 0.5, height: 0.5 }], includeElements: false },
      "failed",
    );
    pending.resolve(original);
    await first;
    expect(read().prepared).toBe(covered);
    const ack = Promise.withResolvers<RunId>();
    const submit = vi
      .fn<FeedbackSubmit>()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockReturnValueOnce(ack.promise);
    await session.deliver(original, true, submit, "failed");
    expect(submit).not.toHaveBeenCalled();
    await session.deliver(covered, true, submit, "failed");
    expect(read()).toMatchObject({
      busy: false,
      mode: "review",
      error: "Offline",
      prepared: covered,
    });
    expect(storage.removeFeedbackDraft).not.toHaveBeenCalled();
    const sending = session.deliver(covered, true, submit, "failed");
    await session.deliver(covered, false, submit, "failed");
    session.discard(draft.id);
    expect(read().busy).toBe(true);
    expect(submit.mock.calls).toEqual([
      [covered, true],
      [covered, true],
    ]);
    ack.resolve(RunId.make("turn-2"));
    await sending;
    expect(read().draft).toBeNull();
    expect(read().receipts[0]).toMatchObject({
      id: draft.id,
      runId: "turn-2",
      pins: [{ element: null }],
    });
    expect(storage.removeFeedbackDraft).toHaveBeenCalledWith(thread, draft.id);
  });

  it("sends the pins shown at review and keeps a hidden one private until it is shown", async () => {
    const session = setup();
    const read = session.store.getState;
    await session.load();
    session.start(source);
    session.place(0.2, 0.1);
    session.place(0.8, 0.8);
    for (const { id } of read().draft!.pins)
      session.changePin(id, (pin) => ({ ...pin, note: "Move this" }));
    const [shown, secret] = read().draft!.pins;
    const { id } = read().draft!;
    const pictures = ["both", "one", "both again", "one again"].map((src) => payload(id, src));
    for (const picture of pictures) vi.mocked(prepareFeedback).mockResolvedValueOnce(picture);
    const hide = (hidden: boolean) => {
      session.resume();
      session.changePin(secret!.id, (pin) => ({ ...pin, hidden }));
    };
    const submit = vi.fn<FeedbackSubmit>().mockRejectedValueOnce(new Error("Offline"));

    await session.review(read().draft!, "failed");
    hide(true);
    await session.deliver(pictures[0]!, true, submit, "failed");
    await session.review(read().draft!, "failed");
    await session.deliver(pictures[0]!, true, submit, "failed");
    expect(submit).not.toHaveBeenCalled();
    await session.deliver(pictures[1]!, true, submit, "failed");
    expect(read()).toMatchObject({ error: "Offline", receipts: [] });
    expect(read().draft!.pins).toEqual([shown, { ...secret, hidden: true }]);

    hide(false);
    await session.review(read().draft!, "failed");
    expect(vi.mocked(prepareFeedback).mock.lastCall![0].pins).toEqual([shown, secret]);
    hide(true);
    await session.review(read().draft!, "failed");
    submit.mockResolvedValueOnce(RunId.make("turn-2"));
    await session.deliver(pictures[3]!, true, submit, "failed");
    expect(submit.mock.calls.map(([sent]) => sent)).toEqual([pictures[1], pictures[3]]);
    expect(read().receipts).toMatchObject([{ pinIds: [shown!.id], pins: [shown], accepted: [] }]);
  });

  it.each([
    { runId: RunId.make("acknowledged"), draftFails: false },
    { runId: null, draftFails: false },
    { runId: RunId.make("acknowledged"), draftFails: true },
  ])(
    "recovers a failed receipt write without repeating delivery (run $runId, draft failure $draftFails)",
    async ({ runId, draftFails }) => {
      const session = setup();
      vi.mocked(storage.saveFeedbackDraft).mockImplementation(async (_, draft) => {
        vi.mocked(storage.loadFeedbackDraft).mockResolvedValue(structuredClone(draft));
      });
      await session.load();
      session.start(source);
      session.place(0.8, 0.8);
      const read = session.store.getState;
      session.changePin(read().selected!, (pin) => ({ ...pin, note: "Not yet", hidden: true }));
      session.place(0.2, 0.1);
      session.changePin(read().selected!, (pin) => ({ ...pin, note: "Move this" }));
      const draft = read().draft!;
      const picture = payload(draft.id, "reviewed");
      vi.mocked(prepareFeedback).mockResolvedValueOnce(picture);
      await session.review(draft, "failed");
      const submit = vi.fn<FeedbackSubmit>().mockResolvedValue(runId);
      vi.mocked(storage.saveFeedbackReceipt).mockRejectedValue(new Error("Quota"));
      if (draftFails) vi.mocked(storage.saveFeedbackDraft).mockRejectedValue(new Error("Quota"));
      await session.deliver(picture, runId !== null, submit, "failed");
      expect(read().storageError).toBe(true);
      expect(storage.removeFeedbackDraft).not.toHaveBeenCalled();
      const reopened = createFeedbackSession(thread);
      await reopened.load();
      expect(reopened.store.getState().draft).toBeNull();
      expect(reopened.store.getState().receipts).toEqual(read().receipts);
      expect(reopened.store.getState().receipts[0]).toMatchObject({
        runId,
        pins: draft.pins.slice(1),
      });
      await reopened.deliver(picture, true, submit, "failed");
      expect(submit).toHaveBeenCalledTimes(1);
      vi.mocked(storage.saveFeedbackReceipt).mockResolvedValue(undefined);
      const recovered = createFeedbackSession(thread);
      await recovered.load();
      expect(storage.saveFeedbackReceipt).toHaveBeenLastCalledWith(thread, read().receipts[0]);
      expect(storage.removeFeedbackDraft).toHaveBeenCalledWith(thread, draft.id);
    },
  );

  it("waits for a send that is finishing while the same conversation reopens", async () => {
    const session = setup();
    await session.load();
    session.start(source);
    session.place(0.2, 0.1);
    session.changePin(session.store.getState().selected!, (pin) => ({
      ...pin,
      note: "Add colour",
    }));
    const draft = session.store.getState().draft!;
    const picture = payload(draft.id, "masked");
    vi.mocked(prepareFeedback).mockResolvedValueOnce(picture);
    await session.review(draft, "failed");
    vi.mocked(storage.loadFeedbackDraft).mockResolvedValue(draft);
    const ack = Promise.withResolvers<RunId | null>();
    const sending = session.deliver(picture, true, () => ack.promise, "failed");
    const reopened = createFeedbackSession(thread);
    const loading = reopened.load();
    vi.mocked(storage.saveFeedbackReceipt).mockImplementation(async (_, entry) => {
      vi.mocked(storage.loadFeedbackReceipts).mockResolvedValue([entry]);
    });
    ack.resolve(null);
    await Promise.all([loading, sending]);
    expect(reopened.store.getState().draft).toBeNull();
    expect(reopened.store.getState().receipts[0]?.id).toBe(draft.id);
  });
});

describe("retrying feedback whose first send timed out", () => {
  // The server keeps the first payload it accepts for a command id and answers a replay alike.
  function setupRetry(first: "arrives" | "is lost" | "is refused") {
    setup();
    vi.mocked(storage.saveFeedbackDraft).mockImplementation(async (_, draft) => {
      vi.mocked(storage.loadFeedbackDraft).mockResolvedValue(structuredClone(draft));
    });
    vi.mocked(prepareFeedback).mockImplementation(async (draft) => {
      const plan = planFeedback(draft, draft.frame, "2026-12-18T12:00:00Z");
      if (plan === "comment-too-long") throw new Error(plan);
      const base = payload(draft.id, "picture");
      const { comment, regions } = plan;
      return {
        ...base,
        annotation: { ...base.annotation, sourceVersionId: draft.versionId, comment, regions },
      };
    });
    const server = new Map<string, ReturnType<typeof previewAnnotationContextRecord>>();
    const view = { visible: false };
    const submit = vi.fn<FeedbackSubmit>(async ({ annotation }) => {
      claimReviewedFeedback(annotation.id, "test:pier");
      const { messageId } = reviewedFeedbackIds(annotation);
      const status = submit.mock.calls.length > 1 ? "arrives" : first;
      if (status === "arrives" && !server.has(messageId))
        server.set(messageId, previewAnnotationContextRecord(annotation));
      if (submit.mock.calls.length > 1) {
        settleReviewedFeedback(annotation.id, { status: "done", runId: null });
        return null;
      }
      settleReviewedFeedback(annotation.id, {
        status: first === "is refused" ? "refused" : "unknown",
      });
      throw new Error("No answer");
    });
    const open = () =>
      createFeedbackSession(thread, (id) => {
        const record = view.visible && server.get(reviewedFeedbackIds({ id }).messageId);
        return record ? { record, runId: null } : null;
      });
    return { server, view, submit, open };
  }

  it.each([
    { first: "arrives", reload: false, visible: true, sends: 1, kept: ["A", "B"], told: "earlier" },
    { first: "arrives", reload: true, visible: true, sends: 1, kept: ["A", "B"], told: "earlier" },
    {
      first: "arrives",
      reload: false,
      visible: false,
      sends: 2,
      kept: ["A", "B"],
      told: "unclear",
    },
    { first: "arrives", reload: true, visible: false, sends: 2, kept: ["A", "B"], told: "unclear" },
    { first: "is lost", reload: false, visible: true, sends: 2, kept: ["B"], told: null },
    { first: "is lost", reload: true, visible: false, sends: 2, kept: ["B"], told: "unclear" },
    { first: "is refused", reload: false, visible: false, sends: 2, kept: ["B"], told: null },
  ] as const)(
    "records what the server kept when the first send $first (reload $reload, visible $visible)",
    async ({ first, reload, visible, sends, kept, told }) => {
      const { server, view, submit, open } = setupRetry(first);
      let session = open();
      await session.load();
      session.start(source);
      for (const note of ["A", "B"]) {
        session.place(note === "A" ? 0.2 : 0.8, 0.5);
        session.changePin(session.store.getState().selected!, (pin) => ({ ...pin, note }));
      }
      const { id, pins } = session.store.getState().draft!;
      const send = async () => {
        await session.review(session.store.getState().draft!, "failed");
        return session.deliver(session.store.getState().prepared!, true, submit, "failed");
      };
      await send();
      expect(session.store.getState()).toMatchObject({ error: "No answer", receipts: [] });
      if (reload) {
        // A reload forgets every delivery the page knew about.
        for (let index = 0; index < 64; index += 1) {
          claimReviewedFeedback(`${id}-${index}`, "test:pier");
          settleReviewedFeedback(`${id}-${index}`, { status: "done", runId: null });
        }
        session = open();
        await session.load();
      }
      session.resume();
      session.changePin(pins[0]!.id, (pin) => ({ ...pin, hidden: true }));
      view.visible = visible;
      const outcome = await send();

      expect(
        submit.mock.calls.slice(1).map(([{ annotation }]) => annotation.regions.length),
      ).toEqual(Array.from({ length: sends - 1 }, () => 1));
      expect(server.size).toBe(1);
      const [record] = server.values();
      const sent = matchSentFeedback({
        receipts: session.store.getState().receipts,
        records: [record!],
        referencedContextIds: new Set([record!.contextId]),
        images: [{ type: "image", id } as ChatImageAttachment],
      });
      expect(sent?.receipt.pins.map(({ note }) => note)).toEqual(kept);
      expect(outcome).toBe(told);
      expect(session.store.getState().draft).toBeNull();
    },
  );

  it("says so when an area covered before the retry may have gone uncovered", async () => {
    const { view, submit, open } = setupRetry("arrives");
    const session = open();
    await session.load();
    session.start(source);
    session.place(0.2, 0.5);
    session.changePin(session.store.getState().selected!, (pin) => ({ ...pin, note: "A" }));
    const send = async (draft = session.store.getState().draft!) => {
      await session.review(draft, "failed");
      return session.deliver(session.store.getState().prepared!, true, submit, "failed");
    };
    await send();
    view.visible = true;
    const covered = { x: 0, y: 0, width: 0.5, height: 0.5 };
    expect(await send({ ...session.store.getState().draft!, masks: [covered] })).toBe("unclear");
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
