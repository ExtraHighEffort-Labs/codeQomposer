import * as NodeUtil from "node:util";

import type { ProjectProductionIssue, ProjectProductionItem } from "@t3tools/contracts";
import type { GitHubRepositoryReader } from "@t3tools/source-control-github/server/driver";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const id = Schema.Int.check(Schema.isGreaterThan(0));
const sha = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/i));
const date = Schema.String.check(Schema.makeFilter((value) => Number.isFinite(Date.parse(value))));
const ref = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255));
const run = Schema.Struct({
  id,
  name: Schema.NullOr(Schema.String),
  display_title: Schema.optionalKey(Schema.String),
  head_sha: sha,
  head_branch: Schema.NullOr(ref),
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  created_at: date,
});
const deployment = Schema.Struct({
  id,
  environment: ref,
  sha,
  ref,
  created_at: date,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const status = Schema.Struct({
  state: Schema.String,
  created_at: date,
  log_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const jobs = Schema.Struct({
  total_count: Schema.Int,
  jobs: Schema.Array(
    Schema.Struct({ id, name: Schema.String, conclusion: Schema.NullOr(Schema.String) }),
  ),
});
const comparison = Schema.Struct({
  status: Schema.String,
  total_commits: Schema.Int,
  commits: Schema.Array(Schema.Struct({ sha, commit: Schema.Struct({ message: Schema.String }) })),
});
const runs = Schema.Struct({ workflow_runs: Schema.Array(run) });
const deployments = Schema.Array(deployment);
const statuses = Schema.Array(status);
const commit = Schema.Struct({ sha });

export type Deployment = typeof deployment.Type;
export type DeploymentStatus = typeof status.Type;
export type Run = typeof run.Type;
export type Repository = {
  readonly host: string;
  readonly repository: string;
  readonly read: GitHubRepositoryReader;
};

function issueOf(error: Effect.Error<ReturnType<GitHubRepositoryReader>>): ProjectProductionIssue {
  switch (error._tag) {
    case "GitHubApiAuthenticationError":
    case "GitHubAppSessionError":
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "SettingsSecretUnresolvedError":
      return "sign-in-required";
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return "rate-limited";
    case "GitHubApiNotFoundError":
      return "missing";
    case "GitHubApiResponseError":
      if (error.status === 403) return "permission-denied";
      if (error.status === 410) return "expired";
      if (error.status === 422) return "missing";
      return "unavailable";
    default:
      return "unavailable";
  }
}

const read = (repo: Repository, path: string, maxResponseBytes: number) =>
  repo
    .read({ host: repo.host, repository: repo.repository, path, maxResponseBytes })
    .pipe(Effect.mapError(issueOf));

const json = Effect.fn("ProjectProduction.readJson")(function* <A>(
  repo: Repository,
  path: string,
  schema: Schema.Decoder<A>,
): Effect.fn.Return<A, ProjectProductionIssue> {
  const response = yield* read(repo, path, 2 * 1024 * 1024);
  if (response.truncated) return yield* Effect.fail("truncated" as const);
  const decoded = Schema.decodeOption(Schema.fromJsonString(schema))(response.body);
  if (Option.isNone(decoded) || response.invalidUtf8)
    return yield* Effect.fail("unavailable" as const);
  return decoded.value;
});

export const github = {
  runs: (repo: Repository) => json(repo, "actions/runs?per_page=20", runs),
  run: (repo: Repository, runId: number) => json(repo, "actions/runs/" + runId, run),
  deployments: (repo: Repository, perPage: number, environment?: string) => {
    const params = new URLSearchParams({ per_page: String(perPage) });
    if (environment) params.set("environment", environment);
    return json(repo, "deployments?" + params.toString(), deployments);
  },
  deployment: (repo: Repository, deploymentId: number) =>
    json(repo, "deployments/" + deploymentId, deployment),
  statuses: (repo: Repository, deploymentId: number) =>
    json(repo, "deployments/" + deploymentId + "/statuses?per_page=20", statuses),
  jobs: (repo: Repository, runId: number) =>
    json(repo, "actions/runs/" + runId + "/jobs?per_page=100", jobs),
  log: (repo: Repository, jobId: number) =>
    read(repo, "actions/jobs/" + jobId + "/logs", 512 * 1024),
  commit: (repo: Repository, prefix: string) => json(repo, "commits/" + prefix, commit),
  compare: (repo: Repository, base: string, head: string) =>
    json(repo, "compare/" + base + "..." + head + "?per_page=30", comparison),
};

export const web = (repo: Repository) => "https://" + repo.host + "/" + repo.repository;

export const failed = (state: string | null) =>
  state === "failure" || state === "error" || state === "timed_out" || state === "startup_failure";

export function redact(text: string) {
  return NodeUtil.stripVTControlCharacters(text)
    .replace(/\r\n?/gu, "\n")
    .replace(/[^\P{Cc}\n\t]|\p{Cf}/gu, "")
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
      "[redacted]",
    )
    .replace(/\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s<>"']+/giu, "[url]")
    .replace(
      /\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|ASIA|AIza|eyJ)[\w.-]{8,}/gu,
      "[redacted]",
    )
    .replace(
      /^.*(?:\b(?:basic|bearer)[ \t]+|--[\w-]{0,32}(?:password|token|key|secret|auth|credential|cookie)[ \t]+|(?:auth(?:orization)?|cookie|password|passwd|token|secret|credential|api[_-]?key|private[_-]?key|access[_-]?key|signature|client[_-]?id|connection[_-]?string)[\w-]{0,64}["']?[ \t]*[:=]|::add-mask::).*$/gimu,
      "[redacted]",
    );
}

export const title = (text: string) => redact(text).split("\n", 1)[0]?.trim().slice(0, 240) ?? "";

export function runItem(repo: Repository, data: Run): ProjectProductionItem {
  const state = data.conclusion ?? data.status;
  return {
    kind: "run",
    id: data.id,
    title: title(data.name || data.display_title || "GitHub Actions"),
    url: web(repo) + "/actions/runs/" + data.id,
    sha: data.head_sha,
    branch: data.head_branch && title(data.head_branch),
    environment: null,
    status: title(state),
    failed: failed(state),
    createdAt: data.created_at,
    issue: null,
  };
}

export function deploymentItem(
  repo: Repository,
  data: Deployment,
  latest: DeploymentStatus | undefined,
  issue: ProjectProductionIssue | null,
): ProjectProductionItem {
  const state = latest?.state ?? "unknown";
  return {
    kind: "deployment",
    id: data.id,
    title: title(latest?.description || data.description || data.environment),
    url: web(repo) + "/deployments",
    sha: data.sha,
    branch: data.ref === data.sha ? null : title(data.ref),
    environment: title(data.environment),
    status: title(state),
    failed: failed(state),
    createdAt: data.created_at,
    issue,
  };
}
