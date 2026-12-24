import type { ComposerContextRecord } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { ChatImageAttachment } from "../../types";
import type { FeedbackPin, FeedbackReceipt } from "../preview/feedbackTypes";
import { matchSentFeedback, sentFeedbackNotes, sentFeedbackSpot } from "./SentFeedback.logic";

const pin = (note: string, label?: string): FeedbackPin => ({
  id: `pin-${note}`,
  x: 0.5,
  y: 0.5,
  note,
  hidden: false,
  element:
    label === undefined
      ? null
      : { tag: "h1", label, rect: { x: 0, y: 0, width: 1, height: 1 }, styles: {} },
});

const receipt = (id: string, pins = [pin("Bigger heading")]): FeedbackReceipt => ({
  id,
  versionId: "v3",
  versionNumber: 3,
  pins,
  sentAt: "2026-12-18T15:07:00.000Z",
  runId: null,
  accepted: [],
});

const annotation = (id: string, screenshotContextId?: string) =>
  ({
    version: 1,
    kind: "preview-annotation",
    contextId: `preview-annotation:${id}`,
    label: "Preview feedback",
    annotationId: id,
    pageUrl: "http://localhost:5173/",
    pageTitle: null,
    comment: "#1 Bigger heading",
    targetSummary: "1 region",
    styleChanges: [],
    ...(screenshotContextId === undefined ? {} : { screenshotContextId }),
  }) as unknown as ComposerContextRecord;

const imageRecord = (contextId: string, attachmentId: string) =>
  ({
    version: 1,
    kind: "image",
    contextId,
    label: "Screenshot",
    attachmentId,
    name: `preview-annotation-${attachmentId}.png`,
  }) as unknown as ComposerContextRecord;

const image = (id: string) =>
  ({
    type: "image",
    id,
    name: `preview-annotation-${id}.png`,
    mimeType: "image/png",
    sizeBytes: 10,
  }) as unknown as ChatImageAttachment;

describe("matchSentFeedback", () => {
  const cases: ReadonlyArray<{
    name: string;
    receipts: FeedbackReceipt[];
    records: ComposerContextRecord[];
    referenced?: string[];
    images: ChatImageAttachment[];
    imageId?: string;
    expected: string | null;
  }> = [
    {
      name: "matches one referenced annotation by receipt, annotation and attachment id",
      receipts: [receipt("a")],
      records: [annotation("a")],
      images: [image("a")],
      expected: "a",
    },
    {
      name: "rejects a different capture of the same annotation",
      receipts: [receipt("a")],
      records: [{ ...annotation("a"), sourceVersionId: "other" } as ComposerContextRecord],
      images: [image("a")],
      expected: null,
    },
    {
      name: "accepts a screenshot record bound to the same attachment",
      receipts: [receipt("a")],
      records: [annotation("a", "image:shot"), imageRecord("image:shot", "a")],
      images: [image("a")],
      expected: "a",
    },
    {
      name: "follows a local screenshot reference after upload assigns a server id",
      receipts: [receipt("a")],
      records: [annotation("a", "image_a"), imageRecord("image_a", "uploaded")],
      images: [image("uploaded")],
      expected: "a",
      imageId: "uploaded",
    },
    {
      name: "rejects a screenshot record bound to another attachment",
      receipts: [receipt("a")],
      records: [annotation("a", "image:shot"), imageRecord("image:shot", "b")],
      images: [image("a"), image("b")],
      expected: null,
    },
    {
      name: "ignores receipts from other annotations",
      receipts: [receipt("other")],
      records: [annotation("a")],
      images: [image("a")],
      expected: null,
    },
    {
      name: "needs the screenshot attachment with the same id",
      receipts: [receipt("a")],
      records: [annotation("a")],
      images: [image("b")],
      expected: null,
    },
    {
      name: "skips an annotation the text does not reference",
      receipts: [receipt("a")],
      records: [annotation("a")],
      referenced: [],
      images: [image("a")],
      expected: null,
    },
    {
      name: "keeps chips when two receipts share an id",
      receipts: [receipt("a"), receipt("a")],
      records: [annotation("a")],
      images: [image("a")],
      expected: null,
    },
    {
      name: "keeps chips when two sent annotations share a message",
      receipts: [receipt("a"), receipt("b")],
      records: [annotation("a"), annotation("b")],
      images: [image("a"), image("b")],
      expected: null,
    },
    {
      name: "matches the sent one beside an unrelated annotation",
      receipts: [receipt("a")],
      records: [annotation("a"), annotation("c")],
      images: [image("a"), image("c")],
      expected: "a",
    },
    {
      name: "skips a receipt without pins",
      receipts: [receipt("a", [])],
      records: [annotation("a")],
      images: [image("a")],
      expected: null,
    },
  ];

  it.each(cases)("$name", ({ receipts, records, referenced, images, expected, imageId }) => {
    const referencedContextIds = new Set(
      referenced ??
        records.flatMap((record) =>
          record.kind === "preview-annotation" ? [record.contextId] : [],
        ),
    );
    const match = matchSentFeedback({ receipts, records, referencedContextIds, images });
    expect(match?.receipt.id ?? null).toBe(expected);
    if (match) expect(match.image.id).toBe(imageId ?? expected);
  });
});

describe("sentFeedbackNotes", () => {
  it.each([
    { pin: pin("Make it bigger", "  Heading  "), shortName: "Heading", named: true },
    {
      pin: pin("Make the guests field wider, please", ""),
      shortName: "Make the guests",
      named: false,
    },
    { pin: pin("Shorter.", undefined), shortName: "Shorter", named: false },
    {
      pin: pin("x", "A very long element label that keeps going"),
      shortName: "A very long element l…",
      named: true,
    },
  ])("names $pin.note as $shortName", ({ pin: value, shortName, named }) => {
    expect(sentFeedbackNotes([value])[0]).toMatchObject({ number: 1, shortName, named });
  });

  it("numbers every sent pin in order, including one an older receipt marks hidden", () => {
    const pins = [pin("one"), { ...pin("two"), hidden: true }, pin("three")];
    expect(sentFeedbackNotes(pins).map((note) => [note.number, note.note])).toEqual([
      [1, "one"],
      [2, "two"],
      [3, "three"],
    ]);
  });
});

describe("sentFeedbackSpot", () => {
  it.each([
    { x: 0.5, y: 0.25, left: "50%", top: "25%" },
    { x: 0, y: 1, left: "4%", top: "96%" },
    { x: Number.NaN, y: 2, left: "50%", top: "96%" },
  ])("places ($x, $y) at $left $top", ({ x, y, left, top }) => {
    expect(sentFeedbackSpot({ x, y })).toEqual({ left, top });
  });
});
