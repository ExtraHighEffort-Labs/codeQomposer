import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import { workflowRunNow, type WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import {
  PROJECT_RELEASE_WORKFLOW,
  ProjectReleaseResult,
  ProjectReleaseReview,
  projectReleaseTag,
  type ProjectId,
  type ProjectReleaseStages,
  type WorkflowQuestion,
  type WorkflowRun,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-react";

import type { Project } from "~/types";

export function workflowRunTitle(run: Pick<WorkflowRun, "workflow" | "title">) {
  return run.workflow === PROJECT_RELEASE_WORKFLOW
    ? run.title.replace(/ · [a-f0-9]{12}$/, "")
    : run.title;
}

export function projectReleaseStepLabel(workflow: string, name: string, resolve: M) {
  if (name.startsWith("@pool:"))
    return workflow === PROJECT_RELEASE_WORKFLOW
      ? resolve(msg("Wait for a release slot"))
      : resolve(msg`Wait for a slot in ${{ pool: name.slice(6) }}`);
  if (workflow !== PROJECT_RELEASE_WORKFLOW) return name;
  switch (name) {
    case "Release plan":
      return resolve(msg("Plan version & changelog"));
    case "Check approved revision":
      return resolve(msg("Check the approved commit"));
    case "Git readiness checks":
      return resolve(msg("Check Git status"));
    case "Local GitHub release draft":
      return resolve(msg("Draft release notes"));
    case "Verify candidate":
      return resolve(msg("Verify release files"));
    case "Confirm local draft":
      return resolve(msg("Save local draft"));
    case "Announcement and clip plan":
      return resolve(msg("Plan the announcement"));
    case "Local website patch":
      return resolve(msg("Prepare website changes"));
  }
  const gate = /^(plan|publish)-[a-f0-9]{64}$/.exec(name)?.[1];
  if (gate === "plan") return resolve(msg("Approve version & changelog"));
  if (gate === "publish") return resolve(msg("Approve release"));
  return name;
}

export function projectReleaseRunNow(node: WorkflowRunNode, resolve: M) {
  const { run } = node;
  // The live list can report a wait before its matching question arrives.
  if (run.status === "waiting" && run.detail && node.questions.length === 0) {
    const label = projectReleaseStepLabel(run.workflow, run.detail, resolve);
    if (label !== run.detail) return label;
  }
  return workflowRunNow(node, resolve);
}

const isReleaseResult = Schema.is(ProjectReleaseResult);

export function projectReleaseDisplayResult(result: WorkflowRun["result"]) {
  const value: unknown = result;
  if (!isReleaseResult(value) || value.url !== null) return result;
  const { url: _, ...summary } = value;
  return summary;
}

export const projectReleaseStorageKey = (
  project: Pick<Project, "environmentId" | "workspaceRoot">,
) => `t3code:release-stages:v1:${derivePhysicalProjectKey(project)}`;

export function releaseStagesForRun(
  stages: ProjectReleaseStages,
  includeExternal: boolean,
): ProjectReleaseStages {
  const publish = includeExternal && stages.draftRelease && stages.publish;
  return {
    ...stages,
    publish,
    uploadAsset: publish && stages.installers && !!stages.uploadAsset,
    websitePr: includeExternal && stages.website && !!stages.websitePr,
  };
}

type ReleaseIdentity = Pick<WorkflowRun, "workflow" | "runId" | "tags">;

export function isProjectRelease(projectId: ProjectId, run: ReleaseIdentity) {
  return (
    run.workflow === PROJECT_RELEASE_WORKFLOW &&
    run.tags?.includes(projectReleaseTag(projectId)) === true
  );
}

const isReviewRequest = Schema.is(Schema.Struct({ data: ProjectReleaseReview }));

export function projectReleaseReview(
  projectId: ProjectId | undefined,
  run: ReleaseIdentity,
  question: Pick<WorkflowQuestion, "runId" | "kind" | "request">,
): ProjectReleaseReview | null {
  if (
    run.workflow !== PROJECT_RELEASE_WORKFLOW ||
    run.runId !== question.runId ||
    !isReviewRequest(question.request)
  ) {
    return null;
  }
  const review = question.request.data;
  return isProjectRelease(review.projectId, run) &&
    (projectId === undefined || review.projectId === projectId) &&
    review.gate === question.kind
    ? review
    : null;
}
