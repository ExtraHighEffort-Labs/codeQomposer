import { expect } from "e2e";
import { isPlanProposalMessage, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "Refine an archive filter in conversation and explicitly start one reviewed task",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("Project library");
    const thread = await t3.thread({
      project,
      title: "Find archived projects",
      messages: ["Which projects are visible today?"],
      model: "conversation-plan",
    });
    const inspect = () =>
      runPromise(
        Effect.gen(function* () {
          const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
          return yield* client["orchestration.getThreadProjection"]({
            threadId: ThreadId.make(thread.threadId),
          });
        }).pipe(Effect.scoped),
      );
    await t3.open(thread);
    const initialRuns = (await inspect()).runs.length;
    const button = (name: string) => screen.getByRole("button", name, { exact: true });
    const chat = screen.getByRole("textbox").first();
    const send = async (request: string) => {
      await expect(chat).toContainText("/draft-plan");
      await chat.press("End");
      await chat.pressSequentially(" " + request);
      await chat.press("Enter");
    };
    await expect(
      screen.getByText("The project list currently shows active projects.", { exact: true }),
    ).toBeVisible();
    await button("Toggle plans panel").tap();
    await button("Plan in chat").tap();
    await send("Let me switch between active and archived projects and explain an empty archive.");
    await expect(button("Edit proposal")).toBeVisible({ timeout: 60000 });
    await expect(button("Approve task")).toHaveCount(0);
    await app.screenshot("01-conversation-proposal");
    await button("Edit proposal").tap();
    const task = screen.getByRole("textbox", "Task 1");
    await expect(task).toHaveValue(
      "Add an Archived filter next to Active in the project list.\nDone when: selecting Archived shows only archived projects and Active restores the active list.",
    );
    await screen
      .getByRole("textbox", "Plan instructions")
      .fill("Archive filtering for the project library.");
    await button("Save revision").tap();
    await expect(screen.getByText("Revision 1", { exact: true })).toBeVisible();
    await button("Refine in chat").tap();
    await send(
      "Keep the filter when returning to a workspace, but reset it when switching workspaces.",
    );
    const previous = screen.getByText("Previous instructions", { exact: true });
    await expect(previous).toBeVisible({ timeout: 60000 });
    await previous.tap();
    await expect(button("Approve task")).toHaveCount(2);
    await expect(button("Start task")).toHaveCount(0);
    await app.screenshot("02-review-refinement");
    await button("Edit proposal").tap();
    await expect(task).toHaveValue(
      "Add an Archived filter next to Active. Keep the selected filter when returning to the same workspace and reset it when switching workspaces.\nDone when: returning restores Archived, switching workspaces restores Active, and each list contains only matching projects.",
    );
    await button("Save revision").tap();
    await expect(screen.getByText("Revision 2", { exact: true })).toBeVisible();
    await button("Approve task").first().tap();
    await expect(button("Start task")).toBeVisible();
    await expect(button("Review result")).toHaveCount(0);
    const beforeStart = await inspect();
    const requests = beforeStart.messages.filter((m) => isPlanProposalMessage(m.id));
    if (
      beforeStart.runs.length !== initialRuns + 2 ||
      requests.length !== 2 ||
      requests[1]?.context?.planBasis?.revision !== 1 ||
      requests[1]?.context?.planBasis?.plan !== "Archive filtering for the project library."
    ) {
      throw new Error(
        "Expected exactly two proposal turns and the edited, saved plan as refinement context.",
      );
    }
    await button("Start task").tap();
    await expect(button("Review result")).toBeVisible({ timeout: 60000 });
    await button("Review result").tap();
    await expect(screen.getByText("Submitted instructions", { exact: true })).toBeVisible();
    await expect(
      screen
        .getByText(
          "Add an Archived filter next to Active. Keep the selected filter when returning to the same workspace and reset it when switching workspaces.\nDone when: returning restores Archived, switching workspaces restores Active, and each list contains only matching projects.",
          { exact: false },
        )
        .last(),
    ).toBeVisible();
    await expect(
      screen.getByText("The controlled archive-filter task finished.", { exact: true }).last(),
    ).toBeVisible();
    if ((await inspect()).runs.length !== beforeStart.runs.length + 1)
      throw new Error("Expected one task run after Start.");
    await app.screenshot("03-approved-task-result");
  },
);
