import { RegistryContext } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  CheckpointRef,
  CheckpointScopeId,
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  type AssetResource,
  type ClientSettings,
  type OrchestrationGetTurnDiffResult,
  type ReviewBranchCommitsResult,
  type ReviewDiffPreviewResult,
  type ReviewDiffPreviewSource,
  type ScopedThreadRef,
  type VcsListRefsResult,
  type VcsStatusResult,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../test/render";
import { makeThreadFixture } from "~/test-fixtures";

type ResultAtom<A> = Atom.Atom<AsyncResult.AsyncResult<A, Error>>;

const state = vi.hoisted(() => ({
  thread: null as ReturnType<typeof makeThreadFixture> | null,
  threadRef: null as ScopedThreadRef | null,
  previews: new Map<string | null, ResultAtom<ReviewDiffPreviewResult>>(),
  patch: null as unknown as ResultAtom<ReviewDiffPreviewSource>,
  diffFilesCollapsed: false,
  project: { workspaceRoot: "/project", repositoryIdentity: null } as {
    workspaceRoot: string;
    repositoryIdentity: { rootPath: string } | null;
    trackedFolders?: ReadonlyArray<unknown>;
  },
  toolCallItem: null as unknown,
  config: null as unknown as Atom.Atom<null>,
  status: null as unknown as ResultAtom<VcsStatusResult>,
  statusByCwd: new Map<string, ResultAtom<VcsStatusResult>>(),
  taskFolder: null as ResultAtom<unknown> | null,
  localRefs: null as unknown as ResultAtom<VcsListRefsResult>,
  remoteRefs: null as unknown as ResultAtom<VcsListRefsResult>,
  commits: null as unknown as ResultAtom<ReviewBranchCommitsResult>,
  checkpoints: [] as unknown[],
  checkpointDiff: null as Partial<OrchestrationGetTurnDiffResult> | null,
  checkpointDiffReads: 0,
  turnItemDetailReads: 0,
  editorOpens: [] as string[],
}));

vi.mock("~/state/server", () => ({
  serverEnvironment: { configValueAtom: () => state.config },
}));
vi.mock("~/state/review", () => ({
  reviewEnvironment: {
    diffPreview: ({ input }: { input: { baseRef?: string } }) =>
      state.previews.get(input.baseRef ?? null)!,
    branchCommits: () => state.commits,
    diffFilePatch: () => state.patch,
    diffFileContents: {},
  },
}));
vi.mock("~/state/vcs", () => ({
  vcsEnvironment: {
    status: ({ input }: { input: { cwd: string } }) =>
      state.statusByCwd.get(input.cwd) ?? state.status,
    listRefs: ({ input }: { input: { refKind: "local" | "remote" } }) =>
      input.refKind === "local" ? state.localRefs : state.remoteRefs,
  },
}));
vi.mock("~/state/entities", () => ({
  useQuietThreadShellSelector: (_ref: unknown, select: (thread: typeof state.thread) => unknown) =>
    select(state.thread),
  useThreadWorkspace: () =>
    state.thread === null
      ? null
      : { projectId: state.thread.projectId, worktreePath: state.thread.worktreePath },
  useProject: () => state.project,
  useThreadCheckpointSummaries: () => state.checkpoints,
  useQuietThreadVisibleTurnItems: () => [],
  useQuietThreadProjection: () => null,
  useEnvironmentSupportsReviewFileGroups: () => true,
}));
vi.mock("~/state/filesystem", () => ({
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
  filesystemEnvironment: { taskFolder: () => state.taskFolder },
}));
vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (select: (settings: ClientSettings) => unknown) =>
    select({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: state.diffFilesCollapsed }),
  updateClientSettings: async () => {},
}));
vi.mock("~/hooks/useTheme", () => ({
  useRenderedAppearance: () => "dark",
  getRenderedAppearance: () => "dark",
  subscribeRenderedAppearance: () => () => {},
}));
vi.mock("~/state/queries", () => ({
  useCheckpointDiff: (_input: unknown, options?: { readonly enabled?: boolean }) => {
    if (options?.enabled) state.checkpointDiffReads += 1;
    return { data: state.checkpointDiff, error: null, isPending: false };
  },
  useTurnItemDetail: (target: unknown) => {
    if (target !== null) state.turnItemDetailReads += 1;
    return {
      data: state.toolCallItem ? { item: state.toolCallItem } : null,
      error: null,
      isPending: false,
    };
  },
  useDebouncedValue: <A,>(value: A) => value,
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => async () => {} }));
vi.mock("~/editorPreferences", () => ({
  useOpenInPreferredEditor: () => async (target: string) => {
    state.editorOpens.push(target);
    return { _tag: "Success" };
  },
}));
vi.mock("~/fileContextMenu", () => ({ useFileContextMenuHandler: () => () => {} }));
vi.mock("~/browser/useOpenLink", () => ({ useOpenLink: () => async () => {} }));
vi.mock("./diffs/DiffCommentAnnotation", () => ({
  DiffCommentAnnotation: ({
    kind,
    text,
    onTextChange,
  }: {
    kind: "draft" | "comment";
    text: string;
    onTextChange?: (text: string) => void;
  }) =>
    kind === "draft" ? (
      <textarea
        aria-label="Draft review comment"
        value={text}
        onChange={(event) => onTextChange?.(event.target.value)}
      />
    ) : null,
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: (
    environmentId: EnvironmentId | null,
    resource: AssetResource | null,
    revision?: string | null,
  ) => {
    const valid =
      environmentId === EnvironmentId.make("environment") &&
      resource !== null &&
      (resource._tag === "draft-workspace-file"
        ? resource.cwd === cwd && resource.path.startsWith(`${cwd}/`)
        : (resource._tag === "workspace-file" || resource._tag === "media-file") &&
          state.thread !== null &&
          resource.threadId === state.thread.id &&
          resource.path.startsWith(`${cwd}/`));
    if (!valid) {
      return { _tag: "Failure" as const };
    }
    return {
      _tag: "Success" as const,
      url: `data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==#${revision ?? ""}`,
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
  },
}));
vi.mock("./DiffFilePathCopyButton", () => ({ DiffFilePathCopyButton: () => null }));

import DiffPanel from "./DiffPanel";
import { GitApproveContext } from "./GitApprove";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useDiffPanelSessionStore, useDiffPanelStore } from "~/diffPanelStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

const cwd = "/project-worktree";
const errorMessage = "Could not find a common commit between 'origin/orphan' and HEAD.";

function preview(): ReviewDiffPreviewResult {
  return {
    cwd,
    generatedAt: DateTime.makeUnsafe("2026-10-30T00:00:00Z"),
    sources: [
      {
        id: "branch",
        kind: "branch-range",
        title: "Changes",
        baseRef: "main",
        headRef: "dev",
        diff: "",
        diffHash: "empty",
        truncated: false,
        patchesDeferred: true,
        files: [],
      },
    ],
  };
}

function setup(failedBaseRef: string | null) {
  const reset = () => {
    useDiffPanelStore.setState({
      byThreadKey: {},
      branchBaseRefByThreadKey: {},
      gitRepositoryPathByThreadKey: {},
    });
    useDiffPanelSessionStore.setState({
      collapsedFileKeysByScopeKey: {},
      knownFileKeysByScopeKey: {},
    });
    useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    });
  };
  reset();
  state.diffFilesCollapsed = false;
  state.project = { workspaceRoot: "/project", repositoryIdentity: null };
  state.statusByCwd.clear();
  state.taskFolder = null;
  state.toolCallItem = null;
  state.checkpoints = [];
  state.checkpointDiff = null;
  state.checkpointDiffReads = 0;
  state.turnItemDetailReads = 0;
  state.editorOpens = [];
  const patch = Atom.make<AsyncResult.AsyncResult<ReviewDiffPreviewSource, Error>>(
    AsyncResult.initial(),
  );
  state.patch = patch;
  state.threadRef = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
  };
  state.thread = makeThreadFixture({
    ...state.threadRef,
    id: state.threadRef.threadId,
    projectId: ProjectId.make("project"),
    branch: "dev",
    worktreePath: cwd,
  });
  state.previews.clear();
  state.previews.set(null, Atom.make(AsyncResult.success(preview())));
  state.previews.set("main", Atom.make(AsyncResult.success(preview())));
  state.previews.set(failedBaseRef, Atom.make(AsyncResult.fail(new Error(errorMessage))));
  state.config = Atom.make(null);
  state.status = Atom.make(
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "dev",
      hasWorkingTreeChanges: false,
      workingTree: { rootPath: cwd, files: [], insertions: 0, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    }),
  );
  const refs = (names: string[], isRemote: boolean): VcsListRefsResult => ({
    isRepo: true,
    hasPrimaryRemote: true,
    nextCursor: null,
    totalCount: names.length,
    refs: names.map((name) => ({
      name,
      isRemote,
      ...(isRemote ? { remoteName: "origin" } : {}),
      current: name === "dev",
      isDefault: name === "main",
      worktreePath: null,
    })),
  });
  state.localRefs = Atom.make(AsyncResult.success(refs(["dev", "main"], false)));
  state.remoteRefs = Atom.make(AsyncResult.success(refs(["origin/orphan"], true)));
  state.commits = Atom.make(AsyncResult.success({ commits: [], truncated: false }));
  useDiffPanelStore.getState().selectBranchBaseRef(state.threadRef, failedBaseRef);
  const registry = AtomRegistry.make();
  return {
    registry,
    patch,
    threadRef: state.threadRef,
    [Symbol.dispose]() {
      registry.dispose();
      reset();
    },
  };
}

// The file panel reads below the thread's folder; anything else goes to the editor.
it.each([
  { repository: `${cwd}/api`, surface: "file:api/notes.txt" },
  { repository: "/elsewhere/api", surface: null },
])("opens a selected repository's changed file at $repository", async ({ repository, surface }) => {
  using context = setup(null);
  const path = "notes.txt";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    kind: "working-tree" as const,
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  state.previews.set(null, Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  const threadFolderStatus = AsyncResult.getOrThrow(context.registry.get(state.status));
  state.status = Atom.make(AsyncResult.success({ ...threadFolderStatus, isRepo: false }));
  state.project = { ...state.project, trackedFolders: [{}] };
  state.taskFolder = Atom.make(
    AsyncResult.success({
      taskFolder: {
        root: cwd,
        repositories: [{ repositoryPath: repository, name: "api", worktreePath: repository }],
      },
    }),
  );
  useDiffPanelStore.getState().selectGitScope(context.threadRef, "unstaged");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  const diffs = screen.getByRole("region", { name: "File diffs" });
  await userEvent.click(diffs.getByText(path, { exact: true }));
  const { activeSurfaceId } = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    context.threadRef,
  );
  expect(activeSurfaceId?.startsWith("file:") ? activeSurfaceId : null).toBe(surface);
  expect(state.editorOpens).toEqual(surface === null ? [`${repository}/${path}`] : []);
});

// A repository the picker selects in a plain task folder has a status of its own.
it.each([{ checkout: "the thread folder", repository: null }])(
  "rereads the Uncommitted list after the Git menu commits $checkout",
  async ({ repository }) => {
    using context = setup(null);
    const path = "committed.txt";
    const metadata = preview();
    const source = {
      ...metadata.sources[0]!,
      kind: "working-tree" as const,
      files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
    };
    let reads = 0;
    state.previews.set(
      null,
      Atom.readable(() => {
        reads += 1;
        return AsyncResult.success({ ...metadata, sources: [source] });
      }),
    );
    const dirty = (insertions: number) =>
      AsyncResult.success({
        isRepo: true,
        hasPrimaryRemote: true,
        isDefaultRef: false,
        refName: "dev",
        hasWorkingTreeChanges: insertions > 0,
        workingTree: { rootPath: cwd, files: [], insertions, deletions: 0 },
        hasUpstream: true,
        aheadCount: 0,
        behindCount: 0,
        pr: null,
      });
    const status = Atom.make(dirty(1));
    if (repository === null) {
      state.status = status;
    } else {
      state.status = Atom.make(
        AsyncResult.success({
          ...AsyncResult.getOrThrow(dirty(0)),
          isRepo: false,
          refName: null,
          workingTree: { files: [], insertions: 0, deletions: 0 },
        }),
      );
      state.statusByCwd.set(repository, status);
      state.project = { ...state.project, trackedFolders: [{}] };
      state.taskFolder = Atom.make(
        AsyncResult.success({
          taskFolder: {
            root: cwd,
            repositories: [{ repositoryPath: repository, name: "api", worktreePath: repository }],
          },
        }),
      );
    }
    useDiffPanelStore.getState().selectGitScope(context.threadRef, "unstaged");
    await using screen = await render(
      <RegistryContext.Provider value={context.registry}>
        <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
          <DiffPanel
            threadRef={context.threadRef}
            composerDraftTarget={context.threadRef}
            workspaceMutationId={null}
            visible
          />
        </div>
      </RegistryContext.Provider>,
    );
    const diffs = screen.getByRole("region", { name: "File diffs" });
    await expect.element(diffs.getByText(path, { exact: true })).toBeVisible();
    const readsBeforeCommit = reads;
    // The commit leaves nothing uncommitted, and status says so.
    context.registry.set(status, dirty(0));
    await vi.waitFor(() => expect(reads).toBeGreaterThan(readsBeforeCommit));
  },
);

it("explains a branch diff whose only changes are hidden test files", async () => {
  using context = setup("origin/orphan");
  using _hideTestFiles = {
    [Symbol.dispose]() {
      window.localStorage.removeItem("t3code.diffHideTestFiles");
    },
  };
  const path = "math.test.ts";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  const diffs = screen.getByRole("region", { name: "File diffs" });
  await expect.element(diffs.getByText(path, { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Diff options" }));
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: "Show test files" }));
  await userEvent.keyboard("{Escape}");
  await expect.element(diffs.getByText(path, { exact: true })).not.toBeInTheDocument();
  await expect.element(diffs.getByRole("heading", { name: "No matching files" })).toBeVisible();
  await expect.element(screen.getByText("0 of 1 files shown", { exact: true })).toBeVisible();
  await userEvent.click(diffs.getByRole("button", { name: "Show all files", exact: true }));
  await expect.element(diffs.getByText(path, { exact: true })).toBeVisible();
});

it.each([false])(
  "expands an unloaded file on the first click with default collapse %s",
  async (collapsed) => {
    using context = setup("origin/orphan");
    state.diffFilesCollapsed = collapsed;
    const path = `pending-${collapsed}.txt`;
    const metadata = preview();
    const source = {
      ...metadata.sources[0]!,
      files: [{ path, previousPath: null, additions: 1, deletions: 1 }],
    };
    state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
    useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
    await using screen = await render(
      <RegistryContext.Provider value={context.registry}>
        <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
          <DiffPanel
            threadRef={context.threadRef}
            composerDraftTarget={context.threadRef}
            workspaceMutationId={null}
            visible
          />
        </div>
      </RegistryContext.Provider>,
    );
    const toggle = screen.getByRole("button", { name: `Expand ${path}`, exact: true });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    await act(() =>
      context.registry.set(
        context.patch,
        AsyncResult.success({
          ...source,
          diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`,
        }),
      ),
    );
    const loadedToggle = screen.getByRole("button", { name: `Collapse ${path}`, exact: true });
    await expect.element(loadedToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("after", { exact: true })).toBeVisible();
    await userEvent.click(loadedToggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  },
);

it("copies a lazy rename and blocks copying a truncated refresh of the same file", async () => {
  using context = setup("origin/orphan");
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path: "new.txt", previousPath: "old.txt", additions: 0, deletions: 0 }],
  };
  const diff =
    "diff --git a/old.txt b/new.txt\nsimilarity index 100%\nrename from old.txt\nrename to new.txt\n";
  state.previews.set("main", Atom.make(AsyncResult.success({ ...metadata, sources: [source] })));
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  context.registry.set(context.patch, AsyncResult.success({ ...source, diff }));
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div className="flex h-[600px] flex-col">
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const actions = screen.getByRole("button", { name: "Actions for new.txt" });
  await actions.click();
  await page.getByRole("menuitem", { name: "Copy changes", exact: true }).click();
  expect(write).toHaveBeenCalledWith(diff);
  await act(() =>
    context.registry.set(
      context.patch,
      AsyncResult.success({
        ...source,
        diff: diff + "--- a/old.txt\n+++ b/new.txt\n@@ -1 +1 @@\n-old\n+new\n",
        truncated: true,
      }),
    ),
  );
  await expect.element(screen.getByRole("button", { name: "Partial diff preview" })).toBeVisible();
  await actions.click();
  await expect
    .element(page.getByRole("menuitem", { name: /Copy changes/ }))
    .toHaveAttribute("data-disabled");
});

it("keeps file progress scoped to the comparison, reopens a reviewed file and restores focus from the drawer", async () => {
  using context = setup("origin/orphan");
  const prior = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  try {
    const path = "src/filters/view.ts";
    const patch = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`;
    const base = preview();
    const commit = "ab".repeat(20);
    for (const ref of ["main", "release"]) {
      state.previews.set(
        ref,
        Atom.make(
          AsyncResult.success({
            ...base,
            sources: [
              {
                ...base.sources[0]!,
                baseRef: ref,
                patchesDeferred: false,
                diff: patch,
                files: [{ path, previousPath: null, additions: 1, deletions: 1 }],
              },
              {
                ...base.sources[0]!,
                id: commit,
                kind: "commit" as const,
                baseRef: "cd".repeat(20),
                headRef: commit,
                patchesDeferred: false,
                diff: patch,
                files: [{ path, previousPath: null, additions: 1, deletions: 1 }],
              },
            ],
          }),
        ),
      );
    }
    const select = (ref: string) =>
      useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, ref);
    select("main");
    await using screen = await render(
      <RegistryContext.Provider value={context.registry}>
        <div style={{ height: 660, display: "flex", flexDirection: "column" }}>
          <DiffPanel
            threadRef={context.threadRef}
            composerDraftTarget={context.threadRef}
            workspaceMutationId={null}
            visible
          />
        </div>
      </RegistryContext.Provider>,
    );
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    const mark = button(`Mark ${path} reviewed`);
    await expect.element(mark).toBeVisible();
    await mark.click();
    await expect.element(button(`Expand ${path}`)).toBeVisible();
    await button("Hide reviewed files").click();
    await expect.element(screen.getByText("Every file reviewed", { exact: true })).toBeVisible();
    await button("Show reviewed files").click();
    await act(() => select("release"));
    await expect.element(mark).toBeVisible();
    await act(() => select("main"));
    const undo = button(`Unmark ${path}`);
    await expect.element(undo).toBeVisible();
    await undo.click();
    await expect.element(button(`Collapse ${path}`)).toBeVisible();
    const selectCommit = () =>
      useDiffPanelStore.getState().selectCommit(context.threadRef, commit, null);
    await act(selectCommit);
    await mark.click();
    await expect.element(undo).toBeVisible();
    await act(() => select("release"));
    await expect.element(mark).toBeVisible();
    await act(selectCommit);
    await expect.element(undo).toBeVisible();
    await undo.click();
    await page.viewport(390, 844);
    const open = button("Show file tree");
    await expect.element(open).toBeVisible();
    await open.click();
    await expect.element(page.getByRole("dialog", { name: "Review navigation" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(open).toHaveFocus();
  } finally {
    await page.viewport(prior.width, prior.height);
  }
});

it("keeps a missing reply selected without displaying a newer checkpoint and opens its exact file when available", async () => {
  using context = setup("origin/orphan");
  const checkpoint = {
    runId: "newer",
    checkpointTurnCount: 2,
    checkpointRef: "ref",
    status: "ready",
    files: [],
    assistantMessageId: null,
    completedAt: "2026-01-01T00:00:00Z",
  };
  state.checkpoints = [checkpoint];
  const path = "src/b.ts";
  state.checkpointDiff = {
    diff: ["src/a.ts", path]
      .map(
        (name) =>
          `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-const size = 10;\n+const size = 20;\n`,
      )
      .join(""),
  };
  const turnId = RunId.make("earlier");
  useDiffPanelStore.getState().selectTurn(context.threadRef, turnId, path);
  const view = () => (
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, width: 960, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>
  );
  await using screen = await render(view());
  await expect
    .element(screen.getByText("This reply’s checkpoint is no longer available."))
    .toBeVisible();
  expect(
    useDiffPanelStore.getState().byThreadKey[scopedThreadKey(context.threadRef)],
  ).toMatchObject({ turnId, filePath: path });
  state.checkpoints = [checkpoint, { ...checkpoint, runId: turnId, checkpointTurnCount: 1 }];
  await screen.rerender(view());
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(button("Collapse " + path)).toBeVisible();
  await expect.element(button("Collapse src/a.ts")).not.toBeInTheDocument();
  await vi.waitFor(() => {
    const shadow = screen.container.querySelector("diffs-container")?.shadowRoot;
    expect(
      shadow?.querySelector('[data-line-type="change-addition"] [data-diff-span]')?.textContent,
    ).toContain("20");
  });
  await button("src/a.ts").click();
  await expect.element(button("Collapse src/a.ts")).toBeVisible();
  await expect.element(button("Collapse " + path)).not.toBeInTheDocument();
});

it("says a turn diff cut off at the server's size limit is incomplete", async () => {
  using context = setup("origin/orphan");
  state.checkpoints = [
    {
      runId: "run",
      checkpointTurnCount: 1,
      checkpointRef: "ref",
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  state.checkpointDiff = {
    diff: "diff --git a/first.txt b/first.txt\n--- a/first.txt\n+++ b/first.txt\n@@ -0,0 +1 @@\n+visible\n\n[truncated]",
  };
  useDiffPanelStore.getState().selectTurn(context.threadRef, RunId.make("run"));
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("first.txt", { exact: true }).first()).toBeVisible();
  await expect
    .element(screen.getByText("This preview exceeds the size limit. Changes shown are incomplete."))
    .toBeVisible();
});

it("shows a turn's repositories in a folder that is not a Git repository", async () => {
  using context = setup("origin/orphan");
  state.status = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    }),
  );
  const patch = (path: string) =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`;
  const repository = (name: string) => ({
    scopeId: CheckpointScopeId.make(`scope-${name}`),
    name,
    repositoryPath: `${cwd}/${name}`,
    cwd: `${cwd}/${name}`,
    relativePath: name,
    files: [{ path: "README.md", kind: "modified", additions: 1, deletions: 1 }],
    baselineMissing: false,
  });
  state.checkpoints = [
    {
      runId: RunId.make("run-1"),
      checkpointTurnCount: 1,
      checkpointRef: CheckpointRef.make("refs/t3/root-1"),
      status: "missing",
      files: [],
      repositories: [repository("api"), repository("web")],
      assistantMessageId: null,
      completedAt: "2026-11-10T00:00:00.000Z",
    },
  ];
  state.checkpointDiff = {
    threadId: context.threadRef.threadId,
    fromTurnCount: 0,
    toTurnCount: 1,
    diff: "",
    repositories: ["api", "web"].map((name) => ({
      name,
      repositoryPath: `${cwd}/${name}`,
      relativePath: name,
      diff: patch("README.md"),
    })),
  };
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, width: 390, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  const api = screen.getByRole("button", { name: "Collapse api/README.md", exact: true });
  const web = screen.getByRole("button", { name: "Collapse web/README.md", exact: true });
  await userEvent.click(screen.getByRole("button", { name: "Diff options" }));
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: "Show all diffs together" }));
  await userEvent.keyboard("{Escape}");
  await expect.element(api).toBeVisible();
  await expect.element(web).toBeVisible();
  // Both pickers keep their labels in a phone-width panel.
  await expect.element(screen.getByText("Latest turn", { exact: true })).toBeVisible();
  const picker = screen.getByRole("button", { name: "Repository: All repositories" });
  await expect.element(picker.getByText("All repositories")).toBeVisible();
  await userEvent.click(picker);
  await userEvent.click(page.getByRole("menuitemradio", { name: "web" }));
  await expect.element(web).toBeVisible();
  await expect.element(api).not.toBeInTheDocument();
});

it("opens a tool call diff expanded and uses the path its agent recorded", async () => {
  using context = setup("origin/orphan");
  state.diffFilesCollapsed = true;
  // A local thread in a project that is the repository's apps/web folder.
  state.thread = { ...state.thread!, worktreePath: null };
  state.project = { workspaceRoot: "/repo/apps/web", repositoryIdentity: { rootPath: "/repo" } };
  const status = AsyncResult.getOrThrow(context.registry.get(state.status));
  state.status = Atom.make(
    AsyncResult.success({ ...status, workingTree: { ...status.workingTree, rootPath: "/repo" } }),
  );
  // Claude's Edit can record a path relative to the workspace, unlike the repository's diffs.
  state.toolCallItem = {
    type: "file_change",
    fileName: "src/a.ts",
    diffStr: "--- src/a.ts\n+++ src/a.ts\n@@ -1 +1 @@\n-before\n+after\n",
  };
  useDiffPanelStore.getState().selectToolCall(context.threadRef, {
    threadId: context.threadRef.threadId,
    itemId: TurnItemId.make("edit"),
    revision: "1",
  });
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div className="flex h-[600px] flex-col">
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId={null}
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Collapse src/a.ts", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await userEvent.click(screen.getByText("src/a.ts", { exact: true }));
  await vi.waitFor(() =>
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, context.threadRef),
    ).toMatchObject({ activeSurfaceId: "file:src/a.ts" }),
  );
});

it("selects the first matching base ref on Enter after searching", async () => {
  using context = setup("origin/orphan");
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel
        threadRef={context.threadRef}
        composerDraftTarget={context.threadRef}
        workspaceMutationId={null}
        visible
      />
    </RegistryContext.Provider>,
  );
  await userEvent.click(screen.getByRole("combobox", { name: /Change comparison target/ }));
  const searchInput = page.getByPlaceholder("Search refs...");
  await userEvent.type(searchInput, "orphan");
  await expect.element(page.getByRole("option", { name: /origin\/orphan/ })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(searchInput).not.toBeInTheDocument();
  const key = scopedThreadKey(context.threadRef);
  await vi.waitFor(() => {
    expect(useDiffPanelStore.getState().byThreadKey[key]).toEqual({
      kind: "branch",
      baseRef: "origin/orphan",
    });
    expect(useDiffPanelStore.getState().branchBaseRefByThreadKey[key]).toBe("origin/orphan");
  });
});

it("skips diff, patch, status, checkpoint, and ref queries while hidden and loads them on show", async () => {
  using context = setup("origin/orphan");
  const path = "changed.ts";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: 1, deletions: 0 }],
  };
  let previewReads = 0;
  let patchReads = 0;
  let statusReads = 0;
  let localRefReads = 0;
  let remoteRefReads = 0;
  let commitReads = 0;
  const statusValue = context.registry.get(state.status);
  const localRefsValue = context.registry.get(state.localRefs);
  const remoteRefsValue = context.registry.get(state.remoteRefs);
  const commitsValue = context.registry.get(state.commits);

  state.previews.set(
    "main",
    Atom.readable(() => {
      previewReads += 1;
      return AsyncResult.success({ ...metadata, sources: [source] });
    }),
  );
  state.patch = Atom.readable(() => {
    patchReads += 1;
    return AsyncResult.success({
      ...source,
      diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`,
    });
  });
  state.status = Atom.readable(() => {
    statusReads += 1;
    return statusValue;
  });
  state.localRefs = Atom.readable(() => {
    localRefReads += 1;
    return localRefsValue;
  });
  state.remoteRefs = Atom.readable(() => {
    remoteRefReads += 1;
    return remoteRefsValue;
  });
  state.commits = Atom.readable(() => {
    commitReads += 1;
    return commitsValue;
  });
  state.checkpoints = [
    {
      runId: RunId.make("run-1"),
      checkpointTurnCount: 1,
      checkpointRef: CheckpointRef.make("refs/t3/root-1"),
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");

  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-1"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );

  // Mutations and selection changes while hidden must fire zero diff/VCS/checkpoint/ref queries.
  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-2"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );
  await act(() => {
    useDiffPanelStore.getState().selectTurn(context.threadRef, RunId.make("run-1"));
  });
  await act(() => {
    useDiffPanelStore.getState().selectToolCall(context.threadRef, {
      threadId: context.threadRef.threadId,
      itemId: TurnItemId.make("edit"),
      revision: "1",
    });
  });
  expect({
    previewReads,
    patchReads,
    statusReads,
    localRefReads,
    remoteRefReads,
    commitReads,
    checkpointDiffReads: state.checkpointDiffReads,
    turnItemDetailReads: state.turnItemDetailReads,
  }).toEqual({
    previewReads: 0,
    patchReads: 0,
    statusReads: 0,
    localRefReads: 0,
    remoteRefReads: 0,
    commitReads: 0,
    checkpointDiffReads: 0,
    turnItemDetailReads: 0,
  });

  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-2"
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );
  expect(state.turnItemDetailReads).toBeGreaterThan(0);

  await act(() => {
    useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  });

  const diffs = screen.getByRole("region", { name: "File diffs" });
  await expect.element(diffs.getByText(path, { exact: true })).toBeVisible();
  expect(previewReads).toBeGreaterThan(0);
  expect(patchReads).toBeGreaterThan(0);
  expect(statusReads).toBeGreaterThan(0);
  expect(localRefReads).toBe(0);
  expect(remoteRefReads).toBe(0);
  expect(commitReads).toBe(0);

  await userEvent.click(screen.getByRole("button", { name: /^Diff scope:/ }));
  await vi.waitFor(() => expect(commitReads).toBeGreaterThan(0));
});

it("defers listRefs queries until the base-ref picker is opened", async () => {
  using context = setup("origin/orphan");
  let localRefReads = 0;
  let remoteRefReads = 0;
  const localRefsValue = context.registry.get(state.localRefs);
  const remoteRefsValue = context.registry.get(state.remoteRefs);
  state.localRefs = Atom.readable(() => {
    localRefReads += 1;
    return localRefsValue;
  });
  state.remoteRefs = Atom.readable(() => {
    remoteRefReads += 1;
    return remoteRefsValue;
  });
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");

  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel
        threadRef={context.threadRef}
        composerDraftTarget={context.threadRef}
        workspaceMutationId={null}
        visible
      />
    </RegistryContext.Provider>,
  );

  const combobox = screen.getByRole("combobox", { name: /Change comparison target/ });
  await expect.element(combobox).toBeVisible();
  expect(localRefReads).toBe(0);
  expect(remoteRefReads).toBe(0);

  await userEvent.click(combobox);
  await expect.element(page.getByRole("option", { name: "main", exact: true })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /origin\/orphan/ })).toBeVisible();
  expect(localRefReads).toBeGreaterThan(0);
  expect(remoteRefReads).toBeGreaterThan(0);
});

it("preserves unsaved annotation drafts across hide and reopen without reading while hidden", async () => {
  using context = setup("origin/orphan");
  const path = "annotated.ts";
  const metadata = preview();
  const source = {
    ...metadata.sources[0]!,
    files: [{ path, previousPath: null, additions: 1, deletions: 1 }],
  };
  let previewReads = 0;
  let patchReads = 0;
  state.previews.set(
    "main",
    Atom.readable(() => {
      previewReads += 1;
      return AsyncResult.success({ ...metadata, sources: [source] });
    }),
  );
  state.patch = Atom.readable(() => {
    patchReads += 1;
    return AsyncResult.success({
      ...source,
      diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`,
    });
  });
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");

  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-1"
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );

  const addedLine = screen.getByText("after", { exact: true });
  await expect.element(addedLine).toBeVisible();
  await userEvent.hover(addedLine);
  const gutterButton = await vi.waitFor(() => {
    const button = screen.container
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLButtonElement>("[data-utility-button]");
    expect(button).not.toBeNull();
    return button!;
  });
  await userEvent.click(gutterButton);

  const draftBox = screen.getByRole("textbox", { name: "Draft review comment", exact: true });
  await expect.element(draftBox).toBeVisible();
  await userEvent.fill(draftBox, "Keep this unsaved comment");
  await expect.element(draftBox).toHaveValue("Keep this unsaved comment");

  const previewReadsBeforeHide = previewReads;
  const patchReadsBeforeHide = patchReads;

  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-1"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );
  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-2"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );

  expect(previewReads).toBe(previewReadsBeforeHide);
  expect(patchReads).toBe(patchReadsBeforeHide);

  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-2"
          visible
        />
      </div>
    </RegistryContext.Provider>,
  );

  await expect.element(draftBox).toBeVisible();
  await expect.element(draftBox).toHaveValue("Keep this unsaved comment");

  // Changing scope while hidden must drop the previous scope's retained preview instead of reusing it.
  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <DiffPanel
          threadRef={context.threadRef}
          composerDraftTarget={context.threadRef}
          workspaceMutationId="mut-2"
          visible={false}
        />
      </div>
    </RegistryContext.Provider>,
  );
  await act(() => {
    useDiffPanelStore.getState().selectGitScope(context.threadRef, "unstaged");
  });
  await expect.element(draftBox).not.toBeInTheDocument();
});

it("hides Latest turn in the diff scope menu until a turn completes", async () => {
  using context = setup("origin/orphan");
  useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "main");
  await using screen = await render(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel
        threadRef={context.threadRef}
        composerDraftTarget={context.threadRef}
        workspaceMutationId={null}
        visible
      />
    </RegistryContext.Provider>,
  );

  const scopeButton = screen.getByRole("button", { name: "Diff scope: Changes" });
  await userEvent.click(scopeButton);
  await userEvent.click(page.getByRole("button", { name: "Turns", exact: true }));
  await expect.element(page.getByText("No completed turns yet.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Latest turn/ })).not.toBeInTheDocument();

  await userEvent.keyboard("{Escape}");
  state.checkpoints = [
    {
      runId: RunId.make("run-1"),
      checkpointTurnCount: 1,
      checkpointRef: CheckpointRef.make("refs/t3/root-1"),
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-01-01T00:00:00Z",
    },
  ];
  await screen.rerender(
    <RegistryContext.Provider value={context.registry}>
      <DiffPanel
        threadRef={context.threadRef}
        composerDraftTarget={context.threadRef}
        workspaceMutationId={null}
        visible
      />
    </RegistryContext.Provider>,
  );

  await userEvent.click(scopeButton);
  await userEvent.click(page.getByRole("button", { name: "Turns", exact: true }));
  const latestTurnItem = page.getByRole("button", { name: /^Latest turn/ });
  await expect.element(latestTurnItem).toBeVisible();
  await userEvent.click(latestTurnItem);
  await expect
    .element(screen.getByRole("button", { name: "Diff scope: Latest turn" }))
    .toBeVisible();
});

it("marks files it could not show, names them, and keeps the finished review after a remount", async () => {
  using context = setup(null);
  localStorage.removeItem("codeqomposer.changes.reviews.v2");
  const metadata = preview();
  const files = Array.from({ length: 10 }, (_, index) => ({
    path: `src/file-${index}.ts`,
    previousPath: null,
    additions: 4_000,
    deletions: 0,
  }));
  const source = { ...metadata.sources[0]!, files };
  const listed = Atom.make(AsyncResult.success({ ...metadata, sources: [source] }));
  state.previews.set(null, listed);
  state.previews.set("stacked", listed);
  context.registry.set(
    context.patch,
    AsyncResult.success({ ...source, files: files.slice(0, 1), truncated: true }),
  );
  const started: unknown[] = [];
  const step = { kind: "commit", action: "commit_push_pr", newBranch: false } as const;
  const panel = (key: string) => (
    <RegistryContext.Provider value={context.registry}>
      <GitApproveContext
        value={{
          main: { label: "Approve & PR", hint: "Commit, push and open a pull request", step },
          newBranch: null,
          view: null,
          progress: null,
          run: (chosen) => started.push(chosen),
        }}
      >
        <div style={{ height: 700, width: 1100, display: "flex", flexDirection: "column" }}>
          <DiffPanel
            key={key}
            threadRef={context.threadRef}
            composerDraftTarget={context.threadRef}
            workspaceMutationId={null}
            visible
          />
        </div>
      </GitApproveContext>
    </RegistryContext.Provider>
  );
  await using screen = await render(panel("first"));
  const openFinish = screen.getByRole("button", { name: "Finish review" });
  await userEvent.click(openFinish);
  const dialog = screen.getByRole("dialog", { name: "Finish review" });
  await expect.element(dialog.getByText("Too large to show in full").first()).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Mark all reviewed" }));
  await expect.element(dialog.getByText("10 of 10 files reviewed")).toBeVisible();

  await userEvent.click(dialog.getByRole("button", { name: "Finish review" }));
  const done = screen.getByRole("dialog", { name: "Review complete" });
  await expect.element(done).toBeVisible();
  await userEvent.click(done.getByRole("button", { name: "Approve & PR" }));
  expect(started).toEqual([step]);
  await expect.element(done).not.toBeInTheDocument();

  await screen.rerender(panel("second"));
  await expect.element(screen.getByText("10 of 10 reviewed")).toBeVisible();

  // Another base may cover less than approving commits and pushes, so it leads to the full review.
  await act(() => useDiffPanelStore.getState().selectBranchBaseRef(context.threadRef, "stacked"));
  await userEvent.click(openFinish);
  await userEvent.click(dialog.getByRole("button", { name: "Mark all reviewed" }));
  await userEvent.click(dialog.getByRole("button", { name: "Finish review" }));
  await expect.element(done).toBeVisible();
  await expect.element(done.getByRole("button", { name: "Approve & PR" })).not.toBeInTheDocument();
  await userEvent.click(done.getByRole("button", { name: "Review all changes" }));
  await expect.element(done).not.toBeInTheDocument();
  await expect.element(screen.getByText("10 of 10 reviewed")).toBeVisible();
});
