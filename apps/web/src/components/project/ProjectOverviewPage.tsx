import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isNetworkPath } from "@t3tools/shared/path";
import { searchWords } from "@t3tools/shared/searchRanking";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, plural, part as gtPart, n } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisVerticalIcon,
  FileDiffIcon,
  FolderCogIcon,
  FolderIcon,
  GaugeIcon,
  GitBranchIcon,
  HistoryIcon,
  MonitorIcon,
  RefreshCwIcon,
  InboxIcon,
  LayoutGridIcon,
  ListFilterIcon,
  MessagesSquareIcon,
  SearchIcon,
  SquareTerminalIcon,
  XIcon,
} from "lucide-react";
import { useWorkspaceNavigation } from "~/components/sidebar/useWorkspaceNavigation";
import { APP_BASE_NAME } from "../../branding";
import { cn, normalizeSearchText } from "../../lib/utils";
import { useFeatures } from "../../state/features";
import { projectFolderMetadata } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { Panorama } from "../Panorama";
import { groupPostcard } from "../sidebar/Postcard.logic";
import { PostcardRequest } from "../sidebar/PostcardRequest";
import { ProjectSummit } from "./ProjectSummit";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";

import {
  isPickableProjectMember,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";

import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import {
  getSidebarProjectSettingsKey,
  projectKeyToPath,
  resolveSidebarProjectScopeKey,
} from "../../sidebarProjectGrouping";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import type { AttentionItem } from "../../state/attention";
import {
  useAnyEnvironmentHiding,
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useOlderSettledShelf } from "../../state/olderSettledShelf";
import { allReachableShellsLiveAtom } from "../../state/shell";
import {
  buildProjectOverview,
  type OverviewEntry,
  type ProjectOverview,
} from "../../state/projectOverview";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useUiStateStore } from "../../uiStateStore";
import { AgentChip, type AgentRole } from "../chat/AgentChip";
import { PlanStateGlyph, type PlanState } from "../chat/PlanStateGlyph";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { useInboxReminders } from "../sidebar/InboxReminders";
import { ProjectSymbol } from "../sidebar/ProjectSymbol";
import { historyScope } from "../sidebar/ConversationHistory.logic";
import { useResultsDrawer } from "../sidebar/useResultsDrawer";
import {
  ListProblems,
  pendingDecisions,
  useAttentionItems,
  useItemText,
  useListStatus,
} from "../sidebar/SidebarAttentionBlock";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SidebarInset } from "../ui/sidebar";
import { useAgentNames, type AgentName } from "../usage/agentNames";
import { openUsageDialog } from "../usage/usageDialogState";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { openWorkTarget } from "./openWorkTarget";
import { ProjectQuickActions } from "./ProjectOverviewPage.quickActions";
import { usePreviewAvailable } from "../../browser/previewRuntime";
import { useDiffPanelStore } from "../../diffPanelStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import {
  projectCheckouts,
  projectHostName,
  type ProjectCheckout,
} from "./ProjectOverviewPage.logic";
import { StudioFocusButton, StudioRoomPane, StudioViewSwitch } from "../studio/StudioRoomPane";
import { useStudioView, type StudioView } from "../studio/studioView";
import { ProjectSite } from "./ProjectSite";
import { ProjectTools, projectToolSection, type ProjectToolSection } from "./ProjectTools";

declare module "@tanstack/react-router" {
  interface HistoryState {
    projectOverview?: {
      projectKey: string;
      checkout: string;
      /** The role whose chat led back here, so the Room returns to its desk. */
      desk?: string;
    };
  }
}

/** Conversations listed before "Show all". */
const CONVERSATIONS_SHOWN = 6;

const isSettled = (thread: EnvironmentThreadShell) => thread.settledOverride === "settled";

/** Settled conversations this client does not hold, which only History lists. */
type OlderSettled = { count: number; hidingTags: boolean; open: () => void };

export function ProjectOverviewPage({ projectKey }: { projectKey: string }) {
  const gt = useGT();
  const navigate = useNavigate();
  const openNewThread = useNewThreadHandler();
  // The sidebar's own groups, so a folder's overview is that folder: grouped workspaces, No
  // project and conversations kept under a project's older id all resolve alike.
  const groups = useSidebarProjectGroups();
  const projects = useProjects();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  // A project missing before every reachable server has listed its projects (or settled offline)
  // may still arrive.
  const projectsListed = useAtomValue(allReachableShellsLiveAtom);
  const groupKey = resolveSidebarProjectScopeKey({
    groups,
    key: projectKey,
    settings: groupingSettings,
    canClearMissingScope: projectsListed,
  });
  const group = groups.find((candidate) => candidate.projectKey === groupKey) ?? null;
  const threads = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const minute = useNowMinute();
  const now = Date.parse(`${minute}:00Z`);
  const members = new Set(
    group?.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`) ?? [],
  );
  const environmentIds = [...new Set(group?.memberProjectRefs.map((ref) => ref.environmentId))];
  const { checking, problems } = useListStatus(environmentIds);
  const olderCount = useOlderSettledShelf({
    scopes: historyScope(groups, group?.projectKey ?? projectKey, environmentIds).scopes,
    expanded: false,
    visibleCount: 0,
  }).unloadedCount(threads);
  const hidingTags = useAnyEnvironmentHiding();
  const overview = buildProjectOverview({
    threads,
    members,
    delegatedUnderParent,
    now,
    lastVisitedAt: (thread) =>
      resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      ),
  });
  const navigateToThread = (ref: ScopedThreadRef) =>
    navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  const open = (thread: EnvironmentThreadShell) => void openWorkTarget(thread, navigateToThread);
  const navigateWorkspace = useWorkspaceNavigation();
  const go = (destination: string, ref?: ScopedThreadRef) =>
    navigateWorkspace(destination, ref, group?.projectKey ?? projectKey);
  const reminders = useInboxReminders();
  const pending = pendingDecisions(overview.needsYou, reminders.until);
  const elsewhere = useAttentionItems(threads).filter(
    (item) => !members.has(`${item.thread.environmentId}:${item.thread.projectId}`),
  );
  const waitingElsewhere = pendingDecisions(elsewhere, reminders.until).count;
  const search = useRef<HTMLInputElement>(null);
  const identities = useEnvironmentIdentities();
  const connected = useConnectedEnvironmentIds();
  const host = (member: SidebarProjectGroupMember) => projectHostName(member, identities);
  const remembered = useLocation({ select: (location) => location.state.projectOverview });
  const linkedSection = useLocation({ select: (location) => projectToolSection(location.hash) });
  const selection = remembered?.projectKey === projectKey ? remembered.checkout : undefined;
  const { choices, selected, memberOf } = projectCheckouts(
    group?.memberProjects ?? [],
    projects,
    overview.conversations,
    selection,
  );
  const member = selected?.member;
  const environmentId = member?.environmentId ?? null;
  const { workflows, roles, studioRoom } = useFeatures(member?.environmentId);
  // A saved link to a page whose feature is off shows the overview instead of an empty page.
  const section = workflows || linkedSection === "agent-setup" ? linkedSection : undefined;
  const online = environmentId !== null && connected.includes(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canReadTerminal = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canPreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const supportsPreview = usePreviewAvailable(environmentId);
  const [studioView, setStudioView] = useStudioView(group?.projectKey ?? projectKey);
  const [leftRoom, setLeftRoom] = useState<string | null>(null);
  const readsDenied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationReadScope);
  const filesDenied = useEnvironmentScopeDenied(environmentId, AuthFilesystemReadScope);
  const [openedRoom, setOpenedRoom] = useState<string | null>(null);
  const roomKey = member ? JSON.stringify([member.environmentId, member.id]) : null;
  const roomLive = online && canRead && canReadFiles;
  // A dropped connection only pauses an open Room, so its place and draft are there afterwards.
  // A host never reached here, or one that took access away, shows no Room.
  const room =
    roles &&
    studioRoom &&
    member &&
    (roomLive || (openedRoom === roomKey && !readsDenied && !filesDenied)) &&
    isPickableProjectMember(member)
      ? member
      : null;
  const nextOpenedRoom = room ? roomKey : null;
  if (openedRoom !== nextOpenedRoom) setOpenedRoom(nextOpenedRoom);
  // A link to one of the overview's sections opens that section.
  const inRoom = room !== null && studioView === "room" && !linkedSection;
  const cwd = selected?.worktreePath ?? member?.workspaceRoot;
  const status = useEnvironmentQuery(
    !section && online && canRead && cwd
      ? vcsEnvironment.status({ environmentId, input: { cwd } })
      : null,
  );
  const checkFolder =
    !section &&
    online &&
    canRead &&
    canReadFiles &&
    !!cwd &&
    cwd.length <= 512 &&
    !isNetworkPath(cwd);
  const folder = useEnvironmentQuery(
    checkFolder ? projectFolderMetadata({ environmentId, input: { paths: [cwd] } }) : null,
  );
  const folderUnavailable = folder.isSuccess && folder.data?.entries[0]?.kind !== "directory";
  const git = status.error || folder.error || folderUnavailable ? null : status.data;
  const refreshStatus = useAtomCommand(vcsEnvironment.refreshStatus);
  const refreshCheckout = () => {
    if (!online || !canRead || !cwd) return;
    if (checkFolder) folder.refresh();
    if (status.error) status.refresh();
    void refreshStatus({ environmentId, input: { cwd, localOnly: true } });
  };
  const latest = selected?.threads[0];
  const latestRef = latest && online ? scopeThreadRef(latest.environmentId, latest.id) : undefined;
  const worktrees = choices.filter((choice) => choice.worktreePath !== null);
  const [page, setPage] = useState<{ key: string; view: "overview" | "threads" | "worktrees" }>({
    key: projectKey,
    view: "overview",
  });
  const view = section ?? (page.key === projectKey ? page.view : "overview");
  const openView = (hash: ProjectToolSection | undefined, choice?: ProjectCheckout) => {
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: projectKeyToPath(projectKey) },
      hash: hash ?? "",
      replace: !!choice,
      resetScroll: false,
      state: (old) => {
        const checkout = choice?.key ?? selection ?? selected?.key;
        return checkout ? { ...old, projectOverview: { projectKey, checkout } } : old;
      },
    });
  };
  const setView = (view: typeof page.view) => {
    setPage({ key: projectKey, view });
    if (room) setStudioView("overview");
    if (linkedSection) openView(undefined);
  };
  const chooseStudioView = (next: StudioView) => {
    setStudioView(next);
    if (next === "overview") setLeftRoom(projectKey);
    else if (linkedSection) openView(undefined);
  };
  const choose = (choice: ProjectCheckout) => {
    if (!section) setPage({ key: projectKey, view: "overview" });
    openView(linkedSection, choice);
  };
  const locationOf = (thread: EnvironmentThreadShell) => {
    const owner = memberOf(thread);
    if (!owner) return thread.environmentId;
    if (choices.length <= 1) return null;
    return [host(owner), thread.worktreePath ?? owner.workspaceRoot].join(" · ");
  };
  const settingsKey = group
    ? getSidebarProjectSettingsKey(
        group,
        groupingSettings,
        projects,
        member && scopeProjectRef(member.environmentId, member.id),
      )
    : projectKey;
  const settings = () =>
    group &&
    void navigate({
      to: "/settings/projects",
      search: {
        project: settingsKey,
        machine: member?.environmentId,
        checkout: member?.physicalProjectKey,
      },
    });
  const connections = () =>
    void navigate({ to: "/settings/connections", search: { machine: member?.environmentId } });
  const conversations = (view: "history" | "needs-you") =>
    void navigate({
      to: "/runs",
      search: { view, ...(view === "history" && group ? { project: group.projectKey } : {}) },
    });
  const olderSettled: OlderSettled = {
    count: olderCount,
    hidingTags,
    open: () =>
      void navigate({
        to: "/runs",
        search: {
          view: "history",
          filter: "settled",
          ...(group ? { project: group.projectKey } : {}),
        },
      }),
  };
  const changes = (scope: "branch" | "unstaged") => {
    if (!latestRef || !canReadFiles) return;
    useDiffPanelStore.getState().selectGitScope(latestRef, scope);
    go("changes", latestRef);
  };
  const openFiles = () => {
    if (!latestRef || !canReadFiles) return;
    useRightPanelStore.getState().open(latestRef, "files");
    void navigateToThread(latestRef);
  };
  const start = () => {
    if (!selected || !member || !online || !canOperate || !isPickableProjectMember(member)) return;
    void openNewThread(scopeProjectRef(member.environmentId, member.id), {
      ...(choices.length > 1 ? { fresh: true } : {}),
      ...(selected.worktreePath
        ? {
            worktreePath: selected.worktreePath,
            branch: git?.refName ?? latest?.branch ?? null,
            envMode: "worktree",
          }
        : {}),
    });
  };
  const busy = new Set([...pending.items, ...overview.working].map((item) => item.thread));
  const recent = overview.conversations.filter((thread) => !busy.has(thread));
  const showActivity =
    pending.count > 0 || overview.working.length > 0 || overview.results.length > 0;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="cq-overview flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="cq-overview-bar">
          <button
            type="button"
            className="cq-draft-brand"
            onClick={() => void navigate({ to: "/" })}
          >
            {APP_BASE_NAME}
          </button>
          <WorkspaceBreadcrumb ariaLabel={gt`Project overview`} className="cq-overview-crumbs">
            {group ? (
              <>
                <WorkspaceBreadcrumbItem className="min-w-0 shrink">
                  <Tooltip>
                    <TooltipTrigger
                      render={<button type="button" className="cq-overview-project" />}
                      onClick={settings}
                    >
                      <ProjectSymbol project={group} size={20} />
                      <WorkspaceBreadcrumbText>{group.displayName}</WorkspaceBreadcrumbText>
                      <ChevronDownIcon aria-hidden />
                    </TooltipTrigger>
                    <TooltipPopup side="bottom">{gt`Project defaults`}</TooltipPopup>
                  </Tooltip>
                </WorkspaceBreadcrumbItem>
                <WorkspaceBreadcrumbSeparator />
              </>
            ) : null}
            <WorkspaceBreadcrumbItem current className="min-w-0">
              <WorkspaceBreadcrumbText>{gt`Project overview`}</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {group && (
            <div className="cq-overview-tools" data-studio={room ? "" : undefined}>
              {inRoom && <StudioFocusButton />}
              {room && (
                <StudioViewSwitch view={inRoom ? "room" : "overview"} onChange={chooseStudioView} />
              )}
              <ProjectUsage members={group.memberProjects} project={group.displayName} />
              <button
                type="button"
                className="cq-overview-explore"
                aria-label={gt`Explore workspace`}
                onClick={() => go("explore", latestRef)}
              >
                <LayoutGridIcon aria-hidden />
                <span data-label="long" aria-hidden>
                  {gt`Explore workspace`}
                </span>
                <span data-label="short" aria-hidden>
                  {gt`Explore`}
                </span>
              </button>
              {room && (
                <ProjectMoreMenu
                  project={group.displayName}
                  members={group.memberProjects}
                  onExplore={() => go("explore", latestRef)}
                />
              )}
            </div>
          )}
        </WorkspacePageHeader>
        {inRoom ? (
          <StudioRoomPane
            key={roomKey}
            paused={!roomLive}
            onConnections={connections}
            environmentId={room.environmentId}
            projectId={room.id}
            projectTitle={group?.displayName ?? room.title}
            branch={git?.refName ?? undefined}
            host={host(room)}
            onNewChat={canOperate ? start : undefined}
            restoreDesk={
              remembered?.projectKey === projectKey && leftRoom !== projectKey
                ? remembered.desk
                : undefined
            }
          />
        ) : (
          <main
            className="mh-project min-h-0 flex-1 overflow-y-auto"
            aria-label={gt`Project overview`}
          >
            {group === null && !projectsListed ? (
              <div className="mh-page mh-project-missing" role="status">
                <h1>{gt`Opening this project…`}</h1>
              </div>
            ) : group === null ? (
              <div className="mh-page mh-project-missing">
                <ProjectSummit project={projectKey} />
                <h1>{gt`This project is not available`}</h1>
                <p>
                  {groups.length === 0
                    ? gt`Its server has not listed its projects yet, or the project was removed.`
                    : gt`It may have been removed, or regrouped under another name.`}
                </p>
                <Button variant="outline" size="sm" onClick={connections}>
                  {gt`Connections`}
                </Button>
                <Button variant="outline" size="sm" onClick={() => conversations("history")}>
                  {gt`Go to conversations`}
                </Button>
              </div>
            ) : (
              <div className="mh-page" key={group.projectKey}>
                <Panorama picture={{ projectKey: group.projectKey, artwork: groupPostcard(group) }}>
                  <div data-panorama-kicker="">
                    <FolderIcon aria-hidden />
                    {gt`Project overview`}
                  </div>
                  <div className="cq-project-title">
                    <h1 dir="auto">{group.displayName}</h1>
                    <button type="button" aria-label={gt`Project settings`} onClick={settings}>
                      <FolderCogIcon aria-hidden />
                    </button>
                  </div>
                  <div data-panorama-meta="">
                    {choices.length > 1 || !member ? (
                      <Menu>
                        <MenuTrigger
                          render={
                            <button type="button" aria-label={gt`Choose machine and checkout`} />
                          }
                        >
                          <MonitorIcon aria-hidden />
                          {member ? host(member) : gt`Choose machine and checkout`}
                          <ChevronDownIcon aria-hidden />
                        </MenuTrigger>
                        <MenuPopup align="start">
                          <MenuRadioGroup
                            value={selected?.key ?? ""}
                            onValueChange={(key) => {
                              const choice = choices.find((item) => item.key === key);
                              if (choice) choose(choice);
                            }}
                          >
                            {choices.map((choice) => (
                              <MenuRadioItem key={choice.key} value={choice.key} closeOnClick>
                                <span className="cq-checkout-option">
                                  <strong>{host(choice.member)}</strong>
                                  {!connected.includes(choice.member.environmentId) && (
                                    <> · {gt`Unavailable`}</>
                                  )}
                                  {!isPickableProjectMember(choice.member) && (
                                    <> · {gt`Archived`}</>
                                  )}
                                  <small>
                                    {choice.worktreePath ?? choice.member.workspaceRoot}
                                  </small>
                                </span>
                                <MenuRadioItemIndicator />
                              </MenuRadioItem>
                            ))}
                          </MenuRadioGroup>
                        </MenuPopup>
                      </Menu>
                    ) : (
                      <button type="button" onClick={connections}>
                        <MonitorIcon aria-hidden />
                        {host(member)}
                        <ArrowUpRightIcon aria-hidden />
                      </button>
                    )}
                    {cwd && (
                      <Tooltip>
                        <TooltipTrigger
                          render={<button type="button" />}
                          onClick={latestRef && canReadFiles ? openFiles : settings}
                        >
                          <FolderIcon aria-hidden />
                          <span dir="auto">{cwd}</span>
                          <ArrowUpRightIcon aria-hidden />
                        </TooltipTrigger>
                        <TooltipPopup>
                          {latestRef && canReadFiles ? gt`Files` : gt`Project settings`}
                        </TooltipPopup>
                      </Tooltip>
                    )}
                  </div>
                </Panorama>
                {(problems.length > 0 || checking || !online) && (
                  <div
                    className="mh-project-status"
                    role="status"
                    data-stale={problems.length > 0 || undefined}
                  >
                    {problems.length > 0 ? (
                      <ListProblems problems={problems} />
                    ) : checking ? (
                      gt`Connecting…`
                    ) : member ? (
                      gt`${{ server: host(member) }} is unavailable.`
                    ) : selection ? (
                      gt`This checkout is no longer available.`
                    ) : section ? (
                      gt`Choose a machine and checkout to open this section.`
                    ) : (
                      gt`Choose a checkout to use its tools. Conversations from all machines are shown below.`
                    )}
                    <button type="button" onClick={connections}>
                      {gt`Connections`} <ArrowUpRightIcon aria-hidden />
                    </button>
                  </div>
                )}
                {member && online && (
                  <ProjectQuickActions
                    environmentId={member.environmentId}
                    projectId={member.id}
                    showTeam={isPickableProjectMember(member) && canRead && canReadFiles}
                    onNewChat={isPickableProjectMember(member) && canOperate ? start : undefined}
                  />
                )}
                {!section && member && online && (
                  <div data-workspace-status="">
                    {!canRead ? (
                      <span>{gt`Project status is restricted.`}</span>
                    ) : folderUnavailable ? (
                      <span role="status">
                        {gt`This folder is missing or inaccessible. Restore access and refresh status.`}
                      </span>
                    ) : status.error || folder.error ? (
                      <span role="status">{gt`Couldn’t read changes in this folder.`}</span>
                    ) : git?.isRepo ? (
                      <>
                        <button
                          type="button"
                          disabled={!latestRef || !canReadFiles}
                          onClick={() => changes("branch")}
                        >
                          <GitBranchIcon aria-hidden />
                          <span>{git.refName ?? gt`Detached checkout`}</span>
                        </button>
                        <button
                          type="button"
                          disabled={!latestRef || !canReadFiles}
                          onClick={() => changes("unstaged")}
                        >
                          <FileDiffIcon aria-hidden />
                          {git.workingTree.files.length
                            ? gt`${plural(
                                { count: git.workingTree.files.length },
                                {
                                  one: gtPart`${n} changed file`,
                                  other: gtPart`${n} changed files`,
                                },
                              )}`
                            : git.hasWorkingTreeChanges
                              ? gt`Local changes`
                              : gt`No local changes`}
                          {git.workingTree.files.length > 0 && (
                            <>
                              <b>+{git.workingTree.insertions}</b>
                              <i>−{git.workingTree.deletions}</i>
                            </>
                          )}
                        </button>
                      </>
                    ) : (
                      <span>
                        {!git || (checkFolder && !folder.isSuccess)
                          ? gt`Checking changes…`
                          : checkFolder
                            ? gt`This folder isn’t a Git repository.`
                            : gt`No Git repository detected.`}
                      </span>
                    )}
                    {canRead && (
                      <button
                        type="button"
                        aria-label={gt`Refresh status`}
                        onClick={refreshCheckout}
                      >
                        <RefreshCwIcon aria-hidden />
                      </button>
                    )}
                    {latestRef && canReadFiles && git?.isRepo && (
                      <button
                        type="button"
                        data-review-changes=""
                        onClick={() => changes("unstaged")}
                      >
                        {gt`Review changes`} <ArrowUpRightIcon aria-hidden />
                      </button>
                    )}
                    {git?.isRepo && (!latestRef || !canReadFiles) && (
                      <span>
                        {!canReadFiles
                          ? gt`File access is restricted.`
                          : gt`Start a conversation in this checkout to review changes.`}
                      </span>
                    )}
                  </div>
                )}
                <div data-project-switcher="" role="group" aria-label={gt`Project views`}>
                  <div
                    className={cn(
                      "@max-[42rem]/project:grid! @max-[42rem]/project:w-full",
                      workflows
                        ? "@max-[42rem]/project:grid-cols-3 @max-[22rem]/project:grid-cols-2"
                        : "@max-[42rem]/project:grid-cols-2",
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={view === "overview"}
                      onClick={() => setView("overview")}
                    >
                      {gt`Overview`}
                    </button>
                    <button
                      type="button"
                      aria-pressed={view === "threads"}
                      onClick={() => setView("threads")}
                    >
                      {gt`Threads`}{" "}
                      {!(hidingTags && olderCount > 0) && (
                        <span>{overview.conversations.length + olderCount}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-pressed={view === "worktrees"}
                      onClick={() => setView("worktrees")}
                    >
                      {gt`Worktrees`} <span>{worktrees.length}</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={view === "agent-setup"}
                      onClick={() => openView("agent-setup")}
                    >
                      {gt`Agent Setup`}
                    </button>
                    {workflows && (
                      <>
                        <button
                          type="button"
                          aria-pressed={view === "production"}
                          onClick={() => openView("production")}
                        >
                          {gt`Production`}
                        </button>
                        <button
                          type="button"
                          aria-pressed={view === "releases"}
                          onClick={() => openView("releases")}
                        >
                          {gt`Releases`}
                        </button>
                      </>
                    )}
                  </div>
                  <Tooltip>
                    <TooltipTrigger
                      render={<button type="button" />}
                      onClick={() => conversations("history")}
                    >
                      <HistoryIcon aria-hidden />
                      <span className="@min-[42rem]/project:@max-[54rem]/project:sr-only">
                        {gt`Conversation history`}
                      </span>
                    </TooltipTrigger>
                    <TooltipPopup>{gt`Conversation history`}</TooltipPopup>
                  </Tooltip>
                </div>
                <div className="cq-project-columns" data-split={view === "overview" || undefined}>
                  {section ? (
                    member && online ? (
                      <ProjectTools
                        key={JSON.stringify([member.physicalProjectKey, member.id])}
                        section={section}
                        project={member}
                        settingsKey={settingsKey}
                        worktree={!!selected?.worktreePath}
                        canRead={canRead}
                        canReadFiles={canReadFiles}
                      />
                    ) : null
                  ) : view === "threads" ? (
                    <ConversationList
                      key={projectKey}
                      search={search}
                      overview={overview}
                      now={now}
                      onOpen={open}
                      locationOf={locationOf}
                      olderSettled={olderSettled}
                    />
                  ) : view === "worktrees" ? (
                    <section data-project-trees="">
                      <h2>{gt`Worktrees in this project`}</h2>
                      {worktrees.length ? (
                        worktrees.map((choice) => {
                          const thread = choice.threads[0];
                          if (!thread) return null;
                          return (
                            <div key={choice.key}>
                              <button type="button" onClick={() => choose(choice)}>
                                <GitBranchIcon aria-hidden />
                                <span>
                                  {thread.branch ?? gt`Detached checkout`}
                                  <small>
                                    {host(choice.member)} · {choice.worktreePath}
                                  </small>
                                </span>
                                <ChevronRightIcon aria-hidden />
                              </button>
                              <button type="button" onClick={() => open(thread)}>
                                <MessagesSquareIcon aria-hidden />
                                <span>{thread.title}</span>
                                <ArrowUpRightIcon aria-hidden />
                              </button>
                            </div>
                          );
                        })
                      ) : (
                        <p>
                          {gt`No conversations use a separate worktree yet. Start a new conversation and choose New worktree to work in a separate folder.`}
                        </p>
                      )}
                    </section>
                  ) : (
                    <>
                      <div className="cq-project-work">
                        {pending.count > 0 && (
                          <NeedsYouLane
                            items={pending.items}
                            count={pending.count}
                            locationOf={locationOf}
                            onOpen={(item) => open(item.thread)}
                            action={
                              <button
                                type="button"
                                className="mh-lane-action"
                                onClick={() => conversations("needs-you")}
                              >
                                {gt`View all`}
                                <ArrowUpRightIcon aria-hidden />
                              </button>
                            }
                          />
                        )}
                        {overview.working.length > 0 && (
                          <WorkLane
                            title={gt`Working now`}
                            entries={overview.working}
                            locationOf={locationOf}
                            now={now}
                            empty={gt`Nothing is running. Start a conversation to get going.`}
                            onOpen={(entry) => open(entry.thread)}
                            action={null}
                          />
                        )}
                        {showActivity ? (
                          <RecentChats
                            key={projectKey}
                            overview={overview}
                            threads={recent}
                            locationOf={locationOf}
                            now={now}
                            onOpen={open}
                            onAll={() => setView("threads")}
                            olderSettled={olderSettled}
                          />
                        ) : (
                          <ConversationList
                            key={projectKey}
                            search={search}
                            overview={overview}
                            now={now}
                            onOpen={open}
                            locationOf={locationOf}
                            olderSettled={olderSettled}
                          />
                        )}
                        {waitingElsewhere > 0 && (
                          <InboxRow
                            count={waitingElsewhere}
                            onOpen={() => conversations("needs-you")}
                          />
                        )}
                      </div>
                      <div className="cq-project-side">
                        {selected &&
                        online &&
                        canRead &&
                        canPreview &&
                        supportsPreview &&
                        latestRef ? (
                          <ProjectSite
                            threads={selected.threads}
                            latestRef={latestRef}
                            onOpen={navigateToThread}
                            onNew={() => go("preview", latestRef)}
                          />
                        ) : (
                          <section data-project-site="">
                            <h2>{gt`Preview`}</h2>
                            <p>
                              {!member
                                ? gt`Choose a machine and checkout to see its preview.`
                                : !online
                                  ? gt`Reconnect to see this machine’s preview.`
                                  : !canPreview || !canRead
                                    ? gt`Preview access is restricted.`
                                    : !supportsPreview
                                      ? gt`Preview is unavailable on this machine.`
                                      : gt`Start a conversation in this checkout to open Preview.`}
                            </p>
                          </section>
                        )}
                        <div data-project-actions="">
                          {latestRef && canReadFiles && (
                            <button type="button" onClick={openFiles}>
                              <FolderIcon aria-hidden />
                              {gt`Files`}
                            </button>
                          )}
                          {latestRef && (canReadTerminal || canOperateTerminal) && (
                            <button type="button" onClick={() => go("terminal", latestRef)}>
                              <SquareTerminalIcon aria-hidden />
                              {gt`Terminal`}
                            </button>
                          )}
                          {member && online && (
                            <button
                              type="button"
                              onClick={() =>
                                void navigate({
                                  to: "/pull-requests",
                                  search: {
                                    ...readPullRequestListPreferences(),
                                    projectId: member.id,
                                    environmentId: member.environmentId,
                                  },
                                })
                              }
                            >
                              <PullRequestGlyph.pullRequest aria-hidden />
                              {gt`Pull requests`}
                            </button>
                          )}
                          <button type="button" onClick={connections}>
                            <MonitorIcon aria-hidden />
                            {gt`Connections`}
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </main>
        )}
      </div>
    </SidebarInset>
  );
}

/**
 * Usage opens on demand, one report per server: a project on two machines has two records that
 * are never added together.
 */
function ProjectUsage({
  project,
  members,
}: {
  project: string;
  members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const gt = useGT();
  const title = gt`Usage and timing`;
  if (!members.length) return null;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={<MenuTrigger render={<button type="button" aria-label={title} />} />}
        >
          <GaugeIcon aria-hidden />
          <span>{title}</span>
          <ChevronDownIcon aria-hidden />
        </TooltipTrigger>
        <TooltipPopup side="bottom">{title}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <ProjectUsageItems project={project} members={members} />
      </MenuPopup>
    </Menu>
  );
}

function ProjectUsageItems({
  project,
  members,
}: {
  project: string;
  members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const gt = useGT();
  return (
    <>
      {members.map((member) => {
        const server = members.length > 1 ? member.environmentLabel || member.environmentId : null;
        return (
          <MenuGroup key={`${member.environmentId}:${member.id}`}>
            {server && <MenuGroupLabel>{gt`Usage on ${{ server }}`}</MenuGroupLabel>}
            <MenuItem
              onClick={() =>
                openUsageDialog({
                  environmentId: member.environmentId,
                  scope: { kind: "project", projectId: member.id },
                  title: server ? gt`${{ project }} on ${{ server }}` : project,
                })
              }
            >
              <FolderIcon aria-hidden />
              <span className="min-w-0 truncate">{project}</span>
            </MenuItem>
            <MenuItem
              onClick={() =>
                openUsageDialog({
                  environmentId: member.environmentId,
                  scope: { kind: "unattributed" },
                  title: gt`Helper requests not tied to a conversation or project`,
                })
              }
            >
              <GaugeIcon aria-hidden />
              {gt`Unattributed helper requests`}
            </MenuItem>
          </MenuGroup>
        );
      })}
    </>
  );
}

/** The bar's other tools, for a page too narrow to show them beside the Room switch. */
function ProjectMoreMenu({
  project,
  members,
  onExplore,
}: {
  project: string;
  members: ReadonlyArray<SidebarProjectGroupMember>;
  onExplore: () => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={<button type="button" data-studio-more="" aria-label={gt`More actions`} />}
      >
        <EllipsisVerticalIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={onExplore}>
          <LayoutGridIcon aria-hidden />
          {gt`Explore workspace`}
        </MenuItem>
        <MenuGroup>
          <MenuGroupLabel>{gt`Usage and timing`}</MenuGroupLabel>
        </MenuGroup>
        <ProjectUsageItems project={project} members={members} />
      </MenuPopup>
    </Menu>
  );
}

function InboxRow({ count, onOpen }: { count: number; onOpen: () => void }) {
  const gt = useGT();
  const detailId = useId();
  return (
    <button
      type="button"
      className="mh-lane-row cq-project-inbox"
      aria-label={gt`Open Needs you`}
      aria-describedby={detailId}
      onClick={onOpen}
    >
      <span className="mh-lane-node" aria-hidden>
        <InboxIcon />
      </span>
      <span className="mh-lane-text">
        <span className="cq-project-inbox-title">{gt`Needs you`}</span>
        <span id={detailId} className="mh-lane-where">
          {gt`${plural(
            { count },
            {
              one: gtPart`${n} item waits in another project`,
              other: gtPart`${n} items wait in other projects`,
            },
          )}`}
        </span>
      </span>
      <span className="mh-lane-act" aria-hidden>
        <span className="mh-lane-do" data-tone="line">
          <span className="mh-lane-do-text">{gt`Open Needs you`}</span>
          <ChevronRightIcon />
        </span>
      </span>
    </button>
  );
}

/** The agent and model a conversation is set to. */
function useConversationAgent() {
  const names = useAgentNames();
  return (thread: EnvironmentThreadShell) =>
    names(thread.environmentId, {
      provider: thread.modelSelection.instanceId,
      model: thread.modelSelection.model,
    });
}

function Lane(props: {
  title: string;
  count: number;
  empty: string;
  children: ReactNode;
  tools?: ReactNode;
  attention?: boolean;
  action?: ReactNode;
  footer?: ReactNode;
  /** From `useResultsDrawer`: slides the list in again, leaving the tools above it still. */
  resultsDrawer?: number | undefined;
}) {
  const headingId = useId();
  const contentId = useId();
  const [expanded, setExpanded] = useState(true);
  const heading = (
    <>
      <span>{props.title}</span>
      <span className="mh-lane-count" aria-live="polite">
        {props.count}
      </span>
    </>
  );
  return (
    <section
      className="mh-page-section mh-lane"
      data-attention={props.attention || undefined}
      aria-labelledby={headingId}
    >
      <div className="mh-lane-bar">
        <h2 id={headingId} className="mh-lane-head">
          {props.tools || !props.count ? (
            heading
          ) : (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={contentId}
              onClick={() => setExpanded(!expanded)}
            >
              {heading}
              <ChevronDownIcon aria-hidden />
            </button>
          )}
        </h2>
        {props.action}
      </div>
      {props.tools}
      <div
        id={contentId}
        hidden={!expanded && !props.tools && props.count > 0}
        data-results-drawer={props.resultsDrawer}
      >
        {props.count === 0 ? (
          <p className="mh-lane-empty">{props.empty}</p>
        ) : (
          <ol className="mh-lane-list" aria-labelledby={headingId}>
            {props.children}
          </ol>
        )}
        {props.footer}
      </div>
    </section>
  );
}

/** Settled conversations are listed only when asked for. */
function SettledToggle(props: { count: number | null; shown: boolean; onToggle: () => void }) {
  const gt = useGT();
  if (props.count === 0) return null;
  return (
    <button type="button" className="mh-lane-action" onClick={props.onToggle}>
      {props.shown
        ? gt`Hide settled`
        : props.count === null
          ? gt`Show settled`
          : gt`Show ${{ count: props.count }} settled`}
    </button>
  );
}

function LaneRow(props: {
  node: ReactNode;
  tone: string;
  title: string;
  where: ReadonlyArray<string>;
  /** Shows the whole second line, for a reason that says what to do. */
  conversation?: boolean;
  agent?: (AgentName & { role?: AgentRole }) | null;
  time?: string | null;
  /** What opening the row does. The row itself is the one control. */
  action?: ReactNode;
  actionTone?: "you" | "line" | "quiet";
  label: string;
  onOpen: () => void;
}) {
  const detailId = useId();
  return (
    <li className="mh-lane-item">
      <button
        type="button"
        className="mh-lane-row"
        data-tone={props.tone}
        data-conversation={props.conversation || undefined}
        aria-label={props.label}
        aria-describedby={props.where.length > 0 ? detailId : undefined}
        onClick={props.onOpen}
      >
        <span className="mh-lane-node" aria-hidden>
          {props.node}
        </span>
        <span className="mh-lane-text">
          <span className="mh-lane-title">{props.title}</span>
          <span id={detailId} className="mh-lane-where">
            {props.where.map((part) => (
              <span key={part}>{part}</span>
            ))}
          </span>
        </span>
        {props.agent ? (
          <span className="mh-lane-agent">
            <AgentChip
              role={props.agent.role}
              agent={props.agent.agent}
              model={props.agent.model}
            />
          </span>
        ) : null}
        {props.time ? <span className="mh-lane-time">{props.time}</span> : null}
        <span className="mh-lane-act" aria-hidden>
          <span className="mh-lane-do" data-tone={props.actionTone ?? "quiet"}>
            {props.actionTone ? (
              <span className="mh-lane-do-text">
                {props.action ?? <T context="verb, opens a page">Open</T>}
              </span>
            ) : null}
            <ChevronRightIcon aria-hidden />
          </span>
        </span>
      </button>
    </li>
  );
}

function NeedsYouLane(props: {
  locationOf: LocationOf;
  count: number;
  items: ReadonlyArray<AttentionItem>;
  onOpen: (item: AttentionItem) => void;
  action: ReactNode;
}) {
  const gt = useGT();
  return (
    <Lane
      title={gt`Needs you`}
      attention
      count={props.count}
      empty={gt`Nothing in this project waits for you.`}
      action={props.action}
    >
      {props.items.map((item) => (
        <li key={item.key}>
          {props.locationOf(item.thread) && <small>{props.locationOf(item.thread)}</small>}
          <PostcardRequest item={item} active={false} onOpen={() => props.onOpen(item)} />
        </li>
      ))}
    </Lane>
  );
}

function useEntryText() {
  const gt = useGT();
  return (entry: OverviewEntry): { state: PlanState; tone: string; title: string } => {
    switch (entry.state) {
      case "running":
        return { state: "inProgress", tone: "live", title: gt`Working` };
      case "queued":
        return { state: "queued", tone: "wait", title: gt`Starting` };
      case "finished":
        return { state: "done", tone: "done", title: gt`Finished` };
    }
  };
}

function WorkLane(props: {
  locationOf: LocationOf;
  title: string;
  entries: ReadonlyArray<OverviewEntry>;
  now: number;
  empty: string;
  onOpen: (entry: OverviewEntry) => void;
  action: ReactNode;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const text = useEntryText();
  const agentOf = useConversationAgent();
  return (
    <Lane
      title={props.title}
      count={props.entries.length}
      empty={props.empty}
      action={props.action}
    >
      {props.entries.map((entry) => {
        const { state, tone, title } = text(entry);
        return (
          <LaneRow
            key={entry.key}
            conversation
            node={<PlanStateGlyph state={state} />}
            tone={tone}
            title={title}
            where={[entry.thread.title, props.locationOf(entry.thread)].filter(
              (part) => part !== null,
            )}
            agent={agentOf(entry.thread)}
            time={entry.at ? formatRelativeTimeLabel(entry.at, resolve, props.now) : null}
            label={gt`${{ reason: title }}. ${{ thread: entry.thread.title }}`}
            onOpen={() => props.onOpen(entry)}
          />
        );
      })}
    </Lane>
  );
}

/** Where a conversation stands, in the words the lanes above use for it. */
type ConversationFilter = "all" | "needsYou" | "working" | "results";

function useConversationState(overview: ProjectOverview, filter: ConversationFilter) {
  const gt = useGT();
  const itemText = useItemText();
  const entryText = useEntryText();
  const waiting = new Map<EnvironmentThreadShell, AttentionItem>();
  const work = new Map<EnvironmentThreadShell, OverviewEntry>();
  if (filter === "all" || filter === "needsYou") {
    for (const item of overview.needsYou) {
      if (!waiting.has(item.thread)) waiting.set(item.thread, item);
    }
  }
  const entries =
    filter === "results" ? overview.results : filter === "needsYou" ? [] : overview.working;
  for (const entry of entries) {
    if (!work.has(entry.thread)) work.set(entry.thread, entry);
  }
  const includes = (thread: EnvironmentThreadShell) =>
    filter === "all" || waiting.has(thread) || work.has(thread);
  const stateOf = (thread: EnvironmentThreadShell): { node: ReactNode; state: string | null } => {
    const item = waiting.get(thread);
    if (item) {
      const { icon, reason } = itemText(item);
      return { node: icon, state: reason };
    }
    const entry = work.get(thread);
    if (entry) {
      const { state, title } = entryText(entry);
      return { node: <PlanStateGlyph state={state} />, state: title };
    }
    switch (thread.latestRun?.status) {
      case "completed":
        return { node: <PlanStateGlyph state="done" />, state: gt`Finished` };
      case "failed":
        return { node: <PlanStateGlyph state="failed" />, state: gt`Stopped with an error` };
      case "interrupted":
        return { node: <PlanStateGlyph state="needsAttention" />, state: gt`Interrupted` };
      case "cancelled":
        return { node: <PlanStateGlyph state="unavailable" />, state: gt`Cancelled` };
      default:
        return { node: <MessagesSquareIcon />, state: null };
    }
  };
  return { stateOf, includes };
}

type LocationOf = (thread: EnvironmentThreadShell) => string | null;

function RecentChats({
  overview,
  threads,
  locationOf,
  now,
  onOpen,
  onAll,
  olderSettled,
}: {
  overview: ProjectOverview;
  threads: readonly EnvironmentThreadShell[];
  locationOf: LocationOf;
  now: number;
  onOpen: (thread: EnvironmentThreadShell) => void;
  onAll: () => void;
  olderSettled: OlderSettled;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const agentOf = useConversationAgent();
  const { stateOf } = useConversationState(overview, "all");
  const [showSettled, setShowSettled] = useState(false);
  const open = new Set(
    threads.filter((thread) => !isSettled(thread)).slice(0, CONVERSATIONS_SHOWN),
  );
  const loadedSettled = threads.filter(isSettled).length;
  const toHistory = olderSettled.count > 0;
  const settledCount = !toHistory
    ? loadedSettled
    : olderSettled.hidingTags
      ? null
      : loadedSettled + olderSettled.count;
  const shown = threads.filter((thread) => (isSettled(thread) ? showSettled : open.has(thread)));
  return (
    <Lane
      title={gt`Recent chats`}
      count={shown.length}
      empty={
        settledCount !== 0 ? gt`All conversations are settled` : gt`No other conversations yet.`
      }
      footer={
        <SettledToggle
          count={settledCount}
          shown={!toHistory && showSettled}
          onToggle={toHistory ? olderSettled.open : () => setShowSettled(!showSettled)}
        />
      }
      action={
        <button className="mh-lane-action" type="button" onClick={onAll}>
          {gt`All threads`}
          <ArrowUpRightIcon aria-hidden />
        </button>
      }
    >
      {shown.map((thread) => {
        const { node, state } = stateOf(thread);
        return (
          <LaneRow
            key={scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))}
            node={node}
            tone="quiet"
            title={thread.title}
            where={[locationOf(thread), state].filter((part) => part !== null)}
            agent={agentOf(thread)}
            time={formatRelativeTimeLabel(thread.updatedAt, resolve, now)}
            label={gt`Open ${{ thread: thread.title }}`}
            onOpen={() => onOpen(thread)}
          />
        );
      })}
    </Lane>
  );
}

function ConversationList({
  locationOf,
  search,
  overview,
  now,
  onOpen,
  olderSettled,
}: {
  overview: ProjectOverview;
  locationOf: LocationOf;
  search: RefObject<HTMLInputElement | null>;
  now: number;
  onOpen: (thread: EnvironmentThreadShell) => void;
  olderSettled: OlderSettled;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const agentOf = useConversationAgent();
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ConversationFilter>("all");
  const [showSettled, setShowSettled] = useState(false);
  const { stateOf, includes } = useConversationState(overview, filter);
  const options = {
    all: gt`All`,
    needsYou: gt`Needs you`,
    working: gt`Working now`,
    results: gt`Recent results`,
  };
  const terms = searchWords(query);
  const threads = overview.conversations;
  const matches = threads.filter((thread) => {
    if (!includes(thread)) return false;
    if (!terms.length) return true;
    const agent = agentOf(thread);
    const text = normalizeSearchText(
      [
        thread.title,
        locationOf(thread),
        thread.branch,
        agent?.agent,
        agent?.model,
        stateOf(thread).state,
      ].join(" "),
    );
    return terms.every((term) => text.includes(term));
  });
  // A state filter shows settled matches; the plain list and a search wait to be asked.
  const settledMatches = filter === "all" ? matches.filter(isSettled).length : 0;
  const toHistory =
    filter === "all" && olderSettled.count > 0 && (!terms.length || !settledMatches);
  const settledCount = !toHistory
    ? settledMatches
    : terms.length || olderSettled.hidingTags
      ? null
      : settledMatches + olderSettled.count;
  const listed =
    settledMatches && !showSettled ? matches.filter((thread) => !isSettled(thread)) : matches;
  const shown = showAll ? listed : listed.slice(0, CONVERSATIONS_SHOWN);
  const resultsDrawer = useResultsDrawer(
    terms.length
      ? shown.map((thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)))
      : null,
  );
  const searchLabel = gt`Search conversations`;
  const filterLabel = gt`Filter by state`;
  const clear = () => {
    setQuery("");
    setShowAll(false);
    search.current?.focus();
  };
  return (
    <div className="cq-project-conversations" data-compact={!showAll || undefined}>
      <Lane
        title={gt`Conversations`}
        count={listed.length}
        resultsDrawer={resultsDrawer}
        action={
          listed.length > 0 && (
            <button
              type="button"
              className="mh-lane-action"
              aria-expanded={showAll}
              onClick={() => setShowAll((value) => !value)}
            >
              {showAll ? gt`Show less` : gt`View all`}
              {showAll ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}
            </button>
          )
        }
        empty={
          settledCount !== 0
            ? !terms.length
              ? gt`All conversations are settled`
              : settledMatches
                ? gt`Only settled conversations match.`
                : gt`No match here. Older settled conversations are in History.`
            : threads.length
              ? gt`No results found.`
              : gt`No conversations yet. Start one in this project.`
        }
        footer={
          <SettledToggle
            count={settledCount}
            shown={!toHistory && showSettled}
            onToggle={
              toHistory
                ? olderSettled.open
                : () => {
                    setShowSettled(!showSettled);
                    if (!showSettled) setShowAll(true);
                  }
            }
          />
        }
        tools={
          threads.length > 0 && (
            <div className="cq-project-search">
              <SearchIcon aria-hidden />
              <input
                type="text"
                role="searchbox"
                ref={search}
                aria-label={searchLabel}
                placeholder={searchLabel}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setShowAll(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && listed[0]) {
                    event.preventDefault();
                    onOpen(listed[0]);
                  } else if (event.key === "Escape" && (query || filter !== "all")) {
                    event.stopPropagation();
                    if (query) clear();
                    else {
                      setFilter("all");
                      setShowAll(false);
                    }
                  }
                }}
              />
              {query && (
                <button type="button" onClick={clear}>
                  <XIcon aria-hidden />
                  <span className="sr-only">
                    <T>Clear search</T>
                  </span>
                </button>
              )}
              <Menu>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <MenuTrigger
                        render={
                          <button
                            type="button"
                            aria-label={filterLabel}
                            aria-description={options[filter]}
                            data-active={filter !== "all" || undefined}
                          />
                        }
                      />
                    }
                  >
                    <ListFilterIcon aria-hidden />
                    {filter !== "all" && <span>{options[filter]}</span>}
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">{filterLabel}</TooltipPopup>
                </Tooltip>
                <MenuPopup align="end">
                  <MenuRadioGroup
                    value={filter}
                    aria-label={filterLabel}
                    onValueChange={(value) => {
                      if (
                        value === "all" ||
                        value === "needsYou" ||
                        value === "working" ||
                        value === "results"
                      ) {
                        setFilter(value);
                        setShowAll(false);
                      }
                    }}
                  >
                    {Object.entries(options).map(([value, label]) => (
                      <MenuRadioItem key={value} value={value} closeOnClick>
                        {label}
                        <MenuRadioItemIndicator />
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                </MenuPopup>
              </Menu>
            </div>
          )
        }
      >
        {shown.map((thread) => {
          const { node, state } = stateOf(thread);
          return (
            <LaneRow
              key={scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))}
              node={node}
              tone="quiet"
              title={thread.title}
              where={[locationOf(thread), state].filter((part) => part !== null)}
              agent={agentOf(thread)}
              time={formatRelativeTimeLabel(thread.updatedAt, resolve, now)}
              label={gt`Open ${{ thread: thread.title }}`}
              onOpen={() => onOpen(thread)}
            />
          );
        })}
      </Lane>
    </div>
  );
}
