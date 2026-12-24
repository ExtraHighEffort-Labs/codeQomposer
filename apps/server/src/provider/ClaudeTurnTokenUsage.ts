import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RuntimeTurnState, TurnTokenUsage } from "@t3tools/contracts";

function finiteNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

const BILLED_USAGE_FIELDS = [
  "input_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "output_tokens",
] as const;

function sumKnownCounts(counts: ReadonlyArray<unknown>): number | undefined {
  const known = counts
    .map(finiteNonNegativeInteger)
    .filter((count): count is number => count !== undefined);
  return known.length === 0 ? undefined : known.reduce((sum, count) => sum + count, 0);
}

function sumAllReportedCounts(counts: ReadonlyArray<unknown>): number | undefined {
  if (counts.length === 0) return undefined;
  const parsed = counts.map(finiteNonNegativeInteger);
  return parsed.every((count): count is number => count !== undefined)
    ? parsed.reduce((sum, count) => sum + count, 0)
    : undefined;
}

function activeTurnUsageSegments(
  finalUsage: Record<string, unknown> | undefined | null,
  earlierSegmentUsage: ReadonlyArray<unknown>,
): ReadonlyArray<Record<string, unknown>> {
  const earlier = earlierSegmentUsage.map((segment) =>
    typeof segment === "object" && segment !== null ? (segment as Record<string, unknown>) : {},
  );
  if (finalUsage != null) {
    return [finalUsage, ...earlier];
  }
  return earlier;
}

/** Per-model totals from the SDK's `modelUsage`, which grows for the life of one CLI process. */
export type ClaudeModelLedger = ReadonlyMap<
  string,
  { readonly input: number; readonly output: number }
>;

export interface ClaudeLedgerUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** Unknown when absent or empty: a process that did model work never reports an empty ledger. */
export function claudeModelLedger(modelUsage: unknown): ClaudeModelLedger | undefined {
  if (typeof modelUsage !== "object" || modelUsage === null) return undefined;
  if (Object.keys(modelUsage).length === 0) return undefined;
  const ledger = new Map<string, { readonly input: number; readonly output: number }>();
  for (const [model, entry] of Object.entries(modelUsage as Record<string, unknown>)) {
    const fields = (entry ?? {}) as Record<string, unknown>;
    const input = finiteNonNegativeInteger(fields.inputTokens);
    const output = finiteNonNegativeInteger(fields.outputTokens);
    if (input === undefined || output === undefined) return undefined;
    const cacheRead = finiteNonNegativeInteger(fields.cacheReadInputTokens) ?? 0;
    const cacheWrite = finiteNonNegativeInteger(fields.cacheCreationInputTokens) ?? 0;
    ledger.set(model, { input: input + cacheRead + cacheWrite, output });
  }
  return ledger;
}

/** The window each model in the SDK's `modelUsage` is measured against, as Claude Code resolved it. */
export function claudeReportedContextWindows(modelUsage: unknown): ReadonlyMap<string, number> {
  const windows = new Map<string, number>();
  if (typeof modelUsage !== "object" || modelUsage === null) return windows;
  for (const [model, entry] of Object.entries(modelUsage as Record<string, unknown>)) {
    const window = finiteNonNegativeInteger(
      (entry as Record<string, unknown> | null)?.contextWindow,
    );
    if (window !== undefined && window > 0) windows.set(model, window);
  }
  return windows;
}

const CLAUDE_1M_SUFFIX = /\[1m\]$/i;

/**
 * The window Claude Code reported for `apiModelId`. Claude Code drops the `[1m]` suffix from a
 * Claude model id before sending it, so `anthropic/claude-opus-5-5[1m]` reports usage under
 * `anthropic/claude-opus-5-5`, while other ids keep the suffix.
 */
export function claudeReportedContextWindow(
  windows: ReadonlyMap<string, number>,
  apiModelId: string,
): number | undefined {
  const exact = windows.get(apiModelId);
  if (exact !== undefined || !CLAUDE_1M_SUFFIX.test(apiModelId)) return exact;
  return windows.get(apiModelId.replace(CLAUDE_1M_SUFFIX, ""));
}

/** Ledger growth since `previous`. Unknown without a baseline or when a counter goes backwards. */
export function claudeLedgerDelta(
  previous: ClaudeModelLedger | undefined,
  current: ClaudeModelLedger | undefined,
): ClaudeLedgerUsage | undefined {
  if (previous === undefined || current === undefined) return undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const [model, before] of previous) {
    const after = current.get(model);
    if (after === undefined || after.input < before.input || after.output < before.output) {
      return undefined;
    }
  }
  for (const [model, after] of current) {
    const before = previous.get(model);
    inputTokens += after.input - (before?.input ?? 0);
    outputTokens += after.output - (before?.output ?? 0);
  }
  return { inputTokens, outputTokens };
}

export function addClaudeLedgerUsage(
  left: ClaudeLedgerUsage | undefined,
  right: ClaudeLedgerUsage | undefined,
): ClaudeLedgerUsage | undefined {
  return left === undefined || right === undefined
    ? undefined
    : {
        inputTokens: left.inputTokens + right.inputTokens,
        outputTokens: left.outputTokens + right.outputTokens,
      };
}

export interface ClaudeTurnObservations {
  // Models on the turn's root assistant messages.
  readonly rootModels?: ReadonlySet<string>;
  // Ledger growth across every result this turn consumed, including steered segments.
  readonly ledger?: ClaudeLedgerUsage | undefined;
}

export function normalizeClaudeTurnTokenUsage(
  result:
    | {
        readonly subtype: SDKResultMessage["subtype"];
        readonly usage?: unknown;
        readonly local_command?: unknown;
        readonly num_turns?: unknown;
      }
    | undefined,
  hasSubagents: boolean,
  terminalStatus: RuntimeTurnState,
  earlierSegmentUsage: ReadonlyArray<unknown> = [],
  observed: ClaudeTurnObservations = {},
): TurnTokenUsage {
  const observedFields = {
    ...(observed.rootModels !== undefined && observed.rootModels.size > 0
      ? { models: [...observed.rootModels] }
      : {}),
    ...(typeof result?.local_command === "string" && result.local_command.length > 0
      ? { localCommand: true }
      : {}),
  };
  // A steered turn spans several results; their round-trips are not summed, so leave it unknown.
  const internalTurns =
    earlierSegmentUsage.length === 0 ? finiteNonNegativeInteger(result?.num_turns) : undefined;
  const finalUsage =
    typeof result?.usage === "object" && result.usage !== null
      ? (result.usage as Record<string, unknown>)
      : undefined;
  const segments = activeTurnUsageSegments(finalUsage, earlierSegmentUsage);
  const uncachedInputTokens = sumKnownCounts(segments.map((segment) => segment.input_tokens));
  const knownCachedInputTokens = sumKnownCounts(
    segments.map((segment) => segment.cache_read_input_tokens),
  );
  const knownCacheCreationTokens = sumKnownCounts(
    segments.map((segment) => segment.cache_creation_input_tokens),
  );
  // A steered turn sums cache counters only when every active segment reported that counter.
  const cachedInputTokens = sumAllReportedCounts(
    segments.map((segment) => segment.cache_read_input_tokens),
  );
  const cacheCreationTokens = sumAllReportedCounts(
    segments.map((segment) => segment.cache_creation_input_tokens),
  );
  const rawOutputTokens = sumAllReportedCounts(segments.map((segment) => segment.output_tokens));
  const knownOutputTokens = sumKnownCounts(segments.map((segment) => segment.output_tokens));
  const thinkingTokens = sumAllReportedCounts(
    segments.map(
      (segment) =>
        (segment.output_tokens_details as Record<string, unknown> | undefined)?.thinking_tokens,
    ),
  );
  const inputTokens =
    uncachedInputTokens !== undefined
      ? uncachedInputTokens + (knownCachedInputTokens ?? 0) + (knownCacheCreationTokens ?? 0)
      : undefined;
  const hasKnownUsage =
    uncachedInputTokens !== undefined ||
    knownCachedInputTokens !== undefined ||
    knownCacheCreationTokens !== undefined ||
    knownOutputTokens !== undefined;
  const hasPositiveUsage =
    (uncachedInputTokens ?? 0) +
      (knownCachedInputTokens ?? 0) +
      (knownCacheCreationTokens ?? 0) +
      (knownOutputTokens ?? 0) >
    0;

  if (!hasKnownUsage || (result?.subtype !== "success" && !hasPositiveUsage)) {
    return {
      usageStatus: "unavailable",
      usageScope: "main_agent",
      hasSubagents,
      ...observedFields,
    };
  }

  // The result omits subagent and compaction work that the process-wide ledger records.
  const otherUsage =
    observed.ledger !== undefined &&
    inputTokens !== undefined &&
    rawOutputTokens !== undefined &&
    observed.ledger.inputTokens >= inputTokens &&
    observed.ledger.outputTokens >= rawOutputTokens
      ? {
          inputTokens: observed.ledger.inputTokens - inputTokens,
          outputTokens: observed.ledger.outputTokens - rawOutputTokens,
        }
      : undefined;
  const commonUsage = {
    ...observedFields,
    ...(otherUsage === undefined ? {} : { otherUsage }),
    usageScope: "main_agent",
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
    ...(thinkingTokens !== undefined && rawOutputTokens !== undefined
      ? { reasoningTokens: Math.min(rawOutputTokens, thinkingTokens) }
      : {}),
    ...(internalTurns !== undefined ? { internalTurns } : {}),
    hasSubagents,
  } as const;
  const allBilledFieldsReported = [finalUsage, ...earlierSegmentUsage].every((segment) => {
    if (typeof segment !== "object" || segment === null) return false;
    const record = segment as Record<string, unknown>;
    return BILLED_USAGE_FIELDS.every(
      (field) => finiteNonNegativeInteger(record[field]) !== undefined,
    );
  });
  if (
    terminalStatus === "completed" &&
    result?.subtype === "success" &&
    allBilledFieldsReported &&
    inputTokens !== undefined &&
    cachedInputTokens !== undefined &&
    cacheCreationTokens !== undefined &&
    rawOutputTokens !== undefined
  ) {
    return {
      ...commonUsage,
      usageStatus: "complete",
      inputTokens,
      outputTokens: rawOutputTokens,
    };
  }
  return {
    ...commonUsage,
    usageStatus: "partial",
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(rawOutputTokens !== undefined ? { outputTokens: rawOutputTokens } : {}),
  };
}
