import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FeedbackCanvas } from "./FeedbackCanvas";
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

const PICTURE =
  "data:image/svg+xml," +
  encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='320' height='240'><rect width='320' height='240' fill='white'/></svg>",
  );

it("marks a note's area by dragging, and redacts only from the privacy control", async () => {
  let latest = draft;
  function Review() {
    const [current, setCurrent] = useState(draft);
    latest = current;
    return (
      <FeedbackReview
        draft={current}
        reviewSrc={PICTURE}
        agentLabel="Codex"
        existingText=""
        busy={false}
        canSend
        canAdd
        error={null}
        onChange={setCurrent}
        onBack={() => {}}
        onDiscard={() => {}}
        onAdd={() => {}}
        onSend={() => {}}
      />
    );
  }
  await using screen = await render(<Review />);
  const plane = document.querySelector<HTMLElement>("[data-fbr-plane]")!;
  const { width, height } = plane.getBoundingClientRect();
  await userEvent.dragAndDrop(plane, plane, {
    sourcePosition: { x: width * 0.2, y: height * 0.2 },
    targetPosition: { x: width * 0.7, y: height * 0.6 },
  });
  const area = screen.getByRole("button", { name: "Area for note 1" });
  await expect.element(area).toHaveFocus();
  expect(latest.masks).toEqual([]);
  expect(latest.pins[0]!.area?.x).toBeCloseTo(0.2, 1);
  expect(latest.pins[0]!.area?.width).toBeCloseTo(0.5, 1);
  // A settled area lets the picture through.
  expect(getComputedStyle(area.element()).backgroundColor).toBe("rgba(0, 0, 0, 0)");

  const marked = latest.pins[0]!.area!;
  await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
  expect(latest.pins[0]!.area!.width).toBeCloseTo(marked.width + 0.01, 3);
  await screen.getByRole("button", { name: "Undo the last area change" }).click();
  expect(latest.pins[0]!.area).toEqual(marked);

  await screen.getByRole("button", { name: "Redact private info" }).click();
  const redacted = screen.getByRole("button", { name: "Redacted area 1" });
  await expect.element(redacted).toHaveFocus();
  expect(latest.masks).toHaveLength(1);
  expect(latest.pins[0]!.area).toEqual(marked);
  expect(getComputedStyle(redacted.element()).backgroundColor).toBe("rgb(34, 35, 42)");
});

it("adds one area for a drag and one spot for a click on the frozen picture", async () => {
  const onPlace = vi.fn();
  const onPlaceArea = vi.fn();
  const onArea = vi.fn();
  const area = { x: 0.1, y: 0.1, width: 0.3, height: 0.3 };
  await using _screen = await render(
    <div style={{ position: "relative", width: 380, height: 420 }}>
      <FeedbackCanvas
        draft={{
          ...draft,
          frame: { ...draft.frame, src: PICTURE },
          pins: [{ ...draft.pins[0]!, x: area.x, y: area.y, area }],
        }}
        selected="east"
        showPins
        review={false}
        reviewSrc={null}
        onPlace={onPlace}
        onPlaceArea={onPlaceArea}
        onMove={() => {}}
        onArea={onArea}
        onUndo={() => {}}
        onSelect={() => {}}
        onRemove={() => {}}
        onClose={() => {}}
        onComments={() => {}}
      />
    </div>,
  );
  const plane = document.querySelector<HTMLElement>("[data-fbc-plane]")!;
  const { width, height } = plane.getBoundingClientRect();
  const at = (x: number, y: number) => ({ x: width * x, y: height * y });
  await userEvent.dragAndDrop(plane, plane, {
    sourcePosition: at(0.5, 0.5),
    targetPosition: at(0.8, 0.7),
  });
  expect(onPlaceArea).toHaveBeenCalledOnce();
  expect(onPlaceArea.mock.calls[0]![0].width).toBeCloseTo(0.3, 1);
  expect(onPlace).not.toHaveBeenCalled();

  // Inside the selected area a drag moves it instead.
  await userEvent.dragAndDrop(plane, plane, {
    sourcePosition: at(0.2, 0.3),
    targetPosition: at(0.4, 0.3),
  });
  expect(onArea).toHaveBeenCalledOnce();
  expect(onArea.mock.calls[0]![1].x).toBeCloseTo(0.3, 1);
  expect(onPlaceArea).toHaveBeenCalledOnce();

  await userEvent.click(plane, { position: at(0.6, 0.8) });
  expect(onPlace).toHaveBeenCalledOnce();
});
