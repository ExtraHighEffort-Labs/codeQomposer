import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  BadgeCheckIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  Clock3Icon,
  Columns2Icon,
  EyeIcon,
  FileCodeIcon,
  GitBranchIcon,
  GlobeIcon,
  HistoryIcon,
  HourglassIcon,
  KeyRoundIcon,
  LayersIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MessageSquareTextIcon,
  MonitorIcon,
  PauseCircleIcon,
  RefreshCwIcon,
  RotateCwIcon,
} from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";
import { usePreviewVersionImage } from "../preview/usePreviewVersions";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderMark, RunArt } from "./RunArt";
import type { RunAttempt, RunGroup, RunItem, RunsView } from "./types";
import "./RunsOverview.css";

type SegmentState = "done" | "working" | "paused" | "failed" | "pending";

const MAX_SEGMENTS = 12;
const MAX_MINI_FILES = 4;
const MAX_MINI_STEPS = 4;
const PROMPT_CLAMP_CHARS = 220;
const SEGMENT_SLOT_KEYS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"] as const;

function keyedItems<T>(
  items: readonly T[],
  baseKey: (item: T) => string,
): Array<{ readonly key: string; readonly value: T }> {
  const seen = new Map<string, number>();
  return items.map((value) => {
    const raw = baseKey(value);
    const count = (seen.get(raw) ?? 0) + 1;
    seen.set(raw, count);
    return { key: count === 1 ? raw : `${raw}#${count}`, value };
  });
}

const clockFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const fullTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function parseIso(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function formatClock(iso: string | null | undefined): string | null {
  const ms = parseIso(iso);
  return ms === null ? null : clockFormatter.format(ms);
}

function formatFullTime(iso: string | null | undefined): string | undefined {
  const ms = parseIso(iso);
  return ms === null ? undefined : fullTimeFormatter.format(ms);
}

function shortCommit(commit: string | undefined): string | null {
  const trimmed = commit?.trim() ?? "";
  if (!trimmed) return null;
  return trimmed.length > 7 ? trimmed.slice(0, 7) : trimmed;
}

function fileBasename(path: string): string {
  const parts = path.split(/[/\\]+/).filter(Boolean);
  return parts.at(-1) ?? path;
}

function matchesLastFile(path: string, lastFile: string | null): boolean {
  if (!lastFile) return false;
  const normalizedPath = path.replaceAll("\\", "/");
  const normalizedLast = lastFile.replaceAll("\\", "/").trim();
  if (!normalizedLast) return false;
  if (normalizedPath === normalizedLast) return true;
  return !normalizedLast.includes("/") && fileBasename(normalizedPath) === normalizedLast;
}

function plainExcerpt(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[#>*+-]+\s+/gm, "")
    .replace(/[`*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function latestIso(runs: readonly RunItem[]): string | null {
  let bestIso: string | null = null;
  let bestMs = -Infinity;
  const consider = (iso: string | null | undefined) => {
    const ms = parseIso(iso);
    if (ms !== null && ms > bestMs) {
      bestMs = ms;
      bestIso = iso ?? null;
    }
  };
  for (const item of runs) {
    consider(item.shell.updatedAt);
    consider(item.current?.checkpointAt);
    consider(item.current?.row.result?.startedAt);
    if (item.current) {
      for (const step of item.current.steps) consider(step.at);
    }
  }
  return bestIso;
}

function lastStepTime(attempt: RunAttempt | null): string | null {
  if (!attempt) return null;
  let bestIso: string | null = null;
  let bestMs = -Infinity;
  for (const step of attempt.steps) {
    const ms = parseIso(step.at);
    if (ms !== null && ms > bestMs) {
      bestMs = ms;
      bestIso = step.at;
    }
  }
  return bestIso;
}

function itemPriority(item: RunItem): number {
  if (item.picked) return 0;
  if (item.status === "ready") return 1;
  if (item.status === "working") return 2;
  if (item.status === "needs" && !item.limited) return 3;
  if (item.status === "needs") return 4;
  return 5;
}

function pickPrimaryItem(view: RunsView): RunItem | null {
  const { runs } = view.group;
  if (runs.length === 0) return null;
  let best = runs[0]!;
  let bestRank = itemPriority(best);
  for (let index = 1; index < runs.length; index += 1) {
    const candidate = runs[index]!;
    const rank = itemPriority(candidate);
    if (rank < bestRank || (rank === bestRank && candidate.key === view.item.key)) {
      best = candidate;
      bestRank = rank;
    }
  }
  return best;
}

function isRetryEligible(item: RunItem, canRetry: boolean): boolean {
  return (
    canRetry &&
    item.current !== null &&
    item.current.canResume &&
    (item.status === "stopped" || item.limited)
  );
}

function isStagedForItem(view: RunsView, item: RunItem): boolean {
  return view.choice !== null && view.item.key === item.key;
}

function pickCallout(view: RunsView): {
  readonly kind: "limited" | "stopped";
  readonly primary: RunItem;
  readonly extraCount: number;
} | null {
  const { runs } = view.group;
  const limited = runs.filter((item) => item.limited);
  if (limited.length > 0) {
    const selected = limited.find((item) => item.key === view.item.key) ?? limited[0]!;
    return { kind: "limited", primary: selected, extraCount: limited.length - 1 };
  }
  const stoppedWithReason = runs.filter(
    (item) => item.status === "stopped" && Boolean(item.current?.reason?.trim()),
  );
  if (stoppedWithReason.length > 0) {
    const selected =
      stoppedWithReason.find((item) => item.key === view.item.key) ?? stoppedWithReason[0]!;
    return { kind: "stopped", primary: selected, extraCount: stoppedWithReason.length - 1 };
  }
  return null;
}

function buildSegments(
  attempt: RunAttempt | null,
  limited: boolean,
): {
  readonly done: number;
  readonly total: number;
  readonly segments: readonly { readonly id: string; readonly state: SegmentState }[];
} | null {
  if (!attempt) return null;
  const raw: SegmentState[] = attempt.steps.map((step) =>
    step.status === "failed" && limited ? "paused" : step.status,
  );
  for (let index = 0; index < attempt.pending.length; index += 1) {
    raw.push(limited && index === 0 && !raw.includes("paused") ? "paused" : "pending");
  }
  const total = raw.length;
  if (total === 0) return null;
  const done = raw.filter((state) => state === "done").length;
  if (total <= MAX_SEGMENTS) {
    return {
      done,
      total,
      segments: raw.map((state, slot) => ({ id: SEGMENT_SLOT_KEYS[slot]!, state })),
    };
  }

  const segments: Array<{ readonly id: string; readonly state: SegmentState }> = [];
  for (let slot = 0; slot < MAX_SEGMENTS; slot += 1) {
    const start = Math.floor((slot * total) / MAX_SEGMENTS);
    const end = Math.max(start + 1, Math.floor(((slot + 1) * total) / MAX_SEGMENTS));
    const slice = raw.slice(start, end);
    const state: SegmentState = slice.includes("failed")
      ? "failed"
      : slice.includes("paused")
        ? "paused"
        : slice.includes("working")
          ? "working"
          : slice.every((entry) => entry === "done")
            ? "done"
            : "pending";
    segments.push({ id: SEGMENT_SLOT_KEYS[slot]!, state });
  }
  return { done, total, segments };
}

function projectInitial(project: string): string {
  const first = Array.from(project.trim())[0];
  return first ? first.toLocaleUpperCase() : "•";
}

function statusPill(
  gt: ReturnType<typeof useGT>,
  item: RunItem,
): {
  readonly label: string;
  readonly tone: "amber" | "ok" | "picked" | "muted";
  readonly Icon: typeof CircleCheckIcon;
} {
  if (item.picked) return { label: gt`Picked`, tone: "picked", Icon: BadgeCheckIcon };
  if (item.limited) return { label: gt`Plan limit`, tone: "amber", Icon: HourglassIcon };
  if (item.status === "needs")
    return { label: gt`Needs you`, tone: "amber", Icon: CircleAlertIcon };
  if (item.status === "working") return { label: gt`Working`, tone: "ok", Icon: LoaderCircleIcon };
  if (item.status === "ready") return { label: gt`Ready`, tone: "ok", Icon: CircleCheckIcon };
  return { label: gt`Stopped`, tone: "muted", Icon: PauseCircleIcon };
}

function summaryLine(gt: ReturnType<typeof useGT>, item: RunItem): string {
  const attempt = item.current;
  if (!attempt) {
    return item.shell.latestRun ? gt`Waiting for run details…` : gt`No run started yet.`;
  }
  const result = attempt.row.result;
  const lastFile = attempt.lastFile ? fileBasename(attempt.lastFile) : null;
  if ((item.limited || item.status === "stopped") && lastFile) {
    return gt`Stopped after editing ${{ file: lastFile }}.`;
  }
  if (attempt.reason?.trim()) return attempt.reason.trim();
  const excerpt = result?.answer ? plainExcerpt(result.answer) : "";
  if (excerpt) return excerpt;
  const workingStep = attempt.steps.find((step) => step.status === "working");
  if (workingStep) return workingStep.title;
  const lastDone = [...attempt.steps].reverse().find((step) => step.status === "done");
  if (lastDone) return lastDone.title;
  if (result?.filesReported && result.files.length + result.moreFiles === 0) {
    return gt`No file changes reported.`;
  }
  if (item.status === "working") return gt`Working on this run…`;
  if (item.status === "ready") return gt`Ready to inspect.`;
  if (item.status === "needs") return gt`Waiting on your input.`;
  return gt`Stopped before producing a summary.`;
}

function heroSubtitle(gt: ReturnType<typeof useGT>, group: RunGroup): string {
  const count = group.runs.length;
  if (group.comparison && count >= 2) {
    return group.machine
      ? gt`Comparison · ${{ count }} runs on ${{ machine: group.machine }}`
      : gt`Comparison · ${{ count }} runs`;
  }
  if (count === 1) {
    return group.machine ? gt`Single run on ${{ machine: group.machine }}` : gt`Single run`;
  }
  if (count > 1) {
    return group.machine
      ? gt`${{ count }} runs on ${{ machine: group.machine }}`
      : gt`${{ count }} runs`;
  }
  return group.machine || gt`Run group`;
}

function eyebrowText(gt: ReturnType<typeof useGT>, group: RunGroup): string {
  const count = group.runs.length;
  const branch = group.comparison?.branch || (count === 1 ? group.runs[0]?.shell.branch : null);
  const commit = shortCommit(group.comparison?.baseCommit);
  if (group.comparison && count >= 2) {
    if (branch && commit) {
      return gt`Comparison · ${{ count }} runs from ${{ branch }} · ${{ commit }}`;
    }
    if (branch) {
      return gt`Comparison · ${{ count }} runs from ${{ branch }}`;
    }
    return gt`Comparison · ${{ count }} runs`;
  }
  if (count === 1) {
    return branch ? gt`Single run · ${{ branch }}` : gt`Single run`;
  }
  if (count > 1) {
    return branch ? gt`${{ count }} runs · ${{ branch }}` : gt`${{ count }} runs`;
  }
  return gt`Runs overview`;
}

function PreviewImageThumb({
  threadRef,
  version,
  agent,
  onOpenPreview,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  agent: string;
  onOpenPreview: () => void;
}) {
  const gt = useGT();
  const image = usePreviewVersionImage(threadRef, version.id);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const isBroken = image.src !== null && brokenSrc === image.src;

  if (!image.src || isBroken) {
    return (
      <div data-ro-fallback-center="">
        <GlobeIcon size={16} aria-hidden="true" />
        <p>
          {image.loading
            ? gt`Loading preview…`
            : image.error || isBroken
              ? gt`Preview unavailable`
              : gt`No preview captured yet`}
        </p>
        {!image.loading && (
          <div data-ro-fallback-actions="">
            <button
              type="button"
              data-ro-mini-btn=""
              onClick={() => {
                setBrokenSrc(null);
                image.retry();
              }}
            >
              <RotateCwIcon size={11} aria-hidden="true" />
              <span>{gt`Retry`}</span>
            </button>
            <button
              type="button"
              data-ro-mini-btn=""
              aria-label={gt`Open ${{ agent }} preview`}
              onClick={onOpenPreview}
            >
              <ArrowUpRightIcon size={11} aria-hidden="true" />
              <span>{gt`Open`}</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      data-ro-img-btn=""
      aria-label={gt`Open ${{ agent }} preview, version ${{ version: version.version }}`}
      onClick={onOpenPreview}
    >
      <img
        src={image.src}
        alt={gt`${{ agent }} preview version ${{ version: version.version }}`}
        draggable={false}
        onError={() => setBrokenSrc(image.src)}
      />
      <span data-ro-img-tag="" aria-hidden="true">
        v{version.version}
      </span>
    </button>
  );
}

function RunPreviewSurface({
  item,
  attempt,
  onOpenPreview,
}: {
  item: RunItem;
  attempt: RunAttempt | null;
  onOpenPreview: () => void;
}) {
  const gt = useGT();
  const version = attempt?.row.version ?? null;
  if (attempt && version) {
    return (
      <div data-ro-mini="">
        <PreviewImageThumb
          threadRef={attempt.row.ref}
          version={version}
          agent={item.agent}
          onOpenPreview={onOpenPreview}
        />
      </div>
    );
  }

  if (!attempt) {
    return (
      <div data-ro-mini="">
        <div data-ro-fallback-center="">
          <Clock3Icon size={16} aria-hidden="true" />
          <p>{item.shell.latestRun ? gt`Loading run details…` : gt`No run started yet`}</p>
        </div>
      </div>
    );
  }

  const result = attempt.row.result;
  const files = result?.files ?? [];
  const totalFiles = files.length + (result?.moreFiles ?? 0);
  if (files.length > 0) {
    const shown = files.slice(0, MAX_MINI_FILES);
    const remaining = Math.max(0, totalFiles - shown.length);
    return (
      <div data-ro-mini="">
        <div data-ro-fallback="">
          <div data-ro-sheet-head="">
            <span>
              <FileCodeIcon size={11} aria-hidden="true" />
              {totalFiles === 1 ? gt`1 file changed` : gt`${{ count: totalFiles }} files changed`}
            </span>
            {item.shell.branch && <span>{item.shell.branch}</span>}
          </div>
          <ul data-ro-files="">
            {shown.map((file) => {
              const isLast = matchesLastFile(file.path, attempt.lastFile);
              return (
                <Tooltip key={file.path}>
                  <TooltipTrigger
                    render={
                      <li data-ro-file-row="" data-last={isLast ? "true" : undefined}>
                        <span data-ro-file-name="">{fileBasename(file.path)}</span>
                        {file.additions !== null && <span data-ro-add="">+{file.additions}</span>}
                        {file.deletions !== null && <span data-ro-del="">−{file.deletions}</span>}
                      </li>
                    }
                  />
                  <TooltipPopup variant="code">{file.path}</TooltipPopup>
                </Tooltip>
              );
            })}
            {remaining > 0 && <li data-ro-more="">{gt`+${{ count: remaining }} more`}</li>}
          </ul>
        </div>
      </div>
    );
  }

  const replyText = result?.answer ? plainExcerpt(result.answer) : "";
  if (replyText) {
    return (
      <div data-ro-mini="">
        <div data-ro-fallback="">
          <div data-ro-sheet-head="">
            <span>
              <MessageSquareTextIcon size={11} aria-hidden="true" />
              {gt`Latest response`}
            </span>
            {item.shell.branch && <span>{item.shell.branch}</span>}
          </div>
          <p data-ro-reply-excerpt="">{replyText}</p>
        </div>
      </div>
    );
  }

  if (attempt.steps.length > 0) {
    const shown = keyedItems(
      attempt.steps.slice(-MAX_MINI_STEPS),
      (step) => `${step.at ?? ""}:${step.status}:${step.title}`,
    );
    return (
      <div data-ro-mini="">
        <div data-ro-fallback="">
          <div data-ro-sheet-head="">
            <span>
              <ListChecksIcon size={11} aria-hidden="true" />
              {gt`Recent steps`}
            </span>
          </div>
          <ul data-ro-mini-steps="">
            {shown.map(({ key, value: step }) => (
              <li key={key}>
                <i data-ro-step-dot="" data-status={step.status} aria-hidden="true" />
                <span>{step.title}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  if (attempt.pending.length > 0) {
    const shown = keyedItems(attempt.pending.slice(0, MAX_MINI_STEPS), (label) => label);
    return (
      <div data-ro-mini="">
        <div data-ro-fallback="">
          <div data-ro-sheet-head="">
            <span>
              <HourglassIcon size={11} aria-hidden="true" />
              {gt`Pending steps`}
            </span>
          </div>
          <ul data-ro-mini-steps="">
            {shown.map(({ key, value: label }) => (
              <li key={key}>
                <i data-ro-step-dot="" data-status="pending" aria-hidden="true" />
                <span>{label}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div data-ro-mini="">
      <div data-ro-fallback-center="">
        {item.limited ? (
          <HourglassIcon size={16} aria-hidden="true" />
        ) : item.status === "working" ? (
          <LoaderCircleIcon size={16} aria-hidden="true" />
        ) : (
          <GlobeIcon size={16} aria-hidden="true" />
        )}
        <p>
          {attempt.reason?.trim()
            ? attempt.reason.trim()
            : item.status === "working"
              ? gt`Working. No preview captured yet.`
              : gt`No preview captured yet`}
        </p>
      </div>
    </div>
  );
}

function RunCard({
  item,
  view,
  cardRef,
}: {
  item: RunItem;
  view: RunsView;
  cardRef: (node: HTMLElement | null) => void;
}) {
  const gt = useGT();
  const attempt = item.current;
  const result = attempt?.row.result ?? null;
  const pill = statusPill(gt, item);
  const PillIcon = pill.Icon;
  const segments = buildSegments(attempt, item.limited);
  const selected = item.key === view.item.key;
  const retryEligible = isRetryEligible(item, view.canRetry);
  const staged = isStagedForItem(view, item);

  const fileCount = result && result.filesReported ? result.files.length + result.moreFiles : null;
  const checks = result?.checks ?? [];
  const passedChecks = checks.filter((check) => check.status === "passed").length;
  const failedChecks = checks.filter((check) => check.status === "failed").length;
  const stepsPending = (attempt?.pending.length ?? 0) > 0;

  const inspectLabel =
    item.picked || item.status === "ready" || item.status === "stopped" ? gt`Inspect` : gt`Follow`;

  return (
    <article
      ref={cardRef}
      tabIndex={-1}
      data-ro-col=""
      data-selected={selected ? "true" : undefined}
      data-status={item.status}
      aria-label={item.model ? `${item.agent} · ${item.model}` : item.agent}
    >
      <RunPreviewSurface
        item={item}
        attempt={attempt}
        onOpenPreview={() => view.onOpen(item, "preview")}
      />

      <div data-ro-colh="">
        <span data-ro-av="" aria-hidden="true">
          <ProviderMark entry={item.entry} size={14} />
        </span>
        <div data-ro-colid="">
          <b>{item.agent}</b>
          {item.model && <span>{item.model}</span>}
        </div>
        <span data-ro-pill="" data-tone={pill.tone}>
          <PillIcon size={12} aria-hidden="true" />
          {pill.label}
        </span>
      </div>

      {segments && (
        <Tooltip>
          <TooltipTrigger
            render={
              <div
                data-ro-seg=""
                role="img"
                aria-label={gt`${{ done: segments.done }} of ${{ total: segments.total }} steps completed`}
              >
                {segments.segments.map((segment) => (
                  <i key={segment.id} data-state={segment.state} />
                ))}
              </div>
            }
          />
          <TooltipPopup>
            {gt`${{ done: segments.done }} of ${{ total: segments.total }} steps completed`}
          </TooltipPopup>
        </Tooltip>
      )}

      <p data-ro-colp="">{summaryLine(gt, item)}</p>

      <div data-ro-colm="">
        {item.shell.branch && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span data-ro-branch="">
                  <GitBranchIcon size={12} aria-hidden="true" />
                  {item.shell.branch}
                </span>
              }
            />
            <TooltipPopup variant="code">{item.shell.branch}</TooltipPopup>
          </Tooltip>
        )}
        {fileCount !== null ? (
          <span>
            <FileCodeIcon size={12} aria-hidden="true" />
            {fileCount === 1 ? gt`1 file` : gt`${{ count: fileCount }} files`}
          </span>
        ) : attempt ? (
          <span>
            <FileCodeIcon size={12} aria-hidden="true" />
            {gt`Files unknown`}
          </span>
        ) : null}
        {checks.length > 0 ? (
          <span>
            <ListChecksIcon size={12} aria-hidden="true" />
            {failedChecks > 0 ? (
              <span data-ro-check-fail="">
                {gt`${{ failed: failedChecks }} failed · ${{ passed: passedChecks }} of ${{ total: checks.length }}`}
              </span>
            ) : (
              gt`${{ passed: passedChecks }} of ${{ total: checks.length }}`
            )}
          </span>
        ) : stepsPending ? (
          <span>
            <ListChecksIcon size={12} aria-hidden="true" />
            {gt`Pending steps`}
          </span>
        ) : attempt ? (
          <span>
            <ListChecksIcon size={12} aria-hidden="true" />
            {gt`No checks`}
          </span>
        ) : null}
      </div>

      {item.attempts.length > 1 && (
        <div data-ro-attempts="">
          <HistoryIcon size={11} aria-hidden="true" />
          <span>{gt`Attempts:`}</span>
          {item.attempts.map((entry, index) => {
            const runId = entry.row.result?.runId;
            return (
              <button
                key={runId ?? `${item.key}-${index}`}
                type="button"
                data-ro-att-btn=""
                aria-label={gt`Open ${{ agent: item.agent }} attempt ${{ number: index + 1 }}`}
                onClick={() => view.onFollow(item, runId)}
              >
                {index + 1}
              </button>
            );
          })}
        </div>
      )}

      <div data-ro-cola="">
        <button
          type="button"
          data-ro-link=""
          data-accent="teal"
          aria-label={gt`${{ action: inspectLabel }} ${{ agent: item.agent }}`}
          onClick={() => view.onFollow(item)}
        >
          <EyeIcon size={12} aria-hidden="true" />
          <span>{inspectLabel}</span>
        </button>
        <button
          type="button"
          data-ro-link=""
          aria-label={gt`Open ${{ agent: item.agent }} preview`}
          onClick={() => view.onOpen(item, "preview")}
        >
          <ArrowUpRightIcon size={12} aria-hidden="true" />
          <span>{gt`Preview`}</span>
        </button>
        <button
          type="button"
          data-ro-link=""
          aria-label={gt`Open ${{ agent: item.agent }} chat`}
          onClick={() => view.onOpen(item, "chat")}
        >
          <MessageSquareIcon size={12} aria-hidden="true" />
          <span>{gt`Chat`}</span>
        </button>
        {retryEligible && (
          <button
            type="button"
            data-ro-link=""
            data-accent="amber"
            disabled={view.busy}
            aria-label={
              staged
                ? gt`Review retry for ${{ agent: item.agent }}`
                : gt`Choose account to retry ${{ agent: item.agent }}`
            }
            onClick={() => (staged ? view.onConfirm() : view.onAccounts(item))}
          >
            <KeyRoundIcon size={12} aria-hidden="true" />
            <span>{staged ? gt`Review retry` : gt`Choose account`}</span>
          </button>
        )}
      </div>
    </article>
  );
}

export function RunsOverview({ view }: { view: RunsView }) {
  const gt = useGT();
  const { group } = view;
  const [expandedPromptKey, setExpandedPromptKey] = useState<string | null>(null);
  const [focusedRunKey, setFocusedRunKey] = useState<string | null>(null);
  const chipRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  const primary = pickPrimaryItem(view);
  const callout = pickCallout(view);
  const updatedIso = latestIso(group.runs);
  const updatedClock = formatClock(updatedIso);

  const trimmedPrompt = group.prompt.trim();
  const promptLong =
    trimmedPrompt.length > PROMPT_CLAMP_CHARS || trimmedPrompt.split("\n").length > 3;
  const promptExpanded = expandedPromptKey === group.key;

  const needsCount = group.runs.filter((item) => item.status === "needs" || item.limited).length;
  const workingCount = group.runs.filter((item) => item.status === "working").length;
  const readyCount = group.runs.filter((item) => item.status === "ready").length;
  const stoppedCount = group.runs.filter(
    (item) => item.status === "stopped" && !item.limited,
  ).length;

  const handleChipKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = group.runs.length;
    if (count < 2) return;
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % count;
    else if (event.key === "ArrowLeft") next = (index - 1 + count) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    if (next < 0) return;
    event.preventDefault();
    chipRefs.current[next]?.focus();
  };

  const focusCard = (item: RunItem) => {
    setFocusedRunKey(item.key);
    const node = cardRefs.current.get(item.key);
    if (node) {
      node.scrollIntoView({ block: "nearest", inline: "nearest" });
      node.focus({ preventScroll: true });
    }
  };

  const calloutContent = (() => {
    if (!callout) return null;
    const item = callout.primary;
    const attempt = item.current;
    const stoppedAt = formatClock(attempt?.checkpointAt ?? lastStepTime(attempt));
    const resetAt = formatClock(item.resetAt ?? attempt?.resetAt);
    const lastFile = attempt?.lastFile ? fileBasename(attempt.lastFile) : null;
    const branch = item.shell.branch;
    const parts: string[] = [];

    if (callout.kind === "limited") {
      if (resetAt) parts.push(gt`It resets at ${{ time: resetAt }}.`);
      if (lastFile && branch) {
        parts.push(gt`The edit to ${{ file: lastFile }} is saved on ${{ branch }}.`);
      } else if (lastFile) {
        parts.push(gt`The edit to ${{ file: lastFile }} is saved.`);
      } else if (branch) {
        parts.push(gt`Saved work stays on ${{ branch }}.`);
      } else if (attempt?.reason?.trim()) {
        parts.push(attempt.reason.trim());
      } else {
        parts.push(gt`Your saved work stays as it is until you choose how to continue.`);
      }
      if (callout.extraCount > 0) {
        parts.push(
          callout.extraCount === 1
            ? gt`1 other run also reached its plan limit.`
            : gt`${{ count: callout.extraCount }} other runs also reached their plan limit.`,
        );
      }
      return {
        tone: "amber" as const,
        Icon: HourglassIcon,
        heading: stoppedAt
          ? gt`${{ agent: item.agent }} reached its plan limit at ${{ time: stoppedAt }}`
          : gt`${{ agent: item.agent }} reached its plan limit`,
        body: parts.join(" "),
        item,
      };
    }

    if (attempt?.reason?.trim()) parts.push(attempt.reason.trim());
    if (branch) parts.push(gt`Saved work stays on ${{ branch }}.`);
    if (callout.extraCount > 0) {
      parts.push(
        callout.extraCount === 1
          ? gt`1 other run is also stopped.`
          : gt`${{ count: callout.extraCount }} other runs are also stopped.`,
      );
    }
    return {
      tone: "muted" as const,
      Icon: PauseCircleIcon,
      heading: stoppedAt
        ? gt`${{ agent: item.agent }} stopped at ${{ time: stoppedAt }}`
        : gt`${{ agent: item.agent }} stopped`,
      body: parts.join(" "),
      item,
    };
  })();

  const calloutRetryEligible = calloutContent
    ? isRetryEligible(calloutContent.item, view.canRetry)
    : false;
  const calloutStaged = calloutContent ? isStagedForItem(view, calloutContent.item) : false;

  const primaryLabel = primary
    ? primary.picked || primary.status === "stopped"
      ? gt`Inspect ${{ agent: primary.agent }}`
      : gt`Follow ${{ agent: primary.agent }}`
    : null;

  return (
    <section data-runs-overview="" aria-label={group.title || group.project || gt`Runs overview`}>
      <div data-ro-body="">
        {group.runs.length === 0 ? (
          <div data-ro-empty="">
            <span data-ro-empty-icon="" aria-hidden="true">
              <LayersIcon size={20} />
            </span>
            <h2>{view.groups.length === 0 ? gt`No runs yet` : gt`No runs in this group yet`}</h2>
            <p>
              {gt`Start a run or side-by-side comparison to follow progress, preview results, and recover paused work here.`}
            </p>
          </div>
        ) : (
          <>
            <header data-ro-title="">
              <div data-ro-eyebrow-row="">
                <small data-ro-eyebrow="">{eyebrowText(gt, group)}</small>
                {group.comparison && group.runs.length >= 2 && (
                  <button type="button" data-ro-compare-link="" onClick={view.onCompare}>
                    <Columns2Icon size={13} aria-hidden="true" />
                    <span>{gt`Compare`}</span>
                  </button>
                )}
              </div>
              <h2>{group.title || group.project || gt`Untitled run`}</h2>
              {trimmedPrompt && (
                <div data-ro-prompt-wrap="">
                  <p
                    data-ro-prompt=""
                    data-clamped={promptLong && !promptExpanded ? "true" : undefined}
                  >
                    “{trimmedPrompt}”
                  </p>
                  {promptLong && (
                    <button
                      type="button"
                      data-ro-prompt-toggle=""
                      aria-expanded={promptExpanded}
                      onClick={() => setExpandedPromptKey(promptExpanded ? null : group.key)}
                    >
                      {promptExpanded ? gt`Show less` : gt`Show full prompt`}
                    </button>
                  )}
                </div>
              )}
              <div data-ro-meta="">
                {needsCount > 0 && (
                  <span>
                    <CircleAlertIcon size={13} aria-hidden="true" />
                    {gt`${{ count: needsCount }} needs you`}
                  </span>
                )}
                {workingCount > 0 && (
                  <span>
                    <LoaderCircleIcon size={13} aria-hidden="true" />
                    {gt`${{ count: workingCount }} working`}
                  </span>
                )}
                {readyCount > 0 && (
                  <span>
                    <CircleCheckIcon size={13} aria-hidden="true" />
                    {gt`${{ count: readyCount }} ready`}
                  </span>
                )}
                {stoppedCount > 0 && (
                  <span>
                    <PauseCircleIcon size={13} aria-hidden="true" />
                    {gt`${{ count: stoppedCount }} stopped`}
                  </span>
                )}
                {group.machine && (
                  <span>
                    <MonitorIcon size={13} aria-hidden="true" />
                    {group.machine}
                  </span>
                )}
              </div>
            </header>

            <div data-ro-hero="">
              <RunArt group={group} kind="hero" />
              <i data-ro-scrim="" aria-hidden="true" />
              <div data-ro-hstamp="">
                <span data-ro-hbadge="" aria-hidden="true">
                  {projectInitial(group.project)}
                </span>
                <div>
                  <b>{group.project || gt`Project`}</b>
                  <small>{heroSubtitle(gt, group)}</small>
                </div>
              </div>
            </div>

            {group.runs.length > 2 && (
              <nav data-ro-jump="" aria-label={gt`Jump to a run`}>
                {group.runs.map((item, index) => {
                  const active = (focusedRunKey ?? view.item.key) === item.key;
                  return (
                    <button
                      key={item.key}
                      ref={(node) => {
                        chipRefs.current[index] = node;
                      }}
                      type="button"
                      data-ro-jump-chip=""
                      data-active={active ? "true" : undefined}
                      onKeyDown={(event) => handleChipKeyDown(event, index)}
                      onClick={() => focusCard(item)}
                    >
                      <i
                        data-ro-jump-dot=""
                        data-status={item.status}
                        data-limited={item.limited ? "true" : undefined}
                        aria-hidden="true"
                      />
                      <ProviderMark entry={item.entry} size={12} />
                      <span>{item.agent}</span>
                      {item.picked && <CheckIcon size={11} aria-hidden="true" />}
                    </button>
                  );
                })}
              </nav>
            )}

            <div data-ro-cols="" data-count={group.runs.length === 1 ? "1" : "many"}>
              {group.runs.map((item) => (
                <RunCard
                  key={item.key}
                  item={item}
                  view={view}
                  cardRef={(node) => {
                    if (node) cardRefs.current.set(item.key, node);
                    else cardRefs.current.delete(item.key);
                  }}
                />
              ))}
            </div>

            {calloutContent && (
              <aside data-ro-limit="" data-tone={calloutContent.tone} role="status">
                <span data-ro-limi="" aria-hidden="true">
                  <calloutContent.Icon size={17} />
                </span>
                <div data-ro-limcopy="">
                  <b>{calloutContent.heading}</b>
                  <p>{calloutContent.body}</p>
                </div>
                {calloutRetryEligible && (
                  <button
                    type="button"
                    data-ro-btn=""
                    data-variant="ghost"
                    data-ro-limact=""
                    disabled={view.busy}
                    onClick={() =>
                      calloutStaged ? view.onConfirm() : view.onAccounts(calloutContent.item)
                    }
                  >
                    <KeyRoundIcon size={14} aria-hidden="true" />
                    <span>{calloutStaged ? gt`Review retry` : gt`Choose account`}</span>
                  </button>
                )}
              </aside>
            )}
          </>
        )}
      </div>

      {view.error && (
        <div data-ro-error="" role="alert">
          <CircleAlertIcon size={14} aria-hidden="true" />
          <span>{view.error}</span>
        </div>
      )}

      {((primary && primaryLabel) || updatedClock) && (
        <footer data-ro-foot="">
          {primary && primaryLabel && (
            <>
              <button
                type="button"
                data-ro-btn=""
                data-variant="primary"
                onClick={() => view.onFollow(primary)}
              >
                <EyeIcon size={15} aria-hidden="true" />
                <span>{primaryLabel}</span>
              </button>
              <button
                type="button"
                data-ro-btn=""
                data-variant="ghost"
                aria-label={gt`Open ${{ agent: primary.agent }} preview`}
                onClick={() => view.onOpen(primary, "preview")}
              >
                <ArrowUpRightIcon size={15} aria-hidden="true" />
                <span>{gt`Open preview`}</span>
              </button>
              <button
                type="button"
                data-ro-btn=""
                data-variant="ghost"
                aria-label={gt`Open ${{ agent: primary.agent }} chat`}
                onClick={() => view.onOpen(primary, "chat")}
              >
                <MessageSquareIcon size={15} aria-hidden="true" />
                <span>{gt`Open chat`}</span>
              </button>
            </>
          )}
          {updatedClock && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span data-ro-updated="">
                    <RefreshCwIcon size={12} aria-hidden="true" />
                    {gt`Updated ${{ time: updatedClock }}`}
                  </span>
                }
              />
              <TooltipPopup>{formatFullTime(updatedIso)}</TooltipPopup>
            </Tooltip>
          )}
        </footer>
      )}
    </section>
  );
}
