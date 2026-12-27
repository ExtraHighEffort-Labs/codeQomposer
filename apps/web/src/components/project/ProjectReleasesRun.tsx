import { useAtomValue } from "@effect/atom-react";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { workflowAnswer, workflowRunState } from "@t3tools/client-runtime/workflows";
import {
  ProjectReleaseArtifact,
  ProjectReleaseResult,
  type WorkflowRun,
  type WorkflowRunsSnapshot,
  type WorkflowStep,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import type { Project } from "~/types";
import { Button } from "../ui/button";
import { WorkflowRunTrack } from "../workflows/WorkflowRunProgress";
import {
  isProjectRelease,
  projectReleaseReview,
  projectReleaseRunNow,
} from "./ProjectReleases.logic";
import { ReleaseArtifact, ReleaseReview } from "./ProjectReleasesReview";

const isResult = Schema.is(ProjectReleaseResult);
const isArtifact = Schema.is(ProjectReleaseArtifact);
const isPlan = Schema.is(
  Schema.Struct({ projectId: Schema.String, changelog: Schema.String, version: Schema.String }),
);

export function ProjectReleasesRun({
  project,
  runId,
  snapshot,
}: {
  project: Project;
  runId: string;
  snapshot: WorkflowRunsSnapshot;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = project;
  const query = useEnvironmentQuery(
    serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  const listed = snapshot.runs.find((candidate) => candidate.runId === runId);
  const detail =
    query.data && query.data.run.runId === runId && isProjectRelease(project.id, query.data.run)
      ? query.data
      : null;
  const run = listed ?? detail?.run;
  if (!run || !isProjectRelease(project.id, run)) {
    return query.error ? (
      <p role="alert">{query.error}</p>
    ) : (
      <p role="status">{gt`Waiting for release details…`}</p>
    );
  }
  const questions = listed
    ? snapshot.questions.filter((question) => question.runId === runId)
    : (detail?.questions ?? []);
  const node = { run, questions, children: [] };
  const review = questions[0] && projectReleaseReview(project.id, run, questions[0]);
  const result = detail?.run.result;
  const status = workflowRunState(node, m);
  const summary = isResult(result)
    ? result.outcome === "published"
      ? gt`Published on GitHub`
      : result.outcome === "website"
        ? gt`Website PR opened`
        : gt`Prepared locally`
    : run.status === "running" && run.progress?.step?.kind === "step"
      ? run.progress.step.name
      : projectReleaseRunNow(node, m);
  const steps = detail?.steps ?? [];
  return (
    <div className="min-w-0 space-y-3 rounded-xl border bg-card p-4 wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{run.endedAt ? gt`Latest release` : gt`Current release`}</h3>
        <div className="flex items-center gap-2 text-xs font-medium" role="status">
          <WorkflowRunTrack node={node} /> {status.word}
        </div>
      </div>
      <div>
        <p className="font-medium">
          <bdi>{run.title}</bdi>
        </p>
        {!review && (
          <p className="text-xs text-muted-foreground">
            <bdi>{summary}</bdi>
          </p>
        )}
        {isResult(result) && result.url && (
          <p className="mt-1 text-xs">
            <bdi>{result.url}</bdi>
          </p>
        )}
        {isResult(result) && result.websiteUrl && (
          <p className="mt-1 text-xs">
            {gt`Website PR`} · <bdi>{result.websiteUrl}</bdi>
          </p>
        )}
      </div>
      {query.error && <p role="alert">{query.error}</p>}
      {review ? (
        <ReleaseReview review={review} environmentId={environmentId} />
      ) : (
        steps.map((step) => {
          if (isArtifact(step.result))
            return <ReleaseArtifact key={step.name} artifact={step.result} />;
          if (isPlan(step.result) && step.result.projectId === project.id) {
            return (
              <ReleaseArtifact
                key={step.name}
                artifact={{ stage: "version", title: gt`Changelog`, detail: step.result.changelog }}
              />
            );
          }
          return null;
        })
      )}
      <Decisions steps={steps} />
      <div className="flex flex-wrap items-center gap-2">
        {review && (
          <Button
            size="sm"
            render={
              <Link to="/workflows" search={{ env: environmentId, run: runId, view: "queue" }} />
            }
          >
            {gt`Review in Needs you`}
          </Button>
        )}
        {run.endedAt === null && <ReleaseRunActions key={runId} project={project} run={run} />}
        {run.retired && !run.endedAt && <p>{gt`Restore this workflow version to resume.`}</p>}
        <Button
          size="sm"
          variant="outline"
          render={
            <Link to="/workflows" search={{ env: environmentId, run: runId, detail: "run" }} />
          }
        >
          {gt`Open run`}
        </Button>
      </div>
    </div>
  );
}

function Decisions({ steps }: { steps: readonly WorkflowStep[] }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const answers = steps
    .filter((step) => step.kind === "ask")
    .flatMap((step) => {
      const answer = workflowAnswer(step.result);
      return answer ? [{ ...answer, name: step.name }] : [];
    });
  if (!answers.length) return null;
  return (
    <div className="space-y-1 border-t pt-2 text-xs">
      <h4 className="font-medium">{gt`Review history`}</h4>
      {answers.map((answer) => (
        <p key={answer.name} className="text-muted-foreground">
          <bdi>{answer.choice}</bdi> · <bdi>{answer.answeredBy ?? gt`Unknown reviewer`}</bdi>
          {answer.answeredAt && (
            <>
              {" "}
              ·{" "}
              <time dateTime={answer.answeredAt}>
                {new Date(answer.answeredAt).toLocaleString(locale)}
              </time>
            </>
          )}
          {answer.reason && (
            <span className="block">
              <bdi>{answer.reason}</bdi>
            </span>
          )}
        </p>
      ))}
    </div>
  );
}

function ReleaseRunActions({ project, run }: { project: Project; run: WorkflowRun }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = project;
  const canResume = useAtomValue(serverEnvironment.resumeWorkflowRun.permissionAtom(environmentId));
  const canCancel = useAtomValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId));
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun, { reportFailure: false });
  const cancel = useAtomCommand(serverEnvironment.cancelWorkflowRun, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const act = async (action: "resume" | "cancel") => {
    if (busy || !(action === "cancel" ? canCancel : canResume)) return;
    setBusy(true);
    setFailure(null);
    const updateRun = async () => {
      if (action === "cancel") {
        const confirmed = await requestConfirmDialog(
          gt`Cancel ${{ title: run.title }}? You can’t resume it or undo GitHub actions that already started.`,
          {
            variant: "destructive",
            confirmLabel: gt`Cancel release`,
            cancelLabel: gt`Keep release`,
          },
        );
        if (!confirmed) return;
      }
      const command = action === "cancel" ? cancel : resume;
      const result = await command({ environmentId, input: { runId: run.runId } });
      if (result._tag === "Failure") setFailure(atomCommandFailureMessage(result, m));
    };
    await updateRun().finally(() => {
      setBusy(false);
    });
  };
  return (
    <>
      {run.status === "paused" && !run.retired && (
        <Button
          size="sm"
          disabled={!canResume || busy}
          onClick={() => void act("resume")}
        >{gt`Resume`}</Button>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={!canCancel || busy}
        onClick={() => void act("cancel")}
      >{gt`Cancel release`}</Button>
      {failure && <p role="alert">{failure}</p>}
    </>
  );
}
