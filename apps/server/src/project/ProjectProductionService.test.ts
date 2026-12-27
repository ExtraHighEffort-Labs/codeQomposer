import { assert, describe, it } from "@effect/vitest";
import { ProjectId, SourceControlProviderKind } from "@t3tools/contracts";
import type { GitHubRepositoryReader } from "@t3tools/source-control-github/server/driver";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Drivers from "../sourceControl/builtInDrivers.ts";
import * as Production from "./ProjectProductionService.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const projectId = ProjectId.make("demo");
const head = "a".repeat(40);
const base = "b".repeat(40);
const time = (n: number) => "2026-10-" + String(n).padStart(2, "0") + "T00:00:00Z";
const run = {
  id: 11,
  name: "Build",
  status: "completed",
  conclusion: "failure",
  head_sha: head,
  head_branch: "main",
  created_at: time(10),
};
const deployment = (id: number, sha: string, environment = "production", ref = "main") => ({
  id,
  sha,
  environment,
  ref,
  created_at: time(id),
});
const comparison = {
  status: "ahead",
  total_commits: 1,
  commits: [{ sha: head, commit: { message: "Fix cache\n\nSECRET=private-value" } }],
};
const comparePath = "compare/" + base + "..." + head + "?per_page=30";

function fixture(
  answers: Readonly<Record<string, unknown>>,
  canonicalKey: string | null = "github.com/team/demo",
) {
  const readGitHubRepository: GitHubRepositoryReader = ({ host, repository, path }) => {
    assert.strictEqual(host, "github.com");
    assert.strictEqual(repository, "team/demo");
    assert.isTrue(Object.hasOwn(answers, path), path);
    const data = answers[path];
    if (typeof data === "number") {
      return Effect.fail({ _tag: "GitHubApiResponseError" as const, status: data });
    }
    return Effect.succeed({
      body: typeof data === "string" ? data : JSON.stringify(data),
      truncated: false,
      invalidUtf8: false,
    });
  };
  const driver = { ...fakeSourceControlDriverInstance("github"), readGitHubRepository };
  const unexpected = () => Effect.die("Unexpected project access");
  return Production.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Drivers.SourceControlDrivers, Drivers.fromInstances([driver])),
        Layer.succeed(ProjectService.ProjectService, {
          create: unexpected,
          bootstrap: unexpected,
          update: unexpected,
          delete: unexpected,
          finishClone: unexpected,
          getByWorkspaceRoot: unexpected,
          workspaceScanDirectory: unexpected,
          snapshot: unexpected(),
          listPage: unexpected,
          getShell: unexpected,
          listShells: unexpected,
          topologyRevision: unexpected(),
          getById: (id) =>
            Effect.succeed(
              id !== projectId
                ? Option.none()
                : Option.some({
                    id,
                    title: "demo",
                    workspaceRoot: "/demo",
                    scripts: [],
                    defaultModelSelection: null,
                    createdAt: time(1),
                    updatedAt: time(1),
                    deletedAt: null,
                  }),
            ),
        }),
        Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: (root, options) => {
            assert.strictEqual(root, "/demo");
            if (!canonicalKey) return Effect.succeed(null);
            const upstream = !options?.originOnly;
            return Effect.succeed({
              provider: SourceControlProviderKind.make("github"),
              canonicalKey: upstream ? "github.com/parent/demo" : canonicalKey,
              ...(upstream && { origin: { canonicalKey } }),
              locator: {
                source: "git-remote",
                remoteName: upstream ? "upstream" : "origin",
                remoteUrl: upstream
                  ? "https://github.com/parent/demo.git"
                  : "https://secret@github.com/team/demo.git",
              },
            });
          },
        }),
      ),
    ),
  );
}

describe("ProjectProductionService", () => {
  it.effect(
    "resolves only active project repositories and keeps a readable feed when a scope is missing",
    () =>
      Effect.gen(function* () {
        const service = yield* Production.ProjectProductionService;
        const missing = yield* service.feed({ projectId: ProjectId.make("deleted") });
        assert.strictEqual(missing.runsIssue, "project-missing");
        const input = { projectId, repository: "other/repo", cwd: "/another" };
        const result = yield* service.feed(input);
        assert.strictEqual(result.projectId, projectId);
        assert.strictEqual(result.host, "github.com");
        assert.strictEqual(result.repository, "team/demo");
        assert.strictEqual(result.runsIssue, "permission-denied");
        assert.strictEqual(result.deployments[0]?.failed, true);
        assert.strictEqual(result.deployments[1]?.issue, "permission-denied");
        assert.notInclude(JSON.stringify(result), "secret");
      }).pipe(
        Effect.provide(
          fixture({
            "actions/runs?per_page=20": 403,
            "deployments?per_page=8": [deployment(10, head), deployment(5, base)],
            "deployments/10/statuses?per_page=20": [{ state: "error", created_at: time(10) }],
            "deployments/5/statuses?per_page=20": 403,
          }),
        ),
      ),
  );

  it.effect("keeps a local alert separate from missing projects and GitHub evidence", () =>
    Effect.gen(function* () {
      const service = yield* Production.ProjectProductionService;
      const target = { kind: "alert", sha: head.slice(0, 7) } as const;
      const result = yield* service.investigate({ projectId, target });
      assert.strictEqual(result.issue, "unsupported-repository");
      assert.strictEqual(result.projectId, projectId);
      assert.isNull(result.host);
      assert.isNull(result.repository);
      assert.isNull(result.sha);
      assert.deepStrictEqual(result.logs, []);
      assert.deepStrictEqual(result.commits, []);
      const missing = yield* service.investigate({ projectId: ProjectId.make("deleted"), target });
      assert.strictEqual(missing.issue, "project-missing");
    }).pipe(Effect.provide(fixture({}, null))),
  );

  it.effect("does not let a malformed remote escape the repository path", () =>
    Effect.gen(function* () {
      const service = yield* Production.ProjectProductionService;
      const result = yield* service.feed({ projectId });
      assert.strictEqual(result.runsIssue, "unsupported-repository");
    }).pipe(Effect.provide(fixture({}, "github.com/team/.."))),
  );

  it.effect(
    "bounds and redacts failed jobs independently of expired logs and an ambiguous environment",
    () =>
      Effect.gen(function* () {
        const service = yield* Production.ProjectProductionService;
        const result = yield* service.investigate({
          projectId,
          target: { kind: "run", id: run.id },
        });
        assert.strictEqual(result.commitsIssue, "ambiguous");
        assert.strictEqual(result.logs[0]?.truncated, true);
        assert.strictEqual(result.logs[0]?.text.length, 8000);
        assert.include(result.logs[0]?.text ?? "", "diagnostic");
        assert.strictEqual(result.logs[1]?.issue, "expired");
        assert.notInclude(JSON.stringify(result), "private-value");
      }).pipe(
        Effect.provide(
          fixture({
            "actions/runs/11": run,
            "actions/runs/11/jobs?per_page=100": {
              total_count: 3,
              jobs: [
                { id: 1, name: "success", conclusion: "success" },
                { id: 2, name: "unit", conclusion: "failure" },
                { id: 3, name: "integration", conclusion: "timed_out" },
              ],
            },
            "actions/jobs/2/logs":
              "x".repeat(8200) +
              "\nAuthorization: Bearer private-value\nhttps://example.org/?sig=private-value\nAPI_KEY=private-value\n-----BEGIN PRIVATE KEY-----\nprivate-value\n-----END PRIVATE KEY-----\ndiagnostic",
            "actions/jobs/3/logs": 410,
            "deployments?per_page=30": [deployment(10, head), deployment(9, head, "staging")],
          }),
        ),
      ),
  );

  it.effect(
    "does not attribute older commits to a redeploy and reads only the verified Actions job",
    () =>
      Effect.gen(function* () {
        const service = yield* Production.ProjectProductionService;
        const result = yield* service.investigate({
          projectId,
          target: { kind: "deployment", id: 10 },
        });
        assert.strictEqual(result.baseSha, head);
        assert.deepStrictEqual(result.commits, []);
        assert.strictEqual(result.commitsIssue, null);
        assert.include(result.logs[0]?.text ?? "", "failed again");
        assert.notInclude(JSON.stringify(result), "private-value");
      }).pipe(
        Effect.provide(
          fixture({
            "deployments/10": deployment(10, head),
            "deployments/10/statuses?per_page=20": [
              {
                state: "failure",
                created_at: time(10),
                log_url: "https://github.com/team/demo/actions/runs/11/job/12?token=private-value",
              },
            ],
            "actions/runs/11": run,
            "actions/runs/11/jobs?per_page=100": {
              total_count: 1,
              jobs: [{ id: 12, name: "deploy", conclusion: "failure" }],
            },
            "actions/jobs/12/logs": "command --token private-value\nfailed again",
            "deployments?per_page=30&environment=production": [
              deployment(10, head),
              deployment(9, head),
            ],
            "deployments/9/statuses?per_page=20": [{ state: "success", created_at: time(9) }],
          }),
        ),
      ),
  );

  it.effect(
    "correlates an alert and a failed deployment with the prior successful deployment on the same branch and environment",
    () =>
      Effect.gen(function* () {
        const service = yield* Production.ProjectProductionService;
        const alert = yield* service.investigate({
          projectId,
          target: { kind: "alert", sha: head.slice(0, 7), environment: "production" },
        });
        const failure = yield* service.investigate({
          projectId,
          target: { kind: "deployment", id: 10 },
        });
        for (const result of [alert, failure]) {
          assert.strictEqual(result.projectId, projectId);
          assert.strictEqual(result.host, "github.com");
          assert.strictEqual(result.sha, head);
          assert.strictEqual(result.baseSha, base);
          assert.strictEqual(result.commits[0]?.title, "Fix cache");
          assert.strictEqual(
            result.compareUrl,
            "https://github.com/team/demo/compare/" + base + "..." + head,
          );
          assert.notInclude(JSON.stringify(result), "private-value");
        }
        assert.strictEqual(failure.logsIssue, "missing");
      }).pipe(
        Effect.provide(
          fixture({
            "commits/aaaaaaa": { sha: head },
            "deployments/10": deployment(10, head),
            "deployments/10/statuses?per_page=20": [
              {
                state: "failure",
                created_at: time(10),
                log_url: "https://untrusted.invalid/?token=private-value",
              },
            ],
            "deployments?per_page=30&environment=production": [
              deployment(11, "1".repeat(40)),
              deployment(10, head),
              deployment(9, "2".repeat(40), "staging"),
              deployment(8, "3".repeat(40), "production", "other"),
              deployment(7, "4".repeat(40)),
              deployment(6, "5".repeat(40)),
              deployment(5, base),
            ],
            "deployments/7/statuses?per_page=20": [{ state: "success", created_at: time(12) }],
            "deployments/6/statuses?per_page=20": [{ state: "failure", created_at: time(6) }],
            "deployments/5/statuses?per_page=20": [
              { state: "inactive", created_at: time(11) },
              { state: "success", created_at: time(5) },
            ],
            [comparePath]: comparison,
          }),
        ),
      ),
  );
});
