import type { OutputTiming, OutputUnmeasuredReason } from "@t3tools/contracts";

// A smaller response times the network's batching rather than the model: its first words arrive in
// one burst that counts as tokens but takes no time.
const MIN_TIMED_TOKENS = 32;
const MIN_TIMED_MS = 1_000;
// A report normally follows the last output within half a second.
const MAX_REPORT_DELAY_MS = 500;

export type OutputTimer = ReturnType<typeof makeOutputTimer>;

/**
 * Times one turn's responses as an adapter sees them stream. A response counts only when all of its
 * output was visible, so its reported tokens and the measured time describe the same work.
 */
export function makeOutputTimer(promptedAt: number | null) {
  let timing: OutputTiming = { unmeasured: "pending" };
  let modelRan = false;
  let outputSeen = false;
  let startedAt: number | undefined;
  let endedAt = 0;
  let reasoned = false;
  let toolCalled = false;
  let untimeable: OutputUnmeasuredReason | undefined;
  const reset = () => {
    startedAt = undefined;
    reasoned = false;
    toolCalled = false;
    untimeable = undefined;
  };
  const skip = (reason: OutputUnmeasuredReason) => {
    // Any other reason says more than a response that was hard to time.
    if (untimeable === undefined || untimeable === "too_short") untimeable = reason;
    if (timing.response === undefined && timing.unmeasured !== untimeable)
      timing = { ...timing, unmeasured: untimeable };
  };
  const finish = (tokens: number, ms: number) => {
    if (!(tokens >= MIN_TIMED_TOKENS && ms >= MIN_TIMED_MS)) skip("too_short");
    if (untimeable === undefined) {
      const { unmeasured: _, ...timed } = timing;
      timing = {
        ...timed,
        response: { tokens, ms },
        turn: { tokens: (timed.turn?.tokens ?? 0) + tokens, ms: (timed.turn?.ms ?? 0) + ms },
      };
    }
    reset();
  };
  return {
    /** Absent until the model responds, so a turn that only compacts keeps the last one's timing. */
    timing: () => (modelRan ? timing : undefined),
    /** Forgets the output so far: whatever follows belongs to another response. */
    discard: reset,
    /** A new request started. Output nothing reported on belongs to an abandoned one. */
    begin() {
      modelRan = true;
      reset();
    },
    output(now: number, reasoning = false) {
      modelRan = true;
      // Nothing when the start is unknown or the clock went back.
      if (!outputSeen && promptedAt !== null && now >= promptedAt)
        timing = { firstOutputMs: now - promptedAt, ...timing };
      outputSeen = true;
      // Time after a tool call can include running it.
      if (toolCalled) skip("other_work");
      startedAt ??= now;
      endedAt = now;
      reasoned ||= reasoning;
    },
    /** The model finished a tool call whose arguments were not streamed, and the tool started. */
    toolCall(now: number) {
      if (toolCalled) skip("other_work");
      modelRan = true;
      outputSeen = true;
      toolCalled = true;
      endedAt = now;
    },
    /** This response's tokens and time cannot describe the same work. */
    skip,
    /** The provider reported the tokens of the response that just ended, at `reportedAt` if it does so at once. */
    end(tokens: number | undefined, reasoningTokens: number | undefined, reportedAt?: number) {
      // Before the model responds, a report is an earlier turn's or a compaction's.
      if (!modelRan) return reset();
      const ms = startedAt === undefined ? 0 : endedAt - startedAt;
      const delay = reportedAt === undefined || toolCalled ? 0 : reportedAt - endedAt;
      // The model kept writing something nobody saw, for long enough to matter.
      if (delay > MAX_REPORT_DELAY_MS && delay > ms / 5) skip("other_work");
      // Visible output that counts as no tokens was not counted.
      if (tokens === undefined || (tokens === 0 && startedAt !== undefined)) {
        untimeable = undefined;
        skip("no_token_counts");
      }
      if (!reasoned && reasoningTokens !== 0)
        skip(reasoningTokens === undefined ? "unreported_reasoning" : "hidden_reasoning");
      finish(tokens ?? 0, ms);
    },
    /** The provider timed a whole request itself, from before its first token. */
    endTimed(tokens: number, ms: number) {
      modelRan = true;
      finish(tokens, Math.round(ms));
      if (timing.response !== undefined) timing = { ...timing, includesWait: true };
    },
  };
}
