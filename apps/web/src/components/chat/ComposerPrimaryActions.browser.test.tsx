import "~/index.css";

import { useState, type ComponentProps, type ReactNode, createRef } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";

vi.mock("../SidebarStageBackdrop", () => ({
  StageBackdropButtonArt: () => null,
  useSidebarStageBackdropVariant: () => null,
}));

import { ComposerDock } from "./ComposerDock";
import { ComposerDockContext } from "./ComposerDockContext";
import { ForceStopRunButton } from "./ForceStopRunButton";
import {
  CollapsedComposerStopAction,
  ComposerPrimaryActions,
  type ComposerStopHandle,
} from "./ComposerPrimaryActions";

function setup() {
  return {
    compact: true,
    canOperateThread: true,
    pendingAction: null,
    isRunning: true,
    canInterrupt: true,
    canResume: false,
    isSendBusy: false,
    sendDisabledReason: null,
    isEnvironmentUnavailable: false,
    isPreparingWorktree: false,
    hasSendableContent: false,
    onPreviousPendingQuestion: vi.fn(),
    onInterrupt: vi.fn(),
    onResume: vi.fn(),
    onSubmitMessage: vi.fn(),
  } satisfies ComponentProps<typeof ComposerPrimaryActions>;
}

function Docked({
  resumeInDock = false,
  children,
}: {
  resumeInDock?: boolean;
  children: ReactNode;
}) {
  const [stopHost, setStopHost] = useState<HTMLDivElement | null>(null);
  return (
    <ComposerDockContext value={{ stopHost, resumeInDock }}>
      <section aria-label="Dock">
        <div ref={setStopHost} />
      </section>
      {children}
    </ComposerDockContext>
  );
}

it.each(["resume", "draft", "question"] as const)(
  "keeps repeat Stop clicks from reaching the action that replaces it (%s)",
  async (mode) => {
    const props = setup();
    const submit = vi.fn();
    const pendingAction =
      mode === "question"
        ? {
            questionIndex: 0,
            isLastQuestion: true,
            canAdvance: true,
            isResponding: false,
            isComplete: true,
          }
        : null;
    const view = (overrides: Partial<ComponentProps<typeof ComposerPrimaryActions>> = {}) => (
      <form
        style={{ display: "flex", justifyContent: "flex-end", width: "400px" }}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <ComposerPrimaryActions {...props} pendingAction={pendingAction} {...overrides} />
      </form>
    );
    await using screen = await render(view());
    using _timers = fakeTimers();
    const stop = screen
      .getByRole("button", { name: "Stop generation" })
      .element() as HTMLButtonElement;
    const { x, y, width, height } = stop.getBoundingClientRect();
    const target = () =>
      document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button");
    await act(() => stop.click());
    await act(() =>
      (
        screen.getByRole("button", { name: "Stopping", exact: true }).element() as HTMLButtonElement
      ).click(),
    );
    expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
    expect(props.onInterrupt).toHaveBeenCalledTimes(1);
    await screen.rerender(
      view({
        isRunning: false,
        canInterrupt: false,
        canResume: true,
        hasSendableContent: mode === "draft",
      }),
    );
    const action = { resume: "Resume thread", draft: "Send message", question: "Submit" }[mode];
    expect(screen.getByRole("button", { name: "Stop generation" }).query()).toBeNull();
    const replacement = screen
      .getByRole("button", { name: action, exact: true })
      .element() as HTMLButtonElement;
    await act(() => replacement.click());
    await act(() => {
      for (let i = 0; i < 20; i++) target()?.click();
    });
    await act(() => vi.advanceTimersByTime(499));
    await act(() => replacement.click());
    expect(props.onResume).not.toHaveBeenCalled();
    expect(props.onSubmitMessage).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1));
    await act(() => replacement.click());
    expect(
      { resume: props.onResume, draft: props.onSubmitMessage, question: submit }[mode],
    ).toHaveBeenCalledTimes(1);
    await screen.rerender(view());
    expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
  },
);

it("shows a shortcut stop as Stopping without guarding the action that replaces Stop", async () => {
  const props = setup();
  const stopRef = createRef<ComposerStopHandle>();
  await using screen = await render(<ComposerPrimaryActions {...props} stopRef={stopRef} />);
  await act(() => stopRef.current?.requestStop());
  await act(() => stopRef.current?.requestStop());
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  expect(props.onInterrupt).toHaveBeenCalledTimes(1);
  await screen.rerender(
    <ComposerPrimaryActions
      {...props}
      stopRef={stopRef}
      isRunning={false}
      canInterrupt={false}
      canResume
    />,
  );
  await act(() =>
    (screen.getByRole("button", { name: "Resume thread" }).element() as HTMLButtonElement).click(),
  );
  expect(props.onResume).toHaveBeenCalledTimes(1);
});

it("does not continue when a second Stop click lands on the new dock", async () => {
  const props = setup();
  const view = (running: boolean) => (
    <ComposerDock
      live={
        running
          ? {
              projection: null,
              runId: null,
              status: "working",
              startedAt: null,
              currentStep: null,
              completedSteps: 0,
              totalSteps: 0,
              queueCount: 0,
              queue: null,
            }
          : null
      }
      stopped={
        <button type="button" onClick={props.onResume}>
          Continue
        </button>
      }
      delivery={null}
    >
      <ComposerPrimaryActions {...props} isRunning={running} canInterrupt={running} />
    </ComposerDock>
  );
  await using screen = await render(view(true));
  const clickAtStop = (element: Element) => {
    element.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        detail: 1,
        clientX: 300,
        clientY: 40,
      }),
    );
  };
  await act(() => clickAtStop(screen.getByRole("button", { name: "Stop generation" }).element()));
  expect(props.onInterrupt).toHaveBeenCalledTimes(1);
  await screen.rerender(view(false));
  const resume = screen.getByRole("button", { name: "Continue" }).element() as HTMLButtonElement;
  await act(() => clickAtStop(resume));
  expect(props.onResume).not.toHaveBeenCalled();
  await act(() => resume.click());
  expect(props.onResume).toHaveBeenCalledTimes(1);
});

it("allows retry after ten seconds and protects a late stop", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} />);
  using _timers = fakeTimers();
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await act(() => vi.advanceTimersByTime(9_999));
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await act(() => vi.advanceTimersByTime(1));
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(
    <ComposerPrimaryActions {...props} isRunning={false} canInterrupt={false} canResume />,
  );
  await act(() =>
    (screen.getByRole("button", { name: "Resume thread" }).element() as HTMLButtonElement).click(),
  );
  expect(props.onInterrupt).toHaveBeenCalledTimes(2);
  expect(props.onResume).not.toHaveBeenCalled();
});

it("keeps a pending stop when the run id clears and resets it for a different run", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} runId="first" />);
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(<ComposerPrimaryActions {...props} runId={null} />);
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await screen.rerender(<ComposerPrimaryActions {...props} runId="second" />);
  expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
});

it("swaps the collapsed composer's send button for Stop while a turn can be stopped", async () => {
  const onInterrupt = vi.fn();
  const onSend = vi.fn();
  const collapsed = (overrides: { canInterrupt?: boolean } = {}) => (
    <CollapsedComposerStopAction
      canOperateThread
      canInterrupt={overrides.canInterrupt ?? true}
      runId="run"
      isEditingQueuedMessage={false}
      onInterrupt={onInterrupt}
    >
      <button type="button" onClick={onSend}>
        Send message
      </button>
    </CollapsedComposerStopAction>
  );
  await using screen = await render(collapsed());
  using _timers = fakeTimers();
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  expect(onInterrupt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await screen.rerender(collapsed({ canInterrupt: false }));
  const send = screen.getByRole("button", { name: "Send message" }).element() as HTMLButtonElement;
  await act(() => send.click());
  await act(() => vi.advanceTimersByTime(499));
  await act(() => send.click());
  expect(onSend).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(1));
  await act(() => send.click());
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Send message" }).element()).toBe(send);
});
it.each([false, true])("keeps only Stop while typing a follow-up (docked %s)", async (docked) => {
  const props = setup();
  const view = (overrides: Partial<ComponentProps<typeof ComposerPrimaryActions>> = {}) => {
    const composer = (
      <form aria-label="Composer" onSubmit={(event) => event.preventDefault()}>
        <textarea aria-label="Message" />
        <ComposerPrimaryActions {...props} hasSendableContent {...overrides} />
      </form>
    );
    return docked ? <Docked>{composer}</Docked> : composer;
  };
  await using screen = await render(view());
  const composer = screen.getByRole("form", { name: "Composer" });
  const stop = (docked ? screen.getByRole("region", { name: "Dock" }) : composer).getByRole(
    "button",
    { name: "Stop generation" },
  );
  const editor = composer.getByRole("textbox", { name: "Message" });
  await userEvent.click(editor);
  await userEvent.keyboard("Adjust the spacing");
  await expect.element(stop).toBeEnabled();
  expect(screen.getByRole("button").elements()).toHaveLength(1);
  await screen.rerender(view({ canSteer: false }));
  expect(screen.getByRole("button").elements()).toHaveLength(1);
  await screen.rerender(view({ followUpBehavior: "queue" }));
  expect(screen.getByRole("button").elements()).toHaveLength(1);
  expect(props.onSubmitMessage).not.toHaveBeenCalled();
  await userEvent.click(stop);
  await expect
    .element(screen.getByRole("button", { name: "Stopping", exact: true }))
    .toBeDisabled();
  if (docked) await expect.element(editor).toHaveFocus();
  expect(props.onInterrupt).toHaveBeenCalledTimes(1);
});

it("offers send beside Stop only where Enter cannot reach the agent", async () => {
  const touch = { current: false };
  const match = window.matchMedia.bind(window);
  using _touch = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) =>
      match(query === "(pointer: coarse)" && touch.current ? "all" : query),
    );
  const props = setup();
  const view = (overrides: Partial<ComponentProps<typeof ComposerPrimaryActions>> = {}) => (
    <ComposerPrimaryActions {...props} hasSendableContent {...overrides} />
  );
  const send = page.getByRole("button", { name: /Send|Steer|Queue/ });
  const stop = page.getByRole("button", { name: "Stop generation" });
  await using mouse = await render(view());
  await expect.element(stop).toBeEnabled();
  expect(send.query()).toBeNull();
  // The agent is waiting, not working, and a message is one way to answer it.
  await mouse.rerender(view({ redirectingApproval: true }));
  await expect.element(stop).toBeEnabled();
  await userEvent.click(page.getByRole("button", { name: /decline and redirect/ }));
  expect(props.onSubmitMessage).toHaveBeenCalledTimes(1);
  await mouse.rerender(view({ redirectingApproval: true, canOperateThread: false }));
  expect(send.query()).toBeNull();
  await mouse.unmount();

  touch.current = true;
  await using screen = await render(view());
  await expect.element(stop).toBeEnabled();
  await userEvent.click(page.getByRole("button", { name: "Steer message" }));
  expect(props.onSubmitMessage).toHaveBeenCalledTimes(2);
  await screen.rerender(view({ followUpBehavior: "queue" }));
  await expect.element(page.getByRole("button", { name: "Queue message" })).toBeEnabled();
  // A local slash command still has a run to stop, but is not a follow-up.
  await screen.rerender(view({ isRunning: false }));
  await expect.element(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await expect.element(stop).toBeEnabled();
  for (const unavailable of [
    { hasSendableContent: false },
    { isEnvironmentUnavailable: true },
    { canOperateThread: false },
  ]) {
    await screen.rerender(view(unavailable));
    expect(send.query()).toBeNull();
  }
  await screen.rerender(view());
  await userEvent.click(stop);
  await expect.element(page.getByRole("button", { name: "Stopping", exact: true })).toBeDisabled();
  expect(send.query()).toBeNull();
  await screen.rerender(view({ isRunning: false, canInterrupt: false }));
  await expect.element(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  expect(props.onSubmitMessage).toHaveBeenCalledTimes(2);
});

it("leaves resuming to the dock when the dock offers it", async () => {
  const view = (resumeInDock: boolean) => (
    <Docked resumeInDock={resumeInDock}>
      <ComposerPrimaryActions {...setup()} isRunning={false} canInterrupt={false} canResume />
    </Docked>
  );
  await using screen = await render(view(true));
  await expect.element(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Resume thread" }))
    .not.toBeInTheDocument();
  await screen.rerender(view(false));
  await expect.element(screen.getByRole("button", { name: "Resume thread" })).toBeEnabled();
});

it("requires a fresh confirmation for the run being force stopped", async () => {
  const confirm = vi.fn();
  const view = (run: string) => (
    <ForceStopRunButton key={run} disabled={false} onConfirm={() => confirm(run)} />
  );
  await using screen = await render(view("first"));
  const stop = screen.getByRole("button", { name: "Force stop" });
  const dialog = page.getByRole("alertdialog", { name: "Force stop this run?" });
  await userEvent.click(stop);
  await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await userEvent.click(stop);
  await expect.element(dialog).toBeVisible();
  await screen.rerender(view("next"));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(confirm).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Force stop" }));
  await userEvent.click(dialog.getByRole("button", { name: "Stop immediately" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(confirm.mock.calls).toEqual([["next"]]);
});

it.each([
  ["Update", "Update queued message", { isEditingQueuedMessage: true }],
  [
    "Resume thread",
    "Resume thread",
    { isRunning: false, canInterrupt: false, canResume: true, hasSendableContent: false },
  ],
  ["Send", "Send message", { isRunning: false, canInterrupt: false }],
  ["Start 2 runs", "Start 2 runs", { isRunning: false, canInterrupt: false, modelCount: 2 }],
  ["Start 3 runs", "Start 3 runs", { isRunning: false, canInterrupt: false, modelCount: 3 }],
] as const)("the button says what a click does (%s)", async (word, name, overrides) => {
  await using screen = await render(
    <ComposerPrimaryActions {...setup()} hasSendableContent {...overrides} />,
  );
  await expect.element(screen.getByRole("button", { name, exact: true })).toHaveTextContent(word);
  expect(screen.getByRole("button", { name, exact: true }).element().textContent).toBe(word);
});

it("previews the action the held modifier selects after paste resets shortcut state", async () => {
  // Send only shows beside Stop on touch.
  const match = window.matchMedia.bind(window);
  using _touch = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) => match(query === "(pointer: coarse)" ? "all" : query));
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} hasSendableContent />);
  const send = () => screen.getByRole("button", { name: /(Steer|Queue) message/ }).element();
  const modifier = navigator.platform.toLowerCase().includes("mac") ? "metaKey" : "ctrlKey";
  const key = modifier === "metaKey" ? "Meta" : "Control";

  await act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, [modifier]: true }));
    window.dispatchEvent(new Event("paste"));
    send().dispatchEvent(new PointerEvent("pointermove", { bubbles: true, [modifier]: true }));
  });
  expect(send()).toHaveAccessibleName("Queue message");

  await act(() => window.dispatchEvent(new KeyboardEvent("keyup", { key })));
  expect(send()).toHaveAccessibleName("Steer message");
});
