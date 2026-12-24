import type { PreviewAnnotationPayload } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FeedbackDraft } from "../components/preview/feedbackTypes";
import { planFeedback } from "../components/preview/prepareFeedback.logic";
import {
  previewAnnotationContextLabel,
  previewAnnotationContextReference,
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

function review(...pins: { id: string; note: string; hidden?: boolean; tagged?: boolean }[]) {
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
    pins: pins.map(({ id, note, hidden = false, tagged }, index) => ({
      id,
      x: 0.2 * (index + 1),
      y: 0.5,
      note,
      hidden,
      element: tagged ? styled : null,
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
const south = { id: "south", note: "Remove the south label", tagged: true };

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
    ["shared positions in percent", { comment: "#1 (20%, 50%) Make it blue" }],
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
