import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import { CommandId, OrchestrationV2DispatchCommandError, RunId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, type Atom, AtomRegistry } from "effect/reactivity";
import { createRef, Profiler, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
  workflow: null as unknown,
  commandResult: undefined as unknown,
  commands: [] as unknown[],
  canOperate: true,
  readOnly: false,
}));

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => !state.readOnly,
  readEnvironmentScope: () => state.canOperate,
}));

vi.mock(import("@t3tools/client-runtime/state/thread-workflows"), async (importOriginal) => ({
  ...(await importOriginal()),
  deriveThreadQueueWorkflowState: (() => state.workflow) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  // The linked environment is connected, but its thread is not in the loaded shell.
  useQuietThreadShell: ((target: { readonly environmentId: string } | null) =>
    target === null || target.environmentId === "environment:linked"
      ? null
      : { title: "Release lead" }) as never,
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentLabel: ((environmentId: string | null) =>
    environmentId === "environment:linked" ? "Linked" : null) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: { tasks: [{ id: "task:webhook", title: "PR dispatcher" }] },
  })) as never,
}));

// Model mention chips read the environment's provider models from its server config.
vi.mock(import("../../state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make({
    environment: { platform: { os: "linux" }, capabilities: {} },
    availableEditors: [],
    settings: { providerInstances: {} },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-6.1", name: "GPT-6.1", isCustom: false, capabilities: {} }],
      },
    ],
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => config) as never,
    },
  };
});

// The thread detail atoms are real, fed by one state atom the test writes.
vi.mock(import("../../state/threads"), async (importOriginal) => {
  const { createEnvironmentThreadDetailAtoms, EMPTY_ENVIRONMENT_THREAD_STATE } =
    await import("@t3tools/client-runtime/state/threads");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const { makeThreadProjectionFixture } = await import("../../test-fixtures");
  state.threadState = Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(makeThreadProjectionFixture()),
    }),
  ).pipe(Atom.keepAlive);
  return {
    ...(await importOriginal()),
    environmentThreadDetails: createEnvironmentThreadDetailAtoms(() => state.threadState),
  };
});

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async (value: unknown) => {
    state.commands.push(value);
    return state.commandResult;
  }) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map((resource) => `https://assets.test/${resource.attachmentId}`)) as never,
}));

import "~/index.css";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";

import { act, render as renderUi } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { ToastProvider } from "../ui/toast";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./QueuedRunsControl";

function setup() {
  state.workflow = null;
  state.commandResult = AsyncResult.success({ sequence: 1 });
  state.commands = [];
  state.canOperate = true;
  state.readOnly = false;
}

const baseProps = {
  environmentId: "environment:test" as never,
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
  timestampFormat: "locale",
  onOpenThread: () => undefined,
  onImageExpand: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(props: Partial<ComponentProps<typeof QueuedRunsControl>> = {}) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

const rejected = (reason: string) =>
  AsyncResult.failure(
    Cause.fail(
      new OrchestrationV2DispatchCommandError({
        commandId: CommandId.make("command:rejected"),
        commandType: "queued-message.promote-to-steer",
        message: reason,
        detail: reason,
      }),
    ),
  );

it("moves by keyboard or row actions without dispatching past the end or after losing permission", async () => {
  setup();
  state.workflow = {
    activeRun: null,
    isHeld: true,
    canSendNow: true,
    queuedRuns: ["one", "two", "three"].map((id) => ({
      run: { id, userMessageId: "message-" + id },
      text: id,
      attachments: [],
    })),
  };
  await using _screen = await renderQueue();
  await expect.element(page.getByText("On hold")).toBeVisible();
  await page.getByRole("button", { name: "Move queued message 1" }).click();
  await userEvent.keyboard("{ArrowUp}{ArrowDown}");
  const target = { environmentId: baseProps.environmentId, threadId: baseProps.threadId };
  await vi.waitFor(() =>
    expect(state.commands).toEqual([
      {
        environmentId: target.environmentId,
        input: { threadId: target.threadId, runId: "one", beforeRunId: "three" },
      },
    ]),
  );
  await page.getByRole("button", { name: "two", exact: true }).click();
  await page.getByRole("button", { name: "Move later" }).click();
  expect(state.commands.at(-1)).toEqual({
    environmentId: target.environmentId,
    input: { threadId: target.threadId, runId: "two", beforeRunId: null },
  });
  state.canOperate = false;
  await page.getByRole("button", { name: "Run next" }).click();
  expect(state.commands).toHaveLength(2);
});

it("does not re-render while assistant text streams into the thread", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Run the tests next",
        attachments: [],
      },
    ],
  };
  const base = makeThreadProjectionFixture();
  // Each delta replaces only the streaming reply; every other item keeps its identity.
  const timeline = makeStreamingTimelineFixture().visibleTurnItems;
  const thread = (text: string, done = false) => {
    const items = timeline.map((entry) =>
      entry.item.type === "assistant_message" && entry.item.streaming
        ? {
            ...entry,
            item: done
              ? { ...entry.item, text, streaming: false, status: "completed" as const }
              : { ...entry.item, text },
          }
        : entry,
    );
    return AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...base,
        turnItems: items.map(({ item }) => item),
        visibleTurnItems: items,
      }),
    });
  };
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  registry.set(state.threadState, thread("Hel"));
  let renders = 0;
  await using _screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <Profiler id="queue" onRender={() => (renders += 1)}>
        <QueuedRunsControl {...baseProps} />
      </Profiler>
    </RegistryContext.Provider>,
  );
  await expect.element(page.getByText("Run the tests next", { exact: true })).toBeVisible();
  const settled = renders;

  await act(() => registry.set(state.threadState, thread("Hello")));
  await act(() => registry.set(state.threadState, thread("Hello there")));
  expect(renders).toBe(settled);

  await act(() => registry.set(state.threadState, thread("Hello there", true)));
  expect(renders).toBeGreaterThan(settled);
});

it("puts the next message's file and actions in the dock and the later ones' in a menu", async () => {
  setup();
  const artwork = {
    type: "file",
    id: "file:artwork",
    name: "gift-card.svg",
    mimeType: "image/svg+xml",
    sizeBytes: 24_000,
  };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: ["one", "two", "three"].map((id, index) => ({
      run: { id, userMessageId: "message-" + id },
      text: id,
      attachments: index === 0 ? [artwork] : [],
    })),
  };
  using openAttachment = vi
    .spyOn(useRightPanelStore.getState(), "openAttachment")
    .mockImplementation(() => undefined);
  await using _screen = await renderQueue({ docked: true });
  await expect.element(page.getByRole("list", { name: "Message queue" })).toBeVisible();
  // The dock draws these.
  await expect.element(page.getByRole("button", { name: "Message queue" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Preview gift-card.svg" }).click();
  expect(openAttachment).toHaveBeenCalledExactlyOnceWith(
    { environmentId: baseProps.environmentId, threadId: baseProps.threadId },
    artwork,
  );

  await page.getByRole("button", { name: "Send now" }).click();
  await vi.waitFor(() =>
    expect(state.commands).toEqual([
      {
        environmentId: baseProps.environmentId,
        input: { threadId: baseProps.threadId, queuedRunId: "one", targetRunId: "run:active" },
      },
    ]),
  );
  await page.getByRole("button", { name: "More actions for queued message 3" }).click();
  await page.getByRole("menuitem", { name: "Move earlier" }).click();
  await vi.waitFor(() =>
    expect(state.commands.at(-1)).toEqual({
      environmentId: baseProps.environmentId,
      input: { threadId: baseProps.threadId, runId: "three", beforeRunId: "two" },
    }),
  );
  // The menu is gone once a message leads the queue, so focus stays on its handle.
  await expect.element(page.getByRole("button", { name: "Move queued message 3" })).toHaveFocus();
});

it("resumes a held queue from the dock during a turn and shows where the user looks why it failed", async () => {
  setup();
  const reason = "Retry worktree setup or choose a workspace before resuming the queue.";
  state.workflow = {
    activeRun: { id: "run:active" },
    isHeld: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Follow up",
        attachments: [],
      },
    ],
  };
  state.commandResult = rejected(reason);
  const queue = (folded: boolean) => (
    <ToastProvider timeout={0}>
      <div hidden={folded} data-testid="dock">
        <QueuedRunsControl {...baseProps} docked />
      </div>
    </ToastProvider>
  );
  await using screen = await renderUi(queue(false));
  const dock = screen.getByTestId("dock");
  await page.getByRole("button", { name: "Resume queue" }).click();
  expect(state.commands).toEqual([
    { environmentId: baseProps.environmentId, input: { threadId: baseProps.threadId } },
  ]);
  await expect
    .element(dock.getByRole("alert"))
    .toHaveTextContent(`Could not resume queue ${reason}`);

  // Folded before the answer, the dock would hide it.
  let answer!: (result: unknown) => void;
  state.commandResult = new Promise((resolve) => {
    answer = resolve;
  });
  await page.getByRole("button", { name: "Resume queue" }).click();
  await screen.rerender(queue(true));
  answer(rejected(reason));
  await expect.element(page.getByText(reason, { exact: true })).toBeVisible();

  state.readOnly = true;
  await screen.rerender(queue(false));
  await expect.element(dock.getByText("This connection cannot change threads.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Resume queue" })).not.toBeInTheDocument();
});

it.each([false, true])(
  "accounts for an edit whose message left when nothing else is queued, docked=%s",
  async (docked) => {
    setup();
    const runId = RunId.make("run:left");
    const onRestoreDepartedEdit = vi.fn();
    const onDismissDepartedEdit = vi.fn();
    const queue = (editingRunId: RunId | null) => (
      <QueuedRunsControl
        {...baseProps}
        docked={docked}
        editingRunId={editingRunId}
        departedEdits={[
          {
            runId,
            outcome: "steer",
            text: "What went out",
            attachments: [],
            removedAttachments: [],
            unsent: { text: "What I changed", attachmentNames: ["new.png"] },
          },
        ]}
        onRestoreDepartedEdit={onRestoreDepartedEdit}
        onDismissDepartedEdit={onDismissDepartedEdit}
      />
    );
    await using screen = await renderUi(queue(RunId.make("run:other")));
    const notice = screen.getByRole("group", {
      name: "Sent into the reply while you were editing",
    });
    await expect.element(notice.getByText("What went out")).toBeVisible();
    await expect.element(notice.getByText("What I changed")).toBeVisible();
    // The composer shows the other edit.
    const restore = notice.getByRole("button", { name: "Add to composer" });
    await expect.element(restore).toBeDisabled();
    await screen.rerender(queue(null));
    await restore.click();
    expect(onRestoreDepartedEdit).toHaveBeenCalledExactlyOnceWith(runId);
    await notice.getByRole("button", { name: "Discard" }).click();
    expect(onDismissDepartedEdit).toHaveBeenCalledExactlyOnceWith(runId);
  },
);

it("keeps the send shortcut without sending while editing the first queued message", async () => {
  setup();
  const firstRunId = RunId.make("run:first");
  const secondRunId = RunId.make("run:second");
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: firstRunId, userMessageId: "message:first" },
        text: "First follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
      {
        run: { id: secondRunId, userMessageId: "message:second" },
        text: "Second follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using screen = await renderQueue({ ref, editingRunId: firstRunId });

  await expect.element(page.getByText("Editing in the composer", { exact: true })).toBeVisible();
  expect(ref.current?.steerNext(false)).toBe(true);
  // Our queue stays put while any message is being edited.
  await screen.rerender(<QueuedRunsControl {...baseProps} ref={ref} editingRunId={secondRunId} />);
  expect(ref.current?.steerNext(false)).toBe(true);
  expect(state.commands).toEqual([]);

  await screen.rerender(<QueuedRunsControl {...baseProps} ref={ref} />);
  await act(async () => {
    expect(ref.current?.steerNext(false)).toBe(true);
  });
  expect(state.commands).toHaveLength(1);
});

it("shows model mentions in a queued message as chips", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: { id: RunId.make("run:mention"), userMessageId: "message:mention" },
        text: "Compare with model:codex/gpt-6.1 next",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  await using _screen = await renderQueue();

  // Our queue row stays one plain line; opening it shows the chip.
  await page.getByRole("button", { name: "Compare with gpt-6.1 next" }).click();
  await expect
    .element(page.getByRole("button", { name: "Model GPT-6.1. Show details" }))
    .toBeVisible();
  await expect
    .element(page.getByText("model:codex/gpt-6.1", { exact: false }))
    .not.toBeInTheDocument();
});
