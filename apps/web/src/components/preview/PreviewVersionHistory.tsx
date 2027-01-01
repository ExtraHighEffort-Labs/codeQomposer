import {
  versionMatches,
  versionPage,
} from "@t3tools/client-runtime/state/preview-version-selectors";
import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { part, plural, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  HistoryIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { observeIntersection } from "~/lib/observeIntersection";
import { formatShortTimestamp } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  dayHeading,
  historyDays,
  initialFocusId,
  openDayKeys,
  RECENT_VERSIONS,
  revealDelta,
  shortCheckpoint,
  viewportLabel,
  type HistoryDay,
  type HistoryEntry,
} from "./PreviewVersionHistory.logic";
import { usePreviewVersionImage } from "./usePreviewVersions";
import type { EarlierRequests, RequestForVersion } from "./useVersionRequests";
import { useVersionNames } from "./versionNames";
import "./PreviewVersionHistory.css";

/** Opens a site's version history from the conversation header. */
export function PreviewVersionsButton({
  count,
  expanded,
  onClick,
}: {
  count: number;
  expanded: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-pvh="versions"
            data-count={count}
            aria-expanded={expanded}
            aria-label={gt`Versions (${{ count }})`}
            onClick={onClick}
          />
        }
      >
        <HistoryIcon aria-hidden />
        <span data-pvh="versions-label">{gt`Versions`}</span>
        <span data-pvh="versions-count">{count}</span>
      </TooltipTrigger>
      <TooltipPopup>{gt`Version history`}</TooltipPopup>
    </Tooltip>
  );
}

interface HistoryActions {
  readonly onView: (version: PreviewVersion) => void;
  readonly onJump: (version: PreviewVersion) => void;
  readonly onOpenSeparately: (version: PreviewVersion) => void;
  readonly onBackToLive: () => void;
}

export function PreviewVersionHistory({
  threadRef,
  versions,
  selectedId,
  liveId,
  machineLabel,
  promptFor,
  earlier,
  onClose,
  onBackToChat,
  onCompare,
  ...actions
}: HistoryActions & {
  threadRef: ScopedThreadRef;
  versions: readonly PreviewVersion[];
  selectedId: string | null;
  liveId: string | null;
  machineLabel: string;
  promptFor: RequestForVersion;
  /** Loads more of the chat, whose requests can't be searched until then. */
  earlier: EarlierRequests | null;
  onClose: () => void;
  onBackToChat: () => void;
  onCompare: () => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  const panelRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<HTMLButtonElement>(null);
  const [focusId] = useState(() => initialFocusId(versions, selectedId, liveId));
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // Folding a group of results lasts as long as the search that found them.
  const [folds, setFolds] = useState<Readonly<Record<string, boolean>>>({});
  const [resultFolds, setResultFolds] = useState<Readonly<Record<string, boolean>>>({});
  const searching = query.trim() !== "";
  const days = historyDays(versions, selectedId, liveId);
  const openDays = openDayKeys(days, [
    focusId,
    days.flatMap((day) => day.entries).find((entry) => entry.current)?.version.id ?? null,
  ]);
  const shownDays = searching
    ? days.flatMap((day) => {
        const entries = day.entries.filter(({ version }) =>
          versionMatches(version, promptFor(version)?.text ?? null, query),
        );
        return entries.length > 0 ? [{ ...day, entries }] : [];
      })
    : days;
  const found = shownDays.reduce((count, day) => count + day.entries.length, 0);
  const showRoutes = new Set(versions.map((version) => versionPage(version).path)).size > 1;
  const search = (next: string) => {
    setQuery(next);
    setResultFolds({});
  };
  const viewing = days.flatMap((day) => day.entries).find((entry) => entry.viewing)?.version;

  const focusOnOpen = useEffectEvent(() => {
    const panel = panelRef.current;
    if (!panel || panel.contains(document.activeElement)) return;
    const target = focusRef.current;
    (target ?? panel).focus({ preventScroll: true });
    const entry = target?.closest('[data-pvh="entry"]');
    const scroller = scrollRef.current;
    if (entry && scroller)
      scroller.scrollTop += revealDelta(
        entry.getBoundingClientRect(),
        scroller.getBoundingClientRect(),
      );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus into history as it opens; the parent puts it back on close
  useEffect(() => focusOnOpen(), []);

  const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const stops = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        '[data-pvh="search"] input, [data-pvh="day"], [data-pvh="group"][open] [data-pvh="view"]',
      ),
    );
    const index = stops.findIndex((stop) => stop === event.target);
    const inSearch = event.target === searchRef.current;
    if (index < 0 || (inSearch && event.key !== "ArrowDown")) return;
    const target =
      event.key === "ArrowDown"
        ? stops[index + 1]
        : event.key === "ArrowUp"
          ? stops[index - 1]
          : event.key === "Home"
            ? stops.find((stop) => stop !== searchRef.current)
            : event.key === "End"
              ? stops.at(-1)
              : undefined;
    if (!target) return;
    event.preventDefault();
    target.focus();
  };

  return (
    <section
      ref={panelRef}
      data-pvh="panel"
      aria-labelledby={headingId}
      tabIndex={-1}
      onKeyDown={(event) => {
        moveFocus(event);
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
          return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <header data-pvh="head">
        <HeaderAction label={gt`Back to chat`} onClick={onBackToChat}>
          <ArrowLeftIcon aria-hidden />
        </HeaderAction>
        <h2 id={headingId} data-pvh="heading">
          {gt`Version history`}
        </h2>
        {versions.length > 1 && (
          <HeaderAction label={gt`Compare changes`} onClick={onCompare}>
            <GitCompareArrowsIcon aria-hidden />
          </HeaderAction>
        )}
        <HeaderAction label={gt`Close version history`} shortcut="Escape" onClick={onClose}>
          <XIcon aria-hidden />
        </HeaderAction>
      </header>
      {(versions.length > RECENT_VERSIONS || searching) && (
        <div data-pvh="search" role="search">
          <Input
            ref={searchRef}
            type="search"
            value={query}
            aria-label={gt`Search versions by request, route or URL`}
            placeholder={gt`Search request, route or URL`}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => search(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing || query === "") return;
              event.preventDefault();
              search("");
            }}
          />
          <div data-pvh="results">
            <span role="status">
              {searching ? gt`${{ found }} of ${{ total: versions.length }} versions` : null}
            </span>
            {searching && (
              <Button
                size="compact"
                variant="ghost"
                onClick={() => {
                  search("");
                  searchRef.current?.focus();
                }}
              >
                {gt`Clear search`}
              </Button>
            )}
          </div>
        </div>
      )}
      <div ref={scrollRef} data-pvh="scroll">
        {shownDays.map((day) => (
          <HistoryDayGroup
            key={day.key}
            day={day}
            open={
              searching ? (resultFolds[day.key] ?? true) : (folds[day.key] ?? openDays.has(day.key))
            }
            onOpenChange={(open) =>
              (searching ? setResultFolds : setFolds)((current) => ({
                ...current,
                [day.key]: open,
              }))
            }
            showRoutes={showRoutes}
            nowMs={nowMs}
            threadRef={threadRef}
            machineLabel={machineLabel}
            timestampFormat={timestampFormat}
            viewingSnapshot={viewing !== undefined}
            focusId={focusId}
            focusRef={focusRef}
            promptFor={promptFor}
            {...actions}
          />
        ))}
        {searching &&
          earlier &&
          versions.some((version) => !version.source && promptFor(version) === null) && (
            <div data-pvh="earlier">
              <p role={earlier.failed ? "alert" : undefined}>
                {earlier.failed
                  ? gt`Earlier requests couldn’t be loaded.`
                  : gt`Some earlier requests aren’t loaded, so this search can’t read them yet.`}
              </p>
              <Button
                size="compact"
                variant="outline"
                aria-disabled={earlier.loading || undefined}
                onClick={earlier.loading ? undefined : earlier.load}
              >
                {earlier.loading ? gt`Loading earlier requests…` : gt`Load earlier requests`}
              </Button>
            </div>
          )}
        {/* Versions count up per site and the oldest go first, so a gap means some were removed. */}
        {!searching && versions[0] !== undefined && versions[0].version > versions.length && (
          <p data-pvh="removed">
            {gt`Older versions were removed to stay within the storage limit.`}
          </p>
        )}
      </div>
    </section>
  );
}

function HeaderAction({
  label,
  shortcut,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            aria-keyshortcuts={shortcut}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

interface EntryContext extends HistoryActions {
  readonly threadRef: ScopedThreadRef;
  readonly machineLabel: string;
  readonly timestampFormat: TimestampFormat;
  /** Preview shows one of these versions as a snapshot, so the live one offers the way back. */
  readonly viewingSnapshot: boolean;
  readonly focusId: string | null;
  readonly focusRef: Ref<HTMLButtonElement>;
  readonly promptFor: RequestForVersion;
  /** The site has more than one page, so each card says which it shows. */
  readonly showRoutes: boolean;
}

function HistoryDayGroup({
  day,
  open,
  onOpenChange,
  nowMs,
  ...context
}: EntryContext & {
  day: HistoryDay;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nowMs: number;
}) {
  const gt = useGT();
  const heading = dayHeading(new Date(day.at), nowMs);
  const name =
    heading.relative === "today"
      ? gt`Today`
      : heading.relative === "yesterday"
        ? gt`Yesterday`
        : heading.name;
  const count = day.entries.length;
  return (
    <details
      data-pvh="group"
      open={open}
      // Also fires when the browser unfolds a day for its own find in page.
      onToggle={(event) => {
        if (event.currentTarget.open !== open) onOpenChange(event.currentTarget.open);
      }}
    >
      <summary data-pvh="day">
        <h3>{heading.date === null ? <time dateTime={day.key}>{name}</time> : name}</h3>
        <span data-pvh="rule" aria-hidden />
        {heading.date !== null && <time dateTime={day.key}>{heading.date}</time>}
        <span>
          {gt`${plural(
            { count },
            { one: part`${{ count }} version`, other: part`${{ count }} versions` },
          )}`}
        </span>
        <ChevronDownIcon aria-hidden />
      </summary>
      <ol data-pvh="timeline">
        {day.entries.map((entry) => (
          <HistoryItem key={entry.version.id} entry={entry} {...context} />
        ))}
      </ol>
    </details>
  );
}

function HistoryItem({
  entry,
  threadRef,
  machineLabel,
  timestampFormat,
  viewingSnapshot,
  focusId,
  focusRef,
  promptFor,
  showRoutes,
  onView,
  onJump,
  onOpenSeparately,
  onBackToLive,
}: EntryContext & { entry: HistoryEntry }) {
  const gt = useGT();
  const titleId = useId();
  const names = useVersionNames();
  const { version, viewing, live, current } = entry;
  const named = names.special(version) ? names.name(version) : null;
  const number = version.version;
  const prompt = promptFor(version);
  const backToLive = live && viewingSnapshot;
  return (
    <li data-pvh="entry">
      <article
        data-pvh="card"
        data-current={current ? "" : undefined}
        data-viewing={viewing ? "" : undefined}
        aria-labelledby={titleId}
      >
        <div data-pvh="row">
          <VersionShot threadRef={threadRef} version={version} />
          <div data-pvh="body">
            <h4 data-pvh="title">
              <button
                ref={version.id === focusId ? focusRef : undefined}
                id={titleId}
                type="button"
                data-pvh="view"
                aria-label={named ?? gt`Version ${{ number }}`}
                aria-current={current ? "true" : undefined}
                onClick={() => onView(version)}
              >
                {named ?? gt`V${{ number }}`}
              </button>
              {viewing && <span data-pvh="chip">{gt`Viewing`}</span>}
              {live && (
                <span data-pvh="chip" data-tone="live">
                  {gt`Live`}
                </span>
              )}
              <time dateTime={version.createdAt}>
                {formatShortTimestamp(version.createdAt, timestampFormat)}
              </time>
            </h4>
            {showRoutes && (
              <span data-pvh="route" dir="ltr">
                {versionPage(version).path}
              </span>
            )}
            <span data-pvh="meta">{viewportLabel(version)}</span>
          </div>
        </div>
        <button
          type="button"
          data-pvh="jump"
          aria-label={
            named === null
              ? gt`Jump to turn for Version ${{ number }}`
              : gt`Jump to turn for ${{ version: named }}`
          }
          aria-describedby={prompt ? `${titleId}-request` : undefined}
          onClick={() => onJump(version)}
        >
          <CornerDownRightIcon aria-hidden />
          <span data-pvh="prompt" id={`${titleId}-request`} dir="auto">
            {prompt?.text ?? gt`Original request`}
          </span>
        </button>
        {current && (
          <details data-pvh="facts">
            <summary>{gt`Version details`}</summary>
            <dl>
              <dt>{gt`Branch`}</dt>
              <dd>{version.branch ?? gt`No branch`}</dd>
              <dt>{gt`Machine`}</dt>
              <dd>{machineLabel}</dd>
              <dt>{gt`Checkpoint`}</dt>
              <dd>{version.checkpoint ? shortCheckpoint(version.checkpoint) : gt`Not saved`}</dd>
              {prompt?.at && (
                <>
                  <dt>{gt`You asked`}</dt>
                  <dd>
                    <time dateTime={prompt.at}>
                      {formatShortTimestamp(prompt.at, timestampFormat)}
                    </time>
                  </dd>
                </>
              )}
            </dl>
            <p>{gt`Viewing a saved version leaves your files unchanged.`}</p>
            <Button size="compact" variant="outline" onClick={() => onOpenSeparately(version)}>
              <ExternalLinkIcon aria-hidden />
              {gt`Open separately`}
            </Button>
          </details>
        )}
        {backToLive && (
          <Button size="compact" variant="outline" onClick={onBackToLive}>
            <Undo2Icon aria-hidden />
            {gt`Back to live preview`}
          </Button>
        )}
      </article>
    </li>
  );
}

function VersionShot({
  threadRef,
  version,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const errorId = useId();
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  const image = usePreviewVersionImage(threadRef, near ? version.id : null);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const src = image.src !== null && image.src !== brokenSrc ? image.src : null;
  const failed = src === null && (image.error !== null || image.src !== null);
  const problem = image.error ?? gt`This screenshot couldn’t be shown.`;
  return (
    <span
      data-pvh="shot"
      // Load images as cards near the viewport and release offscreen readers so the LRU cache bounds memory.
      ref={(node) => {
        if (!node || typeof IntersectionObserver === "undefined") return;
        return observeIntersection(node, (observed) => setNear(observed.isIntersecting), {
          root: node.closest('[data-pvh="scroll"]'),
          rootMargin: "240px 0px",
        });
      }}
    >
      {src !== null ? (
        <img
          src={src}
          alt=""
          decoding="async"
          draggable={false}
          onError={() => setBrokenSrc(src)}
        />
      ) : failed ? (
        <span data-pvh="shot-failed">
          <span id={errorId} hidden>
            {problem}
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-pvh="retry"
                  aria-label={
                    names.special(version)
                      ? gt`Retry ${{ version: names.name(version) }} screenshot`
                      : gt`Retry Version ${{ number: version.version }} screenshot`
                  }
                  aria-describedby={errorId}
                  onClick={() => {
                    setBrokenSrc(null);
                    image.retry();
                  }}
                />
              }
            >
              {gt`Retry`}
            </TooltipTrigger>
            <TooltipPopup>{problem}</TooltipPopup>
          </Tooltip>
        </span>
      ) : null}
    </span>
  );
}
