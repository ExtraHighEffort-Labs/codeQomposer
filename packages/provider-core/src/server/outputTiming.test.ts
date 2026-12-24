import { describe, expect, it } from "vite-plus/test";

import { makeOutputTimer, type OutputTimer } from "./outputTiming.ts";

/** One response that streamed for two seconds. */
function respond(
  timer: OutputTimer,
  tokens: number | undefined,
  reasoningTokens: number | undefined,
) {
  timer.begin();
  timer.output(1_000);
  timer.output(3_000);
  timer.end(tokens, reasoningTokens);
}

describe("makeOutputTimer", () => {
  it.each<{
    readonly name: string;
    readonly play: (timer: OutputTimer) => void;
    readonly unmeasured: string;
  }>([
    { name: "nothing finished", play: (timer) => timer.begin(), unmeasured: "pending" },
    {
      name: "only an earlier turn's report arrived",
      play: (timer) => {
        timer.end(100, 40);
        timer.begin();
      },
      unmeasured: "pending",
    },
    {
      name: "its reasoning was counted but never shown",
      play: (timer) => respond(timer, 100, 40),
      unmeasured: "hidden_reasoning",
    },
    {
      name: "nothing says how much of it was reasoning",
      play: (timer) => respond(timer, 100, undefined),
      unmeasured: "unreported_reasoning",
    },
    {
      name: "visible output counted as no tokens",
      play: (timer) => respond(timer, 0, 0),
      unmeasured: "no_token_counts",
    },
    {
      name: "a later uncounted response says more than a short one",
      play: (timer) => {
        respond(timer, 5, 0);
        respond(timer, undefined, undefined);
      },
      unmeasured: "no_token_counts",
    },
    {
      name: "its first words came in one burst and the rest ended within a second",
      play: (timer) => {
        timer.begin();
        timer.output(1_000);
        timer.output(1_900);
        timer.end(60, 0);
      },
      unmeasured: "too_short",
    },
    {
      name: "its report came long after its visible output ended",
      play: (timer) => {
        timer.begin();
        timer.output(1_000);
        timer.output(3_000);
        timer.end(98, 0, 3_900);
      },
      unmeasured: "other_work",
    },
    {
      name: "it was joined late and then too short",
      play: (timer) => {
        timer.output(1_000);
        timer.skip("joined_late");
        timer.end(5, 0);
      },
      unmeasured: "joined_late",
    },
  ])("gives a reason when $name, until a response is timed", ({ play, unmeasured }) => {
    const timer = makeOutputTimer(null);
    play(timer);
    expect(timer.timing()).toEqual({ unmeasured });

    const timed = { response: { tokens: 100, ms: 2_000 }, turn: { tokens: 100, ms: 2_000 } };
    respond(timer, 100, 0);
    expect(timer.timing()).toEqual(timed);
    respond(timer, 5, 0);
    expect(timer.timing()).toEqual(timed);
  });

  it("says nothing about a turn that only compacted, and times the response after it", () => {
    const timer = makeOutputTimer(1_000);
    timer.skip("other_work");
    timer.discard();
    expect(timer.timing()).toBeUndefined();
    timer.output(2_000);
    timer.output(4_000);
    timer.end(100, 0, 4_400);
    const reply = { tokens: 100, ms: 2_000 };
    expect(timer.timing()).toEqual({ firstOutputMs: 1_000, response: reply, turn: reply });
  });
});
