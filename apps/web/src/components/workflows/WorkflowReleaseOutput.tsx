import {
  ProjectReleaseArtifact,
  ProjectReleaseResult,
  TrimmedNonEmptyString,
  type WorkflowStep,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
  GitCommitHorizontalIcon,
  PackageIcon,
  TagIcon,
} from "lucide-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const isResult = Schema.is(ProjectReleaseResult);
const isArtifact = Schema.is(ProjectReleaseArtifact);
const identity = {
  version: ProjectReleaseResult.fields.version,
  head: ProjectReleaseResult.fields.head,
};
const isPlan = Schema.is(
  Schema.Struct({
    ...identity,
    changelog: TrimmedNonEmptyString,
    changes: Schema.optionalKey(Schema.String),
  }),
);
const decodePackage = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({ ...identity, file: TrimmedNonEmptyString, kind: TrimmedNonEmptyString }),
  ),
);

// The website step returns just the PR URL. Both destinations are built by the GitHub driver.
const websiteLink = /^https:\/\/github\.com\/[\w-]+\/(?!\.{1,2}\/)[\w.-]+\/pull\/[1-9]\d*$/;
const releaseLink =
  /^https:\/\/github\.com\/[\w-]+\/(?!\.{1,2}\/)[\w.-]+\/releases\/tag\/v?\d[\w.-]*$/;

export function isReleaseOutput(result: unknown): boolean {
  return (
    isResult(result) ||
    isArtifact(result) ||
    isPlan(result) ||
    (typeof result === "string" && websiteLink.test(result))
  );
}

export function WorkflowCommit({ head }: { head: string }) {
  const gt = useGT();
  const short = head.slice(0, 7);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Couldn’t copy commit` }),
  });
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="compact"
              aria-label={gt`Copy full commit hash for ${{ commit: short }}`}
              onClick={() => copyToClipboard(head)}
            />
          }
        >
          <GitCommitHorizontalIcon aria-hidden />
          <code>{short}</code>
          {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
        </TooltipTrigger>
        <TooltipPopup variant="code">{head}</TooltipPopup>
      </Tooltip>
      <span className="sr-only" role="status">
        {isCopied && gt`Commit copied`}
      </span>
    </>
  );
}

function ReleaseLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      className="inline-flex min-h-6 items-center gap-1 rounded-sm text-xs font-medium underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {label}
      <ArrowUpRightIcon className="size-3.5" aria-hidden />
    </a>
  );
}

// Commit subjects are arbitrary Git text. Only interpret the headings and bullets we generate.
function ReleaseNotes({ text }: { text: string }) {
  const occurrences = new Map<string, number>();
  const lines = text.split(/\r?\n/).filter(Boolean);
  return (
    <div className="min-w-0 space-y-2 text-sm leading-relaxed wrap-anywhere">
      {lines.map((line) => {
        const occurrence = occurrences.get(line) ?? 0;
        occurrences.set(line, occurrence + 1);
        const key = JSON.stringify([line, occurrence]);
        const change = /^- ([a-f0-9]{4,64}) (.+)$/.exec(line);
        if (change) {
          return (
            <div key={key} className="flex items-baseline gap-2.5">
              <code className="shrink-0 text-xs text-muted-foreground">
                {change[1]?.slice(0, 7)}
              </code>
              <bdi>{change[2]}</bdi>
            </div>
          );
        }
        if (/^(?:#{1,6} |What's new in |Clip plan for |Local clip references at )/.test(line)) {
          return (
            <p key={key} className="font-semibold not-first:pt-2">
              {line.replace(/^#{1,6} /, "")}
            </p>
          );
        }
        return (
          <p key={key} dir="auto">
            {line}
          </p>
        );
      })}
    </div>
  );
}

function ArtifactDetail({ artifact }: { artifact: ProjectReleaseArtifact }) {
  const gt = useGT();
  const { stage, detail } = artifact;
  if (stage === "readiness") {
    const summary = detail
      .replace(/^Verified tree [a-f0-9]{40,64}\.\r?\n/, "")
      .replace(/ in [a-f0-9]{40,64}(?:\.\.[a-f0-9]{40,64})?\./, ".");
    return <ReleaseNotes text={summary} />;
  }
  if (stage === "installers") {
    const decoded = decodePackage(detail);
    if (Option.isSome(decoded)) {
      const pkg = decoded.value;
      return (
        <div className="space-y-2 text-sm wrap-anywhere">
          <div className="flex items-start gap-2 font-medium">
            <PackageIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <bdi dir="ltr">{pkg.file.split(/[\\/]/).at(-1) ?? ""}</bdi>
          </div>
          <p className="text-muted-foreground">{pkg.kind}</p>
          <div className="flex flex-wrap items-center gap-2">
            <bdi>{pkg.version}</bdi>
            <WorkflowCommit head={pkg.head} />
          </div>
        </div>
      );
    }
    if (detail.startsWith("{")) return <p>{gt`Package details unavailable`}</p>;
  }
  if (stage === "website") {
    const patch = /^\+\+\+ b\/([^\r\n]+)\r?\n@@ [^\r\n]+@@\r?\n([\s\S]+)/m.exec(detail);
    if (patch?.[2]) {
      return (
        <div className="space-y-3">
          <code className="block text-xs wrap-anywhere text-muted-foreground">
            {patch[1] ?? ""}
          </code>
          <ReleaseNotes text={patch[2].replace(/^\+/gm, "")} />
        </div>
      );
    }
  }
  if (stage === "launch") {
    const summary = detail
      .replace(/^100644 blob [a-f0-9]+\t/gm, "")
      .replace(/^(Local clip references at [a-f0-9]{7})[a-f0-9]{33,57}$/m, "$1");
    return <ReleaseNotes text={summary} />;
  }
  return <ReleaseNotes text={detail} />;
}

function summaryNotes(result: ProjectReleaseResult, steps: readonly WorkflowStep[]) {
  let draft: string | undefined;
  for (const step of steps) {
    if (step.kind !== "step" || step.status !== "completed") continue;
    const value: unknown = step.result;
    if (isPlan(value) && value.head === result.head && value.version === result.version) {
      return value;
    }
    if (isArtifact(value) && value.stage === "draftRelease") draft = value.detail;
  }
  return draft ? { changelog: draft, changes: undefined } : null;
}

export function WorkflowReleaseOutput({
  result,
  steps,
}: {
  result: unknown;
  steps?: readonly WorkflowStep[] | undefined;
}) {
  const gt = useGT();
  if (isArtifact(result)) return <ArtifactDetail artifact={result} />;
  if (typeof result === "string" && websiteLink.test(result)) {
    return <ReleaseLink href={result} label={gt`View website PR`} />;
  }
  const release = isResult(result) ? result : null;
  const plan = isPlan(result) ? result : null;
  const candidate = release ?? plan;
  if (!candidate) return null;
  const source = release ? summaryNotes(release, steps ?? []) : plan;
  const notes = source?.changelog;
  const changes = source?.changes?.split("\n", 1)[0]?.replace(/^1 commits /, "1 commit ");
  const heading = `## ${candidate.version}\n`;
  const url = release?.url;
  const website = release?.websiteUrl;
  const status = !release
    ? null
    : release.outcome === "published"
      ? gt`Published on GitHub`
      : release.outcome === "website"
        ? gt`Website PR opened`
        : gt`Prepared locally`;

  return (
    <div className="min-w-0 space-y-3 text-sm text-foreground wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <TagIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <bdi className="text-base font-semibold">{candidate.version}</bdi>
        </div>
        <WorkflowCommit key={candidate.head} head={candidate.head} />
      </div>
      {status && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-success/10 px-2 py-1 text-xs font-medium text-success-foreground">
            <CheckIcon aria-hidden className="size-3.5" />
            {status}
          </span>
          {url && releaseLink.test(url) && <ReleaseLink href={url} label={gt`View release`} />}
          {website && websiteLink.test(website) && (
            <ReleaseLink href={website} label={gt`View website PR`} />
          )}
        </div>
      )}
      {notes && (
        <div className="space-y-2.5 border-t border-border/70 pt-3">
          <h4 className="font-semibold">{gt`Changelog`}</h4>
          {changes && <p className="text-xs text-muted-foreground">{changes}</p>}
          <ReleaseNotes text={notes.startsWith(heading) ? notes.slice(heading.length) : notes} />
        </div>
      )}
    </div>
  );
}
