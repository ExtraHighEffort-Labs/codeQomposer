import "~/index.css";
import { BLANK_ROLE } from "@t3tools/client-runtime/state/role-cards";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  PreviewStreamEvents,
  PreviewStreamInput,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  DEFAULT_SERVER_SETTINGS,
  FOCUSED_FEATURES,
  type KnowledgeNote,
  type KnowledgeReadInput,
  type KnowledgeState,
  type KnowledgeSubscribeInput,
  ProjectId,
  ProviderInstanceId,
  type ModelComparisonApplyInput,
  type ModelComparisonBaseInput,
  type ProjectMutation,
  MessageId,
  RunId,
  type OrchestrationV2SearchThreadInput,
  type OrchestrationV2SearchThreadsInput,
  ThreadId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
  type PreviewOpenInput,
  type PreviewResizeInput,
  type PreviewSessionSnapshot,
  type PreviewVersion,
  type PreviewVersionKeepInput,
  type ReviewDiffPreviewInput,
  type VcsSetStagedInput,
  type VcsStatusStreamEvent,
  type DecideRoleHandoffInput,
  type ProposeRoleHandoffInput,
  type ProjectRole,
  type RoleOpenInput,
  type RoleTeam,
  type RoleTeamInput,
  type RoleHandoff,
  type ServerSettingsPatch,
  type TicketState,
  type TicketWalkthrough,
  type TicketWalkthroughInput,
  WS_METHODS,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { conversationNavigator } from "./sidebar/conversationNavigatorState";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { openCommandPalette } from "~/commandPaletteBus";
import { installCommandPaletteCommands } from "~/shortcuts/commandPaletteCommands";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { THREAD_SIDEBAR_WIDTH_STORAGE_KEY } from "./threadSidebarWidth";
import { startMainAppLocationTracking } from "./sidebar/mainAppLocation";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { isMacPlatform } from "~/lib/utils";
import { updatePreviewServerSnapshot } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useDiffPanelStore } from "~/diffPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  emitVcsStatus,
  answerRpc,
  assistantItem,
  dispatchedCommands,
  emitProject,
  emitProjectRemoved,
  emitThreadDeleted,
  emitThreadEvent,
  emitThreadShell,
  isThreadSubscribed,
  runningRun,
  threadWithHistory,
  threadWithQuestion,
  userItem,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { clearFeedbackThread } from "./preview/feedbackStorage";
import { closeComparison, saveComparison, showComparison } from "./chat/modelComparisonStore";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const streams = vi.hoisted(() => ({
  pages: new Map<string, PreviewStreamEvents>(),
  sent: [] as (PreviewStreamInput & { readonly tabId: string })[],
}));

// Live pages stream over a socket of their own, so this stands in for its client.
vi.mock(import("@t3tools/client-runtime/preview/server-browser-stream"), async (original) => ({
  ...(await original()),
  createPreviewStreamClient: (({ tabId }: { tabId: string }, events: PreviewStreamEvents) => {
    streams.pages.set(tabId, events);
    // The server gives a tab nobody is using to whoever opens it.
    queueMicrotask(() =>
      events.onControl?.({ canOperate: true, controller: "you", generation: 1, dialog: null }),
    );
    return {
      send: (input: PreviewStreamInput) => streams.sent.push({ ...input, tabId }),
      setPaused: () => undefined,
      setFrameCap: () => true,
      stop: () => streams.pages.delete(tabId),
    };
  }) as never,
  createPreviewFramePainter: (_canvas, onPainted) => ({
    paint: () => onPainted?.(),
    stop: () => undefined,
  }),
}));

vi.mock(import("~/state/previewStream"), async (original) => {
  const access = { url: "ws://preview.test", token: "test" };
  return { ...(await original()), usePreviewStreamAccess: () => access as never };
});

const NORTHWIND_ID = ProjectId.make("northwind");
const comparisonThreads = ["layout-variant", "header-variant"] as const;

async function openApp(
  width: number,
  acceptCommands = false,
  http?: (url: URL) => Response | undefined,
  receipts: FakeThread = threadWithHistory("receipts", 2),
  retired: FakeThread = threadWithHistory("retired", 1),
  others: ReadonlyArray<FakeThread> = [],
  settings: Record<string, unknown> = {},
  agentRoles = false,
) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, 800);
  // The app keeps the environment shell across routes in this browser session.
  const environment = installFakeEnvironment(
    [
      threadWithHistory("home", 1),
      receipts,
      ...comparisonThreads.map((name) => threadWithHistory(name, 1)),
      {
        ...threadWithQuestion("billing", "Which invoices should be included?"),
        shellRequest: true,
      },
      { ...retired, archived: true },
      { ...threadWithHistory("older", 1), archived: true },
      ...others,
    ],
    {
      capabilities: {
        conditionalFileWrite: true,
        requiredWorktreeBootstrap: true,
        modelComparison: true,
        serverBrowser: true,
        projectShortcutOverrides: true,
        planProposals: true,
        plannedConnectorPolicy: true,
        previewVersionKeep: true,
        featureSettings: true,
        agentRoles,
      },
      settings: { defaultThreadEnvMode: "local", ...settings },
      extraProjects: [{ id: NORTHWIND_ID, title: "Northwind" }],
      acceptCommands,
      threadFind: true,
      ...(http && { http }),
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectFoldersEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/home`] }));
  await router.load();
  const screen = await render(<AppRoot router={router} />, { router: false });
  return {
    router,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      const home = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
      useRightPanelStore.getState().removeThread(home);
      useComposerDraftStore.getState().clearComposerContent(home);
      environment[Symbol.dispose]();
      appAtomRegistry.reset();
      removeLocalStorageItem("chat_thread_sidebar_open");
      removeLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY);
      await page.viewport(previous.width, previous.height);
    },
  };
}

const rail = () => page.getByRole("navigation", { name: "Navigation", exact: true });
const list = () => page.getByRole("navigation", { name: "Threads", exact: true });

it("keeps the draft and last file when switching workspace tools and stages only the chosen path", async () => {
  const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  const stages: VcsSetStagedInput[] = [];
  using _preview = answerRpc(
    WS_METHODS.reviewGetDiffPreview,
    ({ cwd, file }: ReviewDiffPreviewInput) =>
      Effect.succeed({
        cwd,
        generatedAt: DateTime.makeUnsafe("2026-12-21T00:00:00Z"),
        sources: [
          {
            id: "working-tree",
            kind: "working-tree",
            title: "Uncommitted",
            baseRef: "HEAD",
            headRef: null,
            diff: file
              ? "diff --git a/booking.ts b/booking.ts\n--- a/booking.ts\n+++ b/booking.ts\n@@ -1 +1 @@\n-before\n+after\n"
              : "",
            diffHash: file ? "displayed" : "metadata",
            patchesDeferred: !file,
            truncated: false,
            files: [{ path: "booking.ts", previousPath: null, additions: 1, deletions: 1 }],
          },
        ],
      }),
  );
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
  using _stage = answerRpc(WS_METHODS.vcsSetStaged, (input: VcsSetStagedInput) => {
    if (input.staged) stages.push(input);
    return Effect.void;
  });
  const files = ["booking.ts", "rooms.ts"].map((path) => ({ path, insertions: 1, deletions: 0 }));
  const local = {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "fix/guests",
    hasWorkingTreeChanges: true,
    workingTree: {
      files,
      insertions: 2,
      deletions: 0,
      staging: files.map(({ path }) => ({
        path,
        staged: false,
        unstaged: true,
        conflicted: false,
      })),
    },
  };
  const remote = { hasUpstream: false, aheadCount: 0, behindCount: 0, pr: null };
  using _refresh = answerRpc(WS_METHODS.vcsRefreshStatus, () =>
    Effect.succeed({ ...local, ...remote }),
  );
  await using _app = await openApp(1280);
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await userEvent.keyboard("Keep the guest count");
  await emitVcsStatus({ _tag: "snapshot", local, remote });
  const panels = useRightPanelStore.getState();
  panels.openFile(ref, "booking.ts");
  panels.openFile(ref, "rooms.ts");
  const tools = page.getByRole("toolbar", { name: "Workspace tools" });
  const tool = (name: string) => tools.getByRole("button", { name, exact: true });
  await expect.element(tool("Files")).toHaveAttribute("aria-pressed", "true");
  panels.activateSurface(ref, "file:booking.ts");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-active-tab="true"]')?.textContent).toContain("booking.ts"),
  );
  tool("Files").element().focus();
  await userEvent.keyboard("{End}");
  await expect.element(tool("Changes")).toHaveFocus();
  await expect.element(tool("Files")).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Enter}");
  await expect.element(tool("Changes")).toHaveAttribute("aria-pressed", "true");
  await expect.element(editor).toBeInViewport();
  useDiffPanelStore.getState().selectGitScope(ref, "unstaged");
  await page.getByRole("button", { name: "Mark booking.ts reviewed", exact: true }).click();
  await page.getByText("Working tree 2", { exact: true }).click();
  await page.getByRole("button", { name: "Stage booking.ts", exact: true }).click();
  await vi.waitFor(() =>
    expect(stages).toMatchObject([
      {
        filePaths: ["booking.ts"],
        expectedBranch: "fix/guests",
        review: { path: "booking.ts", sourceKind: "working-tree", diffHash: "displayed" },
      },
    ]),
  );
  const message = page.getByRole("textbox", { name: "Commit message", exact: true });
  await message.fill("Preserve guest count");
  await tool("Files").click();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-active-tab="true"]')?.textContent).toContain("booking.ts"),
  );
  await expect.element(editor).toHaveTextContent("Keep the guest count");
  await tool("Changes").click();
  await expect.element(message).toHaveValue("Preserve guest count");
});

it("names the branch the open chat's folder is really on and opens its controls", async () => {
  await using _app = await openApp(1280);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const sign = page.getByLabelText("Where the agent works").first();

  const local = {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "hotfix/rooms",
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
  };
  const remote = { hasUpstream: false, aheadCount: 0, behindCount: 0, pr: null };
  await emitVcsStatus({ _tag: "snapshot", local, remote });
  await expect.element(sign.getByText(/rooms$/)).toBeVisible();
  await expect
    .element(sign.getByRole("button", { name: "Branch hotfix/rooms in the main checkout" }))
    .toBeVisible();
  await emitVcsStatus({ _tag: "snapshot", local: { ...local, refName: null }, remote });
  await sign.getByRole("button", { name: "Detached HEAD, Main checkout" }).click();
  await page.getByRole("menuitem", { name: "Branch and worktree details" }).click();
  // Pinned beside the chat where it fits, floating where it does not.
  await expect.element(page.getByLabelText("Thread details", { exact: true })).toBeVisible();
});

it("compares saved site versions after closing the live tab and returns to the request with the draft intact", async () => {
  const threadId = ThreadId.make("receipts");
  const saved: PreviewVersion[] = [3, 2, 1].map((version) => ({
    threadId,
    version,
    id: `ce94041c-47a6-4842-b1a1-2f192d328ba${version}`,
    runId: RunId.make(`receipts-run-${version - 1}`),
    tabId: "closed",
    siteKey: "receipts-site",
    runtime: "server",
    root: "",
    route: "/",
    port: 5173,
    branch: "main",
    checkpoint: null,
    profileId: null,
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: 0,
    createdAt: `2026-12-17T12:0${version}:00.000Z`,
    captures: [
      {
        id: `ce94041c-47a6-4842-b1a1-2f192d328bb${version}`,
        device: "phone",
        region: "footer",
        width: 390,
        height: 844,
        scrollX: 0,
        scrollY: version * 1000,
      },
    ],
  }));
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 800;
  const src = canvas.toDataURL();
  canvas.width = 390;
  canvas.height = 844;
  const phone = canvas.toDataURL();
  using _versions = answerRpc(WS_METHODS.previewVersionList, (input: { threadId: ThreadId }) =>
    Effect.succeed({ versions: input.threadId === threadId ? saved : [] }),
  );
  using _images = answerRpc(WS_METHODS.previewVersionRead, ({ id }: { id: string }) =>
    Effect.succeed({ src: saved.some((entry) => entry.id === id) ? src : phone }),
  );
  await using app = await openApp(1280, false, undefined, threadWithHistory("receipts", 3));
  const ref = scopeThreadRef(ENVIRONMENT_ID, threadId);
  await using _feedback = { [Symbol.asyncDispose]: () => clearFeedbackThread(ref) };
  using _panel = {
    [Symbol.dispose]() {
      useRightPanelStore.getState().removeThread(ref);
      useComposerDraftStore.getState().clearComposerContent(ref);
    },
  };
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId },
  });
  await expect.element(page.getByRole("button", { name: "View Version 3" })).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await userEvent.keyboard("Keep this draft");
  // The background launcher also binds B to open a browser.
  useRightPanelStore.getState().show(ref);
  await expect.element(page.getByRole("heading", { name: "Open a surface" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Browser B", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Compare changes", exact: true }).click();
  const workspace = page.getByRole("dialog", { name: "Compare site versions" });
  const openVersions = async () => {
    const versions = page.getByRole("button", { name: /^Versions/ });
    if (versions.elements().length) return versions.click();
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Versions/ }).click();
  };
  const divider = workspace.getByRole("slider", { name: /^Divider: Before is Version 2/ });
  await expect.element(divider).toBeInViewport();
  await expect.element(divider).toHaveFocus();
  await userEvent.keyboard("{Home}{Shift>}{ArrowRight}{/Shift}");
  await expect.element(divider).toHaveAttribute("aria-valuetext", "10% Before");
  await workspace.getByRole("button", { name: "Sizes", exact: true }).click();
  await workspace.getByRole("combobox", { name: "Aligned to" }).selectOptions("footer");
  await workspace.getByRole("button", { name: "Open Phone in Swipe" }).click();
  await expect.element(divider).toHaveAttribute("aria-valuetext", "10% Before");
  const firstFrame = workspace.getByRole("button", { name: /^Version 1,/ });
  await firstFrame.click();
  await expect
    .element(workspace.getByRole("slider", { name: /Before is Version 1, After is Version 3/ }))
    .toBeInViewport();
  await expect.element(firstFrame).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(workspace.getByRole("button", { name: /^Version 2,/ })).toHaveFocus();
  await userEvent.keyboard("b");
  await expect.element(divider).toHaveAttribute("aria-valuetext", "10% Before");
  await userEvent.keyboard("{Escape}");
  await expect.element(workspace).not.toBeInTheDocument();
  await openVersions();
  const history = page.getByRole("region", { name: "Version history" });
  await history.getByRole("button", { name: "Version 1", exact: true }).click();
  await expect.element(page.getByText("Viewing Version 1", { exact: true })).toBeVisible();
  await history.getByRole("button", { name: "Compare changes" }).click();
  await expect
    .element(workspace.getByRole("slider", { name: /Before is Version 1, After is Version 3/ }))
    .toBeInViewport();
  await workspace.getByRole("button", { name: "Pin", exact: true }).click();
  await workspace.getByRole("button", { name: "Pin a note on Version 3" }).click();
  await workspace.getByRole("textbox", { name: "Note 1" }).fill("Change the button to coral");
  await workspace.getByRole("button", { name: "Add to draft" }).click();
  await expect.element(workspace).not.toBeInTheDocument();
  const draft = useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, threadId));
  expect(draft?.images).toHaveLength(1);
  expect(draft?.previewAnnotations[0]?.comment).toContain("Change the button to coral");
  await openVersions();
  await page.getByRole("button", { name: "Jump to turn for Version 1" }).click();
  await expect.element(page.getByText("receipts: question 0", { exact: true })).toBeInViewport();
  await expect.element(editor).toHaveTextContent("Keep this draft #1 Change the button to coral");

  await page.getByRole("button", { name: "Pin feedback", exact: true }).click();
  const picture = page.getByRole("button", { name: "Add a pin to the frozen preview" });
  await expect.element(picture).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}{Enter}");
  const note = page.getByRole("textbox", { name: "Comment 1", exact: true });
  await expect.element(note).toHaveFocus();
  await note.fill("Make the headline shorter");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText(/Saved on this device/)).toBeVisible();
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("home") },
  });
  await expect.element(page.getByText(/Saved on this device/)).not.toBeInTheDocument();
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId },
  });
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect.element(note).toHaveValue("Make the headline shorter");
  await page.getByRole("button", { name: "Review 1 comment" }).click();
  await expect.element(page.getByRole("button", { name: "Back to your notes" })).toHaveFocus();
  await page.getByRole("button", { name: "Redact private info" }).click();
  const cover = page.getByRole("button", { name: "Redacted area 1" });
  await expect.element(cover).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}{ArrowUp}");
  await expect.element(cover).toHaveFocus();
  const add = page.getByRole("button", { name: "Add to chat", exact: true });
  await expect.element(add).toBeEnabled();
  const reviewed = document.querySelector<HTMLImageElement>("[data-fbr-still] img")!;
  const burned = reviewed.src;
  expect(burned).not.toBe(src);
  await reviewed.decode();
  const context = canvas.getContext("2d")!;
  canvas.width = 1280;
  canvas.height = 800;
  context.drawImage(reviewed, 0, 0);
  expect(context.getImageData(550, 390, 1, 1).data[3]).toBe(255);
  await add.click();
  const added = useComposerDraftStore.getState().getComposerDraft(ref);
  expect(added?.previewAnnotations.at(-1)?.comment).toContain("Make the headline shorter");
  await expect
    .element(editor)
    .toHaveTextContent(
      "Keep this draft #1 Change the button to coral #1 Make the headline shorter",
    );
  expect(added?.images).toHaveLength(2);
  expect(added?.images.at(-1)?.previewUrl).toBe(burned);
  expect(added?.prompt).toContain("Keep this draft");
  expect(added?.previewAnnotations[0]?.comment).toContain("Change the button to coral");
  expect(added?.previewAnnotations.at(-1)?.pageUrl).toBe("http://localhost:5173/");
});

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

async function newNorthwindDraft(app: Awaited<ReturnType<typeof openApp>>) {
  conversationNavigator.open(null);
  const dialog = page.getByRole("dialog", { name: "Conversations" });
  await userEvent.click(dialog.getByRole("button", { name: "Northwind", exact: true }));
  await userEvent.click(dialog.getByRole("button", { name: "New thread in Northwind" }));
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//));
  const id = DraftId.make(
    decodeURIComponent(app.router.state.location.pathname.slice("/draft/".length)),
  );
  await expect.element(dialog).not.toBeInTheDocument();
  return id;
}

it("keeps model search and focus across the mobile composer breakpoint", async () => {
  await using _app = await openApp(375);
  await expect.element(page.getByRole("button", { name: "Expand composer" })).toBeVisible();
  const trigger = page.getByRole("button", { name: /^GPT-5\.4/ });
  await trigger.click();
  const search = page.getByPlaceholder("Search by model or task");
  await search.fill("GPT-5.5");
  const match = page.getByRole("option", { name: /GPT-5\.5/ });
  await expect.element(match).toBeVisible();
  for (const [width, height] of [
    [780, 375],
    [375, 780],
    [780, 375],
  ] as const) {
    await page.viewport(width, height);
    await expect.element(search).toHaveValue("GPT-5.5");
    await expect.element(search).toHaveFocus();
    await expect.element(match).toBeVisible();
    await expect.element(page.getByRole("option", { name: /GPT-5\.4/ })).not.toBeInTheDocument();
  }
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(trigger).toBeVisible();
});

it("starts a separate worktree for each confirmed model once even on a double click", async () => {
  await using app = await openApp(1280, true);
  const commit = "a".repeat(40);
  const bases: ModelComparisonBaseInput[] = [];
  using _base = answerRpc(WS_METHODS.modelComparisonBase, (input: ModelComparisonBaseInput) => {
    bases.push(input);
    return Effect.succeed({ commit });
  });
  // Every worktree send first asks whether the project sets worktrees up with its own commands.
  const layoutRead = Promise.withResolvers<{ readonly commands: [] }>();
  using _layout = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.promise(() => layoutRead.promise),
  );
  const launches: OrchestrationV2ThreadLaunchInput[] = [];
  using _answer = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: OrchestrationV2ThreadLaunchInput) => {
      launches.push(input);
      return Effect.succeed({ threadId: input.threadId, resumed: false, sequence: 1 });
    },
  );
  const id = await newNorthwindDraft(app);
  const drafts = useComposerDraftStore.getState();
  using _draft = {
    [Symbol.dispose]() {
      drafts.clearDraftThread(id);
      closeComparison();
      removeLocalStorageItem("t3code:comparisons:v1");
    },
  };
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  drafts.setDraftThreadContext(id, { branch: "main" });
  await userEvent.click(editor);
  const trigger = document.querySelector<HTMLButtonElement>("[data-chat-provider-model-picker]")!;
  await userEvent.click(trigger);
  const compare = page.getByRole("button", { name: "Compare", exact: true });
  const other = page.getByRole("option", { name: /GPT-5.5/ }).first();
  await compare.click();
  await other.click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(trigger.innerText).not.toContain("GPT-5.5");
  await compare.click();
  await other.click();
  await page.getByRole("button", { name: "Use both", exact: true }).click();
  const send = page.getByRole("button", { name: "Start 2 runs" });
  await expect.element(send).toBeVisible();
  expect(launches).toEqual([]);
  const prompt = "Compare two designs for this archive";
  await userEvent.type(editor, prompt);
  await send.dblClick();
  expect(launches).toEqual([]);
  layoutRead.resolve({ commands: [] });
  await expect.element(page.getByRole("dialog", { name: "Compare results" })).toBeVisible();
  expect(bases).toEqual([expect.objectContaining({ projectId: "northwind", branch: "main" })]);
  expect(launches.map((x) => x.modelSelection?.model).sort()).toEqual(["gpt-5.4", "gpt-5.5"]);
  expect(new Set(launches.map((x) => x.threadId)).size).toBe(2);
  expect(new Set(launches.map((x) => x.initialMessage?.messageId)).size).toBe(2);
  for (const input of launches)
    expect(input).toMatchObject({
      workspaceStrategy: { type: "worktree", baseRef: commit },
      projectId: "northwind",
      initialMessage: { text: prompt },
    });
  expect(dispatchedCommands().filter((x) => x.type === "message.dispatch")).toEqual([]);
});

it("protects the reference and the compared versions on the server and says when older ones are gone", async () => {
  const threadId = ThreadId.make("bounded");
  // The server removed versions 1 and 2 to stay within its limit.
  let saved: PreviewVersion[] = [5, 4, 3].map((version) => ({
    threadId,
    version,
    id: `ae94041c-47a6-4842-b1a1-2f192d328ba${version}`,
    runId: RunId.make(`bounded-run-${version - 3}`),
    tabId: "closed",
    siteKey: "bounded-site",
    runtime: "server",
    root: "",
    route: "/",
    port: 5173,
    branch: "main",
    checkpoint: null,
    profileId: null,
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: 0,
    createdAt: `2026-12-17T12:0${version}:00.000Z`,
  }));
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 800;
  const src = canvas.toDataURL();
  const numberOf = (id: string) => saved.find((entry) => entry.id === id)?.version;
  const kept: string[] = [];
  const held: Array<ReadonlyArray<number | undefined>> = [];
  using _versions = answerRpc(WS_METHODS.previewVersionList, (input: { threadId: ThreadId }) =>
    Effect.sync(() => ({ versions: input.threadId === threadId ? saved : [] })),
  );
  using _images = answerRpc(WS_METHODS.previewVersionRead, () => Effect.succeed({ src }));
  using _keep = answerRpc(WS_METHODS.previewVersionKeep, (input: PreviewVersionKeepInput) =>
    Effect.sync(() => {
      kept.push(`${input.kept ? "keep" : "release"} ${numberOf(input.id)}`);
      saved = saved.map((entry) =>
        entry.id === input.id ? { ...entry, kept: input.kept } : entry,
      );
      return saved.find((entry) => entry.id === input.id)!;
    }),
  );
  using _hold = answerRpc(WS_METHODS.previewVersionHold, ({ ids }: { ids: string[] }) => {
    const pair = ids.map(numberOf);
    held.push(pair);
    return Stream.make(undefined).pipe(
      Stream.concat(Stream.never),
      Stream.ensuring(Effect.sync(() => held.splice(held.indexOf(pair), 1))),
    );
  });
  await using app = await openApp(1280, false, undefined, threadWithHistory("bounded", 3));
  using _panel = {
    [Symbol.dispose]() {
      useRightPanelStore.getState().removeThread(scopeThreadRef(ENVIRONMENT_ID, threadId));
      removeLocalStorageItem("t3code:preview-compare-reference:v1");
    },
  };
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId },
  });
  await page.getByRole("button", { name: "Compare changes", exact: true }).click();
  const workspace = page.getByRole("dialog", { name: "Compare site versions" });
  await expect
    .element(workspace.getByRole("slider", { name: /Before is Version 4, After is Version 5/ }))
    .toBeInViewport();
  await vi.waitFor(() => expect(held).toEqual([[4, 5]]));
  expect(kept).toEqual([]);

  const choose = async (side: RegExp, use: string) => {
    await workspace.getByRole("button", { name: "Choose the reference version" }).click();
    await workspace.getByRole("radio", { name: side }).click();
    await workspace.getByRole("button", { name: use }).click();
  };
  await choose(/^Save before/, "Use Version 4");
  await vi.waitFor(() => expect(kept).toEqual(["keep 4"]));
  await choose(/^Keep after/, "Use Version 5");
  await vi.waitFor(() => expect(kept.toSorted()).toEqual(["keep 4", "keep 5", "release 4"]));

  await userEvent.keyboard("{Escape}");
  await expect.element(workspace).not.toBeInTheDocument();
  await vi.waitFor(() => expect(held).toEqual([]));
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect
    .element(page.getByText("Older versions were removed to stay within the storage limit."))
    .toBeVisible();
});

it("keeps model previews and pins with their runs and only applies the reviewed pick", async () => {
  const commit = "b".repeat(40);
  const runs = comparisonThreads.map((name, index) => ({
    threadId: ThreadId.make(name),
    messageId: MessageId.make(name + "-user-0"),
    instanceId: ProviderInstanceId.make("codex"),
    model: index ? "gpt-5.5" : "gpt-5.4",
  }));
  const versions: PreviewVersion[] = runs.map(({ threadId }, i) => ({
    threadId,
    version: i + 1,
    id: `de94041c-47a6-4842-b1a1-2f192d328ba${i}`,
    runId: RunId.make(threadId + "-run-0"),
    tabId: threadId,
    siteKey: "comparison" + i,
    runtime: "server",
    root: "",
    route: "/",
    port: 5173 + i,
    branch: "model-" + i,
    checkpoint: null,
    profileId: null,
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: 0,
    createdAt: "2026-12-17T12:01:00.000Z",
  }));
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 800;
  const src = canvas.toDataURL();
  using _versions = answerRpc(
    WS_METHODS.previewVersionList,
    ({ threadId }: { threadId: ThreadId }) =>
      Effect.succeed({ versions: versions.filter((v) => v.threadId === threadId) }),
  );
  using _images = answerRpc(WS_METHODS.previewVersionRead, () => Effect.succeed({ src }));
  const applied: ModelComparisonApplyInput[] = [];
  using _read = answerRpc(WS_METHODS.modelComparisonReview, () =>
    Effect.succeed({
      branch: "main",
      head: commit,
      destination: "/workspace/render",
      token: "reviewed",
      blocked: null,
      localChanges: ["notes.md"],
      files: [{ path: "theme.css", additions: 1, deletions: 0, diff: "+body { color: coral }" }],
    }),
  );
  using _apply = answerRpc(WS_METHODS.modelComparisonApply, (input: ModelComparisonApplyInput) => {
    applied.push(input);
    return Effect.succeed({ branch: "main", head: commit, files: ["theme.css"] });
  });
  await using _app = await openApp(1280, true);
  using _comparison = {
    [Symbol.dispose]() {
      closeComparison();
      removeLocalStorageItem("t3code:comparisons:v1");
    },
  };
  const key = saveComparison({
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    branch: "main",
    startFromOrigin: false,
    baseCommit: commit,
    runs,
    picked: null,
  });
  expect(key).toBeTruthy();
  showComparison(key!);
  const dialog = page.getByRole("dialog", { name: "Compare results" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true }).first();
  await expect.element(dialog.getByText("layout-variant: question 0")).toBeVisible();
  await button("Split").click();
  await expect.element(dialog.getByRole("img", { name: /preview · v1$/ })).toBeVisible();
  await expect.element(dialog.getByRole("img", { name: /preview · v2$/ })).toBeVisible();
  await button("Slider").click();
  const divider = dialog.getByRole("slider", { name: "Comparison divider" });
  await expect.element(divider).toBeVisible();
  divider.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(divider).toHaveValue("61");
  await button("Pick").click();
  await button("Undo").click();
  const useResult = dialog.getByRole("button", { name: /^Use this result/ });
  await expect.element(useResult).not.toBeInTheDocument();
  await button("Pick").click();
  await useResult.click();
  await expect.element(button("Apply 1 file to main")).toBeEnabled();
  expect(applied).toEqual([]);
  await button("Apply 1 file to main").click();
  await expect.element(dialog.getByText(/Applied 1 file to main/)).toBeVisible();
  expect(applied).toEqual([
    {
      projectId: PROJECT_ID,
      threadId: "layout-variant",
      runId: "layout-variant-run-0",
      baseCommit: commit,
      token: "reviewed",
    },
  ]);
  await button("Combine parts").click();
  const place = dialog.getByRole("button", { name: /Use arrow keys to move the pin/ });
  await place.click({ position: { x: 62, y: 50 } });
  const note = dialog.getByRole("textbox", { name: "Note for pin 1" });
  await expect.element(note).toHaveFocus();
  await userEvent.fill(note, "Keep this layout");
  await button("View").click();
  await place.click({ position: { x: 123, y: 82 } });
  await userEvent.fill(dialog.getByRole("textbox", { name: "Note for pin 2" }), "Use this header");
  await button("Review draft").click();
  const draft = dialog.getByRole("textbox", { name: "Combined prompt" });
  await expect.element(draft).toBeVisible();
  expect((draft.element() as HTMLTextAreaElement).value).toMatch(
    /v1.*Keep this layout.*v2.*Use this header/s,
  );
  await userEvent.keyboard("{Escape}");
  await button("Resume draft").click();
  await expect.element(draft).toBeVisible();
  expect(dispatchedCommands().filter((x) => x.type === "message.dispatch")).toEqual([]);
});

it("keeps archived and older settled results in their comparison and says when a worktree is gone", async () => {
  const worktreePath = "/worktrees/retired";
  using _status = answerRpc(WS_METHODS.subscribeVcsStatus, ({ cwd }: { cwd: string }) =>
    cwd === worktreePath
      ? Stream.make({
          _tag: "snapshot",
          local: {
            isRepo: false,
            hasPrimaryRemote: false,
            isDefaultRef: false,
            refName: null,
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          },
          remote: null,
        } satisfies VcsStatusStreamEvent).pipe(Stream.concat(Stream.never))
      : Stream.never,
  );
  await using _app = await openApp(
    1280,
    true,
    undefined,
    undefined,
    { ...threadWithHistory("retired", 1), worktreePath },
    [{ ...threadWithHistory("settled-long-ago", 1), olderSettled: true }],
  );
  using _comparison = {
    [Symbol.dispose]() {
      closeComparison();
      removeLocalStorageItem("t3code:comparisons:v1");
    },
  };
  const runs = ["retired", "settled-long-ago", "deleted"].map((name) => ({
    threadId: ThreadId.make(name),
    messageId: MessageId.make(name + "-user-0"),
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  }));
  const key = saveComparison({
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    branch: "main",
    startFromOrigin: false,
    baseCommit: "b".repeat(40),
    runs,
    picked: runs[0]!.threadId,
  });
  showComparison(key!);
  const dialog = page.getByRole("dialog", { name: "Compare results" });
  await expect.element(dialog.getByText("retired: question 0")).toBeVisible();
  const results = dialog.getByRole("article");
  const archived = results.nth(0);
  await expect.element(archived.getByText("Picked")).toBeVisible();
  await expect.element(archived.getByText("Archived", { exact: true })).toBeVisible();
  await expect.element(archived.getByText(/worktree was cleaned up/)).toBeVisible();
  const settled = results.nth(1);
  await settled.getByRole("button", { name: /^Full reply/ }).click();
  await expect.element(settled.getByText("Answer 0 for settled-long-ago.")).toBeVisible();
  await expect.element(settled.getByText("Archived", { exact: true })).not.toBeInTheDocument();
  await expect.element(results).toHaveLength(2);
  await dialog.getByRole("button", { name: /^Use this/ }).click();
  await expect.element(dialog.getByText(/This result is archived/)).toBeVisible();
  await archived.getByRole("button", { name: /^Unarchive/ }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.unarchive", threadId: "retired" }),
    ),
  );
});

it("uses each compared page in place, keeps it through links and opens a closed one again", async () => {
  streams.pages.clear();
  streams.sent.length = 0;
  const threads = ["menu-a", "menu-b"].map((name) => ({
    ...threadWithHistory(name, 1),
    worktreePath: "/worktrees/" + name,
  }));
  const runs = threads.map(({ id }, index) => ({
    threadId: ThreadId.make(id),
    messageId: MessageId.make(id + "-user-0"),
    instanceId: ProviderInstanceId.make("codex"),
    model: index ? "gpt-5.5" : "gpt-5.4",
  }));
  const versions: PreviewVersion[] = runs.map(({ threadId }, index) => ({
    threadId,
    version: 1,
    id: `be94041c-47a6-4842-b1a1-2f192d328ba${index}`,
    runId: RunId.make(threadId + "-run-0"),
    tabId: threadId + "-tab",
    siteKey: "menu" + index,
    runtime: "server",
    root: "",
    route: "/",
    port: 5173 + index,
    branch: "main",
    checkpoint: null,
    profileId: null,
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: 0,
    createdAt: "2026-12-17T12:01:00.000Z",
  }));
  const tab = (threadId: string, tabId: string, url: string): PreviewSessionSnapshot => ({
    threadId,
    tabId,
    runtime: "server",
    navStatus: { _tag: "Success", url, title: "Menu" },
    viewport: { _tag: "freeform", width: 1280, height: 800 },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-12-17T12:01:00.000Z",
  });
  const live = tab("menu-a", "menu-a-tab", "http://localhost:5173/");
  using _versions = answerRpc(
    WS_METHODS.previewVersionList,
    ({ threadId }: { threadId: ThreadId }) =>
      Effect.succeed({ versions: versions.filter((version) => version.threadId === threadId) }),
  );
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 800;
  using _images = answerRpc(WS_METHODS.previewVersionRead, () =>
    Effect.succeed({ src: canvas.toDataURL() }),
  );
  const saves: unknown[] = [];
  using _save = answerRpc(WS_METHODS.previewVersionSave, (input: unknown) => {
    saves.push(input);
    return Effect.never;
  });
  using _sessions = answerRpc(WS_METHODS.previewList, ({ threadId }: { threadId: ThreadId }) =>
    Effect.succeed({
      sessions: threadId === live.threadId ? [live] : [],
      serverEpoch: "epoch",
      revision: 1,
    }),
  );
  using _servers = answerRpc(WS_METHODS.subscribeDiscoveredLocalServers, () =>
    Stream.make({
      servers: [
        {
          host: "localhost",
          port: 5190,
          url: "http://localhost:5190/",
          processName: "node",
          pid: 4,
          terminal: null,
          agent: { threadId: ThreadId.make("menu-b") },
        },
      ],
      scannedAt: "2026-12-17T12:01:00.000Z",
    }).pipe(Stream.concat(Stream.never)),
  );
  const opened: PreviewOpenInput[] = [];
  const tabs = new Map([[live.tabId, live]]);
  using _open = answerRpc(WS_METHODS.previewOpen, (input: PreviewOpenInput) => {
    opened.push(input);
    const session = {
      ...tab(input.threadId, "opened", input.url!),
      viewport: input.viewport,
    };
    tabs.set(session.tabId, session);
    return Effect.succeed(session);
  });
  const sizes: PreviewResizeInput[] = [];
  using _resize = answerRpc(WS_METHODS.previewResize, (input: PreviewResizeInput) => {
    sizes.push(input);
    // Like the server, only the conversation that owns a tab can resize it.
    const session = tabs.get(input.tabId);
    return session?.threadId === input.threadId
      ? Effect.succeed({ ...session, viewport: input.viewport })
      : Effect.die(`No tab ${input.tabId} in ${input.threadId}`);
  });
  await using _app = await openApp(1280, true, undefined, undefined, undefined, threads);
  using _comparison = {
    [Symbol.dispose]() {
      closeComparison();
      removeLocalStorageItem("t3code:comparisons:v1");
    },
  };
  showComparison(
    saveComparison({
      environmentId: ENVIRONMENT_ID,
      projectId: PROJECT_ID,
      branch: "main",
      startFromOrigin: false,
      baseCommit: "b".repeat(40),
      runs,
      picked: null,
    })!,
  );
  const dialog = page.getByRole("dialog", { name: "Compare results" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const pill = (index: number) =>
    dialog.getByRole("group", { name: "Shown result" }).getByRole("button").nth(index);
  await expect.element(button("Live")).toHaveAttribute("aria-pressed", "true");
  await expect.element(button("Release control")).not.toBeInTheDocument();

  const input = dialog.getByRole("textbox", { name: "Browser page" });
  await expect.element(input).toBeEnabled();
  input.element().focus();
  await userEvent.keyboard("2");
  expect(streams.sent).toContainEqual(expect.objectContaining({ type: "key", key: "2" }));
  await expect.element(pill(0)).toHaveAttribute("aria-pressed", "true");

  const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("menu-a"));
  await act(() =>
    updatePreviewServerSnapshot(ref, {
      ...live,
      navStatus: { _tag: "Loading", url: "http://localhost:5173/book#order", title: "" },
    }),
  );
  await expect.element(button("Back to start")).toBeEnabled();
  await expect.element(input).toHaveFocus();
  await button("Back to start").click();
  expect(streams.sent).toContainEqual({
    type: "navigate",
    url: "http://localhost:5173/",
    tabId: "menu-a-tab",
  });

  await dialog.getByRole("combobox", { name: "Page size" }).selectOptions("iphone-se");
  await vi.waitFor(() => expect(sizes.at(-1)?.viewport).toMatchObject({ presetId: "iphone-se" }));

  input.element().focus();
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
  await expect.element(dialog).toHaveFocus();
  await userEvent.keyboard("2");
  await expect.element(pill(1)).toHaveAttribute("aria-pressed", "true");
  await expect.element(dialog.getByText("Saved picture · v1")).toBeVisible();
  await expect.element(dialog.getByText("No live page is open.")).toBeVisible();
  await button("Open live page").click();
  // The new tab takes the chosen size and stays in place.
  await vi.waitFor(() =>
    expect(sizes.at(-1)).toMatchObject({
      threadId: "menu-b",
      tabId: "opened",
      viewport: { presetId: "iphone-se" },
    }),
  );
  await vi.waitFor(() => expect(streams.pages.has("opened")).toBe(true));
  expect(opened).toMatchObject([
    { threadId: "menu-b", url: "http://localhost:5190/", runtime: "server", reveal: false },
  ]);
  await expect.element(dialog.getByText("Saved picture · v1")).not.toBeInTheDocument();

  await button("Snapshot").click();
  await expect.element(dialog.getByText("Saved picture · v1")).toBeVisible();
  expect(streams.pages.size).toBe(0);
  await button("Close comparison").click();
  await vi.waitFor(() =>
    expect(sizes.findLast((size) => size.tabId === "menu-a-tab")?.viewport).toEqual(live.viewport),
  );
  expect(saves).toEqual([]);
});

it("keeps Compare clear of the window buttons and resizes its replies by keyboard and pointer", async () => {
  await using _app = await openApp(1280);
  const { style } = document.documentElement;
  style.setProperty("--workspace-native-controls-inset", "138px");
  using _comparison = {
    [Symbol.dispose]() {
      style.removeProperty("--workspace-native-controls-inset");
      closeComparison();
      removeLocalStorageItem("t3code:comparisons:v1");
      removeLocalStorageItem("t3code:comparison-replies-width");
    },
  };
  showComparison(
    saveComparison({
      environmentId: ENVIRONMENT_ID,
      projectId: PROJECT_ID,
      branch: "main",
      startFromOrigin: false,
      runs: comparisonThreads.map((name) => ({
        threadId: ThreadId.make(name),
        messageId: MessageId.make(name + "-user-0"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      })),
      picked: null,
    })!,
  );
  const dialog = page.getByRole("dialog", { name: "Compare results" });
  await expect.element(dialog.getByRole("button", { name: "Slider", exact: true })).toBeVisible();
  const covered = () =>
    [...dialog.element().querySelectorAll("button, select")].flatMap((control) => {
      const box = control.getBoundingClientRect();
      return box.width > 0 && box.top < 48 && box.right > window.innerWidth - 138
        ? [control.textContent || control.getAttribute("aria-label")]
        : [];
    });
  expect(getComputedStyle(dialog.element()).getPropertyValue("-webkit-app-region")).toBe("no-drag");
  expect(covered()).toEqual([]);

  const divider = dialog.getByRole("separator", { name: "Resize replies" });
  const replies = dialog.getByRole("region", { name: "Model replies" });
  const width = () => Math.round(replies.element().getBoundingClientRect().width);
  const initial = width();
  divider.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await vi.waitFor(() => expect(width()).toBe(initial + 8));
  const box = divider.element().getBoundingClientRect();
  await act(() => {
    const at = (type: string, clientX: number) =>
      divider.element().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX,
          clientY: box.y + 200,
          isPrimary: true,
          pointerId: 1,
        }),
      );
    at("pointerdown", box.x);
    at("pointermove", box.x + 60);
    at("pointerup", box.x + 60);
  });
  await vi.waitFor(() => expect(width()).toBe(initial + 68));
  expect(covered()).toEqual([]);
  await dialog.getByRole("button", { name: "Reset replies width" }).click();
  await vi.waitFor(() => expect(width()).toBe(initial));

  await page.viewport(700, 800);
  await expect.element(divider).not.toBeInTheDocument();
  expect(width()).toBe(700);
  expect(covered()).toEqual([]);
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

/** A Swarm whose one task is verified, and the walkthrough the server builds for it. */
function serveWalkthrough(runId: string) {
  const threadId = ThreadId.make("home");
  const board = (version: number) =>
    ({
      threadId,
      projectId: PROJECT_ID,
      runId: RunId.make(runId),
      revision: version,
      autoDispatch: true,
      paused: false,
      spec: { version, content: "Keep the draft." },
      tickets: [
        {
          id: "T-1",
          title: "Save drafts",
          task: "Keep the draft.",
          status: "verified",
          checklist: [],
          dependsOn: [],
          mode: "code",
          isolation: "worktree",
          specVersion: version,
          fixes: 0,
          evidence: "Checked.",
        },
      ],
      messages: [],
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    }) as unknown as TicketState;
  const walkthrough = (specVersion: number) =>
    ({
      threadId,
      runId: RunId.make(runId),
      specVersion,
      generatedAt: "2026-01-02T00:00:00.000Z",
      stale: false,
      steps: [
        {
          id: "r1",
          kind: "requirement",
          title: "Keep the draft",
          why: "The first reason.",
          link: "none",
          ticketIds: [],
          targets: [],
        },
        {
          id: "c1",
          kind: "criterion",
          title: "Saves on Enter",
          why: "The second reason.",
          link: "named",
          ticketIds: ["T-1"],
          targets: [{ ticketId: "T-1", path: "src/save.ts", hunkId: "h2" }],
        },
      ],
      tasks: [
        {
          ticketId: "T-1",
          title: "Save drafts",
          checks: [],
          files: [
            {
              path: "src/save.ts",
              additions: 2,
              deletions: 0,
              hunks: [
                { id: "h1", oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, patch: "@@\n+one" },
                {
                  id: "h2",
                  oldStart: 40,
                  oldLines: 0,
                  newStart: 42,
                  newLines: 1,
                  patch: "@@\n+two",
                },
              ],
            },
          ],
          snapshots: [],
          gaps: [],
        },
      ],
      snapshots: [],
      omissions: [],
    }) as unknown as TicketWalkthrough;
  const revision = Deferred.makeUnsafe<TicketState>();
  const boards = Stream.make(board(1)).pipe(
    Stream.concat(Stream.fromEffect(Deferred.await(revision))),
    Stream.concat(Stream.never),
  );
  const requests: TicketWalkthroughInput[] = [];
  const answers = new DisposableStack();
  answers.use(answerRpc(WS_METHODS.ticketSubscribe, () => boards));
  answers.use(
    answerRpc(WS_METHODS.ticketWalkthrough, (input: TicketWalkthroughInput) => {
      requests.push(input);
      return Effect.succeed(walkthrough(input.expectedVersion));
    }),
  );
  return {
    requests,
    editSpec: () => Deferred.doneUnsafe(revision, Effect.succeed(board(2))),
    [Symbol.dispose]: () => answers.dispose(),
  };
}

const openSwarm = async () => {
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await act(() =>
    useRightPanelStore
      .getState()
      .open(scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home")), "tickets"),
  );
};

it("steps to a walkthrough criterion, jumps to its hunk and opens the file there", async () => {
  using swarm = serveWalkthrough("walkthrough-jump");
  await using _app = await openApp(1280);
  await openSwarm();

  const start = page.getByRole("button", { name: "Walk through changes" });
  await expect.element(start).toBeVisible();
  expect(swarm.requests).toEqual([]);
  await userEvent.click(start);
  await expect.element(page.getByRole("heading", { name: "Keep the draft" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Next", exact: true }));
  await expect.element(page.getByRole("heading", { name: "Saves on Enter" })).toHaveFocus();

  await userEvent.click(page.getByRole("button", { name: "src/save.ts:42", exact: true }));
  await expect
    .element(page.getByRole("group", { name: "src/save.ts, changed lines from 42" }))
    .toHaveFocus();

  await userEvent.click(page.getByRole("button", { name: "Open src/save.ts at line 42" }).first());
  const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(ref)]?.surfaces).toContainEqual(
    expect.objectContaining({ kind: "file", relativePath: "src/save.ts", revealLine: 42 }),
  );
  expect(swarm.requests).toHaveLength(1);
});

it("keeps the old walkthrough on a newer spec until a refresh is asked for", async () => {
  using swarm = serveWalkthrough("walkthrough-stale");
  await using _app = await openApp(1280);
  await openSwarm();
  await userEvent.click(page.getByRole("button", { name: "Walk through changes" }));
  await expect.element(page.getByRole("heading", { name: "Keep the draft" })).toBeVisible();

  swarm.editSpec();
  await expect.element(page.getByText(/This describes Spec v1/)).toBeVisible();
  expect(swarm.requests).toHaveLength(1);

  await userEvent.click(page.getByRole("button", { name: "Refresh walkthrough" }));
  await expect.element(page.getByText(/This describes Spec v1/)).not.toBeInTheDocument();
  expect(swarm.requests.at(-1)).toEqual({
    threadId: ThreadId.make("home"),
    expectedVersion: 2,
    refresh: true,
  });
});

function serveRoleTeams(handoffs: RoleTeam["handoffs"] = []) {
  const home = ThreadId.make("home");
  const primary = {
    ...threadWithHistory("lead-main", 1),
    projectId: NORTHWIND_ID,
    title: "Add chat",
  };
  const fresh = {
    ...threadWithHistory("lead-task", 0),
    projectId: NORTHWIND_ID,
    title: "New thread",
  };
  const role = (
    projectId: ProjectId,
    id: string,
    name: string,
    shortLabel: string,
    primaryThreadId: ThreadId | null,
  ): ProjectRole => ({
    ...BLANK_ROLE,
    id,
    slug: id,
    projectId,
    revision: 1,
    primaryThreadId,
    name,
    shortLabel,
    instructions: "Check the work.",
    rolePath: `cq-internal/roles/${id}.md`,
    archived: false,
    unread: 0,
  });
  const teams: RoleTeam[] = [
    {
      projectId: PROJECT_ID,
      roles: [
        role(PROJECT_ID, "lead", "Project Lead", "PL", home),
        role(PROJECT_ID, "reviewer", "Reviewer", "RV", null),
      ],
      bindings: [{ threadId: home, roleId: "lead" }],
      handoffs,
    },
    {
      projectId: NORTHWIND_ID,
      roles: [role(NORTHWIND_ID, "lead", "Lead Dev", "LD", primary.id)],
      bindings: [primary, fresh].map(({ id }) => ({ threadId: id, roleId: "lead" })),
      handoffs: [],
    },
  ];
  const proposed = Deferred.makeUnsafe<RoleHandoff>();
  const subscription = answerRpc(
    WS_METHODS.roleSubscribe,
    ({ projectId, threadId }: RoleTeamInput) => {
      const team = teams.find((candidate) => candidate.projectId === projectId)!;
      const relevant = team.handoffs.filter((item) => item.threadId === threadId);
      const initial = Stream.make({ ...team, handoffs: relevant });
      if (threadId !== home) return Stream.concat(initial, Stream.never);
      const update = Deferred.await(proposed).pipe(
        Effect.map((draft) => ({ ...team, handoffs: [draft, ...relevant] })),
      );
      return initial.pipe(Stream.concat(Stream.fromEffect(update)), Stream.concat(Stream.never));
    },
  );
  return {
    primary,
    fresh,
    addDraft: (draft: RoleHandoff) => Deferred.doneUnsafe(proposed, Effect.succeed(draft)),
    [Symbol.dispose]: () => subscription[Symbol.dispose](),
  };
}

function openRoleApp(others: ReadonlyArray<FakeThread> = []) {
  return openApp(
    1280,
    true,
    undefined,
    undefined,
    undefined,
    others,
    { features: { ...FOCUSED_FEATURES, roles: true } },
    true,
  );
}

it("gives the mobile sidebar focus and taps over the Role panel until Escape", async () => {
  using _team = serveRoleTeams();
  await using _app = await openRoleApp();
  await page.viewport(390, 844);
  const toggle = page.getByRole("button", { name: "Toggle main sidebar" });
  await expect.element(toggle).toBeVisible();
  const trigger = toggle.element();
  await page.getByRole("button", { name: /^Role: Project Lead\./ }).click();
  const workspace = page.getByRole("dialog", { name: "Workspace panel" });
  const role = workspace.getByRole("region", { name: "Role", exact: true });
  await expect.element(role).toBeVisible();

  await userEvent.click(trigger);
  const drawer = page.getByRole("dialog", { name: "Threads" });
  const actions = drawer.getByRole("button", { name: "More actions for Project Lead" });
  await vi.waitFor(() => {
    expect(drawer.element().contains(document.activeElement)).toBe(true);
    const button = actions.element();
    const { x, y, width, height } = button.getBoundingClientRect();
    expect(button.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(true);
  });
  await actions.click();
  await expect.element(page.getByRole("menuitem", { name: "Continue chat" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(actions).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(role).toBeVisible();
  await vi.waitFor(() => expect(workspace.element().contains(document.activeElement)).toBe(true));
});

it("keeps each project's Team and its continuous and fresh chats distinct", async () => {
  using team = serveRoleTeams();
  using _open = answerRpc(WS_METHODS.roleOpen, ({ projectId, roleId, fresh }: RoleOpenInput) => {
    if (projectId !== NORTHWIND_ID || roleId !== "lead") return Effect.die("Unexpected role");
    return Effect.succeed(fresh ? team.fresh.id : team.primary.id);
  });
  await using app = await openRoleApp([team.primary, team.fresh]);
  const rosters = list().getByRole("region", { name: "Team", exact: true });
  const homeLead = rosters.getByRole("button", { name: /^Project Lead\b/ });
  const lead = rosters.getByRole("button", { name: /^Lead Dev\b/ });
  const folder = list().getByRole("button", { name: "Northwind conversations" });
  await expect.element(homeLead).toHaveAttribute("aria-current", "true");
  await expect.element(lead).toBeVisible();
  await expect.element(lead).not.toHaveAttribute("aria-current");
  // The sidebar ignores pointer presses on rows moved by the first team loading above them.
  await expect.element(folder).toHaveAttribute("aria-expanded", "true");
  folder.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(folder).toHaveAttribute("aria-expanded", "false");
  await expect.element(lead).not.toBeInTheDocument();
  await expect.element(homeLead).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(folder).toHaveAttribute("aria-expanded", "true");
  await expect.element(lead).toBeVisible();
  lead.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(lead).toHaveAttribute("aria-current", "true");
  await expect.element(homeLead).not.toHaveAttribute("aria-current");
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${team.primary.id}`);

  const primaryKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, team.primary.id));
  expect(list().element().querySelector(`[data-thread-item="${primaryKey}"]`)).toBeNull();
  const task = list().getByRole("button", { name: /^Lead Dev · New chat\b/ });
  await expect.element(task.getByText("Lead Dev · New chat", { exact: true })).toBeVisible();
  await expect.element(task.getByText("LD", { exact: true })).toBeVisible();
  await expect.element(task).not.toHaveAttribute("aria-current");
  await task.click();
  await expect.element(task).toHaveAttribute("aria-current", "page");
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${team.fresh.id}`);
  await expect.element(lead).not.toHaveAttribute("aria-current");

  await list().getByRole("combobox", { name: "Search threads" }).fill(team.primary.title);
  await expect.element(lead).not.toBeInTheDocument();
  await list()
    .getByRole("option", { name: /Add chat/ })
    .click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${team.primary.id}`),
  );
});

it.each(["split", "maximized", "mobile"])(
  "reveals and focuses a new handoff from the %s Role panel",
  async (layout) => {
    using team = serveRoleTeams();
    using _propose = answerRpc(WS_METHODS.rolePropose, (input: ProposeRoleHandoffInput) => {
      const draft: RoleHandoff = {
        ...input,
        id: "new-draft",
        sourceRoleId: "lead",
        origin: "human",
        status: "pending",
        targetThreadId: null,
        createdAt: "2026-12-28T10:00:00.000Z",
        read: false,
      };
      team.addDraft(draft);
      return Effect.succeed(draft);
    });
    await using _app = await openRoleApp();
    if (layout === "mobile") {
      await page.viewport(390, 844);
      await expect.element(page.getByRole("button", { name: "Toggle main sidebar" })).toBeVisible();
    }
    await page.getByRole("button", { name: /^Role: Project Lead\./ }).click();
    const role = page.getByRole("region", { name: "Role", exact: true });
    await expect.element(role).toBeVisible();
    if (layout === "maximized") {
      await page.getByRole("button", { name: "Maximize panel", exact: true }).click();
      await expect.element(page.getByRole("button", { name: "Return to chat" })).toBeVisible();
    }
    await role.getByRole("button", { name: "Hand off", exact: true }).click();
    const form = page.getByRole("dialog", { name: "Hand off from @Project Lead" });
    await form.getByRole("textbox", { name: "Summary" }).fill("Check the migration.");
    form.getByRole("button", { name: "Add draft to chat" }).element().focus();
    await userEvent.keyboard("{Enter}");
    const card = page.getByRole("article", { name: "Hand off to @Reviewer?" });
    await expect.element(card).toBeVisible();
    await expect.element(card).toHaveFocus();
    if (layout === "mobile") {
      await expect
        .element(page.getByRole("dialog", { name: "Workspace panel" }))
        .not.toBeInTheDocument();
      await expect.element(card).toHaveFocus();
    } else await expect.element(role).toBeVisible();
  },
);

it("keeps an agent handoff pending until a person approves the edited summary", async () => {
  const threadId = ThreadId.make("home");
  const projectId = PROJECT_ID;
  const proposal: RoleHandoff = {
    projectId,
    threadId,
    id: "pending-review",
    sourceRoleId: "lead",
    targetRoleId: "reviewer",
    origin: "agent",
    status: "pending",
    summary: "Check both changes.",
    targetThreadId: null,
    createdAt: "2026-12-28T10:00:00.000Z",
    read: false,
  };
  using _team = serveRoleTeams([proposal]);
  const approvals: DecideRoleHandoffInput[] = [];
  using _approval = answerRpc(WS_METHODS.roleDecide, (input: DecideRoleHandoffInput) => {
    approvals.push(input);
    return Effect.succeed({
      ...proposal,
      status: "sent" as const,
      summary: input.summary ?? proposal.summary,
      targetThreadId: ThreadId.make("receipts"),
    });
  });
  await using _app = await openRoleApp();
  await page.getByRole("button", { name: "Edit summary" }).click();
  const summary = page.getByRole("textbox", { name: "Handoff summary" });
  await expect.element(summary).toHaveFocus();
  await summary.fill("Check only the migration.");
  expect(approvals).toEqual([]);
  await page.getByRole("button", { name: "Approve & send" }).click();
  await expect.element(page.getByRole("button", { name: "Open @Reviewer" })).toBeVisible();
  expect(approvals).toEqual([
    {
      threadId,
      projectId,
      handoffId: proposal.id,
      decision: "approve",
      expectedSummary: proposal.summary,
      summary: "Check only the migration.",
    },
  ]);
});

it("saves a single feature through the host settings command without changing the others", async () => {
  const writes: ServerSettingsPatch[] = [];
  using _answer = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }) => {
      writes.push(patch);
      return Effect.succeed(
        applyServerSettingsPatch({ ...DEFAULT_SERVER_SETTINGS, features: FOCUSED_FEATURES }, patch),
      );
    },
  );
  await using app = await openApp(1280, false, undefined, undefined, undefined, undefined, {
    features: FOCUSED_FEATURES,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await app.router.navigate({ to: "/settings/features" });
  const design = page.getByRole("checkbox", { name: "Design Mode", exact: true });
  await expect.element(design).toBeEnabled();
  await expect.element(design).not.toBeChecked();
  await design.click();
  await vi.waitFor(() => expect(writes).toEqual([{ features: { design: true } }]));
});

/** A thread whose replies link notes, and a vault with a receipt for its first run only. */
function serveLinkedNotes() {
  const threadId = ThreadId.make("notes");
  const history = threadWithHistory("notes", 2);
  const thread: FakeThread = {
    ...history,
    items: history.items.map((item) =>
      String(item.id) === "notes-assistant-0" && item.type === "assistant_message"
        ? {
            ...item,
            text: "Follow [[Setup]] and [[Auth/Rules#Policy|the login policy]]. [[Rules]], [[Missing]] and `[[Setup]]` stay.",
          }
        : item,
    ),
  };
  const note = (id: string, title: string): KnowledgeNote => ({
    id,
    title,
    summary: "",
    links: [],
    modifiedAt: 1,
    pinned: false,
  });
  const notes = [note("docs/Setup.md", "Setup"), note("docs/Other/Rules.md", "Other rules")];
  // The qualified link is off the first page. Its basename also collides with a visible note.
  const login = note("docs/Auth/Rules.md", "Login rules");
  const citation = { revision: "0123456789abcdef", citation: "[[Setup]]" };
  const receipt = {
    runId: RunId.make("notes-run-0"),
    notes: [
      { ...citation, noteId: "docs/Setup.md", title: "Setup", via: "auto" as const },
      {
        ...citation,
        noteId: "docs/Setup.md",
        title: "Setup",
        via: "tool" as const,
        snippet: "Install the tools first.",
      },
      { ...citation, noteId: "docs/Auth/Rules.md", title: "Login rules", via: "pinned" as const },
    ],
    mapTokens: 0,
    deliveredTokens: 0,
  };
  /** The runs the chat asked about, newest request last. */
  const asked: (readonly RunId[])[] = [];
  const answers = new DisposableStack();
  answers.use(
    answerRpc(
      WS_METHODS.knowledgeSubscribe,
      ({ receiptRunIds, threadId: owner, includeLinkTargets }: KnowledgeSubscribeInput) => {
        if (receiptRunIds && owner === threadId) asked.push(receiptRunIds);
        const state: KnowledgeState = {
          connected: true,
          policy: "balanced",
          budget: 600,
          mapTokens: 0,
          notes,
          ...(includeLinkTargets && { moreLinkTargets: [{ id: login.id, title: login.title }] }),
          receipts: [],
          turnReceipts: receiptRunIds?.includes(receipt.runId) ? [receipt] : [],
          warnings: [],
        };
        return Stream.concat(Stream.make(state), Stream.never);
      },
    ),
  );
  answers.use(
    answerRpc(WS_METHODS.knowledgeRead, ({ noteId }: KnowledgeReadInput) =>
      Effect.succeed({
        note: [...notes, login].find(({ id }) => id === noteId)!,
        content: `Body of ${noteId}`,
        revision: citation.revision,
      }),
    ),
  );
  answers.defer(() =>
    useRightPanelStore.getState().removeThread(scopeThreadRef(ENVIRONMENT_ID, threadId)),
  );
  const reply = (turn: number) =>
    document.querySelector(`[data-assistant-citation-source="notes-assistant-${turn}"]`);
  return { thread, threadId, asked, reply, [Symbol.dispose]: () => answers.dispose() };
}

it("opens a reply's note links and lists only the sources the server recorded", async () => {
  using vault = serveLinkedNotes();
  await using app = await openApp(1280, false, undefined, vault.thread);
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: vault.threadId },
  });

  const setup = page.getByRole("button", { name: "Open note Setup", exact: true });
  await expect.element(setup).toBeVisible();
  // A name two notes share, an unknown one and code all stay as written.
  expect(vault.reply(0)?.querySelectorAll("[data-note-link]")).toHaveLength(2);
  expect(vault.reply(0)?.textContent).toContain("[[Rules]], [[Missing]] and [[Setup]] stay.");
  expect(vault.asked).toEqual([["notes-run-0", "notes-run-1"]]);

  const lookup = vi.fn(() => Effect.succeed({ map: "", mapTokens: 0, pins: [], matches: [] }));
  using _lookup = answerRpc(WS_METHODS.knowledgeLookup, lookup);
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("Explain the login rules and setup");
  const chips = page.getByRole("group", { name: "Knowledge for this message" });
  await expect.element(chips).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Reference a note" }).click();
  const picker = page.getByRole("dialog", { name: "Reference a note" });
  await picker.getByRole("button", { name: /^Setup/ }).click();
  await expect.element(chips).toBeVisible();
  await chips.getByRole("button", { name: "Remove Setup" }).click();
  await expect.element(chips).not.toBeInTheDocument();
  expect(lookup).not.toHaveBeenCalled();

  await page.getByRole("button", { name: "Open note the login policy", exact: true }).click();
  await expect.element(page.getByText("Body of docs/Auth/Rules.md")).toBeVisible();

  const sources = page.getByRole("button", { name: /^Sources/ });
  expect(sources.elements()).toHaveLength(1);
  await expect.element(sources).toHaveTextContent("Sources · 2 notes");
  await sources.click();
  const list = page.getByRole("dialog", { name: "Sources" });
  const entry = list.getByRole("button", { name: /^Setup/ });
  for (const text of ["Suggested", "Read", "Install the tools first.", "Revision 01234567"]) {
    await expect.element(entry.getByText(text, { exact: true })).toBeVisible();
  }
  await expect
    .element(list.getByRole("button", { name: /^Login rules/ }).getByText("Pinned"))
    .toBeVisible();
  await entry.click();
  await expect.element(page.getByText("Body of docs/Setup.md")).toBeVisible();
  await expect.element(list).not.toBeInTheDocument();
});

it("keeps a note link as text until the streamed reply settles it", async () => {
  using vault = serveLinkedNotes();
  await using app = await openApp(1280, true, undefined, vault.thread);
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: vault.threadId },
  });
  const links = (turn: number) => vault.reply(turn)?.querySelectorAll("[data-note-link]").length;
  await vi.waitFor(() => expect(links(0)).toBe(2));

  const { threadId } = vault;
  await vi.waitFor(() => expect(isThreadSubscribed(threadId)).toBe(true));
  const running = runningRun(threadId, "notes-run-2", 3, "notes-user-2");
  const stream = (text: string, streaming = true) =>
    act(() =>
      emitThreadEvent(threadId, {
        type: "turn-item.updated",
        payload: assistantItem(threadId, running.id, "notes-assistant-2", 5, text, streaming),
      }),
    );
  await act(() => emitThreadEvent(threadId, { type: "run.updated", payload: running }));
  await act(() =>
    emitThreadEvent(threadId, {
      type: "turn-item.updated",
      payload: userItem(threadId, running.id, "notes-user-2", 4, "Where next?"),
    }),
  );
  await stream("Run `cat [[Setup]] now");
  await vi.waitFor(() => expect(vault.reply(2)?.textContent).toContain("cat [[Setup]] now"));
  expect(links(2)).toBe(0);
  // The new run asks for its own receipt without the earlier links turning back into text.
  await vi.waitFor(() =>
    expect(vault.asked.at(-1)).toEqual(["notes-run-0", "notes-run-1", "notes-run-2"]),
  );
  expect(links(0)).toBe(2);

  await stream("Run `cat [[Setup]] now`, then read [[Setup]] twice");
  await vi.waitFor(() => expect(links(2)).toBe(1));
  await stream("Run `cat [[Setup]] now`, then read [[Setup]] twice.", false);
  await act(() =>
    emitThreadEvent(threadId, {
      type: "run.updated",
      payload: { ...running, status: "completed", completedAt: running.startedAt },
    }),
  );
  await vi.waitFor(() => expect(vault.reply(2)?.textContent).toContain("twice."));
  expect(vault.reply(2)?.querySelector("code")?.textContent).toBe("cat [[Setup]] now");
  // A link in a reply is not a source: only the first run has a receipt.
  expect(page.getByRole("button", { name: /^Sources/ }).elements()).toHaveLength(1);
});

it("leaves replies as written and asks for no notes while Knowledge is hidden", async () => {
  using vault = serveLinkedNotes();
  await using app = await openApp(1280, false, undefined, vault.thread, undefined, undefined, {
    features: { knowledge: false },
  });
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: vault.threadId },
  });
  await vi.waitFor(() => expect(vault.reply(0)?.textContent).toContain("Follow [[Setup]] and"));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect(vault.reply(0)?.querySelector("[data-note-link]")).toBeNull();
  expect(page.getByRole("button", { name: /^Sources/ }).elements()).toHaveLength(0);
  expect(vault.asked).toEqual([]);
});
