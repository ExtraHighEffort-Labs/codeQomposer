import type { CSSProperties, ReactNode } from "react";

export type UsageTone = "error" | "warning" | null;

/** A row that is a meter: the link, button or focus target around one `ThreadDetailsMeter`. */
export const THREAD_DETAILS_METER_ROW_CLASS =
  "block w-full min-w-0 rounded-md px-2.5 py-1 text-start text-xs outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]";

/** The label and value on one line, and a slim track under them. */
export function ThreadDetailsMeter({
  label,
  name,
  value,
  valueText,
  fill,
  tone,
  tick = null,
  muted = false,
}: {
  readonly label: ReactNode;
  /** The progress bar's accessible name. */
  readonly name: string;
  readonly value: ReactNode;
  readonly valueText: string;
  /** From 0 to 100. Null shows no track. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  /** A marker on the track, from 0 to 100. */
  readonly tick?: number | null;
  readonly muted?: boolean | undefined;
}) {
  return (
    <span className="td-meter">
      <span className="td-meter-line">
        <span className="td-meter-label">{label}</span>
        <span className="td-meter-value">{value}</span>
      </span>
      {fill === null ? null : (
        <span className="td-track">
          <progress
            className="td-progress"
            max={100}
            value={fill}
            aria-label={name}
            aria-valuetext={valueText}
            data-tone={tone ?? (muted ? "muted" : undefined)}
          />
          {tick === null ? null : (
            <span
              aria-hidden
              className="td-tick"
              style={{ "--td-tick": `${tick}%` } as CSSProperties}
            />
          )}
        </span>
      )}
    </span>
  );
}
