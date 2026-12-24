/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "The header controls of a maximized Files panel do not cover each other",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo", { "booking.ts": "export const guests = 3;\n" });
    const thread = await t3.thread({ project, title: "Guest count", messages: ["Start"] });
    await t3.open(thread);
    await screen.getByRole("button", "Toggle right panel").tap();
    await screen.getByRole("button", "Files").tap();
    await screen.getByRole("button", "Maximize panel").tap();
    await screen.getByRole("button", "Return to chat").waitFor();
    await app.screenshot("files-maximized");

    await expect
      .poll(() =>
        browser.evaluate(() =>
          Array.from(
            document.querySelectorAll<HTMLElement>(
              ":is([data-workspace-tool-row], [data-workspace-titlebar-controls]) button:enabled",
            ),
          ).flatMap((button) => {
            const box = button.getBoundingClientRect();
            const x = box.x + box.width / 2;
            const hit = document.elementFromPoint(x, box.y + box.height / 2);
            return x < 0 || button.contains(hit)
              ? []
              : [button.getAttribute("aria-label") ?? button.textContent];
          }),
        ),
      )
      .toEqual([]);

    await screen.getByRole("button", "Return to chat").tap();
    await expect(screen.getByRole("button", "Maximize panel")).toBeVisible();
  },
);
