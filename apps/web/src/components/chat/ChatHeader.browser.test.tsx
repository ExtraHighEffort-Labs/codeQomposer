import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, RunId, ThreadId, type PreviewVersion } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu, closeMenu: () => {}, readMenu: () => null }),
}));
vi.mock(import("../sidebar/useWorkspaceNavigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useWorkspaceNavigation: () => vi.fn(),
}));
const projection = vi.hoisted(() => ({ current: null as unknown }));
vi.mock(import("../../state/threads"), async (importOriginal) => {
  const Option = await import("effect/Option");
  return {
    ...(await importOriginal()),
    useEnvironmentThread: (() => ({ data: Option.fromNullishOr(projection.current) })) as never,
  };
});

import { render } from "../../../test/render";
import { __testing as previewState } from "../../previewStateStore";
import { PreviewVersionsContext } from "../preview/PreviewVersions";
import { indexPreviewVersions } from "../preview/previewVersionIndex";
import type { ThreadCheckout } from "./threadCheckout";
import { ChatHeader, ConversationActions, ConversationBar, ThreadWorkContext } from "./ChatHeader";

function header(title: string, checkout: ThreadCheckout | null = null) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        checkout={checkout}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it("shows the worktree and branch without a separate Plans control", async () => {
  await using screen = await render(
    header("Invoice verification", {
      state: "branch",
      branch: "feature/totals",
      worktree: true,
      path: "/w/totals",
    }),
  );
  const context = screen.getByLabelText("Where the agent works");
  await expect.element(context).toBeVisible();
  const text = context.element().textContent ?? "";
  expect(text).toContain("feature/totals");
  expect(text).toContain("Worktree");
  await expect
    .element(screen.getByRole("button", { name: "Toggle plans panel" }))
    .not.toBeInTheDocument();
  projection.current = null;
  await screen.rerender(header("Invoice verification"));
  await expect.element(screen.getByLabelText("Where the agent works")).not.toBeInTheDocument();
});

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);
it("keeps Preview and More accessible as Versions moves between the toolbar and menu", async () => {
  const threadRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
  const onChanges = vi.fn();
  const onPreview = vi.fn();
  const showHistory = vi.fn();
  const saved: PreviewVersion = {
    id: "saved",
    threadId: threadRef.threadId,
    runId: RunId.make("run"),
    tabId: "closed",
    runtime: "server",
    profileId: null,
    root: "",
    route: "/",
    port: 5173,
    siteKey: "site",
    version: 1,
    branch: "main",
    checkpoint: null,
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: 0,
    createdAt: "2026-12-17T14:14:00.000Z",
  };
  const versions = {
    ...indexPreviewVersions([saved], previewState.EMPTY_THREAD_PREVIEW_STATE, null),
    threadRef,
    assetOrigin: null,
    selected: null,
    history: null,
    comparing: false,
    jump: null,
    setJump: vi.fn(),
    showHistory,
    showVersion: vi.fn(),
    comparePair: vi.fn(),
    loading: false,
    error: null,
    refresh: vi.fn(),
  };
  const panorama = (width: number, available = true) => (
    <PreviewVersionsContext value={versions}>
      <header data-chat-header data-conversation-panorama="" style={{ width }}>
        <ConversationBar
          workspaceTitle={
            <ChatHeader
              titleOnly
              activeThreadEnvironmentId={threadRef.environmentId}
              activeThreadId={threadRef.threadId}
              activeThreadTitle="Keep the guest count when dates change"
              isServerThread
              activeProject={null}
              originTitle={null}
              originDescription={null}
              onOpenOrigin={() => {}}
              rightPanelOpen={false}
              onNewThreadInProject={() => {}}
            />
          }
          actions={
            <ConversationActions
              threadRef={threadRef}
              previewOpen
              onPreview={available ? onPreview : undefined}
              onChanges={onChanges}
            />
          }
          branchControl={
            <ThreadWorkContext
              checkout={{
                state: "branch",
                branch: "feature/guest-count",
                worktree: true,
                path: "/w/guest-count",
              }}
            />
          }
          branch="feature/guest-count"
          project={{
            id: ProjectId.make("north"),
            environmentId: threadRef.environmentId,
            title: "North Pier",
            workspaceRoot: "/north",
            defaultModelSelection: null,
            scripts: [],
            createdAt: saved.createdAt,
            updatedAt: saved.createdAt,
          }}
          threadRef={threadRef}
          onNewThread={() => {}}
        />
      </header>
    </PreviewVersionsContext>
  );

  await using screen = await render(panorama(390));
  const preview = screen.getByRole("button", { name: "Preview", exact: true });
  const more = screen.getByRole("button", { name: "More actions" });
  const history = screen.getByRole("button", { name: "Versions (1)" });
  const project = screen.getByRole("button", { name: "North Pier" });
  const branch = screen.getByRole("button", { name: /Branch feature\/guest-count/ });
  const title = screen.getByRole("heading", { name: /Keep the guest count/ });
  await expect.element(project).toBeVisible();
  await expect.element(branch).toBeVisible();
  await expect.element(title).toBeVisible();
  await expect.element(preview).toHaveAttribute("aria-pressed", "true");
  await expect.element(history).not.toBeInTheDocument();
  expect(project.getByText("North Pier").element().clientWidth).toBeGreaterThan(40);
  expect(branch.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    preview.element().getBoundingClientRect().left,
  );
  await preview.click();
  expect(onPreview).toHaveBeenCalledOnce();
  await userEvent.tab();
  await expect.element(more).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByRole("menuitem", { name: "Versions (1)" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(showHistory).toHaveBeenCalledWith(saved));
  await expect.element(more).toHaveFocus();

  await screen.rerender(panorama(960));
  await expect.element(history).toBeVisible();
  await expect.element(preview.getByText("Preview")).toBeVisible();
  await expect.element(more).toBeVisible();
  await history.click();
  expect(showHistory).toHaveBeenCalledTimes(2);
  await more.click();
  await expect
    .element(page.getByRole("menuitem", { name: "Versions (1)" }))
    .not.toBeInTheDocument();
  await page.getByRole("menuitem", { name: "Changes" }).click();
  await vi.waitFor(() => expect(onChanges).toHaveBeenCalledOnce());

  await screen.rerender(panorama(320, false));
  await expect.element(history).not.toBeInTheDocument();
  await expect.element(preview).toBeDisabled();
  await expect.element(more).toBeVisible();
});
