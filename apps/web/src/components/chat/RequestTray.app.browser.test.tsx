import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  NodeId,
  PlanId,
  ProviderDriverKind,
  ProviderSessionId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  assistantItem,
  runningRun,
  userItem,
  threadWithQuestion,
  rejectPendingCommand,
  type FakeThread,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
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

async function wideWindow(): Promise<AsyncDisposable> {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1512, 880);
  return {
    async [Symbol.asyncDispose]() {
      removeLocalStorageItem("chat_thread_sidebar_open");
      await page.viewport(previous.width, previous.height);
    },
  };
}

async function openRequests(name: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${name}`] }));
  await router.load();
  // AppRoot supplies the full application router.
  return render(<AppRoot router={router} />, { router: false });
}

const archive = "Where should archived projects live?";
const invite = "Which role should new members have?";

// The app retains its first socket shell snapshot across mounts in this file.
function fixtures(): FakeThread[] {
  return [
    liveThread(),
    { ...threadWithQuestion("archive", archive), shellRequest: true },
    { ...threadWithQuestion("invite", invite), shellRequest: true },
    layoutQuestions(),
    layoutQuestions("stopped"),
    { ...threadWithQuestion("later", "Continue working?"), shellRequest: true },
  ];
}

function liveThread(): FakeThread {
  const id = ThreadId.make("switcher");
  const run = runningRun(id, "active", 1, "start");
  const queued = runningRun(id, "follow-up", 2, "hint");
  const hint = userItem(id, queued.id, "hint", 5, "Add a shortcut hint next to Search");
  const message = assistantItem(
    id,
    run.id,
    "update",
    1,
    "The switcher is in place. I’m checking keyboard navigation and search speed in parallel.",
  );
  const { startedAt, updatedAt, completedAt } = message;
  const work = {
    threadId: id,
    runId: run.id,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    title: null,
    startedAt,
    updatedAt,
  };
  return {
    id,
    title: "Quick switcher",
    runs: [run, { ...queued, status: "queued", startedAt: null }],
    subagents: ["Keyboard navigation", "Search index"].map((title) => ({
      id: NodeId.make(title.replaceAll(" ", "-")),
      threadId: id,
      runId: run.id,
      parentNodeId: NodeId.make("root"),
      origin: "app_owned",
      createdBy: "agent",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: run.providerInstanceId,
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: null,
      prompt: title,
      title,
      model: "gpt-5.4",
      status: "running",
      result: null,
      startedAt,
      completedAt: null,
      updatedAt,
    })),
    messages: [
      {
        id: hint.messageId,
        threadId: id,
        runId: queued.id,
        nodeId: null,
        role: "user",
        text: hint.text,
        attachments: [],
        streaming: false,
        createdAt: updatedAt,
        updatedAt,
        createdBy: "user",
        creationSource: "web",
      },
    ],
    items: [
      userItem(
        id,
        run.id,
        "start",
        0,
        "Add a quick switcher for projects, files and recent threads.",
      ),
      message,
      {
        ...work,
        id: TurnItemId.make("steps"),
        ordinal: 2,
        status: "completed",
        completedAt,
        type: "todo_list",
        planId: PlanId.make("steps"),
        steps: [
          { id: "start", text: "Map the existing shortcuts", status: "completed" },
          { id: "dialog", text: "Build the search dialog", status: "completed" },
          { id: "keys", text: "Connect keyboard navigation", status: "running" },
          { id: "check", text: "Check search performance", status: "pending" },
          { id: "review", text: "Review the changes", status: "pending" },
        ],
      },
      {
        ...work,
        id: TurnItemId.make("types"),
        ordinal: 3,
        status: "completed",
        completedAt,
        type: "command_execution",
        input: "pnpm typecheck",
        exitCode: 0,
        output: "No type errors",
      },
      {
        ...work,
        id: TurnItemId.make("keys"),
        ordinal: 4,
        status: "running",
        completedAt: null,
        type: "command_execution",
        input: "pnpm test switcher --focus",
      },
      { ...hint, inputIntent: "queued_turn", status: "pending", completedAt: null },
    ],
  };
}

it("opens the capped worker dock and restores focus before opening requests or narrowing the window", async () => {
  await using _viewport = await wideWindow();
  using _environment = installFakeEnvironment(fixtures(), { acceptCommands: true });
  await using _app = await openRequests("switcher");
  const details = page.getByRole("button", { name: "View all", exact: true });
  const tray = page.getByRole("dialog", { name: "Agents" });
  const requests = page.getByRole("complementary", { name: "Requests in chat" });
  await userEvent.click(page.getByRole("button", { name: "Live details" }));
  await expect.element(details).toBeVisible();
  const log = page.getByRole("group", { name: "Run details" }).last();
  await expect.element(log).toBeVisible();
  const dock = document.querySelector('[data-live-dock] [data-agent-runs="dock"]');
  expect(dock?.querySelectorAll("[data-run-row]")).toHaveLength(2);
  expect(dock?.textContent).toContain("Keyboard navigation");
  await log.getByRole("button", { name: /Checks/ }).click();
  await expect
    .element(log.getByRole("button", { name: /Checks/ }))
    .toHaveAttribute("aria-pressed", "true");
  await log.getByRole("button", { name: /^Activity · \d+/ }).click();
  await details.click();
  await expect.element(tray.getByText("Connect keyboard navigation")).toBeVisible();
  await expect.element(tray).toBeInViewport();
  await expect
    .element(tray.getByRole("button", { name: /Settle|Archive/ }))
    .not.toBeInTheDocument();
  await tray.getByRole("button", { name: /Quick switcher/ }).click();
  const activity = page.getByRole("dialog", { name: "Agent activity" });
  await expect.element(activity.getByRole("heading", { name: "Agent activity" })).toBeVisible();
  await activity.getByRole("button", { name: "All agents" }).first().click();
  await expect.element(tray.getByRole("button", { name: /Quick switcher/ })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(details).toHaveFocus();
  const inbox = page.getByRole("button", { name: "Requests in chat" });
  await inbox.click();
  await expect.element(requests).toBeVisible();
  await expect.element(inbox).toHaveAttribute("aria-expanded", "true");
  await expect.element(tray).not.toBeInTheDocument();
  await expect.element(details).toBeVisible();
  await requests.getByRole("button", { name: "Hide requests" }).click();
  await expect.element(details).toBeVisible();
  const queue = page.getByRole("button", { name: "1 queued", exact: true });
  await expect.element(queue).toHaveAttribute("aria-expanded", "true");
  await queue.click();
  await expect.element(queue).toHaveAttribute("aria-expanded", "false");
  await queue.click();
  await expect.element(queue).toHaveAttribute("aria-expanded", "true");
  await page.viewport(390, 844);
  await details.click();
  await expect.element(tray).toBeVisible();
  await vi.waitFor(() => {
    const drawer = tray.element().getBoundingClientRect();
    expect(drawer.left).toBeGreaterThanOrEqual(0);
    expect(drawer.right).toBeLessThanOrEqual(window.innerWidth);
  });
  await userEvent.keyboard("{Escape}");
  await expect.element(details).toHaveFocus();
});

it("navigates between waiting chats, returns focus on dismissal and hands compact requests to Inbox", async () => {
  await using _viewport = await wideWindow();
  using _environment = installFakeEnvironment(fixtures(), { acceptCommands: true });
  await using _app = await openRequests("archive");
  const tray = page.getByRole("complementary", { name: "Requests in chat" });
  const trigger = page.getByRole("button", { name: "Requests in chat" });
  const dialog = page.getByRole("dialog", { name: "Requests", exact: true });
  const agents = page.getByRole("button", { name: "More actions", exact: true });
  await expect.element(agents).toBeVisible();
  await expect
    .element(tray.getByRole("button", { name: /Thread archive/ }))
    .toHaveAttribute("aria-current", "true");
  await tray.getByRole("button", { name: "Hide requests" }).click();
  await expect.element(trigger).toHaveFocus();
  await expect.element(agents).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(tray).toBeVisible();
  await tray.getByRole("button", { name: /Thread invite/ }).click();
  await expect.element(page.getByText(invite, { exact: true })).toBeVisible();
  await expect
    .element(tray.getByRole("button", { name: /Thread invite/ }))
    .toHaveAttribute("aria-current", "true");

  await page.viewport(390, 844);
  await expect.element(tray).not.toBeInTheDocument();
  const panels = page.getByRole("button", { name: "Workspace panel", exact: true });
  await panels.click();
  await expect.element(page.getByRole("button", { name: "Toggle right panel" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(panels).toHaveFocus();
  await trigger.click();
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
  await trigger.click();
  await dialog.getByRole("button", { name: /Thread archive/ }).click();
  await expect.element(page.getByText(archive, { exact: true })).toBeVisible();
  await expect.element(dialog).not.toBeInTheDocument();

  await trigger.click();
  await dialog.getByRole("button", { name: "Open Inbox" }).click();
  const inbox = page.getByRole("dialog", { name: "Inbox", exact: true });
  await expect.element(inbox).toBeVisible();
  await vi.waitFor(() => expect(inbox.element().contains(document.activeElement)).toBe(true));
  await userEvent.keyboard("{Escape}");
  await expect.element(inbox).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
  expect(
    dispatchedCommands().filter((command) => command.type === "runtime-request.respond"),
  ).toEqual([]);
});

function layoutQuestions(name = "layout"): FakeThread {
  const thread = threadWithQuestion(name, "Where should the archive go?");
  return {
    ...thread,
    shellRequest: true,
    runtimeRequests: (thread.runtimeRequests ?? []).map((request) => ({
      ...request,
      responseCapability:
        name === "stopped"
          ? { type: "not_resumable", reason: "Provider exited" }
          : { type: "live", providerSessionId: ProviderSessionId.make(name) },
    })),
    items: thread.items.map((item) => {
      if (item.type !== "user_input_request") return item;
      const { responseMode: _mode, ...rest } = item;
      return {
        ...rest,
        questions: [
          {
            ...item.questions[0]!,
            header: "Layout",
            options: [
              { label: "Projects tab", value: "tab", description: "Alongside Active" },
              { label: "Sidebar drawer", value: " drawer ", description: "Under Projects" },
            ],
          },
          {
            id: "note",
            header: "Notes",
            question: "Anything else to keep?",
            required: true,
            options: [],
          },
        ],
      };
    }),
  };
}

it("keeps chat and question drafts separate, reviews edited answers, and retries only the failed request", async () => {
  await using _viewport = await wideWindow();
  let hold = true;
  using _environment = installFakeEnvironment(fixtures(), {
    acceptCommands: true,
    holdCommand: (cmd) => hold && cmd.type === "runtime-request.respond",
  });
  await using _app = await openRequests("layout");
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  const responses = () =>
    dispatchedCommands().filter((cmd) => cmd.type === "runtime-request.respond");
  const editor = page.getByTestId("composer-editor");
  const expand = button(/Expand request/);
  await button("Chat instead").click();
  await editor.click();
  await userEvent.keyboard("Follow up later");
  await expand.click();
  await expect.element(editor).not.toBeVisible();
  await button("Question 2, Notes").click();
  await editor.click();
  await userEvent.keyboard("Keep the filters");
  await button("Review answers").click();
  await expect.element(button("Next")).toBeDisabled();
  await button(/^Projects tab/).click();
  await button("Next").click();
  await expect.element(editor).toHaveTextContent("Keep the filters");
  await button("Collapse request").click();
  await expect.element(editor).toHaveTextContent("Follow up later");
  await expand.click();
  await expect.element(editor).toHaveTextContent("Keep the filters");
  await button("Review answers").click();
  await expect.element(page.getByText("Keep the filters", { exact: true }).first()).toBeVisible();
  await button("Edit Layout").click();
  await button(/^Sidebar drawer/).click();
  await button("Next").click();
  await button("Review answers").click();
  const review = page.getByRole("heading", { name: "Review your answers" });
  await review.click();
  await userEvent.keyboard("x");
  await expect.element(page.getByText("Keep the filters", { exact: true }).first()).toBeVisible();
  expect(responses()).toEqual([]);
  const send = button("Send answers");
  await send.click();
  const expected = {
    threadId: "layout",
    requestId: "layout-request",
    answers: { choice: " drawer ", note: "Keep the filters" },
  };
  await vi.waitFor(() => expect(responses()).toMatchObject([expected]));
  await expect.element(button("Sending…")).toBeDisabled();
  hold = false;
  await rejectPendingCommand("The connection changed.");
  await expect.element(send).toBeEnabled();
  await expect.element(page.getByRole("heading", { name: /^Handled/ })).not.toBeInTheDocument();
  await expect.element(page.getByText("Sidebar drawer", { exact: true })).toBeVisible();
  await send.click();
  await vi.waitFor(() => expect(responses()).toMatchObject([expected, expected]));
  await expect.element(page.getByRole("heading", { name: /^Handled\s*1$/ })).toBeVisible();
});

it("keeps a stopped provider's pending question readable without suggesting an answer is sending", async () => {
  await using _viewport = await wideWindow();
  using _environment = installFakeEnvironment(fixtures(), { acceptCommands: true });
  await using _app = await openRequests("stopped");
  await expect.element(page.getByRole("button", { name: /^Projects tab/ })).toBeDisabled();
  expect(page.getByRole("button", { name: "Sending…" }).query()).toBeNull();
  await expect
    .element(page.getByText("Provider process is gone. Interrupt or restart the run to respond."))
    .toBeVisible();
  await page.getByRole("button", { name: "Question 2, Notes" }).click();
  await expect.element(page.getByText("Anything else to keep?", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Review answers" })).toBeDisabled();
  expect(dispatchedCommands().some((cmd) => cmd.type === "runtime-request.respond")).toBe(false);
});

it("allows dismissal for an async question without starting a new turn or sending the draft", async () => {
  await using _viewport = await wideWindow();
  using _environment = installFakeEnvironment(fixtures(), { acceptCommands: true });
  await using _app = await openRequests("later");
  await expect.element(page.getByRole("button", { name: "Start new turn" })).toBeDisabled();
  await page.getByRole("button", { name: "Dismiss question without answering" }).click();
  await vi.waitFor(() =>
    expect(
      dispatchedCommands().filter((cmd) => cmd.type === "thread.user-input.dismiss"),
    ).toMatchObject([{ threadId: "later", requestId: "later-request" }]),
  );
  expect(
    dispatchedCommands().some(
      (cmd) => cmd.type === "runtime-request.respond" || cmd.type === "message.dispatch",
    ),
  ).toBe(false);
});
