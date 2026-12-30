import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId, WS_METHODS } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer.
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

it("starting without a project moves focus to the newly mounted No project trigger", async () => {
  const scratchProjectId = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: scratchProjectId, title: "scratch" }],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratchProjectId }),
  );

  const emptyDraft = DraftId.make("draft-scratch-focus-empty");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), emptyDraft);

  await using _app = await openApp(`/draft/${emptyDraft}`);

  const startScratchButton = page.getByRole("button", { name: "or start without a project" });
  await expect.element(startScratchButton).toBeVisible();
  startScratchButton.element().focus();
  await userEvent.keyboard("{Enter}");

  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  await vi.waitFor(() => {
    const trigger = document.querySelector<HTMLElement>("[data-draft-project-trigger]");
    expect(trigger?.textContent).toBe("No project");
    expect(document.activeElement).toBe(trigger);
  });
  await expect.element(page.getByRole("combobox", { name: "No project" })).toHaveFocus();
});

it("lays a right-to-left project name out right to left in the project tooltip", async () => {
  const rtlProjectId = ProjectId.make("project-rtl");
  const projectTitle = "مشروع لوحة التحكم الرئيسية (النسخة 2)";
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: rtlProjectId, title: projectTitle }],
  });

  const draftId = DraftId.make("draft-rtl-project-tooltip");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, rtlProjectId), draftId);

  await using _app = await openApp(`/draft/${draftId}`);

  const trigger = page.getByRole("combobox", { name: projectTitle });
  await expect.element(trigger).toBeVisible();
  await trigger.hover();

  const tooltip = page.getByText(projectTitle, { exact: true }).last();
  await vi.waitFor(() => {
    expect(tooltip.element().closest("[data-slot='tooltip-popup']")).not.toBeNull();
  });
  expect(tooltip.element().closest("[dir]")?.getAttribute("dir")).toBe("rtl");
});

it("opens a project's overview from its first draft, before any conversation", async () => {
  using _environment = installFakeEnvironment([]);
  await page.viewport(1280, 900);
  const draftId = DraftId.make("draft-new-project-overview");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  await using app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The header names the project too, and leads to the same overview.
  const header = page.getByRole("navigation", { name: "Thread breadcrumb" });
  await expect.element(header.getByText("render", { exact: true })).toBeVisible();
  await expect.element(header.getByText("New conversation", { exact: true })).toBeVisible();
  const overview = page
    .getByTestId("sidebar-project-folder")
    .getByRole("button", { name: "Overview of render", exact: true });
  await expect.element(overview).toBeVisible();
  // The shift guard drops pointer presses on a row that appeared under 500ms ago; keys pass.
  overview.element().focus();
  await userEvent.keyboard("{Enter}");
  // The overview of the very project the draft is in, with nothing yet but a way to start.
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(
      `/projects/${encodeURIComponent(`${ENVIRONMENT_ID}:/workspace/render`)}`,
    ),
  );
  await expect.element(page.getByRole("heading", { level: 1, name: "render" })).toBeVisible();
  await expect
    .element(page.getByText("No conversations yet. Start one in this project."))
    .toBeVisible();
  const overviewMain = page.getByRole("main", { name: "Project overview", exact: true });
  await expect
    .element(overviewMain.getByRole("button", { name: "New chat", exact: true }))
    .toBeVisible();
});

it("keeps an ordinary draft editable without the retired planner on an older server", async () => {
  using _environment = installFakeEnvironment([]);
  const draftId = DraftId.make("draft-before-first-send");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  await using app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Plan", exact: true }))
    .not.toBeInTheDocument();
  await userEvent.type(page.getByTestId("composer-editor"), "Add a saved filter");
  await vi.waitFor(() =>
    expect(store.getComposerDraft(draftId)?.prompt).toBe("Add a saved filter"),
  );
  const explore = page.getByRole("button", { name: "Explore codebase", exact: true });
  await userEvent.click(explore);
  await vi.waitFor(() =>
    expect(store.getComposerDraft(draftId)?.prompt).toMatch(/^Add a saved filter\s+\S/),
  );
  const expanded = store.getComposerDraft(draftId)?.prompt;
  await userEvent.click(explore);
  expect(store.getComposerDraft(draftId)?.prompt).toBe(expanded);
  expect(app.router.state.location.pathname).toBe(`/draft/${draftId}`);
  await expect
    .element(page.getByRole("group", { name: "Agents for this plan" }))
    .not.toBeInTheDocument();
});
