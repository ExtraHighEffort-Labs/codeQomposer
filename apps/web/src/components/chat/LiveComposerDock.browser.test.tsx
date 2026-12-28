import "~/index.css";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ENVIRONMENT_ID, runningRun } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { ComposerDock } from "./ComposerDock";
import { LiveComposerDock } from "./LiveComposerDock";

const { threadId, runId, base } = makeStreamingTimelineFixture();

/** Finished commands 1 to `count`, oldest first. */
function commands(count: number): ThreadStructure {
  const projection = makeThreadProjectionFixture();
  return {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runs: [runningRun(threadId, runId, 1, "prompt")],
    visibleTurnItems: Array.from({ length: count }, (_, position) => {
      const id = `command-${position + 1}`;
      const item = {
        ...base(id, runId, position + 1),
        type: "command_execution" as const,
        input: "git status",
        exitCode: 0,
      };
      return {
        position,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
      };
    }),
  };
}

const dock = (count: number) => (
  <LiveComposerDock
    projection={commands(count)}
    runId={runId}
    status="working"
    startedAt="2026-01-01T00:00:00.000Z"
    currentStep="Building"
    completedSteps={0}
    totalSteps={0}
    queueCount={0}
    queue={null}
    open
    onOpenChange={() => {}}
    stopRef={() => {}}
    environmentId={ENVIRONMENT_ID}
  />
);

it("opens and closes a long live log without moving its control or the newest action", async () => {
  const container = document.createElement("div");
  // The composer keeps its dock at the bottom of the chat, so it grows upwards.
  container.style.cssText = "position: fixed; inset: auto 0 0";
  await using screen = await render(dock(30), { container });
  // Nothing is listed until the reader asks for it.
  const activity = screen.getByRole("button", { name: "Activity · 30" });
  expect(screen.getByRole("button", { name: /Files changed|Checks/ }).query()).toBeNull();
  await expect.element(activity).toHaveAttribute("aria-pressed", "false");
  expect(container.querySelectorAll("summary")).toHaveLength(0);
  await activity.click();
  const toggle = screen.getByRole("button", { name: /earlier actions/ });
  const log = screen.getByRole("group", { name: "Run details" }).first();
  const top = (element: Element | undefined | null) =>
    Math.round(element!.getBoundingClientRect().top);
  const rows = () => [...log.element().querySelectorAll("summary")];
  const [control, newest] = [top(toggle.element()), top(rows().at(-1))];

  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  expect(rows()).toHaveLength(30);
  expect([top(toggle.element()), top(rows().at(-1))]).toEqual([control, newest]);
  expect(log.element().clientHeight).toBeLessThanOrEqual(256);

  const opened = rows().at(-2)!;
  const openedAt = top(opened);
  const exactly = opened.getBoundingClientRect().top;
  opened.click();
  await expect.poll(() => opened.nextElementSibling?.clientHeight ?? 0).toBeGreaterThan(0);
  // Rows have fractional heights and scrolling stops on whole pixels, so allow the remainder.
  expect(Math.abs(opened.getBoundingClientRect().top - exactly)).toBeLessThan(1);
  opened.click();
  await expect.poll(() => opened.nextElementSibling).toBeNull();
  expect([top(opened), top(rows().at(-1))]).toEqual([openedAt, newest]);

  // The newest action stays in view, unless the reader has gone back to older ones.
  await screen.rerender(dock(31));
  await vi.waitFor(() => expect(top(rows().at(-1))).toBe(newest));
  rows()[0]!.focus();
  const oldest = top(rows()[0]);
  expect(oldest).toBeGreaterThanOrEqual(top(log.element()));
  await screen.rerender(dock(32));
  await expect.poll(() => rows().length).toBe(32);
  await vi.waitFor(() => expect(top(rows()[0])).toBe(oldest));

  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(toggle).toHaveFocus();
  expect([top(toggle.element()), top(rows().at(-1))]).toEqual([control, newest]);

  await toggle.click();
  rows()[0]!.focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(toggle).toHaveFocus();
});

it("folds the run and its queue into one row until the reader opens it", async () => {
  await using screen = await render(
    <ComposerDock
      live={{
        projection: commands(3),
        runId,
        status: "working",
        startedAt: "2026-01-01T00:00:00.000Z",
        currentStep: "Building",
        completedSteps: 0,
        totalSteps: 0,
        queueCount: 1,
        queue: <p>Check the receipt email</p>,
        environmentId: ENVIRONMENT_ID,
      }}
      stopped={null}
      delivery={null}
    >
      <input aria-label="Message" />
    </ComposerDock>,
  );
  const toggle = screen.getByRole("button", { name: "Live details" });
  const queue = screen.getByText("Check the receipt email");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(queue).not.toBeVisible();
  await expect.element(screen.getByText("1 queued").last()).toBeVisible();

  // Opening it leaves the caret in the message.
  const message = screen.getByRole("textbox", { name: "Message" });
  (message.element() as HTMLElement).focus();
  await toggle.click();
  await expect.element(queue).toBeVisible();
  await expect.element(message).toHaveFocus();

  const activity = screen.getByRole("button", { name: "Activity · 3" });
  await expect.element(activity).toHaveAttribute("aria-pressed", "true");
  (activity.element() as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(activity).toHaveAttribute("aria-pressed", "false");
  await expect.element(activity).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(queue).not.toBeVisible();
  await expect.element(toggle).toHaveFocus();
});
