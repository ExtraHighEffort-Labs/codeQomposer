import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId, USAGE_CONTRACT_VERSION, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  answerRpc,
  dispatchedCommands,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { usageLimitsLink } from "../settings/UsageNavigation";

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

const checkedAt = "2026-12-18T20:32:00.000Z";
// Only a machine that has this agent asks about it, and a cached summary reads the same in any order.
const ASKING = ProviderInstanceId.make("claudeAgent_asking");

const answerUsageSummary = () =>
  answerRpc(
    WS_METHODS.serverGetUsageSummary,
    (input: { sinceDay: string; untilDay: string; timeZone: string }) =>
      Effect.succeed({
        ...input,
        contractVersion: USAGE_CONTRACT_VERSION,
        readAt: checkedAt,
        sources: [],
        buckets: [],
        pricing: { status: "fresh", source: "test", fetchedAt: checkedAt, knownModels: 0 },
        scanDurationMs: 1,
        accessRequests: [
          { instanceId: ASKING, driver: "claudeAgent", provider: "claude", paths: [] },
        ],
      }),
  );

async function usageWindow(): Promise<AsyncDisposable> {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 820);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

it("keeps limit alerts and model previews separate from a confirmed run-only continuation", async () => {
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
  const claude = { ...CLAUDE_PROVIDER, continuation: { groupKey: "claude" } };
  using _versions = answerRpc(WS_METHODS.previewVersionList, () =>
    Effect.succeed({ versions: [] }),
  );

  // A previous visit to this fake environment can still be inside its five-minute cooldown.
  using _clock = vi
    .spyOn(Date, "now")
    .mockImplementation(() => Math.floor(performance.timeOrigin + performance.now() + 6 * 60_000));
  const providerReads: unknown[] = [];
  using _reads = answerRpc(WS_METHODS.serverRefreshProviders, (input: unknown) => {
    providerReads.push(input);
    return Effect.succeed({ providers: [] });
  });
  using _usage = answerUsageSummary();
  const allowance = (usedPercent: number) => ({
    checkedAt,
    windows: [
      {
        id: "primary",
        kind: "session",
        label: "5-hour",
        windowDurationMins: 300,
        usedPercent,
        resetsAt: "2026-12-18T22:00:00.000Z",
      },
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly",
        windowDurationMins: 10080,
        usedPercent: 45,
        resetsAt: "2026-12-21T22:00:00.000Z",
      },
    ],
  });
  await using _viewport = await usageWindow();
  using _environment = installFakeEnvironment([paused], {
    acceptCommands: true,
    capabilities: { runScopedModel: true },
    settings: {
      defaultThreadEnvMode: "local",
      providerInstances: { [alternate]: { driver: "claudeAgent", enabled: true } },
    },
    providers: [
      {
        ...claude,
        displayName: "Claude Work",
        auth: { status: "authenticated", type: "team" },
        usageLimits: allowance(100),
      },
      {
        ...claude,
        instanceId: alternate,
        displayName: "Claude Main",
        auth: { status: "authenticated", type: "max" },
        usageLimits: allowance(32),
      },
      {
        ...CODEX_PROVIDER,
        displayName: "Codex Main",
        auth: { status: "authenticated", type: "plus" },
      },
      {
        ...CODEX_PROVIDER,
        driver: "opencode",
        instanceId: "opencode",
        displayName: "API account",
        auth: { status: "authenticated", type: "apiKey" },
      },
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/" + ENVIRONMENT_ID + "/" + source.id] }),
  );
  await router.load();
  using _location = { [Symbol.dispose]: startMainAppLocationTracking(router) };
  // AppRoot owns the router for navigating between the conversation and Usage.
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const sent = () => dispatchedCommands().filter((c) => c.type === "message.dispatch");
  await page
    .getByRole("navigation", { name: "Threads" })
    .getByRole("button", { name: /^Account usage/ })
    .click();
  await page.getByRole("button", { name: "View full usage" }).click();
  const app = page.getByRole("dialog", { name: "Settings", exact: true });
  const tab = (name: string) => app.getByRole("tab", { name, exact: true });
  await expect.element(tab("Accounts")).toHaveAttribute("aria-selected", "true");
  await expect.element(app.getByText("Claude Main", { exact: true }).first()).toBeVisible();
  // Healthy agents are not polled, so readings stay old unless opening the page asks for new ones.
  await vi.waitFor(() =>
    expect(providerReads).toContainEqual(
      expect.objectContaining({ limitsOnly: true, fresh: false }),
    ),
  );
  await tab("Accounts").click();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(tab("Models")).toHaveFocus();
  await expect.element(app.getByRole("heading", { name: "Models", exact: true })).toBeVisible();
  await tab("Limits").click();
  await app.getByRole("button", { name: "All accounts", exact: true }).click();
  await expect.element(app.getByRole("button", { name: /^Claude Main: 68% left/ })).toBeVisible();
  await expect.element(app.getByRole("button", { name: "Refresh limits" })).toBeVisible();
  await app.getByRole("button", { name: "This account", exact: true }).click();
  const threshold = app.getByRole("switch").first();
  await expect.element(threshold).not.toBeChecked();
  await threshold.click();
  await expect.element(threshold).toBeChecked();
  await tab("Context & cost").click();
  await expect.element(app.getByRole("heading", { name: "Context and cost" })).toBeVisible();
  await tab("Limits").click();
  await expect.element(threshold).toBeChecked();
  await threshold.click();
  await tab("Stopped run").click();
  const resume = app.getByRole("button", { name: "Resume on Claude Main" });
  await expect.element(resume).toBeEnabled();
  const scope = app.getByRole("radiogroup", { name: "Apply this choice to" });
  const once = scope.getByRole("radio", { name: /This run only/ });
  const chat = scope.getByRole("radio", { name: /This chat/ });
  await expect.element(once).toBeChecked();
  await scope.getByText("This chat", { exact: true }).click();
  await expect.element(chat).toBeChecked();
  await scope.getByText("This run only", { exact: true }).click();
  await expect.element(once).toBeChecked();
  expect(sent()).toEqual([]);
  await resume.click();
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]).toMatchObject({
    threadId: source.id,
    manualContinuationOfRunId: stopped.id,
    modelSelection: { instanceId: alternate },
    preserveThreadModel: true,
  });
  await expect.element(app).not.toBeInTheDocument();
});

it("keeps All accounts and its machine filter while this machine asks about usage", async () => {
  const source = threadWithHistory("usage-question", 1);
  using _usage = answerUsageSummary();
  using _reads = answerRpc(WS_METHODS.serverRefreshProviders, () =>
    Effect.succeed({ providers: [] }),
  );
  await using _viewport = await usageWindow();
  using _environment = installFakeEnvironment([source], {
    providers: [{ ...CLAUDE_PROVIDER, instanceId: ASKING }],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/" + ENVIRONMENT_ID + "/" + source.id] }),
  );
  await router.load();
  using _location = { [Symbol.dispose]: startMainAppLocationTracking(router) };
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await router.navigate(usageLimitsLink(ENVIRONMENT_ID, null));

  const question = page.getByRole("heading", { name: "Show agent usage?" });
  const all = page.getByRole("button", { name: "All accounts", exact: true });
  const none = page.getByText("Select an environment to see limits.");
  await expect.element(question).toBeVisible();
  await all.click();
  await expect.element(all).toHaveFocus();
  await page
    .getByRole("navigation", { name: "Usage breadcrumb" })
    .getByRole("button", { name: "Render scenarios" })
    .click();
  await page.getByRole("menuitemcheckbox", { name: "Render scenarios" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(none).toBeVisible();

  await page.getByRole("button", { name: "This account", exact: true }).click();
  await expect.element(question).toBeVisible();
  await all.click();
  await expect.element(none).toBeVisible();
  await page.getByRole("button", { name: "Detailed usage report" }).click();
  await expect.element(page.getByText("Select an environment to see usage.")).toBeVisible();
  await page.getByRole("button", { name: "Back to usage" }).click();
  await expect.element(none).toBeVisible();
});
