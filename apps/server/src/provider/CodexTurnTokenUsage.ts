import type { TurnTokenUsage } from "@t3tools/contracts";
import type * as EffectCodexSchema from "effect-codex-app-server/schema";

type CodexCumulativeTokenUsage = {
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
};

interface CodexTurnTokenUsageAccumulator {
  inputTokens: number | undefined;
  cachedInputTokens: number | undefined;
  cacheCreationTokens: number | undefined;
  outputTokens: number | undefined;
  reasoningTokens: number | undefined;
  inputMissing: boolean;
  cachedInputMissing: boolean;
  cacheCreationMissing: boolean;
  outputMissing: boolean;
  reasoningMissing: boolean;
  observed: boolean;
  hasSubagents: boolean;
}

export interface CodexTurnTokenUsageState {
  baseline: CodexCumulativeTokenUsage | undefined;
  activeTurnId: string | undefined;
  readonly byTurnId: Map<string, CodexTurnTokenUsageAccumulator>;
}

function finiteNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

function codexTokenUsageBreakdown(
  usage: EffectCodexSchema.V2TokenUsageBreakdown,
): CodexCumulativeTokenUsage {
  const inputTokens = finiteNonNegativeInteger(usage.inputTokens);
  const cachedInputTokens = finiteNonNegativeInteger(usage.cachedInputTokens);
  const cacheCreationTokens = finiteNonNegativeInteger(usage.cacheWriteInputTokens);
  const outputTokens = finiteNonNegativeInteger(usage.outputTokens);
  const reasoningTokens = finiteNonNegativeInteger(usage.reasoningOutputTokens);
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
}

export function makeCodexTurnTokenUsageState(): CodexTurnTokenUsageState {
  return {
    baseline: undefined,
    activeTurnId: undefined,
    byTurnId: new Map(),
  };
}

export function getCodexTurnAccumulator(
  state: CodexTurnTokenUsageState,
  turnId: string,
): CodexTurnTokenUsageAccumulator {
  const existing = state.byTurnId.get(turnId);
  if (existing) return existing;
  const created: CodexTurnTokenUsageAccumulator = {
    inputTokens: undefined,
    cachedInputTokens: undefined,
    cacheCreationTokens: undefined,
    outputTokens: undefined,
    reasoningTokens: undefined,
    inputMissing: false,
    cachedInputMissing: false,
    cacheCreationMissing: false,
    outputMissing: false,
    reasoningMissing: false,
    observed: false,
    hasSubagents: false,
  };
  state.byTurnId.set(turnId, created);
  return created;
}

/** A counter either side did not report says nothing about a reset. */
function codexCountersRegressed(
  previous: CodexCumulativeTokenUsage,
  current: CodexCumulativeTokenUsage,
): boolean {
  const fields = ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens"] as const;
  return fields.some((field) => {
    const before = previous[field];
    const after = current[field];
    return before !== undefined && after !== undefined && after < before;
  });
}

function nonDecreasingDelta(
  current: number | undefined,
  previous: number | undefined,
): number | undefined {
  return current !== undefined && previous !== undefined && current >= previous
    ? current - previous
    : undefined;
}
/** total is thread-wide; last covers the newest model response. */
function codexTurnTokenUsageDelta(
  previous: CodexCumulativeTokenUsage | undefined,
  current: CodexCumulativeTokenUsage,
  last: CodexCumulativeTokenUsage,
): CodexCumulativeTokenUsage {
  if (previous === undefined || codexCountersRegressed(previous, current)) {
    return last;
  }
  const inputTokens = nonDecreasingDelta(current.inputTokens, previous.inputTokens);
  const cachedInputTokens = nonDecreasingDelta(
    current.cachedInputTokens,
    previous.cachedInputTokens,
  );
  const cacheCreationTokens = nonDecreasingDelta(
    current.cacheCreationTokens,
    previous.cacheCreationTokens,
  );
  const outputTokens = nonDecreasingDelta(current.outputTokens, previous.outputTokens);
  const reasoningTokens = nonDecreasingDelta(current.reasoningTokens, previous.reasoningTokens);
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
}

function accumulateCounter(
  accumulator: CodexTurnTokenUsageAccumulator,
  field:
    | "inputTokens"
    | "cachedInputTokens"
    | "cacheCreationTokens"
    | "outputTokens"
    | "reasoningTokens",
  missingField:
    | "inputMissing"
    | "cachedInputMissing"
    | "cacheCreationMissing"
    | "outputMissing"
    | "reasoningMissing",
  delta: number | undefined,
): void {
  if (accumulator[missingField]) return;
  if (delta === undefined) {
    accumulator[field] = undefined;
    accumulator[missingField] = true;
    return;
  }
  accumulator[field] = (accumulator[field] ?? 0) + delta;
}

export function accumulateCodexTurnTokenUsage(
  state: CodexTurnTokenUsageState,
  turnId: string,
  usage: EffectCodexSchema.V2ThreadTokenUsageUpdatedNotification["tokenUsage"],
): void {
  const current = codexTokenUsageBreakdown(usage.total);
  if (state.activeTurnId !== turnId) {
    // A resumed thread can seed its baseline from a finished turn. Once the current turn has
    // recorded usage, a lower total from another turn is stale, not a reset of the current turn.
    if (
      state.activeTurnId !== undefined &&
      state.byTurnId.get(state.activeTurnId)?.observed &&
      state.baseline !== undefined &&
      codexCountersRegressed(state.baseline, current)
    ) {
      return;
    }
    state.baseline = current;
    return;
  }

  const accumulator = getCodexTurnAccumulator(state, turnId);
  const delta = codexTurnTokenUsageDelta(
    state.baseline,
    current,
    codexTokenUsageBreakdown(usage.last),
  );
  state.baseline = current;

  if (
    (delta.inputTokens ?? 0) > 0 ||
    (delta.cachedInputTokens ?? 0) > 0 ||
    (delta.outputTokens ?? 0) > 0 ||
    (delta.reasoningTokens ?? 0) > 0
  ) {
    accumulator.observed = true;
  }
  accumulateCounter(accumulator, "inputTokens", "inputMissing", delta.inputTokens);
  accumulateCounter(
    accumulator,
    "cachedInputTokens",
    "cachedInputMissing",
    delta.cachedInputTokens,
  );
  accumulateCounter(
    accumulator,
    "cacheCreationTokens",
    "cacheCreationMissing",
    delta.cacheCreationTokens,
  );
  accumulateCounter(accumulator, "outputTokens", "outputMissing", delta.outputTokens);
  accumulateCounter(accumulator, "reasoningTokens", "reasoningMissing", delta.reasoningTokens);
}

/** `model` is the thread model Codex last reported, which a reroute replaces. */
export function completeCodexTurnTokenUsage(
  state: CodexTurnTokenUsageState,
  turnId: string,
  completed: boolean,
  model?: string,
): TurnTokenUsage {
  const usage = state.byTurnId.get(turnId);
  state.byTurnId.delete(turnId);
  if (state.activeTurnId === turnId) state.activeTurnId = undefined;
  const models = model === undefined ? {} : { models: [model] };
  if (!usage?.observed) {
    return {
      usageStatus: "unavailable",
      usageScope: "main_agent",
      hasSubagents: usage?.hasSubagents ?? false,
      ...models,
    };
  }

  const optionalFields = {
    ...(usage.cachedInputTokens !== undefined
      ? {
          cachedInputTokens:
            usage.inputTokens !== undefined
              ? Math.min(usage.inputTokens, usage.cachedInputTokens)
              : usage.cachedInputTokens,
        }
      : {}),
    ...(usage.cacheCreationTokens !== undefined
      ? {
          cacheCreationTokens:
            usage.inputTokens !== undefined
              ? Math.min(usage.inputTokens, usage.cacheCreationTokens)
              : usage.cacheCreationTokens,
        }
      : {}),
    ...(usage.reasoningTokens !== undefined
      ? {
          reasoningTokens:
            usage.outputTokens !== undefined
              ? Math.min(usage.outputTokens, usage.reasoningTokens)
              : usage.reasoningTokens,
        }
      : {}),
  };
  // Codex counts cache reads and writes inside inputTokens.
  if (
    completed &&
    usage.inputTokens !== undefined &&
    usage.cachedInputTokens !== undefined &&
    usage.outputTokens !== undefined
  ) {
    return {
      usageStatus: "complete",
      usageScope: "main_agent",
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ...optionalFields,
      hasSubagents: usage.hasSubagents,
      ...models,
    };
  }
  return {
    usageStatus: "partial",
    usageScope: "main_agent",
    ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    ...optionalFields,
    hasSubagents: usage.hasSubagents,
    ...models,
  };
}
