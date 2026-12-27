import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  buildProjectGroups,
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, Var } from "gt-react";
import { BranchMenu, type BranchPullRequest } from "../sidebar/BranchMenu";
import type { ThreadCheckout } from "./threadCheckout";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { ProjectMenu } from "../sidebar/ProjectMenu";
import { PreviewVersionsContext, VersionHistoryButton } from "../preview/PreviewVersions";
import { openWorkspaceExplorer } from "../sidebar/WorkspaceExplorer";
import { readThreadShell } from "../../state/entities";
import { useWorkspaceNavigation } from "../sidebar/useWorkspaceNavigation";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import {
  HistoryIcon,
  Columns2Icon,
  FilesIcon,
  MonitorSmartphone,
  Monitor,
  CodeXml,
  CheckCircle2Icon,
  ChevronDownIcon,
  EllipsisVerticalIcon,
  SquarePenIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontal,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  memo,
  use,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { MiddleTruncate } from "../ui/middle-truncate";
import { toastManager } from "../ui/toast";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { useProjects, useQuietThreadShellSelector } from "../../state/entities";
import { useProjectIconFallbacks } from "../../state/projects";
import { threadEnvironment } from "../../state/threads";
import { canShareWithGuestAtom } from "./guestShareAvailability";
import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useAtomValue } from "@effect/atom-react";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "../../hooks/useSettings";
import { projectKeyToPath } from "../../sidebarProjectGrouping";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { GuestShareIndicator } from "./GuestShareControls";
import "./ChatHeader.css";
import "./ConversationPage.css";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface ChatHeaderProps {
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadLinkOrigin?: string | null | undefined;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  /** Where the thread came from: its parent, the thread it was forked from or that launched it. */
  originTitle: string | null;
  /** How it came from there, for the link's tooltip and accessible name. */
  originDescription: string | null;
  onOpenOrigin: () => void;
  rightPanelOpen: boolean;
  titleOnly?: boolean;
  draftHome?: boolean;
  /** Omitted where the project is a plain label: a thread pop-out starts no threads. */
  onNewThreadInProject?: (() => void) | undefined;
  onOpenProjectSettings?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
  checkout?: ThreadCheckout | null | undefined;
}

interface BranchActions {
  onDetails?: (() => void) | undefined;
  pullRequest?: BranchPullRequest | null | undefined;
  onPullRequests?: (() => void) | undefined;
  onInspectChanges?: (() => void) | undefined;
  onOpenTerminal?: (() => void) | undefined;
}

export function ThreadWorkContext(
  props: BranchActions & {
    checkout: ThreadCheckout | null;
  },
) {
  const gt = useGT();
  if (!props.checkout) return null;
  return (
    <div className="mh-context" role="group" aria-label={gt`Where the agent works`}>
      <BranchMenu
        checkout={props.checkout}
        onDetails={props.onDetails}
        pullRequest={props.pullRequest}
        onPullRequests={props.onPullRequests}
        onInspectChanges={props.onInspectChanges}
        onOpenTerminal={props.onOpenTerminal}
      />
    </div>
  );
}

/** The project, leading to its overview, with a new conversation in it beside its name. */
function ProjectCrumb(props: {
  project: EnvironmentProject;
  name: string;
  onNewThread: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { project, name } = props;
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const iconFallbacks = useProjectIconFallbacks(project, groupingSettings);
  // Grouped from projects alone, so other conversations' activity does not reach this header.
  const overviewKey =
    buildProjectGroups(
      {
        projects: useProjects(),
        groupScratchProjects: true,
        settings: groupingSettings,
        preferredEnvironmentId: usePrimaryEnvironmentId(),
      },
      useMessages(),
    ).find((group) =>
      group.members.some(
        ({ project: member }) =>
          member.environmentId === project.environmentId && member.id === project.id,
      ),
    )?.key ?? null;
  const newThreadLabel = gt`New thread in ${{ project: name }}`;
  const label = overviewKey === null ? newThreadLabel : gt`Overview of ${{ project: name }}`;
  const openOverview =
    overviewKey === null
      ? props.onNewThread
      : () =>
          void navigate({
            to: "/projects/$projectKey",
            params: { projectKey: projectKeyToPath(overviewKey) },
          });
  const crumb = (
    <>
      <ProjectFavicon project={project} fallbackProjects={iconFallbacks} className="size-3.5" />
      <MiddleTruncate
        data-slot="workspace-breadcrumb-text"
        value={name}
        showTitle={false}
        variant="cap-aligned"
      />
    </>
  );
  if (props.onNewThread === undefined) {
    return (
      <SharedTooltipTrigger
        render={
          <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-muted-foreground" />
        }
        label={name}
      >
        {crumb}
      </SharedTooltipTrigger>
    );
  }
  return (
    <>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            onClick={openOverview}
            className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={label}
      >
        {crumb}
      </SharedTooltipTrigger>
      {overviewKey === null ? null : (
        <span className="mh-crumb-action">
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={newThreadLabel}
                onClick={props.onNewThread}
              />
            }
            label={newThreadLabel}
          >
            <SquarePenIcon aria-hidden />
          </SharedTooltipTrigger>
        </span>
      )}
    </>
  );
}

/** A conversation with nothing sent yet: its project, then what it is. */
export function DraftBreadcrumb({
  project,
  onNewThread,
}: {
  readonly project: EnvironmentProject;
  readonly onNewThread: (() => void) | undefined;
}) {
  const gt = useGT();
  const projects = useProjects();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  return (
    <WorkspaceBreadcrumb
      ariaLabel={gt`Thread breadcrumb`}
      className="shrink overflow-clip [overflow-clip-margin:2px]"
    >
      <WorkspaceBreadcrumbItem className="group/project-crumb shrink">
        <ProjectCrumb
          project={project}
          name={resolveProjectDisplayTitle(project, projects, groupingSettings)}
          onNewThread={onNewThread}
        />
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator>
        <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbSeparator>
      <WorkspaceBreadcrumbItem current className="shrink-0">
        <WorkspaceBreadcrumbText>{gt`New conversation`}</WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}

function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

export function ConversationContext({
  machine,
  branch,
}: {
  machine: string | undefined;
  branch: ReactNode;
}) {
  return (
    <div data-conversation-context="" className="pointer-events-auto">
      {machine && (
        <span>
          <Monitor aria-hidden />
          <span className="truncate">{machine}</span>
        </span>
      )}
      {branch}
    </div>
  );
}

const CompactHeaderContext = createContext(true);

export function ConversationBar(props: {
  workspaceTitle: ReactNode;
  compactLinks?: ReactNode;
  actions: ReactNode;
  branchControl: ReactNode;
  pullRequest?: BranchPullRequest | null | undefined;
  controls?: ReactNode;
  /** Stays in the bar at every width, beside an open right panel. */
  splitControls?: ReactNode;
  threadRef: ScopedThreadRef;
  project: EnvironmentProject | null;
  branch: string | null;
  /** Omitted where the project is a plain label: a thread pop-out starts no threads. */
  onNewThread?: (() => void) | undefined;
}) {
  const gt = useGT();
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const m = useMessages();
  const projectName = props.project
    ? (scratchProjectDefaultLabel(props.project, m) ??
      resolveProjectDisplayTitle(props.project, projects, projectGroupingSettings))
    : "";
  const [compact, setCompact] = useState(true);
  // The overflow menu and panel popover render in portals outside the header's CSS container.
  const measure = (row: HTMLDivElement | null) => {
    if (!row) return;
    return observeResize(row, ([entry]) => {
      if (entry) setCompact(entry.contentRect.width < 558);
    });
  };
  return (
    <div data-conversation-bar="" className="drag-region" ref={measure}>
      <div data-conversation-bar-identity="">
        <div data-conversation-bar-meta="">
          {props.project &&
            (props.onNewThread ? (
              <ProjectMenu
                branch={props.branch}
                pullRequest={props.pullRequest}
                project={props.project}
                name={projectName}
                onNewThread={props.onNewThread}
              />
            ) : (
              <ProjectCrumb project={props.project} name={projectName} onNewThread={undefined} />
            ))}
          {props.branchControl}
          {props.compactLinks}
        </div>
        {props.workspaceTitle}
      </div>
      <div data-conversation-bar-tools="">
        <GuestShareIndicator threadRef={props.threadRef} />
        <div data-header-actions>
          <CompactHeaderContext value={compact}>{props.actions}</CompactHeaderContext>
          {props.project && !compact && props.onNewThread && (
            <SharedTooltipTrigger
              render={
                <button
                  type="button"
                  data-header-action="new"
                  aria-label={gt`New thread`}
                  onClick={props.onNewThread}
                />
              }
              label={gt`New thread`}
            >
              <SquarePenIcon aria-hidden />
            </SharedTooltipTrigger>
          )}
          {props.controls &&
            (compact ? (
              <Popover>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      data-header-action="panels"
                      aria-label={gt`Workspace panel`}
                    />
                  }
                >
                  <SlidersHorizontal aria-hidden />
                </PopoverTrigger>
                <PopoverPopup align="end" padding="compact" touchBackdrop>
                  {props.controls}
                </PopoverPopup>
              </Popover>
            ) : (
              props.controls
            ))}
          {props.splitControls}
        </div>
      </div>
    </div>
  );
}

export function ConversationActions({
  threadRef,
  previewOpen,
  onAgents,
  onFiles,
  onPreview,
  onChanges,
  onCompare,
}: {
  threadRef: ScopedThreadRef;
  previewOpen: boolean;
  onAgents?: () => void;
  onFiles?: (() => void) | undefined;
  onPreview: (() => void) | undefined;
  onChanges: (() => void) | undefined;
  onCompare?: (() => void) | undefined;
}) {
  const gt = useGT();
  const go = useWorkspaceNavigation();
  const navigate = useNavigate();
  const compact = use(CompactHeaderContext);
  const versions = use(PreviewVersionsContext);
  const current = versions?.selected ?? versions?.byId.values().next().value;
  const previewLabel = gt`Preview`;
  const moreLabel = gt`More actions`;
  const moreRef = useRef<HTMLButtonElement>(null);
  const openMachine = () => {
    const thread = readThreadShell(threadRef);
    void navigate({
      to: "/machines",
      search: thread
        ? {
            machine: threadRef.environmentId,
            view: "harbor",
            project: thread.projectId,
            thread: thread.id,
            tool: "files",
          }
        : { machine: threadRef.environmentId },
    });
  };
  return (
    <>
      {!compact && <VersionHistoryButton />}
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            data-header-action="preview"
            aria-label={previewLabel}
            aria-pressed={previewOpen}
            disabled={!onPreview}
            onClick={onPreview}
          />
        }
        label={previewLabel}
      >
        <Monitor aria-hidden />
        <span data-header-label>{previewLabel}</span>
      </SharedTooltipTrigger>
      <Menu>
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              render={<button ref={moreRef} type="button" data-header-action="more" />}
              aria-label={moreLabel}
            />
          }
          label={moreLabel}
        >
          <EllipsisVerticalIcon aria-hidden />
        </SharedTooltipTrigger>
        <MenuPopup align="end">
          {onAgents && <MenuItem onClick={onAgents}>{gt`Agents and past results`}</MenuItem>}
          {compact && versions && current && (
            <MenuItem
              onClick={() => {
                // History restores the active element on close. The menu item will have unmounted.
                moreRef.current?.focus({ preventScroll: true });
                versions.showHistory(current);
              }}
            >
              <HistoryIcon aria-hidden />
              {gt`Versions (${{ count: versions.sites.get(current.siteKey)?.length ?? 0 }})`}
            </MenuItem>
          )}
          {onFiles && (
            <MenuItem onClick={onFiles}>
              <FilesIcon aria-hidden />
              {gt`Files`}
            </MenuItem>
          )}
          {onChanges && (
            <MenuItem onClick={onChanges}>
              <CodeXml aria-hidden />
              {gt`Changes`}
            </MenuItem>
          )}
          {onCompare && (
            <MenuItem onClick={onCompare}>
              <Columns2Icon aria-hidden />
              {gt`Compare models`}
            </MenuItem>
          )}
          <MenuItem onClick={openWorkspaceExplorer}>
            <SearchIcon aria-hidden />
            {gt`Explore workspace`}
          </MenuItem>
          <MenuItem onClick={openMachine}>
            <MonitorSmartphone aria-hidden />
            {gt`Machine workspace`}
          </MenuItem>
          <MenuItem onClick={() => go("pull", threadRef)}>
            <PullRequestGlyph.pullRequest aria-hidden />
            {gt`Pull requests`}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </>
  );
}

const selectShellSettled = (shell: EnvironmentThreadShell | null) =>
  shell?.settledOverride === "settled";

export const ChatHeader = memo(function ChatHeader({
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  activeThreadLinkOrigin,
  isServerThread,
  activeProject,
  originTitle,
  originDescription,
  onOpenOrigin,
  rightPanelOpen,
  titleOnly,
  draftHome,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
  checkout,
}: ChatHeaderProps) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const activeProjectName = activeProject
    ? (scratchProjectDefaultLabel(activeProject, m) ??
      resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings))
    : undefined;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const interfaceFont = useClientSettings((settings) => settings.fontFamilySans);
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const settled = useQuietThreadShellSelector(
    isServerThread ? activeThreadRef : null,
    selectShellSettled,
  );
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(activeThreadEnvironmentId));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const isRenamingTitle = renamingTitle !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the breadcrumb list DOM via ResizeObserver, a frame and font loads to collapse the parent title
  useEffect(() => {
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list || originTitle === null) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector('[data-slot="workspace-breadcrumb-text"]');
          const ellipsis = item.querySelector("[data-parent-breadcrumb-ellipsis]");
          return (
            total +
            (item.firstElementChild?.getBoundingClientRect().width ?? 0) +
            (label && getComputedStyle(label).maxWidth === "none"
              ? label.scrollWidth - label.clientWidth
              : 0) -
            (ellipsis?.getBoundingClientRect().width ?? 0)
          );
        },
        gap * (list.children.length - 1),
      );
      setCollapseParentTitle(width > list.clientWidth);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    document.fonts.addEventListener("loadingdone", measure);
    const stopObserving = observeResize(list, measure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", measure);
      stopObserving();
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Title, font and rename changes resize the breadcrumb text without resizing the list, so it re-measures.
    activeProjectName,
    activeThreadTitle,
    originTitle,
    interfaceFont,
    isRenamingTitle,
  ]);
  const renameCommittedRef = useRef(false);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const closeRename = () => {
    flushSync(() => setRenaming(null));
    titleButtonRef.current?.focus({ preventScroll: true });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to rename thread`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        });
      }
    });
  };
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onFind: onFindInThread,
    canShareWithGuest,
    shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command),
  });
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu({ x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
  };
  // A native menu takes the second click, so only the in-page menu lets a double-click reach here.
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show(
          [{ id: "project-settings", label: gt`Project settings`, icon: "settings" }],
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
      closeRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      closeRename();
    }
  };
  return (
    <div
      ref={breadcrumbContainerRef}
      className={cn(
        "mh-chat-header flex min-w-0 flex-1 items-center gap-2",
        rightPanelOpen ? "pr-10" : "pr-24 max-sm:pr-28",
      )}
      onContextMenu={handleHeaderContextMenu}
    >
      {!draftHome && (
        <WorkspaceBreadcrumb
          ariaLabel={gt`Thread breadcrumb`}
          // With a source thread the list's own width decides whether its title fits, so it fills.
          className={cn(
            "overflow-clip [overflow-clip-margin:2px]",
            originTitle !== null || isRenamingTitle ? "flex-1" : "shrink",
          )}
        >
          {activeProject && !titleOnly ? (
            <>
              <WorkspaceBreadcrumbItem className="group/project-crumb shrink">
                <ProjectCrumb
                  project={activeProject}
                  name={activeProjectName ?? ""}
                  onNewThread={onNewThreadInProject}
                />
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </>
          ) : null}
          {originTitle !== null ? (
            <>
              <WorkspaceBreadcrumbItem>
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={originDescription ?? originTitle}
                      onClick={onOpenOrigin}
                      className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                  label={originDescription ?? originTitle}
                >
                  <WorkspaceBreadcrumbText
                    aria-hidden
                    dir={textDirection(originTitle)}
                    className={collapseParentTitle ? "w-0" : undefined}
                  >
                    {originTitle}
                  </WorkspaceBreadcrumbText>
                  {collapseParentTitle ? (
                    <span aria-hidden data-parent-breadcrumb-ellipsis>
                      ...
                    </span>
                  ) : null}
                </SharedTooltipTrigger>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </>
          ) : null}
          <WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
            {renamingTitle !== null ? (
              <input
                autoFocus
                dir="auto"
                aria-label={gt`Thread title`}
                className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
                defaultValue={renamingTitle}
                onBlur={(event) => {
                  if (renameCommittedRef.current) return;
                  if (
                    event.relatedTarget instanceof HTMLElement &&
                    event.relatedTarget.closest("button")
                  ) {
                    setRenaming(null);
                    return;
                  }
                  commitRename(event.currentTarget.value);
                }}
                onFocus={(event) => event.currentTarget.select()}
                onKeyDown={handleRenameKeyDown}
              />
            ) : isServerThread ? (
              <SharedTooltipTrigger
                render={
                  <button
                    ref={titleButtonRef}
                    type="button"
                    aria-label={gt`Thread actions for ${{ title: activeThreadTitle }}`}
                    aria-haspopup="menu"
                    onClick={openMenuFromTitle}
                    onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
                    className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
                label={<div dir={textDirection(activeThreadTitle)}>{activeThreadTitle}</div>}
              >
                <h2 className="min-w-0" dir={textDirection(activeThreadTitle)}>
                  <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
                </h2>
                <ChevronDownIcon
                  aria-hidden
                  data-thread-title-chevron
                  className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/thread-title:opacity-100 group-focus-visible/thread-title:opacity-100"
                />
              </SharedTooltipTrigger>
            ) : (
              <SharedTooltipTrigger
                render={
                  <h2
                    aria-label={activeThreadTitle}
                    className="min-w-0 flex-1"
                    dir={textDirection(activeThreadTitle)}
                  />
                }
                label={<div dir={textDirection(activeThreadTitle)}>{activeThreadTitle}</div>}
              >
                <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
              </SharedTooltipTrigger>
            )}
            {renamingTitle === null && settled ? (
              // The settled bar already says it where the title has no room.
              <span className="ms-1.5 inline-flex shrink-0 items-center gap-1 text-muted-foreground text-xs font-medium @max-[300px]/conversation-identity:hidden">
                <CheckCircle2Icon aria-hidden className="size-3.5" />
                {gt({ context: "thread status" })`Settled`}
              </span>
            ) : null}
            {renamingTitle === null && activeThreadLinkOrigin ? (
              <SharedTooltipTrigger
                render={<Badge variant="info" size="sm" />}
                label={
                  <>
                    <T>
                      Started by an agent on <Var>{activeThreadLinkOrigin}</Var> through a linked
                      environment.
                    </T>
                  </>
                }
              >
                <T>
                  From <Var>{activeThreadLinkOrigin}</Var>
                </T>
              </SharedTooltipTrigger>
            ) : null}
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      )}
      {!titleOnly && isServerThread && renamingTitle === null ? (
        <ThreadWorkContext checkout={checkout ?? null} />
      ) : null}
      {!titleOnly && (
        <div
          className={cn(
            "ms-auto flex shrink-0 items-center gap-2",
            draftHome && "cq-split-actions",
          )}
        >
          {!isServerThread && !draftHome && activeProject && onNewThreadInProject && (
            <button
              type="button"
              className="cq-start-thread"
              aria-label={gt`New thread`}
              onClick={onNewThreadInProject}
            >
              <PlusIcon aria-hidden />
              <span>{gt`New thread`}</span>
            </button>
          )}
          {isServerThread ? <GuestShareIndicator threadRef={activeThreadRef} /> : null}
        </div>
      )}
    </div>
  );
});
