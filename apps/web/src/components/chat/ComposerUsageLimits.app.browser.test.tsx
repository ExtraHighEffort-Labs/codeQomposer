import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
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

async function laptop(width = 1280, height = 720): Promise<AsyncDisposable> {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

async function openThread(threadId: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/" + ENVIRONMENT_ID + "/" + threadId] }),
  );
  await router.load();
  const stack = new AsyncDisposableStack();
  stack.defer(startMainAppLocationTracking(router));
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  return stack.move();
}

it("offers usage access setup from the sidebar for accounts that have not allowed it", async () => {
  await using _viewport = await laptop();
  const thread = threadWithHistory("usage-access", 1, {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  });
  using _environment = installFakeEnvironment([thread], {
    providers: [{ ...CODEX_PROVIDER, auth: { status: "authenticated", type: "plus" } }],
  });
  await using _app = await openThread(thread.id);

  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await page.elementLocator(document.querySelector('button[data-chrome-action="usage"]')!).click();
  await expect.element(page.getByText(/^Usage access needed:/)).toBeVisible();
  await page.getByRole("button", { name: "Set up", exact: true }).click();
  await expect.element(page.getByRole("dialog").getByRole("switch")).toBeVisible();
});

it("keeps the permissions chip out of the overflow menu while comparing models", async () => {
  await using _viewport = await laptop(1484, 900);
  using _environment = installFakeEnvironment([], {
    capabilities: { modelComparison: true, requiredWorktreeBootstrap: true },
    providers: [CODEX_PROVIDER],
  });
  const draftId = DraftId.make("draft-compare-controls");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-compare-controls"),
    });
  await using _app = await openApp(`/draft/${draftId}`);
  await page.getByRole("button", { name: "Compare models" }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await page.getByRole("button", { name: "Use both" }).click();
  await expect
    .element(page.getByRole("button", { name: "Model settings and comparison" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "More composer controls" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Permissions: Full access" }))
    .toBeVisible();
});
