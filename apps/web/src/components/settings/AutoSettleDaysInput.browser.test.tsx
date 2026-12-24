import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AutoSettleDaysInput } from "./AutoSettleDaysInput";

it("says what is wrong, saves nothing until it is right, and gives up on Escape", async () => {
  const onCommit = vi.fn();
  await using screen = await render(
    <AutoSettleDaysInput title="Days before settling" value={7} onCommit={onCommit} />,
  );
  const days = screen.getByRole("spinbutton", { name: "Days before settling" });

  await days.fill("91");
  await expect.element(days).not.toHaveAttribute("aria-invalid");
  await userEvent.tab();
  await expect.element(days).toHaveAttribute("aria-invalid", "true");
  await expect.element(days).toHaveAccessibleDescription("Enter a whole number from 1 to 90.");
  expect(onCommit).not.toHaveBeenCalled();

  await days.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(days).toHaveValue(7);
  await expect.element(days).not.toHaveAttribute("aria-invalid");

  await days.fill("30");
  await userEvent.keyboard("{Enter}");
  expect(onCommit.mock.calls.map(([value]) => value)).toEqual([30]);
});
