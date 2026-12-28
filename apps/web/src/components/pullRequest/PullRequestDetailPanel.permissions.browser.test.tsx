import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { PULL_REQUEST_ACTIVITY_STALE_TIME_MS } from "@t3tools/client-runtime/state/pull-requests";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
  type PullRequestDetailView,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import appCss from "~/index.css?inline";
import { ToastProvider } from "~/components/ui/toast";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { readPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { act, render } from "../../../test/render";

const { command, executeQuery, newThread, permissions, prepareThread, reads, shown } = vi.hoisted(
  () => ({
    command: vi.fn(),
    executeQuery: vi.fn(),
    newThread: vi.fn(),
    permissions: { checkout: true, operate: true },
    prepareThread: vi.fn(),
    reads: { diff: [] as unknown[] },
    shown: { detail: null as PullRequestDetailView | null },
  }),
);

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  executeAtomQuery: ((...args: unknown[]) => executeQuery(...args)) as never,
}));

vi.mock(import("~/hooks/useHandleNewThread"), () => ({
  useNewThreadHandler: (() => newThread) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => [checkoutProject],
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_environmentId: unknown, scope: unknown) =>
    scope === AuthOrchestrationOperateScope ? permissions.operate : permissions.checkout,
  readEnvironmentScope: (_environmentId: unknown, scope: unknown) =>
    scope === AuthOrchestrationOperateScope ? permissions.operate : permissions.checkout,
}));
vi.mock(import("~/state/sourceControlActions"), async (original) => ({
  ...(await original()),
  usePreparePullRequestThreadAction: (() => ({
    isAllowed: permissions.checkout,
    run: prepareThread,
    error: null,
  })) as never,
}));
vi.mock(import("./usePullRequestDetail"), async (original) => ({
  ...(await original()),
  usePullRequestDetail: (() => ({
    canWriteSourceControl: permissions.checkout,
    detailQuery: { isPending: false, refresh: vi.fn() },
    activityQuery: { isPending: false, refresh: vi.fn(), error: null, dataUpdatedAt: 100 },
    activity: null,
    sharedSummary: shown.detail,
    coreDetail: shown.detail,
    detail: shown.detail,
  })) as never,
}));
vi.mock(import("~/state/usePullRequestStack"), async (original) => ({
  ...(await original()),
  usePullRequestStack: (() => ({
    data: null,
    isFresh: true,
    isPending: false,
    error: null,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      diff: ((target: unknown) => {
        reads.diff.push(target);
        return actual.pullRequestEnvironment.diff(target as never);
      }) as never,
    },
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => command) as never,
}));
import { usePullRequestReviewStore, pullRequestReviewKey } from "./pullRequestReviewStore";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useGuideRunStore } from "./guide/guideRunStore";
import { PullRequestDetailPanel } from "./PullRequestDetailPanel";

const detail: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  checkoutAvailable: true,
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "Original description",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "conflicting",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [{ name: "Unit tests", status: "success", description: null, url: null }],
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: false,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: true, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: false,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

const environmentId = EnvironmentId.make("environment");
const checkoutProject = {
  id: detail.projectId,
  environmentId,
  title: detail.projectTitle,
  workspaceRoot: detail.workspaceRoot,
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-03-01T00:00:00.000Z",
  updatedAt: "2026-03-01T00:00:00.000Z",
  scripts: [],
};
const draftId = DraftId.make("conflicts-draft");
const panel = (
  attach = false,
  reference = detail,
  shortcutsEnabled = false,
  tabOnPage = false,
  link?: { revealUrl: string; onRevealSettled: (url: string) => void },
) => (
  <PullRequestDetailPanel
    {...link}
    environmentId={environmentId}
    reference={reference}
    context="page"
    tabOnPage={tabOnPage}
    shortcutsEnabled={shortcutsEnabled}
    getShortcutContext={() => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    })}
    {...(attach ? { composerDraftTarget: draftId } : {})}
  />
);

function setup() {
  permissions.checkout = true;
  permissions.operate = true;
  reads.diff = [];
  shown.detail = detail;
  command.mockReset();
  executeQuery.mockReset();
  newThread.mockReset();
  prepareThread.mockReset();
  appAtomRegistry.set(
    pullRequestEnvironment.activity({ environmentId, input: detail }),
    AsyncResult.initial(false),
  );
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  useGuideRunStore.setState(useGuideRunStore.getInitialState());
}

it.each([AuthSourceControlWriteScope, AuthOrchestrationOperateScope])(
  "disables conflict checkout when the connection loses %s",
  async (scope) => {
    setup();
    await using screen = await render(panel());
    const resolve = screen.getByRole("button", { name: "Resolve conflicts" });
    await expect.element(resolve).toBeEnabled();
    if (scope === AuthSourceControlWriteScope) permissions.checkout = false;
    else permissions.operate = false;
    await screen.rerender(panel());
    await expect.element(resolve).toBeDisabled();
  },
);

it("keeps a merge and a review on the head the reader was shown until they load new commits", async () => {
  setup();
  using _style = mountStyle();
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  const at = (headSha: string): PullRequestDetailView => ({
    ...detail,
    headSha,
    mergeability: "mergeable",
    mergeCapabilities: { merge: false, squash: true, rebase: false },
    capabilities: {
      ...detail.capabilities,
      actions: ["merge"],
      mergeMethods: ["squash"],
      review: { ...detail.capabilities.review, verdicts: ["approve"] },
    },
    viewerPermissions: { ...detail.viewerPermissions, actions: ["merge"], verdicts: ["approve"] },
  });
  const sent = (key: "action" | "verdict") =>
    command.mock.calls.flatMap(([call]) =>
      call?.input?.[key] === undefined ? [] : [call.input.expectedHeadSha],
    );
  const merge = async () => {
    await screen.getByRole("button", { name: "Squash and merge" }).click();
    await screen.getByRole("button", { name: "Confirm merge?" }).click();
  };
  shown.detail = at("shown-head");
  const workspace = () => <div className="flex h-[600px] flex-col">{panel()}</div>;
  await using screen = await render(workspace());
  await expect.element(screen.getByRole("button", { name: "Squash and merge" })).toBeVisible();
  // A background refresh brings a push the reader has not looked at.
  shown.detail = at("pushed-head");
  await screen.rerender(workspace());
  await expect.element(screen.getByText(/still applies to shown-h/)).toBeVisible();
  await merge();
  await screen.getByRole("button", { name: "Review pull request" }).click();
  // The composer popup is portalled outside the rendered tree.
  await page.getByRole("button", { name: "Submit review" }).click();
  await vi.waitFor(() => expect(sent("verdict")).toEqual(["shown-head"]));
  expect(sent("action")).toEqual(["shown-head"]);

  // The pin moves once the reload has been asked of the host, not at the click.
  const reload = Promise.withResolvers<{ _tag: "Success"; value: undefined }>();
  command.mockImplementation((call) =>
    call?.input?.reference === undefined
      ? Promise.resolve({ _tag: "Success", value: undefined })
      : reload.promise,
  );
  await screen.getByRole("button", { name: "Load new commits" }).click();
  await merge();
  await vi.waitFor(() => expect(sent("action")).toEqual(["shown-head", "shown-head"]));
  reload.resolve({ _tag: "Success", value: undefined });
  await expect.element(screen.getByText(/still applies to/)).not.toBeInTheDocument();
  await merge();
  await vi.waitFor(() =>
    expect(sent("action")).toEqual(["shown-head", "shown-head", "pushed-head"]),
  );
});

it("opens a checks link without reading the diff, then navigates from Summary with the keyboard", async () => {
  setup();
  const onRevealSettled = vi.fn();
  const revealUrl = detail.url + "/checks";
  await using screen = await render(
    panel(false, detail, false, false, { revealUrl, onRevealSettled }),
  );
  const checks = screen.getByRole("button", { name: "Checks", exact: true });
  await expect.element(checks).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("Unit tests")).toBeVisible();
  expect(onRevealSettled).toHaveBeenCalledWith(revealUrl);
  expect(reads.diff).toEqual([]);
  await screen.rerender(panel());
  await screen.getByRole("button", { name: "Summary", exact: true }).click();
  const input = screen.getByRole("combobox", { name: "Find a file or commit…" });
  await input.fill("no match here");
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(input).toHaveValue("no match here");
  await userEvent.keyboard("{Escape}");
  await expect.element(input).toHaveValue("");
  await input.fill("Checks");
  await userEvent.keyboard("{Enter}");
  await expect.element(checks).toHaveAttribute("aria-pressed", "true");
});

function mountStyle() {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

it("retains a draft between review dialogs and removes verdicts no longer offered", async () => {
  setup();
  using _style = mountStyle();
  const reviewKey = pullRequestReviewKey(detail, environmentId);
  const store = usePullRequestReviewStore.getState();
  store.clear(reviewKey);
  using _draft = {
    [Symbol.dispose]: () => {
      store.clear(reviewKey);
      store.clearSummary(reviewKey, "Watch the empty state.");
    },
  };
  shown.detail = {
    ...detail,
    capabilities: {
      ...detail.capabilities,
      comment: true,
      review: {
        ...detail.capabilities.review,
        verdicts: ["comment", "approve", "request-changes"],
      },
    },
    viewerPermissions: {
      ...detail.viewerPermissions,
      comment: true,
      verdicts: ["comment", "request-changes"],
    },
  };
  await using screen = await render(panel());
  const trigger = screen.getByRole("button", { name: "Review pull request", exact: true });
  await trigger.click();
  const summary = page.getByLabelText("Review summary");
  await summary.fill("Watch the empty state.");
  await expect.element(page.getByRole("radio", { name: /Approve/ })).not.toBeInTheDocument();
  await page.getByText("Request changes", { exact: true }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  shown.detail = {
    ...shown.detail,
    viewerPermissions: { ...shown.detail.viewerPermissions, verdicts: ["comment"] },
  };
  await screen.rerender(panel());
  await trigger.click();
  await expect.element(summary).toHaveValue("Watch the empty state.");
  await expect
    .element(page.getByRole("radio", { name: /Request changes/ }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("radio", { name: /Comment/ })).toBeChecked();
});

it("stops a detail-panel checkout handoff when its loading toast is dismissed", async () => {
  setup();
  const checkoutDraftId = DraftId.make("detail-dismiss-draft");
  const checkoutThreadId = ThreadId.make("detail-dismiss-thread");
  const prepared = Promise.withResolvers<{
    _tag: "Success";
    value: {
      branch: string;
      worktreePath: string;
      isOnPullRequestHead: boolean;
      pullRequest: { url: string };
    };
  }>();
  newThread.mockImplementation(async (projectRef) => {
    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), projectRef, checkoutDraftId, {
        threadId: checkoutThreadId,
      });
    return { draftId: checkoutDraftId, threadId: checkoutThreadId };
  });
  prepareThread.mockReturnValueOnce(prepared.promise);

  await using screen = await render(<ToastProvider>{panel()}</ToastProvider>);
  const resolve = screen.getByRole("button", { name: "Resolve conflicts" });
  await userEvent.click(resolve);
  const toast = page.getByRole("dialog", { name: "Preparing the pull request checkout..." });
  await expect.element(toast).toBeVisible();
  await vi.waitFor(() => {
    expect(prepareThread).toHaveBeenCalledTimes(1);
  });
  const waitingSend = readPendingWorkspaceDefault(checkoutDraftId);
  expect(waitingSend).not.toBeNull();
  await userEvent.click(toast.getByText("Preparing the pull request checkout..."));
  await expect.element(toast).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(toast).not.toBeInTheDocument();
  await expect(waitingSend).resolves.toBe(false);
  expect(readPendingWorkspaceDefault(checkoutDraftId)).toBeNull();

  await act(async () => {
    prepared.resolve({
      _tag: "Success",
      value: {
        branch: "feature",
        worktreePath: "/workspace-worktrees/feature",
        isOnPullRequestHead: true,
        pullRequest: { url: detail.url },
      },
    });
    await prepared.promise;
  });

  await expect.element(resolve).toBeEnabled();
  await vi.waitFor(() => {
    expect(
      useComposerDraftStore.getState().getDraftSession(checkoutDraftId)?.branch ?? null,
    ).toBeNull();
    expect(useComposerDraftStore.getState().getComposerDraft(checkoutDraftId)?.prompt ?? "").toBe(
      "",
    );
  });
});

it("does not request a host refresh for a missing reveal anchor while the thread is hidden", async () => {
  setup();
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  const revealUrl = `${detail.url}#issuecomment-999`;
  const view = (background: boolean) => (
    <BackgroundThreadContext value={background}>
      {panel(false, detail, false, false, { revealUrl, onRevealSettled: () => {} })}
    </BackgroundThreadContext>
  );

  await using screen = await render(view(true));
  await act(async () => {
    await Promise.resolve();
  });
  expect(command).not.toHaveBeenCalled();

  // Becoming visible enables activity loading and checks the host once when the item is absent.
  await screen.rerender(view(false));
  await vi.waitFor(() => {
    expect(command).toHaveBeenCalledTimes(1);
  });
});

it("surfaces activity load failure on Fix findings, refreshes expired cached activity, and keeps retries working", async () => {
  setup();
  const now = 100_000;
  using _now = vi.spyOn(Date, "now").mockReturnValue(now);
  const activityAtom = pullRequestEnvironment.activity({ environmentId, input: detail });
  const freshFindingActivity = {
    comments: [],
    commentCount: 1,
    commentsTruncated: false,
    reviewThreads: [
      {
        id: "thread-1",
        path: "src/app.ts",
        line: 5,
        side: "right" as const,
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "fix null guard",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
          },
        ],
      },
    ],
    commits: [],
  };
  const emptyActivity = {
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [],
    commits: [],
  };
  executeQuery
    .mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Error("Host rate limited")),
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: freshFindingActivity,
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: emptyActivity,
    });

  await using screen = await render(<ToastProvider>{panel(true)}</ToastProvider>);
  const openActions = () =>
    screen.getByRole("button", { name: "More pull request actions" }).click();

  // First click: activity fetch fails -> error toast shown, no empty handoff written, action stays retryable.
  await openActions();
  await page.getByRole("menuitem", { name: "Fix findings in this thread" }).click();
  await expect.element(page.getByText("Could not load pull request activity")).toBeVisible();
  await expect.element(page.getByText("Host rate limited")).toBeVisible();
  expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt ?? "").toBe("");

  // Second click with expired cached success: forces a refresh instead of reusing stale cached activity.
  appAtomRegistry.set(
    activityAtom,
    AsyncResult.success(emptyActivity, { timestamp: now - PULL_REQUEST_ACTIVITY_STALE_TIME_MS }),
  );
  await openActions();
  const retryItem = page.getByRole("menuitem", { name: "Fix findings in this thread" });
  await expect.element(retryItem).toBeVisible();
  await retryItem.click();
  await vi.waitFor(() => {
    const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
    expect(draft?.prompt).toContain(detail.url);
    expect(draft?.reviewComments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: "src/app.ts",
          text: "reviewer: fix null guard",
        }),
      ]),
    );
  });
  expect(executeQuery).toHaveBeenNthCalledWith(
    2,
    appAtomRegistry,
    activityAtom,
    expect.objectContaining({ refresh: true }),
  );

  // Third click with fresh cached success: reuses the fresh cache without forcing refresh.
  appAtomRegistry.set(
    activityAtom,
    AsyncResult.success(emptyActivity, {
      timestamp: now - PULL_REQUEST_ACTIVITY_STALE_TIME_MS + 1,
    }),
  );
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  await openActions();
  await page.getByRole("menuitem", { name: "Fix findings in this thread" }).click();
  await vi.waitFor(() => {
    const draft = useComposerDraftStore.getState().getComposerDraft(draftId);
    expect(draft?.prompt).toContain(detail.url);
  });
  expect(executeQuery).toHaveBeenNthCalledWith(
    3,
    appAtomRegistry,
    activityAtom,
    expect.objectContaining({ refresh: false }),
  );
});
