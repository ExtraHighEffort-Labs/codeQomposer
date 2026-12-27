import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PROJECT_RELEASE_WORKFLOW = "project-release";
export const projectReleaseTag = (projectId: ProjectId) => `project-release:${projectId}`;

export const ProjectReleaseStages = Schema.Struct({
  analyze: Schema.Boolean,
  readiness: Schema.Boolean,
  installers: Schema.Boolean,
  draftRelease: Schema.Boolean,
  launch: Schema.Boolean,
  website: Schema.Boolean,
  publish: Schema.Boolean,
  uploadAsset: Schema.optionalKey(Schema.Boolean),
  websitePr: Schema.optionalKey(Schema.Boolean),
});
export type ProjectReleaseStages = typeof ProjectReleaseStages.Type;

export const DEFAULT_PROJECT_RELEASE_STAGES: ProjectReleaseStages = {
  analyze: true,
  readiness: true,
  installers: false,
  draftRelease: true,
  launch: false,
  website: false,
  publish: false,
};

export const ProjectReleaseVersion = Schema.String.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^v?\d{1,9}\.\d{1,9}\.\d{1,9}[a-z]?(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?$/),
);
export const ProjectReleaseStartInput = Schema.Struct({
  projectId: ProjectId,
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  stages: ProjectReleaseStages,
  version: Schema.optionalKey(ProjectReleaseVersion),
});
export type ProjectReleaseStartInput = typeof ProjectReleaseStartInput.Type;

export const projectReleaseInitialTitle = ({ version }: ProjectReleaseStartInput) =>
  version === undefined ? "Prepare release" : `Release ${version}`;

export const ProjectReleaseStartResult = Schema.Struct({ runId: TrimmedNonEmptyString });
export type ProjectReleaseStartResult = typeof ProjectReleaseStartResult.Type;

export const ProjectReleaseStage = Schema.Literals([
  "analyze",
  "version",
  "readiness",
  "installers",
  "draftRelease",
  "launch",
  "website",
  "publish",
]);
export type ProjectReleaseStage = typeof ProjectReleaseStage.Type;

export const ProjectReleaseArtifact = Schema.Struct({
  stage: ProjectReleaseStage,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  detail: TrimmedNonEmptyString.check(Schema.isMaxLength(24000)),
});
export type ProjectReleaseArtifact = typeof ProjectReleaseArtifact.Type;

export const ProjectReleaseReview = Schema.Struct({
  projectId: ProjectId,
  gate: Schema.Literals(["plan", "publish"]),
  stages: ProjectReleaseStages,
  version: ProjectReleaseVersion,
  head: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)),
  artifacts: Schema.Array(ProjectReleaseArtifact).check(Schema.isMinLength(1)),
});
export type ProjectReleaseReview = typeof ProjectReleaseReview.Type;

export const ProjectReleaseResult = Schema.Struct({
  version: ProjectReleaseVersion,
  head: ProjectReleaseReview.fields.head,
  outcome: Schema.Literals(["prepared", "published", "website"]),
  url: Schema.NullOr(TrimmedNonEmptyString),
  websiteUrl: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ProjectReleaseResult = typeof ProjectReleaseResult.Type;

/** An editable definition delegates the irreversible steps to the versioned server workflow. */
export const projectReleaseDefinition = ({
  projectId,
  stages,
  version,
}: ProjectReleaseStartInput) => {
  const settings = JSON.stringify({ projectId, stages, version }, null, 2);
  return `const settings = ${settings};

T3.workflow(${JSON.stringify("release-" + projectId)}, {
  version: 1,
  payload: Schema.Struct({}),
  returns: Schema.Json,
  resumeAfter: [],
}, (_, run) => Effect.gen(function* () {
  const child = yield* T3.invoke(
    "Release",
    { name: "${PROJECT_RELEASE_WORKFLOW}", version: 1, returns: Schema.Json },
    { ...settings, requestId: run.id },
  );
  if (child.outcome !== "completed") return yield* T3.stop(child.reason);
  return child.value;
}));
`;
};
