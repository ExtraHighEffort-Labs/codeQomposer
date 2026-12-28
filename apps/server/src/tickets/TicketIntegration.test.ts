import { assert, it } from "@effect/vitest";
import { RunId, ThreadId, type TicketRecord, type TicketState } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { checkSubmission, reviewRange, taskPaths } from "./TicketIntegration.ts";

it.effect(
  "reports a real worktree conflict without touching the index or claiming a dirty Lead merges cleanly",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver;
      const threads = yield* ThreadManagementService;
      const projects = yield* ProjectService;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "swarm-git-" });
      const main = path.join(root, "lead");
      const other = path.join(root, "change");
      const exec = (cwd: string, ...args: string[]) =>
        git
          .execute({ cwd, operation: "test.swarm", args })
          .pipe(Effect.map((v) => v.stdout.trim()));
      const file = "order é.txt";
      assert.deepEqual(taskPaths([file], [file, "footer.txt"], [file, "extra.txt"]), [
        file,
        "extra.txt",
      ]);
      const write = (cwd: string, content: string) =>
        fs.writeFileString(path.join(cwd, file), content + "\n");
      const commit = (cwd: string, msg: string) =>
        exec(
          cwd,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "-m",
          msg,
          "--",
          file,
        );
      yield* fs.makeDirectory(main);
      yield* exec(main, "init", "-b", "main");
      yield* write(main, "original");
      yield* exec(main, "add", "--", file);
      yield* commit(main, "base");
      yield* exec(main, "worktree", "add", "-b", "worker", other);
      yield* write(other, "worker");
      yield* commit(other, "worker");
      const now = yield* DateTime.now;
      const lead = makeThread(ThreadId.make("lead"), now, { worktreePath: main });
      const child = makeThread(ThreadId.make("child"), now, {
        projectId: lead.projectId,
        worktreePath: other,
      });
      const ticket: TicketRecord = {
        id: "T-1",
        title: "Update checkout",
        task: "Update the button",
        checklist: [{ text: "Checkout", done: true }],
        mode: "code",
        isolation: "worktree",
        dependsOn: [],
        status: "reviewing",
        fixes: 0,
        specVersion: 1,
        childThreadId: child.id,
        worktree: other,
        scope: ["checkout"],
      };
      const board: TicketState = {
        threadId: lead.id,
        projectId: lead.projectId,
        runId: RunId.make("plan"),
        revision: 1,
        autoDispatch: true,
        paused: false,
        spec: { version: 1, content: "Checkout" },
        tickets: [ticket],
        messages: [],
        createdAt: DateTime.formatIso(now),
        updatedAt: DateTime.formatIso(now),
      };
      const check = checkSubmission({ board, ticket, projects, threads, git, lead, child });
      const before = yield* check;
      assert.deepEqual(before.integration?.conflicts, []);
      assert.deepEqual(before.integration?.outsideScope, [file]);
      const { headSha, leadSha } = before.integration!;
      const range = (task: TicketRecord) =>
        reviewRange({ threads, git, ticket: task }, main, headSha, headSha);
      const submitted = { ...ticket, integration: before.integration! };
      yield* Effect.flip(range(submitted));
      assert.deepEqual(yield* range({ ...submitted, reviewBaseSha: leadSha }), {
        base: leadSha,
        files: [file],
      });
      yield* write(main, "lead");
      const dirty = yield* check;
      assert.isUndefined(dirty.integration);
      assert.include(dirty.note, "Merge not checked");
      assert.equal(yield* fs.readFileString(path.join(main, file)), "lead\n");
      yield* commit(main, "lead");
      const current = yield* exec(main, "rev-parse", "HEAD");
      yield* Effect.flip(range({ ...submitted, reviewBaseSha: current }));
      const conflict = yield* check;
      assert.deepEqual(conflict.integration?.conflicts, [file]);
      assert.equal(yield* exec(main, "status", "--porcelain"), "");
      assert.equal(yield* exec(main, "rev-parse", "HEAD"), current);
      assert.equal(yield* fs.readFileString(path.join(other, file)), "worker\n");
    }).pipe(Effect.scoped, Effect.provide(makeMcpTestBaseLayer({ name: "swarm-merge" }))),
);
