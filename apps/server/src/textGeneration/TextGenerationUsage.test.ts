import { describe, expect, it } from "vite-plus/test";
import { claudeTextGenerationUsage } from "./ClaudeTextGeneration.ts";
import { codexTextGenerationUsage } from "./CodexTextGeneration.ts";

describe("claudeTextGenerationUsage", () => {
  it("prefers modelUsage, which covers every model call of the request", () => {
    const stdout = JSON.stringify({
      type: "result",
      subtype: "success",
      num_turns: 2,
      usage: { input_tokens: 1, output_tokens: 1 },
      modelUsage: {
        "claude-haiku-5-5": {
          inputTokens: 100,
          outputTokens: 20,
          cacheReadInputTokens: 300,
          cacheCreationInputTokens: 50,
          thinkingTokens: 7,
        },
      },
    });
    expect(claudeTextGenerationUsage(stdout)).toEqual({
      usageStatus: "complete",
      inputTokens: 450,
      cachedInputTokens: 300,
      cacheCreationTokens: 50,
      outputTokens: 20,
      reasoningTokens: 7,
      internalTurns: 2,
      model: "claude-haiku-5-5",
    });
  });

  it("falls back to the main-loop usage, never zeroing an absent counter, from a stream", () => {
    const stdout = JSON.stringify([
      { type: "system" },
      {
        type: "result",
        subtype: "success",
        usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 4 },
      },
    ]);
    expect(claudeTextGenerationUsage(stdout)).toEqual({
      usageStatus: "partial",
      inputTokens: 15,
      cachedInputTokens: 5,
      outputTokens: 4,
    });
  });

  it("marks an error result partial and anything unreadable unavailable", () => {
    expect(
      claudeTextGenerationUsage(
        JSON.stringify({
          type: "result",
          subtype: "error_max_turns",
          usage: { input_tokens: 3, output_tokens: 1 },
        }),
      ).usageStatus,
    ).toBe("partial");
    expect(claudeTextGenerationUsage("not json")).toEqual({ usageStatus: "unavailable" });
    expect(claudeTextGenerationUsage(JSON.stringify({ type: "result" }))).toEqual({
      usageStatus: "unavailable",
    });
  });
  it("keeps Claude helper complete when cache 0 is reported and partial when cache fields are absent", () => {
    const exactZero = JSON.stringify({
      type: "result",
      subtype: "success",
      usage: {
        input_tokens: 30,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        output_tokens: 4,
      },
    });
    expect(claudeTextGenerationUsage(exactZero)).toEqual({
      usageStatus: "complete",
      inputTokens: 30,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 4,
    });

    const missingInModelUsage = JSON.stringify({
      type: "result",
      subtype: "success",
      modelUsage: {
        "claude-haiku-5-5": {
          inputTokens: 50,
          outputTokens: 5,
          cacheCreationInputTokens: 5,
        },
      },
    });
    expect(claudeTextGenerationUsage(missingInModelUsage)).toEqual({
      usageStatus: "partial",
      inputTokens: 55,
      cacheCreationTokens: 5,
      outputTokens: 5,
      model: "claude-haiku-5-5",
    });
  });

  it("drops per-counter cache sums across multiple modelUsage entries when one omits them, preserving lower-bound inputTokens", () => {
    const partialMultiModel = JSON.stringify({
      type: "result",
      subtype: "success",
      modelUsage: {
        "claude-sonnet-5-5": {
          inputTokens: 10,
          outputTokens: 3,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 5,
        },
        "claude-haiku-5-5": {
          inputTokens: 10,
          outputTokens: 3,
        },
      },
    });
    expect(claudeTextGenerationUsage(partialMultiModel)).toEqual({
      usageStatus: "partial",
      inputTokens: 25,
      outputTokens: 6,
    });

    const exactZeroMultiModel = JSON.stringify({
      type: "result",
      subtype: "success",
      modelUsage: {
        "claude-sonnet-5-5": {
          inputTokens: 10,
          outputTokens: 3,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
        "claude-haiku-5-5": {
          inputTokens: 10,
          outputTokens: 3,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
    });
    expect(claudeTextGenerationUsage(exactZeroMultiModel)).toEqual({
      usageStatus: "complete",
      inputTokens: 20,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 6,
    });
  });
});

describe("codexTextGenerationUsage", () => {
  const line = (value: unknown) => JSON.stringify(value);

  it("sums each completed turn's usage", () => {
    const stdout = [
      line({ type: "thread.started", thread_id: "t" }),
      line({
        type: "turn.completed",
        usage: {
          input_tokens: 100,
          cached_input_tokens: 60,
          cache_write_input_tokens: 0,
          output_tokens: 9,
          reasoning_output_tokens: 4,
        },
      }),
      "not json",
      line({
        type: "turn.completed",
        usage: {
          input_tokens: 50,
          cached_input_tokens: 0,
          output_tokens: 1,
          reasoning_output_tokens: 0,
        },
      }),
    ].join("\n");
    expect(codexTextGenerationUsage(stdout)).toEqual({
      usageStatus: "complete",
      inputTokens: 150,
      outputTokens: 10,
      cachedInputTokens: 60,
      reasoningTokens: 4,
    });
  });

  it("is unavailable when a turn carries no usage or nothing completed", () => {
    expect(codexTextGenerationUsage(line({ type: "turn.completed" }))).toEqual({
      usageStatus: "unavailable",
    });
    expect(codexTextGenerationUsage("")).toEqual({ usageStatus: "unavailable" });
    expect(
      codexTextGenerationUsage(line({ type: "turn.failed", error: { message: "limit" } })),
    ).toEqual({ usageStatus: "unavailable" });
  });

  it("keeps what a run reported before it failed", () => {
    const stdout = [
      line({ type: "turn.completed", usage: { input_tokens: 40, output_tokens: 2 } }),
      line({ type: "error", message: "could not write the last message" }),
    ].join("\n");
    expect(codexTextGenerationUsage(stdout)).toEqual({
      usageStatus: "complete",
      inputTokens: 40,
      outputTokens: 2,
    });
  });
});
