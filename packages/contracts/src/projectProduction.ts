import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { repositoryGroupingKeyOf, type RepositoryIdentity } from "./environment.ts";

// Grouping keys can omit HTTP ports. Production reads must use the exact forge authority.
export function projectProductionRepositoryKey(identity: RepositoryIdentity) {
  const key = repositoryGroupingKeyOf(identity).toLowerCase();
  const remote = identity.origin ? identity.origin.remoteUrl : identity.locator.remoteUrl;
  if (!remote || !/^https?:\/\//iu.test(remote)) return key;
  const url = URL.parse(remote);
  const slash = key.indexOf("/");
  const host = key.slice(0, slash);
  if (!url || slash < 1 || (url.hostname !== host && url.host !== host)) return undefined;
  return url.host + key.slice(slash);
}

export const ProjectProductionIssue = Schema.Literals([
  "project-missing",
  "unsupported-repository",
  "sign-in-required",
  "permission-denied",
  "rate-limited",
  "missing",
  "expired",
  "unavailable",
  "no-baseline",
  "ambiguous",
  "diverged",
  "truncated",
]);
export type ProjectProductionIssue = typeof ProjectProductionIssue.Type;

const issue = Schema.NullOr(ProjectProductionIssue);
const sha = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/i));
const selector = TrimmedNonEmptyString.check(Schema.isMaxLength(255));
const kind = Schema.Literals(["run", "deployment"]);

export const ProjectProductionItem = Schema.Struct({
  kind,
  id: PositiveInt,
  title: Schema.String,
  url: Schema.String,
  sha,
  branch: Schema.NullOr(Schema.String),
  environment: Schema.NullOr(Schema.String),
  status: Schema.String,
  failed: Schema.Boolean,
  createdAt: IsoDateTime,
  issue,
});
export type ProjectProductionItem = typeof ProjectProductionItem.Type;

export const ProjectProductionFeedInput = Schema.Struct({ projectId: ProjectId });
export type ProjectProductionFeedInput = typeof ProjectProductionFeedInput.Type;

export const ProjectProductionFeed = Schema.Struct({
  projectId: ProjectId,
  host: Schema.NullOr(Schema.String),
  repository: Schema.NullOr(Schema.String),
  runs: Schema.Array(ProjectProductionItem),
  deployments: Schema.Array(ProjectProductionItem),
  runsIssue: issue,
  deploymentsIssue: issue,
});
export type ProjectProductionFeed = typeof ProjectProductionFeed.Type;

export const ProjectProductionTarget = Schema.Union([
  Schema.Struct({ kind, id: PositiveInt }),
  Schema.Struct({
    kind: Schema.Literal("alert"),
    sha: Schema.String.check(Schema.isPattern(/^[a-f0-9]{7,40}$/i)),
    environment: Schema.optionalKey(selector),
    branch: Schema.optionalKey(selector),
  }),
]);
export type ProjectProductionTarget = typeof ProjectProductionTarget.Type;

export const ProjectProductionInvestigateInput = Schema.Struct({
  projectId: ProjectId,
  target: ProjectProductionTarget,
});
export type ProjectProductionInvestigateInput = typeof ProjectProductionInvestigateInput.Type;

export const ProjectProductionInvestigation = Schema.Struct({
  projectId: ProjectId,
  host: Schema.NullOr(Schema.String),
  repository: Schema.NullOr(Schema.String),
  item: Schema.NullOr(ProjectProductionItem),
  sha: Schema.NullOr(sha),
  baseSha: Schema.NullOr(sha),
  compareUrl: Schema.NullOr(Schema.String),
  commits: Schema.Array(Schema.Struct({ sha, title: Schema.String, url: Schema.String })),
  commitsTruncated: Schema.Boolean,
  logs: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      text: Schema.String.check(Schema.isMaxLength(8000)),
      truncated: Schema.Boolean,
      issue,
    }),
  ),
  issue,
  logsIssue: issue,
  commitsIssue: issue,
});
export type ProjectProductionInvestigation = typeof ProjectProductionInvestigation.Type;
