import { searchVersions } from "@t3tools/client-runtime/state/design-versions";
import type { DesignSnapshot } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle } from "../ui/toggle";

interface DesignVersionPickerProps {
  readonly snapshots: readonly DesignSnapshot[];
  readonly viewingId: string | null;
  readonly archived: ReadonlySet<string>;
  readonly buildStatus: (id: string) => string | null;
  readonly savedLabel: (snapshot: DesignSnapshot) => string;
  readonly onView: (id: string) => void;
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

/** Every saved version, with search and a way to archive the old ones. */
export function DesignVersionPicker(props: DesignVersionPickerProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const count = props.snapshots.length;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={gt`All ${{ count }} design versions`}
          />
        }
      >
        {gt`All ${{ count }}`}
        <ChevronDownIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" padding="compact" aria-label={gt`Design versions`}>
        <VersionList
          {...props}
          onView={(id) => {
            setOpen(false);
            props.onView(id);
          }}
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
}: DesignVersionPickerProps) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [buildsOnly, setBuildsOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const latestId = snapshots.at(-1)?.id;
  const hasBuilds = snapshots.some(({ id }) => buildStatus(id) !== null);
  const matches = searchVersions(snapshots, query, (snapshot) =>
    [snapshot.name, savedLabel(snapshot), buildStatus(snapshot.id)].filter(Boolean).join(" "),
  ).filter(({ id }) => !(hasBuilds && buildsOnly) || buildStatus(id) !== null);
  const shown = matches.filter(({ id }) => showArchived || !archived.has(id) || id === viewingId);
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
      {shown.length > 0 ? (
        <ul className="-mx-1 flex max-h-[min(20rem,45dvh)] flex-col overflow-y-auto overscroll-contain p-1">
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
                  className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-start text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=true]:bg-accent pointer-coarse:min-h-11"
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
                  {status ? <span className="cq-design-version-built">{status}</span> : null}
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
