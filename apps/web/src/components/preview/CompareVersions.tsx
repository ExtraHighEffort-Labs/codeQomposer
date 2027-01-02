import { placeComparedVersion } from "@t3tools/client-runtime/state/preview-toolbar";
import type { PreviewVersion } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowLeftRightIcon,
  ChevronDownIcon,
  MessageSquareIcon,
  MessageSquareTextIcon,
} from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { hasTurn, railChips, roveIndex } from "./CompareShell.logic";
import { placeWithoutAnchor, popoverOpen } from "./comparePopover";
import { designName } from "./designName";
import { useAnnounceComparison } from "./useAnnounceComparison";
import { useVersionNames } from "./versionNames";

const SIDES = ["before", "after"] as const;

/** What a control that jumps to a version's turn is called. */
export function useTurnLabel() {
  const gt = useGT();
  const names = useVersionNames();
  return (version: PreviewVersion) => {
    const design = version.source && designName(gt, version.source);
    if (design)
      return hasTurn(version)
        ? gt`Jump to turn for design ${{ name: design }}`
        : gt`Design ${{ name: design }}`;
    return names.designOf(version.runId) === null
      ? gt`Jump to turn for Version ${{ number: version.version }}`
      : gt`Jump to turn for ${{ version: names.name(version) }}`;
  };
}

/** Arrow keys walk the rows and the controls in them; Home and End go to the first and last row. */
function walkRows(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
  const rows = Array.from(event.currentTarget.querySelectorAll('[data-pcs="row"]'), (row) =>
    Array.from(row.querySelectorAll("button")),
  );
  const row = rows.findIndex((cells) => cells.some((cell) => cell === event.target));
  const cells = rows[row];
  if (!cells) return;
  const column = cells.findIndex((cell) => cell === event.target);
  const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
  const nextRow = roveIndex(event.key, row, rows.length, "vertical");
  const nextColumn = roveIndex(event.key, column, cells.length, "horizontal", rtl);
  const next =
    nextRow !== null
      ? rows[nextRow]?.[column]
      : nextColumn !== null
        ? cells[nextColumn]
        : undefined;
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/**
 * The compared pair, and a list that puts any version on either side or jumps to the turn that
 * saved it. A native popover opens above a modal dialog, which a portaled one would not.
 */
export function CompareVersions({
  versions,
  before,
  after,
  hasLive,
  title,
  address,
  tabIndex,
  onPair,
  onJump,
  onBackToChat,
}: {
  versions: readonly PreviewVersion[];
  before: PreviewVersion;
  after: PreviewVersion;
  hasLive: boolean;
  title: string;
  address: string;
  tabIndex: 0 | -1;
  onPair: (before: PreviewVersion, after: PreviewVersion) => void;
  onJump: (version: PreviewVersion) => void;
  onBackToChat: () => void;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const turnLabel = useTurnLabel();
  const announceComparison = useAnnounceComparison();
  const id = useId();
  const listId = `${id}versions`;
  const liveId = `${id}live`;
  const anchor = `--pcs-versions-${id.replace(/[^\w-]/g, "")}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const enterOnOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const [focusedCell, setFocusedCell] = useState<string | null>(null);
  const rows = railChips(versions, before.id, after.id, hasLive);
  const afterCell = `${after.id}:after`;
  const stop =
    focusedCell !== null && versions.some((version) => focusedCell.startsWith(`${version.id}:`))
      ? focusedCell
      : afterCell;
  const sides = { before: gt`Before`, after: gt`After` };

  const afterButton = () =>
    listRef.current?.querySelector<HTMLElement>(
      '[data-pcs="pick"][data-side="after"][aria-pressed="true"]',
    );
  const close = () => {
    if (popoverOpen(listRef.current)) listRef.current?.hidePopover();
    triggerRef.current?.focus({ preventScroll: true });
  };
  const pick = (side: (typeof SIDES)[number], version: PreviewVersion) => {
    const pair = { before, after };
    const next = placeComparedVersion(pair, side, version);
    if (next === pair) return;
    onPair(next.before, next.after);
    announceComparison(next.before, next.after);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-pcs="pair"
        data-rove="versions"
        tabIndex={tabIndex}
        popoverTarget={listId}
        aria-haspopup="dialog"
        aria-expanded={open}
        style={{ anchorName: anchor }}
        onClick={(event) => {
          // Enter and Space click with no pointer: those opens move focus into the list.
          enterOnOpen.current = event.detail === 0;
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
          }
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          if (open) {
            afterButton()?.focus();
            return;
          }
          enterOnOpen.current = true;
          listRef.current?.showPopover();
        }}
      >
        <span data-pcs="word">{gt`Compare`}</span> <span data-pcs="sr">{sides.before}</span>{" "}
        <b data-side="before">{names.tag(before)}</b>
        <ArrowLeftRightIcon aria-hidden /> <span data-pcs="sr">{sides.after}</span>{" "}
        <b data-side="after">{names.tag(after)}</b>
        <ChevronDownIcon aria-hidden data-pcs="chevron" />
      </button>
      <div
        ref={listRef}
        id={listId}
        popover="auto"
        role="dialog"
        aria-label={gt`Versions to compare`}
        data-pcs="menu"
        data-versions=""
        style={{ positionAnchor: anchor }}
        onToggle={(event) => {
          const opened = event.newState === "open";
          setOpen(opened);
          const list = listRef.current;
          const trigger = triggerRef.current;
          if (opened && list && trigger) placeWithoutAnchor(list, trigger);
          if (opened && enterOnOpen.current) afterButton()?.focus();
          else if (opened) afterButton()?.scrollIntoView({ block: "nearest" });
          enterOnOpen.current = false;
        }}
        onBlur={(event) => {
          const to = event.relatedTarget;
          if (to === null || to === triggerRef.current || event.currentTarget.contains(to)) return;
          event.currentTarget.hidePopover();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
      >
        {(title || address) && (
          <p data-pcs="where">
            {title && <bdi>{title}</bdi>}
            {address && <span dir="ltr">{address}</span>}
          </p>
        )}
        <div data-pcs="rows" onKeyDown={walkRows}>
          {rows.map(({ version, side, live }) => {
            const label = turnLabel(version);
            const jumps = hasTurn(version);
            const turnCell = `${version.id}:turn`;
            return (
              <div key={version.id} role="group" aria-label={names.name(version)} data-pcs="row">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-pcs="turn"
                        tabIndex={turnCell === stop ? 0 : -1}
                        aria-label={label}
                        aria-describedby={live ? liveId : undefined}
                        aria-disabled={jumps ? undefined : true}
                        onFocus={() => setFocusedCell(turnCell)}
                        onClick={() => {
                          if (jumps) onJump(version);
                        }}
                      />
                    }
                  >
                    <span>{names.name(version)}</span>
                    {live && <small id={liveId}>{gt`Live`}</small>}
                    {jumps && <MessageSquareTextIcon aria-hidden />}
                  </TooltipTrigger>
                  {/* The list is in the top layer, above anything drawn outside it. */}
                  <TooltipPopup portalContainer={listRef}>{label}</TooltipPopup>
                </Tooltip>
                {SIDES.map((value) => {
                  const cell = `${version.id}:${value}`;
                  return (
                    <button
                      key={value}
                      type="button"
                      data-pcs="pick"
                      data-side={value}
                      tabIndex={cell === stop ? 0 : -1}
                      aria-pressed={side === value}
                      onFocus={() => setFocusedCell(cell)}
                      onClick={() => pick(value, version)}
                    >
                      {sides[value]}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
        <button type="button" data-pcs="item" onClick={onBackToChat}>
          <MessageSquareIcon aria-hidden />
          <span>{gt`Back to chat`}</span>
        </button>
      </div>
    </>
  );
}
