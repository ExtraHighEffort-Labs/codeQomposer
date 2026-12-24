import { expect } from "e2e";
import { test, WEB } from "./t3.ts";

test(
  "Send an assistant plan to an editable draft and protect unsaved work",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("Build checklist");
    const thread = await t3.thread({
      project,
      title: "Review the project setup",
      messages: ["Plan a review of the package and TypeScript configuration."],
      model: "todo-list",
    });
    await t3.open(thread);
    const send = screen.getByRole("button", "Send to Plans", { exact: true });
    const reply = screen.getByText("todo list fixture complete", { exact: true });
    const plan = screen.getByRole("textbox", "Plan instructions");
    const task = (n: number) => screen.getByRole("textbox", `Task ${n}`);
    const close = () => screen.getByRole("button", "Toggle right panel").tap();
    await expect(reply).toBeVisible();
    await reply.hover();
    await send.last().tap();
    await expect(plan).toHaveValue("todo list fixture complete");
    await expect(task(1)).toHaveValue("");
    await task(1).fill("Keep this local task");
    await plan.fill("My unsaved build checklist");
    await close();
    await screen.getByRole("button", "Worked for", { exact: false }).first().tap();
    const sendSteps = send.filter({ hasText: "Send to Plans" }).last();
    await expect(sendSteps).toBeVisible();
    await screen.getByText("Tasks 3/3", { exact: true }).tap();
    await expect(screen.getByText("Inspect package.json", { exact: false }).first()).toBeVisible();
    await app.screenshot("conversation-source");
    await sendSteps.tap();
    await expect(screen.getByRole("button", "Keep my draft")).toBeVisible();
    await app.screenshot("protect-unsaved-draft");
    await screen.getByRole("button", "Keep my draft").tap();
    await expect(plan).toHaveValue("My unsaved build checklist");
    await expect(task(1)).toHaveValue("Keep this local task");
    await close();
    await sendSteps.tap();
    await screen.getByRole("button", "Replace draft").tap();
    await expect(task(1)).toHaveValue("Inspect package.json");
    await expect(task(2)).toHaveValue("Inspect tsconfig.json");
    await expect(task(3)).toHaveValue("Report completion");
    await app.screenshot("imported-task-list");
    await screen.getByRole("button", "Cancel", { exact: true }).tap();
    await expect(screen.getByText("No plan yet", { exact: true })).toBeVisible();
    await close();
    await expect(reply).toBeVisible();
    await sendSteps.tap();
    await expect(task(3)).toHaveValue("Report completion");
    await screen.getByRole("button", "Save revision").tap();
    await expect(screen.getByText("Revision 1", { exact: true })).toBeVisible();
    await expect(screen.getByRole("button", "Approve task")).toHaveCount(3);
    await expect(screen.getByRole("button", "Start task")).toHaveCount(0);
    await screen.getByRole("button", "Approve task").first().tap();
    await screen.getByRole("button", "Start task").tap();
    await expect(screen.getByText("Completed", { exact: true }).last()).toBeVisible({
      timeout: 60_000,
    });
  },
);
