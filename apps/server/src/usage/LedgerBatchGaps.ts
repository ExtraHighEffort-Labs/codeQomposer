/**
 * The waits between a conversation's planned tasks, read offline from a usage export: how long,
 * made of what, whether the recorded prompt cache had expired, and what the next task wrote.
 */
import type { UsageReportStatus, UsageRequestKind } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { isCodexProvider } from "./LedgerCacheComparison.ts";

/** What is read of an exported request; a version 2 export lacks the optional cache fields. */
interface GapRequest {
  readonly kind: UsageRequestKind;
  readonly operation: string;
  readonly outcome?: string | undefined;
  readonly threadId?: string | null | undefined;
  readonly taskId?: string | null | undefined;
  readonly approvalId?: string | null | undefined;
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly usageStatus: UsageReportStatus;
  readonly startedAt?: string | null | undefined;
  readonly completedAt?: string | null | undefined;
  readonly cacheWriteTokens: number | null;
  readonly cacheTtlMs?: number | null | undefined;
  readonly cacheExpiresAt?: string | null | undefined;
  readonly decidedAt?: string | null | undefined;
}

/** Parts of a gap. Each is null when not recorded, never zero for that reason. */
interface GapSplit {
  readonly reviewMs: number | null;
  readonly decisionWaitMs: number | null;
  /** The rest beyond review and decision wait, so null while the decision wait is unknown. */
  readonly otherMs: number | null;
  readonly nonReviewMs: number | null;
}

interface BatchGap {
  readonly threadId: string | null;
  readonly fromTaskId: string | null;
  readonly toTaskId: string | null;
  readonly fromApprovalId: string;
  readonly toApprovalId: string;
  /**
   * From the first task's last turn end to the second task's first turn start. Null when that
   * cannot be told: an end of the first task or a start of the second (any of its turns) is not
   * recorded.
   */
  readonly gapMs: number | null;
  /**
   * Other turns of the conversation that started inside that gap. Null when that cannot be told:
   * the gap is unmeasured, or a turn with no usable start time might have started inside it.
   */
  readonly interveningTurns: number | null;
  readonly split: GapSplit;
  /** Against the expiry recorded by the conversation's last turn before the second task. */
  readonly cache: {
    readonly state: "expired" | "within_ttl" | "unknown";
    /** Why the state is unknown; null when it is not. */
    readonly reason: CacheUnknownReason | null;
    readonly expiresAt: string | null;
    readonly ttlMs: number | null;
  };
  /**
   * What the second task's turns reported writing: a count only when every turn is Claude's, the
   * one provider known to report it. Codex does not: an all-Codex zero is its protocol's default,
   * and a Codex count, any other or unknown provider's count or zero, or a mix is "missing".
   */
  readonly nextCacheWrite: number | "missing" | "protocol_default";
}

type CacheUnknownReason =
  | "gap_unmeasured"
  | "no_expiry_recorded"
  | "last_turn_ambiguous"
  | "provider_changed"
  | "model_changed"
  | "cache_context_unknown";

type Interval = readonly [start: number, end: number];

const UNSPLIT: GapSplit = {
  reviewMs: null,
  decisionWaitMs: null,
  otherMs: null,
  nonReviewMs: null,
};

/**
 * YYYY-MM-DDTHH:MM:SS, an optional fraction, then an explicit zone: Z, +hh:mm or -hh:mm. Date.parse
 * reads a zone-less time in the host's zone, and other forms by rules of its own.
 */
const ISO_TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/**
 * A usable time: an ISO_TIME naming a real calendar time. Date.parse rolls a day or an hour that
 * does not exist (30 February, 24:00) over into the next, so the date and clock read back must be
 * the ones written. Anything else is unknown.
 */
const time = (value: string | null | undefined): number | null => {
  const local = typeof value === "string" ? ISO_TIME.exec(value)?.[1] : undefined;
  if (local === undefined) return null;
  const wall = Date.parse(`${local}Z`);
  const readBack = Number.isFinite(wall) ? DateTime.formatIso(DateTime.makeUnsafe(wall)) : "";
  if (readBack.slice(0, 19) !== local) return null;
  const ms = Date.parse(value!);
  return Number.isFinite(ms) ? ms : null;
};

/** How much of [from, to] the intervals cover together. */
function covered(intervals: ReadonlyArray<Interval>, from: number, to: number): number {
  let total = 0;
  let reached = from;
  for (const [start, end] of intervals.toSorted((left, right) => left[0] - right[0])) {
    const begin = Math.max(start, reached);
    const finish = Math.min(end, to);
    if (finish <= begin) continue;
    total += finish - begin;
    reached = finish;
  }
  return total;
}

function splitGap(
  from: number,
  to: number,
  reviews: ReadonlyArray<GapRequest>,
  decidedAt: number | null,
): GapSplit {
  const intervals: Interval[] = [];
  for (const review of reviews) {
    const start = time(review.startedAt);
    if (start !== null && start >= to) continue;
    const end = time(review.completedAt);
    if (start === null || end === null) return UNSPLIT;
    intervals.push([start, end]);
  }
  const reviewMs = intervals.length === 0 ? null : covered(intervals, from, to);
  const nonReviewMs = to - from - (reviewMs ?? 0);
  const decisionWaitMs =
    decidedAt === null || decidedAt < from || decidedAt > to
      ? null
      : decidedAt - from - covered(intervals, from, decidedAt);
  const otherMs = decisionWaitMs === null ? null : nonReviewMs - decisionWaitMs;
  return { reviewMs, decisionWaitMs, otherMs, nonReviewMs };
}

/** A provider or model that is missing, empty or blank is not a known one. */
const known = (value: string | null | undefined): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

/**
 * Whether an expiry recorded by one turn speaks for the next task's first turn. The export carries
 * no provider session or provider-thread identity (see UsageRequestRecord), so the provider and the
 * model, both recorded (not blank) and equal, are all that can be compared; anything less is not
 * attributed.
 */
function cacheContext(
  recorder: GapRequest,
  next: GapRequest,
): "compatible" | "provider_changed" | "model_changed" | "cache_context_unknown" {
  const [provider, nextProvider] = [known(recorder.provider), known(next.provider)];
  const [model, nextModel] = [known(recorder.model), known(next.model)];
  if (provider === null || nextProvider === null || model === null || nextModel === null) {
    return "cache_context_unknown";
  }
  if (provider !== nextProvider) return "provider_changed";
  return model !== nextModel ? "model_changed" : "compatible";
}

/** Cache state of the next task's start against the last turn's recorded expiry. */
function cacheState(
  measured: boolean,
  to: number | null,
  last: GapRequest | undefined,
  expiry: number | null,
  next: GapRequest,
  ambiguous: boolean,
): Pick<BatchGap["cache"], "state" | "reason"> {
  if (!measured || to === null) return { state: "unknown", reason: "gap_unmeasured" };
  if (last === undefined || expiry === null)
    return { state: "unknown", reason: "no_expiry_recorded" };
  if (ambiguous) return { state: "unknown", reason: "last_turn_ambiguous" };
  const context = cacheContext(last, next);
  if (context !== "compatible") return { state: "unknown", reason: context };
  return { state: to >= expiry ? "expired" : "within_ttl", reason: null };
}

/**
 * The one provider id known to report the cache tokens a turn wrote: Claude's. The export names a
 * provider instance, so a Claude instance under any other id is not known to be Claude.
 */
const CLAUDE = "claudeAgent";

function cacheWrite(turns: ReadonlyArray<GapRequest>): BatchGap["nextCacheWrite"] {
  let total = 0;
  for (const turn of turns) {
    if (turn.usageStatus === "pending" || turn.cacheWriteTokens === null) return "missing";
    total += turn.cacheWriteTokens;
  }
  if (turns.every((turn) => turn.provider === CLAUDE)) return total;
  return total === 0 && turns.every((turn) => isCodexProvider(turn.provider))
    ? "protocol_default"
    : "missing";
}

function threadGaps(
  turns: ReadonlyArray<GapRequest>,
  requests: ReadonlyArray<GapRequest>,
): BatchGap[] {
  const tasks = new Map<string, GapRequest[]>();
  for (const turn of turns) {
    if (turn.kind !== "implementation" || !turn.approvalId) continue;
    tasks.set(turn.approvalId, [...(tasks.get(turn.approvalId) ?? []), turn]);
  }
  const ordered = [...tasks];
  return ordered.slice(1).map(([toApprovalId, second], index) => {
    const [fromApprovalId, first] = ordered[index]!;
    const ends = first.map((turn) => time(turn.completedAt));
    const from = ends.every((end) => end !== null) ? Math.max(...ends) : null;
    // Undated turns sort last, so second[0] is the first start only when every turn has one.
    const to = second.every((turn) => time(turn.startedAt) !== null)
      ? time(second[0]!.startedAt)
      : null;
    const measured = from !== null && to !== null && to >= from;
    // A turn with no start time may sit inside the gap unless its recorded end rules that out.
    const undated = (turn: GapRequest) =>
      time(turn.startedAt) === null &&
      !(time(turn.completedAt) !== null && time(turn.completedAt)! < from!);
    const earlier = measured
      ? turns.filter((turn) => !second.includes(turn) && (time(turn.startedAt) ?? to) < to)
      : [];
    const last = earlier.at(-1);
    const expiry = time(last?.cacheExpiresAt);
    // `last` is the last turn with a start time. A turn outside the second task with none might be
    // the real last turn, so it blocks attribution unless its recorded end proves it came no later:
    // end <= last.startedAt (the expiry is last's start plus its ttl, so it was recorded then).
    const lastStart = time(last?.startedAt);
    const ambiguous =
      measured &&
      lastStart !== null &&
      turns.some((turn) => {
        if (second.includes(turn) || time(turn.startedAt) !== null) return false;
        const end = time(turn.completedAt);
        return end === null || end > lastStart;
      });
    return {
      threadId: first[0]!.threadId ?? null,
      fromTaskId: first[0]!.taskId ?? null,
      toTaskId: second[0]!.taskId ?? null,
      fromApprovalId,
      toApprovalId,
      gapMs: measured ? to - from : null,
      interveningTurns:
        !measured ||
        turns.some((turn) => !first.includes(turn) && !second.includes(turn) && undated(turn))
          ? null
          : earlier.filter((turn) => !first.includes(turn) && time(turn.startedAt)! >= from).length,
      split: measured
        ? splitGap(
            from,
            to,
            requests.filter(
              (request) => request.kind === "review" && request.approvalId === fromApprovalId,
            ),
            first.map((turn) => time(turn.decidedAt)).find((at) => at !== null) ?? null,
          )
        : UNSPLIT,
      cache: {
        ...cacheState(measured, to, last, expiry, second[0]!, ambiguous),
        expiresAt: expiry === null ? null : (last?.cacheExpiresAt ?? null),
        ttlMs: last?.cacheTtlMs ?? null,
      },
      nextCacheWrite: cacheWrite(second),
    };
  });
}

/** One entry per pair of consecutive tasks, per conversation, in the order their turns started. */
export function analyzeBatchGaps(usage: {
  readonly requests: ReadonlyArray<GapRequest>;
}): BatchGap[] {
  // Only a provider turn touches a conversation's cache; an attempt that never reached one does not.
  const turns = usage.requests
    .filter(
      (request) =>
        request.operation === "native_turn" && !request.outcome?.endsWith("_without_provider_turn"),
    )
    .toSorted(
      (left, right) =>
        (time(left.startedAt) ?? Number.MAX_SAFE_INTEGER) -
        (time(right.startedAt) ?? Number.MAX_SAFE_INTEGER),
    );
  const threads = new Map<string, GapRequest[]>();
  for (const turn of turns) {
    const key = turn.threadId ?? "";
    threads.set(key, [...(threads.get(key) ?? []), turn]);
  }
  return [...threads.values()].flatMap((own) => threadGaps(own, usage.requests));
}
