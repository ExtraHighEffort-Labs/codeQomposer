import {
  DEFAULT_PROJECT_RELEASE_STAGES,
  EnvironmentId,
  PROJECT_RELEASE_WORKFLOW,
  ProjectId,
  projectReleaseTag,
} from "@t3tools/contracts";
import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import {
  projectReleaseDisplayResult,
  projectReleaseReview,
  projectReleaseStepLabel,
  projectReleaseStorageKey,
  releaseStagesForRun,
} from "./ProjectReleases.logic";

const projectId = ProjectId.make("shop");
const stages = { ...DEFAULT_PROJECT_RELEASE_STAGES, publish: true };

it("keeps the checklist local to a checkout and never restores publication from saved defaults", () => {
  const project = { environmentId: EnvironmentId.make("desktop"), workspaceRoot: "/shop" };
  const key = projectReleaseStorageKey(project);
  expect(
    projectReleaseStorageKey({ ...project, environmentId: EnvironmentId.make("lab") }),
  ).not.toBe(key);
  expect(projectReleaseStorageKey({ ...project, workspaceRoot: "/shop-copy" })).not.toBe(key);
  expect(releaseStagesForRun(stages, false).publish).toBe(false);
  expect(releaseStagesForRun({ ...stages, draftRelease: false }, true).publish).toBe(false);
  expect(releaseStagesForRun(stages, true).publish).toBe(true);
  const external = {
    ...stages,
    installers: true,
    uploadAsset: true,
    website: true,
    websitePr: true,
  };
  expect(releaseStagesForRun(external, false)).toMatchObject({
    installers: true,
    website: true,
    uploadAsset: false,
    websitePr: false,
  });
  expect(releaseStagesForRun({ ...external, website: false }, true)).toMatchObject({
    websitePr: false,
    uploadAsset: true,
  });
  expect(releaseStagesForRun({ ...external, publish: false }, true)).toMatchObject({
    websitePr: true,
    uploadAsset: false,
  });
});

it("only shows a gate for the matching built-in run, project and review kind", () => {
  const run = {
    workflow: PROJECT_RELEASE_WORKFLOW,
    runId: "one",
    tags: [projectReleaseTag(projectId)],
  };
  const review = {
    projectId,
    gate: "publish",
    stages,
    version: "v1.0.1",
    head: "a".repeat(40),
    artifacts: [{ stage: "draftRelease", title: "Local draft", detail: "Fix search" }],
  };
  const question = { runId: run.runId, kind: review.gate, request: { data: review } };
  const digest = "b".repeat(64);
  const approval = `publish-${digest}`;
  expect(projectReleaseStepLabel(run.workflow, `plan-${digest}`, mSource)).toBe(
    "Approve version & changelog",
  );
  expect(projectReleaseStepLabel(run.workflow, approval, mSource)).toBe("Approve release");
  expect(projectReleaseStepLabel("custom", approval, mSource)).toBe(approval);
  expect(projectReleaseStepLabel(run.workflow, "publish-notes", mSource)).toBe("publish-notes");
  const local = { version: review.version, head: review.head, outcome: "prepared", url: null };
  expect(projectReleaseDisplayResult(local)).not.toHaveProperty("url");
  expect(local.url).toBeNull();
  const published = { ...local, outcome: "published", url: "https://github.com/org/repo" };
  expect(projectReleaseDisplayResult(published)).toEqual(published);
  expect(projectReleaseReview(projectId, run, question)).toEqual(review);
  expect(projectReleaseReview(undefined, run, question)).toEqual(review);
  expect(projectReleaseReview(ProjectId.make("other"), run, question)).toBeNull();
  expect(projectReleaseReview(undefined, { ...run, runId: "parent" }, question)).toBeNull();
  expect(
    projectReleaseReview(undefined, run, {
      ...question,
      request: { data: { ...review, projectId: "other" } },
    }),
  ).toBeNull();
  expect(projectReleaseReview(projectId, { ...run, workflow: "custom" }, question)).toBeNull();
  expect(
    projectReleaseReview(projectId, { ...run, tags: ["project-release:shop-copy"] }, question),
  ).toBeNull();
  expect(projectReleaseReview(projectId, run, { ...question, runId: "two" })).toBeNull();
  expect(projectReleaseReview(projectId, run, { ...question, kind: "plan" })).toBeNull();
  expect(
    projectReleaseReview(projectId, run, {
      ...question,
      request: { data: { ...review, projectId: "other" } },
    }),
  ).toBeNull();
});
