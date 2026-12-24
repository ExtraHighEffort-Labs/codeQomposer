import type { ProjectIconOverride } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";
import { ProjectIconPickerDialog } from "./ProjectIconPickerDialog";

it("saves no icon while the pasted text is not an emoji", async () => {
  const onSelect = vi.fn<(icon: ProjectIconOverride) => void>();
  const onOpenChange = vi.fn();
  await using _screen = await render(
    <ProjectIconPickerDialog
      current={{ kind: "emoji", emoji: "💻" }}
      projectName="Shared repo"
      open
      onOpenChange={onOpenChange}
      onSelect={onSelect}
    />,
  );
  const pasted = page.getByRole("textbox", { name: "Another emoji" });
  const save = page.getByRole("button", { name: "Save icon" });

  await userEvent.fill(pasted, "abc");
  await userEvent.click(save);
  await expect.element(pasted).toHaveFocus();
  await expect.element(pasted).toHaveAccessibleDescription(/not an emoji/);
  expect(onSelect).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();

  // Choosing one from the list settles it.
  await userEvent.click(page.getByRole("button", { name: "Rocket" }));
  await expect.element(pasted).toHaveValue("");
  await userEvent.click(save);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({ kind: "emoji", emoji: "🚀" });
});
