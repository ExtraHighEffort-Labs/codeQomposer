import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_PROJECT_RELEASE_STAGES,
  AuthSourceControlWriteScope,
  PROJECT_RELEASE_WORKFLOW,
  ProjectId,
  ProjectReleaseReview,
  projectReleaseTag,
  projectReleaseDefinition,
} from "@t3tools/contracts";
import type { GitHubReleases } from "@t3tools/source-control-github/server/driver";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import { fromInstances, SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import { VcsProcess, type VcsProcessInput } from "../vcs/VcsProcess.ts";
import {
  makeProjectReleaseWorkflow,
  startProjectRelease,
  workflowActionScopes,
} from "./ProjectRelease.ts";
import { makeReleaseActions } from "./ProjectReleaseStages.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import { loadDefinitions } from "./WorkflowRuntime.ts";
import { Workflows } from "./Workflows.ts";

const head = "a".repeat(40);
const projectId = ProjectId.make("synthetic");
const user = { sessionId: "client", label: "Laptop" };
const request = Schema.Struct({ data: ProjectReleaseReview });

it.effect("only two signed-in approvals for the pinned candidate permit publication", () =>
  Effect.gen(function* () {
    yield* WorkflowsMigration;
    yield* WorkflowSkippedRunsMigration;
    yield* WorkflowRunTagsMigration;
    yield* WorkflowMailSenderMigration;
    yield* WorkflowPoolsMigration;
    yield* WorkflowRunSubjectMigration;
    yield* WorkflowOpenedRunReceiptsMigration;
    yield* WorkflowRunTagIndexMigration;
    yield* WorkflowRunResultPreviewsMigration;

    let current = head;
    let checks = 0;
    const external: Array<Parameters<GitHubReleases["publish"]>[0]> = [];
    const website: Array<Parameters<GitHubReleases["website"]>[0]> = [];
    let selections = 0;
    let eligible = false;
    let origin = "https://example.com/org/repo.git";
    const gitHubReleases: GitHubReleases = {
      account: (repository) => {
        assert.equal(repository, "org/repo");
        selections++;
        return eligible ? Effect.succeed("work") : Effect.fail("account" as const);
      },
      publish: (input) => {
        external.push(input);
        return Effect.succeed("https://github.com/org/repo/releases/tag/v0.0.035");
      },
      website: (input) => {
        website.push(input);
        return Effect.succeed("https://github.com/org/repo/pull/1");
      },
    };
    const driver = { ...fakeSourceControlDriverInstance("github"), gitHubReleases };
    const respond = (input: VcsProcessInput) => {
      const { command, args } = input;
      assert.equal(command, "git", "Publication must never invoke ambient gh");
      if (args.includes("HEAD^{commit}")) return current;
      if (args.includes("describe")) return "v0.0.034c";
      if (args.includes("refs/tags/v0.0.034c^{commit}")) return "b".repeat(40);
      if (args.includes("rev-list")) return "1";
      if (args.includes("--check")) checks++;
      if (args.includes(`${head}^{tree}`)) return "c".repeat(40);
      if (args.includes("--format=%h %s")) return "aaaaaa Improve search";
      if (args.includes("get-url")) return origin;
      return "";
    };
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-release-" }));
    const actions = yield* makeReleaseActions(() => Effect.succeed(root), root).pipe(
      Effect.provideService(SourceControlDrivers, fromInstances([driver])),
      Effect.provideService(VcsProcess, {
        run: (input) =>
          Effect.sync(() => ({
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: respond(input),
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          })),
      }),
    );
    const file = path.join(root, "release.ts");
    yield* fs.writeFileString(
      file,
      projectReleaseDefinition({
        projectId,
        requestId: "local",
        stages: { ...DEFAULT_PROJECT_RELEASE_STAGES, launch: true, website: true },
      }),
    );
    const wrappers = yield* loadDefinitions(file);
    assert.lengthOf(wrappers, 1);
    const agents = WorkflowAgents.of({
      start: ({ key }) => Effect.succeed({ threadId: key, turnId: key }),
      result: () => Effect.succeed({ ending: "completed", detail: "", reply: "Publish to GitHub" }),
      interrupt: () => Effect.succeed("ended"),
    });
    const layer = WorkflowEngine.layer([makeProjectReleaseWorkflow(actions), ...wrappers]).pipe(
      Layer.provide(Layer.succeed(WorkflowAgents, agents)),
    );
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows;
      const start = Effect.fn("test.start")(function* (key: string, publish = true) {
        current = head;
        const before = selections;
        const stages = {
          ...DEFAULT_PROJECT_RELEASE_STAGES,
          publish,
          website: true,
          launch: true,
          installers: key === "missing" || key === "asset",
          websitePr: key === "site" || key === "asset",
          uploadAsset: key === "asset",
        };
        const started = yield* workflows.start(
          key === "local" ? wrappers[0]!.name : PROJECT_RELEASE_WORKFLOW,
          key === "local" ? {} : { projectId, requestId: key, stages },
          { idempotencyKey: key },
        );
        let runId = started.runId;
        if (key === "local") {
          const parent = yield* workflows.waitFor(
            runId,
            (row) => row.status === "waiting" || row.status === "paused",
          );
          assert.equal(parent.status, "waiting", parent.detail ?? "");
          const { children } = yield* workflows.get(runId);
          assert.lengthOf(children ?? [], 1);
          runId = children![0]!.runId;
        }
        const plan = yield* question(runId, "plan");
        assert.equal(selections - before, publish || stages.websitePr ? 1 : 0);
        const required = yield* workflowActionScopes(yield* SqlClient.SqlClient, runId);
        assert.equal(required.includes(AuthSourceControlWriteScope), publish || stages.websitePr);
        assert.equal(plan.data.version, "v0.0.035");
        assert.include(
          plan.data.artifacts.find((a) => a.stage === "version")!.detail,
          "Improve search",
        );
        return { runId, plan };
      });
      const question = Effect.fn("test.question")(function* (runId: string, gate: string) {
        const run = yield* workflows.waitFor(
          runId,
          (row) =>
            row.status === "paused" ||
            row.status === "stopped" ||
            row.detail?.startsWith(`${gate}-`) === true,
        );
        assert.equal(run.status, "waiting", run.detail ?? "Missing release question");
        assert.include(run.tags ?? [], projectReleaseTag(projectId));
        const { questions } = yield* workflows.get(runId);
        assert.lengthOf(questions, 1);
        const { name, request: value } = questions[0]!;
        const { data } = yield* Schema.decodeUnknownEffect(request)(value);
        assert.equal(data.gate, gate);
        return { name, data };
      });

      const sql = yield* SqlClient.SqlClient;
      const prepare = (publish: boolean, websitePr: boolean) =>
        startProjectRelease(
          workflows,
          {
            projectId,
            requestId: publish || websitePr ? "preflight" : "no-remote",
            stages: { ...DEFAULT_PROJECT_RELEASE_STAGES, publish, website: true, websitePr },
          },
          actions,
          sql,
        );
      assert.include((yield* Effect.flip(prepare(true, false))).message, "GitHub origin");
      assert.equal(selections, 0);
      origin = "git@github.com:org/repo.git";
      for (const publish of [true, false]) {
        const error = yield* Effect.flip(prepare(publish, !publish));
        assert.include(error.message, "token override");
      }
      assert.isEmpty(yield* workflows.list());
      origin = "";
      const early = yield* startProjectRelease(
        workflows,
        {
          projectId,
          requestId: "early",
          stages: DEFAULT_PROJECT_RELEASE_STAGES,
          version: "v1.2.3",
        },
        actions,
        sql,
      );
      yield* workflows.cancel(early.runId);
      const cancelled = yield* workflows.get(early.runId);
      assert.equal(cancelled.run.status, "cancelled");
      assert.include(cancelled.run.title, "Release v1.2.3");
      assert.deepStrictEqual(cancelled.run.tags, [projectReleaseTag(projectId)]);
      assert.isFalse(
        (yield* workflowActionScopes(sql, early.runId)).includes(AuthSourceControlWriteScope),
      );
      const local = yield* prepare(false, false);
      yield* question(local.runId, "plan");
      yield* workflows.cancel(local.runId);
      assert.equal(selections, 2);
      origin = "git@github.com:org/repo.git";
      eligible = true;
      const accepted = yield* prepare(true, false);
      yield* question(accepted.runId, "plan");
      eligible = false;
      const beforeReplay = selections;
      assert.deepStrictEqual(yield* prepare(true, false), accepted);
      assert.equal(selections, beforeReplay);
      yield* workflows.cancel(accepted.runId);
      assert.equal((yield* workflows.get(accepted.runId)).run.status, "cancelled");
      eligible = true;

      const forged = yield* start("forged");
      assert.equal(checks, 0);
      yield* workflows.signal(
        { runId: forged.runId, wait: forged.plan.name },
        {
          choice: "Approve build",
          answeredBySession: "fake",
          answeredBy: "Agent",
          answeredAt: "fake",
        },
        { id: "forged" },
      );
      yield* workflows.waitFor(forged.runId, (row) => row.status === "stopped");
      assert.equal(checks, 0);
      const missing = yield* start("missing");
      yield* workflows.answer(missing.runId, missing.plan.name, { choice: "Approve build" }, user);
      const blocked = yield* workflows.waitFor(
        missing.runId,
        (row) => row.status === "paused" || row.detail?.startsWith("publish-") === true,
      );
      assert.equal(blocked.status, "paused");
      assert.lengthOf((yield* workflows.get(missing.runId)).questions, 0);
      yield* workflows.cancel(missing.runId);
      for (const key of ["reject", "signal", "changed", "local", "publish"]) {
        const { runId, plan } = yield* start(key, key !== "local");
        yield* workflows.answer(runId, plan.name, { choice: "Approve build" }, user);
        const review = yield* question(runId, "publish");
        assert.notEqual(review.name, plan.name);
        if (key !== "local") {
          for (const gate of [plan, review]) {
            assert.include(
              gate.data.artifacts.find((item) => item.stage === "publish")!.detail,
              "https://github.com/org/repo as @work",
            );
          }
        }
        assert.deepStrictEqual(
          review.data.artifacts.slice(-4).map((item) => item.stage),
          ["readiness", "draftRelease", "launch", "website"],
        );
        assert.include(review.data.artifacts.at(-1)!.detail, "+++ b/website/releases/v0.0.035.md");
        assert.lengthOf(external, 0);
        if (key === "changed") current = "d".repeat(40);
        const choice =
          key === "reject" ? "Stop" : key === "local" ? "Approve local draft" : "Publish to GitHub";
        const receipt = yield* workflows.answer(
          runId,
          review.name,
          { choice },
          key === "signal" ? undefined : user,
        );
        assert.deepStrictEqual(receipt, { accepted: true, choice });
        const end = yield* workflows.waitFor(
          runId,
          (row) => row.status === "paused" || row.endedAt !== null,
        );
        if (key === "changed") {
          assert.equal(end.status, "paused");
          yield* workflows.cancel(runId);
        } else if (key === "reject" || key === "signal") {
          assert.equal(end.status, "stopped");
        } else {
          assert.equal(end.status, "completed", end.detail ?? "");
          assert.deepInclude(end.result, { outcome: key === "local" ? "prepared" : "published" });
        }
        if (key !== "publish") assert.lengthOf(external, 0);
        if (key === "reject" || key === "publish") {
          const late = choice === "Stop" ? "Publish to GitHub" : "Stop";
          assert.deepStrictEqual(
            yield* workflows.answer(runId, review.name, { choice: late }, user),
            {
              accepted: false,
              choice,
            },
          );
        }
      }
      assert.equal(checks, 6);
      assert.lengthOf(external, 1);
      assert.deepStrictEqual(external[0], {
        repository: "org/repo",
        account: "work",
        version: "v0.0.035",
        head,
        body: "## v0.0.035\n\n- aaaaaa Improve search",
      });
      assert.isEmpty(website);
      const sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
      const dist = path.join(root, "dist");
      yield* fs.makeDirectory(dist);
      yield* fs.writeFileString(
        path.join(dist, "release.json"),
        JSON.stringify({
          version: "v0.0.035",
          head,
          sha256,
          file: "setup.exe",
        }),
      );
      yield* fs.writeFileString(path.join(dist, "setup.exe"), "abc");
      for (const key of ["site", "asset"]) {
        const publish = key === "asset";
        const { runId, plan } = yield* start(key, publish);
        yield* workflows.answer(runId, plan.name, { choice: "Approve build" }, user);
        const review = yield* question(runId, "publish");
        const detail = review.data.artifacts.find((a) => a.stage === "publish")!.detail;
        assert.include(detail, "release-notes/v0.0.035");
        assert.equal(detail.includes("Attach the reviewed package"), publish);
        assert.lengthOf(external, 1);
        assert.lengthOf(website, publish ? 1 : 0);
        const choice = publish ? "Publish and open website PR" : "Open website PR";
        yield* workflows.answer(runId, review.name, { choice }, user);
        const end = yield* workflows.waitFor(
          runId,
          (row) => row.status === "paused" || row.endedAt !== null,
        );
        assert.equal(end.status, "completed", end.detail ?? "");
        assert.deepInclude(end.result, {
          outcome: publish ? "published" : "website",
          websiteUrl: "https://github.com/org/repo/pull/1",
        });
        assert.deepStrictEqual(website.at(-1), external[0]);
      }
      assert.lengthOf(external, 2);
      assert.equal(external.at(-1)?.asset?.sha256, sha256);
      assert.lengthOf(website, 2);
    }).pipe(Effect.provide(layer), Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))));
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        NodeCrypto.layer,
        NodeServices.layer,
      ),
    ),
    Effect.scoped,
  ),
);
