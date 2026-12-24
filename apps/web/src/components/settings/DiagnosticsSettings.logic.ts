import * as DateTime from "effect/DateTime";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import { formatFixed } from "../../lib/formatBytes";

const RECENT_FAILURE_MS = 60 * 60_000;

/** When the newest failure ended, if that was within an hour of the reading. */
export function recentFailureAt(
  failures: ReadonlyArray<{ readonly endedAt: DateTime.Utc }>,
  readAt: DateTime.Utc,
): DateTime.Utc | null {
  let newest: DateTime.Utc | null = null;
  for (const { endedAt } of failures)
    if (newest === null || DateTime.toEpochMillis(endedAt) > DateTime.toEpochMillis(newest))
      newest = endedAt;
  if (newest === null) return null;
  return DateTime.toEpochMillis(readAt) - DateTime.toEpochMillis(newest) <= RECENT_FAILURE_MS
    ? newest
    : null;
}

export function formatDiagnosticsDuration(value: number): string {
  const milliseconds = Math.round(value);
  if (milliseconds < 1_000) return `${formatFixed(milliseconds, 0)} ms`;
  const digits = value >= 10_000 ? 1 : 2;
  const seconds = Number((value / 1_000).toFixed(digits));
  return `${formatFixed(seconds, Number.isInteger(seconds) ? 0 : digits)} s`;
}

export function formatProcessName({
  command,
  name,
}: {
  readonly command: string;
  readonly name?: string;
}): string {
  if (name) return name;
  const firstToken = command.trim().split(/\s+/)[0];
  if (!firstToken) return command;
  const normalized = firstToken.replace(/^['"]|['"]$/g, "");
  const segments = normalized.split(/[\\/]/).filter(Boolean);
  return segments.at(-1) ?? normalized;
}

export function formatShortProcessName(process: {
  readonly command: string;
  readonly name?: string;
}): string {
  const name = formatProcessName(process);
  return name.length <= 42 ? name : `${graphemePrefix(name, 39)}...`;
}
