import { StrictMode } from "react";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { closeOpenPopups } from "../ui/open-popups";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsCard } from "./ThreadDetailsCard";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: () => ({ data: null, error: null }) as never,
}));
const threadB: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-b"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup() {
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => {
      anchor.remove();
      useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
    },
  };
}

function Card({
  threadRef,
  inline,
  covered = false,
  docked = false,
  fixture,
}: {
  threadRef: ScopedThreadRef;
  inline: boolean;
  covered?: boolean;
  docked?: boolean;
  fixture: ReturnType<typeof setup>;
}) {
  return (
    // The web root renders in StrictMode, which re-runs ref callbacks on every mount.
    <StrictMode>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: () => {},
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: inline ? placement : null,
        }}
      >
        <ThreadDetailsCard
          threadRef={threadRef}
          anchor={fixture.anchor}
          handle={fixture.handle}
          covered={covered}
          docked={docked}
        >
          <p>Details for {threadRef.threadId}</p>
        </ThreadDetailsCard>
      </ChatCanvasContext>
    </StrictMode>
  );
}

it("reopens after a normal close", async () => {
  using fixture = setup();
  await using screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  const setOpen = (open: boolean) =>
    act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, open));
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  await setOpen(false);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  // Neither the popup sweep nor the panel sheet closes the card.
  await act(() => closeOpenPopups());
  await screen.rerender(<Card threadRef={threadB} inline={false} covered fixture={fixture} />);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await screen.rerender(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  // Closed while floating, it stays closed where there is room to pin it.
  await page.getByRole("button", { name: "Close thread details" }).click();
  await screen.rerender(<Card threadRef={threadB} inline fixture={fixture} />);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
});

it("docks without a card to move and puts its popover away on a press in the chat", async () => {
  using fixture = setup();
  const view = (inline: boolean) => (
    <>
      <button type="button">In the chat</button>
      <Card threadRef={threadB} inline={inline} docked fixture={fixture} />
    </>
  );
  await using screen = await render(view(true));
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, true));
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /^Move thread details/ }))
    .not.toBeInTheDocument();

  await screen.rerender(view(false));
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  await page.getByRole("button", { name: "In the chat" }).click();
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
});
