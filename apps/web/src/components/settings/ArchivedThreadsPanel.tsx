import { foldSearchText } from "@t3tools/shared/path";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { ContextMenuSource } from "@t3tools/contracts";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { settingsScopeEnvironmentLabels } from "./settingsScopeAxis";
import { SearchIcon, XIcon } from "lucide-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadSearchSubject } from "@t3tools/client-runtime/state/thread-search";
import {
  foldSearchQuery,
  projectSearchPathTerm,
  scoreThreadSearch,
} from "@t3tools/shared/paletteSearch";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useSettingsScope } from "./SettingsScopeContext";
import { useThreadActions } from "../../hooks/useThreadActions";
import { readLocalApi } from "../../localApi";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageContainer, SettingsSection, SettingsSearchTarget } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { ProjectFavicon } from "../ProjectFavicon";

import { msg, T, useGT, useMessages, plural, part, Var } from "gt-react";
import { type ReactNode, useRef, useState } from "react";
import { observeIntersection } from "~/lib/observeIntersection";
import { textDirection } from "~/textDirection";

const ARCHIVE_ACTIONS = [
  {
    action: "unarchive",
    label: msg({ context: "verb, brings an archived conversation back" })`Restore`,
    threadLabel: ({ title }: { title: string }) => msg`Restore ${{ title }}`,
    failureTitle: msg("Could not restore conversation"),
  },
  {
    action: "delete",
    label: msg({ context: "verb, deletes a thread" })`Delete`,
    threadLabel: ({ title }: { title: string }) => msg`Delete ${{ title }}`,
    failureTitle: msg("Could not delete conversation"),
  },
] as const;
type ArchiveAction = (typeof ARCHIVE_ACTIONS)[number]["action"];

const ARCHIVED_ROW_CHUNK_SIZE = 50;
const ESTIMATED_ARCHIVED_ROW_PX = 60;

// Thousands of archived conversations would mount at once, so each chunk of rows mounts only near
// the visible part of the settings scroller and otherwise keeps its last measured height.
function ArchivedThreadChunk(props: {
  readonly rowCount: number;
  readonly initiallyMounted: boolean;
  readonly renderRows: () => ReactNode;
}) {
  const { rowCount } = props;
  const [view, setView] = useState({
    near: props.initiallyMounted,
    rowHeight: ESTIMATED_ARCHIVED_ROW_PX,
  });
  return (
    <SettingsGroup
      ref={(node) => {
        if (!node) return;
        return observeIntersection(
          node,
          (entry) =>
            setView({
              near: entry.isIntersecting,
              rowHeight: entry.boundingClientRect.height / rowCount,
            }),
          { root: node.closest("[data-settings-page-scroll]"), rootMargin: "1200px 0px" },
        );
      }}
      style={view.near ? undefined : { height: view.rowHeight * rowCount }}
    >
      {view.near ? props.renderRows() : null}
    </SettingsGroup>
  );
}

export function ArchivedThreadsPanel() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { scope, groups: projectGroups, environments } = useSettingsScope();
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const pendingActionsRef = useRef(new Set<string>());
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const {
    snapshots: archivedSnapshots,
    error: archiveError,
    isLoading: isLoadingArchive,
    refresh: refreshArchivedThreads,
  } = useArchivedThreadSnapshots(scope.environmentIds);

  const { groups: archivedGroups, hasMultipleEnvironments } = (() => {
    const selectedProjectKeys =
      scope.kind === "project" || scope.kind === "checkout"
        ? new Set(scope.members.map((member) => `${member.environmentId}:${member.id}`))
        : null;
    const projectsByEnvironmentAndId = new Map(
      archivedSnapshots.flatMap(({ environmentId, snapshot }) =>
        snapshot.projects
          .filter(
            (project) =>
              selectedProjectKeys === null ||
              selectedProjectKeys.has(`${environmentId}:${project.id}`),
          )
          .map(
            (project) =>
              [
                `${environmentId}:${project.id}`,
                {
                  ...project,
                  environmentId,
                  searchPath: projectSearchPathTerm(project.workspaceRoot),
                },
              ] as const,
          ),
      ),
    );
    const environmentLabels = new Map(
      environments.map((environment) => {
        const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
        return [environment.environmentId, secondary ? `${primary} (${secondary})` : primary];
      }),
    );
    const threads = archivedSnapshots.flatMap(({ environmentId, snapshot }) =>
      snapshot.threads.flatMap((thread) => {
        const project = projectsByEnvironmentAndId.get(`${environmentId}:${thread.projectId}`);
        if (!project) return [];
        return [
          {
            ...presentThreadShell(environmentId, thread),
            environmentLabel: environmentLabels.get(environmentId) ?? environmentId,
            project,
          },
        ];
      }),
    );
    const hasMultipleEnvironments = new Set(threads.map((thread) => thread.environmentId)).size > 1;
    const logicalGroupsByProjectKey = new Map(
      projectGroups.flatMap((group) =>
        group.memberProjectRefs.map(
          (member) => [`${member.environmentId}:${member.projectId}`, group] as const,
        ),
      ),
    );

    const archivedProjects = Array.from(projectsByEnvironmentAndId.values());
    const groups = new Map<
      string,
      {
        readonly project: (typeof archivedProjects)[number];
        readonly title: string;
        readonly threads: Array<(typeof threads)[number]>;
      }
    >();
    for (const project of archivedProjects) {
      const projectThreads = threads.filter((thread) => thread.project === project);
      if (projectThreads.length > 0) {
        const physicalProjectKey = `${project.environmentId}:${project.id}` as const;
        const logicalGroup = hasMultipleEnvironments
          ? logicalGroupsByProjectKey.get(physicalProjectKey)
          : undefined;
        const groupKey = logicalGroup?.projectKey ?? physicalProjectKey;
        const group = groups.get(groupKey);
        if (group) {
          group.threads.push(...projectThreads);
        } else {
          groups.set(groupKey, {
            project,
            title: logicalGroup?.displayName ?? project.title,
            threads: projectThreads,
          });
        }
      }
    }
    const sortedGroups = [];
    for (const [key, group] of groups) {
      sortedGroups.push({
        ...group,
        key,
        threads: group.threads.toSorted((left, right) => {
          const leftKey = left.archivedAt ?? left.createdAt;
          const rightKey = right.archivedAt ?? right.createdAt;
          return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
        }),
      });
    }
    return { groups: sortedGroups, hasMultipleEnvironments };
  })();

  const filteredGroups = (() => {
    const query = foldSearchText(searchQuery.trim());
    const foldedQuery = foldSearchQuery(searchQuery);
    const matches = (text: string) => foldSearchText(text).includes(query);
    const filtered = [];
    let firstRow = 0;
    for (const group of archivedGroups) {
      let threads = group.threads;
      if (query && !matches(group.title)) {
        // As in rankSearchItems, only try typos without a strong match. Keep archive order.
        for (const typos of [false, true]) {
          let strong = false;
          threads = [];
          for (const thread of group.threads) {
            if (
              matches(thread.project.title) ||
              matches(thread.project.searchPath) ||
              (hasMultipleEnvironments && matches(thread.environmentLabel))
            ) {
              strong = true;
              threads.push(thread);
              continue;
            }
            if (!foldedQuery) continue;
            const match = scoreThreadSearch(
              foldedQuery,
              threadSearchSubject(
                thread,
                group.title,
                hasMultipleEnvironments ? thread.environmentLabel : undefined,
              ),
              0,
              { typos, picks: false },
            );
            if (match?.strong) strong = true;
            if (match) threads.push(thread);
          }
          if (strong || !foldedQuery) break;
        }
      }
      if (threads.length === 0) continue;
      filtered.push({ ...group, threads, firstRow });
      firstRow += threads.length;
    }
    return filtered;
  })();

  type ArchivedThread = (typeof archivedGroups)[number]["threads"][number];

  const clearSearch = () => {
    setSearchQuery("");
    searchInputRef.current?.focus();
  };

  const reportFailure = (result: AtomCommandResult<unknown, unknown> | null, title: string) => {
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`An error occurred.`,
      }),
    );
  };

  const handleThreadAction = async (action: ArchiveAction, thread: ArchivedThread) => {
    const target = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(target);
    // Context menus can outlive their render, so checks and cleanup use the live set.
    const pending = pendingActionsRef.current;
    if (pending.has(key)) return;
    pending.add(key);
    setPendingKeys(new Set(pending));
    const result = await settlePromise(async () => {
      const result = await (action === "unarchive"
        ? unarchiveThread(target)
        : confirmAndDeleteThread(target, thread.title));
      if (result._tag === "Success") refreshArchivedThreads();
      return result;
    }).finally(() => {
      pending.delete(key);
      setPendingKeys(new Set(pending));
    });
    reportFailure(
      result._tag === "Failure" ? result : result.value,
      m(ARCHIVE_ACTIONS.find((entry) => entry.action === action)!.failureTitle),
    );
  };

  const handleContextMenu = async (
    thread: ArchivedThread,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => {
    const pending = pendingActionsRef.current;
    if (pending.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)))) return;
    const result = await settlePromise(async () => {
      const clicked = await readLocalApi()?.contextMenu.show(
        ARCHIVE_ACTIONS.map(({ action, label }) => ({
          id: action,
          label: m(label),
          destructive: action === "delete",
        })),
        position,
        source,
      );
      if (clicked === "unarchive" || clicked === "delete")
        await handleThreadAction(clicked, thread);
    });
    reportFailure(result, gt`Could not change archived conversation`);
  };

  const renderRow = (thread: ArchivedThread) => {
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    return (
      <div
        key={`${thread.environmentId}:${thread.id}`}
        className="mh-set-item mh-set-general-wrap"
        onContextMenu={(event) => {
          event.preventDefault();
          void handleContextMenu(
            thread,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
      >
        <div className="mh-set-item-body">
          <h3 className="mh-set-item-title" dir={textDirection(thread.title)}>
            {thread.title}
          </h3>
          <p className="mh-set-item-note">
            <T>
              Archived{" "}
              <Var>
                <RelativeTime timestamp={thread.archivedAt ?? thread.createdAt} />
              </Var>
              , started{" "}
              <Var>
                <RelativeTime timestamp={thread.createdAt} />
              </Var>
            </T>
            {hasMultipleEnvironments ? (
              <> {gt`on ${{ environment: thread.environmentLabel }}`}</>
            ) : null}
          </p>
        </div>
        <div className="mh-set-item-end">
          {ARCHIVE_ACTIONS.map(({ action, label, threadLabel }) => (
            <Button
              key={action}
              size="sm"
              variant={action === "delete" ? "ghost-destructive" : "outline"}
              aria-label={m(threadLabel({ title: thread.title }))}
              disabled={pendingKeys.has(threadKey)}
              onClick={() => void handleThreadAction(action, thread)}
            >
              {m(label)}
            </Button>
          ))}
        </div>
      </div>
    );
  };

  const inProject = scope.kind === "project" || scope.kind === "checkout";
  return (
    <SettingsPageContainer>
      {archivedGroups.length === 0 ? (
        <SettingsSection
          id={isLoadingArchive ? undefined : searchableSetting("archive").id}
          title={searchableSetting("archive").title}
          hideTitle
        >
          {isLoadingArchive ? (
            <p role="status" className="mh-set-hint">
              <T>Loading archived conversations</T>
            </p>
          ) : archiveError ? (
            <div role="alert" className="mh-set-empty">
              <h3>
                <T>Could not load archived conversations</T>
              </h3>
              <p>{archiveError}</p>
              <Button size="sm" variant="outline" onClick={refreshArchivedThreads}>
                <T>Try again</T>
              </Button>
            </div>
          ) : (
            <div className="mh-set-empty">
              <h3>
                {inProject
                  ? gt`No archived conversations in this project`
                  : gt`No archived conversations`}
              </h3>
              <p>
                <T>
                  Archive a conversation in the sidebar and it is kept here until you restore or
                  delete it.
                </T>
              </p>
            </div>
          )}
        </SettingsSection>
      ) : null}
      {archivedGroups.length > 0 && archiveError ? (
        <div role="alert" className="mh-set-notice">
          <p>{gt`Some archived conversations could not be loaded. ${{ reason: archiveError }}`}</p>
          <Button size="sm" variant="outline" onClick={refreshArchivedThreads}>
            <T>Try again</T>
          </Button>
        </div>
      ) : null}
      {archivedGroups.length > 0 ? (
        <SettingsSearchTarget {...searchableSetting("archive")}>
          <InputGroup
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              const composing = event.nativeEvent.isComposing || event.keyCode === 229;
              if (composing) {
                event.stopPropagation();
                return;
              }
              if (searchQuery.length === 0 && !event.repeat) return;
              event.preventDefault();
              event.stopPropagation();
              clearSearch();
            }}
          >
            <InputGroupAddon>
              <SearchIcon aria-hidden className="size-3.5" />
            </InputGroupAddon>
            {/* Native search inputs clear on Escape even during IME composition. */}
            <InputGroupInput
              ref={searchInputRef}
              type="text"
              role="searchbox"
              enterKeyHint="search"
              spellCheck={false}
              autoComplete="off"
              aria-label={gt`Search archived conversations`}
              placeholder={gt`Search archived conversations`}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.currentTarget.value)}
            />
            {searchQuery.length > 0 ? (
              <InputGroupAddon align="inline-end">
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Clear search`}
                  onClick={clearSearch}
                >
                  <XIcon className="size-3" />
                </Button>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </SettingsSearchTarget>
      ) : null}
      {archivedGroups.length > 0 && filteredGroups.length === 0 ? (
        <div role="status" className="mh-set-empty">
          <h3>
            <T>No matching archived conversations</T>
          </h3>
          <p>
            <T>Try another title, project or machine.</T>
          </p>
        </div>
      ) : null}
      {filteredGroups.map(({ key, project, title, firstRow, threads: projectThreads }) => (
        <SettingsSection
          key={key}
          title={title}
          icon={<ProjectFavicon project={project} />}
          headerAction={
            <span className="mh-set-general-count">
              {gt`${plural(
                { count: projectThreads.length },
                {
                  one: part`${{ count: projectThreads.length }} conversation`,
                  other: part`${{ count: projectThreads.length }} conversations`,
                },
              )}`}
            </span>
          }
        >
          {Array.from(
            { length: Math.ceil(projectThreads.length / ARCHIVED_ROW_CHUNK_SIZE) },
            (_, chunkIndex) => {
              const start = chunkIndex * ARCHIVED_ROW_CHUNK_SIZE;
              const rows = projectThreads.slice(start, start + ARCHIVED_ROW_CHUNK_SIZE);
              return (
                <ArchivedThreadChunk
                  key={chunkIndex}
                  rowCount={rows.length}
                  initiallyMounted={firstRow + start < ARCHIVED_ROW_CHUNK_SIZE}
                  renderRows={() => rows.map(renderRow)}
                />
              );
            },
          )}
        </SettingsSection>
      ))}
    </SettingsPageContainer>
  );
}
