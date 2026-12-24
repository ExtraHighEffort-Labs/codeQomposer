import { T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";
import * as DateTime from "effect/DateTime";

import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  formatHistoryWindowLabel,
  RESOURCE_PERIODS,
  type ResourcePeriod,
} from "./ResourceTelemetryDiagnostics.logic";

const FEW_ROWS = 5;

export interface DiagnosticsColumn {
  readonly label: string;
  /** How wide the column is and whether it holds figures. Without one it takes the room left. */
  readonly kind?: "figure" | "narrow" | "wide" | "trace" | "actions";
}

/** A table of readings. It stacks on a narrow page; `tall` gives a long one its own scroll. */
export function DiagnosticsTable({
  label,
  columns,
  tall = false,
  empty,
  children,
}: {
  label: string;
  columns: ReadonlyArray<DiagnosticsColumn>;
  tall?: boolean;
  /** Words shown in place of the table when there are no rows. */
  empty?: string | undefined;
  children?: ReactNode;
}) {
  if (empty !== undefined) return <p className="mh-set-empty">{empty}</p>;
  const table = (
    <table className="mh-set-table mh-set-diag-table" data-stack aria-label={label}>
      <colgroup>
        {columns.map((column) => (
          <col key={column.label} data-kind={column.kind} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {columns.map((column) => (
            <th
              key={column.label}
              scope="col"
              data-end={column.kind === "figure" || column.kind === "actions" ? "" : undefined}
            >
              {column.kind === "actions" ? (
                <span className="sr-only">{column.label}</span>
              ) : (
                column.label
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
  return tall ? (
    <div className="mh-set-diag-tall" role="region" aria-label={label} tabIndex={0}>
      {table}
    </div>
  ) : (
    table
  );
}

/** A reading with a quieter one under it, such as a rate and its total. */
export function Figure({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <td data-label={label} data-end="">
      <span className="mh-set-diag-figure">
        <span>{value}</span>
        {detail ? <span className="mh-set-quiet">{detail}</span> : null}
      </span>
    </td>
  );
}

/** A long command on one line. Focus or hover shows all of it. */
export function CommandText({ command }: { command: string }) {
  return (
    <SharedTooltipTrigger
      render={<button type="button" dir="ltr" className="mh-set-diag-command" />}
      label={command}
      variant="code"
    >
      {command}
    </SharedTooltipTrigger>
  );
}

export function DiagnosticsBlock({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mh-set-diag-block">
      <div className="mh-set-diag-block-head">
        <div>
          <h3>{title}</h3>
          {note ? <p>{note}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

/** The first few rows, with a button for the rest. */
export function useFewRows<Row>(rows: ReadonlyArray<Row>, tableLabel: string) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  return {
    rows: all ? rows : rows.slice(0, FEW_ROWS),
    more:
      rows.length > FEW_ROWS ? (
        <div className="mh-set-diag-rest">
          <Button
            size="sm"
            variant="ghost-muted"
            aria-expanded={all}
            aria-label={
              all
                ? gt`Show fewer: ${{ table: tableLabel }}`
                : gt`Show all ${{ count: rows.length }}: ${{ table: tableLabel }}`
            }
            onClick={() => setAll((value) => !value)}
          >
            {all ? gt`Show fewer` : gt`Show all ${{ count: rows.length }}`}
          </Button>
        </div>
      ) : null,
  };
}

export function DiagnosticsError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="mh-set-hint" data-tone="bad">
      {children}
    </p>
  );
}

export function DiagnosticsLastChecked({ checkedAt }: { checkedAt: DateTime.Utc | null }) {
  const gt = useGT();
  const relative = useRelativeTimeState(checkedAt ? DateTime.formatIso(checkedAt) : null);
  return (
    <span className="mh-set-diag-checked">
      {relative.status === "missing" ? (
        <T>Checking</T>
      ) : relative.status === "invalid" ? (
        <T>Check time unknown</T>
      ) : relative.suffix ? (
        <T context="the time is an elapsed time such as 5m">
          Checked <Var>{relative.value}</Var> ago
        </T>
      ) : (
        gt`Checked ${{ time: relative.value }}`
      )}
    </span>
  );
}

export function DiagnosticsRefreshButton({
  isPending,
  label,
  onClick,
}: {
  isPending: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-sm"
          variant="ghost-muted"
          disabled={isPending}
          onClick={onClick}
          aria-label={label}
        >
          <RefreshIcon refreshing={isPending} />
        </Button>
      }
      label={label}
    />
  );
}

export interface ChartSeries {
  readonly label: string;
  readonly ink: "solid" | "soft" | "open";
}

/** Bars over time with what their full height means, the time they cover and a legend. */
export function DiagnosticsChart({
  label,
  series,
  top,
  from,
  to,
  children,
}: {
  label: string;
  series: ReadonlyArray<ChartSeries>;
  /** What a full-height bar stands for. A second value belongs to the second scale. */
  top: readonly [string, string?];
  from: DateTime.Utc;
  to: DateTime.Utc;
  children: ReactNode;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const time = (at: DateTime.Utc) => formatShortTimestamp(DateTime.formatIso(at), timestampFormat);
  return (
    <figure className="mh-set-diag-chart">
      <div className="mh-set-diag-axis">
        {top.map((value) => (value === undefined ? null : <span key={value}>{value}</span>))}
      </div>
      <div className="mh-set-diag-bars" role="group" aria-label={label}>
        {children}
      </div>
      <div className="mh-set-diag-axis">
        <span>{time(from)}</span>
        <span>{time(to)}</span>
      </div>
      <figcaption>
        {series.map(({ label: name, ink }) => (
          <span key={name}>
            <span aria-hidden className="mh-set-diag-ink" data-ink={ink} />
            {name}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

/** One moment of a chart. Pointing at it shows its figures. */
export function ChartMoment({
  bars,
  stacked = false,
  children,
}: {
  bars: ReadonlyArray<{ readonly ink: ChartSeries["ink"]; readonly percent: number }>;
  /** Draws the bars over one another instead of side by side. */
  stacked?: boolean;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <div className="mh-set-diag-moment relative" data-stacked={stacked ? "" : undefined}>
          <div className="sr-only">{children}</div>
          {bars.map(({ ink, percent }) => (
            <span
              key={ink}
              className="mh-set-diag-ink"
              data-ink={ink}
              style={{ height: `${percent}%` }}
            />
          ))}
        </div>
      }
      label={children}
      className="text-left"
    />
  );
}

/** Chooses how far back the page looks. */
export function ResourcePeriodToggle({
  period,
  onChange,
}: {
  period: ResourcePeriod;
  onChange: (period: ResourcePeriod) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <ToggleGroup
      aria-label={gt`Resource history period`}
      variant="segmented"
      value={[String(period.windowMs)]}
      onValueChange={(next) => {
        const chosen = RESOURCE_PERIODS.find((option) => String(option.windowMs) === next[0]);
        if (chosen) onChange(chosen);
      }}
    >
      {RESOURCE_PERIODS.map((option) => (
        <Toggle key={option.windowMs} value={String(option.windowMs)}>
          {formatHistoryWindowLabel(option.windowMs, messages)}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
