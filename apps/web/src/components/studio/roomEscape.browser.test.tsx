import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { registerRoomEscape } from "./roomEscape";

it("leaves only on an Escape that nothing else in the chat wants", async () => {
  const leave = vi.fn();
  const listen = (button: HTMLButtonElement | null) =>
    button ? registerRoomEscape(button, leave) : undefined;
  await using screen = await render(
    <>
      <div data-chat-column="">
        <button type="button" ref={listen}>
          Back to room
        </button>
        <textarea aria-label="Note" />
        <div
          role="textbox"
          aria-label="Message"
          contentEditable
          suppressContentEditableWarning
          data-testid="composer-editor"
          data-composer-rich-text="true"
        />
        <Menu>
          <MenuTrigger>More</MenuTrigger>
          <MenuPopup>
            <MenuItem>Files</MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      <button type="button">Side panel</button>
    </>,
  );
  const back = screen.getByRole("button", { name: "Back to room" });
  // Every ignored key comes before one that leaves, so an extra call would show in the count.
  const leaves = async (times: number) => {
    await act(() => (back.element() as HTMLElement).focus());
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(leave).toHaveBeenCalledTimes(times));
  };
  await leaves(1);

  // Stopping a running agent takes the key on the window, after the button has heard it.
  const stop = vi.fn((event: KeyboardEvent) => event.preventDefault());
  window.addEventListener("keydown", stop);
  await userEvent.keyboard("{Escape}");
  window.removeEventListener("keydown", stop);
  expect(stop).toHaveBeenCalledOnce();
  await leaves(2);

  await screen.getByRole("textbox", { name: "Note" }).click();
  await userEvent.keyboard("{Escape}");
  await leaves(3);

  await screen.getByRole("button", { name: "Side panel" }).click();
  await userEvent.keyboard("{Escape}");
  await leaves(4);

  await screen.getByRole("button", { name: "More" }).click();
  const menu = () => document.querySelector('[data-slot="menu-popup"]');
  await vi.waitFor(() => expect(menu()?.hasAttribute("data-open")).toBe(true));
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(menu()).toBeNull());
  await leaves(5);

  // A chat opens with its empty composer focused, which leaves too. One with a draft does not.
  const composer = screen.getByRole("textbox", { name: "Message" });
  await composer.click();
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(leave).toHaveBeenCalledTimes(6));
  await userEvent.keyboard("Hello{Escape}");
  await expect.element(composer).toHaveTextContent("Hello");
  await leaves(7);
});
