import type { ScheduledTask, ScheduledTaskRunSummary } from "@t3tools/contracts";
import type { AlmanacEvidence, AlmanacTask } from "./AlmanacTypes";

export type RunTone = "run" | "wait" | "ok" | "fail" | "mute";
export type RunPhase = "active" | "finished" | "unknown";
export type RunKind =
  | "preparing"
  | "queued"
  | "starting"
  | "running"
  | "waiting"
  | "approval"
  | "completed"
  | "passed"
  | "failed"
  | "interrupted"
  | "stopped"
  | "rolled_back"
  | "unknown";

export interface RunStatusInfo {
  readonly tone: RunTone;
  readonly phase: RunPhase;
  readonly kind: RunKind;
}

export type StepVisualState = "ok" | "fail" | "stop" | "run" | "note" | "todo";

export interface ArmedStopState {
  readonly key: string;
  readonly nonce: number;
}

export interface StopGuardParams {
  readonly currentRunKey: string | null;
  readonly runStatus: string | null;
  readonly canStop: boolean;
  readonly evidenceMatches: boolean;
  readonly evidenceLoading: boolean;
  readonly evidenceError: string | null;
  readonly evidenceBusy: boolean;
  readonly busy: boolean;
}

export interface FormattedTimestamp {
  readonly clock: string;
  readonly date: string;
  readonly shortDate: string;
  readonly dateTime: string;
  readonly isToday: boolean;
}

export type PreserveScheduleKind =
  | "paused"
  | "webhook"
  | "once"
  | "scheduled_next"
  | "schedule_unchanged";

export interface VoyageBuoy {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly state: StepVisualState;
  readonly title: string;
}

export type VoyageMilestoneKind =
  | "idle"
  | "started"
  | "completed_steps"
  | "step"
  | "approval"
  | "active"
  | "loading"
  | "unavailable"
  | "failed"
  | "stopped"
  | "completed"
  | "next";

export interface VoyageMilestone {
  readonly id: string;
  readonly xPct: number;
  readonly align: "left" | "center" | "right";
  readonly tone: "default" | "now" | "next" | "fail";
  readonly kind: VoyageMilestoneKind;
  readonly timeLabel: string | null;
  readonly count: number | null;
  readonly title: string | null;
}

export interface VoyageModel {
  readonly mode: "idle" | "active" | "completed" | "failed" | "stopped";
  readonly boatX: number;
  readonly progressX: number;
  readonly lighthouseLit: boolean;
  readonly buoys: readonly VoyageBuoy[];
  readonly totalSteps: number;
  readonly overflowCount: number;
  readonly milestones: readonly VoyageMilestone[];
}

const MAX_VOYAGE_BUOYS = 10;
const PIER_END_X = 70;
const TRACK_START_X = 112;
const TRACK_END_X = 736;
const HARBOR_BOAT_X = 758;
const IDLE_BOAT_X = 88;
const MID_ACTIVE_X = 560;
const WATERLINE_Y = 112;

export function classifyRunStatus(status: string | null, approvalCount = 0): RunStatusInfo {
  const normalized = (status ?? "").trim().toLowerCase();
  switch (normalized) {
    case "preparing":
      return { tone: "run", phase: "active", kind: "preparing" };
    case "queued":
      return { tone: "run", phase: "active", kind: "queued" };
    case "starting":
      return { tone: "run", phase: "active", kind: "starting" };
    case "running":
      return approvalCount > 0
        ? { tone: "wait", phase: "active", kind: "approval" }
        : { tone: "run", phase: "active", kind: "running" };
    case "waiting":
      return approvalCount > 0
        ? { tone: "wait", phase: "active", kind: "approval" }
        : { tone: "wait", phase: "active", kind: "waiting" };
    case "completed":
    case "succeeded":
      return { tone: "ok", phase: "finished", kind: "completed" };
    case "passed":
      return { tone: "ok", phase: "finished", kind: "passed" };
    case "failed":
    case "error":
    case "errored":
      return { tone: "fail", phase: "finished", kind: "failed" };
    case "interrupted":
      return { tone: "mute", phase: "finished", kind: "interrupted" };
    case "cancelled":
    case "canceled":
    case "stopped":
      return { tone: "mute", phase: "finished", kind: "stopped" };
    case "rolled_back":
      return { tone: "mute", phase: "finished", kind: "rolled_back" };
    default:
      return { tone: "mute", phase: "unknown", kind: "unknown" };
  }
}

export function classifyStepStatus(status: string): StepVisualState {
  switch (status.trim().toLowerCase()) {
    case "completed":
    case "succeeded":
    case "passed":
    case "ok":
    case "done":
    case "success":
      return "ok";
    case "failed":
    case "error":
    case "errored":
    case "timed_out":
    case "timeout":
      return "fail";
    case "cancelled":
    case "canceled":
    case "interrupted":
    case "aborted":
    case "stopped":
    case "rolled_back":
      return "stop";
    case "running":
    case "in_progress":
    case "active":
    case "starting":
    case "preparing":
    case "waiting":
      return "run";
    case "queued":
    case "pending":
    case "scheduled":
    case "todo":
      return "todo";
    default:
      return "note";
  }
}

function isRunActiveStatus(status: string | null): boolean {
  return classifyRunStatus(status).phase === "active";
}

export function isRunRetryCandidate(status: string | null): boolean {
  const { kind } = classifyRunStatus(status);
  return (
    kind === "failed" || kind === "interrupted" || kind === "stopped" || kind === "rolled_back"
  );
}

export function evidenceMatchesSelection(
  selected: AlmanacTask,
  explicitRun: ScheduledTaskRunSummary | null,
): boolean {
  return explicitRun === null || explicitRun.taskId === selected.task.id;
}

export function selectDisplayedRun(
  selected: AlmanacTask,
  explicitRun: ScheduledTaskRunSummary | null,
): ScheduledTaskRunSummary | null {
  if (explicitRun && explicitRun.taskId === selected.task.id) {
    const fresher = selected.runs.find(
      (entry) => entry.runId === explicitRun.runId && entry.threadId === explicitRun.threadId,
    );
    return fresher ?? explicitRun;
  }
  return selected.latest ?? selected.runs[0] ?? null;
}

export function runIdentityKey(
  task: Pick<AlmanacTask, "key" | "environmentId">,
  run: Pick<ScheduledTaskRunSummary, "runId" | "threadId"> | null,
): string | null {
  if (!run) return null;
  return `${task.environmentId}\u0000${task.key}\u0000${run.threadId}\u0000${run.runId}`;
}

export function isStopConfirmEligible(params: StopGuardParams): boolean {
  if (params.currentRunKey === null) return false;
  if (!params.evidenceMatches) return false;
  if (!isRunActiveStatus(params.runStatus)) return false;
  if (!params.canStop) return false;
  if (params.evidenceLoading || params.evidenceError !== null) return false;
  if (params.evidenceBusy || params.busy) return false;
  return true;
}

export function isStopConfirmActive(
  params: StopGuardParams & { readonly armed: ArmedStopState | null },
): boolean {
  if (params.armed === null) return false;
  if (params.armed.key !== params.currentRunKey) return false;
  return isStopConfirmEligible(params);
}

export function canExecuteStopConfirm(
  params: StopGuardParams & {
    readonly armed: ArmedStopState | null;
    readonly expectedKey: string;
    readonly expectedNonce: number;
    readonly submittedNonce: number | null;
  },
): boolean {
  if (!isStopConfirmActive(params)) return false;
  if (params.armed === null) return false;
  if (params.armed.key !== params.expectedKey) return false;
  if (params.armed.nonce !== params.expectedNonce) return false;
  if (params.submittedNonce === params.expectedNonce) return false;
  return true;
}

export function readSkipIfRunning(schedule: ScheduledTask["schedule"]): boolean {
  if (schedule.type !== "fixed_time") return false;
  return "skipIfRunning" in schedule && schedule.skipIfRunning === true;
}

function resolveTimeZone(timeZone: string | undefined): string | undefined {
  if (!timeZone || timeZone.trim() === "") return undefined;
  try {
    Intl.DateTimeFormat(undefined, { timeZone }).resolvedOptions();
    return timeZone;
  } catch {
    return undefined;
  }
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function formatDurationMs(
  ms: number | null | undefined,
  style: "compact" | "label",
): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  if (style === "label") {
    const totalMinutes = Math.floor(ms / 60_000);
    if (totalMinutes < 1) return "<1 min";
    if (totalMinutes < 60) return `${totalMinutes} min`;
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  if (ms < 1_000) return "<1s";
  const totalSeconds = Math.floor(ms / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

export function computeRunDurationMs(
  run: ScheduledTaskRunSummary | null,
  nowMs: number,
): number | null {
  if (!run) return null;
  const startMs = parseIsoMs(run.startedAt);
  if (startMs === null) return null;
  const completedMs = parseIsoMs(run.completedAt);
  if (completedMs !== null) {
    return completedMs >= startMs ? completedMs - startMs : null;
  }
  if (isRunActiveStatus(run.status) && Number.isFinite(nowMs) && nowMs >= startMs) {
    return nowMs - startMs;
  }
  return null;
}

function dayKey(ms: number, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return `${year}-${month}-${day}`;
}

export function formatRunTimestamp(
  iso: string | null | undefined,
  nowMs: number,
  rawTimeZone?: string,
): FormattedTimestamp | null {
  const ms = parseIsoMs(iso);
  if (ms === null) return null;
  const timeZone = resolveTimeZone(rawTimeZone);
  const value = new Date(ms);
  const clock = new Intl.DateTimeFormat(undefined, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(value);
  const date = new Intl.DateTimeFormat(undefined, {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(value);
  const shortDate = new Intl.DateTimeFormat(undefined, {
    timeZone,
    month: "short",
    day: "numeric",
  }).format(value);
  const dateTime = new Intl.DateTimeFormat(undefined, {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(value);
  const isToday = Number.isFinite(nowMs) && dayKey(ms, timeZone) === dayKey(nowMs, timeZone);
  return { clock, date, shortDate, dateTime, isToday };
}

export function formatStepTime(iso: string | null | undefined, rawTimeZone?: string): string {
  const ms = parseIsoMs(iso);
  if (ms === null) return "";
  const timeZone = resolveTimeZone(rawTimeZone);
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

export function countCompletedSteps(steps: AlmanacEvidence["steps"]): number {
  let count = 0;
  for (const step of steps) {
    if (classifyStepStatus(step.status) === "ok") count += 1;
  }
  return count;
}

export function canOpenThread(
  selected: AlmanacTask,
  displayedRun: ScheduledTaskRunSummary | null,
): boolean {
  return displayedRun !== null || selected.task.threadId !== null;
}

export function buildStopPreserveKind(selected: AlmanacTask): PreserveScheduleKind {
  if (!selected.task.enabled) return "paused";
  if (selected.task.schedule.type === "webhook") return "webhook";
  if (selected.task.schedule.type === "once") return "once";
  if (parseIsoMs(selected.task.nextRunAt) !== null) return "scheduled_next";
  return "schedule_unchanged";
}

function trackWaveY(x: number): number {
  const t = (x - PIER_END_X) / (TRACK_END_X - PIER_END_X);
  return Math.round((WATERLINE_Y + Math.sin(t * Math.PI * 3.5) * 4) * 10) / 10;
}

function selectBuoyIndices(steps: AlmanacEvidence["steps"]): readonly number[] {
  const n = steps.length;
  if (n <= MAX_VOYAGE_BUOYS) {
    return Array.from({ length: n }, (_, index) => index);
  }
  const picked = new Set<number>([0, n - 1]);
  for (let index = 0; index < n; index += 1) {
    if (picked.size >= MAX_VOYAGE_BUOYS) break;
    const state = classifyStepStatus(steps[index]!.status);
    if (state === "fail" || state === "stop" || state === "run") {
      picked.add(index);
    }
  }
  if (picked.size < MAX_VOYAGE_BUOYS) {
    const remaining = MAX_VOYAGE_BUOYS - picked.size;
    for (let slot = 1; slot <= remaining; slot += 1) {
      const idx = Math.round((slot * (n - 1)) / (remaining + 1));
      picked.add(idx);
    }
  }
  let cursor = 1;
  while (picked.size < MAX_VOYAGE_BUOYS && cursor < n - 1) {
    picked.add(cursor);
    cursor += 1;
  }
  return [...picked].sort((a, b) => a - b);
}

function toPercent(x: number): number {
  return Math.round((x / 860) * 1000) / 10;
}

export function buildVoyageModel(params: {
  readonly run: ScheduledTaskRunSummary | null;
  readonly steps: AlmanacEvidence["steps"];
  readonly hasApproval: boolean;
  readonly evidenceLoading: boolean;
  readonly evidenceError: string | null;
  readonly nowMs: number;
  readonly timeZone?: string;
}): VoyageModel {
  const { run, steps, hasApproval, evidenceLoading, evidenceError, nowMs, timeZone } = params;
  if (!run) {
    return {
      mode: "idle",
      boatX: IDLE_BOAT_X,
      progressX: PIER_END_X,
      lighthouseLit: false,
      buoys: [],
      totalSteps: 0,
      overflowCount: 0,
      milestones: [
        {
          id: "idle",
          xPct: toPercent(IDLE_BOAT_X),
          align: "left",
          tone: "default",
          kind: "idle",
          timeLabel: null,
          count: null,
          title: null,
        },
      ],
    };
  }

  const info = classifyRunStatus(run.status, hasApproval ? 1 : run.approvalCount);
  const mode: VoyageModel["mode"] =
    info.phase === "active"
      ? "active"
      : info.kind === "completed" || info.kind === "passed"
        ? "completed"
        : info.kind === "failed"
          ? "failed"
          : "stopped";

  const indices = selectBuoyIndices(steps);
  const buoys: VoyageBuoy[] = indices.map((stepIdx, pos) => {
    const step = steps[stepIdx]!;
    const x =
      indices.length === 1
        ? mode === "completed"
          ? 520
          : 410
        : Math.round(TRACK_START_X + (pos / (indices.length - 1)) * (TRACK_END_X - TRACK_START_X));
    return {
      id: `${run.runId}-step-${stepIdx}`,
      x,
      y: trackWaveY(x),
      state: classifyStepStatus(step.status),
      title: step.title,
    };
  });

  const activeBuoy = buoys.findLast((buoy) => buoy.state === "run");
  const failBuoy = buoys.findLast((buoy) => buoy.state === "fail" || buoy.state === "stop");
  const lastDoneBuoy = buoys.findLast((buoy) => buoy.state === "ok" || buoy.state === "note");

  let boatX = MID_ACTIVE_X;
  let progressX = MID_ACTIVE_X;
  if (mode === "completed") {
    boatX = HARBOR_BOAT_X;
    progressX = HARBOR_BOAT_X;
  } else if (mode === "failed" || mode === "stopped") {
    boatX = failBuoy?.x ?? lastDoneBuoy?.x ?? 380;
    progressX = boatX;
  } else if (info.kind === "queued" || info.kind === "preparing") {
    boatX = buoys.length === 0 ? 150 : Math.min(activeBuoy?.x ?? 180, MID_ACTIVE_X);
    progressX = boatX;
  } else if (activeBuoy) {
    boatX = activeBuoy.x;
    progressX = activeBuoy.x;
  } else if (lastDoneBuoy) {
    boatX = Math.min(lastDoneBuoy.x + 56, TRACK_END_X);
    progressX = boatX;
  } else if (buoys.length > 0 && buoys[0]!.state === "todo") {
    boatX = IDLE_BOAT_X;
    progressX = PIER_END_X;
  }

  const startTs = formatRunTimestamp(run.startedAt, nowMs, timeZone);
  const completedTs = formatRunTimestamp(run.completedAt, nowMs, timeZone);
  const completedCount = countCompletedSteps(steps);
  const approvalStep = hasApproval
    ? steps.find((step) => step.approvalId && step.status === "waiting")
    : steps.findLast((step) => step.approved === true);
  const lighthouseLit = hasApproval || approvalStep !== undefined;

  const milestones: VoyageMilestone[] = [
    {
      id: "started",
      xPct: toPercent(PIER_END_X + 12),
      align: "left",
      tone: "default",
      kind: "started",
      timeLabel: startTs?.clock ?? null,
      count: null,
      title: null,
    },
  ];

  if (completedCount > 0) {
    const firstDoneBuoy = buoys.find((buoy) => buoy.state === "ok");
    const x = Math.max(252, Math.min(316, firstDoneBuoy ? firstDoneBuoy.x + 40 : 250));
    milestones.push({
      id: "completed-steps",
      xPct: toPercent(x),
      align: "center",
      tone: "default",
      kind: "completed_steps",
      timeLabel: null,
      count: completedCount,
      title: null,
    });
  }

  const approvalX = 452;
  if (hasApproval || approvalStep) {
    const approvalTs = formatRunTimestamp(approvalStep?.at, nowMs, timeZone);
    milestones.push({
      id: "approval",
      xPct: toPercent(approvalX),
      align: "center",
      tone: hasApproval ? "now" : "default",
      kind: "approval",
      timeLabel: approvalTs?.clock ?? null,
      count: null,
      title: null,
    });
  }

  if (evidenceError !== null) {
    const rawX = Math.max(460, Math.min(620, boatX));
    const safeX =
      (hasApproval || approvalStep) && Math.abs(rawX - approvalX) < 120
        ? Math.min(650, approvalX + 132)
        : rawX;
    milestones.push({
      id: "unavailable",
      xPct: toPercent(safeX),
      align: "center",
      tone: "fail",
      kind: "unavailable",
      timeLabel: null,
      count: null,
      title: null,
    });
  } else if (evidenceLoading && steps.length === 0) {
    const rawX = Math.max(460, Math.min(620, boatX));
    const safeX =
      (hasApproval || approvalStep) && Math.abs(rawX - approvalX) < 120
        ? Math.min(650, approvalX + 132)
        : rawX;
    milestones.push({
      id: "loading",
      xPct: toPercent(safeX),
      align: "center",
      tone: "default",
      kind: "loading",
      timeLabel: null,
      count: null,
      title: null,
    });
  } else if (mode === "active") {
    const activeStep = steps.findLast((step) => classifyStepStatus(step.status) === "run");
    const hasPendingAfter = steps.some((step) => classifyStepStatus(step.status) === "todo");
    const skipDuplicateActive = hasApproval && (!activeStep || activeStep.approvalId !== undefined);
    if (!skipDuplicateActive) {
      let activeX = Math.max(300, Math.min(640, boatX));
      if ((hasApproval || approvalStep) && Math.abs(activeX - approvalX) < 120) {
        activeX = Math.min(640, approvalX + 132);
      }
      milestones.push({
        id: "active",
        xPct: toPercent(activeX),
        align: "center",
        tone: hasApproval ? "default" : "now",
        kind: "active",
        timeLabel: null,
        count: null,
        title: activeStep?.title ?? null,
      });
    }
    if (hasPendingAfter) {
      const nextStep = steps.findLast((step) => classifyStepStatus(step.status) === "todo");
      milestones.push({
        id: "next",
        xPct: toPercent(822),
        align: "right",
        tone: "next",
        kind: "next",
        timeLabel: null,
        count: null,
        title: nextStep?.title ?? null,
      });
    }
  } else if (mode === "completed") {
    milestones.push({
      id: "completed",
      xPct: toPercent(822),
      align: "right",
      tone: "default",
      kind: "completed",
      timeLabel: completedTs?.clock ?? null,
      count: null,
      title: null,
    });
  } else {
    const failedStep = steps.findLast((step) => {
      const state = classifyStepStatus(step.status);
      return state === "fail" || state === "stop";
    });
    let failX = Math.max(completedCount > 0 ? 464 : 260, Math.min(720, boatX));
    if ((hasApproval || approvalStep) && Math.abs(failX - approvalX) < 120) {
      failX = Math.min(720, approvalX + 132);
    }
    milestones.push({
      id: mode,
      xPct: toPercent(failX),
      align: failX > 640 ? "right" : "center",
      tone: "fail",
      kind: mode === "failed" ? "failed" : "stopped",
      timeLabel: completedTs?.clock ?? null,
      count: null,
      title: failedStep?.title ?? null,
    });
  }

  return {
    mode,
    boatX,
    progressX,
    lighthouseLit,
    buoys,
    totalSteps: steps.length,
    overflowCount: Math.max(0, steps.length - indices.length),
    milestones,
  };
}
