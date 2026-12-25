import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerNextAction } from "./ComposerNextAction";

it("names the agent that receives the next message and what it may do", async () => {
  await using screen = await render(
    <ComposerNextAction
      agent="Claude"
      model="Opus"
      runtimeMode="approval-required"
      working={false}
      followUp="queue"
    />,
  );
  // The explanation waits behind "Send details" until it must be read first.
  const details = screen.getByRole("button", { name: "Send details" });
  await expect.element(page.getByText("Messages go to", { exact: false })).not.toBeVisible();
  await userEvent.click(details);
  const line = page.getByText("Messages go to", { exact: false });
  await expect
    .element(line)
    .toHaveTextContent(
      "Messages go to Claude · Opus. It asks before editing files or running commands.",
    );

  await screen.rerender(
    <ComposerNextAction
      agent="Harness"
      model={null}
      runtimeMode="auto-accept-edits"
      permissions="Commands run without asking."
      working={false}
      followUp="queue"
    />,
  );
  await expect
    .element(line)
    .toHaveTextContent("Messages go to Harness. Commands run without asking.");

  await screen.rerender(
    <ComposerNextAction
      agent="Claude"
      model={null}
      runtimeMode="full-access"
      working
      followUp="queue"
    />,
  );
  await expect
    .element(page.getByText("Claude is working. A new message waits for its next turn."))
    .toBeVisible();

  await screen.rerender(
    <ComposerNextAction
      agent="Claude"
      model={null}
      runtimeMode="full-access"
      working
      followUp="steer"
    />,
  );
  await expect
    .element(page.getByText("Claude is working. A new message joins its current turn."))
    .toBeVisible();

  // Queued messages ahead of a new one are counted.
  await screen.rerender(
    <ComposerNextAction
      agent="Claude"
      model={null}
      runtimeMode="full-access"
      working
      followUp="queue"
      queued={2}
    />,
  );
  await expect
    .element(page.getByText("waits for its next turn", { exact: false }))
    .toHaveTextContent(
      "Claude is working. A new message waits for its next turn. 2 messages are already waiting.",
    );

  // A steer joins the running turn, ahead of messages that already wait for the next one.
  await screen.rerender(
    <ComposerNextAction
      agent="Claude"
      model={null}
      runtimeMode="full-access"
      working
      followUp="steer"
      queued={1}
    />,
  );
  await expect
    .element(page.getByText("joins its current turn", { exact: false }))
    .toHaveTextContent(
      "Claude is working. A new message joins its current turn. One message is already waiting.",
    );

  // Editing a queued message saves it in place instead of sending another.
  await screen.rerender(
    <ComposerNextAction
      agent="Claude"
      model={null}
      runtimeMode="full-access"
      working
      followUp="steer"
      editingQueued
    />,
  );
  await expect
    .element(
      page.getByText(
        "Sending saves your changes to the queued message. It keeps its place in line.",
      ),
    )
    .toBeVisible();

  // One send to several models names each, opens on its own and says where each runs.
  await screen.rerender(
    <ComposerNextAction
      agent="Codex"
      model="GPT-5.4"
      runtimeMode="full-access"
      working={false}
      followUp="queue"
      targets={["Codex · GPT-5.4", "Claude · Opus"]}
    />,
  );
  await expect
    .element(page.getByText("Messages go to", { exact: false }))
    .toHaveTextContent(
      "Messages go to Codex · GPT-5.4 and Claude · Opus in separate worktrees. It can edit files and run commands without asking.",
    );
  await screen.rerender(
    <ComposerNextAction
      agent="Codex"
      model="GPT-5.4"
      runtimeMode="full-access"
      working={false}
      followUp="queue"
      targets={["Codex · GPT-5.4", "Claude · Opus", "Gemini · 3 Pro"]}
    />,
  );
  await expect
    .element(page.getByText("Messages go to", { exact: false }))
    .toHaveTextContent(
      "Messages go to Codex · GPT-5.4, Claude · Opus, and Gemini · 3 Pro, each in its own worktree. It can edit files and run commands without asking.",
    );

  // A blocked send says why first, and the details open to show it.
  await screen.rerender(
    <ComposerNextAction
      agent="Codex"
      model="GPT-5.4"
      runtimeMode="full-access"
      working={false}
      followUp="queue"
      targets={[]}
      blocked="Select at least one model."
    />,
  );
  await expect.element(page.getByText("Select at least one model.")).toBeVisible();
  await expect.element(page.getByText("Messages go to", { exact: false })).not.toBeInTheDocument();

  // Without a ready agent the composer's own placeholder explains what to do.
  await screen.rerender(
    <ComposerNextAction
      agent={null}
      model={null}
      runtimeMode="auto"
      working={false}
      followUp="queue"
    />,
  );
  await expect.element(page.getByText("is working", { exact: false })).not.toBeInTheDocument();
});
