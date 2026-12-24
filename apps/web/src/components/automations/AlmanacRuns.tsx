/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in AlmanacRuns.css and parent Almanac.css. */
import type { ScheduledTaskRunSummary } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleX,
  History,
  Hourglass,
  LoaderCircle,
  MessagesSquare,
  OctagonPause,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SkipForward,
  Square,
  SquareTerminal,
  X,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  buildStopPreserveKind,
  buildVoyageModel,
  canExecuteStopConfirm,
  canOpenThread,
  classifyRunStatus,
  classifyStepStatus,
  computeRunDurationMs,
  countCompletedSteps,
  evidenceMatchesSelection,
  formatDurationMs,
  formatRunTimestamp,
  formatStepTime,
  isRunRetryCandidate,
  isStopConfirmActive,
  isStopConfirmEligible,
  readSkipIfRunning,
  runIdentityKey,
  selectDisplayedRun,
  type ArmedStopState,
  type RunKind,
  type StepVisualState,
  type VoyageMilestone,
  type VoyageModel,
} from "./AlmanacRuns.logic";
import type { AlmanacProps } from "./AlmanacTypes";
import "./AlmanacRuns.css";

const VOYAGE_W = 860;
const VOYAGE_H = 168;
const HORIZON_Y = 46;
const WATER_Y = 112;
const CLOUD_D =
  "M0 30C4 22 12 19 20 21C22 11 34 6 44 11C50 2 66 1 72 12C80 8 92 12 92 21C97 21 100 26 100 30Z";

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

const VOYAGE_RIPPLES = (() => {
  const q = seededRandom(5);
  return Array.from({ length: 38 }, (_, index) => ({
    id: index,
    x: Math.round(q() * VOYAGE_W * 10) / 10,
    y: Math.round((HORIZON_Y + 10 + q() * 110) * 10) / 10,
    w: Math.round((5 + q() * 16) * 10) / 10,
  }));
})();

const VOYAGE_GLINTS = (() => {
  const q = seededRandom(11);
  return Array.from({ length: 9 }, (_, index) => ({
    id: index,
    x: Math.round((470 - 8 - index * 4) * 10) / 10,
    y: Math.round((HORIZON_Y + 5 + index * 6) * 10) / 10,
    w: Math.round((16 + index * 8 + q() * 2) * 10) / 10,
    opacity: Math.round((0.85 - index * 0.08) * 100) / 100,
    warm: index % 2 === 1,
  }));
})();

function trackPathD(endX: number): string {
  const steps = 16;
  const clampedEnd = Math.max(70, Math.min(790, endX));
  const points: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const x = 70 + ((clampedEnd - 70) * i) / steps;
    const t = (x - 70) / (736 - 70);
    const y = WATER_Y + Math.sin(t * Math.PI * 3.5) * 4;
    points.push(`${i === 0 ? "M" : "L"}${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`);
  }
  return points.join(" ");
}

function aheadPathD(startX: number): string {
  const clampedStart = Math.max(70, Math.min(790, startX));
  if (clampedStart >= 790) return "";
  const steps = 12;
  const points: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const x = clampedStart + ((790 - clampedStart) * i) / steps;
    const t = (x - 70) / (736 - 70);
    const y = WATER_Y + Math.sin(t * Math.PI * 3.5) * 4;
    points.push(`${i === 0 ? "M" : "L"}${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`);
  }
  return points.join(" ");
}

function stepGlyph(state: StepVisualState): string {
  switch (state) {
    case "ok":
      return "✓";
    case "fail":
      return "×";
    case "stop":
      return "■";
    case "run":
      return "●";
    case "note":
      return "›";
    case "todo":
      return "○";
  }
}

export function statusLabelFor(
  kind: RunKind,
  rawStatus: string | null,
  gt: ReturnType<typeof useGT>,
): string {
  switch (kind) {
    case "preparing":
      return gt`Preparing`;
    case "queued":
      return gt`Queued`;
    case "starting":
      return gt`Starting`;
    case "running":
      return gt`Running`;
    case "approval":
      return gt`Needs you`;
    case "waiting":
      return gt`Waiting`;
    case "completed":
      return gt`Completed`;
    case "passed":
      return gt`Passed`;
    case "failed":
      return gt`Failed`;
    case "interrupted":
      return gt`Interrupted`;
    case "stopped":
      return gt`Stopped`;
    case "rolled_back":
      return gt`Rolled back`;
    case "unknown":
      return rawStatus && rawStatus.trim() !== "" ? rawStatus : gt`Unknown`;
  }
}

function headlineFor(
  displayedRun: ScheduledTaskRunSummary | null,
  kind: RunKind,
  gt: ReturnType<typeof useGT>,
): string {
  if (!displayedRun) return gt`No runs yet`;
  const number = displayedRun.number;
  switch (kind) {
    case "approval":
      return gt`Run #${{ number }} needs your approval`;
    case "preparing":
      return gt`Run #${{ number }} is preparing`;
    case "queued":
      return gt`Run #${{ number }} is queued`;
    case "starting":
      return gt`Run #${{ number }} is starting`;
    case "waiting":
      return gt`Run #${{ number }} is waiting`;
    case "running":
      return gt`Run #${{ number }} is running`;
    case "completed":
      return gt`Run #${{ number }} completed`;
    case "passed":
      return gt`Run #${{ number }} passed`;
    case "failed":
      return gt`Run #${{ number }} failed`;
    case "interrupted":
      return gt`Run #${{ number }} was interrupted`;
    case "stopped":
      return gt`Run #${{ number }} stopped`;
    case "rolled_back":
      return gt`Run #${{ number }} rolled back`;
    case "unknown":
      return gt`Run #${{ number }}`;
  }
}

function runStatusIcon(kind: RunKind, size: number) {
  switch (kind) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
      return <LoaderCircle size={size} aria-hidden="true" />;
    case "approval":
    case "waiting":
      return <Hourglass size={size} aria-hidden="true" />;
    case "completed":
    case "passed":
      return <CircleCheck size={size} aria-hidden="true" />;
    case "failed":
      return <CircleX size={size} aria-hidden="true" />;
    case "interrupted":
    case "stopped":
    case "rolled_back":
      return <OctagonPause size={size} aria-hidden="true" />;
    case "unknown":
      return <CircleAlert size={size} aria-hidden="true" />;
  }
}

function milestoneCopy(
  milestone: VoyageMilestone,
  gt: ReturnType<typeof useGT>,
): { readonly top: string; readonly bottom: string } {
  switch (milestone.kind) {
    case "idle":
      return { top: gt`Ready`, bottom: gt`No runs yet` };
    case "started":
      return { top: milestone.timeLabel ?? gt`Start`, bottom: gt`Started` };
    case "completed_steps": {
      const count = milestone.count ?? 0;
      return {
        top: gt`Done`,
        bottom: count === 1 ? gt`1 completed step` : gt`${{ count }} completed steps`,
      };
    }
    case "approval":
      return {
        top: milestone.tone === "now" ? gt`Now` : (milestone.timeLabel ?? gt`Check`),
        bottom: milestone.tone === "now" ? gt`Needs approval` : gt`Approved`,
      };
    case "active":
      return {
        top: gt`Now`,
        bottom: milestone.title ?? gt`Running`,
      };
    case "loading":
      return { top: gt`Now`, bottom: gt`Loading steps` };
    case "unavailable":
      return { top: gt`Status`, bottom: gt`Details unavailable` };
    case "failed":
      return {
        top: milestone.timeLabel ?? gt`Stopped`,
        bottom: milestone.title ?? gt`Failed`,
      };
    case "stopped":
      return {
        top: milestone.timeLabel ?? gt`Ended`,
        bottom: milestone.title ?? gt`Stopped`,
      };
    case "completed":
      return {
        top: milestone.timeLabel ?? gt`Done`,
        bottom: gt`Completed`,
      };
    case "next":
      return {
        top: gt`Next`,
        bottom: milestone.title ?? gt`Queued`,
      };
    case "step":
      return {
        top: milestone.timeLabel ?? "",
        bottom: milestone.title ?? gt`Step`,
      };
  }
}

function VoyageGraphic(props: { readonly model: VoyageModel; readonly summaryText: string }) {
  const gt = useGT();
  const rawId = useId();
  const idPrefix = rawId.replaceAll(":", "");
  const skyId = `${idPrefix}-sky`;
  const waterId = `${idPrefix}-water`;
  const cutId = `${idPrefix}-cut`;
  const { model, summaryText } = props;
  const donePath = trackPathD(model.progressX);
  const aheadPath =
    model.mode === "active" || model.mode === "idle" ? aheadPathD(model.progressX) : "";
  const boatY =
    Math.round((WATER_Y + Math.sin(((model.boatX - 70) / (736 - 70)) * Math.PI * 3.5) * 4) * 10) /
    10;

  return (
    <>
      <figure className="ap-voyage">
        <svg
          className="ap-voyage-svg"
          xmlns="http://www.w3.org/2000/svg"
          viewBox={`0 0 ${VOYAGE_W} ${VOYAGE_H}`}
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={skyId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="ap-vy-sky0" />
              <stop offset="1" className="ap-vy-sky1" />
            </linearGradient>
            <linearGradient id={waterId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="ap-vy-water0" />
              <stop offset="0.18" className="ap-vy-water1" />
              <stop offset="1" className="ap-vy-water2" />
            </linearGradient>
            <filter id={cutId} x="-8%" y="-8%" width="116%" height="130%">
              <feDropShadow
                dx="0"
                dy="1.2"
                stdDeviation="1"
                className="ap-vy-shadow"
                floodOpacity="0.2"
              />
            </filter>
          </defs>

          <rect x="0" y="0" width={VOYAGE_W} height={HORIZON_Y + 1} fill={`url(#${skyId})`} />
          <circle cx="470" cy={HORIZON_Y} r="40" className="ap-vy-sun-halo" />
          <circle cx="470" cy={HORIZON_Y} r="26" className="ap-vy-sun" />
          <g transform="translate(110 10) scale(0.6)" filter={`url(#${cutId})`}>
            <path d={CLOUD_D} className="ap-vy-cloud-l" />
          </g>
          <g transform="translate(650 6) scale(0.7)" filter={`url(#${cutId})`}>
            <path d={CLOUD_D} className="ap-vy-cloud-r" />
          </g>
          <path d="M300 18q2.8-2.4 5.6 0q2.8-2.4 5.6 0" className="ap-vy-bird" strokeWidth="1.2" />
          <path d="M316 12q2.2-1.9 4.4 0q2.2-1.9 4.4 0" className="ap-vy-bird" strokeWidth="1.1" />
          <path
            d={`M0 ${HORIZON_Y}V36C60 30 120 38 190 33C260 28 320 40 400 36C480 32 560 26 640 32C720 38 790 28 860 32V${HORIZON_Y}Z`}
            className="ap-vy-far"
            filter={`url(#${cutId})`}
          />

          <rect
            x="0"
            y={HORIZON_Y}
            width={VOYAGE_W}
            height={VOYAGE_H - HORIZON_Y}
            fill={`url(#${waterId})`}
          />
          {VOYAGE_GLINTS.map((glint) => (
            <line
              key={glint.id}
              x1={glint.x}
              y1={glint.y}
              x2={glint.x + glint.w}
              y2={glint.y}
              className={glint.warm ? "ap-vy-glint-warm" : "ap-vy-glint-cool"}
              strokeWidth="1.6"
              opacity={glint.opacity}
            />
          ))}
          {VOYAGE_RIPPLES.map((ripple) => (
            <line
              key={ripple.id}
              x1={ripple.x}
              y1={ripple.y}
              x2={ripple.x + ripple.w}
              y2={ripple.y}
              className="ap-vy-ripple"
              strokeWidth="1.1"
            />
          ))}

          {model.progressX > 70 && (
            <>
              <path d={donePath} className="ap-vy-track-halo" strokeWidth="5" />
              <path
                d={donePath}
                className={
                  model.mode === "failed"
                    ? "ap-vy-track-fail"
                    : model.mode === "stopped"
                      ? "ap-vy-track-stop"
                      : "ap-vy-track-sea"
                }
                strokeWidth="2.2"
              />
            </>
          )}
          {aheadPath !== "" && (
            <path
              d={aheadPath}
              className="ap-vy-track-ahead"
              strokeWidth="1.4"
              strokeDasharray="3 6"
            />
          )}

          <g filter={`url(#${cutId})`}>
            <path d={`M0 ${WATER_Y - 2}H70L66 ${WATER_Y + 4}H0Z`} className="ap-vy-pier-deck" />
            {[6, 24, 42, 60].map((px) => (
              <rect
                key={px}
                x={px}
                y={WATER_Y + 4}
                width="3"
                height="22"
                className="ap-vy-pier-post"
              />
            ))}
            <path d={`M14 ${WATER_Y - 2}v-24`} className="ap-vy-lamp-post" strokeWidth="1.8" />
            <circle cx="14" cy={WATER_Y - 28} r="3.6" className="ap-vy-lamp" />
          </g>

          <g filter={`url(#${cutId})`}>
            <g transform={`translate(452 ${WATER_Y + 4}) scale(0.85)`}>
              <path d="M-8 0H8L5 -50H-5Z" className="ap-vy-lh-body" />
              <path d="M-6.6 -18H6.6L5.9 -30H-5.9Z" className="ap-vy-terra" />
              <path d="M0 0H8L5 -50H0Z" className="ap-vy-lh-shade" />
              <rect x="-7" y="-54" width="14" height="4" className="ap-vy-deep" />
              <rect
                x="-4.6"
                y="-64"
                width="9.2"
                height="10"
                className={model.lighthouseLit ? "ap-vy-lamp" : "ap-vy-lamp-dim"}
              />
              <path d="M-6 -64H6L1 -71H-1Z" className="ap-vy-terra" />
              <rect x="-1.8" y="-9" width="3.6" height="9" className="ap-vy-deep" />
            </g>
            <path
              d={`M440 ${WATER_Y + 4}C446 ${WATER_Y - 2} 462 ${WATER_Y - 2} 468 ${WATER_Y + 4}Z`}
              className="ap-vy-spit"
            />
            {model.lighthouseLit && (
              <>
                <path
                  d={`M455 ${WATER_Y - 47}L540 ${WATER_Y - 64}L540 ${WATER_Y - 32}Z`}
                  className="ap-vy-beam-r"
                />
                <path
                  d={`M449 ${WATER_Y - 47}L380 ${WATER_Y - 60}L380 ${WATER_Y - 36}Z`}
                  className="ap-vy-beam-l"
                />
              </>
            )}
          </g>

          {model.buoys.map((buoy) => (
            <g key={buoy.id} filter={`url(#${cutId})`}>
              <ellipse cx={buoy.x} cy={buoy.y + 7} rx="7" ry="1.8" className="ap-vy-buoy-shadow" />
              <circle
                cx={buoy.x}
                cy={buoy.y}
                r="6.5"
                className={`ap-vy-buoy-${buoy.state}`}
                strokeWidth={buoy.state === "run" ? "2" : "1.6"}
              />
              {buoy.state === "ok" && (
                <path
                  d={`M${buoy.x - 2.6} ${buoy.y}l1.8 1.9 3.6-3.6`}
                  className="ap-vy-buoy-glyph"
                  strokeWidth="1.4"
                />
              )}
              {buoy.state === "fail" && (
                <path
                  d={`M${buoy.x - 2.4} ${buoy.y - 2.4}l4.8 4.8M${buoy.x + 2.4} ${buoy.y - 2.4}l-4.8 4.8`}
                  className="ap-vy-buoy-glyph"
                  strokeWidth="1.4"
                />
              )}
              {buoy.state === "stop" && (
                <rect
                  x={buoy.x - 2.4}
                  y={buoy.y - 2.4}
                  width="4.8"
                  height="4.8"
                  rx="0.6"
                  className="ap-vy-buoy-mark"
                />
              )}
              {(buoy.state === "run" || buoy.state === "note") && (
                <circle
                  cx={buoy.x}
                  cy={buoy.y}
                  r="2.4"
                  className={buoy.state === "run" ? "ap-vy-buoy-dot-run" : "ap-vy-buoy-mark"}
                />
              )}
            </g>
          ))}

          {model.mode === "active" && model.boatX > 105 && (
            <path
              d={`M${model.boatX - 40} ${boatY + 5}C${model.boatX - 30} ${boatY + 8} ${model.boatX - 22} ${boatY + 6} ${model.boatX - 12} ${boatY + 4}M${model.boatX - 38} ${boatY - 2}C${model.boatX - 28} ${boatY} ${model.boatX - 22} ${boatY} ${model.boatX - 14} ${boatY - 1}`}
              className="ap-vy-wake"
              strokeWidth="1.2"
            />
          )}

          <g transform={`translate(${model.boatX} ${boatY}) scale(1.12)`}>
            <path d="M-13 -2H15L10 3H-8Z" className="ap-vy-deep" />
            <path d="M0 -30V-4H-11Z" className="ap-vy-sail-l" />
            <path d="M2 -26V-4H12Z" className="ap-vy-sail-r" />
            <path d="M1 -31V-2" className="ap-vy-mast" strokeWidth="1.1" />
            <g opacity="0.35">
              <path d="M-11 4H13L9 8H-7Z" className="ap-vy-ref-hull" />
              <path d="M0 6V24H-9Z" className="ap-vy-ref-sail" />
              <path d="M2 6V20H10Z" className="ap-vy-ref-sail-dim" />
            </g>
          </g>

          <g filter={`url(#${cutId})`}>
            <path
              d={`M780 ${WATER_Y + 8}C800 ${WATER_Y - 8} 840 ${WATER_Y - 14} 860 ${WATER_Y - 16}V${WATER_Y + 12}H780Z`}
              className="ap-vy-hill"
            />
            <g transform={`translate(816 ${WATER_Y - 6})`}>
              <rect x="0" y="-15" width="22" height="15" className="ap-vy-wall" />
              <path d="M-3 -15H25L18 -25H4Z" className="ap-vy-terra" />
              <rect x="4.4" y="-9.3" width="5" height="6" className="ap-vy-lamp" />
              <rect x="13.6" y="-9.3" width="5" height="6" className="ap-vy-win-warm" />
              <rect x="9.2" y="-6" width="5" height="6" className="ap-vy-deep" />
            </g>
            <g transform={`translate(806 ${WATER_Y - 4}) scale(0.7)`}>
              <path
                d="M0 0L-8 0-3 -8-6 -8-1.5 -16-4 -16 0 -25 4 -16 1.5 -16 6 -8 3 -8 8 0Z"
                className="ap-vy-tree-a"
              />
              <rect x="-1" y="0" width="2" height="3" className="ap-vy-trunk" />
            </g>
            <g transform={`translate(848 ${WATER_Y - 12}) scale(0.8)`}>
              <path
                d="M0 0L-8 0-3 -8-6 -8-1.5 -16-4 -16 0 -25 4 -16 1.5 -16 6 -8 3 -8 8 0Z"
                className="ap-vy-tree-b"
              />
              <rect x="-1" y="0" width="2" height="3" className="ap-vy-trunk" />
            </g>
          </g>
        </svg>

        <ol className="ap-voyage-labels" aria-label={gt`Run progress milestones`}>
          {model.milestones.map((milestone) => {
            const copy = milestoneCopy(milestone, gt);
            const toneClass =
              milestone.tone === "now"
                ? " ap-vnow"
                : milestone.tone === "next"
                  ? " ap-vnext"
                  : milestone.tone === "fail"
                    ? " ap-vfail"
                    : "";
            return (
              <li
                key={milestone.id}
                className={`ap-vl ap-vl-${milestone.align}${toneClass}`}
                style={{ left: `${milestone.xPct}%` }}
              >
                {copy.top}
                <b>{copy.bottom}</b>
              </li>
            );
          })}
        </ol>
        <figcaption className="ap-s5-sr-only">{summaryText}</figcaption>
      </figure>

      <ol className="ap-voyage-compact" aria-label={gt`Run progress milestones`}>
        {model.milestones.map((milestone) => {
          const copy = milestoneCopy(milestone, gt);
          return (
            <li key={milestone.id}>
              <span>{copy.top}</span>
              <b>{copy.bottom}</b>
            </li>
          );
        })}
      </ol>
    </>
  );
}

export function AlmanacRuns(props: AlmanacProps) {
  const gt = useGT();
  const { selected, run, evidence, busy, now, open, onRun, onThread, refresh } = props;
  const displayedRun = selectDisplayedRun(selected, run);
  const evidenceMatches = evidenceMatchesSelection(selected, run);
  const currentRunKey = runIdentityKey(selected, displayedRun);
  const steps = evidenceMatches ? evidence.steps : [];
  const approval = evidenceMatches ? evidence.approval : null;
  const evidenceLoading = evidenceMatches ? evidence.loading : false;
  const evidenceError = evidenceMatches ? evidence.error : null;
  const evidenceResult = evidenceMatches ? evidence.result : null;
  const evidenceBusy = evidenceMatches ? evidence.busy : false;
  const canStop = evidenceMatches ? evidence.canStop : false;

  const statusInfo = classifyRunStatus(
    displayedRun?.status ?? null,
    approval ? 1 : (displayedRun?.approvalCount ?? 0),
  );
  const isActive = statusInfo.phase === "active";
  const stopEligible = isStopConfirmEligible({
    currentRunKey,
    runStatus: displayedRun?.status ?? null,
    canStop,
    evidenceMatches,
    evidenceLoading,
    evidenceError,
    evidenceBusy,
    busy,
  });

  const [armedStop, setArmedStop] = useState<ArmedStopState | null>(null);
  const [stepToggles, setStepToggles] = useState<Readonly<Record<string, boolean>>>({});
  const nextNonceRef = useRef(1);
  const submittedNonceRef = useRef<number | null>(null);
  const pendingFocusKeepRef = useRef(false);
  const stopTriggerRef = useRef<HTMLButtonElement | null>(null);
  const stopHeadingId = useId();
  const stopDescId = useId();
  const approvalHeadingId = useId();

  // Clear armed confirmation immediately if the run switches or stops being eligible so switching back cannot reopen it.
  if (armedStop !== null && (armedStop.key !== currentRunKey || !stopEligible)) {
    setArmedStop(null);
  }

  const stopConfirmOpen = isStopConfirmActive({
    armed: armedStop,
    currentRunKey,
    runStatus: displayedRun?.status ?? null,
    canStop,
    evidenceMatches,
    evidenceLoading,
    evidenceError,
    evidenceBusy,
    busy,
  });

  const startTs = formatRunTimestamp(displayedRun?.startedAt, now, selected.timeZone);
  const completedTs = formatRunTimestamp(displayedRun?.completedAt, now, selected.timeZone);
  const nextRunTs = formatRunTimestamp(selected.task.nextRunAt, now, selected.timeZone);
  const runDurationMs = computeRunDurationMs(displayedRun, now);
  const runDurationLabel = formatDurationMs(runDurationMs, "label");
  const completedStepCount = countCompletedSteps(steps);
  const threadAvailable = canOpenThread(selected, displayedRun);
  const skipIfRunning = readSkipIfRunning(selected.task.schedule);
  const preserveKind = buildStopPreserveKind(selected);
  const voyageModel = buildVoyageModel({
    run: displayedRun,
    steps,
    hasApproval: approval !== null,
    evidenceLoading,
    evidenceError,
    nowMs: now,
    timeZone: selected.timeZone,
  });

  const chipStatusText = displayedRun
    ? statusLabelFor(statusInfo.kind, displayedRun.status, gt)
    : selected.task.enabled
      ? gt`Ready`
      : gt`Paused`;
  const chipText =
    displayedRun &&
    runDurationLabel !== null &&
    (isActive || statusInfo.kind === "completed" || statusInfo.kind === "passed")
      ? gt`${{ status: chipStatusText }} · ${{ duration: runDurationLabel }}`
      : chipStatusText;
  const chipToneClass = displayedRun
    ? statusInfo.tone === "wait"
      ? "ap-wait"
      : statusInfo.tone === "run"
        ? "ap-run"
        : statusInfo.tone === "ok"
          ? "ap-ok"
          : statusInfo.tone === "fail"
            ? "ap-fail"
            : "ap-mute"
    : "ap-mute";

  let eyebrowText: string;
  if (!displayedRun) {
    eyebrowText = gt`Run history · ${{ machine: selected.machine }}`;
  } else if (startTs) {
    const startedAtText = startTs.isToday ? startTs.clock : startTs.dateTime;
    eyebrowText = gt`Run #${{ number: displayedRun.number }} · started ${{ time: startedAtText }} on ${{ machine: selected.machine }}`;
  } else {
    eyebrowText = gt`Run #${{ number: displayedRun.number }} · ${{ machine: selected.machine }}`;
  }

  let subtitleText: string;
  if (!displayedRun) {
    if (!selected.task.enabled) {
      subtitleText = gt`This automation is paused. Run history appears here once it runs.`;
    } else if (nextRunTs) {
      subtitleText = gt`Next scheduled run: ${{ time: nextRunTs.isToday ? nextRunTs.clock : nextRunTs.dateTime }}.`;
    } else {
      subtitleText = selected.scheduleLabel;
    }
  } else if (evidenceError !== null) {
    subtitleText = gt`Detailed step output is currently unavailable.`;
  } else if (approval) {
    subtitleText = gt`Waiting for your decision before continuing.`;
  } else if (isActive) {
    if (completedStepCount > 0) {
      subtitleText =
        completedStepCount === 1
          ? gt`1 step completed so far.`
          : gt`${{ count: completedStepCount }} steps completed so far.`;
    } else if (startTs) {
      subtitleText = gt`Started on ${{ machine: selected.machine }} at ${{ time: startTs.isToday ? startTs.clock : startTs.dateTime }}.`;
    } else {
      subtitleText = gt`Running on ${{ machine: selected.machine }}.`;
    }
  } else if (completedTs && runDurationLabel) {
    subtitleText = gt`Finished ${{ time: completedTs.isToday ? completedTs.clock : completedTs.dateTime }} in ${{ duration: runDurationLabel }}.`;
  } else if (completedTs) {
    subtitleText = gt`Finished ${{ time: completedTs.isToday ? completedTs.clock : completedTs.dateTime }}.`;
  } else {
    subtitleText = gt`Reported by ${{ machine: selected.machine }}.`;
  }

  const preserveScheduleText = (() => {
    switch (preserveKind) {
      case "paused":
        return gt`This automation stays paused.`;
      case "webhook":
        return gt`This webhook stays configured to listen.`;
      case "once":
        return gt`The automation settings are not changed.`;
      case "scheduled_next":
        return nextRunTs
          ? gt`${{
              time: nextRunTs.isToday
                ? gt`Today at ${{ clock: nextRunTs.clock }}`
                : nextRunTs.dateTime,
            }} stays on the schedule.`
          : gt`The current schedule is not changed.`;
      case "schedule_unchanged":
        return gt`The current schedule is not changed.`;
    }
  })();

  const keepSummaryText =
    completedStepCount > 0
      ? completedStepCount === 1
        ? gt`1 completed step and the conversation are kept`
        : gt`${{ count: completedStepCount }} completed steps and the conversation are kept`
      : gt`Completed output and the conversation are kept`;

  const voyageSummaryText = (() => {
    if (!displayedRun) return gt`No runs recorded yet.`;
    if (evidenceError !== null) {
      return gt`Run #${{ number: displayedRun.number }}: ${{ status: chipStatusText }}. Step details are unavailable.`;
    }
    if (steps.length > 0) {
      return gt`Run #${{ number: displayedRun.number }}: ${{ status: chipStatusText }}. ${{ completed: completedStepCount }} of ${{ total: steps.length }} steps completed.`;
    }
    return gt`Run #${{ number: displayedRun.number }}: ${{ status: chipStatusText }}.`;
  })();

  const handleToggleStopPrompt = () => {
    if (stopConfirmOpen) {
      setArmedStop(null);
      stopTriggerRef.current?.focus();
      return;
    }
    if (!stopEligible || currentRunKey === null) return;
    const nonce = nextNonceRef.current;
    nextNonceRef.current += 1;
    pendingFocusKeepRef.current = true;
    setArmedStop({ key: currentRunKey, nonce });
  };

  const handleCancelStop = () => {
    setArmedStop(null);
    stopTriggerRef.current?.focus();
  };

  const handleConfirmStop = () => {
    if (armedStop === null) return;
    const allowed = canExecuteStopConfirm({
      armed: armedStop,
      expectedKey: armedStop.key,
      expectedNonce: armedStop.nonce,
      submittedNonce: submittedNonceRef.current,
      currentRunKey,
      runStatus: displayedRun?.status ?? null,
      canStop,
      evidenceMatches,
      evidenceLoading,
      evidenceError,
      evidenceBusy,
      busy,
    });
    if (!allowed) {
      setArmedStop(null);
      return;
    }
    submittedNonceRef.current = armedStop.nonce;
    setArmedStop(null);
    evidence.stop();
  };

  const handleDecision = (approvalId: string, allow: boolean) => {
    if (!evidenceMatches || !approval || approval.id !== approvalId) return;
    if (!approval.canDecide || evidenceBusy || busy) return;
    evidence.decide(approvalId, allow);
  };

  const focusKeepRunningOnMount = (node: HTMLButtonElement | null) => {
    if (node && pendingFocusKeepRef.current) {
      pendingFocusKeepRef.current = false;
      node.focus();
    }
  };

  const primaryRetryLabel = !displayedRun
    ? gt`Run now`
    : isRunRetryCandidate(displayedRun.status)
      ? gt`Retry`
      : gt`Run again`;

  const activeRunForOverlap =
    displayedRun && isActive
      ? displayedRun
      : (selected.runs.find((entry) => classifyRunStatus(entry.status).phase === "active") ?? null);

  return (
    <div className="ap-s5-pane">
      <div className="ap-titleblock ap-tb5">
        <div className="ap-tb5-main">
          <div className="ap-eyebrow">
            <History size={13} aria-hidden="true" />
            {eyebrowText}
          </div>
          <h1 className="ap-h1 ap-h1s">{headlineFor(displayedRun, statusInfo.kind, gt)}</h1>
          <p className="ap-sub">{subtitleText}</p>
        </div>
        <div className="ap-tbactions">
          <span className={`ap-chip ${chipToneClass}`}>
            {displayedRun ? runStatusIcon(statusInfo.kind, 12.5) : null}
            {chipText}
          </span>
          {threadAvailable && (
            <button
              type="button"
              className="ap-btn ap-ghost"
              disabled={busy}
              onClick={() => onThread(selected, displayedRun ?? undefined)}
            >
              <MessagesSquare size={15} aria-hidden="true" />
              {gt`Open conversation`}
            </button>
          )}
          {displayedRun && isActive ? (
            <button
              ref={stopTriggerRef}
              type="button"
              className={`ap-btn ${stopConfirmOpen ? "ap-pressed" : "ap-ghost"}`}
              disabled={!stopEligible}
              aria-expanded={stopConfirmOpen}
              aria-controls={stopConfirmOpen ? stopHeadingId : undefined}
              onClick={handleToggleStopPrompt}
            >
              <Square size={13} aria-hidden="true" />
              {gt`Stop run`}
            </button>
          ) : selected.canRun ? (
            <button
              type="button"
              className="ap-btn ap-primary"
              disabled={busy}
              onClick={() => onRun(selected)}
            >
              <RotateCcw size={14} aria-hidden="true" />
              {primaryRetryLabel}
            </button>
          ) : null}
        </div>
      </div>

      <VoyageGraphic model={voyageModel} summaryText={voyageSummaryText} />

      <div className="ap-s5-grid">
        <div className="ap-s5-maincol">
          {stopConfirmOpen && displayedRun && (
            <section
              className="ap-stop"
              aria-labelledby={stopHeadingId}
              aria-describedby={stopDescId}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  handleCancelStop();
                }
              }}
            >
              <div className="ap-stophead">
                <span className="ap-stopicon" aria-hidden="true">
                  <OctagonPause size={18} />
                </span>
                <div>
                  <h2 id={stopHeadingId} className="ap-h2">
                    {gt`Stop run #${{ number: displayedRun.number }} on ${{ machine: selected.machine }}?`}
                  </h2>
                  <p id={stopDescId} className="ap-body">
                    {gt`Only this run stops. Other automations stay as they are.`}
                  </p>
                </div>
              </div>
              <ul className="ap-keep">
                <li>
                  <Check size={13} strokeWidth={2.6} aria-hidden="true" />
                  <span>{keepSummaryText}</span>
                </li>
                <li>
                  <CalendarDays size={13} aria-hidden="true" />
                  <span>{preserveScheduleText}</span>
                </li>
              </ul>
              <div className="ap-actions">
                <span className="ap-grow" />
                <button
                  ref={focusKeepRunningOnMount}
                  type="button"
                  className="ap-btn ap-ghost"
                  onClick={handleCancelStop}
                >
                  {gt`Keep running`}
                </button>
                <button
                  type="button"
                  className="ap-btn ap-danger"
                  disabled={!stopEligible}
                  onClick={handleConfirmStop}
                >
                  <Square size={13} aria-hidden="true" />
                  {gt`Stop this run`}
                </button>
              </div>
            </section>
          )}

          {approval && !stopConfirmOpen && (
            <section className="ap-approval" aria-labelledby={approvalHeadingId}>
              <div className="ap-stophead">
                <span className="ap-approval-icon" aria-hidden="true">
                  <ShieldAlert size={18} />
                </span>
                <div className="ap-tb5-main">
                  <h2 id={approvalHeadingId} className="ap-h2">
                    {approval.title}
                  </h2>
                  {approval.detail !== "" && <p className="ap-body">{approval.detail}</p>}
                  {approval.unavailableReason && (
                    <p className="ap-small">{approval.unavailableReason}</p>
                  )}
                </div>
              </div>
              <div className="ap-actions">
                <span className="ap-small">
                  {formatRunTimestamp(approval.at, now, selected.timeZone)?.dateTime ?? ""}
                </span>
                <span className="ap-grow" />
                <button
                  type="button"
                  className="ap-btn ap-ghost"
                  disabled={!approval.canDecide || evidenceBusy || busy}
                  onClick={() => handleDecision(approval.id, false)}
                >
                  <X size={14} aria-hidden="true" />
                  {gt`Decline`}
                </button>
                <button
                  type="button"
                  className="ap-btn ap-primary"
                  disabled={!approval.canDecide || evidenceBusy || busy}
                  onClick={() => handleDecision(approval.id, true)}
                >
                  <Check size={14} aria-hidden="true" />
                  {gt`Approve once`}
                </button>
              </div>
            </section>
          )}

          <section className="ap-term" aria-label={gt`Run output`}>
            <div className="ap-termhead">
              <SquareTerminal size={14} aria-hidden="true" />
              <b>{gt`Output`}</b>
              <span>{selected.machine}</span>
              <span className="ap-grow" />
              <span
                className={`ap-livedot${
                  evidenceError !== null
                    ? " ap-livedot-fail"
                    : displayedRun && isActive
                      ? ""
                      : " ap-livedot-idle"
                }`}
                aria-hidden="true"
              />
              {evidenceError !== null
                ? gt`Unavailable`
                : evidenceLoading
                  ? gt`Loading`
                  : displayedRun && isActive
                    ? gt`Live`
                    : displayedRun
                      ? chipStatusText
                      : gt`Idle`}
            </div>
            <div className="ap-term-body">
              {!displayedRun ? (
                <div className="ap-term-empty">
                  <strong>{gt`No run output yet`}</strong>
                  <span>
                    {gt`Start this automation or wait for its next trigger to see recorded steps and output here.`}
                  </span>
                </div>
              ) : evidenceError !== null ? (
                <div className="ap-term-empty" role="alert">
                  <strong>{gt`Step output unavailable`}</strong>
                  <span>{evidenceError}</span>
                  <button
                    type="button"
                    className="ap-term-refresh"
                    disabled={busy}
                    onClick={refresh}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    {gt`Refresh`}
                  </button>
                </div>
              ) : evidenceLoading && steps.length === 0 ? (
                <div className="ap-term-empty">
                  <strong>{gt`Loading run details…`}</strong>
                </div>
              ) : steps.length === 0 && !evidenceResult ? (
                <div className="ap-term-empty">
                  <strong>
                    {isActive ? gt`Waiting for step output…` : gt`No step output recorded`}
                  </strong>
                  <span>
                    {isActive
                      ? gt`Steps appear here as the run reports them.`
                      : gt`Open the conversation for the full thread history.`}
                  </span>
                </div>
              ) : (
                <>
                  {steps.map((step, index) => {
                    const state = classifyStepStatus(step.status);
                    const hasOutput = step.output !== null && step.output.trim() !== "";
                    const stepKey = `${currentRunKey ?? "none"}:${index}`;
                    const defaultOpen = state === "fail" || state === "run";
                    const expanded = stepToggles[stepKey] ?? defaultOpen;
                    const stepTime = formatStepTime(step.at, selected.timeZone);
                    const duration = formatDurationMs(step.durationMs, "compact");
                    const rowClass = `ap-ln ap-l${state}`;

                    return (
                      <div key={stepKey} className="ap-step-row">
                        {hasOutput ? (
                          <button
                            type="button"
                            className={`${rowClass} ap-step-toggle`}
                            aria-expanded={expanded}
                            onClick={() =>
                              setStepToggles((prev) => ({
                                ...prev,
                                [stepKey]: !expanded,
                              }))
                            }
                          >
                            <span className="ap-lt">{stepTime}</span>
                            <span className="ap-li" aria-hidden="true">
                              {stepGlyph(state)}
                            </span>
                            <span className="ap-lx">{step.title}</span>
                            {duration && <span className="ap-ld">{duration}</span>}
                            <span className="ap-step-chev" aria-hidden="true">
                              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            </span>
                          </button>
                        ) : (
                          <div className={rowClass}>
                            <span className="ap-lt">{stepTime}</span>
                            <span className="ap-li" aria-hidden="true">
                              {stepGlyph(state)}
                            </span>
                            <span className="ap-lx">{step.title}</span>
                            {duration && <span className="ap-ld">{duration}</span>}
                          </div>
                        )}
                        {hasOutput && expanded && <pre className="ap-step-out">{step.output}</pre>}
                      </div>
                    );
                  })}
                  {evidenceResult && evidenceResult.trim() !== "" && (
                    <div className="ap-term-result">
                      <div className="ap-term-result-label">{gt`Result`}</div>
                      <pre>{evidenceResult}</pre>
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
        </div>

        <aside className="ap-runs" aria-label={gt`Run history`}>
          <div className="ap-cardhead">
            <h2 className="ap-h3">{gt`Run history`}</h2>
            <span className="ap-grow" />
            <span className="ap-small">{selected.scheduleLabel}</span>
          </div>

          {selected.runs.length === 0 ? (
            <div className="ap-runs-empty">{gt`No recorded runs for this automation yet.`}</div>
          ) : (
            <ul>
              {selected.runs.map((entry) => {
                const entryInfo = classifyRunStatus(entry.status, entry.approvalCount);
                const entrySelected =
                  displayedRun !== null &&
                  entry.runId === displayedRun.runId &&
                  entry.threadId === displayedRun.threadId;
                const entryTs = formatRunTimestamp(entry.startedAt, now, selected.timeZone);
                const entryDateLabel = entryTs
                  ? entryTs.isToday
                    ? gt`Today, ${{ clock: entryTs.clock }}`
                    : entryTs.date
                  : gt`Start time unknown`;
                const entryDuration = formatDurationMs(computeRunDurationMs(entry, now), "label");
                const entryStatusWord = statusLabelFor(entryInfo.kind, entry.status, gt);
                const showRetry = selected.canRun && !busy && isRunRetryCandidate(entry.status);

                return (
                  <li
                    key={`${entry.threadId}:${entry.runId}`}
                    className={entrySelected ? "ap-cur" : undefined}
                  >
                    <button
                      type="button"
                      className="ap-run-select"
                      aria-current={entrySelected ? "true" : undefined}
                      onClick={() => open(selected, "runs", entry)}
                    >
                      <span className="ap-runno">#{entry.number}</span>
                      <span className="ap-what">
                        <b>{entryDateLabel}</b>
                        <span className={`ap-st ap-t${entryInfo.tone}`}>
                          {runStatusIcon(entryInfo.kind, 12.5)}
                          <b>{entryStatusWord}</b>
                          {entryDuration ? ` · ${entryDuration}` : ""}
                        </span>
                      </span>
                    </button>
                    {showRetry && (
                      <button
                        type="button"
                        className="ap-btn ap-mini"
                        aria-label={gt`Retry ${{ title: selected.task.title }} after run #${{ number: entry.number }}`}
                        onClick={() => onRun(selected)}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        {gt`Retry`}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {selected.task.schedule.type === "fixed_time" && (
            <div className={`ap-overlap${skipIfRunning ? "" : " ap-overlap-off"}`}>
              <SkipForward size={15} aria-hidden="true" />
              <span>
                <b>
                  {skipIfRunning ? gt`Overlap protection is on` : gt`Overlap protection is off`}
                </b>
                <small>
                  {skipIfRunning
                    ? activeRunForOverlap && nextRunTs
                      ? gt`If #${{ number: activeRunForOverlap.number }} is still going at ${{ time: nextRunTs.isToday ? nextRunTs.clock : nextRunTs.dateTime }}, that run is skipped.`
                      : gt`If a run is still going when the next scheduled run is due, that run is skipped.`
                    : gt`Scheduled runs are not skipped when a previous run is still active.`}
                </small>
              </span>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
