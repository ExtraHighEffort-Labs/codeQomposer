import "~/index.css";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createMemoryHistory } from "@tanstack/react-router";
import { type AuthEnvironmentScope, ProjectId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { AppRoot } from "~/AppRoot";
import { useComposerDraftStore } from "~/composerDraftStore";
import { THREAD_SIDEBAR_WIDTH_STORAGE_KEY } from "@t3tools/client-runtime/state/thread-sidebar-width";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  threadWithQuestion,
  type FakeDriver,
  type FakeThread,
} from "./fakeEnvironment";
import { render } from "./render";

vi.mock("@test/connection-driver", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("./fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const NORTHWIND_ID = ProjectId.make("northwind");
const comparisonThreads = ["layout-variant", "header-variant"] as const;

async function openApp(
  initial: number | { width: number; threadId: ThreadId },
  acceptCommands = false,
  http?: (url: URL) => Response | undefined,
  receipts: FakeThread = threadWithHistory("receipts", 2),
  retired: FakeThread = threadWithHistory("retired", 1),
  others: ReadonlyArray<FakeThread> = [],
  settings: Record<string, unknown> = {},
  agentRoles = false,
  scopes?: ReadonlyArray<AuthEnvironmentScope>,
  capabilities: Record<string, boolean> = {},
) {
  const { width, threadId } =
    typeof initial === "number" ? { width: initial, threadId: "home" } : initial;
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, 800);
  // The app keeps the environment shell across routes in this browser session.
  const environment = installFakeEnvironment(
    [
      threadWithHistory("home", 1),
      receipts,
      ...comparisonThreads.map((name) => threadWithHistory(name, 1)),
      {
        ...threadWithQuestion("billing", "Which invoices should be included?"),
        shellRequest: true,
      },
      { ...retired, archived: true },
      { ...threadWithHistory("older", 1), archived: true },
      ...others,
    ],
    {
      capabilities: {
        conditionalFileWrite: true,
        requiredWorktreeBootstrap: true,
        modelComparison: true,
        serverBrowser: true,
        projectShortcutOverrides: true,
        planProposals: true,
        plannedConnectorPolicy: true,
        previewVersionKeep: true,
        swarmClose: true,
        featureSettings: true,
        agentRoles,
        ...((settings as { features?: { studioRoom?: boolean } }).features?.studioRoom && {
          studioRoom: true,
          studioCollaboration: true,
          projectSettingsOverrides: true,
        }),
        ...capabilities,
      },
      settings: { defaultThreadEnvMode: "local", ...settings },
      extraProjects: [{ id: NORTHWIND_ID, title: "Northwind" }],
      acceptCommands,
      threadFind: true,
      ...(http && { http }),
      ...(scopes && { scopes }),
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    projectFoldersEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  const screen = await render(<AppRoot router={router} />, { router: false });
  return {
    router,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      const home = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
      useRightPanelStore.getState().removeThread(home);
      useComposerDraftStore.getState().clearComposerContent(home);
      environment[Symbol.dispose]();
      appAtomRegistry.reset();
      removeLocalStorageItem("chat_thread_sidebar_open");
      removeLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY);
      await page.viewport(previous.width, previous.height);
    },
  };
}

const list = () => page.getByRole("navigation", { name: "Threads", exact: true });

export { NORTHWIND_ID, comparisonThreads, list, openApp };
