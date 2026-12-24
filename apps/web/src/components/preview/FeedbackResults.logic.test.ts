import { describe, expect, it } from "vite-plus/test";
import { MessageId, RunId, type OrchestrationV2TurnItem } from "@t3tools/contracts";

import { makeStreamingTimelineFixture } from "../../test-fixtures";
import {
  feedbackRunForReceipt,
  receiptInThread,
  pinCrop,
  pinReplies,
  pinReviews,
  toggleAccepted,
} from "./FeedbackResults.logic";
import type { FeedbackPin, FeedbackReceipt } from "./feedbackTypes";

const pin = (id: string, note: string, label: string | null = null): FeedbackPin => ({
  id,
  x: 0.5,
  y: 0.5,
  note,
  hidden: false,
  element: label
    ? { tag: "h1", label, rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 }, styles: {} }
    : null,
});

const receipt = (over: Partial<FeedbackReceipt> = {}): FeedbackReceipt => ({
  id: "fb-1",
  versionId: "v3",
  versionNumber: 3,
  pins: [pin("a", "Change the heading", "Heading"), pin("b", "Start at 2 guests"), pin("c", "")],
  sentAt: "2026-12-18T15:07:00.000Z",
  runId: null,
  accepted: [],
  ...over,
});

describe("pin replies", () => {
  it.each([
    ["no mention", "I made the changes.", [null, null, null]],
    [
      "issue and PR numbers are not pin replies",
      "Pin 3: Aligned logo.\nPin 1: Raised CTA. Tracked in issue #2. See PR #2.\nFixes #2.",
      ["Raised CTA. Tracked in issue #2. See PR #2.", null, "Aligned logo."],
    ],
    [
      "issue lists and code are not pin labels",
      "See issues #1 and #2, or `#3`.",
      [null, null, null],
    ],
    [
      "grouped pin labels",
      "- #1 and #3: Done in PR #2.",
      ["Done in PR #2.", null, "Done in PR #2."],
    ],
    ["heading ends at unknown pin", "Pin 1:\n#9 Skipped.\n#3 Done.", [null, null, "Done."]],
    [
      "hash and pin forms",
      "- #1: Heading now reads “Stay”.\n2. **Pin 2** — Guests start at 2.",
      ["Heading now reads “Stay”.", "Guests start at 2.", null],
    ],
    [
      "one line naming two pins",
      "Pins aside, #1 and #3 are both done.",
      ["Pins aside, #1 and #3 are both done.", null, "Pins aside, #1 and #3 are both done."],
    ],
    [
      "label line takes lines under it",
      "### Pin 2\nNow starts at 2.\nAlso kept the max.\n\nOther notes.",
      [null, "Now starts at 2. Also kept the max.", null],
    ],
    [
      "no prefix collisions or out-of-range pins",
      "#12 and pin 4 and issue #10 and spin 1",
      [null, null, null],
    ],
    ["code fences are ignored", "```\n#1 = old\n```\n#1 Done", ["Done", null, null]],
    ["CRLF lines", "#2: Done\r\n#2: Also tested", [null, "Done Also tested", null]],
  ])("%s", (_name, response, expected) => {
    expect(pinReplies(response, 3)).toEqual(expected);
  });
});

describe("pin reviews", () => {
  it("keys numbered and explicit replies to reviewed IDs after a receipt reorder", () => {
    const value = receipt({
      pins: [pin("pin-m", "Logo"), pin("pin-z", "CTA"), pin("pin-a", "Title")],
      pinIds: ["pin-z", "pin-a", "pin-m"],
    });
    const reviews = pinReviews(value, "Pin pin-m: Aligned logo.\n#1: Raised CTA in PR #2.");
    expect(reviews.map(({ id, number, state, reply }) => [id, number, state, reply])).toEqual([
      ["pin-m", 3, "answered", "Aligned logo."],
      ["pin-z", 1, "answered", "Raised CTA in PR #2."],
      ["pin-a", 2, "pending", null],
    ]);
    expect(
      pinReviews(value, "Pin pin-m: Logo.\n#1: Ambiguous.", false).map((pin) => pin.state),
    ).toEqual(["answered", "pending", "pending"]);
  });

  it("approves only accepted pins and leaves unmentioned ones pending on the request", () => {
    expect(pinReviews(receipt({ accepted: ["c"] }), "#1 Done.")).toEqual([
      {
        id: "a",
        number: 1,
        title: "Heading",
        request: "Change the heading",
        reply: "Done.",
        state: "answered",
      },
      {
        id: "b",
        number: 2,
        title: null,
        request: "Start at 2 guests",
        reply: null,
        state: "pending",
      },
      { id: "c", number: 3, title: null, request: "", reply: null, state: "approved" },
    ]);
  });

  it.each([
    ["approves in pin order", ["c"], "a", ["a", "c"]],
    ["reopens", ["a", "c"], "a", ["c"]],
    ["drops ids the receipt no longer has", ["gone", "b"], "c", ["b", "c"]],
  ])("%s", (_name, accepted, id, expected) => {
    expect(toggleAccepted(receipt({ accepted }), id)).toEqual(expected);
  });
});

describe("pin crop", () => {
  const box = { width: 58, height: 36 };
  it.each([
    ["point keeps the box shape", { x: 0.5, y: 0.5, element: null }, { width: 1280, height: 800 }],
    [
      "element near the corner stays inside",
      {
        x: 0.98,
        y: 0.02,
        element: {
          tag: "a",
          label: "Book",
          rect: { x: 0.9, y: 0, width: 0.08, height: 0.06 },
          styles: {},
        },
      },
      { width: 1280, height: 800 },
    ],
    ["tall phone image", { x: 0.5, y: 0.9, element: null }, { width: 390, height: 844 }],
    [
      "huge element is capped to the image",
      {
        x: 0.5,
        y: 0.5,
        element: {
          tag: "main",
          label: "Page",
          rect: { x: 0, y: 0, width: 1, height: 1 },
          styles: {},
        },
      },
      { width: 1280, height: 800 },
    ],
  ])("%s", (_name, target, image) => {
    const crop = pinCrop(target, image, box);
    expect(crop.x).toBeGreaterThanOrEqual(0);
    expect(crop.y).toBeGreaterThanOrEqual(0);
    expect(crop.x + crop.width).toBeLessThanOrEqual(1 + 1e-9);
    expect(crop.y + crop.height).toBeLessThanOrEqual(1 + 1e-9);
    expect((crop.width * image.width) / (crop.height * image.height)).toBeCloseTo(
      box.width / box.height,
    );
  });
});

describe("feedback run for a receipt", () => {
  const { visibleTurnItems, base } = makeStreamingTimelineFixture();
  const items = visibleTurnItems.map(({ item }) => item);
  const sent = (
    id: string,
    run: string,
    annotationId: string,
    sourceVersionId?: string,
    comment = "",
    pins?: readonly string[],
  ): OrchestrationV2TurnItem => ({
    ...base(id, RunId.make(run), 20),
    type: "user_message",
    messageId: MessageId.make(id),
    text: "Here you go",
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
    context: {
      version: 1,
      records: [
        {
          version: 1,
          contextId: `preview-annotation:${annotationId}`,
          label: "Feedback",
          kind: "preview-annotation",
          annotationId,
          sourceVersionId,
          pageUrl: "http://localhost:5173/",
          pageTitle: null,
          comment,
          targetSummary: "",
          styleChanges: [],
          regions: pins?.map((id, index) => ({
            id,
            rect: { x: 10 * (index + 1), y: 20, width: 1, height: 1 },
          })),
        },
      ],
    } as never,
  });

  it.each([
    ["explicit run wins", receipt({ runId: "run-x" }), [sent("m1", "run-y", "fb-1")], "run-x"],
    ["no projection", receipt(), null, null],
    ["different capture", receipt(), [sent("m1", "run-y", "fb-1", "v4")], null],
    [
      "different capture on an explicit run",
      receipt({ runId: "run-y" }),
      [sent("m1", "run-y", "fb-1", "v4")],
      null,
    ],
    ["no matching message", receipt(), [...items, sent("m1", "run-y", "other")], null],
    [
      "one sent message carrying the annotation",
      receipt(),
      [...items, sent("m1", "run-y", "fb-1")],
      "run-y",
    ],
    [
      "two runs carrying it is ambiguous",
      receipt(),
      [sent("m1", "run-y", "fb-1"), sent("m2", "run-z", "fb-1")],
      null,
    ],
  ])("%s", (_name, value, turnItems, expected) => {
    expect(feedbackRunForReceipt(value, turnItems ? { turnItems } : null)).toBe(expected);
  });

  it.each([
    { name: "kept and reworded notes", pins: ["a", "c"], runId: null, found: true },
    { name: "a pin it never had", pins: ["a", "z"], runId: null, found: false },
    { name: "pins in another order", pins: ["c", "a"], runId: null, found: false },
    { name: "fewer pins than it sent", pins: ["a", "c"], runId: "run-y", found: false },
  ])("reads $name from the message a review was sent in", ({ pins, runId, found }) => {
    const value = receipt({ runId });
    const comment = "#1 (10, 20 px) Change the title\n#2 (20, 20 px) Remove this";
    const projection = { turnItems: [sent("m1", "run-y", "fb-1", "v3", comment, pins)] };
    const shown = receiptInThread(value, projection)!;
    expect(feedbackRunForReceipt(shown, projection)).toBe(found ? "run-y" : null);
    if (!found) return expect(shown).toBe(value);
    expect(
      pinReviews(shown, "#2 Gone.").map(({ id, number, request, reply }) => [
        id,
        number,
        request,
        reply,
      ]),
    ).toEqual([
      ["a", 1, "Change the title", null],
      ["c", 2, "Remove this", "Gone."],
    ]);
  });

  it.each([
    ["no projection", null, null],
    ["message not there yet", [], null],
    ["another run's copy", [sent("m1", "run-z", "fb-1", undefined, "first")], null],
    ["a version never sent from here", [sent("m1", "run-y", "fb-1", undefined, "?")], null],
    ["the first version", [sent("m1", "run-y", "fb-1", undefined, "first")], ["a", "b"]],
    ["the last version", [sent("m1", "run-y", "fb-1", undefined, "last")], ["b"]],
    [
      "both versions",
      [
        sent("m1", "run-y", "fb-1", undefined, "first"),
        sent("m2", "run-y", "fb-1", undefined, "last"),
      ],
      null,
    ],
  ])("settles an uncertain receipt from %s", (_name, turnItems, expected) => {
    const value = receipt({
      runId: "run-y",
      attempts: [
        { comment: "first", pins: [pin("a", "A"), pin("b", "B")], choices: "" },
        { comment: "last", pins: [pin("b", "B")], choices: "" },
      ],
    });
    const settled = receiptInThread(value, turnItems && { turnItems });
    expect(settled?.pins.map(({ id }) => id) ?? null).toEqual(expected);
    expect(settled?.attempts).toBeUndefined();
  });
});
