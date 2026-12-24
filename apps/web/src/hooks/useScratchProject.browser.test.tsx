import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  dispatchedCommands,
  emitProject,
  installFakeEnvironment,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("a new profile's first chat without a project opens its composer while Home is landing", async () => {
  await page.viewport(1280, 800);
  const scratch = {
    id: ProjectId.make("scratch"),
    title: "Scratch",
    workspaceRoot: "/workspace/scratch",
  };
  using _environment = installFakeEnvironment([], {
    noProjects: true,
    scratchWorkspaceRoot: scratch.workspaceRoot,
  });
  const requested = Promise.withResolvers<void>();
  const created = Promise.withResolvers<{ readonly projectId: ProjectId }>();
  using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () => {
    requested.resolve();
    return Effect.promise(() => created.promise);
  });
  const projectFile = Promise.withResolvers<void>();
  using _file = answerRpc(
    WS_METHODS.projectsReadFile,
    ({ relativePath }: { readonly relativePath: string }) =>
      Effect.promise(() => projectFile.promise).pipe(
        Effect.as({ relativePath, contents: "", byteLength: 0, truncated: false, exists: false }),
      ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByRole("heading", { name: "Welcome.", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.getByRole("option", { name: /^No project/ }).click();
  await requested.promise;
  await emitProject(scratch);
  const drafts = () => Object.keys(useComposerDraftStore.getState().draftThreadsByThreadKey);
  // Home makes its own draft before the user's request has its project.
  await vi.waitFor(() => expect(drafts()).toHaveLength(1));
  created.resolve({ projectId: scratch.id });

  // Neither waits for t3.json, and the user's request leaves Home behind.
  await vi.waitFor(() => expect(router.state.location.href).toBe(`/draft/${drafts()[0]}`));
  projectFile.resolve();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect(drafts()).toHaveLength(1);
  expect(document.querySelector("[data-landing]")).toBeNull();
  expect(document.querySelectorAll('[data-testid="composer-editor"]')).toHaveLength(1);
  expect(dispatchedCommands()).toEqual([]);
});
