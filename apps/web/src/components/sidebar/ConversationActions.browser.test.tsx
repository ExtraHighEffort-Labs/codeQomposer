import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useConversationActions } from "./ConversationActions";

function Actions({ pending }: { pending: (value: Promise<string | null>) => void }) {
  const { showActions, actionsDialog } = useConversationActions();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          pending(
            showActions(
              [
                { id: "pin", label: "Pin thread", disabled: true },
                {
                  id: "snooze",
                  label: "Snooze",
                  children: [
                    { id: "snooze:hour", label: "In an hour", disabled: true },
                    { id: "snooze:custom", label: "Custom time" },
                  ],
                },
                {
                  id: "auto-settle",
                  label: "Auto-settle behavior",
                  children: [
                    { id: "auto-settle:enabled", label: "Follow settings", checked: true },
                    { id: "auto-settle:disabled", label: "Never", checked: false },
                  ],
                },
              ],
              { x: 260, y: 180 },
              { kind: "thread", title: "Keyboard navigation" },
            ),
          )
        }
      >
        Actions
      </button>
      {actionsDialog}
    </>
  );
}

it("restores the parent action on Escape and skips unavailable submenu choices", async () => {
  const requests: Promise<string | null>[] = [];
  await using screen = await render(<Actions pending={(answer) => requests.push(answer)} />);
  const trigger = screen.getByRole("button", { name: "Actions" });
  const snooze = page.getByRole("button", { name: "Snooze" });
  const custom = page.getByRole("button", { name: "Custom time" });

  await userEvent.click(trigger);
  await expect.element(snooze).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(custom).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(snooze).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(custom).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect(requests[0]).resolves.toBe("snooze:custom");

  await userEvent.click(trigger);
  await expect.element(snooze).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByRole("switch")).toHaveFocus();
  await userEvent.keyboard(" ");
  await expect(requests[1]).resolves.toBe("auto-settle:disabled");

  await userEvent.click(trigger);
  await expect.element(snooze).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect(requests[2]).resolves.toBeNull();
  await userEvent.click(trigger);
  await expect.element(snooze).toHaveFocus();
  await screen.unmount();
  await expect(requests[3]).resolves.toBeNull();
});
