import type {
  ProjectProductionInvestigation,
  ProjectProductionIssue,
  ProjectProductionTarget,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  deploymentItem,
  failed,
  github,
  redact,
  runItem,
  title,
  web,
  type Deployment,
  type DeploymentStatus,
  type Repository,
  type Run,
} from "./ProjectProductionGitHub.ts";

type Issue = ProjectProductionIssue;
type Investigation = Omit<ProjectProductionInvestigation, "projectId" | "host">;
type Logs = Pick<Investigation, "logs" | "logsIssue">;
type Changes = Pick<
  Investigation,
  "baseSha" | "compareUrl" | "commits" | "commitsIssue" | "commitsTruncated"
>;

const noChanges = (commitsIssue: Issue): Changes => ({
  commitsIssue,
  commits: [],
  baseSha: null,
  compareUrl: null,
  commitsTruncated: commitsIssue === "truncated",
});

const noLogs = (logsIssue: Issue): Logs => ({ logsIssue, logs: [] });

export const unavailable = (issue: Issue, repository: string | null): Investigation => ({
  issue,
  repository,
  item: null,
  sha: null,
  ...noChanges(issue),
  ...noLogs(issue),
});

const readLogs = Effect.fn("ProjectProduction.readLogs")(
  function* (repo: Repository, runId: number): Effect.fn.Return<Logs, Issue> {
    const page = yield* github.jobs(repo, runId);
    const failures = page.jobs.filter((job) => failed(job.conclusion));
    const logs = yield* Effect.forEach(
      failures.slice(0, 3),
      (job) => {
        const name = title(job.name);
        return github.log(repo, job.id).pipe(
          Effect.map((response) => {
            if (response.invalidUtf8)
              return { name, text: "", truncated: false, issue: "unavailable" as const };
            const clean = redact(response.body).trim();
            return {
              name,
              text: clean.slice(-8000),
              truncated: response.truncated || clean.length > 8000,
              issue: clean ? null : ("missing" as const),
            };
          }),
          Effect.catch((issue) => Effect.succeed({ name, text: "", truncated: false, issue })),
        );
      },
      { concurrency: 2 },
    );
    const incomplete = failures.length > logs.length || page.total_count > page.jobs.length;
    return {
      logs,
      logsIssue: incomplete
        ? "truncated"
        : logs.length
          ? (logs.find((entry) => entry.issue)?.issue ?? null)
          : "missing",
    };
  },
  Effect.catch((issue) => Effect.succeed(noLogs(issue))),
);

const deploymentLogs = Effect.fn("ProjectProduction.deploymentLogs")(
  function* (
    repo: Repository,
    data: Deployment,
    status: DeploymentStatus | undefined,
  ): Effect.fn.Return<Logs, Issue> {
    // A deployment's log URL may point anywhere. Only extract a local Actions id and verify the SHA.
    const prefix = web(repo).toLowerCase() + "/actions/runs/";
    const url = status?.log_url?.toLowerCase();
    const id = url?.startsWith(prefix)
      ? Number(/^(\d+)(?:[/?#]|$)/u.exec(url.slice(prefix.length))?.[1])
      : 0;
    if (!Number.isSafeInteger(id) || id <= 0) return noLogs("missing");
    const run = yield* github.run(repo, id);
    if (run.id !== id || run.head_sha !== data.sha) return noLogs("missing");
    return yield* readLogs(repo, id);
  },
  Effect.catch((issue) => Effect.succeed(noLogs(issue))),
);

const compare = Effect.fn("ProjectProduction.compare")(
  function* (repo: Repository, baseSha: string, sha: string): Effect.fn.Return<Changes, Issue> {
    const compareUrl = web(repo) + "/compare/" + baseSha + "..." + sha;
    if (baseSha === sha) {
      return { baseSha, compareUrl, commits: [], commitsIssue: null, commitsTruncated: false };
    }
    const result = yield* github.compare(repo, baseSha, sha);
    if (result.status !== "ahead" && result.status !== "identical") return noChanges("diverged");
    const commits = result.commits.slice(0, 30).map((entry) => ({
      sha: entry.sha,
      title: title(entry.commit.message),
      url: web(repo) + "/commit/" + entry.sha,
    }));
    return {
      baseSha,
      compareUrl,
      commits,
      commitsTruncated: result.total_commits > commits.length,
      commitsIssue: null,
    };
  },
  (effect, repo, baseSha, sha) =>
    effect.pipe(
      Effect.catch((issue) =>
        Effect.succeed({
          ...noChanges(issue),
          baseSha,
          compareUrl: web(repo) + "/compare/" + baseSha + "..." + sha,
        }),
      ),
    ),
);

const branchOf = (ref: string) => ref.replace(/^refs\/heads\//u, "");

interface Scope {
  readonly sha: string;
  readonly environment?: string | undefined;
  readonly branch?: string | undefined;
  readonly before?: string | undefined;
  readonly deploymentId?: number | undefined;
}

const changes = Effect.fn("ProjectProduction.changes")(
  function* (repo: Repository, scope: Scope): Effect.fn.Return<Changes, Issue> {
    const history = yield* github.deployments(repo, 30, scope.environment);
    const matching = history
      .filter(
        (entry) =>
          (!scope.environment || entry.environment === scope.environment) &&
          (!scope.branch || branchOf(entry.ref) === branchOf(scope.branch)),
      )
      .toSorted((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
    const exact = matching.filter((entry) => entry.sha === scope.sha);
    const candidates = exact.length ? exact : matching;
    if (!candidates.length) return noChanges(history.length >= 30 ? "truncated" : "no-baseline");
    if (!scope.branch && !scope.environment && !exact.length) return noChanges("no-baseline");
    const environment = scope.environment ?? candidates[0]?.environment;
    const branch = scope.branch ?? candidates[0]?.ref;
    if (
      !branch ||
      candidates.some(
        (entry) => entry.environment !== environment || branchOf(entry.ref) !== branchOf(branch),
      )
    ) {
      return noChanges("ambiguous");
    }
    const before = scope.before ?? exact[0]?.created_at;
    const cutoff = before ? Date.parse(before) : Infinity;
    const targetId = scope.deploymentId ?? (scope.before ? undefined : exact[0]?.id);
    const earlier = matching.filter(
      (entry) =>
        entry.environment === environment &&
        branchOf(entry.ref) === branchOf(branch) &&
        (Date.parse(entry.created_at) < cutoff ||
          (Date.parse(entry.created_at) === cutoff &&
            targetId !== undefined &&
            entry.id < targetId)),
    );
    // Inactive is added automatically when a newer deployment supersedes a successful one.
    for (const entry of earlier.slice(0, 10)) {
      const statuses = yield* github.statuses(repo, entry.id);
      const last = statuses.find(
        (status) => status.state !== "inactive" && Date.parse(status.created_at) <= cutoff,
      );
      if (last?.state === "success") return yield* compare(repo, entry.sha, scope.sha);
      if (!last && statuses.length >= 20) return noChanges("truncated");
    }
    return noChanges(earlier.length > 10 || history.length >= 30 ? "truncated" : "no-baseline");
  },
  Effect.catch((issue) => Effect.succeed(noChanges(issue))),
);

export const investigate = Effect.fn("ProjectProduction.investigateTarget")(
  function* (
    repo: Repository,
    target: ProjectProductionTarget,
  ): Effect.fn.Return<Investigation, Issue> {
    const repository = repo.repository;
    if (target.kind === "alert") {
      const prefix = target.sha.toLowerCase();
      const sha = prefix.length === 40 ? prefix : (yield* github.commit(repo, prefix)).sha;
      if (!sha.startsWith(prefix)) return unavailable("missing", repository);
      return {
        repository,
        sha,
        item: null,
        issue: null,
        ...noLogs("missing"),
        ...(yield* changes(repo, { sha, branch: target.branch, environment: target.environment })),
      };
    }
    if (target.kind === "run") {
      const run: Run = yield* github.run(repo, target.id);
      if (run.id !== target.id) return unavailable("missing", repository);
      const [logs, delta] = yield* Effect.all(
        [
          readLogs(repo, run.id),
          changes(repo, {
            sha: run.head_sha,
            branch: run.head_branch ?? undefined,
            before: run.created_at,
          }),
        ],
        { concurrency: 2 },
      );
      return {
        repository,
        sha: run.head_sha,
        item: runItem(repo, run),
        issue: null,
        ...logs,
        ...delta,
      };
    }
    const data = yield* github.deployment(repo, target.id);
    if (data.id !== target.id) return unavailable("missing", repository);
    const status = yield* github.statuses(repo, data.id).pipe(
      Effect.map((entries) => ({
        latest: entries[0],
        issue: entries.length ? null : ("missing" as const),
      })),
      Effect.catch((issue) => Effect.succeed({ latest: undefined, issue })),
    );
    const [logs, delta] = yield* Effect.all(
      [
        status.issue
          ? Effect.succeed(noLogs(status.issue))
          : deploymentLogs(repo, data, status.latest),
        changes(repo, {
          sha: data.sha,
          branch: data.ref,
          environment: data.environment,
          deploymentId: data.id,
          before: data.created_at,
        }),
      ],
      { concurrency: 2 },
    );
    return {
      repository,
      sha: data.sha,
      item: deploymentItem(repo, data, status.latest, status.issue),
      issue: null,
      ...logs,
      ...delta,
    };
  },
  (effect, repo) =>
    effect.pipe(Effect.catch((issue) => Effect.succeed(unavailable(issue, repo.repository)))),
);
