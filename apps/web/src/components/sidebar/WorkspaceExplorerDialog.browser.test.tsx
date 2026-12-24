import { EnvironmentId, ProjectId, ThreadId, MessageId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import { CommandPalette } from "../CommandPalette";
import { closeThreadFind, useThreadFindStore } from "../chat/threadFindStore";
import { openWorkspaceExplorer } from "./WorkspaceExplorer";
import "../../index.css";

const state = vi.hoisted(() => ({
  go: vi.fn(),
  retry: vi.fn(),
  threads: [] as ReadonlyArray<unknown>,
}));
vi.mock("./useWorkspaceNavigation", () => ({ useWorkspaceDestination: () => state.go }));
vi.mock("../../state/entities", async (load) => ({
  ...(await load<typeof import("../../state/entities")>()),
  useQuietThreadShells: () => state.threads,
  usePaletteThreadShells: () => state.threads,
  useDelegatedUnderParent: () => new Set<string>(),
}));
vi.mock("../../state/environments", async (load) => ({
  ...(await load<typeof import("../../state/environments")>()),
  useEnvironments: () => ({
    environments: ["Desktop", "Laptop"].map((label) => ({
      environmentId: label.toLowerCase(),
      label,
      connection: { phase: "connected" },
      serverConfig: null,
      entry: { target: { _tag: "PrimaryConnectionTarget" } },
    })),
    isReady: true,
  }),
}));
vi.mock("../../state/queries", async (load) => ({
  ...(await load<typeof import("../../state/queries")>()),
  useThreadSearch: (ids: readonly string[], query: string) => ({
    query,
    isPending: false,
    failed: false,
    retry: state.retry,
    sources: ids.map((environmentId) => ({
      environmentId,
      status: environmentId === "desktop" ? "ready" : "failed",
    })),
    matches:
      query === "gift card" && ids.includes("desktop")
        ? ["earlier", "later"].map((label, i) => ({
            environmentId: EnvironmentId.make("desktop"),
            threadId: ThreadId.make("gifts"),
            messageId: MessageId.make(label),
            snippet: i
              ? "I added a gift card to checkout."
              : "The gift card should expire in June.",
            source: i ? "assistant" : "user",
            messageCreatedAt: i ? "2026-12-12T16:00:00.000Z" : "2026-12-10T16:00:00.000Z",
          }))
        : [],
  }),
}));

function setup() {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  closeThreadFind();
  state.go.mockReset();
  state.retry.mockReset();
  state.threads = ["desktop", "laptop"].map((id) =>
    makeThreadFixture({
      environmentId: EnvironmentId.make(id),
      id: ThreadId.make("gifts"),
      projectId: ProjectId.make("project-web"),
      title: "Gift cards",
    }),
  );
}

const ui = (
  <CommandPalette>
    <button type="button" onClick={openWorkspaceExplorer}>
      Open explorer
    </button>
  </CommandPalette>
);
const input = () => page.getByRole("combobox", { name: "Search workspace" });

it("opens a workspace tool through command search and hands focus back to the opener", async () => {
  setup();
  await using screen = await render(ui);
  const opener = screen.getByRole("button", { name: "Open explorer" });
  await opener.click();
  await expect.element(input()).toHaveFocus();
  await userEvent.keyboard(">changes");
  await page.getByRole("option", { name: "Changes", exact: true }).click();
  expect(state.go).toHaveBeenCalledExactlyOnceWith("changes");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(opener).toHaveFocus();
});

it.each([
  ["Conversations", "/runs?view=history"],
  ["runs", "/runs"],
  ["inbox", "/runs?view=needs-you"],
] as const)("opens %s and restores the search after a further navigation", async (query, href) => {
  setup();
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "Open explorer" }).click();
  await page.getByRole("combobox", { name: "Machine" }).selectOptions("laptop");
  await page.getByRole("button", { name: "Commands", exact: true }).click();
  await input().fill(query);
  await userEvent.keyboard("{ArrowLeft}{Enter}");
  await vi.waitFor(() => expect(screen.router?.state.location.href).toBe(href));
  await act(() => screen.router?.navigate({ to: "/settings/general" }));
  await act(() => screen.router?.history.back());
  await vi.waitFor(() => expect(screen.router?.state.location.href).toBe(href));
  await act(() => screen.router?.history.back());
  await expect.element(input()).toHaveFocus();
  await expect.element(input()).toHaveValue(query);
  expect((input().element() as HTMLInputElement).selectionStart).toBe(query.length - 1);
  await expect
    .element(page.getByRole("button", { name: "Commands", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect.element(page.getByRole("combobox", { name: "Machine" })).toHaveValue("laptop");
});

it("clears the query, tab and machine separately on Escape and opens the right machine's chat", async () => {
  setup();
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "Open explorer" }).click();
  const machine = page.getByRole("combobox", { name: "Machine" });
  await machine.selectOptions("laptop");
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  await userEvent.keyboard("gift{Escape}");
  await expect.element(input()).toHaveValue("");
  await expect
    .element(page.getByRole("button", { name: "Chats", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(machine).toHaveValue("laptop");
  await userEvent.keyboard("{Escape}");
  await expect.element(machine).toHaveValue("");
  await machine.selectOptions("laptop");
  await userEvent.keyboard("gift{Enter}");
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/laptop/gifts"));
});

it("keeps both messages in the same chat, retries only the failed source and restores the selected message on Back", async () => {
  setup();
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "Open explorer" }).click();
  await page.getByRole("button", { name: "Messages", exact: true }).click();
  await input().fill("gift card");
  const earlier = page.getByRole("option", { name: /expire in June/ });
  await expect.element(earlier).toBeVisible();
  await page.getByRole("button", { name: "Retry Laptop" }).click();
  expect(state.retry).toHaveBeenCalledExactlyOnceWith("laptop");
  await input().click();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(earlier).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(useThreadFindStore.getState().start?.entryId).toBe("earlier"));
  expect(screen.router?.state.location.pathname).toBe("/desktop/gifts");
  await act(() => screen.router?.history.back());
  await expect.element(input()).toHaveValue("gift card");
  await expect.element(input()).toHaveFocus();
  await expect.element(earlier).toHaveAttribute("data-restored", "");
  await act(() => closeThreadFind());
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(useThreadFindStore.getState().start?.entryId).toBe("earlier"));
});
