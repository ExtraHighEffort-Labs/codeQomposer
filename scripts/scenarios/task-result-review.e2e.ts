// oxlint-disable effecttsgo/node-builtin-import -- A controlled local ACP process writes only its own scenario repository.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { ThreadId } from "@t3tools/contracts";
import { expect } from "e2e";
import { T3_HOME } from "../e2e.config.ts";
import { makeState, runPromise, rpcClient, test, WEB } from "./t3.ts";
import { run } from "./shell.ts";

const fixture = String.raw`
import { createInterface } from "node:readline";
import { appendFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";

const sessionId = "result-review-fixture";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (method === "session/new") {
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    const prompt = params.prompt.filter(part => part.type === "text").map(part => part.text).join("\n");
    let text = "Ready to document the build.";
    if (prompt.includes("Plan revision")) {
      if (prompt.includes("Document the test command.")) {
        await appendFile(new URL("./README.md", import.meta.url), "pnpm test\n");
        text = "Added the test command to README.md.";
      } else {
        execFileSync("git", ["checkout", "build-guide"], { cwd: new URL(".", import.meta.url), windowsHide: true });
        text = "Switched to the branch documenting the build command.";
      }
    }
    send({
      method: "session/update",
      params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } }
    });
    send({ id, result: { stopReason: "end_turn" } });
  } else {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
}`;

test(
  "Review a finished planned run with a patch or explicitly unavailable evidence",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("Build handbook", {
      "README.md": "# Local development\n\nnpm run build\n",
      "review-agent.mjs": fixture,
    });
    const settingsPath = NodePath.join(T3_HOME, "userdata", "settings.json");
    const original = await NodeFSP.readFile(settingsPath, "utf8");
    const settings = JSON.parse(original);
    settings.providerInstances["result-review"] = {
      driver: "acpRegistry",
      displayName: "Review fixture",
      enabled: true,
      config: {
        source: "local",
        commandPath: process.execPath,
        commandArgs: [NodePath.join(project, "review-agent.mjs")],
      },
    };
    const git = (args: string[]) =>
      runPromise(run("git", args, { cwd: project })).then((r) => r.stdout.trim());
    try {
      await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));
      // A plain branch switch changes the recorded README but adds no turn-authored edits.
      await git(["checkout", "-b", "build-guide"]);
      await NodeFSP.writeFile(
        NodePath.join(project, "README.md"),
        "# Local development\n\npnpm build\n",
      );
      await git([
        "-c",
        "user.name=Scenario",
        "-c",
        "user.email=scenario@example.invalid",
        "commit",
        "-am",
        "Document pnpm build",
      ]);
      const buildGuideHead = await git(["rev-parse", "HEAD"]);
      await git(["checkout", "main"]);
      const { cli } = makeState(T3_HOME);
      let id: string | undefined;
      for (let i = 0; i < 8 && !id; i++) {
        const launch = await runPromise(
          cli(
            [
              "thread",
              "start",
              project,
              "Prepare the handbook",
              "--title",
              "Review build instructions",
              "--provider",
              "result-review",
              "--model",
              "default",
              "--wait",
              "--json",
            ],
            [0, 1],
          ),
        );
        if (launch.stdout.includes("threadId")) id = JSON.parse(launch.stdout).threadId;
      }
      if (!id) throw Error("Controlled provider did not start");
      const threadId = ThreadId.make(id);
      const projection = () =>
        runPromise(
          Effect.gen(function* () {
            const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
            return yield* client["orchestration.getThreadProjection"]({ threadId });
          }).pipe(Effect.scoped),
        );
      await browser.setViewport({ width: 1380, height: 1050 });
      await t3.open({ threadId: id });
      await screen.getByRole("button", "Toggle plans panel").tap();
      await screen.getByRole("button", "Create plan").tap();
      await screen
        .getByRole("textbox", "Plan instructions")
        .fill("Document the local build and test workflow.");
      await screen.getByRole("textbox", "Task 1").fill("Document the build command.");
      await screen.getByRole("button", "Add task").tap();
      await screen.getByRole("textbox", "Task 2").fill("Document the test command.");
      await screen.getByRole("button", "Save revision").tap();
      const approve = screen.getByRole("button", "Approve task");
      await approve.first().tap();
      await screen.getByRole("button", "Start task").tap();
      const review = screen.getByRole("button", "Review result", { exact: true });
      await review.tap();
      await expect(screen.getByText("+pnpm build", { exact: false })).toBeVisible();
      await expect(screen.getByText("-npm run build", { exact: false })).toBeVisible();
      // Run 1 seeded the conversation. Run 2 switched branches without editing either tree.
      const conversationDiff = await runPromise(
        Effect.gen(function* () {
          const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
          return yield* client["orchestration.getTurnDiff"]({
            threadId,
            fromTurnCount: 1,
            toTurnCount: 2,
            ignoreWhitespace: false,
          });
        }).pipe(Effect.scoped),
      );
      if (conversationDiff.diff !== "") throw Error("Conversation diff included the branch switch");

      await screen.getByRole("radio", "Accepted").tap();
      await screen
        .getByRole("textbox", "Review note (optional)")
        .fill("The documented build command matches the checkpoint.");
      await app.screenshot("review-captured-changes");
      await screen.getByRole("button", "Record review").tap();
      await expect(
        screen.getByText("The documented build command matches the checkpoint.", { exact: true }),
      ).toBeVisible();
      await expect(screen.getByRole("button", "Revise task")).toHaveCount(0);
      await screen.getByRole("button", "Back to plan").tap();
      await approve.tap();
      await screen.getByRole("button", "Start task").tap();
      await expect(review).toBeVisible({ timeout: 60_000 });
      const before = await projection();
      const last = before.runs.at(-1);
      const cp = before.checkpoints.find(
        (c) => c.id === last?.checkpointId && c.runId === last?.id,
      );
      if (
        !last ||
        last.status !== "completed" ||
        !cp ||
        cp.status !== "ready" ||
        !cp.ref.startsWith("refs/t3/orchestration-v2/checkpoints/")
      )
        throw Error("Missing expected fixture checkpoint");
      // Remove only the second run's capture in this throwaway repo. The first run still has a real diff.
      await git(["update-ref", "-d", cp.ref, await git(["rev-parse", cp.ref])]);
      await review.tap();
      await expect(screen.getByText("Change evidence is unavailable for this run.")).toBeVisible();
      await expect(screen.getByText("No changes between these checkpoints.")).toHaveCount(0);
      await screen.getByRole("radio", "Needs work").tap();
      await screen
        .getByRole("textbox", "Review note (optional)")
        .fill("Verify the test instructions manually.");
      await app.screenshot("review-missing-evidence");
      await screen.getByRole("button", "Record review").tap();
      await expect(screen.getByText("Recorded without change evidence.")).toBeVisible();
      await browser.reload();
      await expect(screen.getByText("Accepted", { exact: true })).toBeVisible();
      await expect(screen.getByText("Needs work", { exact: true })).toBeVisible();
      await app.screenshot("review-decisions-after-reload");
      await screen.getByRole("button", /Review result.*Needs work/).tap();
      await expect(
        screen.getByText("Verify the test instructions manually.", { exact: true }),
      ).toBeVisible();
      if (
        (await projection()).runs.length !== before.runs.length ||
        (await git(["rev-parse", "HEAD"])) !== buildGuideHead ||
        !(await git(["diff", "--", "README.md"])).includes("+pnpm test")
      )
        throw Error("Review changed execution or repository state");

      const revise = screen.getByRole("button", "Revise task");
      const original = screen.getByRole("button", "Original result · Revision 1");
      const secondTask = screen.getByRole("textbox", "Task 2");
      const instructions =
        "Document the test command.\n\nReviewer note\nVerify the test instructions manually.";
      await revise.tap();
      await expect(secondTask).toHaveValue(instructions);
      await expect(screen.getByRole("textbox", "Task 1")).toHaveValue(
        "Document the build command.",
      );
      await app.screenshot("revise-task-draft");

      await secondTask.fill("Unsaved changes to my follow-up");
      await browser.reload();
      await expect(secondTask).toHaveValue("Unsaved changes to my follow-up");
      await expect(original).toBeVisible();
      await original.tap();
      await revise.tap();
      await expect(screen.getByRole("button", "Keep my draft")).toBeVisible();
      await browser.reload();
      await screen.getByRole("button", "Keep my draft").tap();
      await expect(secondTask).toHaveValue("Unsaved changes to my follow-up");

      await screen.getByRole("button", "View saved plan").tap();
      await expect(screen.getByText("Revision 1", { exact: true })).toBeVisible();
      await screen.getByRole("button", /Review result.*Needs work/).tap();
      await revise.tap();
      await screen.getByRole("button", "Replace draft").tap();
      await expect(secondTask).toHaveValue(instructions);
      const edited = "Document the test command. Check pnpm test in a clean checkout.";
      await secondTask.fill(edited);
      await screen.getByRole("button", "Save revision").tap();
      await expect(screen.getByText("Revision 2", { exact: true })).toBeVisible();
      await browser.reload();
      await expect(screen.getByText("Revision 2", { exact: true })).toBeVisible();
      await expect(secondTask).toHaveCount(0);
      await expect(screen.getByRole("button", "Start task")).toHaveCount(0);
      await expect(approve).toHaveCount(2);
      await approve.last().tap();
      await expect(screen.getByRole("button", "Start task")).toBeVisible();
      if ((await projection()).runs.length !== before.runs.length)
        throw Error("Revising or approving started work");
      await screen.getByRole("button", "Start task").tap();
      await expect(review).toBeVisible({ timeout: 60_000 });
      const after = await projection();
      const followUp = after.runs.at(-1);
      if (
        !followUp ||
        after.runs.length !== before.runs.length + 1 ||
        followUp.id === last.id ||
        !followUp.activeAttemptId ||
        followUp.activeAttemptId === last.activeAttemptId ||
        followUp.userMessageId === last.userMessageId
      )
        throw Error("Expected a new run, attempt and approval");
      await browser.reload();
      await review.tap();
      await expect(screen.getByText(followUp.id, { exact: true })).toBeVisible();
      await expect(screen.getByText("Plan revision 2", { exact: false }).last()).toContainText(
        edited,
      );
      await original.tap();
      await expect(screen.getByText(last.id, { exact: true })).toBeVisible();
      await expect(
        screen.getByText("Verify the test instructions manually.", { exact: true }),
      ).toBeVisible();
      await expect(screen.getByText("Recorded without change evidence.")).toBeVisible();
      await expect(revise).toBeVisible();
    } finally {
      await NodeFSP.writeFile(settingsPath, original);
    }
  },
);
