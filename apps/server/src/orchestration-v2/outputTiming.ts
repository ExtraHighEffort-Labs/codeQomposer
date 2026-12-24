import {
  settledOutputTiming,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2TurnItem,
  type OutputTiming,
  type ProviderDriverKind,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunId,
} from "@t3tools/contracts";
import { makeOutputTimer, type OutputTimer } from "@t3tools/provider-core/server/outputTiming";
import { withPreviousProviderTurnUsage } from "@t3tools/shared/orchestrationV2Timeline";
import * as DateTime from "effect/DateTime";

import { TOOL_COUNT_FIELDS } from "../telemetry/eventProjection.ts";

// These adapters time each response from its own stream, which the items no longer show.
const SELF_TIMED_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);
const MAX_TIMED_THREADS = 4096;

interface TimedTurn {
  readonly id: ProviderTurnId;
  readonly runId: RunId | undefined;
  readonly timer: OutputTimer;
  /** What the adapter measured itself, which it knows better than the items show. */
  reported?: OutputTiming;
  /** The thread's timing before this turn, which stays its latest until the model responds. */
  readonly before: OutputTiming | undefined;
  /** How long each output item's text was when last seen. */
  readonly lengths: Map<OrchestrationV2TurnItem["id"], number>;
  /** Reasoning seen only whole, which does not show how long the model spent on it. */
  readonly wholeReasoning: Set<OrchestrationV2TurnItem["id"]>;
  compacted: boolean;
  ended: boolean;
}

function timingOf({ timer, reported, ended }: TimedTurn): OutputTiming | undefined {
  const seen = timer.timing();
  // An adapter still waiting when its turn ended can have missed a reply the items show.
  const timing =
    reported === undefined ||
    (ended && reported.unmeasured === "pending" && seen?.response !== undefined)
      ? seen
      : seen?.firstOutputMs === undefined
        ? reported
        : { firstOutputMs: seen.firstOutputMs, ...reported };
  return timing !== undefined && ended ? settledOutputTiming(timing) : timing;
}

/** What a thread's latest turn says of its speed. What an agent says of a compaction replaces no speed. */
function threadTimingOf(timed: TimedTurn): OutputTiming | undefined {
  const own = timingOf(timed);
  return timed.compacted && own?.response === undefined
    ? (timed.before ?? own)
    : (own ?? timed.before);
}

/** An ended turn, with the usage its thread already stored when that still waits for a response. */
export function settleTurnTiming(
  stored: OrchestrationV2ProviderTurn | undefined,
  ended: OrchestrationV2ProviderTurn,
): OrchestrationV2ProviderTurn {
  const { tokenUsage } = withPreviousProviderTurnUsage(stored ? [stored] : [], ended);
  return tokenUsage?.outputTiming?.unmeasured === "pending"
    ? {
        ...ended,
        tokenUsage: { ...tokenUsage, outputTiming: settledOutputTiming(tokenUsage.outputTiming) },
      }
    : ended;
}

/**
 * Times the turns of every other adapter from the items it emits. An adapter that timed its responses
 * gains only the time to first output. The rest report a turn's output tokens once, at its end, so
 * only a turn that did nothing but write has a speed.
 */
export function makeTurnTimings(serverStartedAt: number) {
  const turns = new Map<ProviderThreadId, TimedTurn>();

  const track = (turn: OrchestrationV2ProviderTurn, runId: RunId | undefined) => {
    const startedAt = turn.startedAt === null ? null : DateTime.toEpochMillis(turn.startedAt);
    // Nobody saw the start of a turn that was already running when the server started.
    const seen = startedAt !== null && startedAt >= serverStartedAt;
    const timer = makeOutputTimer(seen ? startedAt : null);
    if (!seen) timer.skip("joined_late");
    const previous = turns.get(turn.providerThreadId);
    const before = previous && threadTimingOf(previous);
    const timed: TimedTurn = {
      id: turn.id,
      runId: turn.runAttemptId === null ? undefined : runId,
      timer,
      before: before && settledOutputTiming(before),
      lengths: new Map(),
      wholeReasoning: new Set(),
      compacted: false,
      ended: false,
    };
    turns.delete(turn.providerThreadId);
    turns.set(turn.providerThreadId, timed);
    if (turns.size > MAX_TIMED_THREADS) turns.delete(turns.keys().next().value!);
    return timed;
  };

  return {
    /** Sees every update of an item, including those held back from the conversation. */
    item(item: OrchestrationV2TurnItem) {
      const timed = item.providerThreadId ? turns.get(item.providerThreadId) : undefined;
      if (timed === undefined || timed.id !== item.providerTurnId || timed.ended) return;
      const { timer, lengths, wholeReasoning } = timed;
      const updatedAt = DateTime.toEpochMillis(item.updatedAt);
      if (
        item.type !== "assistant_message" &&
        item.type !== "reasoning" &&
        item.type !== "proposed_plan"
      ) {
        if (Object.hasOwn(TOOL_COUNT_FIELDS, item.type)) {
          timer.toolCall(updatedAt);
          timer.skip("turn_totals");
        } else if (item.type === "user_message") {
          // The turn's own prompt comes before the model responds.
          if (timer.timing() !== undefined) timer.skip("turn_totals");
        } else if (item.type !== "system_notice") {
          timed.compacted ||= item.type === "compaction";
          timer.skip("other_work");
        }
        return;
      }
      const reasoning = item.type === "reasoning";
      const { length } = item.type === "proposed_plan" ? item.markdown : item.text;
      const previous = lengths.get(item.id);
      lengths.set(item.id, Math.max(length, previous ?? 0));
      if (previous === undefined) {
        // Cursor stamps a plan with its turn's start.
        const startedAt =
          item.startedAt === null || item.type === "proposed_plan"
            ? updatedAt
            : DateTime.toEpochMillis(item.startedAt);
        timer.output(startedAt, reasoning);
        if (reasoning && startedAt >= updatedAt) wholeReasoning.add(item.id);
        // Text first seen whole could have come at any time before now.
        if (!item.streaming && !reasoning) timer.skip("too_short");
      } else if (length > previous) wholeReasoning.delete(item.id);
      if (length > (previous ?? 0)) timer.output(updatedAt, reasoning);
    },
    /** A second prompt joined this run's turn, which then also waited for that prompt's reply. */
    steered(runId: RunId) {
      for (const timed of turns.values())
        if (timed.runId === runId && !timed.ended) timed.timer.skip("turn_totals");
    },
    turn(driver: ProviderDriverKind, turn: OrchestrationV2ProviderTurn, runId?: RunId) {
      if (SELF_TIMED_DRIVERS.has(driver)) return turn;
      const running = turn.status === "running";
      const current = turns.get(turn.providerThreadId);
      const timed = current?.id === turn.id ? current : running ? track(turn, runId) : undefined;
      if (timed === undefined) return turn;
      if (turn.tokenUsage?.outputTiming !== undefined)
        timed.reported = turn.tokenUsage.outputTiming;
      if (!running && turn.status !== "pending" && !timed.ended) {
        timed.ended = true;
        timed.lengths.clear();
        const usage = turn.turnTokenUsage;
        if (usage?.usageStatus === "complete") {
          if (usage.hasSubagents) timed.timer.skip("turn_totals");
          if (timed.wholeReasoning.size > 0 && usage.reasoningTokens !== 0)
            timed.timer.skip("too_short");
          timed.timer.end(usage.outputTokens, usage.reasoningTokens);
        } else if (turn.status === "completed") {
          if (usage?.usageStatus === "partial") timed.timer.skip("no_token_counts");
          else timed.timer.end(undefined, undefined);
        }
      }
      const outputTiming = timingOf(timed);
      return outputTiming === undefined || turn.tokenUsage === undefined
        ? turn
        : { ...turn, tokenUsage: { ...turn.tokenUsage, outputTiming } };
    },
    /** Some providers report usage only on the thread, where its latest turn's timing belongs. */
    thread(thread: OrchestrationV2ProviderThread) {
      const timed = turns.get(thread.id);
      const outputTiming = timed && threadTimingOf(timed);
      return outputTiming === undefined || thread.contextUsage == null
        ? thread
        : { ...thread, contextUsage: { ...thread.contextUsage, outputTiming } };
    },
  };
}
