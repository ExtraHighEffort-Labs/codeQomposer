import { deriveOutputSpeed } from "@t3tools/client-runtime/state/context-window";
import type { OutputUnmeasuredReason } from "@t3tools/contracts";
import { msg, useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { contextTokenBreakdown, type ContextMeterSnapshot } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { PopoverTitle } from "../ui/popover";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

const INPUT = "bg-info";
const OUTPUT = "bg-success";
const FREE = "bg-muted-foreground/20";

const UNMEASURED: Record<OutputUnmeasuredReason, string> = {
  pending: msg("Measuring this response. Speed shows once it finishes."),
  ended: msg("The turn ended before a response could be timed."),
  no_token_counts: msg("The provider didn't report every token it wrote."),
  turn_totals: msg(
    "This provider only counts tokens for the whole turn, which held more than one response.",
  ),
  other_work: msg("Tools or other work ran during the response, so it can't be timed alone."),
  hidden_reasoning: msg("Some thinking was hidden, so the response can't be timed."),
  unreported_reasoning: msg(
    "The provider didn't say how much of the response was hidden thinking, so it can't be timed.",
  ),
  too_short: msg("The response came in one piece or was too short to time."),
  joined_late: msg("The app wasn't connected for the whole response, so it couldn't time it."),
};

/** What both speed readouts say, so the card and this breakdown never disagree. */
export function useSpeedReading(usage: ContextMeterSnapshot) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const speed = deriveOutputSpeed(usage);
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const seconds = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "second",
    unitDisplay: "narrow",
    maximumFractionDigits: 1,
  });

  function speedNote() {
    if (speed === null) return gt`This turn wasn't timed.`;
    if (speed.measuring === "turn")
      return gt`This agent only counts tokens when its turn ends, so speed can't show before then.`;
    if (speed.latest === null)
      return speed.unmeasured === null
        ? gt`The response wasn't timed.`
        : m(UNMEASURED[speed.unmeasured]);
    return speed.includesWait
      ? gt`Includes the wait before each response. Reasoning counts as output. Tools and approvals don't.`
      : gt`Reasoning counts as output. Tools and approvals don't.`;
  }

  return {
    speed,
    decimal,
    seconds,
    missing: speed !== null && speed.measuring !== null ? gt`Measuring…` : gt`Not measured`,
    note: speedNote(),
  };
}

export function ContextWindowDetails({
  usage,
  inline = false,
}: {
  readonly usage: ContextMeterSnapshot;
  readonly inline?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [usedOnly, setUsedOnly] = useState(false);
  const breakdown = contextTokenBreakdown(usage);
  const { usedTokens, autoCompactThreshold } = usage;
  const capacity = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const canZoom =
    breakdown !== null && capacity !== null && usedTokens > 0 && usedTokens < capacity;
  const scale = canZoom && usedOnly ? usedTokens : capacity;
  const number = (value: number) => value.toLocaleString(locale);
  const percentage = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const percent = (fraction: number) =>
    fraction > 0 && fraction < 0.001 ? `<${percentage.format(0.001)}` : percentage.format(fraction);

  const { speed, decimal, seconds, missing, note } = useSpeedReading(usage);
  const rate = (value: number) => gt`${{ speed: decimal.format(value) }} tokens/s`;

  function row(label: string, tokens: number, color?: string) {
    return (
      <div className={cn("flex items-center gap-2", !color && "pl-4 text-muted-foreground")}>
        <dt className="flex grow items-center gap-2">
          {color && <span aria-hidden className={cn("size-2 rounded-xs", color)} />}
          {label}
        </dt>
        <dd>{number(tokens)}</dd>
        {scale !== null && (
          <dd className="w-14 text-end text-muted-foreground">{percent(tokens / scale)}</dd>
        )}
      </div>
    );
  }

  function speedRow(label: string, value: string) {
    return (
      <div className="flex justify-between gap-2">
        <dt>{label}</dt>
        <dd>{value}</dd>
      </div>
    );
  }

  return (
    <div className="space-y-3 text-xs tabular-nums">
      <div>
        <div className="flex items-center justify-between gap-2">
          {inline ? (
            <h3 className="font-medium">{gt`Context window`}</h3>
          ) : (
            <PopoverTitle>{gt`Context window`}</PopoverTitle>
          )}
          {capacity !== null && (
            <span className="font-medium">{percent(usedTokens / capacity)}</span>
          )}
        </div>
        <p className="mt-1 text-muted-foreground">
          {capacity === null
            ? gt`${{ usedTokens: number(usedTokens) }} tokens used`
            : gt`${{ used: number(usedTokens) }} of ${{ max: number(capacity) }} tokens`}
        </p>
      </div>
      {canZoom && (
        <ToggleGroup
          aria-label={gt`Context window map`}
          value={[usedOnly ? "used" : "window"]}
          onValueChange={([next]) => {
            if (next) setUsedOnly(next === "used");
          }}
        >
          <ToggleGroupItem value="window">{gt`Full window`}</ToggleGroupItem>
          <ToggleGroupItem value="used">{gt`Used tokens`}</ToggleGroupItem>
        </ToggleGroup>
      )}
      {scale !== null && usedTokens <= scale && (
        <div aria-hidden className="grid grid-cols-20 gap-0.5">
          {Array.from({ length: 100 }, (_, index) => {
            const midpoint = ((index + 0.5) * scale) / 100;
            return (
              <span
                key={index}
                className={cn(
                  "aspect-square rounded-xs",
                  midpoint > usedTokens
                    ? FREE
                    : breakdown && midpoint > breakdown.inputTokens
                      ? OUTPUT
                      : INPUT,
                )}
              />
            );
          })}
        </div>
      )}
      <dl className="space-y-1.5">
        {breakdown ? (
          <>
            {row(gt`Input`, breakdown.inputTokens, INPUT)}
            {breakdown.cachedInputTokens !== null &&
              row(gt`Includes cached input`, breakdown.cachedInputTokens)}
            {row(gt`Output`, breakdown.outputTokens, OUTPUT)}
            {breakdown.reasoningOutputTokens !== null &&
              row(gt`Includes reasoning`, breakdown.reasoningOutputTokens)}
          </>
        ) : (
          capacity !== null && row(gt`Used`, usedTokens, INPUT)
        )}
        {capacity !== null &&
          (scale === capacity
            ? row(gt`Free space`, Math.max(0, capacity - usedTokens), FREE)
            : row(gt`Total used`, usedTokens))}
      </dl>
      {!breakdown && (
        <p className="text-muted-foreground">
          {gt`No token breakdown is available for this context window.`}
        </p>
      )}
      <div className="space-y-1.5 border-t border-border/65 pt-2">
        <div className="flex justify-between gap-2">
          <h3 className="font-medium">{gt`Speed`}</h3>
          {speed !== null && speed.latest !== null && (
            <span className="text-muted-foreground">{gt`Last measured`}</span>
          )}
        </div>
        {speed !== null && (
          <dl className="space-y-1.5">
            {speed.firstOutputMs !== null &&
              speedRow(gt`Time to first token`, seconds.format(speed.firstOutputMs / 1_000))}
            {speedRow(gt`Output speed`, speed.latest !== null ? rate(speed.latest) : missing)}
            {speed.turnAverage !== null && speedRow(gt`Turn average`, rate(speed.turnAverage))}
          </dl>
        )}
        <p className="text-muted-foreground">{note}</p>
      </div>
      {autoCompactThreshold != null && autoCompactThreshold > 0 && (
        <p className="border-t border-border/65 pt-2 text-muted-foreground">
          {formatContextWindowCompactionMessage(autoCompactThreshold, m, locale)}
        </p>
      )}
    </div>
  );
}
