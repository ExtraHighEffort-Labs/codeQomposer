import "~/index.css";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { PendingUserInput } from "../../session-logic";
import type { ChatComposerHandle } from "./ChatComposer";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { useChatShortcuts } from "./useChatShortcuts";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const prompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-shortcuts"),
  createdAt: "2026-10-31T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live",
  questions: [
    {
      id: "question",
      header: "Rollout",
      question: "How should this ship?",
      options: [{ label: "Incremental", description: "One module at a time" }],
      multiSelect: true,
    },
  ],
};

function panel(onToggleOption: (questionId: string, optionValue: string) => boolean) {
  return (
    <ComposerPendingUserInputPanel
      pendingUserInputs={[prompt]}
      cwd={undefined}
      threadRef={threadRef}
      respondingRequestIds={[]}
      answers={{}}
      questionIndex={0}
      onToggleOption={onToggleOption}
      onAdvance={vi.fn()}
      onDismiss={vi.fn()}
    />
  );
}

it.each<{ focus: string; control: ReactNode; toggles: boolean }>([
  { focus: "a page button", control: <button type="button" aria-label="Focused" />, toggles: true },
  { focus: "a text field", control: <textarea aria-label="Focused" />, toggles: false },
  {
    focus: "a dialog",
    control: (
      <div role="dialog">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus toggles an option: $toggles",
  async ({ control, toggles }) => {
    const onToggleOption = vi.fn(() => true);
    await using screen = await render(
      <>
        {control}
        {panel(onToggleOption)}
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    screen.getByLabelText("Focused").element().focus();

    for (const flags of [{ isComposing: true }, { repeat: true }]) {
      screen
        .getByLabelText("Focused")
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true, ...flags }));
    }
    expect(onToggleOption).not.toHaveBeenCalled();
    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
  },
);

it("browses previews without advancing and lets the user revisit a reviewed choice", async () => {
  const request: PendingUserInput = {
    ...prompt,
    questions: [
      {
        id: "method",
        header: "Method",
        question: "Which rollout?",
        multiSelect: false,
        options: [
          { label: "Staged", value: " step ", description: "By team", preview: "**One team**" },
          { label: "Everyone", value: "", description: "At once", preview: "**All teams**" },
        ],
      },
      { id: "notes", header: "Notes", question: "Any notes?", multiSelect: false, options: [] },
    ],
  };
  function Review() {
    const [index, setIndex] = useState(0);
    const [reviewing, setReviewing] = useState(false);
    const [selectedOptionValues, setValues] = useState<string[]>([]);
    return (
      <>
        <ComposerPendingUserInputPanel
          embedded
          pendingUserInputs={[request]}
          cwd={undefined}
          threadRef={threadRef}
          respondingRequestIds={[]}
          answers={{ method: { selectedOptionValues }, notes: { customAnswer: "Notify teams" } }}
          questionIndex={index}
          reviewing={reviewing}
          onToggleOption={(_, value) => {
            setValues([value]);
            return true;
          }}
          onStep={(next) => {
            setIndex(next);
            setReviewing(false);
          }}
          onAdvance={() => setReviewing(true)}
        />
        <button type="button" onClick={() => setReviewing(true)}>
          Review
        </button>
      </>
    );
  }

  await using screen = await render(<Review />);
  const staged = screen.getByRole("button", { name: /^Staged/ });
  const everyone = screen.getByRole("button", { name: /^Everyone/ });
  const open = screen.getByRole("button", { name: "Try it · Staged" });
  await open.click();
  const first = page.getByRole("dialog", { name: "Staged" });
  await first.getByRole("button", { name: "Everyone" }).click();
  await userEvent.keyboard("1");
  await userEvent.keyboard("{Escape}");
  await expect.element(open).toHaveFocus();
  await expect.element(staged).toHaveAttribute("aria-pressed", "false");
  await expect.element(everyone).toHaveAttribute("aria-pressed", "false");

  await open.click();
  await first.getByRole("button", { name: "Everyone" }).click();
  const second = page.getByRole("dialog", { name: "Everyone" });
  await second.getByRole("button", { name: "Use this option" }).click();
  await expect.element(everyone).toHaveAttribute("aria-pressed", "true");
  await screen.getByRole("button", { name: "Question 2, Notes" }).click();
  await expect.element(screen.getByText("Any notes?")).toHaveFocus();
  await screen.getByRole("button", { name: "Review", exact: true }).click();
  await expect.element(screen.getByText("Everyone")).toBeVisible();
  await expect.element(screen.getByText("Notify teams")).toBeVisible();
  await screen.getByRole("button", { name: "Edit Method" }).click();
  await expect.element(screen.getByText("Which rollout?")).toHaveFocus();
  await expect.element(everyone).toHaveAttribute("aria-pressed", "true");
});

it("picks an option with Alt+1 from the answer box while keeping bare digits typing", async () => {
  // Phones hide the key hints.
  await page.viewport(1280, 800);
  const onToggleOption = vi.fn(() => true);
  await using screen = await render(
    <>
      <button type="button" aria-label="Outside" />
      <div contentEditable data-testid="composer-editor" role="textbox" aria-label="Answer" />
      {panel(onToggleOption)}
    </>,
  );
  const optionButton = screen.getByRole("button", { name: /Incremental/ });
  await expect.element(optionButton.getByText(/^1$/)).toBeVisible();

  screen.getByLabelText("Answer").element().focus();
  await expect.element(optionButton.getByText(/^(?:⌥|Alt\+)1$/)).toBeVisible();

  await userEvent.keyboard("{Alt>}1{/Alt}");
  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(screen.getByLabelText("Answer").element().textContent).toBe("");

  await userEvent.keyboard("{Meta>}1{/Meta}{Alt>}{Shift>}1{/Shift}{/Alt}1");
  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(screen.getByLabelText("Answer").element().textContent).toBe("1");

  screen.getByLabelText("Outside").element().focus();
  await expect.element(optionButton.getByText(/^1$/)).toBeVisible();
});

it.each<{ focus: string; html: string; nested?: boolean; typed: string; toggles: boolean }>([
  {
    focus: "a file editor",
    html: '<div data-focus contenteditable="true"></div>',
    typed: "1",
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus inside a shadow root toggles an option: $toggles",
  async ({ html, nested, typed, toggles }) => {
    const onToggleOption = vi.fn(() => true);
    await using screen = await render(
      <>
        <div data-testid="shadow-host" />
        {panel(onToggleOption)}
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    let root = screen.getByTestId("shadow-host").element().attachShadow({ mode: "open" });
    if (nested)
      root = root.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
    root.innerHTML = html;
    const focused = root.querySelector<HTMLElement>("[data-focus]")!;
    focused.focus();

    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
    expect("value" in focused ? focused.value : focused.textContent).toBe(typed);
  },
);

function PanelWithChatShortcuts({
  composerKeys,
  onToggleOption,
}: {
  composerKeys: string[];
  onToggleOption: (questionId: string, optionValue: string) => boolean;
}) {
  useChatShortcuts({
    enabled: true,
    keybindings: [],
    scriptKeybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
      modelPickerOpen: false,
    }),
    threadFindActive: false,
    composerRef: {
      current: {
        insertTextAtEnd: (key: string) => {
          composerKeys.push(key);
          return true;
        },
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {},
    fallback: () => undefined,
  });
  return (
    <>
      <div tabIndex={0} aria-label="Timeline">
        Timeline
      </div>
      {panel(onToggleOption)}
    </>
  );
}

it("lets active option digits answer the question before type-to-focus types into the composer", async () => {
  const composerKeys: string[] = [];
  const onToggleOption = vi.fn(() => true);
  await using screen = await render(
    <PanelWithChatShortcuts composerKeys={composerKeys} onToggleOption={onToggleOption} />,
  );
  await expect.element(screen.getByText("Incremental")).toBeVisible();

  await userEvent.click(screen.getByLabelText("Timeline"));
  await userEvent.keyboard("12a");

  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(composerKeys).toEqual(["2", "a"]);

  await userEvent.click(screen.getByRole("button", { name: "Collapse request" }));
  await userEvent.click(screen.getByLabelText("Timeline"));
  await userEvent.keyboard("1");

  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(composerKeys).toEqual(["2", "a", "1"]);
});

it("shows the next question from the top after the previous one was scrolled", async () => {
  const tallQuestion = (index: number) => ({
    id: `tall-${index}`,
    header: `Topic ${index + 1}`,
    question: `Question ${index + 1} text`,
    options: Array.from({ length: 12 }, (_, option) => ({
      label: `Option ${index + 1}.${option + 1}`,
      description: "A description long enough to make the card taller than its scroll area.",
    })),
    multiSelect: false,
  });
  const tallPrompt: PendingUserInput = { ...prompt, questions: [tallQuestion(0), tallQuestion(1)] };
  const tallPanel = (questionIndex: number) => (
    <div className="cq-rq-answer">
      <ComposerPendingUserInputPanel
        pendingUserInputs={[tallPrompt]}
        cwd={undefined}
        threadRef={threadRef}
        respondingRequestIds={[]}
        answers={{}}
        questionIndex={questionIndex}
        onToggleOption={vi.fn(() => true)}
        onAdvance={vi.fn()}
        onDismiss={vi.fn()}
      />
    </div>
  );
  await using screen = await render(tallPanel(0));
  await expect.element(screen.getByText("Question 1 text")).toBeVisible();
  const viewport = document.querySelector<HTMLElement>(".cq-rq-page")!;
  expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
  viewport.scrollTop = viewport.scrollHeight;
  expect(viewport.scrollTop).toBeGreaterThan(0);

  await screen.rerender(tallPanel(1));
  await expect.element(screen.getByText("Question 2 text")).toBeInTheDocument();

  const current = document.querySelector<HTMLElement>(".cq-rq-page")!;
  expect(current.scrollTop).toBe(0);
});
