import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { useComposerDraftStore } from "~/composerDraftStore";
import { usePendingUserInputAnswers } from "~/questionAttachments";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import type { AttentionItem } from "~/state/attention";
import { useQuietThreadShells } from "~/state/entities";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  isThreadSubscribed,
  rejectPendingCommand,
  threadWithHistory,
  threadWithQuestion,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { PostcardRequest } from "./PostcardRequest";
import { useAttentionItems } from "./SidebarAttentionBlock";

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

function asks(name: string, question: string, multiSelect = false): FakeThread {
  const thread = threadWithQuestion(name, question);
  return {
    ...thread,
    shellRequest: true,
    items: thread.items.map((item) =>
      item.type !== "user_input_request"
        ? item
        : {
            ...item,
            questions: item.questions.map((one) => ({
              ...one,
              multiSelect,
              allowCustomAnswer: true,
              options: [
                { label: "5 pm", value: " 17:00 ", description: "Same as Saturday" },
                { label: "6 pm", value: " 18:00 ", description: "An hour later" },
              ],
            })),
          },
    ),
  };
}

function needsApproval(name: string, reason: string): FakeThread {
  const thread = asks(name, "unused");
  return {
    ...thread,
    runtimeRequests: (thread.runtimeRequests ?? []).map((request) => ({
      ...request,
      kind: "command",
      responseCapability: { type: "live", providerSessionId: ProviderSessionId.make(name) },
    })),
    items: thread.items.map((item) =>
      item.type !== "user_input_request"
        ? item
        : { ...item, type: "approval_request", requestKind: "command", prompt: "pnpm i", reason },
    ),
  };
}

function Rows({
  onOpen,
  change = (item) => item,
}: {
  onOpen: (thread: string) => void;
  change?: (item: AttentionItem) => AttentionItem;
}) {
  const items = useAttentionItems(useQuietThreadShells()).map(change);
  const [shown, setShown] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setShown(!shown)}>
        Switch lists
      </button>
      <ul>
        {shown &&
          items.map((item) => (
            <li key={item.key} aria-label={item.thread.id}>
              <PostcardRequest item={item} active={false} onOpen={() => onOpen(item.thread.id)} />
            </li>
          ))}
      </ul>
    </>
  );
}

// Both tests share one list, since the shell the server first reports is cached between them.
const fixtures = () => [
  threadWithHistory("home", 1),
  asks("hours", "When do we close?"),
  needsApproval("install", "Allow installation of pdf-lib for invoices?"),
  asks("several", "Which days?", true),
  asks("started", "What should the sign say?"),
  asks("card", "Paste the key"),
];

const row = (name: string) => page.getByRole("listitem", { name });
const open = (props: Parameters<typeof Rows>[0]) =>
  render(
    <AppAtomRegistryProvider>
      <Rows {...props} />
    </AppAtomRegistryProvider>,
  );

it("answers the listed question in place, once, and leaves the open conversation alone", async () => {
  using _environment = installFakeEnvironment(fixtures());
  const draft = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  useComposerDraftStore.getState().setPrompt(draft, "Unsent words");
  const onOpen = vi.fn();
  await using screen = await open({ onOpen });
  const five = row("hours").getByRole("button", { name: "5 pm" });
  await expect.element(row("hours").getByText("When do we close?")).toBeVisible();
  await expect.element(five).not.toHaveAttribute("aria-disabled");
  await userEvent.dblClick(five);
  await expect.element(row("hours").getByText("Sending…")).toBeVisible();

  // Another list and back: the answer in flight still holds the row.
  await screen.getByRole("button", { name: "Switch lists" }).click();
  await expect.element(row("hours")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Switch lists" }).click();
  const six = row("hours").getByRole("button", { name: "6 pm" });
  await expect.element(six).toHaveAttribute("aria-disabled", "true");
  six.element().focus();
  await userEvent.keyboard("{Enter}");
  const sent = {
    type: "runtime-request.respond",
    threadId: "hours",
    requestId: "hours-request",
    answers: { choice: " 17:00 " },
  };
  expect(dispatchedCommands()).toMatchObject([sent]);

  await rejectPendingCommand("The provider did not take the answer.");
  await expect
    .element(row("hours").getByRole("alert"))
    .toHaveTextContent("The provider did not take the answer.");
  await userEvent.click(six);
  await expect.element(row("hours").getByText("Sending…")).toBeVisible();
  expect(dispatchedCommands()).toMatchObject([sent, { ...sent, answers: { choice: " 18:00 " } }]);
  expect(onOpen).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().getComposerDraft(draft)?.prompt).toBe("Unsent words");
});

it("opens the conversation for everything it cannot answer safely", async () => {
  const card = ThreadId.make("card");
  using _environment = installFakeEnvironment(fixtures());
  usePendingUserInputAnswers.setState({
    [userInputDraftKey(ENVIRONMENT_ID, "started", "started-request")]: {
      choice: { customAnswer: "Closed for" },
    },
  });
  const onOpen = vi.fn();
  // A secret card reaches the list with only this mark, so its conversation stays unread.
  const change = (item: AttentionItem): AttentionItem => {
    const { source } = item.thread;
    if (item.thread.id !== card || !source.pendingRuntimeRequest) return item;
    const pendingRuntimeRequest = { ...source.pendingRuntimeRequest, userOnly: true };
    return { ...item, thread: { ...item.thread, source: { ...source, pendingRuntimeRequest } } };
  };
  await using _screen = await open({ onOpen, change });
  for (const [name, text, button] of [
    ["install", "Allow installation of pdf-lib for invoices?", "Review request"],
    ["several", "Which days?", "Answer in chat"],
    ["started", "What should the sign say?", "Answer in chat"],
    ["card", "Waiting for your answer", "Answer in chat"],
  ] as const) {
    await expect.element(row(name).getByText(text, { exact: true })).toBeVisible();
    await row(name).getByRole("button", { name: button }).click();
    expect(onOpen).toHaveBeenLastCalledWith(name);
    expect(row(name).getByRole("button").elements()).toHaveLength(2);
  }
  expect(isThreadSubscribed(card)).toBe(false);
  expect(dispatchedCommands()).toEqual([]);
});
