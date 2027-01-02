import "~/index.css";

import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  TurnItemId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { inbox as contextualInbox } from "./conversationNavigatorState";
import { page, userEvent } from "vite-plus/test/browser";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  emitThreadEvent,
  emitThreadShell,
  installFakeEnvironment,
  threadWithHistory,
  threadWithQuestion,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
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

async function openApp(path: string) {
  removeLocalStorageItem("chat_thread_sidebar_open");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  return render(<AppRoot router={router} />, { router: false });
}

const QUESTION = "Which branch should the fix go on?";
function approval(name: string): FakeThread {
  const thread = threadWithQuestion(name, "scope");
  return {
    ...thread,
    shellRequest: true,
    runtimeRequests: (thread.runtimeRequests ?? []).map((request) => ({
      ...request,
      kind: "command",
      responseCapability: { type: "live", providerSessionId: ProviderSessionId.make(name) },
    })),
    items: thread.items.map((item) =>
      item.type !== "user_input_request"
        ? item
        : {
            ...item,
            type: "approval_request",
            requestKind: "command",
            prompt: "pnpm test " + name,
          },
    ),
  };
}

function commandApproval(name: string): FakeThread {
  const thread = approval(name);
  const request = thread.items.find((item) => item.type === "approval_request");
  if (!request) throw new Error("Expected an approval");
  const nativeItemRef = {
    driver: ProviderDriverKind.make("codex"),
    nativeId: name + "-tool",
    strength: "strong" as const,
  };
  return {
    ...thread,
    items: [
      ...thread.items.filter((item) => item !== request),
      {
        ...request,
        id: TurnItemId.make(name + "-command"),
        nodeId: NodeId.make(name + "-shell-node"),
        type: "command_execution",
        status: "running",
        input: "pnpm test " + name,
        nativeItemRef,
      },
      {
        ...request,
        ordinal: request.ordinal + 1,
        nativeItemRef,
        prompt: "Check that the latest changes still work.",
      },
    ],
  };
}

function failed(name: string, setup: boolean): FakeThread {
  const thread = threadWithHistory(name, 1);
  return {
    ...thread,
    runs: thread.runs.map((run) => ({
      ...run,
      status: "failed",
      completedAt: DateTime.makeUnsafe("2026-03-17T19:16:00.000Z"),
      ...(setup ? { workspacePreparation: { type: "worktree", baseRef: "main" } } : {}),
    })),
    items: thread.items.map((item) =>
      item.type !== "assistant_message"
        ? item
        : {
            ...item,
            type: "error",
            status: "failed",
            title: "Failed",
            failure: {
              class: "validation_error",
              message: "Unable to continue",
              retryable: false,
              code: setup ? ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE : null,
            },
          },
    ),
  };
}

function headline(): FakeThread {
  const base = threadWithQuestion("headline", "What should the headline be?");
  return {
    ...base,
    shellRequest: true,
    items: base.items.map((item) =>
      item.type !== "user_input_request"
        ? item
        : {
            ...item,
            questions: item.questions.map((q) => ({ ...q, allowCustomAnswer: true, options: [] })),
          },
    ),
  };
}

// A single shell subscription serves the decisions, filters, and recovery scenarios.
function installInbox() {
  const studio = { id: ProjectId.make("clay"), title: "Clay Studio" };
  const warned = commandApproval("warned");
  const request = commandApproval("build");
  const threads: FakeThread[] = [
    approval("first"),
    approval("second"),
    { ...threadWithQuestion("asks", QUESTION), shellRequest: true },
    commandApproval("safe"),
    {
      ...warned,
      items: warned.items.map((item) =>
        item.type !== "approval_request"
          ? item
          : {
              ...item,
              options: [
                { decision: "accept", label: "Approve", warning: "Check the target first" },
              ],
            },
      ),
    },

    {
      ...request,
      runtimeRequests:
        request.runtimeRequests?.map((runtime) => ({
          ...runtime,
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("build"),
            supportsFeedback: true,
          },
        })) ?? [],
    },

    headline(),
    { ...failed("setup", true), projectId: studio.id },
    failed("ordinary", false),
    threadWithHistory("home", 1),
  ];
  return installFakeEnvironment(
    threads.map((thread, index) => ({
      ...thread,
      ...(thread.runtimeRequests
        ? {
            runtimeRequests: thread.runtimeRequests.map((request) => ({
              ...request,
              createdAt: DateTime.add(request.createdAt, { minutes: threads.length - index }),
            })),
          }
        : {}),
    })),
    { acceptCommands: true, extraProjects: [studio], threadFind: true },
  );
}
const asks = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("asks"));

const panelOf = () => useRightPanelStore.getState().byThreadKey[scopedThreadKey(asks)];

/** The question is on screen and nothing covers it: the topmost element at its centre is its own. */
function questionOnTop(): boolean {
  return [...document.querySelectorAll<HTMLElement>("body *")].some((question) => {
    if (
      question.childElementCount !== 0 ||
      question.textContent !== QUESTION ||
      question.closest(".cq-conversations")
    )
      return false;
    question.scrollIntoView({ block: "center", inline: "center" });
    const box = question.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && (question === hit || question.contains(hit));
  });
}

async function viewport(width: number, height: number): Promise<AsyncDisposable> {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

const sidebar = () => page.getByRole("navigation", { name: "Threads", exact: true });
const toggle = () => page.getByRole("button", { name: "Toggle main sidebar", exact: true });

/** Narrows the list from its display menu, whose live filters end with their count. */
async function showOnly(filter: "Needs you" | "Working") {
  await sidebar().getByRole("button", { name: "Display and sorting" }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${filter}`) }).click();
}

async function openInbox() {
  const trigger = toggle();
  await expect.element(trigger).toBeVisible();
  contextualInbox.openWithPayload(trigger.element() as HTMLButtonElement);
}

async function expectAttentionCounts(decisions: number) {
  const description = `Needs you: ${decisions} items`;
  // A narrower window starts with the sidebar away.
  if (window.innerWidth >= 1280)
    await expect
      .element(sidebar().getByRole("button", { name: "Needs you", exact: true }))
      .toHaveAttribute("aria-description", description);
  await using _phone = await viewport(390, 844);
  await expect
    .element(page.getByRole("button", { name: "Open projects", exact: true }))
    .toHaveAttribute("aria-description", description);
}

it("keeps Home, the sidebar and the phone menu button in sync when one of two inline approvals is snoozed", async () => {
  await using _viewport = await viewport(1280, 800);
  // Other cases reuse the environment ID with a different set of pending requests.
  using _registry = { [Symbol.dispose]: () => appAtomRegistry.reset() };
  const parent = threadWithHistory("home", 1);
  using _environment = installFakeEnvironment(
    [
      parent,
      { ...approval("alpha"), sideChatOf: parent.id },
      { ...approval("beta"), sideChatOf: parent.id },
      approval("other"),
      failed("ordinary", false),
    ],
    { settings: { defaultThreadEnvMode: "local" }, acceptCommands: true },
  );
  using _reminders = { [Symbol.dispose]: () => removeLocalStorageItem("cq:inbox:reminders:v1") };
  await using _app = await openApp(`/${ENVIRONMENT_ID}/home`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await sidebar()
    .getByRole("button", { name: /\bHome$/ })
    .click();
  await expect.element(page.getByRole("link", { name: "3 need you" })).toBeVisible();
  await expectAttentionCounts(3);
  await openInbox();
  const dialog = page.getByRole("dialog", { name: "Inbox" });
  await dialog.getByRole("button", { name: /Thread alpha/ }).click();
  await dialog.getByRole("button", { name: "Snooze request" }).click();
  await page.getByRole("menuitem", { name: /In 15 minutes/ }).click();
  await expect.element(dialog.getByRole("button", { name: /Thread beta/ })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(page.getByRole("link", { name: "2 need you" })).toBeVisible();
  await expectAttentionCounts(2);
});

it("shows the question in the conversation when that thread's diff panel was maximized", async () => {
  await using _viewport = await viewport(1280, 800);
  using _environment = installInbox();
  useRightPanelStore.getState().open(asks, "diff");
  useRightPanelStore.getState().setMaximized(asks, true);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/home`);
  await expect.element(toggle()).toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await showOnly("Working");
  // The filter in force shows below the heading, and clears from there.
  await sidebar()
    .getByRole("button", { name: /^Working/ })
    .click();
  await page
    .getByRole("navigation", { name: "Threads", exact: true })
    .getByRole("button", { name: /^Show \d+ more$/ })
    .click();
  const inline = page.getByRole("button", { name: "Needs you · Thread asks", exact: true });
  await expect.element(inline).toBeVisible();
  await inline.click();
  await expect.element(inline).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText(QUESTION, { exact: true })).toBeVisible();
  expect(panelOf()?.changes?.docked).toBe(false);
  inline.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(inline).toHaveAttribute("aria-expanded", "false");
  await showOnly("Needs you");
  await page
    .getByRole("button", { name: /Thread asks/ })
    .first()
    .click();
  await vi.waitFor(() => expect(questionOnTop()).toBe(true));
  expect(panelOf()?.changes?.docked).toBe(true);
});

it("closes the panel sheet over the conversation in a narrow window", async () => {
  await using _viewport = await viewport(900, 800);
  using _environment = installInbox();
  useRightPanelStore.getState().open(asks, "diff");
  await using _app = await openApp(`/${ENVIRONMENT_ID}/home`);
  await expectAttentionCounts(7);
  // Beside the open list the panel no longer fits next to the chat, so it becomes a sheet.
  await toggle().click();
  await openInbox();
  const dialog = page.getByRole("dialog", { name: "Inbox" });
  const search = dialog.getByRole("textbox", { name: "Search inbox" });
  await userEvent.keyboard("/");
  await expect.element(search).toHaveFocus();
  await search.fill("asks");
  await dialog.getByRole("button", { name: /Thread asks/ }).click();
  await expect.element(dialog.getByText(QUESTION, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Answer in chat" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByText(QUESTION, { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(questionOnTop()).toBe(true));
  expect(panelOf()?.isOpen).toBe(false);
  await page.getByRole("button", { name: "Back to inbox" }).click();
  await expect.element(search).toHaveValue("asks");
  await expect.element(dialog.getByText(QUESTION, { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: /Thread second/ })).toBeVisible();
  await dialog.getByRole("button", { name: /Thread asks/ }).click();
  await page.viewport(390, 844);
  const back = dialog.getByRole("button", { name: "Back to inbox" });
  await expect.element(back).toBeVisible();
  await back.click();
  const row = dialog.getByRole("button", { name: /Thread asks/ });
  await expect.element(row).toHaveFocus();
  await row.click();
  await expect.element(dialog.getByText(QUESTION, { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(row).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
});

it("routes a decision only to the selected request and keeps a sent request disabled across switches", async () => {
  await using _viewport = await viewport(900, 800);
  using _environment = installInbox();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/home`);
  await openInbox();
  const dialog = page.getByRole("dialog", { name: "Inbox" });
  const choose = (name: string) =>
    dialog.getByRole("button", { name: new RegExp("Thread " + name) }).click();
  const decisions = () =>
    dispatchedCommands().filter((command) => command.type === "runtime-request.respond");
  await choose("first");
  await expect.element(dialog.getByText("pnpm test first", { exact: true })).toBeVisible();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(dialog.getByText("pnpm test second", { exact: true })).toBeVisible();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(dialog.getByText("pnpm test first", { exact: true })).toBeVisible();
  await choose("second");
  await expect.element(dialog.getByText("pnpm test second", { exact: true })).toBeVisible();
  expect(decisions()).toEqual([]);
  const accept = dialog.getByRole("button", { name: "Allow once", exact: true });
  await accept.click();
  await vi.waitFor(() =>
    expect(decisions()).toMatchObject([
      { threadId: "second", requestId: "second-request", decision: "accept" },
    ]),
  );
  await choose("first");
  await expect.element(accept).toBeEnabled();
  await choose("second");
  await expect.element(accept).toBeDisabled();
  expect(decisions()).toHaveLength(1);

  await choose("asks");
  const send = dialog.getByRole("button", { name: "Send answer" });
  const choice = dialog.getByRole("radio", { name: /Continue/ });
  await expect.element(dialog.getByText(QUESTION, { exact: true })).toBeVisible();
  await expect.element(choice).toBeVisible();
  await expect.element(send).toBeDisabled();
  await choice.click();
  await dialog.getByRole("button", { name: "Snooze request" }).click();
  await page.getByRole("menuitem", { name: /In 15 minutes/ }).click();
  await expect.element(dialog.getByRole("button", { name: /Thread asks/ })).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: /Snoozed 1/ }).click();
  const snoozed = page.getByRole("dialog", { name: "Snoozed" });
  await expect.element(snoozed.getByRole("radio", { name: /Continue/ })).toBeDisabled();
  await snoozed.getByRole("button", { name: "Return to Inbox" }).click();
  await expect.element(choice).toBeChecked();
  await dialog.getByRole("button", { name: "Previous item" }).click();
  await expect.element(accept).toBeDisabled();
  await dialog.getByRole("button", { name: "Next item" }).click();
  await expect.element(choice).toBeChecked();
  expect(decisions()).toHaveLength(1);
  await expect.element(send).toBeEnabled();
  await send.click();
  await expect.element(dialog.getByText("Answer sent", { exact: true })).toBeVisible();
  await vi.waitFor(() =>
    expect(decisions()).toMatchObject([
      { threadId: "second", requestId: "second-request", decision: "accept" },
      { threadId: "asks", requestId: "asks-request", answers: { choice: "continue" } },
    ]),
  );
  await expect.element(send).toBeDisabled();
  await vi.waitFor(() => expect(dialog.element().contains(document.activeElement)).toBe(true));
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog.getByRole("button", { name: /Thread asks/ })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await openInbox();
  await dialog.getByRole("button", { name: /History 2/ }).click();
  const history = page.getByRole("dialog", { name: "History" });
  await expect
    .element(history.getByRole("button", { name: /Thread asks.*Answer sent/ }))
    .toBeVisible();
  await expect
    .element(history.getByRole("button", { name: /Thread second.*Allowed once/ }))
    .toBeVisible();
  await expect
    .element(history.getByRole("button", { name: "Send answer" }))
    .not.toBeInTheDocument();
  expect(decisions()).toHaveLength(2);
});

it("only offers one-click approval for an exact command with no provider warning", async () => {
  await using _viewport = await viewport(1280, 820);
  using _environment = installInbox();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/home`);
  await openInbox();
  const inbox = page.getByRole("dialog", { name: "Inbox", exact: true });
  await inbox.getByRole("button", { name: /Thread safe/ }).click();
  const quick = inbox.getByRole("button", { name: "Approve once", exact: true });
  await expect.element(inbox.getByText("pnpm test safe", { exact: true })).toBeVisible();
  await expect.element(quick).toBeEnabled();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(inbox.getByText("pnpm test warned", { exact: true })).toBeVisible();
  await expect.element(inbox.getByRole("button", { name: /^Approve/ })).not.toBeInTheDocument();
  const decisions = () => dispatchedCommands().filter((c) => c.type === "runtime-request.respond");
  expect(decisions()).toEqual([]);
  await userEvent.keyboard("{ArrowLeft}");
  await quick.click();
  await vi.waitFor(() =>
    expect(decisions()).toMatchObject([
      { threadId: "safe", requestId: "safe-request", decision: "accept" },
    ]),
  );
  await expect
    .element(inbox.getByRole("button", { name: "Allowed once", exact: true }))
    .toBeDisabled();
});

it("keeps guidance with its approval and sends it only as a decline", async () => {
  await using _viewport = await viewport(1280, 820);
  using _environment = installInbox();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/home`);
  await openInbox();
  const inbox = page.getByRole("dialog", { name: "Inbox", exact: true });
  await inbox.getByRole("button", { name: /Thread build/ }).click();
  const review = inbox.getByRole("button", { name: "Review request", exact: true });
  await review.click();
  const note = inbox.getByRole("textbox", { name: "Or send guidance" });
  await note.fill("Check types first");
  await inbox.getByRole("button", { name: "Open chat", exact: true }).click();
  const held = inbox.getByRole("region", { name: "Run this command?" });
  await expect.element(held.getByText("pnpm test build", { exact: true })).toBeVisible();
  await expect.element(held.getByText("Check types first", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Control>}f{/Control}");
  const find = inbox.getByRole("searchbox", { name: "Find in thread" });
  await expect.element(find).toHaveFocus();
  await find.fill("pnpm");
  await userEvent.keyboard("{Control>}f{/Control}");
  await userEvent.keyboard("build");
  await expect.element(find).toHaveValue("build");
  await userEvent.keyboard("{Escape}");
  await expect.element(find).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(note).toHaveValue("Check types first");
  await inbox.getByRole("button", { name: "Back to inbox", exact: true }).click();
  await expect.element(inbox.getByText("pnpm test build", { exact: true })).toBeVisible();
  await expect.element(inbox.getByRole("button", { name: "Approve once" })).not.toBeInTheDocument();
  await review.click();
  await inbox.getByRole("button", { name: /Thread first/ }).click();
  await expect.element(note).not.toBeInTheDocument();
  await inbox.getByRole("button", { name: /Thread build/ }).click();
  await expect.element(note).toHaveValue("Check types first");
  const sent = () => dispatchedCommands().filter((c) => c.type === "runtime-request.respond");
  expect(sent()).toEqual([]);
  await note.click();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await vi.waitFor(() =>
    expect(sent()).toMatchObject([
      {
        threadId: "build",
        requestId: "build-request",
        decision: "decline",
        feedback: "Check types first",
      },
    ]),
  );
});

it("offers retry only for failed setup and sends the exact run after confirmation", async () => {
  await using _viewport = await viewport(900, 800);
  using _environment = installInbox();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/home`);
  await openInbox();
  const dialog = page.getByRole("dialog", { name: "Inbox", exact: true });
  const retry = dialog.getByRole("button", { name: "Retry step" });
  const confirmation = page.getByRole("dialog", { name: "Retry this step?" });
  const retries = () => dispatchedCommands().filter((c) => c.type === "prepared-run.retry");
  await dialog.getByRole("button", { name: /Thread ordinary/ }).click();
  await dialog.getByRole("button", { name: "Review run" }).click();
  await expect
    .element(dialog.getByRole("button", { name: "Open chat", exact: true }))
    .toBeVisible();
  await expect.element(retry).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: /Thread setup/ }).click();
  await retry.click();
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  expect(retries()).toEqual([]);
  await retry.click();
  await confirmation.getByRole("button", { name: "Retry step" }).click();
  await vi.waitFor(() =>
    expect(retries()).toMatchObject([{ threadId: "setup", runId: "setup-run-0" }]),
  );
  await expect.element(confirmation).not.toBeInTheDocument();
});

it("keeps an unsent answer available when another client resolves the selected question", async () => {
  await using _viewport = await viewport(1280, 820);
  using _environment = installInbox();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/home`);
  await openInbox();
  const inbox = page.getByRole("dialog", { name: "Inbox", exact: true });
  await expect.element(inbox.getByRole("button", { name: /Thread setup/ })).toBeVisible();
  await inbox.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("menuitem", { name: /Clay Studio/ }).click();
  await expect.element(inbox.getByRole("button", { name: /Thread setup/ })).toBeVisible();
  await expect
    .element(inbox.getByRole("button", { name: /Thread headline/ }))
    .not.toBeInTheDocument();
  await inbox.getByRole("button", { name: "Clear filters" }).click();
  await inbox.getByRole("button", { name: "Any request" }).click();
  await page.getByRole("menuitem", { name: "Questions" }).click();
  await expect.element(inbox.getByRole("button", { name: /Thread setup/ })).not.toBeInTheDocument();
  await inbox.getByRole("button", { name: "Clear filters" }).click();
  await inbox.getByRole("button", { name: /Thread headline/ }).click();
  await inbox.getByRole("button", { name: "Answer question" }).click();
  const note = inbox.getByRole("textbox", { name: "Your answer" });
  await note.fill("Flowers for the neighborhood");
  const chat = inbox.getByRole("button", { name: "Open chat", exact: true });
  await chat.click();
  const held = inbox.getByRole("region", { name: "What should the headline be?" });
  await expect.element(held).toBeVisible();
  await expect.element(note).not.toBeInTheDocument();
  await expect
    .element(held.getByText("Flowers for the neighborhood", { exact: true }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(chat).toHaveFocus();
  await expect.element(note).toHaveValue("Flowers for the neighborhood");
  await inbox.getByRole("button", { name: /Thread setup/ }).click();
  await inbox.getByRole("button", { name: /Thread headline/ }).click();
  await expect.element(note).toHaveValue("Flowers for the neighborhood");

  const asking = headline();
  const pending = asking.runtimeRequests?.[0];
  if (!pending) throw new Error("Expected a pending question");
  const resolved = {
    ...pending,
    status: "resolved" as const,
    resolvedAt: pending.createdAt,
    answers: { choice: "Spring in bloom" },
  };
  await emitThreadEvent(asking.id, { type: "runtime-request.updated", payload: resolved });
  await emitThreadShell({ ...asking, runtimeRequests: [resolved] });
  await expect.element(inbox.getByText("Already answered")).toBeVisible();
  await expect.element(inbox.getByText("Spring in bloom", { exact: true })).toBeVisible();
  await expect
    .element(inbox.getByRole("button", { name: /Thread headline/ }))
    .not.toBeInTheDocument();
  await expect.element(inbox.getByRole("button", { name: "Send answer" })).not.toBeInTheDocument();
  await inbox.getByText("Your unsent draft").click();
  await expect
    .element(inbox.getByText("Flowers for the neighborhood", { exact: true }))
    .toBeVisible();
  expect(dispatchedCommands().filter((c) => c.type === "runtime-request.respond")).toEqual([]);
  await inbox.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(inbox).not.toBeInTheDocument();
  await expectAttentionCounts(6);
});
