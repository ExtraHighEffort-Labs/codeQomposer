import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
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

/** One server for both load-failure tests, since the shell it reports is cached between tests. */
const failureFixtures = () => [
  threadWithHistory("thread-known", 1),
  threadWithHistory("thread-broken", 1),
  // The shell leaves an older settled conversation out; only a link reaches it.
  { ...threadWithHistory("thread-old", 1), olderSettled: true as const },
];

/** Clicks the visible button with exactly this text; role queries do not reach the route pane here. */
function clickButton(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!button) throw new Error(`No button "${text}"`);
  button.click();
}

async function openLink(path: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  return render(<AppRoot router={router} />, { router: false });
}

it("explains a link to a server this app has not added, and where to add it", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("thread-known", 1)]);
  await using _app = await openLink("/environment-elsewhere/thread-remote");
  await expect
    .element(page.getByRole("heading", { name: "This link is for a server you have not added" }))
    .toBeVisible();
  await expect.element(page.getByRole("link", { name: "Open Connections" })).toBeVisible();
  await expect.element(page.getByRole("link", { name: "Go to conversations" })).toBeVisible();
});

it("says a linked conversation could not be loaded and loads it again on request", async () => {
  // The link names a conversation the shell does not list, and reading it fails.
  const failing = new Set(["thread-linked"]);
  const fixtures = failureFixtures();
  using _environment = installFakeEnvironment(fixtures, { failingThreadIds: failing });
  await using _app = await openLink(`/${ENVIRONMENT_ID}/thread-linked`);
  const notice = () => document.querySelector<HTMLElement>(".mh-route-notice");
  await vi.waitFor(
    () =>
      expect(notice()?.querySelector("h1")?.textContent).toBe(
        "This conversation could not be loaded",
      ),
    // The client tries the socket, then HTTP, before it reports a failure.
    { timeout: 10_000 },
  );
  // The server can read it again: Try again opens it without leaving the link.
  fixtures.push(threadWithHistory("thread-linked", 1));
  failing.delete("thread-linked");
  clickButton("Try again");
  await expect.element(page.getByText("Answer 0 for thread-linked.")).toBeVisible();
  expect(notice()).toBeNull();
});

it("says a listed conversation's messages could not be loaded, not that they are loading", async () => {
  const failing = new Set(["thread-broken"]);
  using _environment = installFakeEnvironment(failureFixtures(), { failingThreadIds: failing });
  await using _app = await openLink(`/${ENVIRONMENT_ID}/thread-broken`);
  await vi.waitFor(
    () => expect(document.body.innerText).toContain("Messages could not be loaded."),
    { timeout: 10_000 },
  );
  failing.delete("thread-broken");
  clickButton("Try again");
  await expect.element(page.getByText("Answer 0 for thread-broken.")).toBeVisible();
});

it("says a linked conversation is gone instead of showing an empty pane", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("thread-known", 1)], {
    missingThreadIds: ["thread-deleted"],
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/thread-deleted`] }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  // The socket open fails, then HTTP says the thread is not found, as with a real server.
  const notice = () => document.querySelector<HTMLElement>(".mh-route-notice");
  await vi.waitFor(
    () =>
      expect(notice()?.querySelector("h1")?.textContent).toBe(
        "This conversation is no longer available",
      ),
    // The client retries the socket once before asking HTTP, which takes a few seconds.
    { timeout: 10_000 },
  );
  expect(notice()?.textContent).toContain("Render scenarios has no conversation at this link.");
  const home = [...notice()!.querySelectorAll("a")].find(
    (link) => link.textContent === "Go to conversations",
  );
  home!.click();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  await vi.waitFor(() => expect(notice()).toBeNull());
});
