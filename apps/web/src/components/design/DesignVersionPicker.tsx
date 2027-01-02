import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type DesignBuildStatus,
  designVersionTitle,
} from "@t3tools/client-runtime/state/design-toolbar";
import {
  archivedVersions,
  searchVersions,
  visibleDesignVersions,
} from "@t3tools/client-runtime/state/design-versions";
import type { DesignSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { designName } from "../preview/designName";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle } from "../ui/toggle";
import { designBuildLabel } from "./designBuildLabel";
import { DesignTool } from "./DesignToolbar";

const NONE_ARCHIVED: readonly string[] = [];
const ArchivedIds = Schema.Array(Schema.String);
/** A shorter list is quicker to read than to search. */
const SEARCH_ABOVE = 3;

const rowClassName =
  "flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-start text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=true]:bg-accent pointer-coarse:min-h-11";

interface VersionListProps {
  readonly snapshots: readonly DesignSnapshot[];
  /** Null while the draft is on screen. */
  readonly viewingId: string | null;
  readonly archived: ReadonlySet<string>;
  readonly buildStatus: (id: string) => DesignBuildStatus | null;
  readonly savedLabel: (snapshot: DesignSnapshot) => string;
  readonly onView: (id: string | null) => void;
  readonly onArchive: (id: string, archive: boolean) => void;
}

const versionRows = (element: HTMLElement) => [
  ...(element
    .closest("[data-version-picker]")
    ?.querySelectorAll<HTMLElement>("[data-version-row]") ?? []),
];

const searchField = (element: HTMLElement) =>
  element.closest("[data-version-picker]")?.querySelector<HTMLElement>("input");

/** Arrow keys move between the search field and the rows. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const { currentTarget, key } = event;
  const rows = versionRows(currentTarget);
  const index = rows.indexOf(currentTarget);
  const next =
    key === "ArrowDown"
      ? rows[index + 1]
      : key === "ArrowUp"
        ? (rows[index - 1] ?? (index === 0 ? searchField(currentTarget) : undefined))
        : index >= 0 && key === "Home"
          ? rows[0]
          : index >= 0 && key === "End"
            ? rows.at(-1)
            : undefined;
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/** Names what is on screen, and opens the draft and every saved version to choose from. */
export function DesignVersionPicker({
  threadRef,
  snapshots,
  viewing,
  buildStatus,
  onView,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly snapshots: readonly DesignSnapshot[];
  readonly viewing: DesignSnapshot | null;
  readonly buildStatus: (id: string) => DesignBuildStatus | null;
  readonly onView: (id: string | null) => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [open, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const [stored, setStored] = useLocalStorage(
    `t3code:design-archived:${scopedThreadKey(threadRef)}`,
    NONE_ARCHIVED,
    ArchivedIds,
  );
  const archived = archivedVersions(snapshots, stored, (id) => buildStatus(id) !== null);
  const savedLabel = ({ createdAt }: DesignSnapshot) =>
    gt`Saved ${{ time: formatDayAwareTimestamp(createdAt, timestampFormat) }}`;
  const setArchived = (id: string, archive: boolean) =>
    setStored((ids) => {
      const others = ids.filter(
        (entry) => entry !== id && snapshots.some((snapshot) => snapshot.id === entry),
      );
      return archive ? [...others, id] : others;
    });
  const draft = designName(gt, { number: null });
  if (snapshots.length === 0)
    return <span className="shrink-0 px-1 text-xs font-medium">{draft}</span>;
  const status = viewing && buildStatus(viewing.id);
  const title = viewing ? designVersionTitle(viewing) : draft;
  const label = gt`Design version: ${{ version: title }}`;
  const detail = viewing
    ? [savedLabel(viewing), status && designBuildLabel(gt, status)].filter(Boolean).join(" · ")
    : undefined;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <DesignTool
            className="min-w-0 shrink"
            size="compact"
            variant="outline"
            hint={viewing && detail ? `${title} · ${detail}` : label}
            aria-label={label}
            aria-description={detail}
          />
        }
      >
        {viewing ? (
          <>
            <span className="shrink-0 font-semibold tabular-nums">D{viewing.number}</span>
            {viewing.name ? (
              <span className="min-w-0 truncate" dir="auto">
                {viewing.name}
              </span>
            ) : null}
          </>
        ) : (
          <span className="truncate">{draft}</span>
        )}
        <ChevronDownIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup
        ref={popup}
        align="start"
        width="md"
        padding="compact"
        aria-label={gt`Design versions`}
        initialFocus={(type) =>
          (type === "touch"
            ? null
            : popup.current?.querySelector<HTMLElement>("input, [aria-current=true]")) ?? true
        }
      >
        <VersionList
          snapshots={snapshots}
          viewingId={viewing?.id ?? null}
          archived={archived}
          buildStatus={buildStatus}
          savedLabel={savedLabel}
          onView={(id) => {
            setOpen(false);
            onView(id);
          }}
          onArchive={setArchived}
        />
      </PopoverPopup>
    </Popover>
  );
}

function VersionList({
  snapshots,
  viewingId,
  archived,
  buildStatus,
  savedLabel,
  onView,
  onArchive,
}: VersionListProps) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [buildsOnly, setBuildsOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const latestId = snapshots.at(-1)?.id;
  const hasBuilds = snapshots.some(({ id }) => buildStatus(id) !== null);
  const matches = searchVersions(snapshots, query, (snapshot) => {
    const status = buildStatus(snapshot.id);
    return [snapshot.name, savedLabel(snapshot), status && designBuildLabel(gt, status)]
      .filter(Boolean)
      .join(" ");
  }).filter(({ id }) => !(hasBuilds && buildsOnly) || buildStatus(id) !== null);
  const shown = visibleDesignVersions(matches, viewingId, archived, showArchived);
  const showDraft = !query.trim() && !(hasBuilds && buildsOnly);
  const archive = (event: MouseEvent<HTMLElement>, id: string) => {
    const archiving = !archived.has(id);
    if (archiving && !showArchived && id !== viewingId) {
      // The row is about to go, and focus with it.
      const row = event.currentTarget.closest("li");
      const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
      const target =
        neighbor?.querySelector<HTMLElement>("[data-version-row]") ??
        searchField(event.currentTarget);
      target?.focus();
    }
    onArchive(id, archiving);
  };
  return (
    <div data-version-picker className="flex flex-col gap-2">
      {snapshots.length > SEARCH_ABOVE ? (
        <Input
          size="compact"
          value={query}
          aria-label={gt`Search design versions`}
          placeholder={gt`Search by name, number or date`}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              const first = shown[0];
              if (first && query.trim()) onView(first.id);
            } else moveFocus(event);
          }}
        />
      ) : null}
      {hasBuilds || archived.size > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {hasBuilds ? (
            <Toggle
              size="xs"
              variant="outline"
              pressed={buildsOnly}
              onPressedChange={setBuildsOnly}
            >
              {gt`Build references`}
            </Toggle>
          ) : null}
          {archived.size > 0 ? (
            <Toggle
              size="xs"
              variant="outline"
              pressed={showArchived}
              onPressedChange={setShowArchived}
            >
              {gt`Show archived (${{ count: archived.size }})`}
            </Toggle>
          ) : null}
        </div>
      ) : null}
      <p
        role="status"
        className={shown.length > 0 ? "sr-only" : "py-3 text-sm text-muted-foreground"}
      >
        {shown.length > 0
          ? gt`Showing ${{ shown: shown.length }} of ${{ total: snapshots.length }}`
          : matches.length > 0
            ? gt`Only archived versions match. Turn on Show archived to see them.`
            : gt`No versions match.`}
      </p>
      {shown.length > 0 || showDraft ? (
        <ul className="-mx-1 flex max-h-[min(20rem,45dvh)] flex-col overflow-y-auto overscroll-contain p-1">
          {showDraft ? (
            <li className="flex items-center">
              <button
                type="button"
                data-version-row
                aria-current={viewingId === null || undefined}
                className={rowClassName}
                onClick={() => onView(null)}
                onKeyDown={moveFocus}
              >
                <span className="font-semibold">{designName(gt, { number: null })}</span>
              </button>
            </li>
          ) : null}
          {shown.map((snapshot) => {
            const { id, number, name } = snapshot;
            const status = buildStatus(id);
            const saved = savedLabel(snapshot);
            const hidden = archived.has(id);
            return (
              <li key={id} className="flex items-center gap-1">
                <button
                  type="button"
                  data-version-row
                  aria-current={id === viewingId || undefined}
                  className={rowClassName}
                  onClick={() => onView(id)}
                  onKeyDown={moveFocus}
                >
                  <span className="shrink-0 font-semibold tabular-nums">D{number}</span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate" dir="auto">
                      {name ?? saved}
                    </span>
                    {name ? <span className="truncate text-muted-foreground">{saved}</span> : null}
                  </span>
                  {status ? (
                    <span className="cq-design-version-built">{designBuildLabel(gt, status)}</span>
                  ) : null}
                </button>
                {hidden || (status === null && id !== latestId) ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    aria-label={hidden ? gt`Unarchive D${{ number }}` : gt`Archive D${{ number }}`}
                    onClick={(event) => archive(event, id)}
                  >
                    {hidden ? gt`Unarchive` : gt`Archive`}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
