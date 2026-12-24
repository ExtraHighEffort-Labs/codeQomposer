import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ProviderDriverKind } from "@t3tools/contracts";

export type ContextMeterSnapshot = ContextWindowSnapshot & {
  readonly contextDriver?: ProviderDriverKind | undefined;
};

export function contextTokenBreakdown(usage: ContextMeterSnapshot) {
  const {
    contextDriver,
    usedTokens,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    reasoningOutputTokens,
  } = usage;
  // Only these adapters report the last request here. Pi can send session totals in the same fields.
  if (
    (contextDriver !== "codex" &&
      contextDriver !== "claudeAgent" &&
      contextDriver !== "opencode") ||
    inputTokens == null ||
    outputTokens == null ||
    inputTokens + outputTokens !== usedTokens
  ) {
    return null;
  }
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens:
      cachedInputTokens != null && cachedInputTokens > 0 && cachedInputTokens <= inputTokens
        ? cachedInputTokens
        : null,
    // OpenCode accounts for reasoning separately and Claude supplies a placeholder zero.
    reasoningOutputTokens:
      contextDriver === "codex" &&
      reasoningOutputTokens != null &&
      reasoningOutputTokens > 0 &&
      reasoningOutputTokens <= outputTokens
        ? reasoningOutputTokens
        : null,
  };
}

const formats = new Map<string, Intl.NumberFormat>();

function formatNumber(value: number, locale: string | undefined): string {
  const key = locale ?? "";
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
    formats.set(key, format);
  }
  return format.format(value);
}

// Components pass `useFormattingLocale()` so the React Compiler re-formats on a language switch.
export function formatContextWindowTokens(value: number | null, locale?: string): string {
  if (value === null || !Number.isFinite(value)) {
    return formatNumber(0, locale);
  }
  if (value < 1_000) {
    return formatNumber(Math.round(value), locale);
  }
  if (value < 10_000) {
    return `${formatNumber(Math.round(value / 100) / 10, locale)}k`;
  }
  if (value < 999_500) {
    return `${formatNumber(Math.round(value / 1_000), locale)}k`;
  }
  return `${formatNumber(Math.round(value / 100_000) / 10, locale)}m`;
}
