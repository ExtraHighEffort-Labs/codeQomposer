import { describe, expect, it } from "vite-plus/test";
import {
  claudeLedgerDelta,
  claudeModelLedger,
  normalizeClaudeTurnTokenUsage,
} from "./ClaudeTurnTokenUsage.ts";
import { codexProviderTurnTokenUsage } from "../orchestration-v2/Adapters/CodexAdapter.ts";
import {
  accumulateCodexTurnTokenUsage,
  completeCodexTurnTokenUsage,
  getCodexTurnAccumulator,
  makeCodexTurnTokenUsageState,
} from "./CodexTurnTokenUsage.ts";

const breakdown = (input: number, cached: number, output: number) => ({
  totalTokens: input + output,
  inputTokens: input,
  cachedInputTokens: cached,
  outputTokens: output,
  reasoningOutputTokens: 0,
});
const update = (total: ReturnType<typeof breakdown>, last = total) => ({
  total,
  last,
  modelContextWindow: 200_000,
});

describe("billable native turn usage", () => {
  it("adds each Codex response once and excludes the prior resumed history", () => {
    const state = makeCodexTurnTokenUsageState();
    state.activeTurnId = "turn";
    const first = update(breakdown(1010, 505, 102), breakdown(10, 5, 2));
    accumulateCodexTurnTokenUsage(state, "turn", first);
    accumulateCodexTurnTokenUsage(state, "turn", first);
    accumulateCodexTurnTokenUsage(
      state,
      "turn",
      update(breakdown(1030, 515, 108), breakdown(20, 10, 6)),
    );
    expect(completeCodexTurnTokenUsage(state, "turn", true)).toEqual({
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 30,
      cachedInputTokens: 15,
      outputTokens: 8,
      reasoningTokens: 0,
    });
  });

  it("does not count a response twice after a late Codex snapshot from the previous turn", () => {
    const state = makeCodexTurnTokenUsageState();
    const previous = update(breakdown(100, 40, 20));
    state.activeTurnId = "current";
    // A restored report can still provide the first baseline, before this turn reports usage.
    accumulateCodexTurnTokenUsage(state, "previous", previous);
    accumulateCodexTurnTokenUsage(
      state,
      "current",
      update(breakdown(140, 60, 25), breakdown(30, 15, 4)),
    );
    accumulateCodexTurnTokenUsage(state, "previous", previous);
    accumulateCodexTurnTokenUsage(
      state,
      "current",
      update(breakdown(170, 75, 29), breakdown(30, 15, 4)),
    );
    expect(completeCodexTurnTokenUsage(state, "current", true)).toMatchObject({
      usageStatus: "complete",
      inputTokens: 70,
      cachedInputTokens: 35,
      outputTokens: 9,
    });
  });

  it("keeps previous responses when compaction resets Codex cumulative counters", () => {
    const state = makeCodexTurnTokenUsageState();
    state.activeTurnId = "turn";
    accumulateCodexTurnTokenUsage(state, "turn", update(breakdown(100, 40, 20)));
    accumulateCodexTurnTokenUsage(state, "turn", update(breakdown(20, 5, 3)));
    getCodexTurnAccumulator(state, "turn").hasSubagents = true;
    expect(completeCodexTurnTokenUsage(state, "turn", false)).toMatchObject({
      usageStatus: "partial",
      hasSubagents: true,
      inputTokens: 120,
      cachedInputTokens: 45,
      outputTokens: 23,
    });
  });

  it("counts Claude cached input inside total input and bounds thinking output", () => {
    expect(
      normalizeClaudeTurnTokenUsage(
        {
          subtype: "success",
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 40,
            cache_creation_input_tokens: 10,
            output_tokens: 20,
            output_tokens_details: { thinking_tokens: 25 },
          },
        },
        true,
        "completed",
      ),
    ).toEqual({
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: true,
      inputTokens: 150,
      cachedInputTokens: 40,
      cacheCreationTokens: 10,
      outputTokens: 20,
      reasoningTokens: 20,
    });
  });

  it("records Claude's round-trips for one result and leaves a steered turn's unknown", () => {
    const result = {
      subtype: "success" as const,
      num_turns: 4,
      usage: { input_tokens: 10, output_tokens: 2 },
    };
    expect(normalizeClaudeTurnTokenUsage(result, false, "completed").internalTurns).toBe(4);
    expect(
      normalizeClaudeTurnTokenUsage(result, false, "completed", [
        { input_tokens: 1, output_tokens: 1 },
      ]).internalTurns,
    ).toBeUndefined();
    expect(
      normalizeClaudeTurnTokenUsage(
        { subtype: "success", usage: { input_tokens: 10, output_tokens: 2 } },
        false,
        "completed",
      ).internalTurns,
    ).toBeUndefined();
  });

  it.each(["failed", "interrupted", "completed"] as const)(
    "retains measured Claude steering usage as partial after %s without final usage",
    (status) => {
      expect(
        normalizeClaudeTurnTokenUsage(
          status === "completed" ? { subtype: "success" } : undefined,
          true,
          status,
          [
            { input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 20 },
            { input_tokens: 5, cache_read_input_tokens: 2, output_tokens: 3 },
          ],
        ),
      ).toEqual({
        usageStatus: "partial",
        usageScope: "main_agent",
        hasSubagents: true,
        inputTokens: 147,
        cachedInputTokens: 42,
        outputTokens: 23,
      });
    },
  );

  it.each([undefined])(
    "keeps unavailable Claude usage unavailable without measured segments (%s)",
    (usage) => {
      expect(
        normalizeClaudeTurnTokenUsage({ subtype: "success", usage }, false, "completed")
          .usageStatus,
      ).toBe("unavailable");
    },
  );

  it.each([undefined, null])(
    "drops summed cache counts to unreported when a steering segment reports %s, keeping partial input lower bound",
    (cache) => {
      const normalized = normalizeClaudeTurnTokenUsage(undefined, false, "failed", [
        { input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 20 },
        { input_tokens: 5, cache_read_input_tokens: cache, output_tokens: 3 },
      ]);
      expect(normalized).toMatchObject({
        usageStatus: "partial",
        inputTokens: 145,
        outputTokens: 23,
      });
      expect(normalized.cachedInputTokens).toBeUndefined();
      expect("cachedInputTokens" in normalized).toBe(false);
    },
  );

  it("drops both cache counters to unreported on the Director steered Claude case (earlier 0/5 + final omitted)", () => {
    const normalized = normalizeClaudeTurnTokenUsage(
      {
        subtype: "success",
        usage: { input_tokens: 10, output_tokens: 3 },
      },
      false,
      "completed",
      [
        {
          input_tokens: 10,
          output_tokens: 3,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 5,
        },
      ],
    );
    expect(normalized).toEqual({
      usageStatus: "partial",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 25,
      outputTokens: 6,
    });
    expect("cachedInputTokens" in normalized).toBe(false);
    expect("cacheCreationTokens" in normalized).toBe(false);
  });

  it("handles explicit 0+0, 0+omitted, and 5+omitted across steered Claude segments", () => {
    const bothZero = normalizeClaudeTurnTokenUsage(
      {
        subtype: "success",
        usage: {
          input_tokens: 10,
          output_tokens: 3,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
      false,
      "completed",
      [
        {
          input_tokens: 10,
          output_tokens: 3,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      ],
    );
    expect(bothZero).toEqual({
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 20,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 6,
    });

    const readZeroOmitted = normalizeClaudeTurnTokenUsage(
      {
        subtype: "success",
        usage: {
          input_tokens: 10,
          output_tokens: 3,
          cache_creation_input_tokens: 0,
        },
      },
      false,
      "completed",
      [
        {
          input_tokens: 10,
          output_tokens: 3,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      ],
    );
    expect(readZeroOmitted.usageStatus).toBe("partial");
    expect(readZeroOmitted.cachedInputTokens).toBeUndefined();
    expect(readZeroOmitted.cacheCreationTokens).toBe(0);

    const writeFiveOmitted = normalizeClaudeTurnTokenUsage(
      {
        subtype: "success",
        usage: {
          input_tokens: 10,
          output_tokens: 3,
          cache_read_input_tokens: 0,
        },
      },
      false,
      "completed",
      [
        {
          input_tokens: 10,
          output_tokens: 3,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 5,
        },
      ],
    );
    expect(writeFiveOmitted.usageStatus).toBe("partial");
    expect(writeFiveOmitted.cachedInputTokens).toBe(0);
    expect(writeFiveOmitted.cacheCreationTokens).toBeUndefined();
  });

  it("measures Claude ledger growth only from a known, nondecreasing baseline", () => {
    const ledger = (output: number) =>
      claudeModelLedger({ "claude-sonnet-4-6": { inputTokens: 100, outputTokens: output } });
    expect(claudeLedgerDelta(ledger(10), ledger(25))).toEqual({ inputTokens: 0, outputTokens: 15 });
    expect(claudeLedgerDelta(ledger(25), ledger(10))).toBeUndefined();
    expect(claudeLedgerDelta(undefined, ledger(10))).toBeUndefined();
    expect(claudeModelLedger({})).toBeUndefined();
  });

  it("adds Claude steering segments to the final measured result once", () => {
    expect(
      normalizeClaudeTurnTokenUsage(
        { subtype: "success", usage: { input_tokens: 5, output_tokens: 3 } },
        false,
        "completed",
        [{ input_tokens: 4, output_tokens: 2 }],
      ),
    ).toMatchObject({ usageStatus: "partial", inputTokens: 9, outputTokens: 5 });
  });

  it("keeps absent Codex cacheWriteInputTokens unreported and guards non-finite fields while preserving reported 0", () => {
    const state = makeCodexTurnTokenUsageState();
    state.activeTurnId = "turn-absent";
    expect(getCodexTurnAccumulator(state, "turn-absent").cacheCreationTokens).toBeUndefined();

    accumulateCodexTurnTokenUsage(state, "turn-absent", update(breakdown(100, 40, 10)));
    const absentResult = completeCodexTurnTokenUsage(state, "turn-absent", true);
    expect(absentResult.cacheCreationTokens).toBeUndefined();
    expect("cacheCreationTokens" in absentResult).toBe(false);

    // Explicitly reported 0 stays 0.
    state.activeTurnId = "turn-zero";
    const zeroBreakdown = { ...breakdown(50, 0, 5), cacheWriteInputTokens: 0 };
    accumulateCodexTurnTokenUsage(state, "turn-zero", update(zeroBreakdown, zeroBreakdown));
    const zeroResult = completeCodexTurnTokenUsage(state, "turn-zero", true);
    expect(zeroResult.cacheCreationTokens).toBe(0);
    expect(zeroResult.cachedInputTokens).toBe(0);

    // Mixed 0 followed by absent in the same turn drops cacheCreationTokens back to unreported.
    state.activeTurnId = "turn-mixed";
    const mixed1 = { ...breakdown(50, 10, 5), cacheWriteInputTokens: 0 };
    const mixed2 = breakdown(80, 20, 8);
    accumulateCodexTurnTokenUsage(state, "turn-mixed", update(mixed1, mixed1));
    accumulateCodexTurnTokenUsage(state, "turn-mixed", update(mixed2, { ...breakdown(30, 10, 3) }));
    expect(
      completeCodexTurnTokenUsage(state, "turn-mixed", true).cacheCreationTokens,
    ).toBeUndefined();

    // Absent/non-finite cachedInputTokens in wire breakdown stays unreported instead of 0 or NaN.
    state.activeTurnId = "turn-nonfinite";
    const badBreakdown = {
      totalTokens: 25,
      inputTokens: 20,
      cachedInputTokens: Number.NaN,
      outputTokens: 5,
      reasoningOutputTokens: 0,
    };
    accumulateCodexTurnTokenUsage(state, "turn-nonfinite", update(badBreakdown, badBreakdown));
    const badResult = completeCodexTurnTokenUsage(state, "turn-nonfinite", true);
    expect(badResult.cachedInputTokens).toBeUndefined();
    expect("cachedInputTokens" in badResult).toBe(false);
  });

  it("omits absent or non-finite cachedInputTokens in codexProviderTurnTokenUsage while keeping reported 0", () => {
    const withAbsent = codexProviderTurnTokenUsage(
      {
        total: {
          totalTokens: 15,
          inputTokens: 10,
          cachedInputTokens: null as never,
          outputTokens: 5,
          reasoningOutputTokens: 0,
        },
        last: {
          totalTokens: 15,
          inputTokens: 10,
          cachedInputTokens: undefined as never,
          outputTokens: 5,
          reasoningOutputTokens: 0,
        },
        modelContextWindow: 200_000,
      },
      "2026-12-01T00:00:00.000Z",
    );
    expect("cachedInputTokens" in withAbsent).toBe(false);

    const withZero = codexProviderTurnTokenUsage(
      {
        total: breakdown(10, 0, 5),
        last: breakdown(10, 0, 5),
        modelContextWindow: 200_000,
      },
      "2026-12-01T00:00:00.000Z",
    );
    expect(withZero.cachedInputTokens).toBe(0);
  });

  it("confirms Codex accumulator per-counter *Missing flags for 0+0, 0+omitted, and 5+omitted", () => {
    const state = makeCodexTurnTokenUsageState();

    // 0 + 0 -> exact 0
    state.activeTurnId = "turn-0-0";
    const z1 = { ...breakdown(10, 0, 3), cacheWriteInputTokens: 0 };
    const z2 = { ...breakdown(20, 0, 6), cacheWriteInputTokens: 0 };
    const z2Last = { ...breakdown(10, 0, 3), cacheWriteInputTokens: 0 };
    accumulateCodexTurnTokenUsage(state, "turn-0-0", update(z1, z1));
    accumulateCodexTurnTokenUsage(state, "turn-0-0", update(z2, z2Last));
    const resZero = completeCodexTurnTokenUsage(state, "turn-0-0", true);
    expect(resZero.cachedInputTokens).toBe(0);
    expect(resZero.cacheCreationTokens).toBe(0);

    // 0 + omitted -> undefined
    state.activeTurnId = "turn-0-omit";
    const zo1 = { ...breakdown(10, 0, 3), cacheWriteInputTokens: 0 };
    const zo2 = {
      totalTokens: 26,
      inputTokens: 20,
      cachedInputTokens: undefined as never,
      outputTokens: 6,
      reasoningOutputTokens: 0,
    };
    accumulateCodexTurnTokenUsage(state, "turn-0-omit", update(zo1, zo1));
    accumulateCodexTurnTokenUsage(
      state,
      "turn-0-omit",
      update(zo2, { ...zo2, inputTokens: 10, outputTokens: 3 }),
    );
    const resZeroOmit = completeCodexTurnTokenUsage(state, "turn-0-omit", true);
    expect(resZeroOmit.cachedInputTokens).toBeUndefined();
    expect(resZeroOmit.cacheCreationTokens).toBeUndefined();

    // 5 + omitted -> undefined
    state.activeTurnId = "turn-5-omit";
    const fo1 = { ...breakdown(10, 5, 3), cacheWriteInputTokens: 5 };
    const fo2 = {
      totalTokens: 26,
      inputTokens: 20,
      cachedInputTokens: undefined as never,
      outputTokens: 6,
      reasoningOutputTokens: 0,
    };
    accumulateCodexTurnTokenUsage(state, "turn-5-omit", update(fo1, fo1));
    accumulateCodexTurnTokenUsage(
      state,
      "turn-5-omit",
      update(fo2, { ...fo2, inputTokens: 10, outputTokens: 3 }),
    );
    const resFiveOmit = completeCodexTurnTokenUsage(state, "turn-5-omit", true);
    expect(resFiveOmit.cachedInputTokens).toBeUndefined();
    expect(resFiveOmit.cacheCreationTokens).toBeUndefined();
    expect(resFiveOmit.usageStatus).toBe("partial");
  });

  it("marks Claude turn usage partial when cache fields are absent and complete when 0 is reported", () => {
    const absentCache = normalizeClaudeTurnTokenUsage(
      { subtype: "success", usage: { input_tokens: 100, output_tokens: 20 } },
      false,
      "completed",
    );
    expect(absentCache).toEqual({
      usageStatus: "partial",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 100,
      outputTokens: 20,
    });

    const partialCache = normalizeClaudeTurnTokenUsage(
      {
        subtype: "success",
        usage: { input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 20 },
      },
      false,
      "completed",
    );
    expect(partialCache).toEqual({
      usageStatus: "partial",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 140,
      cachedInputTokens: 40,
      outputTokens: 20,
    });

    const explicitZero = normalizeClaudeTurnTokenUsage(
      {
        subtype: "success",
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          output_tokens: 20,
        },
      },
      false,
      "completed",
    );
    expect(explicitZero).toEqual({
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 100,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 20,
    });
  });
});
