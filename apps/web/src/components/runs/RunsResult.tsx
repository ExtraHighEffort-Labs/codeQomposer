import type { PreviewVersion, RunId, ScopedThreadRef } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useGT, plural, part, n } from "gt-react";
import {
  ArrowLeftRightIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleHelpIcon,
  CircleXIcon,
  Columns2Icon,
  FileCode2Icon,
  GitCompareArrowsIcon,
  GlobeIcon,
  HistoryIcon,
  HourglassIcon,
  KeyRoundIcon,
  ListTreeIcon,
  MessageSquareIcon,
  RotateCwIcon,
  Undo2Icon,
} from "lucide-react";
import { type KeyboardEvent, type RefObject, useId, useRef, useState } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDayAwareTimestamp, formatShortTimestamp } from "~/timestampFormat";
import type { ModelResult } from "../chat/modelResult.logic";
import { ReplyMarkdown } from "../chat/ReplyMarkdown";
import { usePreviewVersionImage } from "../preview/usePreviewVersions";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderMark } from "./RunArt";
import type { RunAttempt, RunItem, RunStep, RunsView } from "./types";
import "./RunsResult.css";

type PillTone = "teal" | "ok" | "amber" | "muted";
type GT = ReturnType<typeof useGT>;

function isSameAttempt(a: RunAttempt | null, b: RunAttempt | null): boolean {
  if (a === null || b === null) return false;
  if (a === b) return true;
  const aRunId = a.row.result?.runId;
  const bRunId = b.row.result?.runId;
  if (aRunId && bRunId) return aRunId === bRunId;
  return a.row.run.threadId === b.row.run.threadId && a.row.run.messageId === b.row.run.messageId;
}

function attemptKey(attempt: RunAttempt, fallback: string): string {
  return attempt.row.result?.runId ?? `${attempt.row.run.messageId}:${fallback}`;
}

function withOccurrenceKeys<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Array<{ readonly key: string; readonly item: T }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = keyOf(item);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    return { key: seen === 0 ? base : `${base}#${seen}`, item };
  });
}

function safeDisplayPath(route: string): string | null {
  if (!route.startsWith("/") || route.startsWith("//")) return null;
  if (/[\p{Cc}\s?#\\]/u.test(route)) return null;
  return route;
}

function safeDisplayRoot(root: string): string | null {
  if (!root) return null;
  if (/[\p{Cc}\\]|^[A-Za-z]:/u.test(root)) return null;
  if (root.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return root;
}

function snapshotAddress(version: PreviewVersion): {
  readonly label: string;
  readonly isFile: boolean;
} {
  const route = safeDisplayPath(version.route) ?? "/";
  if (
    version.port !== null &&
    Number.isInteger(version.port) &&
    version.port >= 1 &&
    version.port <= 65535
  ) {
    return { label: `localhost:${version.port}${route}`, isFile: false };
  }
  const root = safeDisplayRoot(version.root);
  return { label: root ? `${root}${route}` : route, isFile: true };
}

function revealActive(element: HTMLButtonElement | null) {
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function runPill(gt: GT, run: RunItem): { readonly label: string; readonly tone: PillTone } {
  if (run.picked) return { label: gt`Picked`, tone: "teal" };
  if (run.status === "ready") return { label: gt`Ready`, tone: "ok" };
  if (run.status === "working") return { label: gt`Working`, tone: "ok" };
  if (run.status === "needs") {
    return { label: run.limited ? gt`Plan limit` : gt`Needs you`, tone: "amber" };
  }
  return { label: gt`Stopped`, tone: "muted" };
}

function resultStatusLabel(gt: GT, result: ModelResult | null): string {
  switch (result?.status) {
    case "completed":
      return gt`Completed`;
    case "waiting":
      return gt`Waiting`;
    case "rolled_back":
      return gt`Rolled back`;
    case "failed":
      return gt`Failed`;
    case "cancelled":
      return gt`Cancelled`;
    case "interrupted":
      return gt`Interrupted`;
    case "running":
      return gt`Running`;
    case "preparing":
    case "starting":
      return gt`Starting…`;
    case "queued":
      return gt`Queued`;
    default:
      return gt`Status unknown`;
  }
}

function formatDuration(gt: GT, elapsedMs: number | null): string {
  if (elapsedMs === null) return gt`Unknown`;
  const totalSeconds = Math.round(elapsedMs / 1000);
  if (totalSeconds < 60) return gt`${{ seconds: totalSeconds }} s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return gt`${{ minutes }}m ${{ seconds }}s`;
}

function fileCountText(gt: GT, result: ModelResult | null): string {
  if (!result || !result.filesReported) return gt`Files unknown`;
  const count = result.files.length + result.moreFiles;
  if (count === 0) return gt`No files`;
  return gt`${plural(
    { count },
    {
      one: part`${n} file`,
      other: part`${n} files`,
    },
  )}`;
}

function checkSummaryText(gt: GT, result: ModelResult | null): string {
  if (!result || result.checks.length === 0) return gt`No checks reported`;
  const passed = result.checks.filter((check) => check.status === "passed").length;
  const failed = result.checks.filter((check) => check.status === "failed").length;
  const unknown = result.checks.length - passed - failed;
  if (failed === 0 && unknown === 0) {
    return gt`${{ passed }} of ${{ total: result.checks.length }} checks`;
  }
  const parts = [gt`${{ passed }} of ${{ total: result.checks.length }} passed`];
  if (failed > 0) parts.push(gt`${{ count: failed }} failed`);
  if (unknown > 0) parts.push(gt`${{ count: unknown }} unknown`);
  return parts.join(" · ");
}

function otherRunSummary(gt: GT, run: RunItem): string {
  const pill = runPill(gt, run).label;
  const checks = run.current?.row.result?.checks ?? [];
  if (checks.length > 0) {
    const passed = checks.filter((check) => check.status === "passed").length;
    return `${pill} · ${gt`${{ passed }} of ${{ total: checks.length }} checks`}`;
  }
  if (run.status === "needs" || run.status === "stopped") {
    return `${pill} · ${gt`no checks reported`}`;
  }
  return pill;
}

function hasWaitingSignal(run: RunItem, attempt: RunAttempt | null): boolean {
  if (attempt?.status === "needs" && !attempt.limited) return true;
  if (attempt?.row.result?.status === "waiting") return true;
  return (
    run.shell.hasPendingApprovals ||
    run.shell.hasPendingUserInput ||
    run.shell.hasActionableProposedPlan
  );
}

function stepRangeText(steps: readonly RunStep[], format: TimestampFormat): string | null {
  const times = steps.flatMap((step) => (step.at ? [step.at] : []));
  const firstIso = times[0];
  const lastIso = times[times.length - 1];
  if (!firstIso || !lastIso) return null;
  const first = formatShortTimestamp(firstIso, format);
  const last = formatShortTimestamp(lastIso, format);
  if (!first) return null;
  if (!last || first === last) return first;
  return `${first}–${last}`;
}

function handleTabListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  const key = event.key;
  if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
  );
  if (tabs.length === 0) return;
  const currentIndex = tabs.indexOf(document.activeElement as HTMLButtonElement);
  if (currentIndex === -1) return;
  const isRtl = getComputedStyle(event.currentTarget).direction === "rtl";
  const forward = isRtl ? "ArrowLeft" : "ArrowRight";
  let nextIndex = currentIndex;
  if (key === "Home") nextIndex = 0;
  else if (key === "End") nextIndex = tabs.length - 1;
  else if (key === forward) nextIndex = (currentIndex + 1) % tabs.length;
  else nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
  event.preventDefault();
  tabs[nextIndex]?.focus();
}

function TabAvatar({
  entry,
  size,
}: {
  readonly entry: RunItem["entry"];
  readonly size: "sm" | "md" | "lg";
}) {
  const iconSize = size === "sm" ? 12 : size === "md" ? 14 : 15;
  return (
    <span data-runs-result-avatar="" data-size={size} aria-hidden="true">
      <ProviderMark entry={entry} size={iconSize} />
    </span>
  );
}

function SnapshotSurface({
  item,
  attempt,
  busy,
  onOpen,
  onAccounts,
  canRetry,
  isHistorical,
  noticeVisible,
  timestampFormat,
}: {
  readonly item: RunItem;
  readonly attempt: RunAttempt | null;
  readonly busy: boolean;
  readonly onOpen: RunsView["onOpen"];
  readonly onAccounts: RunsView["onAccounts"];
  readonly canRetry: boolean;
  readonly isHistorical: boolean;
  readonly noticeVisible: boolean;
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const version = attempt?.row.version ?? null;
  const previewRef: ScopedThreadRef = attempt?.row.ref ?? {
    environmentId: item.shell.environmentId,
    threadId: item.shell.id,
  };
  const image = usePreviewVersionImage(previewRef, version?.id ?? null);
  const imageFailed = image.src !== null && brokenSrc === image.src;
  const result = attempt?.row.result ?? null;

  if (attempt === null) {
    return (
      <section data-runs-result-card="" aria-label={gt`Attempt output`}>
        <div data-runs-result-card-body="">
          <div data-runs-result-card-empty="">
            <strong>{busy ? gt`Loading attempt details…` : gt`Attempt details unavailable`}</strong>
            <p>{gt`Wait for the selected attempt to load, or open its chat.`}</p>
            <button
              type="button"
              data-runs-result-btn=""
              data-variant="ghost"
              data-size="sm"
              onClick={() => onOpen(item, "chat")}
            >
              <MessageSquareIcon size={14} aria-hidden="true" />
              {gt`Open chat`}
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (version !== null) {
    const address = snapshotAddress(version);
    const branch = version.branch ?? attempt.row.shell?.branch ?? item.shell.branch;
    const capturedTime = formatDayAwareTimestamp(version.createdAt, timestampFormat);
    const dimensions = `${version.width} × ${version.height}`;
    return (
      <figure data-runs-result-browser="">
        <div data-runs-result-urlbar="">
          <span data-runs-result-dots="" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span data-runs-result-address="">
            {address.isFile ? (
              <FileCode2Icon size={11} aria-hidden="true" />
            ) : (
              <GlobeIcon size={11} aria-hidden="true" />
            )}
            <code>
              <bdi>{address.label}</bdi>
            </code>
          </span>
          <span data-runs-result-grow="" />
          <span data-runs-result-snap-tag="">
            <i data-runs-result-snap-dot="" aria-hidden="true" />
            <span>
              {branch
                ? gt`Snapshot v${{ version: version.version }} · ${{ branch }}`
                : gt`Snapshot v${{ version: version.version }}`}
            </span>
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-runs-result-icon-btn=""
                  aria-label={gt`Reload snapshot image`}
                  onClick={() => {
                    setBrokenSrc(null);
                    image.retry();
                  }}
                >
                  <RotateCwIcon size={13} aria-hidden="true" />
                </button>
              }
            />
            <TooltipPopup>{gt`Reload snapshot image`}</TooltipPopup>
          </Tooltip>
        </div>

        <div data-runs-result-stage="">
          {image.src && !imageFailed ? (
            <img
              src={image.src}
              alt={gt`${{ agent: item.agent }} captured snapshot v${{ version: version.version }}`}
              draggable={false}
              onError={() => setBrokenSrc(image.src)}
            />
          ) : (
            <div data-runs-result-frame-empty="">
              <p>
                {image.loading
                  ? gt`Loading saved snapshot…`
                  : (image.error ?? gt`Snapshot image unavailable.`)}
              </p>
              <div data-runs-result-frame-actions="">
                {!image.loading && (
                  <button
                    type="button"
                    data-runs-result-btn=""
                    data-variant="ghost"
                    data-size="sm"
                    onClick={() => {
                      setBrokenSrc(null);
                      image.retry();
                    }}
                  >
                    <RotateCwIcon size={13} aria-hidden="true" />
                    {gt`Retry`}
                  </button>
                )}
                <button
                  type="button"
                  data-runs-result-btn=""
                  data-variant="ghost"
                  data-size="sm"
                  onClick={() => onOpen(item, "preview")}
                >
                  <ArrowUpRightIcon size={13} aria-hidden="true" />
                  {gt`Open preview`}
                </button>
              </div>
            </div>
          )}
        </div>

        <figcaption data-runs-result-frame-foot="">
          <span>
            {gt`Saved snapshot (not live) · ${{ dimensions }}`}
            {capturedTime ? ` · ${capturedTime}` : ""}
          </span>
          <button type="button" data-runs-result-link="" onClick={() => onOpen(item, "preview")}>
            {gt`Open preview`}
            <ArrowUpRightIcon size={13} aria-hidden="true" />
          </button>
        </figcaption>
      </figure>
    );
  }

  if (result?.answer) {
    return (
      <section data-runs-result-card="" aria-label={gt`Reply`}>
        <div data-runs-result-card-head="">
          <span data-runs-result-card-title="">
            <MessageSquareIcon size={14} aria-hidden="true" />
            {gt`Reply`}
          </span>
          <span data-runs-result-pill="" data-tone="muted">
            {gt`No preview captured`}
          </span>
        </div>
        <div data-runs-result-card-body="">
          <div data-runs-result-markdown="">
            <ReplyMarkdown text={result.answer} />
          </div>
          {result.filesReported && (result.files.length > 0 || result.moreFiles > 0) && (
            <div data-runs-result-frame-actions="" data-align="start">
              <button
                type="button"
                data-runs-result-btn=""
                data-variant="ghost"
                data-size="sm"
                onClick={() => onOpen(item, "changes")}
              >
                <FileCode2Icon size={13} aria-hidden="true" />
                {gt`Open changes`}
              </button>
            </div>
          )}
        </div>
      </section>
    );
  }

  if (result?.filesReported && (result.files.length > 0 || result.moreFiles > 0)) {
    return (
      <section data-runs-result-card="" aria-label={gt`Changed files`}>
        <div data-runs-result-card-head="">
          <span data-runs-result-card-title="">
            <FileCode2Icon size={14} aria-hidden="true" />
            {fileCountText(gt, result)}
          </span>
          <span data-runs-result-pill="" data-tone="muted">
            {gt`No preview captured`}
          </span>
        </div>
        <div data-runs-result-card-body="">
          <ul data-runs-result-files="">
            {result.files.slice(0, 6).map((file) => (
              <li key={file.path} data-runs-result-file="">
                <FileCode2Icon size={13} aria-hidden="true" />
                <code>
                  <bdi>{file.path}</bdi>
                </code>
                <span data-runs-result-add="">+{file.additions ?? "?"}</span>
                <span data-runs-result-del="">−{file.deletions ?? "?"}</span>
              </li>
            ))}
          </ul>
          {result.files.length > 6 || result.moreFiles > 0 ? (
            <p data-runs-result-empty="">
              {gt`${plural(
                { count: Math.max(0, result.files.length - 6) + result.moreFiles },
                {
                  one: part`${n} more file in changes`,
                  other: part`${n} more files in changes`,
                },
              )}`}
            </p>
          ) : null}
          <div data-runs-result-frame-actions="" data-align="start">
            <button
              type="button"
              data-runs-result-btn=""
              data-variant="ghost"
              data-size="sm"
              onClick={() => onOpen(item, "changes")}
            >
              <GitCompareArrowsIcon size={13} aria-hidden="true" />
              {gt`Open changes`}
            </button>
          </div>
        </div>
      </section>
    );
  }

  const waiting = hasWaitingSignal(item, attempt);
  const emptyHeading =
    attempt.status === "working"
      ? gt`Working. No snapshot yet.`
      : attempt.status === "needs"
        ? attempt.limited
          ? gt`Paused before a preview was captured`
          : gt`Waiting for your reply`
        : attempt.status === "stopped"
          ? gt`Stopped without a snapshot`
          : gt`No preview captured`;
  const emptyBody =
    attempt.reason ??
    (attempt.status === "working"
      ? gt`Steps and evidence below update as this run progresses.`
      : waiting
        ? gt`Open chat to respond or approve the pending request.`
        : gt`This attempt has no saved screenshot or final reply to display.`);

  return (
    <section data-runs-result-card="" aria-label={gt`Attempt output`}>
      <div data-runs-result-card-head="">
        <span data-runs-result-card-title="">{gt`Output`}</span>
        <span data-runs-result-pill="" data-tone="muted">
          {resultStatusLabel(gt, result)}
        </span>
      </div>
      <div data-runs-result-card-body="">
        <div data-runs-result-card-empty="">
          <strong>{emptyHeading}</strong>
          <p>{emptyBody}</p>
          {!noticeVisible && (
            <div data-runs-result-frame-actions="" data-align="start">
              <button
                type="button"
                data-runs-result-btn=""
                data-variant={waiting && !isHistorical ? "primary" : "ghost"}
                data-size="sm"
                onClick={() => onOpen(item, "chat")}
              >
                <MessageSquareIcon size={13} aria-hidden="true" />
                {gt`Open chat`}
              </button>
              {!isHistorical && canRetry && attempt.canResume && (
                <button
                  type="button"
                  data-runs-result-btn=""
                  data-variant="ghost"
                  data-size="sm"
                  disabled={busy}
                  onClick={() => onAccounts(item)}
                >
                  <KeyRoundIcon size={13} aria-hidden="true" />
                  {gt`Choose account`}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function AttemptNotice({
  view,
  isHistorical,
  timestampFormat,
}: {
  readonly view: RunsView;
  readonly isHistorical: boolean;
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const { item, attempt, busy, canRetry, onAccounts, onFollow, onOpen } = view;

  if (isHistorical) {
    return (
      <div data-runs-result-notice="" data-tone="muted" role="status">
        <div data-runs-result-notice-copy="">
          <span data-runs-result-notice-icon="" aria-hidden="true">
            <HistoryIcon size={16} />
          </span>
          <div>
            <strong>{gt`Kept attempt · ${{ agent: item.agent }}`}</strong>
            <p>{gt`Showing an earlier attempt kept after recovery. It is not the latest run.`}</p>
          </div>
        </div>
        <div data-runs-result-notice-actions="">
          <button type="button" data-runs-result-link="" onClick={() => onFollow(item)}>
            {gt`Back to latest`}
            <ArrowRightIcon size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  if (!attempt) return null;
  const waiting = hasWaitingSignal(item, attempt);
  const showNotice =
    attempt.status === "needs" ||
    waiting ||
    (attempt.status === "stopped" && Boolean(attempt.reason));
  if (!showNotice) return null;

  const heading = attempt.limited
    ? gt`${{ agent: item.agent }} reached its plan limit`
    : waiting
      ? gt`${{ agent: item.agent }} is waiting for you`
      : attempt.status === "stopped"
        ? gt`${{ agent: item.agent }} stopped`
        : gt`${{ agent: item.agent }} needs attention`;
  const resetText = attempt.resetAt
    ? formatDayAwareTimestamp(attempt.resetAt, timestampFormat)
    : null;
  const checkpointText = attempt.checkpointAt
    ? formatDayAwareTimestamp(attempt.checkpointAt, timestampFormat)
    : null;

  return (
    <div
      data-runs-result-notice=""
      data-tone={attempt.status === "stopped" && !waiting ? "muted" : "amber"}
    >
      <div data-runs-result-notice-copy="">
        <span data-runs-result-notice-icon="" aria-hidden="true">
          {attempt.limited ? <HourglassIcon size={16} /> : <CircleAlertIcon size={16} />}
        </span>
        <div>
          <strong>{heading}</strong>
          {attempt.reason && <p>{attempt.reason}</p>}
          {(resetText || attempt.lastFile || checkpointText) && (
            <div data-runs-result-notice-meta="">
              {resetText && <span>{gt`Resets ${{ time: resetText }}`}</span>}
              {attempt.lastFile && (
                <span>
                  {gt`Last file:`}{" "}
                  <code>
                    <bdi>{attempt.lastFile}</bdi>
                  </code>
                </span>
              )}
              {checkpointText && <span>{gt`Checkpoint ${{ time: checkpointText }}`}</span>}
            </div>
          )}
        </div>
      </div>
      <div data-runs-result-notice-actions="">
        {canRetry && attempt.canResume && (
          <button
            type="button"
            data-runs-result-btn=""
            data-variant="primary"
            data-size="sm"
            disabled={busy}
            onClick={() => onAccounts(item)}
          >
            <KeyRoundIcon size={13} aria-hidden="true" />
            {gt`Choose account`}
          </button>
        )}
        {(waiting || attempt.status === "needs") && (
          <button
            type="button"
            data-runs-result-btn=""
            data-variant={canRetry && attempt.canResume ? "ghost" : "primary"}
            data-size="sm"
            onClick={() => onOpen(item, "chat")}
          >
            <MessageSquareIcon size={13} aria-hidden="true" />
            {gt`Open chat`}
          </button>
        )}
      </div>
    </div>
  );
}

function stepIcon(status: RunStep["status"]) {
  switch (status) {
    case "done":
      return <CheckIcon size={12} strokeWidth={2.4} aria-hidden="true" />;
    case "working":
      // Static icon avoids continuously repainting animations on high-refresh displays.
      return <CircleDotIcon size={12} aria-hidden="true" />;
    case "failed":
      return <CircleXIcon size={12} aria-hidden="true" />;
    default:
      return <CircleDashedIcon size={12} aria-hidden="true" />;
  }
}

function stepStatusWord(gt: GT, status: RunStep["status"]): string {
  switch (status) {
    case "done":
      return gt`Done`;
    case "working":
      return gt`In progress`;
    case "failed":
      return gt`Failed`;
    default:
      return gt`Pending`;
  }
}

function StepsAndEvidence({
  item,
  attempt,
  stepsHeadingId,
  stepsHeadingRef,
  onOpen,
  timestampFormat,
}: {
  readonly item: RunItem;
  readonly attempt: RunAttempt | null;
  readonly stepsHeadingId: string;
  readonly stepsHeadingRef: RefObject<HTMLHeadingElement | null>;
  readonly onOpen: RunsView["onOpen"];
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const evidenceHeadingId = useId();
  const result = attempt?.row.result ?? null;
  const steps = attempt?.steps ?? [];
  const pending = attempt?.pending ?? [];
  const doneCount = steps.filter((step) => step.status === "done").length;
  const failedCount = steps.filter((step) => step.status === "failed").length;
  const workingCount = steps.filter((step) => step.status === "working").length;
  const range = stepRangeText(steps, timestampFormat);
  const branch = attempt?.row.shell?.branch ?? attempt?.row.version?.branch ?? item.shell.branch;
  const model = attempt?.row.model || item.model;
  const checkpointText = attempt?.checkpointAt
    ? formatDayAwareTimestamp(attempt.checkpointAt, timestampFormat)
    : null;

  const stepsMetaParts: string[] = [];
  if (steps.length > 0) {
    stepsMetaParts.push(gt`${{ done: doneCount }} of ${{ total: steps.length }}`);
    if (failedCount > 0) stepsMetaParts.push(gt`${{ count: failedCount }} failed`);
    if (workingCount > 0) stepsMetaParts.push(gt`${{ count: workingCount }} active`);
  }
  if (range) stepsMetaParts.push(range);

  return (
    <div data-runs-result-two="">
      <section data-runs-result-section="" aria-labelledby={stepsHeadingId}>
        <div data-runs-result-sh="">
          <h2 id={stepsHeadingId} ref={stepsHeadingRef} tabIndex={-1}>
            {gt`Steps`}
          </h2>
          {stepsMetaParts.length > 0 && <span>{stepsMetaParts.join(" · ")}</span>}
        </div>
        {steps.length === 0 ? (
          <p data-runs-result-empty="">
            {attempt === null
              ? gt`Waiting for attempt details.`
              : attempt.status === "working"
                ? gt`Waiting for steps to report.`
                : gt`No steps reported for this attempt.`}
          </p>
        ) : (
          <ol data-runs-result-steps="">
            {withOccurrenceKeys(steps, (step) => `${step.title}:${step.at ?? ""}`).map(
              ({ key, item: step }) => {
                const stepTime = step.at ? formatShortTimestamp(step.at, timestampFormat) : "";
                return (
                  <li key={key} data-runs-result-step="" data-status={step.status}>
                    {stepIcon(step.status)}
                    <span data-runs-result-sr="">{stepStatusWord(gt, step.status)}: </span>
                    <span data-runs-result-step-title="">{step.title}</span>
                    {stepTime && step.at && <time dateTime={step.at}>{stepTime}</time>}
                  </li>
                );
              },
            )}
          </ol>
        )}
        {pending.length > 0 && (
          <div data-runs-result-pending="">
            <span data-runs-result-subhead="">{gt`Still pending`}</span>
            <ul data-runs-result-steps="">
              {withOccurrenceKeys(pending, (entry) => entry).map(({ key, item: entry }) => (
                <li key={key} data-runs-result-step="" data-status="pending">
                  <CircleDashedIcon size={12} aria-hidden="true" />
                  <span data-runs-result-step-title="">{entry}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section data-runs-result-section="" aria-labelledby={evidenceHeadingId}>
        <div data-runs-result-sh="">
          <h2 id={evidenceHeadingId}>{gt`Evidence`}</h2>
          <span>{fileCountText(gt, result)}</span>
        </div>

        {!result ? (
          <p data-runs-result-empty="">{gt`Evidence is not available for this attempt yet.`}</p>
        ) : !result.filesReported ? (
          <p data-runs-result-empty="">{gt`File changes were not reported for this attempt.`}</p>
        ) : result.files.length === 0 && result.moreFiles === 0 ? (
          <p data-runs-result-empty="">{gt`No file changes reported.`}</p>
        ) : (
          <>
            <ul data-runs-result-files="">
              {result.files.map((file) => (
                <li key={file.path} data-runs-result-file="">
                  <FileCode2Icon size={13} aria-hidden="true" />
                  <code>
                    <bdi>{file.path}</bdi>
                  </code>
                  <span data-runs-result-add="">+{file.additions ?? "?"}</span>
                  <span data-runs-result-del="">−{file.deletions ?? "?"}</span>
                </li>
              ))}
            </ul>
            <div data-runs-result-ev-row="">
              {result.moreFiles > 0 ? (
                <span>
                  {gt`${plural(
                    { count: result.moreFiles },
                    {
                      one: part`${n} more file omitted`,
                      other: part`${n} more files omitted`,
                    },
                  )}`}
                </span>
              ) : (
                <span />
              )}
              <button
                type="button"
                data-runs-result-link=""
                onClick={() => onOpen(item, "changes")}
              >
                {gt`Open changes`}
                <ArrowUpRightIcon size={12} aria-hidden="true" />
              </button>
            </div>
          </>
        )}

        {result && result.checks.length > 0 ? (
          <ul data-runs-result-checks="" aria-label={gt`Checks`}>
            {result.checks.map((check) => (
              <li key={check.name} data-runs-result-check="" data-status={check.status}>
                {check.status === "passed" ? (
                  <CircleCheckIcon size={12} aria-hidden="true" />
                ) : check.status === "failed" ? (
                  <CircleXIcon size={12} aria-hidden="true" />
                ) : (
                  <CircleHelpIcon size={12} aria-hidden="true" />
                )}
                <span data-runs-result-sr="">
                  {check.status === "passed"
                    ? gt`Passed:`
                    : check.status === "failed"
                      ? gt`Failed:`
                      : gt`Unknown:`}{" "}
                </span>
                <span>{check.name}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p data-runs-result-empty="">{gt`No checks reported.`}</p>
        )}

        <dl data-runs-result-details="">
          <div>
            <dt>{gt`Status`}</dt>
            <dd>{resultStatusLabel(gt, result)}</dd>
          </div>
          {branch && (
            <div>
              <dt>{gt`Branch`}</dt>
              <dd>
                <bdi>{branch}</bdi>
              </dd>
            </div>
          )}
          {model && (
            <div>
              <dt>{gt`Model`}</dt>
              <dd>{model}</dd>
            </div>
          )}
          <div>
            <dt>{gt`Time`}</dt>
            <dd>{formatDuration(gt, result?.elapsedMs ?? null)}</dd>
          </div>
          {result && (result.inputTokens !== null || result.outputTokens !== null) && (
            <div>
              <dt>{gt`Tokens`}</dt>
              <dd>
                {gt`${{ input: result.inputTokens?.toLocaleString() ?? "?" }} in · ${{ output: result.outputTokens?.toLocaleString() ?? "?" }} out`}
              </dd>
            </div>
          )}
          {checkpointText && (
            <div>
              <dt>{gt`Checkpoint`}</dt>
              <dd>{checkpointText}</dd>
            </div>
          )}
        </dl>
      </section>
    </div>
  );
}

export function RunsResult({ view }: { readonly view: RunsView }) {
  const gt = useGT();
  const baseId = useId();
  const stepsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const { group, item, attempt, stage, busy, error, canRetry, canReview } = view;
  const isComparison = group.comparison !== null;
  const hasOtherRuns = group.runs.length > 1;
  const latestAttempt = item.current ?? item.attempts[item.attempts.length - 1] ?? null;
  const historicalAttempts =
    item.attempts.length > 1
      ? item.attempts.filter((candidate) => !isSameAttempt(candidate, latestAttempt))
      : [];
  const isHistorical =
    attempt !== null && latestAttempt !== null && !isSameAttempt(attempt, latestAttempt);
  const activeAttempt = attempt;
  const isResultLayout = stage === "result" && !isHistorical;
  const isPickedView = item.picked && !isHistorical;
  const isCompleted = activeAttempt?.row.result?.status === "completed";
  const canPickCurrent = isComparison && !isHistorical && !item.picked && isCompleted;
  const canResumeLatest = canRetry && !isHistorical && Boolean(activeAttempt?.canResume);
  const waiting = !isHistorical && hasWaitingSignal(item, activeAttempt);
  const noticeVisible =
    isHistorical ||
    (activeAttempt !== null &&
      (activeAttempt.status === "needs" ||
        waiting ||
        (activeAttempt.status === "stopped" && Boolean(activeAttempt.reason))));
  const itemIndex = group.runs.findIndex((run) => run.key === item.key);
  const otherRun = hasOtherRuns
    ? (group.runs[(itemIndex >= 0 ? itemIndex + 1 : 0) % group.runs.length] ?? null)
    : null;
  const stepsHeadingId = `${baseId}-steps`;

  let selectedTabId = `${baseId}-run-${item.key}`;
  if (isHistorical && activeAttempt) {
    const matchIndex = historicalAttempts.findIndex((candidate) =>
      isSameAttempt(candidate, activeAttempt),
    );
    if (matchIndex !== -1) selectedTabId = `${baseId}-hist-${matchIndex}`;
  }

  const branch =
    activeAttempt?.row.shell?.branch ?? activeAttempt?.row.version?.branch ?? item.shell.branch;
  const pickMetaParts: string[] = [];
  if (branch) pickMetaParts.push(branch);
  if (activeAttempt?.row.result) {
    pickMetaParts.push(fileCountText(gt, activeAttempt.row.result));
    pickMetaParts.push(checkSummaryText(gt, activeAttempt.row.result));
  }

  const handleJumpToSteps = () => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    stepsHeadingRef.current?.scrollIntoView({
      behavior: reduce ? "auto" : "smooth",
      block: "start",
    });
    stepsHeadingRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      data-runs-result=""
      data-layout={isResultLayout ? "result" : "follow"}
      aria-busy={busy || undefined}
    >
      <div data-runs-result-tabs-bar="">
        <div
          role="tablist"
          aria-label={gt`Runs and attempts`}
          data-runs-result-tablist=""
          onKeyDown={handleTabListKeyDown}
        >
          {group.runs.map((run) => {
            const tabId = `${baseId}-run-${run.key}`;
            const selected = run.key === item.key && !isHistorical;
            const pill = runPill(gt, run);
            return (
              <button
                key={run.key}
                id={tabId}
                type="button"
                role="tab"
                data-runs-result-tab=""
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                ref={selected ? revealActive : undefined}
                onClick={() => view.onFollow(run)}
              >
                <TabAvatar entry={run.entry} size="sm" />
                <strong>{run.agent}</strong>
                <span data-runs-result-pill="" data-tone={pill.tone}>
                  {pill.label}
                </span>
              </button>
            );
          })}
          {withOccurrenceKeys(historicalAttempts, (historical) =>
            attemptKey(historical, historical.row.run.threadId),
          ).map(({ key: histKey, item: historical }, index) => {
            const runId: RunId | undefined = historical.row.result?.runId;
            const tabId = `${baseId}-hist-${index}`;
            const selected = isHistorical && isSameAttempt(activeAttempt, historical);
            const label =
              historicalAttempts.length === 1
                ? gt`First attempt`
                : gt`Attempt ${{ number: index + 1 }}`;
            return (
              <button
                key={histKey}
                id={tabId}
                type="button"
                role="tab"
                data-runs-result-tab=""
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                disabled={runId === undefined}
                ref={selected ? revealActive : undefined}
                onClick={() => {
                  if (runId !== undefined) view.onFollow(item, runId);
                }}
              >
                <TabAvatar entry={historical.row.entry ?? item.entry} size="sm" />
                <strong>{label}</strong>
                <span data-runs-result-pill="" data-tone="muted">
                  {gt`Kept`}
                </span>
              </button>
            );
          })}
        </div>

        <div data-runs-result-tab-actions="">
          {isComparison && hasOtherRuns && (
            <button type="button" data-runs-result-tab-action="" onClick={view.onCompare}>
              <Columns2Icon size={14} aria-hidden="true" />
              {gt`Compare`}
            </button>
          )}
          <button type="button" data-runs-result-tab-action="" onClick={handleJumpToSteps}>
            <ListTreeIcon size={14} aria-hidden="true" />
            {gt`Steps`}
          </button>
        </div>
      </div>

      <div role="tabpanel" aria-labelledby={selectedTabId} data-runs-result-body="">
        <AttemptNotice view={view} isHistorical={isHistorical} timestampFormat={timestampFormat} />

        <SnapshotSurface
          item={item}
          attempt={activeAttempt}
          busy={busy}
          onOpen={view.onOpen}
          onAccounts={view.onAccounts}
          canRetry={canRetry}
          isHistorical={isHistorical}
          noticeVisible={noticeVisible}
          timestampFormat={timestampFormat}
        />

        {isPickedView && (
          <div data-runs-result-pickbar="">
            <TabAvatar entry={item.entry} size="lg" />
            <div data-runs-result-pickbar-copy="">
              <strong>{item.model ? `${item.agent} · ${item.model}` : item.agent}</strong>
              <span>
                {pickMetaParts.length > 0
                  ? `${pickMetaParts.join(" · ")} · ${gt`picked`}`
                  : gt`Picked for this comparison`}
              </span>
            </div>
            <button
              type="button"
              data-runs-result-link=""
              disabled={busy}
              onClick={() => view.onPick(null)}
            >
              <Undo2Icon size={13} aria-hidden="true" />
              {gt`Unpick`}
            </button>
          </div>
        )}

        <StepsAndEvidence
          item={item}
          attempt={activeAttempt}
          stepsHeadingId={stepsHeadingId}
          stepsHeadingRef={stepsHeadingRef}
          onOpen={view.onOpen}
          timestampFormat={timestampFormat}
        />

        {activeAttempt?.row.version && activeAttempt.row.result?.answer && (
          <details data-runs-result-reply="">
            <summary>
              <MessageSquareIcon size={13} aria-hidden="true" />
              {gt`Reply`}
            </summary>
            <div data-runs-result-markdown="">
              <ReplyMarkdown text={activeAttempt.row.result.answer} />
            </div>
          </details>
        )}
      </div>

      {error && (
        <div data-runs-result-error="" role="alert">
          <CircleAlertIcon size={15} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <footer
        data-runs-result-foot=""
        data-layout={isPickedView && isResultLayout ? "result" : "follow"}
      >
        {isPickedView && isResultLayout ? (
          <>
            <div data-runs-result-foot-actions="">
              <button
                type="button"
                data-runs-result-btn=""
                data-variant="primary"
                onClick={() => view.onOpen(item, "chat")}
              >
                <MessageSquareIcon size={15} aria-hidden="true" />
                {gt`Continue with ${{ agent: item.agent }}`}
                <ArrowRightIcon size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                data-runs-result-btn=""
                data-variant="ghost"
                disabled={!canReview || busy}
                aria-describedby={!canReview ? `${baseId}-review-note` : undefined}
                onClick={view.onReview}
              >
                <GitCompareArrowsIcon size={15} aria-hidden="true" />
                {gt`Review before applying`}
              </button>
            </div>
            <span id={`${baseId}-review-note`} data-runs-result-note="">
              {canReview
                ? gt`Opens ${{ agent: item.agent }}’s chat and branch. Applying changes needs approval.`
                : gt`Opens ${{ agent: item.agent }}’s chat and branch. Review is unavailable right now.`}
            </span>
          </>
        ) : (
          <>
            {otherRun && (
              <span data-runs-result-other="">
                <TabAvatar entry={otherRun.entry} size="md" />
                <span data-runs-result-other-text="">
                  <strong>{otherRun.agent}</strong> {otherRunSummary(gt, otherRun)}
                </span>
              </span>
            )}
            <div data-runs-result-foot-actions="">
              {otherRun && (
                <button
                  type="button"
                  data-runs-result-btn=""
                  data-variant="ghost"
                  onClick={() => view.onFollow(otherRun)}
                >
                  <ArrowLeftRightIcon size={14} aria-hidden="true" />
                  {gt`See ${{ agent: otherRun.agent }}’s steps`}
                </button>
              )}
              {isHistorical ? (
                <button
                  type="button"
                  data-runs-result-btn=""
                  data-variant="primary"
                  onClick={() => view.onFollow(item)}
                >
                  {gt`Back to latest`}
                  <ArrowRightIcon size={14} aria-hidden="true" />
                </button>
              ) : (
                <>
                  {canResumeLatest && (
                    <button
                      type="button"
                      data-runs-result-btn=""
                      data-variant={canPickCurrent ? "ghost" : "primary"}
                      disabled={busy}
                      onClick={() => view.onAccounts(item)}
                    >
                      <KeyRoundIcon size={14} aria-hidden="true" />
                      {gt`Choose account`}
                    </button>
                  )}
                  {canPickCurrent && (
                    <button
                      type="button"
                      data-runs-result-btn=""
                      data-variant="primary"
                      disabled={busy}
                      onClick={() => view.onPick(item)}
                    >
                      <CheckIcon size={14} aria-hidden="true" />
                      {gt`Pick ${{ agent: item.agent }}`}
                    </button>
                  )}
                  {isPickedView && (
                    <button
                      type="button"
                      data-runs-result-btn=""
                      data-variant="ghost"
                      disabled={busy || !canReview}
                      onClick={view.onReview}
                    >
                      <GitCompareArrowsIcon size={14} aria-hidden="true" />
                      {gt`Review before applying`}
                    </button>
                  )}
                  {!canResumeLatest && !canPickCurrent && waiting && (
                    <button
                      type="button"
                      data-runs-result-btn=""
                      data-variant="primary"
                      onClick={() => view.onOpen(item, "chat")}
                    >
                      <MessageSquareIcon size={14} aria-hidden="true" />
                      {gt`Open chat`}
                    </button>
                  )}
                  <button
                    type="button"
                    data-runs-result-btn=""
                    data-variant={
                      canPickCurrent || canResumeLatest || waiting || isPickedView
                        ? "ghost"
                        : "primary"
                    }
                    onClick={() => view.onOpen(item, "preview")}
                  >
                    {gt`Open preview`}
                    <ArrowUpRightIcon size={14} aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </footer>
    </div>
  );
}
