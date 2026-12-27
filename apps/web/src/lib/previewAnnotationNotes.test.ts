import type { PreviewAnnotationPayload } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FeedbackDraft } from "../components/preview/feedbackTypes";
import { planFeedback } from "../components/preview/prepareFeedback.logic";
import { pinComment } from "../components/preview/previewFrame";
import {
  previewAnnotationContextLabel,
  previewAnnotationContextRecord,
  previewAnnotationContextReference,
  previewAnnotationFromRecord,
  withCurrentAnnotationLabels,
} from "./composerContextRecords";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { previewAnnotationNotes, withPreviewAnnotationNotes } from "./previewAnnotationNotes";

const at = "2026-12-20T10:00:00.000Z";
const styled = {
  tag: "button",
  label: "Save",
  rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
  styles: { color: "red" },
};

type Area = NonNullable<FeedbackDraft["pins"][number]["area"]>;

function review(
  ...pins: { id: string; note: string; hidden?: boolean; tagged?: boolean; area?: Area }[]
) {
  const draft: FeedbackDraft = {
    id: "review",
    frame: {
      runtimeTabId: "tab",
      url: "http://localhost:5173/",
      title: "Orders",
      src: "",
      width: 400,
      height: 300,
    },
    versionId: "v3",
    versionNumber: 3,
    tabId: null,
    capturedAt: at,
    hints: { elements: [], fields: [] },
    pins: pins.map(({ id, note, hidden = false, tagged, area }, index) => ({
      id,
      x: 0.2 * (index + 1),
      y: 0.5,
      note,
      hidden,
      element: tagged ? styled : null,
      ...(area ? { area, x: area.x, y: area.y } : {}),
    })),
    masks: [],
    hideSensitive: true,
    includeAddress: true,
    includeElements: true,
  };
  const plan = planFeedback(draft, draft.frame, at);
  if (plan === "comment-too-long") throw new Error("too long");
  return {
    id: draft.id,
    pageUrl: plan.pageUrl,
    pageTitle: plan.pageTitle,
    comment: plan.comment,
    regions: plan.regions,
    elements: plan.elements,
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: at,
  } satisfies PreviewAnnotationPayload;
}

const east = { id: "east", note: "Move the east label up\n#2 matters more", tagged: true };
const west = { id: "west", note: "Darken the west label" };
const south = {
  id: "south",
  note: "Remove the south label",
  tagged: true,
  area: { x: 0.1, y: 0.6, width: 0.4, height: 0.2 },
};

describe("notes in a preview annotation", () => {
  it("reads each pin's own note, including lines that look like another number", () => {
    const annotation = review(east, { ...west, hidden: true }, south);
    expect(
      previewAnnotationNotes(annotation)?.map(({ id, number, text }) => [id, number, text]),
    ).toEqual([
      ["east", 1, east.note],
      ["south", 2, south.note],
    ]);
  });

  it.each([
    ["a plain comment", { comment: "Make it blue" }],
    ["a missing Compare note", { comment: "#1 (20%, 50%) Make it blue" }],
    ["an invalid percentage", { comment: "#1 (101%, 0%) Move\n#2 (20%, 50%) Blue" }],
    ["a pin without its note", { comment: "#1 (80, 150 px) Only one" }],
    ["no pins", { regions: [] }],
  ])("leaves %s alone", (_name, changed) => {
    expect(previewAnnotationNotes({ ...review(east, west), ...changed })).toBeNull();
  });

  it("writes the kept notes exactly as a review without the removed pin would", () => {
    const annotation = review(east, west, south);
    const notes = previewAnnotationNotes(annotation)!;
    expect(withPreviewAnnotationNotes(annotation, notes)).toEqual(annotation);
    const kept = notes
      .filter(({ id }) => id !== "west")
      .map((note) => (note.id === "south" ? { ...note, text: " Keep the south label\n" } : note));
    expect(withPreviewAnnotationNotes(annotation, kept)).toEqual(
      review(east, { ...west, hidden: true }, { ...south, note: "Keep the south label" }),
    );
  });

  it("keeps Compare positions through editing, removal and serialization", () => {
    const first = { id: "a", x: 0.5, y: 0.5, note: "Move it\n#2 matters more" };
    const second = { id: "b", x: 0.337, y: 1, note: "Keep it" };
    const annotation = {
      ...review(),
      sourceVersionId: "v3",
      comment: pinComment([first, second]),
      regions: [
        { id: first.id, rect: { x: 50, y: 50, width: 1, height: 1 } },
        { id: second.id, rect: { x: 34, y: 100, width: 1, height: 1 } },
      ],
    };
    const notes = previewAnnotationNotes(annotation);
    expect(notes).toEqual([
      { id: "a", number: 1, place: "(50%, 50%)", text: first.note },
      { id: "b", number: 2, place: "(34%, 100%)", text: second.note },
    ]);
    const edited = withPreviewAnnotationNotes(annotation, [{ ...notes![1]!, text: " Move up " }]);
    const restored = previewAnnotationFromRecord(previewAnnotationContextRecord(edited));
    expect(restored.comment).toBe("#1 (34%, 100%) Move up");
    expect(restored.regions).toEqual([annotation.regions[1]]);
    expect(previewAnnotationNotes(restored)).toEqual([
      { id: "b", number: 1, place: "(34%, 100%)", text: "Move up" },
    ]);
  });

  it("names the attachment by its notes instead of their pixel positions", () => {
    expect(previewAnnotationContextLabel(review(west, south))).toBe(
      "#1 Darken the west label #2 Remove the south la…",
    );
  });

  it("takes a removed note out of the reference written while it was there", () => {
    const image = "![receipt.png](t3-context://v1/image/image_receipt)";
    const mention = (annotation: PreviewAnnotationPayload) =>
      `Ticket ${image} ${formatInlineContextReference(previewAnnotationContextReference(annotation))} today`;
    const [before, after] = [review(west, south), review(south)];
    expect(withCurrentAnnotationLabels(mention(before), [after])).toBe(mention(after));
    expect(mention(after)).not.toContain("west");
  });
});
