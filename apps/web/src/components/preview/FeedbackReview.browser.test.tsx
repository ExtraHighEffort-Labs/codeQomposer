import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { FeedbackReview } from "./FeedbackReview";
import type { FeedbackDraft } from "./feedbackTypes";

const draft: FeedbackDraft = {
  id: "review",
  frame: {
    runtimeTabId: "tab",
    url: "http://localhost:5173/",
    title: "Ticket",
    src: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
    width: 320,
    height: 240,
  },
  versionId: "v3",
  versionNumber: 3,
  tabId: null,
  capturedAt: "2026-12-20T10:00:00.000Z",
  hints: { elements: [], fields: [] },
  pins: [{ id: "east", x: 0.5, y: 0.5, note: "Move it up", hidden: false, element: null }],
  masks: [],
  hideSensitive: true,
  includeAddress: true,
  includeElements: true,
};

it("names what the kept draft holds instead of showing its internal links", async () => {
  await using screen = await render(
    <FeedbackReview
      draft={draft}
      reviewSrc={null}
      agentLabel={null}
      existingText={
        "Ticket memo ![receipt.png](t3-context://v1/image/image_receipt) and [#1 (80, 150 px) Smaller logo](t3-context://v1/preview-annotation/preview-annotation_earlier) today"
      }
      busy={false}
      canSend={false}
      canAdd
      error={null}
      onChange={() => {}}
      onBack={() => {}}
      onDiscard={() => {}}
      onAdd={() => {}}
      onSend={() => {}}
    />,
  );
  await expect
    .element(screen.getByText(/^Draft kept/))
    .toHaveTextContent("Draft kept · Ticket memo receipt.png and #1 Smaller logo today");
});
