import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ArrowLeftIcon, CircleAlertIcon, SearchIcon, XIcon } from "lucide-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { resolveEventKeys } from "@t3tools/shared/keybindings";
import type * as Atom from "effect/reactivity/Atom";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { createPortal, flushSync } from "react-dom";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { mcpFailuresByEnvironmentAtom } from "../../state/presentation";
import { FEATURE_OPTIONS } from "../features/featureOptions";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { SidebarContent, SidebarFooter } from "../ui/sidebar";
import { AlpineArt } from "./AlpineArt";
import { scrollToSettingsTarget } from "./settingsLayout";
import { useChangedSettingsPages } from "./SettingsPageDefaults";
import { SettingsResults } from "./SettingsResults";
import {
  orderSettingsResults,
  SETTINGS_RESULTS_ID,
  settingsResultId,
  shortcutResultCommand,
} from "./SettingsResults.logic";
import {
  activeSettingsNavEntry,
  countSettingsNavResults,
  isSettingsPageListed,
  revealSettingsSearchTarget,
  searchSettings,
  SETTINGS_NAV_GROUPS,
  SETTINGS_SECTION_LABELS,
  settingsItemFeature,
  settingsResultPage,
  settingsShownPage,
  settingsSubPages,
  type SettingsNavEntry,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import { SETTINGS_SECTION_ICONS } from "./settingsSectionIcons";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";
import { useAvailableSettingsSearchItems } from "./useAvailableSettingsSearchItems";
import { useSettingsFeatures } from "./useSettingsFeatures";
import { useSettingsSectionPrefetch } from "./useSettingsSectionPrefetch";
import { useHostUpdateReview } from "../updates/HostUpdate";
import "./SettingsSidebarNav.css";

const T3ConnectSidebarSignIn = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarSignIn,
  })),
);
const T3ConnectSidebarAvatar = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarAvatar,
  })),
);

type McpFailure = Atom.Type<typeof mcpFailuresByEnvironmentAtom>[number]["failures"][number];

interface SearchVisit {
  readonly source: string;
  readonly index: number;
  readonly query: string;
  readonly resultId: string;
  readonly scrollTop: number;
  readonly focusRow: boolean;
}

function resultsViewport() {
  return document
    .getElementById(SETTINGS_RESULTS_ID)
    ?.closest<HTMLElement>('[data-settings-page-scroll], [data-slot="scroll-area-viewport"]');
}

// The route turns the navigation into a sheet below this width; results then stay in the sheet.
const SHEET_QUERY = "(width < 620px)";

// Attached only to the highlighted row, so it runs whenever the highlight lands on one.
function scrollRowIntoView(row: HTMLElement | null) {
  if (!row) return;
  // Measuring here would synchronously lay out the entire incoming settings page.
  const observer = new IntersectionObserver(
    ([entry]) => {
      observer.disconnect();
      if (entry && entry.intersectionRatio < 1 && row.isConnected)
        row.scrollIntoView({ block: "nearest" });
    },
    { threshold: 1 },
  );
  observer.observe(row);
  return () => observer.disconnect();
}

function EntryIcon({ to }: { to: SettingsPath }) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return <Icon aria-hidden />;
}

function MatchCount({ count }: { count: number }) {
  const gt = useGT();
  return (
    <span data-settings-nav-count="">
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} match`,
            other: part`${{ count }} matches`,
          },
        )}`}
      </span>
    </span>
  );
}

function McpIssueEntry({
  failures,
  label,
  onOpen,
}: {
  failures: ReadonlyArray<McpFailure>;
  /** Named only when several machines have issues. */
  label: string | null;
  onOpen: () => void;
}) {
  const gt = useGT();
  const count = new Set(
    failures.map(({ definedBy, projectId, name }) => JSON.stringify([definedBy, projectId, name])),
  ).size;
  return (
    <li>
      <button type="button" data-settings-nav-entry="" data-settings-nav-issue="" onClick={onOpen}>
        <CircleAlertIcon aria-hidden />
        <span data-settings-nav-label="">
          {gt`${plural(
            { count },
            {
              one: part`${{ count }} MCP server needs attention`,
              other: part`${{ count }} MCP servers need attention`,
            },
          )}`}
          {label === null ? null : <span data-settings-nav-issue-machine="">{label}</span>}
        </span>
      </button>
    </li>
  );
}

/** On a narrow window the navigation is a sheet over the page, opened on its list or its search. */
export type SettingsNavSheet = "closed" | "list" | "search";

export function SettingsSidebarNav({
  id,
  pathname,
  head,
  sheet = "closed",
  onSheetChange,
  resultsHost,
  backHost,
}: {
  id?: string;
  pathname: string;
  head?: ReactNode;
  sheet?: SettingsNavSheet;
  onSheetChange?: (next: SettingsNavSheet) => void;
  /** Where results show in place of the page while searching on a wide window. */
  resultsHost?: HTMLDivElement | null;
  backHost?: HTMLDivElement | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navArea = workspaceAreaProps("settings-nav", 0);
  const hostUpdate = useHostUpdateReview();
  const navigate = useNavigate();
  const router = useRouter();
  const preloadSection = useSettingsSectionPrefetch();
  const activeEntry = useLocation({
    select: ({ hash, state }) =>
      activeSettingsNavEntry(pathname, hash.replace(/^#/, "") || state.settingsSectionTarget),
  });
  const shownPage = useLocation({
    select: ({ search }) => settingsShownPage(pathname, search.view),
  });
  const [visit, setVisit] = useState<SearchVisit | null>(null);
  const pendingRestore = useRef<SearchVisit | null>(null);
  const isNarrow = useMediaQuery(SHEET_QUERY);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const [scrollActiveResult, setScrollActiveResult] = useState(true);
  const mcpIssues = useAtomValue(mcpFailuresByEnvironmentAtom);
  const searchableItems = useAvailableSettingsSearchItems();
  const { features, canChange: canChangeFeature, save: saveFeatures } = useSettingsFeatures();
  const changedPages = useChangedSettingsPages();
  const changedNoteId = useId();
  const groupIdPrefix = useId();

  // In the order the results pane shows them, so the arrow keys move down the pane.
  const results = orderSettingsResults(searchSettings(query, searchableItems, m));
  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const resultsInPage = resultsHost != null && !isNarrow;
  const pageResultsHost = isSearching && resultsInPage ? (resultsHost ?? null) : null;
  const counts = pageResultsHost ? countSettingsNavResults(results) : null;
  const changedDestinations = new Set(
    [...changedPages].map((to) => activeSettingsNavEntry(to)?.to),
  );
  // Options cannot hold a button, so the sheet offers the best matches above its list.
  const offeredFeatures = [...new Set(results.map(settingsItemFeature))]
    .flatMap((feature) =>
      feature === null || features[feature] || !canChangeFeature(feature) ? [] : [feature],
    )
    .slice(0, 2);
  const maxResultIndex = Math.max(results.length - 1, 0);
  // Persist the clamp so a shrink-then-recover of results keeps the clamped highlight.
  if (activeResultIndex > maxResultIndex) {
    setScrollActiveResult(true);
    setActiveResultIndex(maxResultIndex);
  }
  const activeResult = isSearching ? results[activeResultIndex] : undefined;

  const restoreSearch = useStableCallback((saved: SearchVisit) => {
    const matches = orderSettingsResults(searchSettings(saved.query, searchableItems, m));
    pendingRestore.current = saved;
    setVisit(null);
    setQuery(saved.query);
    setScrollActiveResult(true);
    setActiveResultIndex(
      Math.max(
        0,
        matches.findIndex((item) => item.id === saved.resultId),
      ),
    );
    onSheetChange?.("search");
  });

  // Keep the query out of history and storage. Only Back to its exact entry restores it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore the transient search on browser or in-app Back
  useEffect(() => {
    if (!visit) return;
    return router.history.subscribe(({ action, location: next }) => {
      if (
        (action.type === "BACK" || action.type === "GO") &&
        (next.state.__TSR_key ?? next.href) === visit.source
      ) {
        restoreSearch(visit);
      }
    });
  }, [router, visit, restoreSearch]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus after the results portal or narrow sheet is visible
  useLayoutEffect(() => {
    const restore = pendingRestore.current;
    if (!restore || !isSearching || (isNarrow && sheet === "closed")) return;
    pendingRestore.current = null;
    const viewport = resultsViewport();
    if (viewport) viewport.scrollTop = restore.scrollTop;
    const row =
      restore.focusRow && resultsInPage && activeResult
        ? document.getElementById(settingsResultId(activeResult))?.querySelector("button")
        : null;
    (row ?? searchInputRef.current)?.focus({ preventScroll: true });
  }, [isSearching, isNarrow, sheet, resultsInPage, activeResult, searchInputRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the find and slash search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const eventKeys = resolveEventKeys(event);
      const isFindShortcut =
        eventKeys.has("f") && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      // Shift is allowed only when the layout types "/" with it (German Shift+7); Shift on
      // the physical Slash key types "?" or "," instead.
      const isSlashShortcut =
        eventKeys.has("/") &&
        (event.key === "/" || !event.shiftKey) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-context-menu="true"], [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }

      event.preventDefault();
      onSheetChange?.("search");
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onSheetChange, searchInputRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus into the sheet once it is displayed
  useEffect(() => {
    if (sheet === "search") searchInputRef.current?.focus();
    if (sheet === "list") {
      const current = listRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
      (current ?? searchInputRef.current)?.focus();
    }
  }, [sheet, searchInputRef]);

  const clearSearch = () => {
    setQuery("");
    setScrollActiveResult(true);
    setActiveResultIndex(0);
  };
  const clearSearchAndFocus = () => {
    clearSearch();
    searchInputRef.current?.focus();
  };

  // A section can only take focus once the sheet and the results stop covering its page.
  const uncoverPage = () =>
    flushSync(() => {
      clearSearch();
      onSheetChange?.("closed");
    });

  const handlePageClick = (to: SettingsPath) => {
    setVisit(null);
    uncoverPage();
    const options = { hash: "", replace: true, hashScrollIntoView: false };
    // Without `manage` the Archive address redirects to the conversation history.
    if (to === "/settings/archived") void navigate({ ...options, to, search: { manage: true } });
    else void navigate({ ...options, to });
  };

  const handleMcpIssueClick = (machine: EnvironmentId) => {
    setVisit(null);
    uncoverPage();
    void navigate({
      to: "/settings/tools",
      search: { machine },
      hash: "mcp-failures",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  const handleResultChoose = (item: SettingsSearchItem, showAll?: SettingsPath) => {
    const { location } = router.state;
    const currentHash = location.hash.replace(/^#/, "");
    const to = showAll ?? item.to;
    const targetId = showAll ? "" : (item.targetId ?? item.id);
    const editShortcut = !showAll && shortcutResultCommand(item) !== null;
    const sameTarget = !editShortcut && pathname === to && currentHash === targetId;
    setVisit({
      source: location.state.__TSR_key ?? location.href,
      index: location.state.__TSR_index,
      query,
      resultId: item.id,
      scrollTop: resultsViewport()?.scrollTop ?? 0,
      focusRow: resultsHost?.contains(document.activeElement) ?? false,
    });
    uncoverPage();
    revealSettingsSearchTarget(targetId);
    if (sameTarget && targetId && scrollToSettingsTarget(targetId)) return;
    const options = {
      hash: targetId,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true, settingsEditShortcut: editShortcut },
    };
    if (to === "/settings/archived") void navigate({ ...options, to, search: { manage: true } });
    else void navigate({ ...options, to });
  };

  const backToResults =
    visit && !isSearching ? (
      <Button
        size="sm"
        variant="ghost-muted"
        aria-label={gt`Back to search results`}
        onClick={() => {
          const steps = visit.index - router.state.location.state.__TSR_index;
          if (steps < 0) router.history.go(steps);
          else restoreSearch(visit);
        }}
      >
        <ArrowLeftIcon aria-hidden />
        <span className="truncate">{gt`Results`}</span>
      </Button>
    ) : null;

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && (query || event.repeat)) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = (activeResultIndex + 1) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) preloadSection(result.to);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = (activeResultIndex - 1 + results.length) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) preloadSection(result.to);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (activeResult) handleResultChoose(activeResult);
    }
  };

  const handleNavKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    if (isSearching) {
      event.preventDefault();
      event.stopPropagation();
      clearSearchAndFocus();
      return;
    }
    if (sheet === "closed") return;
    // Escape leaves the sheet first; the next one leaves Settings.
    event.preventDefault();
    event.stopPropagation();
    onSheetChange?.("closed");
  };

  const renderRow = (
    to: SettingsPath,
    { current, within, sub }: { current: boolean; within?: boolean; sub?: boolean },
  ) => {
    const count = counts?.get(to) ?? 0;
    const changed = sub ? changedPages.has(to) : changedDestinations.has(to);
    return (
      <button
        type="button"
        data-settings-section={to}
        data-settings-nav-entry=""
        data-settings-nav-sub={sub ? "" : undefined}
        data-within={within ? "" : undefined}
        data-match={count > 0 ? "" : undefined}
        aria-current={current ? "page" : undefined}
        aria-describedby={changed ? changedNoteId : undefined}
        onPointerEnter={() => preloadSection(to)}
        onFocus={() => preloadSection(to)}
        onClick={() => handlePageClick(to)}
      >
        {sub ? null : <EntryIcon to={to} />}
        <span data-settings-nav-label="">{m(SETTINGS_SECTION_LABELS[to])}</span>
        {count > 0 ? (
          <MatchCount count={count} />
        ) : to === "/settings/about" && hostUpdate.version ? (
          <span data-settings-nav-dot="update" role="img" aria-label={gt`Update available`} />
        ) : changed ? (
          <span aria-hidden data-settings-nav-dot="" />
        ) : null}
      </button>
    );
  };

  const renderEntry = (entry: SettingsNavEntry) => {
    const isActive = entry === activeEntry;
    const subPages = isActive
      ? settingsSubPages(entry, searchableItems, shownPage).filter((page) =>
          isSettingsPageListed(page, features, shownPage),
        )
      : [];
    const within = subPages.some((page) => page === shownPage);
    return (
      <li key={entry.to} ref={isActive && !within ? scrollRowIntoView : undefined}>
        {renderRow(entry.to, { current: isActive && !within, within })}
        {subPages.length > 0 ? (
          <ul>
            {subPages.map((page) => (
              <li key={page} ref={page === shownPage ? scrollRowIntoView : undefined}>
                {renderRow(page, { current: page === shownPage, sub: true })}
              </li>
            ))}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <nav
      {...navArea}
      id={id}
      aria-label={gt`Settings sections`}
      data-open={sheet === "closed" ? undefined : ""}
      data-settings-nav=""
      className="mh-set-nav"
      onKeyDown={handleNavKeyDown}
    >
      {sheet === "closed" && backToResults && !isNarrow ? (
        <div className="mh-set-nav-head drag-region">{backToResults}</div>
      ) : (
        head
      )}
      {isNarrow && sheet === "closed" && backHost && backToResults
        ? createPortal(backToResults, backHost)
        : null}
      <h2 data-settings-nav-title="">
        <T>Settings</T>
      </h2>
      <div data-settings-nav-search="">
        <SearchIcon aria-hidden />
        {/* Native search inputs clear on Escape even during IME composition. */}
        <input
          ref={searchInputRef}
          type="text"
          value={query}
          onChange={(event) => {
            setVisit(null);
            setQuery(event.currentTarget.value);
            setScrollActiveResult(true);
            setActiveResultIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
          placeholder={gt`Search settings`}
          aria-label={gt`Search settings`}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup={resultsInPage ? "grid" : "listbox"}
          aria-expanded={isSearching && hasResults}
          aria-controls={isSearching && hasResults ? SETTINGS_RESULTS_ID : undefined}
          aria-activedescendant={activeResult ? settingsResultId(activeResult) : undefined}
        />
        {isSearching ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={gt`Clear settings search`}
            onClick={clearSearchAndFocus}
          >
            <XIcon className="size-3" />
          </Button>
        ) : (
          <Kbd>/</Kbd>
        )}
      </div>
      <SidebarContent className="overflow-x-hidden">
        {isSearching && !pageResultsHost ? (
          <>
            {offeredFeatures.map((feature) => {
              const name = m(FEATURE_OPTIONS[feature].label);
              return (
                <div key={feature} data-settings-nav-feature="">
                  <span>{gt`${{ feature: name }} is off.`}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={gt`Enable ${{ feature: name }}`}
                    onClick={() => {
                      // This button leaves once the feature is on.
                      searchInputRef.current?.focus();
                      saveFeatures({ [feature]: true });
                    }}
                  >
                    {gt`Enable`}
                  </Button>
                </div>
              );
            })}
            {hasResults ? (
              <ul
                id={SETTINGS_RESULTS_ID}
                role="listbox"
                aria-label={gt`Settings search results`}
                data-settings-nav-results=""
              >
                {results.map((item, index) => (
                  <li
                    key={item.id}
                    role="presentation"
                    ref={
                      scrollActiveResult && index === activeResultIndex
                        ? scrollRowIntoView
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      id={settingsResultId(item)}
                      role="option"
                      aria-selected={index === activeResultIndex}
                      tabIndex={-1}
                      onMouseMove={() => {
                        setScrollActiveResult(false);
                        setActiveResultIndex(index);
                      }}
                      onPointerEnter={() => preloadSection(item.to)}
                      onClick={() => handleResultChoose(item)}
                    >
                      <EntryIcon to={settingsResultPage(item)} />
                      <span data-settings-nav-result-text="">
                        <span data-settings-nav-result-title="">{m(item.title)}</span>
                        <span data-settings-nav-result-page="">
                          {m(SETTINGS_SECTION_LABELS[settingsResultPage(item)])}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p role="status" data-settings-nav-empty="">
                <T>No settings found. Try a shorter word, such as “dark” or “model”.</T>
              </p>
            )}
          </>
        ) : (
          <div ref={listRef} data-settings-nav-list="" onKeyDown={handleSettingsSectionKeyDown}>
            {mcpIssues.length > 0 ? (
              <ul data-settings-nav-issues="" aria-label={gt`MCP servers that need attention`}>
                {mcpIssues.map(({ environmentId, label, failures }) => (
                  <McpIssueEntry
                    key={environmentId}
                    failures={failures}
                    label={mcpIssues.length > 1 ? label : null}
                    onOpen={() => handleMcpIssueClick(environmentId)}
                  />
                ))}
              </ul>
            ) : null}
            {SETTINGS_NAV_GROUPS.map((group, index) => (
              <div key={group.heading} data-settings-nav-group="">
                <h3 id={`${groupIdPrefix}-${index}`}>{m(group.heading)}</h3>
                {/* The heading stays outside the group it names so NVDA does not read the name twice. */}
                <div role="group" aria-labelledby={`${groupIdPrefix}-${index}`}>
                  <ul>
                    {group.entries
                      .filter((entry) => isSettingsPageListed(entry.to, features, shownPage))
                      .map(renderEntry)}
                  </ul>
                </div>
              </div>
            ))}
            <span id={changedNoteId} hidden>
              <T>Changed from defaults</T>
            </span>
          </div>
        )}
      </SidebarContent>
      {pageResultsHost
        ? createPortal(
            <SettingsResults
              query={query}
              results={results}
              activeIndex={activeResultIndex}
              onChoose={handleResultChoose}
              onActivate={(index) => {
                if (index === activeResultIndex) return;
                setActiveResultIndex(index);
                const result = results[index];
                if (result) preloadSection(result.to);
              }}
              onClear={clearSearchAndFocus}
            />,
            pageResultsHost,
          )
        : null}
      <div data-settings-nav-foot="">
        <div data-settings-nav-art="">
          <AlpineArt kind="fern" />
        </div>
        <SidebarFooter>
          <Suspense fallback={null}>
            <T3ConnectSidebarSignIn />
          </Suspense>
          <Suspense fallback={null}>
            <T3ConnectSidebarAvatar />
          </Suspense>
        </SidebarFooter>
      </div>
    </nav>
  );
}
