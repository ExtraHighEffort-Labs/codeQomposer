import "~/index.css";

import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
  threadWithQuestion,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

function previewRequest(): FakeThread {
  const thread = threadWithQuestion("layouts", "Where should the archive go?");
  return {
    ...thread,
    shellRequest: true,
    items: thread.items.map((item) =>
      item.type !== "user_input_request"
        ? item
        : {
            ...item,
            questions: [
              ...item.questions.map((question) => ({
                ...question,
                multiSelect: true,
                options: [
                  {
                    label: "Projects tab",
                    value: "tab",
                    description: "Alongside Active",
                    preview: "**Active** · Archived",
                  },
                  {
                    label: "Sidebar drawer",
                    value: " drawer ",
                    description: "Under Projects",
                    preview: "## Sidebar\n\n- Projects\n- Archived",
                  },
                ],
              })),
              { id: "note", header: "Note", question: "Any instructions?", options: [] },
            ],
          },
    ),
  };
}

async function narrowWindow(): Promise<AsyncDisposable> {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(900, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

it("keeps preview browsing separate from choosing and preserves exact answers through a failed send", async () => {
  await using _viewport = await narrowWindow();
  let hold = true;
  using _environment = installFakeEnvironment([threadWithHistory("home", 1), previewRequest()], {
    acceptCommands: true,
    holdCommand: (command) => hold && command.type === "runtime-request.respond",
  });
  removeLocalStorageItem("chat_thread_sidebar_open");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/" + ENVIRONMENT_ID + "/home"] }),
  );
  await router.load();
  // AppRoot owns its router so the inbox reads the real thread subscription.
  await using _app = await render(<AppRoot router={router} />, { router: false });
  // A window this narrow starts with the sidebar away; put it back so the page keeps its width.
  const sidebar = page.getByRole("button", { name: "Toggle main sidebar", exact: true });
  await sidebar.click();
  await page
    .getByRole("navigation", { name: "Navigation", exact: true })
    .getByRole("button", { name: "Needs you", exact: true })
    .click();
  await sidebar.click();
  await expect.element(sidebar).toHaveAttribute("aria-expanded", "false");
  const inbox = page.getByRole("region", { name: "Needs you", exact: true });
  const row = inbox.getByRole("button", { name: /Thread layouts/ });
  await row.click();

  const first = inbox.getByRole("checkbox", { name: /Projects tab/ });
  const second = inbox.getByRole("checkbox", { name: /Sidebar drawer/ });
  const preview = inbox.getByRole("button", { name: "Try it · Projects tab" });
  const tab = page.getByRole("dialog", { name: "Projects tab" });
  const drawer = page.getByRole("dialog", { name: "Sidebar drawer" });
  const responses = () =>
    dispatchedCommands().filter((cmd) => cmd.type === "runtime-request.respond");
  await first.click();
  await preview.click();
  await tab.getByRole("button", { name: "Sidebar drawer" }).click();
  await expect.element(drawer.getByRole("heading", { name: "Sidebar", exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(preview).toHaveFocus();
  await expect.element(first).toBeChecked();
  await expect.element(second).not.toBeChecked();
  await userEvent.keyboard("{Escape}");
  await expect.element(row).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(first).toBeChecked();

  await preview.click();
  await tab.getByRole("button", { name: "Sidebar drawer" }).click();
  await drawer.getByRole("button", { name: "Use this option" }).click();
  await expect.element(first).toBeChecked();
  await expect.element(second).toBeChecked();
  const send = inbox.getByRole("button", { name: "Send answer" });
  await expect.element(send).toBeDisabled();
  const note = inbox.getByRole("textbox", { name: "Your answer" });
  await note.fill("Keep it simple");
  await expect.element(send).toBeEnabled();
  await inbox.getByRole("button", { name: "Clear answer" }).click();
  await expect.element(note).toHaveFocus();
  await expect.element(send).toBeDisabled();
  await note.fill("Keep it");
  note.element().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      isComposing: true,
      bubbles: true,
    }),
  );
  await note.fill("Keep it simple");
  expect(responses()).toEqual([]);
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  const expected = {
    threadId: "layouts",
    requestId: "layouts-request",
    answers: { choice: ["tab", " drawer "], note: "Keep it simple" },
  };
  await vi.waitFor(() => expect(responses()).toMatchObject([expected]));
  await expect.element(inbox.getByRole("button", { name: "Sending…" })).toBeDisabled();
  await expect.element(note).toBeDisabled();
  hold = false;
  await rejectPendingCommand("The connection changed.");
  await expect.element(send).toBeEnabled();
  await expect.element(note).toHaveValue("Keep it simple");
  await expect.element(first).toBeChecked();
  await expect.element(second).toBeChecked();
  await send.click();
  await vi.waitFor(() => expect(responses()).toMatchObject([expected, expected]));
});
