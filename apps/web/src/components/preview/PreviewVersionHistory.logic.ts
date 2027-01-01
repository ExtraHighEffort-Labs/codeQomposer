import type { PreviewVersion } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";

import { withoutNotePlaces } from "~/lib/previewAnnotationNotes";

export function historyPrompt(text: string, commentFor?: (id: string) => string | undefined) {
  return replaceComposerContextReferences(text, ({ kind, contextId, label }) => {
    if (kind !== "preview-annotation") return label;
    return withoutNotePlaces(commentFor?.(contextId)?.trim() || label);
  });
}

export interface HistoryEntry {
  readonly version: PreviewVersion;
  /** Preview shows this older version as a saved snapshot instead of the live page. */
  readonly viewing: boolean;
  /** The live page in Preview is this version. */
  readonly live: boolean;
  /** The card that describes what Preview shows, expanded with its details. */
  readonly current: boolean;
}

export interface HistoryDay {
  /** Local calendar date, YYYY-MM-DD. */
  readonly key: string;
  /** When the day's first version was saved, to name the day. */
  readonly at: string;
  readonly entries: readonly HistoryEntry[];
}

export interface DayHeading {
  /** Today and yesterday are worded by the caller, which owns the translations. */
  readonly relative: "today" | "yesterday" | null;
  /** The weekday within the last week, otherwise the whole date. */
  readonly name: string;
  /** The short date beside a relative day or weekday; null when the name is the date. */
  readonly date: string | null;
}

const DAY_MS = 86_400_000;

const localDayNumber = (date: Date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;

const pad = (value: number) => String(value).padStart(2, "0");

const localDateKey = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** The expanded card: the version Preview shows, otherwise the live one. */
function currentVersionId(
  versions: readonly PreviewVersion[],
  selectedId: string | null,
  liveId: string | null,
): string | null {
  const listed = (id: string | null): id is string =>
    id !== null && versions.some((version) => version.id === id);
  return listed(selectedId) ? selectedId : listed(liveId) ? liveId : null;
}

/** Where focus lands when history opens: the expanded card, otherwise the newest version. */
export function initialFocusId(
  versions: readonly PreviewVersion[],
  selectedId: string | null,
  liveId: string | null,
): string | null {
  return currentVersionId(versions, selectedId, liveId) ?? versions[0]?.id ?? null;
}

/** Keep the server's newest-first order within each local day. */
export function historyDays(
  versions: readonly PreviewVersion[],
  selectedId: string | null,
  liveId: string | null,
): readonly HistoryDay[] {
  const current = currentVersionId(versions, selectedId, liveId);
  const days: { key: string; at: string; entries: HistoryEntry[] }[] = [];
  for (const version of versions) {
    const key = localDateKey(new Date(version.createdAt));
    const entry: HistoryEntry = {
      version,
      viewing: version.id === selectedId && version.id !== liveId,
      live: version.id === liveId,
      current: version.id === current,
    };
    const last = days.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else days.push({ key, at: version.createdAt, entries: [entry] });
  }
  return days;
}

/** This many recent versions stay unfolded, and a longer list can be searched. */
export const RECENT_VERSIONS = 5;

/** The days unfolded at first: the newest, others within the recent versions, and any holding `shownIds`. */
export function openDayKeys(
  days: readonly HistoryDay[],
  shownIds: readonly (string | null)[],
): ReadonlySet<string> {
  const open = new Set<string>();
  let count = 0;
  days.forEach((day, index) => {
    count += day.entries.length;
    if (
      index === 0 ||
      count <= RECENT_VERSIONS ||
      day.entries.some(({ version }) => shownIds.includes(version.id))
    )
      open.add(day.key);
  });
  return open;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatDate(date: Date, locale: string | undefined, options: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify([locale ?? null, options]);
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter.format(date);
}

/** Names a day group the way the conversation does: today, yesterday, a weekday, then the date. */
export function dayHeading(day: Date, nowMs: number, locale?: string): DayHeading {
  const now = new Date(nowMs);
  const ago = localDayNumber(now) - localDayNumber(day);
  const year: Intl.DateTimeFormatOptions =
    day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" };
  if (ago < 0 || ago > 6) {
    return {
      relative: null,
      name: formatDate(day, locale, { month: "long", day: "numeric", ...year }),
      date: null,
    };
  }
  return {
    relative: ago === 0 ? "today" : ago === 1 ? "yesterday" : null,
    name: formatDate(day, locale, { weekday: "long" }),
    date: formatDate(day, locale, { month: "short", day: "numeric", ...year }),
  };
}

/** Checkpoints are refs or ids: keep the last segment, cut to a commit-style seven characters. */
export function shortCheckpoint(checkpoint: string): string {
  const last = checkpoint.split("/").findLast((segment) => segment.length > 0) ?? checkpoint;
  return last.length > 12 ? last.slice(0, 7) : last;
}

export const viewportLabel = (version: Pick<PreviewVersion, "width" | "height">) =>
  `${version.width} × ${version.height}`;

/**
 * Scrolls the least distance that shows `item` inside `box`, keeping its top in view when it is
 * taller than the box. Moving only the history's own scroller leaves the page around it still.
 */
export function revealDelta(
  item: { readonly top: number; readonly bottom: number },
  box: { readonly top: number; readonly bottom: number },
): number {
  if (item.top < box.top) return item.top - box.top;
  if (item.bottom > box.bottom) return Math.min(item.bottom - box.bottom, item.top - box.top);
  return 0;
}
