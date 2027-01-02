import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  PreviewStreamEvents,
  PreviewStreamInput,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import {
  ProviderInstanceId,
  type ModelComparisonApplyInput,
  type ModelComparisonBaseInput,
  MessageId,
  RunId,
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
  type TicketCloseInput,
  type TicketState,
  type TicketWalkthrough,
  type TicketWalkthroughInput,
  WS_METHODS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { conversationNavigator } from "./sidebar/conversationNavigatorState";
import { page, userEvent } from "vite-plus/test/browser";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { updatePreviewServerSnapshot } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useDiffPanelStore } from "~/diffPanelStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  emitVcsStatus,
  answerRpc,
  dispatchedCommands,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act } from "../../test/render";
import { clearFeedbackThread } from "./preview/feedbackStorage";
import { prepareFrameAnnotation } from "./preview/previewFrame";
import { savedFeedbackSource } from "./preview/VersionFeedback";
import { closeComparison, saveComparison, showComparison } from "./chat/modelComparisonStore";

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

// Register the fake connection before importing the app.
const { comparisonThreads, openApp } = await vi.hoisted(() => import("../../test/appShell"));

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
  const tools = page.getByRole("tablist", { name: "Panel tabs" });
  const tool = (name: string) => tools.getByRole("tab", { name, exact: true });
  const diffTab = tools.getByRole("tab", { name: /^Diff(?: 2 changed files)?$/ });
  await expect.element(tool("rooms.ts")).toHaveAttribute("aria-selected", "true");
  panels.activateSurface(ref, "file:booking.ts");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-active-tab="true"]')?.textContent).toContain("booking.ts"),
  );
  tool("booking.ts").element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(tool("rooms.ts")).toHaveFocus();
  await expect.element(tool("booking.ts")).toHaveAttribute("aria-selected", "true");
  diffTab.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(diffTab).toHaveAttribute("aria-selected", "true");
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
  await tool("booking.ts").click();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-active-tab="true"]')?.textContent).toContain("booking.ts"),
  );
  await expect.element(editor).toHaveTextContent("Keep the guest count");
  await diffTab.click();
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

async function setupSavedSiteVersions() {
  await using stack = new AsyncDisposableStack();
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
  stack.use(
    answerRpc(WS_METHODS.previewVersionList, (input: { threadId: ThreadId }) =>
      Effect.succeed({ versions: input.threadId === threadId ? saved : [] }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.previewVersionRead, ({ id }: { id: string }) =>
      Effect.succeed({ src: saved.some((entry) => entry.id === id) ? src : phone }),
    ),
  );
  const ref = scopeThreadRef(ENVIRONMENT_ID, threadId);
  stack.defer(() => clearFeedbackThread(ref));
  stack.defer(() => useComposerDraftStore.getState().clearComposerContent(ref));
  stack.defer(() => useRightPanelStore.getState().removeThread(ref));
  useComposerDraftStore.getState().setPrompt(ref, "Keep this draft");
  const owned = stack.move();
  return {
    ref,
    canvas,
    src,
    latest: saved[0]!,
    first: saved.at(-1)!,
    open: () =>
      openApp({ width: 1280, threadId }, false, undefined, threadWithHistory("receipts", 3)),
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

it("compares saved site versions after closing the live tab and returns to the request with the draft intact", async () => {
  await using site = await setupSavedSiteVersions();
  const { ref } = site;
  useRightPanelStore.getState().show(ref);
  await using _app = await site.open();
  await expect.element(page.getByRole("button", { name: "View Version 3" })).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Keep this draft");
  // The background launcher also binds B to open a browser.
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
  const draft = useComposerDraftStore.getState().getComposerDraft(ref);
  expect(draft?.images).toHaveLength(1);
  expect(draft?.previewAnnotations[0]?.comment).toContain("Change the button to coral");
  await openVersions();
  await page.getByRole("button", { name: "Jump to turn for Version 1" }).click();
  await expect.element(page.getByText("receipts: question 0", { exact: true })).toBeInViewport();
  await expect.element(editor).toHaveTextContent("Keep this draft #1 Change the button to coral");
});

it("resumes and redacts saved site feedback before adding it to a draft with an existing pin", async () => {
  await using site = await setupSavedSiteVersions();
  const { ref, canvas, src, latest, first } = site;
  const pin = await prepareFrameAnnotation(
    savedFeedbackSource(ref, latest, src).frame,
    [{ id: "coral", x: 0.5, y: 0.5, note: "Change the button to coral" }],
    latest.id,
  );
  if (!pin) throw new Error("Could not prepare the Version 3 pin");
  const draft = useComposerDraftStore.getState();
  expect(draft.addImage(ref, pin.attachment)).toBe(true);
  draft.addPreviewAnnotation(ref, pin.annotation);
  await using app = await site.open();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Keep this draft #1 Change the button to coral");
  await page.getByRole("button", { name: "View Version 1", exact: true }).click();
  await expect.element(page.getByText("Viewing Version 1", { exact: true })).toBeVisible();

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
    params: { environmentId: ENVIRONMENT_ID, threadId: ref.threadId },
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
  expect(added?.images[0]?.previewUrl).toBe(pin.attachment.previewUrl);
  expect(added?.images.at(-1)?.previewUrl).toBe(burned);
  expect(added?.prompt).toContain("Keep this draft");
  expect(added?.previewAnnotations[0]?.comment).toContain("Change the button to coral");
  expect(added?.previewAnnotations.at(-1)?.sourceVersionId).toBe(first.id);
  expect(added?.previewAnnotations.at(-1)?.pageUrl).toBe("http://localhost:5173/");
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
  await page.getByRole("button", { name: "Chat options" }).click();
  const options = page.getByRole("dialog", { name: "Chat options" });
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
  await expect.element(options).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(options).not.toBeInTheDocument();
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

it("closes the Swarm on screen only once confirmed, then keeps it to read", async () => {
  const task = (id: string, title: string, status: "verified" | "blocked" | "cancelled") => ({
    id,
    title,
    task: title,
    status,
    checklist: [],
    dependsOn: [],
    mode: "code",
    isolation: "worktree",
    specVersion: 1,
    fixes: 0,
    ...(status === "verified" && { evidence: "Checked." }),
    ...(status === "blocked" && { issue: "Which format?" }),
  });
  const open = {
    threadId: ThreadId.make("home"),
    projectId: PROJECT_ID,
    runId: RunId.make("swarm-to-close"),
    revision: 1,
    autoDispatch: true,
    paused: false,
    spec: { version: 1, content: "Export invoices." },
    tickets: [task("T-1", "Save drafts", "verified"), task("T-2", "Export rows", "blocked")],
    messages: [],
    createdAt: "2026-01-02T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  } as unknown as TicketState;
  const closed = {
    ...open,
    revision: 2,
    closedAt: "2026-01-02T01:00:00.000Z",
    tickets: [task("T-1", "Save drafts", "verified"), task("T-2", "Export rows", "cancelled")],
  } as unknown as TicketState;
  const ended = Deferred.makeUnsafe<TicketState>();
  const requests: TicketCloseInput[] = [];
  using _board = answerRpc(WS_METHODS.ticketSubscribe, () =>
    Stream.make(open).pipe(
      Stream.concat(Stream.fromEffect(Deferred.await(ended))),
      Stream.concat(Stream.never),
    ),
  );
  using _close = answerRpc(WS_METHODS.ticketClose, (input: TicketCloseInput) => {
    requests.push(input);
    Deferred.doneUnsafe(ended, Effect.succeed(closed));
    return Effect.succeed(closed);
  });
  await using _app = await openApp(1280);
  await openSwarm();

  const panel = page.getByRole("region", { name: "Swarm", exact: true });
  const close = panel.getByRole("button", { name: "Close Swarm", exact: true });
  const dialog = page.getByRole("alertdialog");
  await userEvent.click(close);
  await expect.element(dialog.getByText(/1 unfinished task will be cancelled/)).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Keep open", exact: true }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(requests).toEqual([]);

  await userEvent.click(close);
  await userEvent.click(dialog.getByRole("button", { name: "Close Swarm", exact: true }));
  await expect.element(panel.getByText("This Swarm is closed.")).toBeVisible();
  expect(requests).toEqual([{ threadId: open.threadId, runId: open.runId }]);
  await expect.element(close).not.toBeInTheDocument();
  await expect.element(panel.getByText("Export rows")).toBeVisible();
  await expect.element(panel.getByText("Needs you", { exact: true })).not.toBeInTheDocument();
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
