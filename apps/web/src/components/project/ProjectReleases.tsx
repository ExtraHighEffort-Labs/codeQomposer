import { useAtomValue } from "@effect/atom-react";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_PROJECT_RELEASE_STAGES,
  PROJECT_RELEASE_WORKFLOW,
  ProjectReleaseStages,
  ProjectReleaseVersion,
  projectReleaseDefinition,
  type ProjectReleaseStartInput,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, CopyIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useState } from "react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { readLocalStorageValue, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { randomUUID } from "~/lib/utils";
import { projectToolsEnvironment } from "~/state/projectTools";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import type { Project } from "~/types";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import {
  useWorkflowEnvironmentIds,
  useWorkflowsStarting,
} from "../workflows/useWorkflowEnvironmentIds";
import {
  isProjectRelease,
  projectReleaseStorageKey,
  releaseStagesForRun,
} from "./ProjectReleases.logic";
import { ProjectReleasesRun } from "./ProjectReleasesRun";

const validVersion = Schema.is(ProjectReleaseVersion);

export function ProjectReleases({ project }: { project: Project }) {
  const gt = useGT();
  const { environmentId } = project;
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);
  const starting = useWorkflowsStarting(environmentId);
  return (
    <section className="@container/releases min-w-0 space-y-4 text-sm">
      <header className="space-y-1">
        <h2 className="font-serif text-2xl font-semibold tracking-tight">{gt`Releases`}</h2>
        <p className="text-muted-foreground">
          {gt`Review the version and changelog in Needs you, then review the finished artifacts before anything goes live.`}
        </p>
      </header>
      {enabled ? (
        <ReleaseWorkspace
          key={JSON.stringify([projectReleaseStorageKey(project), project.id])}
          project={project}
        />
      ) : starting ? (
        <p role="status">{gt`Connecting to Workflows…`}</p>
      ) : (
        <p>
          {gt`Turn on Workflows for this machine in`}{" "}
          <Link
            className="underline underline-offset-2"
            to="/settings/labs"
          >{gt`Settings → Labs`}</Link>
          .
        </p>
      )}
    </section>
  );
}

function ReleaseWorkspace({ project }: { project: Project }) {
  const gt = useGT();
  const { environmentId } = project;
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const [started, setStarted] = useState<string | null>(null);
  const runs = (live.data?.runs ?? [])
    .filter((run) => isProjectRelease(project.id, run))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const active = runs.find((run) => run.endedAt === null);
  const latest = active ?? runs[0];
  const waiting = started !== null && !runs.some((run) => run.runId === started);
  if (started !== null && !waiting) setStarted(null);
  const selected = waiting ? started : latest?.runId;
  const ready = live.data?.workflows.some((workflow) => workflow.name === PROJECT_RELEASE_WORKFLOW);
  if (live.error || !live.data) {
    return live.error ? (
      <div className="flex flex-wrap items-center gap-2" role="alert">
        <span className="wrap-anywhere">{live.error}</span>
        <Button variant="outline" size="sm" onClick={live.refresh}>{gt`Retry`}</Button>
      </div>
    ) : (
      <p role="status">{gt`Loading releases…`}</p>
    );
  }
  return (
    <div className="grid min-w-0 items-start gap-5 @min-[48rem]/releases:grid-cols-2">
      <div className="min-w-0 space-y-3">
        {!ready && (
          <p role="status">{gt`The built-in release workflow is unavailable on this machine.`}</p>
        )}
        <ReleaseChecklist
          project={project}
          blocked={!ready || !!active || waiting}
          onStarted={setStarted}
        />
      </div>
      <div
        className={
          active || waiting
            ? "min-w-0 space-y-4 @max-[48rem]/releases:order-first"
            : "min-w-0 space-y-4"
        }
      >
        {selected ? (
          <ProjectReleasesRun project={project} runId={selected} snapshot={live.data} />
        ) : (
          <div className="space-y-2 rounded-xl border border-dashed p-4">
            <h3 className="font-medium">{gt`No recent releases`}</h3>
            <p className="text-muted-foreground">{gt`Start with a clean checkout. Workflows saves each step so you can leave and return to your review.`}</p>
          </div>
        )}
        {runs.length > 1 && (
          <div className="space-y-1">
            <h3 className="font-medium">{gt`Recent runs`}</h3>
            {runs
              .filter((run) => run !== latest)
              .slice(0, 5)
              .map((run) => (
                <Link
                  key={run.runId}
                  to="/workflows"
                  search={{ env: environmentId, run: run.runId, detail: "run" }}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border-b py-2 text-xs hover:underline"
                >
                  <bdi className="wrap-anywhere">{run.title}</bdi>
                  <span className="text-muted-foreground">
                    {run.startedAt.slice(0, 10)} · {run.status}
                  </span>
                </Link>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ReleaseChecklist({
  project,
  blocked,
  onStarted,
}: {
  project: Project;
  blocked: boolean;
  onStarted: (id: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const versionId = useId();
  const storageKey = projectReleaseStorageKey(project);
  const [stages, setStages] = useState(() =>
    releaseStagesForRun(
      readLocalStorageValue(storageKey, DEFAULT_PROJECT_RELEASE_STAGES, ProjectReleaseStages),
      false,
    ),
  );
  const [saveFailed, setSaveFailed] = useState(false);
  const [version, setVersion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState(randomUUID);
  const { environmentId } = project;
  const start = useAtomCommand(projectToolsEnvironment.startRelease, { reportFailure: false });
  const tag = version.trim();
  const invalid = tag !== "" && !validVersion(tag);
  const input: ProjectReleaseStartInput = {
    projectId: project.id,
    requestId,
    stages,
    ...(tag ? { version: tag } : {}),
  };
  const canStart = useAtomValue(
    projectToolsEnvironment.startRelease.permissionAtom(environmentId, invalid ? undefined : input),
  );
  const changed = () => {
    setError(null);
    setRequestId(randomUUID());
  };
  const toggle = (key: keyof ProjectReleaseStages, checked: boolean) => {
    changed();
    const next = releaseStagesForRun({ ...stages, [key]: checked }, true);
    setStages(next);
    if (key === "publish" || key === "websitePr" || key === "uploadAsset") return;
    try {
      setLocalStorageItem(storageKey, releaseStagesForRun(next, false), ProjectReleaseStages);
      setSaveFailed(false);
    } catch {
      setSaveFailed(true);
    }
  };
  const prepare = async () => {
    if (blocked || busy || invalid || !canStart) return;
    setBusy(true);
    setError(null);
    const result = await start({ environmentId, input });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(atomCommandFailureMessage(result, m));
      return;
    }
    setStages(releaseStagesForRun(stages, false));
    setVersion("");
    setRequestId(randomUUID());
    onStarted(result.value.runId);
  };
  const stage = (key: keyof ProjectReleaseStages, label: string, hint: string) => (
    <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-md py-1.5 has-disabled:cursor-not-allowed has-disabled:opacity-70">
      <span className="mt-0.5 flex">
        <Checkbox
          checked={stages[key] ?? false}
          disabled={busy || (key === "publish" && !stages.draftRelease)}
          onCheckedChange={(checked) => toggle(key, checked)}
        />
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="font-medium">{label}</span>
        <span className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border bg-card p-4">
        <h3 className="font-semibold">{gt`Release stages`}</h3>
        {blocked && (
          <p
            role="status"
            className="text-xs text-muted-foreground"
          >{gt`Changes here apply to your next release. You can start it when this workflow is available and no release is in progress.`}</p>
        )}
        <div className="space-y-1.5">
          <label
            htmlFor={versionId}
            className="text-xs font-medium"
          >{gt`Version override (optional)`}</label>
          <Input
            size="sm"
            id={versionId}
            placeholder={gt`Suggest the next version`}
            autoComplete="off"
            maxLength={80}
            disabled={busy}
            value={version}
            aria-invalid={invalid}
            aria-describedby={invalid ? versionId + "-error" : undefined}
            onChange={(event) => {
              changed();
              setVersion(event.target.value);
            }}
          />
          {invalid && (
            <p
              id={versionId + "-error"}
              className="text-xs text-destructive-foreground"
            >{gt`Use a version like v1.2.3 or 1.2.3-beta.1.`}</p>
          )}
        </div>
        {stage(
          "analyze",
          gt`Analyze changes since the last tag`,
          gt`Include up to 50 commits. Turn off to use only the latest commit.`,
        )}
        <Gate text={gt`1 · Approve the version and changelog`} />
        <fieldset className="min-w-0">
          <legend className="sr-only">{gt`After plan approval`}</legend>
          {stage(
            "readiness",
            gt`Git readiness checks`,
            gt`Verify the tree and check for whitespace errors and conflict markers.`,
          )}
          {stage(
            "installers",
            gt`Build and verify installer or package`,
            gt`Use a prebuilt installer with dist/release.json, a Debian package layout, or a matching package.json. No project scripts run.`,
          )}
          {stage("draftRelease", gt`Draft GitHub release`, gt`Prepare the release text locally.`)}
          {stage(
            "launch",
            gt`Announcement and launch clip`,
            gt`Draft launch copy, list clips from release-media and create a highlights video during review.`,
          )}
          {stage("website", gt`Website update`, gt`Prepare a local patch for the release page.`)}
        </fieldset>
        <p role="status" className="text-xs text-muted-foreground">
          {saveFailed
            ? gt`Couldn’t save stages on this device. Your choices apply to this run only.`
            : gt`Stage choices are saved for this checkout on this device.`}
        </p>
        <Gate text={gt`2 · Review artifacts and confirm`} />
        {stage(
          "publish",
          gt`Publish to GitHub for this run`,
          stages.draftRelease
            ? gt`Create the tag and publish the reviewed release text after final approval.`
            : gt`Enable the GitHub release draft to opt in.`,
        )}
        {stages.publish &&
          stages.installers &&
          stage(
            "uploadAsset",
            gt`Attach package to this release`,
            gt`Upload the verified file to a GitHub draft and check its checksum before publishing.`,
          )}
        {stages.website &&
          stage(
            "websitePr",
            gt`Open a website PR for this run`,
            gt`After approval, open a draft PR in this repository. Its default branch must still point to the reviewed commit.`,
          )}
        {!canStart && (
          <p role="status">
            {stages.publish || stages.websitePr
              ? gt`GitHub actions require permission to write to source control. Turn them off to prepare locally.`
              : gt`You don’t have permission to prepare a release here.`}
          </p>
        )}
        {error && (
          <p role="alert" className="wrap-anywhere text-destructive-foreground">
            {error}
            {(stages.publish || stages.websitePr) && (
              <>
                {" "}
                <Link
                  className="underline underline-offset-2"
                  to="/settings/source-control"
                  search={{ machine: environmentId }}
                >{gt`Settings → Source Control`}</Link>
              </>
            )}
          </p>
        )}
        <Button
          size="sm"
          disabled={blocked || busy || !canStart || invalid}
          onClick={() => void prepare()}
        >
          {busy ? gt`Starting…` : gt`Prepare a release`} <ArrowRightIcon aria-hidden />
        </Button>
      </div>
      <AdvancedRelease input={input} project={project} invalid={invalid} />
    </div>
  );
}

function Gate({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-xs font-medium">
      <ShieldCheckIcon aria-hidden className="size-4 shrink-0" />
      {text}
    </div>
  );
}

function AdvancedRelease({
  input,
  project,
  invalid,
}: {
  input: ProjectReleaseStartInput;
  project: Project;
  invalid: boolean;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setFailed(true),
    onCopy: () => setFailed(false),
  });
  const source = projectReleaseDefinition({
    ...input,
    stages: releaseStagesForRun(input.stages, false),
  });
  return (
    <details className="min-w-0 space-y-2 text-xs">
      <summary className="cursor-pointer rounded-sm py-1 font-medium focus-visible:outline-2 focus-visible:outline-ring">{gt`Advanced · Workflow definition`}</summary>
      <p className="leading-relaxed text-muted-foreground">
        {gt`Paste this template into a new definition. It keeps both built-in reviews and starts with publishing off. The approval gates protect only the built-in steps. Any code you add runs separately.`}
      </p>
      <pre tabIndex={0} className="max-h-56 overflow-auto rounded-md bg-muted p-3 font-mono">
        {source}
      </pre>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="compact"
          variant="outline"
          disabled={invalid}
          onClick={() => copyToClipboard(source)}
        >
          <CopyIcon aria-hidden /> {isCopied ? gt`Copied` : gt`Copy template`}
        </Button>
        <Link
          to="/workflows"
          search={{ env: project.environmentId, definitions: true }}
          className="underline underline-offset-2"
        >{gt`Open Definitions`}</Link>
      </div>
      {failed && (
        <p role="alert">{gt`Couldn’t copy. Select the template above and copy it manually.`}</p>
      )}
    </details>
  );
}
