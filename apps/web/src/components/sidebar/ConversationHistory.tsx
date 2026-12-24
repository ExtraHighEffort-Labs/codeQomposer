import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { groupProjectIdsByEnvironment } from "@t3tools/client-runtime/state/thread-search";
import { AuthOrchestrationOperateScope, THREAD_SEARCH_QUERY_MAX_LENGTH } from "@t3tools/contracts";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowDownWideNarrowIcon,
  ArrowUpNarrowWideIcon,
  ChevronDownIcon,
  FolderIcon,
  SearchIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  useAnyEnvironmentHiding,
  useDelegatedUnderParent,
  useQuietThreadShells,
} from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import { useThreadSearch } from "../../state/queries";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { formatShortTimestamp } from "../../timestampFormat";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { useSnoozeWakeClock } from "../Sidebar.logic";
import { findForMessageMatch, openThreadFindOnQuery } from "../chat/threadFindStore";
import { openWorkTarget } from "../project/openWorkTarget";
import { toastManager } from "../ui/toast";
import { archivedConversationRows } from "./ConversationArchive.logic";
import {
  historyPage,
  historyRows,
  historyScope,
  loadedSettledCount,
  type HistoryFilter,
  type HistoryRow,
} from "./ConversationHistory.logic";
import { groupPostcard } from "./Postcard.logic";
import { PostcardArt, postcardBackground } from "./PostcardArt";
import { ProjectSymbol } from "./ProjectSymbol";
import { ListProblems, useListStatus } from "./SidebarAttentionBlock";
import { useResultsDrawer } from "./useResultsDrawer";
import "./ConversationHistory.css";

const PAGE_SIZE = 40;
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

type HistoryProps = {
  filter: HistoryFilter;
  project: string | null;
  onFilter: (filter: HistoryFilter, project: string | null) => void;
};

type Visit = {
  entry: string;
  query: string;
  limit: number;
  oldest: boolean;
  showSettled: boolean;
  key: string;
  scroll: number;
};

// Keep search text off the URL and disk. A fresh visit has its own router entry.
const visits = new WeakMap<AnyRouter, Visit>();
function entryKey(router: AnyRouter) {
  return router.history.location.state.__TSR_key ?? router.history.location.href;
}

function HistoryStamp({
  group,
  projectKey,
}: {
  group: SidebarProjectSnapshot | undefined;
  projectKey: string;
}) {
  if (group?.projectIcon || group?.faviconPath) return <ProjectSymbol project={group} size={36} />;
  const artwork = group && groupPostcard(group);
  return (
    <span
      aria-hidden="true"
      data-cq-history-stamp=""
      data-postcard={postcardBackground(artwork, group?.projectKey ?? projectKey)}
    >
      {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
    </span>
  );
}

function HistoryStatus({ row }: { row: HistoryRow }) {
  const gt = useGT();
  const draft = useThreadHasUnsentDraft(row.ref);
  const labels = {
    waiting: gt`Needs you`,
    working: gt`Working`,
    failed: gt`Failed`,
    snoozed: gt`Snoozed`,
    settled: gt`Settled`,
    archived: gt`Archived`,
    ready: draft ? gt`Draft` : null,
  };
  return labels[row.status] && <span data-history-status={row.status}>{labels[row.status]}</span>;
}

function Recovery({
  row,
  pending,
  onRecover,
}: {
  row: HistoryRow;
  pending: string | null;
  onRecover: () => void;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(row.ref.environmentId, AuthOrchestrationOperateScope);
  if (!canOperate) return <span data-cq-history-readonly="">{gt`Read only`}</span>;
  const action =
    row.status === "archived" ? gt`Restore` : row.status === "snoozed" ? gt`Wake` : gt`Reopen`;
  return (
    <button
      type="button"
      data-cq-history-recover=""
      onClick={onRecover}
      data-history-row={row.status === "archived" ? row.key : undefined}
      disabled={pending !== null}
      aria-label={gt`${{ action }} ${{ title: row.title || gt`Untitled thread` }}`}
    >
      {pending === row.key ? gt`Working` : action}
    </button>
  );
}

export function ConversationHistory({ filter, project, onFilter }: HistoryProps) {
  const gt = useGT();
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [visit] = useState(() => {
    const saved = visits.get(router);
    return saved?.entry === entryKey(router) ? saved : null;
  });
  const [query, setQuery] = useState(visit?.query ?? "");
  const [limit, setLimit] = useState(visit?.limit ?? PAGE_SIZE);
  const [oldest, setOldest] = useState(visit?.oldest ?? false);
  const [showSettled, setShowSettled] = useState(visit?.showSettled ?? false);
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const restore = useRef(visit);
  const nextRow = useRef<number | null>(null);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const groups = useSidebarProjectGroups();
  const hosts = new Map(useEnvironmentIdentities().map((env) => [env.environmentId, env.label]));
  const { members, scopes, selected } = historyScope(groups, project, [...hosts.keys()]);
  const ids = scopes.map((scope) => scope.environmentId);
  const connected = useConnectedEnvironmentIds().filter((id) => ids.includes(id));
  const { checking, problems } = useListStatus(ids);
  const projects = new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map((ref) => [scopedProjectKey(ref), group] as const),
    ),
  );
  const names = new Map([...projects].map(([key, group]) => [key, group.displayName]));
  const threads = filterVisibleThreadListThreads(useQuietThreadShells(), {
    scopedProjectKeys: members,
    delegatedUnderParent: useDelegatedUnderParent(),
  });
  const minute = useNowMinute();
  const now = new Date(Math.max(Date.parse(minute + ":00Z"), useSnoozeWakeClock(threads)));
  const archive = useArchivedThreadSnapshots(filter === "archived" ? ids : []);
  const search = useThreadSearch(connected, filter === "archived" ? "" : query, {
    individualMessages: true,
    environmentLabels: Object.fromEntries(hosts),
    ...(selected
      ? { projectIdsByEnvironment: groupProjectIdsByEnvironment(selected.memberProjectRefs) }
      : {}),
  });
  const searching = query.trim() !== "";
  const paged = !searching && (filter === "settled" || (filter === "all" && showSettled));
  // The server pages newest first, so Oldest first needs every page.
  const shelf = useOlderSettledShelf({
    scopes,
    expanded: paged,
    visibleCount: oldest ? Number.POSITIVE_INFINITY : limit,
  });
  const listed = paged
    ? threads.filter((thread) => thread.settledOverride !== "settled" || shelf.isListed(thread))
    : [];
  useOlderSettledShelfGrowth(
    shelf,
    filter === "settled" ? listed.filter((thread) => thread.settledOverride === "settled") : listed,
  );
  const unloaded = paged && (shelf.unloadedCount(threads) > 0 || listed.length < threads.length);
  const rowsFor = (shownFilter: Exclude<HistoryFilter, "archived">) =>
    historyRows({
      threads,
      hosts,
      projects: names,
      filter: shownFilter,
      query,
      matches: search.matches,
      now: now.toISOString(),
      isListed: shelf.isListed,
      showSettled,
    });
  const rows: HistoryRow[] =
    filter === "archived"
      ? archivedConversationRows({
          snapshots: archive.snapshots,
          scopedProjectKeys: members,
          projectNames: names,
          environments: hosts,
          query,
        }).map(({ key, ref, thread, name, environment, date }) => ({
          key,
          ref,
          title: thread.title,
          projectKey: scopedProjectKey({
            environmentId: ref.environmentId,
            projectId: thread.projectId,
          }),
          project: name,
          host: environment,
          timestamp: new Date(date.epochMilliseconds).toISOString(),
          snippet: thread.latestVisibleMessage?.text ?? thread.branch ?? "",
          status: "archived",
        }))
      : rowsFor(filter);
  const hidingTags = useAnyEnvironmentHiding();
  const unloadedSettled = searching ? 0 : shelf.unloadedCount(threads);
  // What the button under All brings in; null while a tag filter may hide rows not loaded yet.
  const settledCount =
    filter !== "all"
      ? 0
      : searching
        ? rowsFor("settled").length
        : hidingTags && unloadedSettled > 0
          ? null
          : loadedSettledCount(threads, now.toISOString()) + unloadedSettled;
  const drawer = useResultsDrawer(searching ? rows.map((row) => row.key) : null);
  const days = historyPage(rows, limit, oldest);
  const today = new Date(now).setHours(0, 0, 0, 0);
  const yesterday = new Date(today).setDate(now.getDate() - 1);
  const loading = checking || search.isPending || archive.isLoading || shelf.loading;
  const { unarchiveThread, unsnoozeThread, unsettleThread } = useThreadActions();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Back can mount before the searched or paged row arrives. Restore focus only once it is present.
  useLayoutEffect(() => {
    const pane = root.current;
    if (!pane || (!restore.current && nextRow.current === null)) return;
    const buttons = pane.querySelectorAll<HTMLButtonElement>("[data-history-row]");
    if (restore.current) {
      const saved = restore.current;
      const target = Array.from(buttons).find((item) => item.dataset.historyRow === saved.key);
      pane.scrollTop = saved.scroll;
      if (
        !target &&
        (loading ||
          (unloaded && (oldest || rows.length < limit) && !shelf.failed) ||
          (rows.length < limit &&
            search.matches.some(
              (match) => match.environmentId + ":" + match.threadId === saved.key,
            )))
      )
        return;
      restore.current = null;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    } else if (nextRow.current !== null) {
      const target = buttons.item(nextRow.current);
      if (!target && (loading || (unloaded && rows.length < limit && !shelf.failed))) return;
      nextRow.current = null;
      target?.focus();
    }
  });

  function resetPage() {
    restore.current = null;
    nextRow.current = null;
    setLimit(PAGE_SIZE);
    if (root.current) root.current.scrollTop = 0;
  }
  function open(row: HistoryRow) {
    visits.set(router, {
      entry: entryKey(router),
      query,
      oldest,
      showSettled,
      limit,
      key: row.key,
      scroll: root.current?.scrollTop ?? 0,
    });
    useThreadSelectionStore.getState().clearSelection();
    const { environmentId, threadId: id } = row.ref;
    void openWorkTarget({ environmentId, id }, (ref) =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      }),
    ).catch(() => toastManager.add({ type: "error", title: gt`Could not open conversation` }));
    if (row.match)
      openThreadFindOnQuery(row.key, findForMessageMatch(row.match, row.match.query ?? query));
  }

  async function recover(row: HistoryRow) {
    if (busy.current) return;
    if (!readEnvironmentScope(row.ref.environmentId, AuthOrchestrationOperateScope)) {
      toastManager.add({ type: "error", title: gt`This connection cannot change threads.` });
      return;
    }
    const entry = entryKey(router);
    busy.current = true;
    setPending(row.key);
    const command =
      row.status === "archived"
        ? unarchiveThread
        : row.status === "snoozed"
          ? unsnoozeThread
          : unsettleThread;
    const outcome = await settlePromise(async () => command(row.ref)).finally(() => {
      busy.current = false;
      setPending(null);
    });
    const result = outcome._tag === "Failure" ? outcome : outcome.value;
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        toastManager.add({ type: "error", title: gt`Could not restore conversation` });
    } else if (root.current && entryKey(router) === entry && input.current?.value === query) {
      if (row.status === "archived") open(row);
      else input.current?.focus({ preventScroll: true });
    }
  }

  const filters: [HistoryFilter, string][] = [
    ["all", gt`All`],
    ["settled", gt`Settled`],
    ["snoozed", gt`Snoozed`],
    ["archived", gt`Archived`],
  ];
  const settledHeldBack = settledCount !== 0 && !showSettled;
  const empty = searching
    ? settledHeldBack
      ? gt`Only settled conversations match.`
      : gt`No results found.`
    : settledHeldBack
      ? gt`All conversations are settled`
      : filter === "archived"
        ? gt`No archived conversations`
        : filter === "settled"
          ? gt`No settled conversations`
          : filter === "snoozed"
            ? gt`No snoozed conversations`
            : gt`No conversations yet`;
  const SortIcon = oldest ? ArrowUpNarrowWideIcon : ArrowDownWideNarrowIcon;
  return (
    <div data-cq-history="" ref={root}>
      <div data-cq-history-body="">
        <div data-cq-history-fields="">
          <label>
            <SearchIcon aria-hidden size={17} />
            <input
              ref={input}
              type="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-label={gt`Search conversations`}
              placeholder={gt`Search conversations…`}
              value={query}
              maxLength={THREAD_SEARCH_QUERY_MAX_LENGTH}
              onChange={(event) => {
                resetPage();
                setQuery(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" || event.key === "ArrowDown") {
                  event.preventDefault();
                  const first =
                    root.current?.querySelector<HTMLButtonElement>("[data-history-row]");
                  if (event.key === "Enter" && filter !== "archived") first?.click();
                  else first?.focus();
                }
              }}
            />
          </label>
          <label>
            <FolderIcon aria-hidden size={16} />
            <select
              aria-label={gt`Filter by project`}
              value={project ?? ""}
              onChange={(event) => {
                resetPage();
                onFilter(filter, event.currentTarget.value || null);
              }}
            >
              <option value="">{gt`All projects`}</option>
              {project && !selected && <option value={project}>{gt`Project unavailable`}</option>}
              {groups.map((group) => (
                <option key={group.projectKey} value={group.projectKey}>
                  {[
                    group.displayName,
                    ...new Set(
                      group.memberProjectRefs.map(
                        (ref) => hosts.get(ref.environmentId) ?? ref.environmentId,
                      ),
                    ),
                  ].join(" · ")}
                </option>
              ))}
            </select>
            <ChevronDownIcon aria-hidden size={14} />
          </label>
        </div>
        <div data-cq-history-filters="" role="group" aria-label={gt`Conversation filters`}>
          {filters.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => {
                if (filter !== id) {
                  resetPage();
                  onFilter(id, project);
                }
              }}
            >
              {label}
            </button>
          ))}
          {filter === "archived" && (
            <button
              type="button"
              onClick={() =>
                void router.navigate({
                  to: "/settings/archived",
                  search: { manage: true, ...(project ? { project } : {}) },
                })
              }
            >
              {gt`Manage archive`}
            </button>
          )}
          <button
            type="button"
            data-cq-history-order=""
            onClick={() => {
              resetPage();
              setOldest(!oldest);
            }}
          >
            <SortIcon size={15} aria-hidden />
            <span>{oldest ? gt`Oldest first` : gt`Newest first`}</span>
          </button>
        </div>
        <div data-results-drawer={drawer}>
          <div data-cq-history-notice="" role="status">
            <ListProblems problems={problems} />
            {search.sources
              .filter((source) => source.status !== "ready")
              .map(({ environmentId, status }) => (
                <p key={environmentId}>
                  {status === "waiting"
                    ? gt`Searching ${{ host: hosts.get(environmentId) ?? environmentId }}…`
                    : gt`Could not search ${{ host: hosts.get(environmentId) ?? environmentId }}`}
                  {status === "failed" && (
                    <button type="button" onClick={() => search.retry(environmentId)}>
                      {gt`Try again`}
                    </button>
                  )}
                </p>
              ))}
            {archive.error && (
              <p>
                {gt`Could not load archived conversations`}
                <button type="button" onClick={archive.refresh}>
                  {gt`Try again`}
                </button>
              </p>
            )}
            {shelf.failed && (
              <p>
                {gt`Could not load older conversations`}
                <button type="button" onClick={shelf.retry}>
                  {gt`Try again`}
                </button>
              </p>
            )}
            {loading && !search.sources.some((source) => source.status === "waiting")
              ? gt`Loading…`
              : !rows.length &&
                  !loading &&
                  !archive.error &&
                  !search.failed &&
                  !shelf.failed &&
                  !problems.length
                ? project && !selected
                  ? gt`Project unavailable`
                  : empty
                : null}
          </div>
          {settledCount !== 0 && (
            <button
              type="button"
              data-cq-history-settled=""
              onClick={() => setShowSettled(!showSettled)}
            >
              {showSettled
                ? gt`Hide settled`
                : settledCount === null
                  ? gt`Show settled`
                  : gt`Show ${{ count: settledCount }} settled`}
            </button>
          )}
          {[...days].map(([day, entries]) => (
            <section key={day}>
              <h2>
                {day === today
                  ? gt`Today`
                  : day === yesterday
                    ? gt`Yesterday`
                    : dateLabel.format(day)}
              </h2>
              <ul>
                {entries.map((row) => {
                  const group = projects.get(row.projectKey);
                  const title = row.title || gt`Untitled thread`;
                  const archived = row.status === "archived";
                  const detail = (
                    <>
                      <HistoryStamp group={group} projectKey={row.projectKey} />
                      <span data-cq-history-copy="">
                        <span data-cq-history-heading="">
                          <strong>{title}</strong>
                          <span data-cq-history-location="">
                            <span>{row.project ?? gt`No project`}</span>
                            <span>{row.host}</span>
                          </span>
                        </span>
                        <span data-cq-history-snippet="">{row.snippet}</span>
                      </span>
                      <HistoryStatus row={row} />
                      <time dateTime={row.timestamp}>
                        {formatShortTimestamp(row.timestamp, timestampFormat)}
                      </time>
                    </>
                  );
                  return (
                    <li key={row.key}>
                      {archived ? (
                        <div data-cq-history-item="">{detail}</div>
                      ) : (
                        <button
                          data-cq-history-item=""
                          type="button"
                          data-history-row={row.key}
                          onClick={() => open(row)}
                        >
                          {detail}
                        </button>
                      )}
                      {(archived || row.status === "settled" || row.status === "snoozed") && (
                        <Recovery row={row} pending={pending} onRecover={() => void recover(row)} />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {(rows.length > limit || unloaded) && (
            <button
              type="button"
              data-cq-history-more=""
              disabled={shelf.loading || shelf.failed}
              onClick={() => {
                nextRow.current = Math.min(rows.length, limit);
                setLimit(limit + PAGE_SIZE);
              }}
            >
              <ChevronDownIcon aria-hidden size={15} />
              {gt`Show more`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
