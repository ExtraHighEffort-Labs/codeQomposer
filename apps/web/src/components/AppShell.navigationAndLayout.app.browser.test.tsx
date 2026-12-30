import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2SearchThreadInput,
  type OrchestrationV2SearchThreadsInput,
  type ProjectMutation,
  RunId,
  type ServerSettingsPatch,
  ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { openCommandPalette } from "~/commandPaletteBus";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { isMacPlatform } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { installCommandPaletteCommands } from "~/shortcuts/commandPaletteCommands";
import { conversationNavigator } from "./sidebar/conversationNavigatorState";
import { startMainAppLocationTracking } from "./sidebar/mainAppLocation";
import { THREAD_SIDEBAR_WIDTH_STORAGE_KEY } from "./threadSidebarWidth";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  emitProject,
  emitProjectRemoved,
  emitThreadDeleted,
  emitThreadShell,
  threadWithHistory,
} from "../../test/fakeEnvironment";

// Register the fake connection before importing the app.
const { list, openApp } = await vi.hoisted(() => import("../../test/appShell"));

const rail = () => page.getByRole("navigation", { name: "Navigation", exact: true });

it("carries a project shortcut back to the conversation without saving it until confirmed", async () => {
  await using app = await openApp(1280);
  using cleanup = new DisposableStack();
  cleanup.defer(startMainAppLocationTracking(app.router));
  const writes: ServerSettingsPatch[] = [];
  using _answer = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }) => {
      writes.push(patch);
      return Effect.succeed(applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, patch));
    },
  );
  const composer = page.getByTestId("composer-editor");
  await expect.element(composer).toBeVisible();
  const home = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  useRightPanelStore.getState().openBrowser(home, null);
  await app.router.navigate({ to: "/settings/appearance" });
  await page.getByRole("combobox", { name: "Search settings" }).fill("preview");
  await page.getByRole("button", { name: "Edit shortcut for Toggle preview", exact: true }).click();
  const recorder = page.getByRole("textbox", { name: "Keys for Toggle preview" });
  await expect.element(recorder).toHaveFocus();
  await userEvent.keyboard("{Control>}j{/Control}");
  await page.viewport(390, 800);
  await expect.element(recorder).toBeInViewport();
  await page.viewport(1280, 800);
  await page.getByRole("button", { name: "Use Ctrl+Alt+J" }).click();
  await page
    .getByRole("group", { name: "Toggle preview", exact: true })
    .getByText("Advanced", { exact: true })
    .click();
  const project = page.getByRole("radio", { name: "render only" });
  await project.click();
  await page.getByRole("button", { name: "Edit beside your work" }).click();

  await expect.element(composer).toBeVisible();
  await expect.element(project).toBeChecked();
  await expect.element(recorder).toHaveAccessibleDescription(/Ctrl\+Alt\+J/);
  await recorder.click();
  await userEvent.keyboard("{Control>}{Alt>}m{/Alt}{/Control}");
  await expect.element(recorder).toHaveAccessibleDescription(/Ctrl\+Alt\+M/);
  useRightPanelStore.getState().close(home);
  await expect.element(recorder).toHaveAccessibleDescription(/Ctrl\+Alt\+M/);
  expect(writes).toHaveLength(0);
  await page.getByRole("button", { name: "Save shortcut", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  expect(writes.map((patch) => patch.projectSettingsOverrides)).toEqual([
    { [PROJECT_ID]: { shortcutOverrides: [{ command: "preview.toggle", key: "mod+alt+m" }] } },
  ]);
  await page.getByRole("button", { name: "Done", exact: true }).click();
});

it("keeps the workspace rail in view while searching and opens the project from the list", async () => {
  await using app = await openApp(900);
  using shortcuts = new DisposableStack();
  shortcuts.defer(installCommandPaletteCommands(app.router));
  const items = rail();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(items).toBeVisible();
  const workspace = () => document.querySelector("[data-mh-workspace]");
  // The list gives its room to the chat until someone asks for it.
  const toggle = items.getByRole("button", { name: "Projects", exact: true });
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await vi.waitFor(() => expect(workspace()).not.toHaveAttribute("data-use-tool-sheet"));
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => expect(workspace()).toHaveAttribute("data-use-tool-sheet"));
  expect([...items.element().querySelectorAll("a, button")].map((item) => item.ariaLabel)).toEqual([
    "Home",
    "Conversations",
    "Library",
    "Automations",
    "Source Control",
    "Workflows",
    "Projects",
    "Appearance",
    "Report an issue",
    "Settings",
  ]);
  const launch = list().getByRole("button", { name: "Search workspace", exact: true });
  await userEvent.click(launch);
  await expect.element(page.getByRole("combobox", { name: "Search workspace" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(launch).toHaveFocus();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.element(toggle).toBeVisible();
  await vi.waitFor(() => expect(workspace()).not.toHaveAttribute("data-use-tool-sheet"));
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.element(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "Search workspace" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(toggle).toHaveFocus();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await userEvent.keyboard("/");
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => expect(workspace()).toHaveAttribute("data-use-tool-sheet"));
  await expect.element(items).toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "Search threads" })).toHaveFocus();

  await userEvent.keyboard("{Escape}");
  await expect.element(launch).toHaveFocus();
  await expect
    .element(list().getByRole("button", { name: "Usage", exact: true }))
    .not.toBeInTheDocument();
  const allowance = list().getByRole("button", { name: /^Account usage/ });
  await allowance.click();
  await expect.element(page.getByRole("button", { name: "View full usage" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(allowance).toHaveFocus();
  const overview = list().getByRole("button", { name: "Overview of render", exact: true });
  await expect.element(overview).toBeVisible();
  await userEvent.click(overview);
  await expect.element(list().getByRole("button", { name: "Back", exact: true })).toBeVisible();
  expect(app.router.state.location.pathname).toMatch(/^\/projects\//);
});

it("opens Home directly from Settings or chat without remounting the covered page or losing drafts", async () => {
  await using app = await openApp(1280, true);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await rail().getByRole("button", { name: "Conversations", exact: true }).click();
  await page.getByRole("link", { name: "Live", exact: true }).click();
  await expect.element(page.getByRole("region", { name: "Live runs" })).toBeVisible();
  const order = (nav: ReturnType<typeof rail>) =>
    nav
      .getByRole("button")
      .elements()
      .map((button) => button.getAttribute("aria-label"));
  const expected = order(rail());
  await rail().getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings).toBeVisible();
  expect(order(settings.getByRole("navigation", { name: "Navigation", exact: true }))).toEqual(
    expected,
  );
  using subscriptions = new DisposableStack();
  subscriptions.defer(startMainAppLocationTracking(app.router));
  const paths: string[] = [];
  subscriptions.defer(
    app.router.subscribe("onBeforeNavigate", ({ toLocation }) => {
      paths.push(toLocation.pathname);
    }),
  );
  await settings.getByRole("button", { name: "Home", exact: true }).click();
  await expect
    .element(page.getByRole("heading", { name: "Pick up where you left off" }))
    .toBeVisible();
  expect(app.router.state.location.hash).toBe("home");
  expect(paths).toEqual([app.router.state.location.pathname]);

  const dashboard = document.querySelector("[data-home-dashboard]");
  expect(dashboard).not.toBeNull();
  await rail().getByRole("button", { name: "Settings", exact: true }).click();
  await expect.element(settings).toBeVisible();
  expect(document.querySelector("[data-home-dashboard]")).toBe(dashboard);
  await userEvent.keyboard("{Escape}");
  await expect.element(settings).not.toBeInTheDocument();
  expect(document.querySelector("[data-home-dashboard]")).toBe(dashboard);

  const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  await app.router.navigate({ to: "/$environmentId/$threadId", params: { ...ref } });
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await userEvent.keyboard("Review at noon");
  paths.length = 0;
  await rail().getByRole("button", { name: "Home", exact: true }).click();
  await expect
    .element(page.getByRole("heading", { name: "Pick up where you left off" }))
    .toBeVisible();
  expect(paths).toEqual([app.router.state.location.pathname]);
  app.router.history.back();
  await expect.element(editor).toHaveTextContent("Review at noon");
});

it("opens the exact message from global search, steps to the next hit and returns to the result", async () => {
  const receipts = threadWithHistory("receipts", 40);
  await using app = await openApp(1280, true, undefined, {
    ...receipts,
    items: receipts.items.map((item) =>
      item.type === "user_message" && item.ordinal > 2
        ? { ...item, text: `Follow-up ${item.ordinal}` }
        : item,
    ),
  });
  using shortcuts = new DisposableStack();
  shortcuts.defer(installCommandPaletteCommands(app.router));
  const navigation = [0, 1].map((index) => ({
    entryId: `receipts-user-${index}`,
    runId: RunId.make(`receipts-run-${index}`),
    startIndex: index,
    count: 1,
  }));
  using _search = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.searchThreads,
    (request: OrchestrationV2SearchThreadsInput) =>
      Effect.succeed({
        matches:
          request.individualMessages && request.query === "question"
            ? navigation.map((item) => ({
                projectId: PROJECT_ID,
                threadId: ThreadId.make("receipts"),
                messageId: MessageId.make(item.entryId),
                source: "user",
                snippet: `receipts: question ${item.startIndex}`,
                messageCreatedAt: null,
              }))
            : [],
      }),
  );
  using _find = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.searchThread,
    (request: OrchestrationV2SearchThreadInput) => {
      const start = navigation.findIndex((item) => item.entryId === request.start?.entryId);
      const current =
        navigation[request.index ?? (Math.max(0, start) + (request.offset ?? 0) + 2) % 2];
      return Effect.succeed({
        snapshotSequence: 1,
        totalMatches: 2,
        activeIndex: current?.startIndex ?? 1,
        match: current ? { entryId: current.entryId, runId: current.runId, occurrence: 0 } : null,
        navigation,
      });
    },
  );
  await expect.element(list().getByRole("button", { name: "Search workspace" })).toBeVisible();
  await userEvent.keyboard("{Control>}k{/Control}");
  const search = page.getByRole("combobox", { name: "Search workspace" });
  await expect.element(search).toHaveFocus();
  await search.fill("question");
  const first = page.getByRole("option", { name: /receipts.*question\s*0\b/i });
  await expect.element(first).toBeVisible();
  await first.click();
  await expect.element(page.getByRole("button", { name: /Back to results/ })).toBeVisible();
  const expectHit = (text: string) =>
    vi.waitFor(() => {
      const hit = document.querySelector("[data-find-selected]");
      expect(hit?.textContent).toContain(text);
      const [bounds, bar] = [
        hit!.getBoundingClientRect(),
        document.querySelector("[data-thread-find-bar]")!.getBoundingClientRect(),
      ];
      expect(bounds.top).toBeGreaterThanOrEqual(bar.bottom - 1);
      expect(bounds.bottom).toBeLessThan(window.innerHeight);
    });
  await expectHit("question 0");
  await page.getByRole("button", { name: "Next match" }).click();
  await expectHit("question 1");
  await page.getByRole("button", { name: /Back to results/ }).click();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("question");
  await expect.element(first).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  await expectHit("question 0");
  await userEvent.keyboard("{Control>}[BracketLeft]{/Control}");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{Control>}[BracketRight]{/Control}");
  await expectHit("question 0");
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: "receipts" },
    hash: "message=receipts-user-1&find=question&occurrence=0",
  });
  await expectHit("question 1");
});

it("keeps slash and Save in the file editor without touching the chat draft", async () => {
  const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  const relativePath = "comment.ts";
  const original = "const guests = 3;\n";
  let contents = original;
  const writes: string[] = [];
  using _read = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({ relativePath, contents, byteLength: contents.length, truncated: false }),
  );
  using _write = answerRpc(
    WS_METHODS.projectsWriteFile,
    (input: { relativePath: string; contents: string }) => {
      writes.push(input.relativePath);
      contents = input.contents;
      return Effect.succeed({ relativePath: input.relativePath });
    },
  );
  await using _app = await openApp(1440);
  const composer = page.getByTestId("composer-editor");
  await composer.click();
  await userEvent.keyboard("Keep this prompt");
  useRightPanelStore.getState().openFile(ref, relativePath);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const activeEditor = () => document.activeElement?.shadowRoot?.activeElement;
  await vi.waitFor(() => expect(activeEditor()?.matches("[data-content]")).toBe(true));
  await userEvent.keyboard("// ");
  await vi.waitFor(() => expect(activeEditor()?.textContent).toContain("// const guests"));
  const review = page.getByRole("button", { name: "Review changes", exact: true });
  await expect.element(review).toBeVisible();
  expect(writes).toEqual([]);
  await userEvent.keyboard(
    isMacPlatform(navigator.platform) ? "{Meta>}s{/Meta}" : "{Control>}s{/Control}",
  );
  await expect.element(review).not.toBeInTheDocument();
  expect(writes).toEqual([relativePath]);
  expect(contents).toBe(`// ${original}`);
  await expect.element(composer).toHaveTextContent("Keep this prompt");
});

it("focuses local thread search with slash and returns to workspace search on Escape", async () => {
  await using _app = await openApp(1280);
  const button = list().getByRole("button", { name: "Search workspace", exact: true });
  const search = page.getByRole("combobox", { name: "Search threads" });
  await expect.element(search).toBeVisible();
  await expect.element(search).toHaveAttribute("aria-expanded", "false");
  // Thread entry restores focus on mount. Start the shortcut from the loaded workspace.
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  button.element().focus();
  await expect.element(button).toHaveFocus();
  await userEvent.keyboard("/");
  await expect.element(search).toHaveFocus();
  await userEvent.fill(search, "home");
  await expect.element(search).toHaveAttribute("aria-expanded", "true");
  await userEvent.keyboard("{Escape}");
  // The first Escape clears the query and offers the recent searches, the second one leaves.
  await expect.element(search).toHaveValue("");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveAttribute("aria-expanded", "false");
  await expect.element(search).toBeVisible();
  await expect.element(button).toHaveFocus();
});

it("finds a conversation from the compact navigator and opens the thread waiting for an answer", async () => {
  await using app = await openApp(1440);
  await expect
    .element(page.getByRole("button", { name: "Toggle plans panel" }))
    .not.toBeInTheDocument();
  const trigger = rail().getByRole("button", { name: "Conversations", exact: true });
  conversationNavigator.openWithPayload(trigger.element() as HTMLElement);
  const dialog = page.getByRole("dialog", { name: "Conversations" });
  const input = dialog.getByPlaceholder("Search threads or projects...");
  await expect.element(input).toHaveFocus();
  await userEvent.fill(input, "receipts");
  await page.viewport(390, 780);
  await expect.element(input).toHaveValue("receipts");
  await expect.element(input).toHaveFocus();
  await page.viewport(1440, 800);
  await expect.element(dialog.getByText("Thread receipts", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Thread billing", { exact: true })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger.element()));
  conversationNavigator.openWithPayload(trigger.element() as HTMLElement);
  await userEvent.click(dialog.getByRole("button", { name: /Needs you/ }));
  await expect
    .element(dialog.getByText("Thread receipts", { exact: true }))
    .not.toBeInTheDocument();
  await userEvent.click(dialog.getByText("Thread billing", { exact: true }));
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/billing`),
  );
  await expect.element(dialog).not.toBeInTheDocument();
});

it("opens the archive separately and restores only the chosen conversation", async () => {
  await using app = await openApp(1440, true);
  conversationNavigator.open(null);
  const dialog = page.getByRole("dialog", { name: "Conversations" });
  await expect.element(dialog.getByText("Thread home", { exact: true })).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Northwind", exact: true }));
  await expect.element(dialog.getByText("Thread home", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(dialog.getByRole("button", { name: "New thread in Northwind" }))
    .toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "render", exact: true }));
  await expect.element(dialog.getByRole("button", { name: "New thread in render" })).toBeVisible();
  await expect.element(dialog.getByText("Thread retired", { exact: true })).not.toBeInTheDocument();
  await userEvent.click(dialog.getByRole("button", { name: "Archived" }));
  await expect.element(dialog.getByText("Thread older", { exact: true })).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Northwind", exact: true }));
  await expect.element(dialog.getByText("Thread older", { exact: true })).not.toBeInTheDocument();
  await userEvent.click(dialog.getByRole("button", { name: "All projects", exact: true }));
  const restores = () =>
    dispatchedCommands().filter((command) => command.type === "thread.unarchive");
  expect(restores()).toHaveLength(0);
  await userEvent.click(dialog.getByRole("option", { name: /Thread retired.*Restore/ }));
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/retired`),
  );
  expect(restores().map((command) => command.threadId)).toEqual(["retired"]);
});

it("switches from the command palette to a project overview using the keyboard", async () => {
  await using app = await openApp(1280);
  using shortcuts = new DisposableStack();
  shortcuts.defer(installCommandPaletteCommands(app.router));
  await expect
    .element(page.getByRole("button", { name: "Toggle plans panel" }))
    .not.toBeInTheDocument();
  openCommandPalette({ query: "Conversations" });
  const action = page.getByRole("option", { name: /^Conversations/ });
  await expect.element(action).toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{Enter}");
  const history = page.getByRole("main", { name: "Conversations" });
  await expect.element(history.getByText("Thread home", { exact: true })).toBeVisible();
  const input = history.getByRole("searchbox", { name: "Search conversations" });
  await userEvent.fill(input, "receipts");
  await expect.element(history.getByText("Thread receipts", { exact: true })).toBeVisible();
  await expect.element(history.getByText("Thread home", { exact: true })).not.toBeInTheDocument();
  await userEvent.keyboard("{Control>}k{/Control}");
  const search = page.getByRole("combobox", { name: "Search workspace" });
  await expect.element(search).toHaveFocus();
  await userEvent.fill(search, "render");
  await expect
    .element(
      page
        .getByRole("listbox", { name: "Search results" })
        .getByRole("option", { name: /^render/i })
        .first(),
    )
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/projects\//));
});

it("keeps the conversation column from scrolling around its timeline", async () => {
  await using _app = await openApp(1280);
  const column = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>("[data-chat-column]");
    if (!element?.querySelector(".mh-composer-form")) throw new Error("The composer is not shown.");
    return element;
  });
  expect(column.scrollHeight).toBe(column.clientHeight);
});

it("reviews a project deletion from the sidebar without navigating or deleting on cancel", async () => {
  await using app = await openApp(1280);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const original = app.router.state.location.href;
  const actions = list().getByRole("button", { name: "Project actions for render" });
  await expect.element(actions).toBeVisible();
  actions.element().focus();
  await userEvent.keyboard("{Enter}");
  const remove = page.getByRole("button", { name: "Delete project…" });
  await expect.element(remove).toBeVisible();
  await remove.click();
  const review = page.getByRole("dialog", { name: /Delete render from/ });
  await expect
    .element(review.getByText("Files and folders on disk, and their Git branches"))
    .toBeVisible();
  const confirm = review.getByRole("button", { name: "Delete project", exact: true });
  await expect.element(confirm).toHaveAttribute("aria-disabled", "true");
  await expect
    .element(review.getByRole("checkbox", { name: /Also delete 7 conversations/ }))
    .not.toBeChecked();
  await userEvent.keyboard("{Escape}");
  await expect.element(review).not.toBeInTheDocument();
  await expect.element(actions).toBeVisible();
  expect(app.router.state.location.href).toBe(original);
});

it("holds a project deletion's review and the open chat steady until the project is gone", async () => {
  const mutations: ProjectMutation[] = [];
  const deleted = Promise.withResolvers<void>();
  using _mutate = answerRpc(WS_METHODS.projectsMutate, (mutation: ProjectMutation) => {
    mutations.push(mutation);
    return Effect.as(
      Effect.promise(() => deleted.promise),
      {},
    );
  });
  await using app = await openApp(1280);
  await using cleanup = new AsyncDisposableStack();
  // The environment shell outlives this app, so later tests need these back.
  cleanup.defer(async () => {
    await emitProject({ id: PROJECT_ID, title: "render", workspaceRoot: "/workspace/render" });
    await emitThreadShell(threadWithHistory("home", 1));
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // Its question would keep the project from being deleted.
  await emitThreadShell(threadWithHistory("billing", 1));
  const actions = list().getByRole("button", { name: "Project actions for render" });
  await expect.element(actions).toBeVisible();
  // A cold start focuses the composer again and shifts the list, so neither keys nor a point hold.
  (actions.element() as HTMLElement).click();
  await page.getByRole("button", { name: "Delete project…" }).click();
  const review = page.getByRole("dialog", { name: /Delete render from/ });
  const agreed = review.getByRole("checkbox", { name: /Also delete 7 conversations/ });
  await agreed.click();
  const confirm = review.getByRole("button", { name: "Delete project", exact: true });
  await expect.element(confirm).not.toHaveAttribute("aria-disabled");
  (confirm.element() as HTMLElement).click();
  await vi.waitFor(() => expect(mutations).toHaveLength(1));
  // The server deletes conversations one at a time, the open one first.
  await emitThreadDeleted(ThreadId.make("home"));
  await expect.element(page.getByTestId("composer-editor")).not.toBeInTheDocument();
  await expect.element(review.getByText("7 conversations are deleted")).toBeVisible();
  await expect.element(agreed).toBeChecked();
  await expect
    .element(page.getByText("This conversation is no longer available"))
    .not.toBeInTheDocument();

  await emitProjectRemoved(PROJECT_ID);
  deleted.resolve();
  await expect.element(review).not.toBeInTheDocument();
  // Home opens next; its draft waits on a project file this server never sends.
  expect(app.router.state.location.pathname).toBe("/");
  await expect.element(actions).not.toBeInTheDocument();
  expect(mutations[0]).toMatchObject({
    type: "project.delete",
    projectId: PROJECT_ID,
    force: true,
    reviewedThreads: {
      threadIds: expect.toSatisfy(
        (ids: string[]) =>
          ids.toSorted().join() ===
          [
            "billing",
            "header-variant",
            "home",
            "layout-variant",
            "older",
            "receipts",
            "retired",
          ].join(),
      ),
      olderSettledCount: 0,
    },
  });
});

/** Header buttons whose centre another element would take the click for. */
function coveredHeaderControls() {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      ":is([data-workspace-tool-row], [data-workspace-titlebar-controls]) button:enabled",
    ),
  ).flatMap((button) => {
    const box = button.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return [];
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return button.contains(hit) ? [] : [button.getAttribute("aria-label") ?? button.textContent];
  });
}

it("gives every header control its own hit area with Files maximized and returns to the same split", async () => {
  using _file = answerRpc(
    WS_METHODS.projectsReadFile,
    ({ relativePath }: { relativePath: string }) =>
      Effect.succeed({
        relativePath,
        contents: "const guests = 3;\n",
        byteLength: 18,
        truncated: false,
      }),
  );
  await using _app = await openApp(1280);
  const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  using cleanup = new DisposableStack();
  cleanup.defer(() => removeLocalStorageItem(`t3code:preview-panel-width:${scopedThreadKey(ref)}`));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  const panels = useRightPanelStore.getState();
  panels.openFile(ref, "booking.ts");
  panels.openFile(ref, "rooms.ts");
  panels.activateSurface(ref, "file:booking.ts");
  const split = page.getByRole("separator", { name: "Resize workspace panel" });
  await expect.element(split).toBeVisible();
  // The first frame still uses the window's width; the panel then measures its own row.
  await expect.element(split).not.toHaveAttribute("aria-valuemax", "896");
  const initial = Number(split.element().getAttribute("aria-valuenow"));
  split.element().focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(split).toHaveAttribute("aria-valuenow", String(initial + 8));
  await vi.waitFor(() => expect(coveredHeaderControls()).toEqual([]));

  page.getByRole("button", { name: "Maximize panel", exact: true }).element().focus();
  await userEvent.keyboard("{Enter}");
  const back = page.getByRole("button", { name: "Return to chat", exact: true });
  for (const [width, height] of [
    [390, 800],
    [1536, 900],
    [1366, 768],
    [1280, 800],
  ] as const) {
    await page.viewport(width, height);
    await expect.element(back).toBeVisible();
    await vi.waitFor(() => expect(coveredHeaderControls(), `${width}x${height}`).toEqual([]));
  }

  page.getByRole("button", { name: "Add panel surface", exact: true }).element().focus();
  await userEvent.keyboard("{Tab}");
  await expect.element(back).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(split).toHaveAttribute("aria-valuenow", String(initial + 8));
  await expect.element(editor).toHaveFocus();
  expect(document.querySelector('[data-active-tab="true"]')?.textContent).toContain("booking.ts");
  await vi.waitFor(() => expect(coveredHeaderControls()).toEqual([]));

  await page.viewport(390, 800);
  await expect.element(back).toBeVisible();
  await vi.waitFor(() => expect(coveredHeaderControls()).toEqual([]));
});

it("restores Projects and both manual widths after a narrow window and phone sheet", async () => {
  await using _app = await openApp(1280);
  const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  useRightPanelStore.getState().close(ref);
  const toggle = rail().getByRole("button", { name: "Projects", exact: true });
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  const edge = page.getByRole("separator", { name: "Resize Sidebar" });
  await expect.element(edge).toHaveAttribute("aria-valuenow", "256");
  expect(rail().element().getBoundingClientRect().width).toBe(44);
  expect(list().element().getBoundingClientRect().width).toBe(256);
  edge.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(edge).toHaveAttribute("aria-valuenow", "264");
  await userEvent.keyboard("{Enter}");
  await expect.element(edge).toHaveAttribute("aria-valuenow", "256");
  await userEvent.keyboard("{End}");
  await expect.element(edge).toHaveAttribute("aria-valuenow", "436");
  await page.viewport(768, 800);
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.element(edge).toHaveAttribute("aria-valuenow", "284");
  await edge.click();
  await page.viewport(390, 800);
  await expect.element(edge).not.toBeInTheDocument();
  await page.viewport(1280, 800);
  await expect.element(edge).toHaveAttribute("aria-valuenow", "436");
  await page.getByRole("button", { name: "Reset Projects width" }).click();
  await expect.element(edge).toHaveAttribute("aria-valuenow", "256");
  expect(localStorage.getItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull();

  await vi.waitFor(() => expect(list().element().getBoundingClientRect().width).toBe(256));
  const toolKey = `t3code:preview-panel-width:${scopedThreadKey(ref)}`;
  using cleanup = new DisposableStack();
  cleanup.defer(() => removeLocalStorageItem(toolKey));
  useRightPanelStore.getState().show(ref);
  const tool = page.getByRole("separator", { name: "Resize workspace panel" });
  await expect.element(tool).toBeVisible();
  await expect.element(tool).not.toHaveAttribute("aria-valuemax", "896");
  const initial = Number(tool.element().getAttribute("aria-valuenow"));
  tool.element().focus();
  await userEvent.keyboard("{ArrowLeft}");
  const chosen = String(initial + 8);
  await expect.element(tool).toHaveAttribute("aria-valuenow", chosen);
  await expect.element(edge).toHaveAttribute("aria-valuenow", "256");
  await page.viewport(1120, 754);
  await expect.element(tool).toBeVisible();
  await expect.element(edge).toHaveAttribute("aria-valuenow", "240");
  expect(localStorage.getItem(toolKey)).toBe(chosen);
  await page.viewport(390, 800);
  await expect.element(page.getByRole("button", { name: "Return to chat" })).toBeVisible();
  await page.viewport(1280, 800);
  await expect.element(tool).toHaveAttribute("aria-valuenow", chosen);
  await page.getByRole("button", { name: "Reset workspace panel width" }).click();
  await expect.element(tool).toHaveAttribute("aria-valuenow", String(initial));
  expect(localStorage.getItem(toolKey)).toBeNull();
});
