import "./RunsRecovery.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useGT, plural, part } from "gt-react";
import {
  ArrowUpRight,
  Camera,
  Check,
  Circle,
  CircleAlert,
  FileCode,
  LoaderCircle,
  Play,
  RotateCw,
} from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatShortTimestamp } from "../../timestampFormat";
import type { ModelResultCheck, ModelResultFile } from "../chat/modelResult.logic";
import { usePreviewVersionImage } from "../preview/usePreviewVersions";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderMark, RunArt } from "./RunArt";
import type { RunAttempt, RunItem, RunStep, RunsView } from "./types";

type GT = ReturnType<typeof useGT>;

const ENGLISH_LIST = new Intl.ListFormat("en-US", { style: "long", type: "conjunction" });
const PIER_CENTER_X = 334;
const PIER_DONE_SLOTS: Readonly<Record<number, readonly number[]>> = {
  1: [180],
  2: [118, 238],
  3: [66, 158, 250],
};
const PIER_PENDING_SLOTS: Readonly<Record<number, readonly number[]>> = {
  1: [498],
  2: [454, 546],
  3: [422, 500, 578],
};

function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? filePath;
}

function truncateLabel(value: string, maxChars: number): string {
  const normalized = value.trim().replace(/\s+/g, " ");
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

function resolveModelLabel(
  entry: ProviderInstanceEntry | undefined,
  rawModel: string,
  fallbackLabel?: string,
): string {
  const trimmed = rawModel.trim();
  if (!trimmed) return fallbackLabel ?? "";
  const matched = entry?.models.find((model) => model.slug === trimmed)?.name?.trim();
  if (matched) return matched;
  return formatModelSlugName(trimmed) || fallbackLabel || trimmed;
}

function resolveAccountMeta(
  entry: ProviderInstanceEntry | undefined,
  displayName: string,
): string | null {
  if (!entry) return null;
  const candidate = entry.snapshot.auth.label?.trim() || entry.snapshot.badgeLabel?.trim() || null;
  if (!candidate) return null;
  return candidate.toLowerCase() === displayName.trim().toLowerCase() ? null : candidate;
}

function collectPendingEvidence(attempt: RunAttempt | null): readonly string[] {
  if (!attempt) return [];
  const seen = new Set<string>();
  const items: string[] = [];
  const push = (raw: string) => {
    const text = raw.trim();
    const key = text.toLowerCase();
    if (!text || seen.has(key)) return;
    seen.add(key);
    items.push(text);
  };
  for (const item of attempt.pending) push(item);
  for (const step of attempt.steps) {
    if (step.status === "pending") push(step.title);
  }
  return items;
}

function collectDoneLabels(attempt: RunAttempt | null): readonly string[] {
  if (!attempt) return [];
  const labels = attempt.steps
    .filter((step) => step.status === "done")
    .map((step) => step.title.trim())
    .filter(Boolean);
  const lastFileName = attempt.lastFile ? baseName(attempt.lastFile) : null;
  if (lastFileName) {
    const lower = lastFileName.toLowerCase();
    const alreadyShown = labels.slice(-3).some((label) => label.toLowerCase().includes(lower));
    if (!alreadyShown) labels.push(lastFileName);
  }
  return labels.slice(-3).map((label) => truncateLabel(label, 16));
}

function computeFileDiffTotals(
  files: readonly ModelResultFile[],
  moreFiles: number,
): { readonly additions: number; readonly deletions: number } | null {
  if (files.length === 0 || moreFiles > 0) return null;
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    if (file.additions === null || file.deletions === null) return null;
    additions += file.additions;
    deletions += file.deletions;
  }
  return { additions, deletions };
}

function keyRecentSteps(
  steps: readonly RunStep[],
): readonly { readonly key: string; readonly step: RunStep }[] {
  const counts = new Map<string, number>();
  return steps.slice(-4).map((step) => {
    const base = `${step.status}:${step.at ?? ""}:${step.title}`;
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return { key: seen === 1 ? base : `${base}#${seen}`, step };
  });
}

function summarizeChecks(gt: GT, checks: readonly ModelResultCheck[] | undefined): string | null {
  if (!checks || checks.length === 0) return null;
  const passed = checks.filter((check) => check.status === "passed").length;
  return gt`${{ passed: passed.toLocaleString() }} of ${{ total: checks.length.toLocaleString() }} checks passed`;
}

function otherStatusHeading(gt: GT, item: RunItem): string {
  switch (item.status) {
    case "ready":
      return gt`${{ agent: item.agent }} result stays ready`;
    case "working":
      return gt`${{ agent: item.agent }} keeps working`;
    case "needs":
      return gt`${{ agent: item.agent }} still needs you`;
    case "stopped":
      return gt`${{ agent: item.agent }} stays paused`;
  }
}

function otherRunMeta(gt: GT, item: RunItem): string {
  const parts: string[] = [];
  if (item.shell.branch) parts.push(item.shell.branch);
  const result = item.current?.row.result;
  if (result?.filesReported) {
    const totalFiles = result.files.length + result.moreFiles;
    if (totalFiles > 0) {
      parts.push(
        gt`${plural(
          { count: totalFiles },
          {
            one: part`${{ formatted: totalFiles.toLocaleString() }} file`,
            other: part`${{ formatted: totalFiles.toLocaleString() }} files`,
          },
        )}`,
      );
    }
  }
  const checksText = summarizeChecks(gt, result?.checks);
  if (checksText) parts.push(checksText);
  return parts.join(" · ");
}

function pickPrimaryOther(others: readonly RunItem[]): RunItem | null {
  return (
    others.find((run) => run.picked) ??
    others.find((run) => run.status === "ready") ??
    others[0] ??
    null
  );
}

function PierTrack({
  doneLabels,
  pendingLabels,
  pillLabel,
}: {
  doneLabels: readonly string[];
  pendingLabels: readonly string[];
  pillLabel: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const skyId = `${uid}-sky`;
  const seaId = `${uid}-sea`;
  const lampId = `${uid}-lamp`;
  const shadowId = `${uid}-shadow`;

  const donePositions = PIER_DONE_SLOTS[doneLabels.length] ?? [];
  const pendingPositions = PIER_PENDING_SLOTS[pendingLabels.length] ?? [];
  const safePillLabel = truncateLabel(pillLabel, 28);
  const pillWidth = Math.min(248, Math.max(104, Math.round(safePillLabel.length * 6.4 + 26)));
  const pillX = PIER_CENTER_X - pillWidth / 2;

  return (
    <div data-part="track">
      <svg width="664" height="168" viewBox="0 0 664 168" aria-hidden="true">
        <defs>
          <linearGradient id={skyId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--rr-sky-0)" />
            <stop offset="0.7" stopColor="var(--rr-sky-1)" />
            <stop offset="1" stopColor="var(--rr-sky-2)" />
          </linearGradient>
          <linearGradient id={seaId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--rr-sea-0)" />
            <stop offset="1" stopColor="var(--rr-sea-1)" />
          </linearGradient>
          <radialGradient id={lampId}>
            <stop offset="0" stopColor="var(--rr-lamp-glow-0)" stopOpacity="0.95" />
            <stop offset="1" stopColor="var(--rr-lamp-glow-1)" stopOpacity="0" />
          </radialGradient>
          <filter id={shadowId} x="-5%" y="-20%" width="110%" height="150%">
            <feGaussianBlur in="SourceAlpha" stdDeviation="1.5" />
            <feOffset dy="1.5" result="offset" />
            <feFlood floodColor="var(--rr-pier-shadow)" floodOpacity="0.28" />
            <feComposite in2="offset" operator="in" />
            <feMerge>
              <feMergeNode />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <rect width="664" height="168" fill={`url(#${skyId})`} />
        <circle cx="560" cy="96" r="34" fill="var(--rr-sun-glow)" opacity="0.5" />
        <circle cx="560" cy="96" r="20" fill="var(--rr-sun)" />
        <path
          d="M40 40a10 10 0 0 1 18-5a9 9 0 0 1 15 3h-33ZM470 30a9 9 0 0 1 16-4a8 8 0 0 1 13 2h-29Z"
          fill="var(--rr-cloud)"
          opacity="0.9"
        />
        <path
          d="M200 34q4-4 8 0q4-4 8 0M222 26q3-3 6 0q3-3 6 0"
          stroke="var(--rr-bird)"
          strokeWidth="1.2"
          fill="none"
        />
        <path d="M0 104q60-8 120-2t140 0t160-4t244 2V168H0Z" fill={`url(#${seaId})`} />
        <path d="M0 120q80-6 170 0t180-2t314 2V168H0Z" fill="var(--rr-sea-mid)" opacity="0.6" />
        <rect x="520" y="106" width="80" height="2" fill="var(--rr-ripple)" opacity="0.75" />
        <rect x="536" y="113" width="50" height="1.6" fill="var(--rr-ripple)" opacity="0.6" />

        <g filter={`url(#${shadowId})`}>
          {donePositions.map((x) => (
            <rect
              key={`post-done-${x}`}
              x={x - 2.5}
              y="92"
              width="5"
              height="44"
              fill="var(--rr-post-solid)"
            />
          ))}
          <rect x={PIER_CENTER_X - 2.5} y="92" width="5" height="44" fill="var(--rr-post-solid)" />
          {pendingPositions.map((x) => (
            <rect
              key={`post-pend-${x}`}
              x={x - 2.5}
              y="92"
              width="5"
              height="44"
              fill="none"
              stroke="var(--rr-post-dash)"
              strokeWidth="1.2"
              strokeDasharray="3 2.5"
            />
          ))}
          <rect x="22" y="86" width="312" height="7" fill="var(--rr-deck)" />
          <rect x="22" y="86" width="312" height="1.8" fill="var(--rr-deck-top)" />
          <path
            d={`M24 72H334${donePositions.map((x) => `M${x} 72V86`).join("")}M334 72V86`}
            stroke="var(--rr-rail)"
            strokeWidth="1.6"
            fill="none"
          />
          <rect
            x="334"
            y="86"
            width="276"
            height="7"
            fill="none"
            stroke="var(--rr-deck-dash)"
            strokeWidth="1.2"
            strokeDasharray="5 4"
          />
          <path d="M604 86V62h34v24Z" fill="var(--rr-hut)" />
          <path d="M598 64l23-18 23 18Z" fill="var(--rr-roof)" />
          <path d="M616 86V72a5 5 0 0 1 10 0v14Z" fill="var(--rr-door)" />
          <path d="M334 86V34" stroke="var(--rr-lamp-post)" strokeWidth="2" />
          <rect x="328" y="22" width="12" height="13" rx="2" fill="var(--rr-lamp)" />
          <rect x="326" y="20" width="16" height="3" fill="var(--rr-lamp-post)" />
        </g>

        <circle cx={PIER_CENTER_X} cy="28" r="26" fill={`url(#${lampId})`} />

        {donePositions.map((x) => (
          <g key={`mark-done-${x}`}>
            <circle cx={x} cy="62" r="9" fill="var(--rr-done)" />
            <path
              d={`M${x - 4} 62l3 3 5-6`}
              stroke="var(--rr-done-mark)"
              strokeWidth="1.8"
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        ))}

        {pendingPositions.map((x) => (
          <circle
            key={`mark-pend-${x}`}
            cx={x}
            cy="62"
            r="8.5"
            fill="var(--rr-pend-fill)"
            stroke="var(--rr-pend-stroke)"
            strokeWidth="1.4"
            strokeDasharray="2.6 2"
          />
        ))}

        <g fontSize="11.5" fontWeight="600" textAnchor="middle">
          {donePositions.map((x, index) => (
            <text key={`lbl-done-${x}`} x={x} y="156" fill="var(--rr-lbl-done)">
              {doneLabels[index]}
            </text>
          ))}
          {pendingPositions.map((x, index) => (
            <text key={`lbl-pend-${x}`} x={x} y="156" fill="var(--rr-lbl-pend)">
              {pendingLabels[index]}
            </text>
          ))}
          <rect x={pillX} y="2" width={pillWidth} height="18" rx="9" fill="var(--rr-pill-bg)" />
          <text x={PIER_CENTER_X} y="14.5" fill="var(--rr-pill-fg)" fontSize="11">
            {safePillLabel}
          </text>
        </g>
      </svg>
    </div>
  );
}

function StepIcon({ status }: { status: RunStep["status"] }) {
  switch (status) {
    case "done":
      return <Check size={12} strokeWidth={2.4} aria-hidden />;
    case "failed":
      return <CircleAlert size={12} aria-hidden />;
    case "working":
      return <LoaderCircle size={12} aria-hidden />;
    case "pending":
      return <Circle size={11} aria-hidden />;
  }
}

function AttemptSnapshot({
  item,
  source,
  sourceAgent,
  checkpointTime,
  timestampFormat,
}: {
  item: RunItem;
  source: RunAttempt | null;
  sourceAgent: string;
  checkpointTime: string;
  timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const version = source?.row.version ?? null;
  const fallbackRef = scopeThreadRef(item.shell.environmentId, item.shell.id);
  const image = usePreviewVersionImage(source?.row.ref ?? fallbackRef, version?.id ?? null);

  const activeImageSrc =
    version !== null && image.src !== null && brokenSrc !== image.src ? image.src : null;
  const activeVersion = activeImageSrc !== null ? version : null;
  const hasImage = activeVersion !== null && activeImageSrc !== null;
  const imageFailed =
    version !== null && !image.loading && (image.error !== null || brokenSrc === image.src);
  const snapshotTime = activeVersion
    ? formatShortTimestamp(activeVersion.createdAt, timestampFormat)
    : "";
  const recentSteps = source ? keyRecentSteps(source.steps) : [];
  const reportedFiles = source?.row.result?.files.slice(0, 4) ?? [];
  const showBadge = hasImage ? Boolean(snapshotTime || activeVersion) : Boolean(checkpointTime);

  return (
    <div data-part="snap">
      <div data-part="snap-head">
        <Camera size={13} aria-hidden />
        <strong>{gt`Original attempt`}</strong>
        <span>{gt`${{ agent: sourceAgent }} · kept as is`}</span>
      </div>
      <div data-part="snap-frame" data-has-image={hasImage || undefined}>
        {activeVersion !== null && activeImageSrc !== null ? (
          <img
            src={activeImageSrc}
            alt={gt`${{ agent: sourceAgent }} attempt preview · v${{ version: activeVersion.version }}`}
            draggable={false}
            onError={() => setBrokenSrc(activeImageSrc)}
          />
        ) : version !== null && image.loading ? (
          <div data-part="snap-empty" role="status">
            <LoaderCircle size={15} data-spin="" aria-hidden />
            <p>{gt`Loading saved preview…`}</p>
          </div>
        ) : recentSteps.length > 0 ? (
          <div data-part="snap-fallback" data-has-badge={showBadge || undefined}>
            <div data-part="snap-status">
              <span>{imageFailed ? gt`Preview unavailable` : gt`Latest steps`}</span>
              {imageFailed && (
                <button
                  type="button"
                  data-part="snap-retry"
                  onClick={() => {
                    setBrokenSrc(null);
                    image.retry();
                  }}
                >
                  <RotateCw size={11} aria-hidden />
                  {gt`Retry`}
                </button>
              )}
            </div>
            <ul data-part="snap-list">
              {recentSteps.map(({ key, step }) => {
                const stepTime = step.at ? formatShortTimestamp(step.at, timestampFormat) : "";
                return (
                  <Tooltip key={key}>
                    <TooltipTrigger render={<li data-step={step.status} />}>
                      <StepIcon status={step.status} />
                      <span dir="auto">{step.title}</span>
                      {stepTime && <time dateTime={step.at ?? undefined}>{stepTime}</time>}
                    </TooltipTrigger>
                    <TooltipPopup>{step.title}</TooltipPopup>
                  </Tooltip>
                );
              })}
            </ul>
          </div>
        ) : reportedFiles.length > 0 || source?.lastFile ? (
          <div data-part="snap-fallback" data-has-badge={showBadge || undefined}>
            <div data-part="snap-status">
              <span>{imageFailed ? gt`Preview unavailable` : gt`Changed files`}</span>
              {imageFailed && (
                <button
                  type="button"
                  data-part="snap-retry"
                  onClick={() => {
                    setBrokenSrc(null);
                    image.retry();
                  }}
                >
                  <RotateCw size={11} aria-hidden />
                  {gt`Retry`}
                </button>
              )}
            </div>
            <ul data-part="snap-list">
              {reportedFiles.length > 0 ? (
                reportedFiles.map((file) => (
                  <Tooltip key={file.path}>
                    <TooltipTrigger render={<li />}>
                      <FileCode size={12} aria-hidden />
                      <code dir="ltr">{baseName(file.path)}</code>
                      {file.additions !== null && file.deletions !== null && (
                        <span data-part="snap-diff">
                          <em data-diff="add">+{file.additions}</em>
                          <s data-diff="del">
                            {"\u2212"}
                            {file.deletions}
                          </s>
                        </span>
                      )}
                    </TooltipTrigger>
                    <TooltipPopup variant="code">{file.path}</TooltipPopup>
                  </Tooltip>
                ))
              ) : source?.lastFile ? (
                <Tooltip>
                  <TooltipTrigger render={<li />}>
                    <FileCode size={12} aria-hidden />
                    <code dir="ltr">{baseName(source.lastFile)}</code>
                  </TooltipTrigger>
                  <TooltipPopup variant="code">{source.lastFile}</TooltipPopup>
                </Tooltip>
              ) : null}
            </ul>
          </div>
        ) : (
          <div data-part="snap-empty" role="status">
            <p>
              {imageFailed
                ? gt`Preview unavailable`
                : source === null
                  ? gt`Loading attempt details…`
                  : gt`No saved preview yet`}
            </p>
            {imageFailed && (
              <button
                type="button"
                data-part="snap-retry"
                onClick={() => {
                  setBrokenSrc(null);
                  image.retry();
                }}
              >
                <RotateCw size={11} aria-hidden />
                {gt`Retry`}
              </button>
            )}
          </div>
        )}
        {showBadge && (
          <span data-part="snap-tag">
            {activeVersion !== null
              ? snapshotTime
                ? gt`Snapshot ${{ time: snapshotTime }}`
                : gt`Snapshot v${{ version: activeVersion.version }}`
              : gt`Checkpoint ${{ time: checkpointTime }}`}
          </span>
        )}
      </div>
    </div>
  );
}

/** A4 focused recovery confirmation surface shown below the parent breadcrumb header. */
export function RunsRecovery({ view }: { view: RunsView }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const source = view.item.current ?? view.attempt;
  const sourceAgent = source?.row.agent ?? view.item.agent;
  const targetEntry = view.choice?.entry ?? view.item.entry;
  const targetAgent = targetEntry?.displayName ?? view.item.agent;
  const rawTargetModel = view.choice?.selection.model ?? view.item.shell.modelSelection.model;
  const targetModel = resolveModelLabel(
    targetEntry,
    rawTargetModel,
    view.choice ? undefined : view.item.model,
  );
  const previousModel = source?.row.model.trim() || "";
  const modelChanged = Boolean(
    previousModel && targetModel && previousModel.toLowerCase() !== targetModel.toLowerCase(),
  );
  const accountMeta = resolveAccountMeta(targetEntry, targetAgent);

  const branch = view.item.shell.branch?.trim() || null;
  const worktreePath = view.item.shell.worktreePath?.trim() || null;
  const checkpointTime = source?.checkpointAt
    ? formatShortTimestamp(source.checkpointAt, timestampFormat)
    : "";
  const hasCheckpoint = checkpointTime.length > 0;
  const hasWorktreeOnly = !hasCheckpoint && worktreePath !== null;

  const sourceIndex =
    source === null
      ? -1
      : view.item.attempts.findIndex(
          (candidate) =>
            candidate === source ||
            (source.row.result !== null && candidate.row.result?.runId === source.row.result.runId),
        );

  const canResumeNow = view.canRetry && (source?.canResume ?? false);
  const resumeDisabled = view.busy || !canResumeNow;

  const result = source?.row.result ?? null;
  const files = result?.files ?? [];
  const moreFiles = result?.moreFiles ?? 0;
  const totalFiles = files.length + moreFiles;
  const diffTotals = computeFileDiffTotals(files, moreFiles);
  const lastFileName = source?.lastFile ? baseName(source.lastFile) : null;

  const pendingEvidence = collectPendingEvidence(source);
  const doneLabels = collectDoneLabels(source);
  const pendingLabels = pendingEvidence.slice(0, 3).map((label) => truncateLabel(label, 16));

  const otherRuns = view.group.runs.filter((run) => run.key !== view.item.key);
  const primaryOther = pickPrimaryOther(otherRuns);
  const otherGroups = view.groups.filter((group) => group.projectKey !== view.group.projectKey);
  const workingGroups = otherGroups.filter((group) =>
    group.runs.some((run) => run.status === "working"),
  );
  const displayGroups = Array.from(
    new Map(
      (workingGroups.length > 0 ? workingGroups : otherGroups).map(
        (group) => [group.projectKey, group] as const,
      ),
    ).values(),
  );
  const displayGroupNames = displayGroups.map((group) => group.project);
  const displayGroupTitles = Array.from(
    new Set(
      displayGroups
        .flatMap((group) =>
          workingGroups.length > 0
            ? group.runs.filter((run) => run.status === "working").map((run) => run.shell.title)
            : [group.title],
        )
        .map((title) => title.trim())
        .filter(Boolean),
    ),
  );

  const pillLabel = hasCheckpoint
    ? gt`Resume here · ${{ time: checkpointTime }}`
    : hasWorktreeOnly
      ? gt`Current checkout`
      : gt`Resume here`;

  const heading = hasCheckpoint
    ? gt`Resume after the last checkpoint?`
    : hasWorktreeOnly
      ? gt`Resume from the current checkout?`
      : gt`Resume this run?`;

  const leavePaused = () => view.onFollow(view.item, source?.row.result?.runId);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.key !== "Escape") return;
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("input, textarea, select, [contenteditable='true'], [role='dialog']"))
      return;
    event.preventDefault();
    leavePaused();
  };

  return (
    <section data-runs-recovery="" aria-label={gt`Recovery confirmation`} onKeyDown={handleKeyDown}>
      <div data-part="body">
        <PierTrack doneLabels={doneLabels} pendingLabels={pendingLabels} pillLabel={pillLabel} />

        <div data-part="heading">
          <h2>{heading}</h2>
          <p>
            {hasCheckpoint ? (
              lastFileName && branch ? (
                <>
                  {gt`${{ agent: targetAgent }} will continue after `}
                  <code>{lastFileName}</code>
                  {gt` on `}
                  <code>{branch}</code>
                  {gt` using the current files. The checkpoint stays saved.`}
                </>
              ) : lastFileName ? (
                <>
                  {gt`${{ agent: targetAgent }} will continue after `}
                  <code>{lastFileName}</code>
                  {gt` using the current files. The checkpoint stays saved.`}
                </>
              ) : branch ? (
                <>
                  {gt`${{ agent: targetAgent }} will continue on `}
                  <code>{branch}</code>
                  {gt` using the current files. The checkpoint stays saved.`}
                </>
              ) : (
                gt`${{ agent: targetAgent }} will continue with the current files. The checkpoint stays saved.`
              )
            ) : hasWorktreeOnly ? (
              branch ? (
                <>
                  {gt`No checkpoint was recorded. ${{ agent: targetAgent }} will continue from the current checkout on `}
                  <code>{branch}</code>
                  {gt`.`}
                </>
              ) : (
                gt`No checkpoint was recorded. ${{ agent: targetAgent }} will continue from the current checkout.`
              )
            ) : branch ? (
              <>
                {gt`No checkpoint was recorded. ${{ agent: targetAgent }} will continue on `}
                <code>{branch}</code>
                {gt`.`}
              </>
            ) : (
              gt`No checkpoint was recorded. ${{ agent: targetAgent }} will continue this run.`
            )}
            {pendingEvidence.length > 0
              ? ` ${gt`${plural(
                  { count: pendingEvidence.length },
                  {
                    one: part`${{ formatted: pendingEvidence.length.toLocaleString() }} pending item is still open.`,
                    other: part`${{ formatted: pendingEvidence.length.toLocaleString() }} pending items are still open.`,
                  },
                )}`}`
              : ""}
          </p>
        </div>

        <div data-part="grid">
          <AttemptSnapshot
            item={view.item}
            source={source}
            sourceAgent={sourceAgent}
            checkpointTime={checkpointTime}
            timestampFormat={timestampFormat}
          />

          <dl data-part="plan">
            <div>
              <dt>{gt`Account`}</dt>
              <dd>
                <span data-part="av-inline">
                  <ProviderMark entry={targetEntry} size={13} />
                </span>
                <span>{targetAgent}</span>
                {accountMeta && <small>{accountMeta}</small>}
              </dd>
            </div>

            {targetModel && (
              <div>
                <dt>{gt`Model`}</dt>
                <dd>
                  <span>{targetModel}</span>
                  {modelChanged && <small>{gt`was ${{ model: previousModel }}`}</small>}
                </dd>
              </div>
            )}

            <div>
              <dt>{gt`Attempt`}</dt>
              <dd>
                {source === null ? (
                  <span>{gt`Not loaded yet`}</span>
                ) : sourceIndex >= 0 ? (
                  canResumeNow ? (
                    <>
                      <span>
                        {gt`Attempt ${{ number: (view.item.attempts.length + 1).toLocaleString() }}`}
                      </span>
                      <small>{gt`from #${{ number: (sourceIndex + 1).toLocaleString() }}`}</small>
                    </>
                  ) : (
                    <span>
                      {gt`Attempt ${{ number: (sourceIndex + 1).toLocaleString() }} of ${{ total: view.item.attempts.length.toLocaleString() }}`}
                    </span>
                  )
                ) : (
                  <span>{gt`Latest attempt`}</span>
                )}
              </dd>
            </div>

            <div>
              <dt>{gt`Starts from`}</dt>
              <dd>
                {branch ? (
                  <code dir="ltr">{branch}</code>
                ) : hasWorktreeOnly && worktreePath ? (
                  <Tooltip>
                    <TooltipTrigger render={<code dir="ltr" />}>
                      {baseName(worktreePath)}
                    </TooltipTrigger>
                    <TooltipPopup variant="code">{worktreePath}</TooltipPopup>
                  </Tooltip>
                ) : null}
                <small>
                  {hasCheckpoint
                    ? gt`checkpoint ${{ time: checkpointTime }}`
                    : hasWorktreeOnly
                      ? gt`current checkout`
                      : branch
                        ? gt`no checkpoint recorded`
                        : gt`No branch reported`}
                </small>
              </dd>
            </div>

            {(lastFileName !== null || totalFiles > 0 || result?.filesReported === true) && (
              <div>
                <dt>{gt`Keeps`}</dt>
                <dd>
                  {lastFileName ? (
                    <>
                      <Tooltip>
                        <TooltipTrigger render={<code dir="ltr" />}>{lastFileName}</TooltipTrigger>
                        <TooltipPopup variant="code">
                          {source?.lastFile ?? lastFileName}
                        </TooltipPopup>
                      </Tooltip>
                      {diffTotals !== null ? (
                        <small>
                          <em data-diff="add">+{diffTotals.additions}</em>{" "}
                          <s data-diff="del">
                            {"\u2212"}
                            {diffTotals.deletions}
                          </s>
                        </small>
                      ) : totalFiles > 1 ? (
                        <small>
                          {gt`${plural(
                            { count: totalFiles },
                            {
                              one: part`${{ formatted: totalFiles.toLocaleString() }} file`,
                              other: part`${{ formatted: totalFiles.toLocaleString() }} files`,
                            },
                          )}`}
                        </small>
                      ) : null}
                    </>
                  ) : totalFiles > 0 ? (
                    <>
                      <span>
                        {gt`${plural(
                          { count: totalFiles },
                          {
                            one: part`${{ formatted: totalFiles.toLocaleString() }} file`,
                            other: part`${{ formatted: totalFiles.toLocaleString() }} files`,
                          },
                        )}`}
                      </span>
                      {diffTotals !== null && (
                        <small>
                          <em data-diff="add">+{diffTotals.additions}</em>{" "}
                          <s data-diff="del">
                            {"\u2212"}
                            {diffTotals.deletions}
                          </s>
                        </small>
                      )}
                    </>
                  ) : (
                    <small>{gt`No changed files`}</small>
                  )}
                </dd>
              </div>
            )}

            {pendingEvidence.length > 0 && (
              <div>
                <dt>{gt`Pending`}</dt>
                <dd>
                  <span>
                    {gt`${plural(
                      { count: pendingEvidence.length },
                      {
                        one: part`${{ formatted: pendingEvidence.length.toLocaleString() }} item`,
                        other: part`${{ formatted: pendingEvidence.length.toLocaleString() }} items`,
                      },
                    )}`}
                  </span>
                  <Tooltip>
                    <TooltipTrigger render={<small />}>
                      {pendingEvidence.slice(0, 3).join(" · ")}
                      {pendingEvidence.length > 3 ? "…" : ""}
                    </TooltipTrigger>
                    <TooltipPopup>{pendingEvidence.join(" · ")}</TooltipPopup>
                  </Tooltip>
                </dd>
              </div>
            )}
          </dl>
        </div>

        {(otherRuns.length > 0 || displayGroups.length > 0) && (
          <div data-part="keep">
            {otherRuns.map((other) => {
              const meta = otherRunMeta(gt, other);
              const destination = other.current?.row.version ? "preview" : "chat";
              return (
                <div key={other.key} data-part="keep-row">
                  <span data-part="av">
                    <ProviderMark entry={other.entry} size={13} />
                  </span>
                  <span data-part="keep-copy">
                    <strong>{otherStatusHeading(gt, other)}</strong>
                    {meta && <small>{meta}</small>}
                  </span>
                  <span data-part="grow" />
                  <button
                    type="button"
                    data-part="link"
                    onClick={() => view.onOpen(other, destination)}
                  >
                    {gt`Open ${{ agent: other.agent }} result`}
                    <ArrowUpRight size={13} aria-hidden />
                  </button>
                </div>
              );
            })}

            {displayGroups.length > 0 && (
              <div data-part="keep-row">
                <span data-part="thumbs" aria-hidden="true">
                  {displayGroups.slice(0, 3).map((group) => (
                    <span key={group.key} data-part="thumb">
                      <RunArt group={group} kind="tile" />
                    </span>
                  ))}
                </span>
                <span data-part="keep-copy">
                  <strong>
                    {workingGroups.length > 0
                      ? displayGroups.length === 1
                        ? gt`${{ projects: displayGroupNames[0] ?? "" }} keeps working`
                        : gt`${{ projects: ENGLISH_LIST.format(displayGroupNames.slice(0, 3)) }} keep working`
                      : displayGroups.length === 1
                        ? gt`${{ projects: displayGroupNames[0] ?? "" }} stays unchanged`
                        : gt`${plural(
                            { count: displayGroups.length },
                            {
                              one: part`${{ formatted: displayGroups.length.toLocaleString() }} other project stays unchanged`,
                              other: part`${{ formatted: displayGroups.length.toLocaleString() }} other projects stay unchanged`,
                            },
                          )}`}
                  </strong>
                  {displayGroupTitles.length > 0 && (
                    <small>{displayGroupTitles.slice(0, 3).join(" · ")}</small>
                  )}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <footer>
        {view.error !== null && (
          <div data-part="notice" data-tone="error" role="alert" dir="auto">
            <CircleAlert size={15} aria-hidden />
            <span>{view.error}</span>
          </div>
        )}
        {view.error === null && !canResumeNow && !view.busy && (
          <div data-part="notice" data-tone="warn" role="status">
            <CircleAlert size={15} aria-hidden />
            <span>
              {source === null
                ? gt`Loading the latest attempt before you can resume.`
                : source.reason || gt`This attempt can't be resumed right now.`}
            </span>
          </div>
        )}

        <div data-part="actions">
          <button
            type="button"
            data-part="primary"
            disabled={resumeDisabled}
            aria-busy={view.busy || undefined}
            onClick={view.onResume}
          >
            {view.busy ? (
              <>
                <LoaderCircle size={15} data-spin="" aria-hidden />
                {gt`Resuming ${{ agent: targetAgent }}…`}
              </>
            ) : (
              <>
                <Play size={15} aria-hidden />
                {gt`Resume ${{ agent: targetAgent }}`}
              </>
            )}
          </button>

          <button type="button" data-part="ghost" onClick={leavePaused}>
            {gt`Leave it paused`}
          </button>

          {primaryOther !== null && (
            <button
              type="button"
              data-part="link"
              data-footer-alt=""
              onClick={() => view.onFollow(primaryOther)}
            >
              <span data-part="av-inline">
                <ProviderMark entry={primaryOther.entry} size={13} />
              </span>
              <span>{gt`Use ${{ agent: primaryOther.agent }} instead`}</span>
            </button>
          )}

          <span data-part="grow" />

          <span data-part="footnote">
            {view.busy
              ? gt`Starting turn on ${{ agent: targetAgent }}…`
              : !canResumeNow
                ? gt`Nothing starts`
                : gt`Counts toward ${{ agent: targetAgent }}`}
          </span>
        </div>
      </footer>
    </section>
  );
}
