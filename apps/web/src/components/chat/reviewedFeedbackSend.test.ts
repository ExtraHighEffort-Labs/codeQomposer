import { describe, expect, it } from "vite-plus/test";
import {
  acceptedReviewedFeedback,
  claimReviewedFeedback,
  reviewedFeedbackBlock,
  type ReviewedFeedbackState,
  reviewedFeedbackIds,
  settleReviewedFeedback,
  unansweredFeedback,
} from "./reviewedFeedbackSend";

const ready: ReviewedFeedbackState = {
  canOperate: true,
  regularThread: true,
  loading: false,
  busy: false,
  offline: false,
  phase: "ready",
  requestOpen: false,
  editing: false,
  providerAvailable: true,
  multipleModels: false,
  composerTurnPending: false,
};

describe("reviewedFeedbackBlock", () => {
  it.each([
    ["an idle conversation", {}, null],
    ["a stopped session, which the message restarts", { phase: "disconnected" }, null],
    ["no operate scope", { canOperate: false }, "unavailable"],
    ["a local draft or new thread", { regularThread: false }, "unavailable"],
    ["a loading thread", { loading: true }, "unavailable"],
    ["a lost connection, even while busy", { offline: true, busy: true }, "offline"],
    ["another send in flight", { busy: true }, "busy"],
    ["a running agent", { phase: "running" }, "busy"],
    ["a starting session", { phase: "connecting" }, "busy"],
    ["an open approval or question", { requestOpen: true }, "request-open"],
    ["a queued message being edited", { editing: true }, "editing"],
    ["an unavailable model", { providerAvailable: false }, "model-unavailable"],
    ["several selected models", { multipleModels: true }, "multiple-models"],
    [
      "an armed fresh session or pending compaction",
      { composerTurnPending: true },
      "needs-composer",
    ],
  ] as const)("%s", (_name, change, expected) => {
    expect(reviewedFeedbackBlock({ ...ready, ...change })).toBe(expected);
  });
});

describe("reviewed feedback delivery", () => {
  it("dispatches one annotation once, resending only an uncertain or refused send", () => {
    const id = "delivery-once";
    const thread = "env:thread";
    expect(reviewedFeedbackIds({ id })).toEqual(reviewedFeedbackIds({ id }));

    expect(claimReviewedFeedback(id, thread)).toEqual({ kind: "send" });
    const others = Array.from({ length: 65 }, (_, index) => `other-${index}`);
    for (const other of others) claimReviewedFeedback(other, thread);
    expect(claimReviewedFeedback(id, thread)).toEqual({ kind: "sending" });
    for (const other of others) settleReviewedFeedback(other, { status: "done", runId: null });
    expect(claimReviewedFeedback(id, thread)).toEqual({ kind: "sending" });
    expect(claimReviewedFeedback(id, "env:other")).toEqual({ kind: "other-thread" });

    settleReviewedFeedback(id, { status: "unknown" });
    expect(claimReviewedFeedback(id, thread)).toEqual({ kind: "send" });

    settleReviewedFeedback(id, { status: "refused" });
    expect(claimReviewedFeedback(id, "env:other")).toEqual({ kind: "send" });

    const runId = null;
    settleReviewedFeedback(id, { status: "done", runId });
    expect(claimReviewedFeedback(id, "env:other")).toEqual({ kind: "done", runId });
    settleReviewedFeedback(id, { status: "refused" });
    expect(claimReviewedFeedback(id, "env:other")).toEqual({ kind: "done", runId });
  });

  it("tells each unanswered send apart and forgets it once answered", () => {
    const id = "unanswered";
    const settle = (status: "unknown" | "refused") => {
      claimReviewedFeedback(id, "env:thread");
      settleReviewedFeedback(id, { status });
      return unansweredFeedback(id);
    };
    const first = settle("unknown");
    expect(first).toBeDefined();
    expect(unansweredFeedback(id)).toBe(first);
    expect(settle("unknown")).not.toBe(first);
    expect(settle("refused")).toBeUndefined();
  });

  it("reads the server's copy only from this review's own message", () => {
    const record = { kind: "preview-annotation", annotationId: "a", comment: "#1" };
    const message = (id: string, records: readonly unknown[]) =>
      ({ id, runId: "run-1", context: { version: 1, records } }) as never;
    const own = reviewedFeedbackIds({ id: "a" }).messageId;
    expect(acceptedReviewedFeedback([message("other", [record])], "a")).toBeNull();
    expect(
      acceptedReviewedFeedback([message(own, [{ ...record, annotationId: "b" }])], "a"),
    ).toBeNull();
    expect(acceptedReviewedFeedback([message(own, [{ kind: "image" }, record])], "a")).toEqual({
      record,
      runId: "run-1",
    });
  });
});
