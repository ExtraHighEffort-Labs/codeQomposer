import type {
  EnvironmentId,
  ProjectReleaseArtifact,
  ProjectReleaseReview,
  WorkflowQuestion,
  WorkflowRun,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";
import { useProject } from "~/state/entities";
import { WorkflowCommit } from "../workflows/WorkflowReleaseOutput";
import { ProjectReleaseClip } from "./ProjectReleaseClip";
import { projectReleaseReview } from "./ProjectReleases.logic";

export function ReleaseArtifact({ artifact }: { artifact: ProjectReleaseArtifact }) {
  return (
    <details
      className="min-w-0 border-t border-border py-1"
      open={artifact.stage === "publish" || artifact.stage === "version"}
    >
      <summary className="cursor-pointer rounded-sm py-1.5 text-sm font-medium wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring">
        <bdi>{artifact.title}</bdi>
      </summary>
      <pre
        dir="auto"
        className="mb-2 max-h-64 overflow-auto rounded-md bg-muted/60 p-3 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap"
        tabIndex={0}
      >
        {artifact.detail}
      </pre>
      {artifact.stage === "launch" && <ProjectReleaseClip detail={artifact.detail} />}
    </details>
  );
}

export function ReleaseReview({
  review,
  environmentId,
}: {
  review: ProjectReleaseReview;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const project = useProject({ environmentId, projectId: review.projectId });
  const plan = review.gate === "plan";
  const { stages } = review;
  const checks = [
    stages.readiness && gt`Git readiness`,
    stages.installers && gt`Installer or npm package`,
    stages.draftRelease && gt`GitHub draft`,
    stages.launch && gt`Announcement and launch clip`,
    stages.website && gt`Website patch`,
    gt`Verify revision`,
  ].filter(Boolean);
  return (
    <div className="mt-3 min-w-0 space-y-2 rounded-lg border bg-card p-3 text-sm wrap-anywhere">
      <div className="flex items-center gap-2 font-semibold">
        <ShieldCheckIcon aria-hidden className="size-4 shrink-0" />
        {plan ? gt`1 of 2 · Version and changelog` : gt`2 of 2 · Final review`}
      </div>
      <p className="text-xs font-medium">
        <bdi>{project?.title ?? review.projectId}</bdi>
        {project && (
          <bdi className="block text-muted-foreground" dir="ltr">
            {project.workspaceRoot}
          </bdi>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <bdi className="font-mono">{review.version}</bdi>
        <WorkflowCommit head={review.head} />
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {plan
          ? gt`Approval starts the selected preparation steps. You’ll review the results separately.`
          : stages.publish || stages.websitePr
            ? gt`Approval runs the GitHub actions listed below. Review the account, repository and commit first.`
            : gt`Approval finishes this local draft. Nothing will be published.`}
      </p>
      {plan && <p className="text-xs font-medium">{checks.join(" · ")}</p>}
      <div>
        {review.artifacts.map((artifact) => (
          <ReleaseArtifact key={artifact.stage} artifact={artifact} />
        ))}
      </div>
    </div>
  );
}

export function ProjectReleasesReview({
  environmentId,
  run,
  question,
}: {
  environmentId: EnvironmentId;
  run: WorkflowRun | null;
  question: WorkflowQuestion;
}) {
  const review = run && projectReleaseReview(undefined, run, question);
  return review ? <ReleaseReview review={review} environmentId={environmentId} /> : null;
}
