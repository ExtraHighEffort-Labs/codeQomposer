// oxlint-disable-next-line effecttsgo/node-builtin-import -- Question names must be stable across replay without asynchronous work in the workflow body.
import * as NodeCrypto from "node:crypto";

import {
  PROJECT_RELEASE_WORKFLOW,
  clientRpcRequiredScopes,
  WS_METHODS,
  WorkflowRequestError,
  ProjectReleaseArtifact,
  ProjectReleaseResult,
  ProjectReleaseReview,
  ProjectReleaseStartInput,
  projectReleaseInitialTitle,
  projectReleaseTag,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../config.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as T3 from "./api.ts";
import { makeReleaseActions, ReleasePlan } from "./ProjectReleaseStages.ts";
import { WorkflowInputError, type Workflows } from "./Workflows.ts";

const isStart = Schema.is(ProjectReleaseStartInput);
const isReview = Schema.is(ProjectReleaseReview);
const decodeStart = Schema.decodeOption(Schema.fromJsonString(ProjectReleaseStartInput));

// Answers and retries carry a run ID, not the launch options. Trust the journaled request.
export const workflowActionScopes = Effect.fn("ProjectRelease.workflowActionScopes")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
) {
  const [run] = yield* sql<{ workflow: string; input_json: string | null }>`
    SELECT workflow, CASE WHEN workflow = ${PROJECT_RELEASE_WORKFLOW} THEN input_json END AS input_json
    FROM workflow_runs WHERE run_id = ${runId}
  `.pipe(
    Effect.tapError((error) =>
      Effect.logWarning("Workflow authorization lookup failed", error._tag),
    ),
    Effect.mapError(
      () =>
        new WorkflowRequestError({ message: "Cannot check the permissions for this workflow." }),
    ),
  );
  if (!run)
    return yield* new WorkflowRequestError({ message: "The requested run is unavailable." });
  if (run.workflow !== PROJECT_RELEASE_WORKFLOW) return [];
  const launch = decodeStart(run.input_json ?? "");
  if (Option.isNone(launch))
    return yield* new WorkflowRequestError({
      message: "Release details are unavailable. Start a new release.",
    });
  return clientRpcRequiredScopes(WS_METHODS.projectReleaseStart, launch.value);
});
const reviewKey = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String, ProjectReleaseReview])),
);

const workspace = Effect.fn("ProjectRelease.workspace")(function* (
  projects: ProjectService["Service"],
  id: ProjectId,
) {
  const project = yield* projects.getById(id).pipe(
    Effect.tapError((error) =>
      Effect.logDebug("Release project lookup failed", { category: error._tag }),
    ),
    Effect.mapError(
      () => new WorkflowInputError({ problem: "Could not read the release project." }),
    ),
  );
  if (Option.isNone(project) || !project.value.workspaceRoot.trim()) {
    return yield* new WorkflowInputError({ problem: "Choose an active project for this release." });
  }
  return project.value.workspaceRoot;
});

const invalid = ({ stages }: ProjectReleaseStartInput) => {
  if (stages.publish && !stages.draftRelease)
    return "Enable the GitHub release draft before opting in to publication.";
  if (stages.uploadAsset && (!stages.publish || !stages.installers))
    return "Select both publication and the installer stage before attaching a package.";
  if (stages.websitePr && !stages.website)
    return "Prepare the website patch before requesting a website PR.";
  return undefined;
};

export const startProjectRelease = Effect.fn("ProjectRelease.start")(function* (
  workflows: Workflows["Service"],
  input: ProjectReleaseStartInput,
  actions: Pick<Effect.Success<ReturnType<typeof makeReleaseActions>>, "workspace" | "target">,
  sql: SqlClient.SqlClient,
) {
  if (!isStart(input)) {
    return yield* new WorkflowInputError({
      problem: "Check the release stages, version and request ID.",
    });
  }
  const problem = invalid(input);
  if (problem) return yield* new WorkflowInputError({ problem });
  const cwd = yield* actions.workspace(input.projectId);
  const idempotencyKey = `${input.projectId.length}:${input.projectId}:${input.requestId}`;
  if (input.stages.publish || input.stages.websitePr) {
    // Reconnects must reach the engine's original journal even if the account has since changed.
    const [seen] = yield* sql`
      SELECT 1 FROM workflow_runs
      WHERE workflow = ${PROJECT_RELEASE_WORKFLOW} AND idempotency_key = ${idempotencyKey}
      UNION ALL
      SELECT 1 FROM workflow_opened_run_receipts
      WHERE workflow = ${PROJECT_RELEASE_WORKFLOW} AND idempotency_key = ${idempotencyKey}
      LIMIT 1
    `.pipe(
      Effect.tapError((error) => Effect.logWarning("Release history lookup failed", error._tag)),
      Effect.mapError(
        () => new WorkflowInputError({ problem: "Could not check the release history." }),
      ),
    );
    if (!seen) yield* actions.target(cwd);
  }
  return yield* workflows.start(PROJECT_RELEASE_WORKFLOW, input, {
    version: 1,
    idempotencyKey,
  });
});

const approval = Effect.fn("ProjectRelease.approval")(function* (
  runId: string,
  review: ProjectReleaseReview,
) {
  if (!isReview(review)) {
    return yield* T3.stop("Release evidence is incomplete. Prepare a new release.");
  }
  const action =
    review.gate === "plan"
      ? "Approve build"
      : review.stages.publish
        ? review.stages.websitePr
          ? "Publish and open website PR"
          : "Publish to GitHub"
        : review.stages.websitePr
          ? "Open website PR"
          : "Approve local draft";
  const digest = NodeCrypto.createHash("sha256")
    .update(yield* reviewKey([runId, action, review]).pipe(Effect.orDie))
    .digest("hex");
  const answer = yield* T3.ask(`${review.gate}-${digest}`, {
    title: `${action} · ${review.version} at ${review.head.slice(0, 12)}`,
    kind: review.gate,
    data: review,
    choices: ["Stop", action],
  });
  if (
    Option.isNone(answer) ||
    answer.value.choice !== action ||
    !answer.value.answeredBySession?.trim() ||
    !answer.value.answeredBy?.trim() ||
    !answer.value.answeredAt?.trim()
  ) {
    return yield* T3.stop(
      `The ${review.gate} review did not receive approval from a signed-in client.`,
    );
  }
});

export const makeProjectReleaseWorkflow = (
  actions: Effect.Success<ReturnType<typeof makeReleaseActions>>,
) =>
  T3.workflow(
    PROJECT_RELEASE_WORKFLOW,
    {
      version: 1,
      resumeAfter: [],
      payload: ProjectReleaseStartInput,
      returns: ProjectReleaseResult,
      asks: { plan: "Release plan", publish: "Release artifacts" },
    },
    (input, run) =>
      Effect.gen(function* () {
        const { projectId, stages } = input;
        yield* T3.tags([projectReleaseTag(projectId)]);
        const problem = invalid(input);
        if (problem) return yield* T3.stop(problem);
        yield* T3.title(projectReleaseInitialTitle(input));
        return yield* T3.within(
          "release",
          { limit: 1 },
          Effect.gen(function* () {
            const plan = yield* T3.step(
              "Release plan",
              { returns: ReleasePlan },
              actions.plan(input),
            );
            const { head, version, changelog, repository, account } = plan;
            yield* T3.title(`Release ${version} · ${head.slice(0, 12)}`);
            const artifacts: ProjectReleaseArtifact[] = [];
            if (stages.analyze) {
              artifacts.push({ stage: "analyze", title: "Changes", detail: plan.changes });
            }
            artifacts.push({
              stage: "version",
              title: `Changelog for ${version}`,
              detail: changelog,
            });
            if (stages.publish || stages.websitePr) {
              if (!repository || !account)
                return yield* T3.stop(
                  "Missing GitHub destination or account. Prepare a new release.",
                );
              artifacts.push({
                stage: "publish",
                title: "External action after final approval",
                detail:
                  stages.uploadAsset || stages.websitePr
                    ? [
                        `https://github.com/${repository} as @${account} · ${head}`,
                        stages.publish &&
                          `Create tag ${version} and publish the reviewed release text.`,
                        stages.uploadAsset &&
                          "Attach the reviewed package to a draft. Publish only after the upload is verified.",
                        stages.websitePr &&
                          `Create release-notes/${version} and open a draft PR for website/releases/${version}.md against the default branch. No merge or deployment.`,
                      ]
                        .filter(Boolean)
                        .join("\n")
                    : `Create tag ${version} at ${head} and publish the reviewed release text to https://github.com/${repository} as @${account}. No assets, website changes or posts will be uploaded.`,
              });
            }
            const review = { projectId, stages, version, head };
            yield* approval(run.id, { ...review, gate: "plan", artifacts: [...artifacts] });

            yield* T3.step(
              "Check approved revision",
              { returns: Schema.Void },
              actions.verify(plan, artifacts),
            );
            const stage = Effect.fn("ProjectRelease.stage")(function* <E>(
              key: ProjectReleaseArtifact["stage"],
              title: string,
              detail: Effect.Effect<string, E>,
            ) {
              const artifact = yield* T3.step(
                title,
                { returns: ProjectReleaseArtifact },
                Effect.map(detail, (text) => ({ stage: key, title, detail: text })),
              );
              if (artifact.stage !== key || !artifact.detail.trim()) {
                return yield* T3.stop(`Missing evidence for ${title}.`);
              }
              artifacts.push(artifact);
            });
            if (stages.readiness) {
              yield* stage("readiness", "Git readiness checks", actions.readiness(plan));
            }
            if (stages.installers) {
              yield* stage("installers", "Build and verify package", actions.installer(plan));
            }
            if (stages.draftRelease) {
              yield* stage("draftRelease", "Local GitHub release draft", Effect.succeed(changelog));
            }
            if (stages.launch) {
              yield* stage("launch", "Announcement and clip plan", actions.launch(plan));
            }
            if (stages.website) {
              yield* stage("website", "Local website patch", actions.website(plan));
            }
            yield* T3.step(
              "Verify candidate",
              { returns: Schema.Void },
              actions.verify(plan, artifacts),
            );
            yield* approval(run.id, { ...review, gate: "publish", artifacts });

            const result = yield* T3.step(
              stages.publish ? "Publish to GitHub" : "Confirm local draft",
              {
                returns: ProjectReleaseResult,
                retry: { times: 0 },
              },
              Effect.gen(function* () {
                yield* actions.verify(plan, artifacts);
                if (!stages.publish) {
                  return { head, version, outcome: "prepared" as const, url: null };
                }
                const draft = artifacts.find((artifact) => artifact.stage === "draftRelease");
                if (!draft || draft.detail !== changelog || !repository) {
                  return yield* new WorkflowInputError({
                    problem: "The reviewed GitHub draft is missing.",
                  });
                }
                const installer = artifacts.find((artifact) => artifact.stage === "installers");
                if (stages.uploadAsset && !installer)
                  return yield* new WorkflowInputError({
                    problem: "The reviewed package is missing.",
                  });
                const url = yield* actions.publish(
                  plan,
                  draft.detail,
                  stages.uploadAsset ? installer?.detail : undefined,
                );
                return { head, version, outcome: "published" as const, url };
              }),
            );
            if (!stages.websitePr) return result;
            const patch = artifacts.find((artifact) => artifact.stage === "website");
            if (!patch) return yield* T3.stop("The reviewed website patch is missing.");
            const websiteUrl = yield* T3.step(
              "Open website PR",
              { returns: Schema.String, retry: { times: 0 } },
              actions.openWebsitePr(plan, patch.detail),
            );
            return {
              ...result,
              outcome: stages.publish ? ("published" as const) : ("website" as const),
              websiteUrl,
            };
          }),
        );
      }),
  );

export const projectReleaseActions = Effect.gen(function* () {
  const projects = yield* ProjectService;
  const config = yield* ServerConfig;
  return yield* makeReleaseActions((id) => workspace(projects, id), config.stateDir);
}).pipe(Effect.provide(VcsProcess.layer));

export const projectReleaseWorkflow = Effect.map(projectReleaseActions, makeProjectReleaseWorkflow);
