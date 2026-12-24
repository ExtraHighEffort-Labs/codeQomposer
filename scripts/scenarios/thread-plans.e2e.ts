import { expect } from "e2e";
import { CommandId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "A saved revision authorizes one task and opens its Replay run",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("Build notes");
    const thread = await t3.thread({
      project,
      title: "Document the local build",
      messages: ["Help me document the local build."],
      model: "multi-turn",
    });
    await t3.open(thread);
    await app.screenshot("conversation");
    await screen.getByRole("button", "Toggle plans panel").tap();
    await screen.getByRole("button", "Create plan").tap();
    await screen
      .getByRole("textbox", "Plan instructions")
      .fill("Document the local build and verify the instructions.");
    await screen.getByRole("textbox", "Task 1").fill("Add the build command to README.md.");
    await screen.getByRole("button", "Add task").tap();
    await screen.getByRole("textbox", "Task 2").fill("Verify the command in a clean checkout.");
    await screen.getByRole("button", "Save revision").tap();
    await expect(screen.getByText("Revision 1", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Edit plan").tap();
    await screen
      .getByRole("textbox", "Task 1")
      .fill("Document the Windows build command in README.md.");
    await app.screenshot("editing-revision");
    await screen.getByRole("button", "Save revision").tap();
    await expect(screen.getByText("Revision 2", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Previous revision").tap();
    await expect(screen.getByText("Revision 1", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Latest revision").tap();
    await expect(screen.getByText("Revision 2", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Toggle right panel").tap();
    await screen.getByRole("button", "Toggle plans panel").tap();
    await screen.getByRole("button", "Approve task").first().tap();
    await expect(screen.getByRole("button", "Start task")).toBeVisible();
    await app.screenshot("approved-task");
    // A second client changes the execution policy after approval.
    await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
        yield* client["orchestration.dispatchCommand"]({
          type: "thread.runtime-mode.set",
          threadId: ThreadId.make(thread.threadId),
          commandId: CommandId.make("plans-scenario-permissions"),
          runtimeMode: "approval-required",
        });
      }).pipe(Effect.scoped),
    );
    await expect(screen.getByText("Approval required", { exact: true })).toBeVisible();
    await app.screenshot("renew-approval");
    await screen.getByRole("button", "Approve again").tap();
    await screen.getByRole("button", "Start task").tap();
    await expect(screen.getByText("Completed", { exact: true }).last()).toBeVisible({
      timeout: 60_000,
    });
    await screen.getByRole("button", "Review result").tap();
    await expect(screen.getByText("Submitted instructions")).toBeVisible();
    await expect(screen.getByText("Plan revision 2", { exact: false }).last()).toBeVisible();
    await expect(screen.getByText("No changes between these checkpoints.")).toBeVisible();
    await expect(screen.getByRole("button", "Record review")).toBeDisabled();
    await app.screenshot("completed-run");
  },
);

test(
  "Reload keeps drafts with their threads and exposes a newer server revision",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("Recovery");
    const first = await t3.thread({
      project,
      title: "First draft",
      messages: ["Prepare the first plan."],
      model: "multi-turn",
    });
    await t3.thread({
      project,
      title: "Second draft",
      messages: ["Prepare the second plan."],
      model: "multi-turn",
    });
    const toggle = screen.getByRole("button", "Toggle plans panel");
    const plan = screen.getByRole("textbox", "Plan instructions");
    const task = screen.getByRole("textbox", "Task 1");
    const cancel = screen.getByRole("button", "Cancel", { exact: true });
    await t3.open(first);
    await toggle.tap();
    await screen.getByRole("button", "Create plan").tap();
    await plan.fill("Local first draft");
    await task.fill("Keep the original instructions.");
    await browser.reload();
    await expect(plan).toHaveValue("Local first draft");
    await expect(task).toHaveValue("Keep the original instructions.");
    await screen.getByText("Second draft", { exact: true }).first().tap();
    await toggle.tap();
    await screen.getByRole("button", "Create plan").tap();
    await expect(plan).toHaveValue("");
    await plan.fill("Independent second draft");
    const secondPath = new URL(await browser.url()).pathname;
    await app.restart();
    await app.open(secondPath);
    await expect(plan).toHaveValue("Independent second draft");

    // A separate authenticated client publishes revision 1 while the first editor is closed.
    const { stdout } = await runPromise(
      makeState(T3_HOME).cli([
        "auth",
        "session",
        "issue",
        "--scope",
        "orchestration:operate",
        "--token-only",
      ]),
    );
    const status = await runPromise(
      HttpClient.execute(
        HttpClientRequest.post(`${app.baseUrl}/api/orchestration/planned-tasks`).pipe(
          HttpClientRequest.bearerToken(stdout.trim()),
          HttpClientRequest.bodyJsonUnsafe({
            operation: "save",
            threadId: first.threadId,
            previousRevision: 0,
            plan: "Saved by another client",
            tasks: [{ id: "1", instructions: "Remote task" }],
          }),
        ),
      ).pipe(
        Effect.map((response) => response.status),
        Effect.provide(FetchHttpClient.layer),
        Effect.scoped,
      ),
    );
    if (status !== 200) throw Error(`Second client save failed (${status})`);
    await screen.getByText("First draft", { exact: true }).first().tap();
    await browser.reload();
    await expect(plan).toHaveValue("Local first draft");
    await expect(task).toHaveValue("Keep the original instructions.");
    await expect(
      screen.getByText("A newer revision is available. Cancel to review it before editing again."),
    ).toBeVisible();
    await expect(screen.getByRole("button", "Save revision")).toBeDisabled();
    await app.screenshot("restored-stale-draft");
    await cancel.tap();
    await browser.reload();
    await expect(screen.getByText("Saved by another client", { exact: true })).toBeVisible();
    await expect(plan).toHaveCount(0);
    await screen.getByText("Second draft", { exact: true }).first().tap();
    await expect(plan).toHaveValue("Independent second draft");
    await cancel.tap();
    await browser.reload();
    await expect(screen.getByText("No plan yet", { exact: true })).toBeVisible();
  },
);
