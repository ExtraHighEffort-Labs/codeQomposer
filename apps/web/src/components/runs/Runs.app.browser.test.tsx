import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  answerRpc,
  dispatchedCommands,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { closeComparison, saveComparison } from "../chat/modelComparisonStore";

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

async function runsWindow(): Promise<AsyncDisposable> {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1120, 754);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

it("keeps compared runs separate through an explicit account change and reopens the picked result", async () => {
  const commit = "a".repeat(40);
  const source = threadWithHistory("room-cards", 1, {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus-4-6",
  });
  const stopped = source.runs[0]!;
  const output = source.items[1];
  if (output?.type !== "assistant_message") throw new Error("Expected the original reply");
  const paused: FakeThread = {
    ...source,
    runs: [{ ...stopped, status: "failed" }],
    items: [
      source.items[0]!,
      {
        ...output,
        type: "error",
        status: "failed",
        failure: {
          class: "usage_limit",
          code: null,
          message: "Plan limit reached",
          retryable: false,
        },
      },
    ],
  };
  const alternate = ProviderInstanceId.make("claudeAgent_personal");
  const ready = threadWithHistory("room-list", 1);
  const claude = { ...CLAUDE_PROVIDER, continuation: { groupKey: "claude" } };
  using _versions = answerRpc(WS_METHODS.previewVersionList, () =>
    Effect.succeed({ versions: [] }),
  );
  using _review = answerRpc(WS_METHODS.modelComparisonReview, () =>
    Effect.succeed({
      branch: "main",
      head: commit,
      destination: "/workspace/render",
      token: "reviewed",
      blocked: null,
      localChanges: [],
      files: [{ path: "theme.css", additions: 1, deletions: 0, diff: "+body { color: coral }" }],
    }),
  );
  await using _viewport = await runsWindow();
  using _environment = installFakeEnvironment([threadWithHistory("home", 1), paused, ready], {
    acceptCommands: true,
    capabilities: { modelComparison: true, serverBrowser: true, requiredWorktreeBootstrap: true },
    settings: {
      defaultThreadEnvMode: "local",
      providerInstances: { [alternate]: { driver: "claudeAgent", enabled: true } },
    },
    providers: [
      { ...claude, displayName: "Claude Work" },
      { ...claude, instanceId: alternate, displayName: "Claude Main" },
      CODEX_PROVIDER,
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/" + ENVIRONMENT_ID + "/home"] }),
  );
  await router.load();
  // AppRoot provides its own router for the round trip through Runs.
  await using _app = await render(<AppRoot router={router} />, { router: false });
  using _comparison = {
    [Symbol.dispose]() {
      closeComparison();
      removeLocalStorageItem("t3code:comparisons:v1");
      removeLocalStorageItem("t3code:runs:last-picked:v1");
    },
  };
  saveComparison({
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    branch: "main",
    startFromOrigin: false,
    baseCommit: commit,
    runs: [stopped, ready.runs[0]!].map((run) => ({
      threadId: run.threadId,
      messageId: run.userMessageId!,
      instanceId: run.providerInstanceId,
      model: run.modelSelection.model,
    })),
    picked: null,
  });
  // A window this narrow starts with the sidebar away; put it back so the page keeps its width.
  const sidebar = page.getByRole("button", { name: "Toggle main sidebar", exact: true });
  await sidebar.click();
  await page
    .getByRole("navigation", { name: "Navigation", exact: true })
    .getByRole("button", { name: "Needs you", exact: true })
    .click();
  await sidebar.click();
  await expect.element(sidebar).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("link", { name: /^Live\b/ }).click();
  await expect
    .element(page.getByRole("heading", { name: "Conversations", exact: true }))
    .toBeVisible();
  const runs = page.getByRole("region", { name: "Live runs", exact: true });
  const button = (name: string | RegExp) => runs.getByRole("button", { name, exact: true }).first();
  const tabs = runs.getByRole("tablist", { name: "Runs and attempts" });
  const sent = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
  await button(/^Completed\b/).click();
  const readyRow = button(/Thread room-list/);
  await readyRow.click();
  await expect
    .element(tabs.getByRole("tab", { name: /Codex/ }))
    .toHaveAttribute("aria-selected", "true");
  await button("Back").click();
  await expect.element(readyRow).toHaveFocus();
  await expect.element(button(/^Completed\b/)).toHaveAttribute("aria-pressed", "true");
  await readyRow.click();
  await expect.element(button(/^Pick Codex/)).toBeEnabled();
  await tabs.getByRole("tab", { name: /Claude/ }).click();
  await button("Choose account").click();
  await runs.getByRole("radio", { name: /Claude Main/ }).click();
  await button("Continue to recovery").click();
  await expect.element(button(/^Resume Claude/)).toBeEnabled();
  expect(sent()).toEqual([]);
  await button(/^Resume Claude/).click();
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]).toMatchObject({
    threadId: source.id,
    manualContinuationOfRunId: stopped.id,
    modelSelection: { instanceId: alternate },
  });
  await tabs.getByRole("tab", { name: /Codex/ }).click();
  await button(/^Pick Codex/).click();
  await button("Unpick").click();
  await button(/^Pick Codex/).click();
  await router.navigate({ to: "/" });
  await router.navigate({ to: "/runs" });
  await button("Your pick").click();
  await expect.element(button("Review before applying")).toBeEnabled();
  await button("Review before applying").click();
  await expect.element(button("Apply 1 file to main")).toBeEnabled();
  expect(sent()).toHaveLength(1);
});
