import { useState, type CSSProperties } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { InboxReel, type InboxReelRow } from "./InboxReel";

// The pictures read the connected projects, which this strip does not need.
vi.mock("./InboxArt", () => ({ InboxScene: () => null }));

const rows = Array.from({ length: 1000 }, (_, index): InboxReelRow => ({
  key: `request-${index}`,
  projectKey: "shop",
  project: "Shop",
  machine: "Desktop",
  title: `Request ${index}.`,
  kind: "question",
  summary: "Asked a question",
  timestamp: "2026-12-17T12:00:00.000Z",
}));

function Requests() {
  const [position, setPosition] = useState(0);
  return (
    <div style={{ "--fi-inset": "4rem" } as CSSProperties}>
      <button type="button" onClick={() => setPosition(700)}>
        Jump
      </button>
      <InboxReel
        rows={rows}
        position={position}
        compact={false}
        onSelect={setPosition}
        onOpen={() => {}}
      />
    </div>
  );
}

it("follows the selection through a long list and leaves outside focus alone", async () => {
  await using screen = await render(<Requests />);
  const card = (index: number) =>
    screen.getByRole("button", { name: `Request ${index}.`, exact: false });
  const jump = screen.getByRole("button", { name: "Jump" });
  const next = screen.getByRole("button", { name: "Next item" });

  await userEvent.click(jump);
  await expect.element(card(700)).toBeInViewport({ ratio: 0.9 });
  await expect.element(jump).toHaveFocus();
  expect(screen.container.querySelectorAll("[data-inbox-row]").length).toBeLessThan(20);

  await userEvent.click(card(700));
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  await expect.element(card(702)).toHaveFocus();
  await expect.element(card(702)).toBeInViewport({ ratio: 0.9 });

  await userEvent.click(next);
  await expect.element(card(703)).toBeInViewport({ ratio: 0.9 });
  await expect.element(card(703)).toHaveAttribute("aria-current", "true");
  await expect.element(next).toHaveFocus();
});
