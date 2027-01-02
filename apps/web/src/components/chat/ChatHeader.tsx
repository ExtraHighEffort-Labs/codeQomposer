import { type EnvironmentId, type ScopedThreadRef, type ThreadId } from "@t3tools/contracts";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { useGT, useMessages } from "gt-react";
import { BranchMenu, type BranchPullRequest } from "../sidebar/BranchMenu";
import type { ThreadCheckout } from "./threadCheckout";
import { ProjectMenu } from "../sidebar/ProjectMenu";
import { VersionHistoryButton } from "../preview/PreviewVersions";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import {
  Monitor,
  ChevronDownIcon,
  CornerLeftUpIcon,
  EllipsisVerticalIcon,
  SquarePenIcon,
  PlusIcon,
  SlidersHorizontal,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  memo,
  use,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { MiddleTruncate } from "../ui/middle-truncate";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { useProjects } from "../../state/entities";
import { useProjectIconFallbacks } from "../../state/projects";
import { canShareWithGuestAtom } from "./guestShareAvailability";
import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useAtomValue } from "@effect/atom-react";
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
import { useProjectOverviewKey } from "../project/useProjectOverviewKey";
import { WorkspaceDrawerTrigger } from "../sidebar/WorkspaceDrawerTrigger";
import { WorkspaceMenuItems } from "./ChatHeaderMenu";
import { ThreadTitleInput, ThreadTitleState, useThreadRename } from "./ChatHeaderTitle";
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
  const overviewKey = useProjectOverviewKey(project);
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

/** A project's name as the headers show it. */
export function useProjectName(project: EnvironmentProject | null) {
  const projects = useProjects();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const m = useMessages();
  return project
    ? (scratchProjectDefaultLabel(project, m) ??
        resolveProjectDisplayTitle(project, projects, groupingSettings))
    : "";
}

/** The chat's project: a menu, or only its name where no thread can start. */
export function ConversationProject({
  project,
  ...props
}: {
  project: EnvironmentProject;
  branch: string | null;
  pullRequest?: BranchPullRequest | null | undefined;
  onNewThread: (() => void) | undefined;
}) {
  const name = useProjectName(project);
  return props.onNewThread ? (
    <ProjectMenu {...props} project={project} name={name} onNewThread={props.onNewThread} />
  ) : (
    <ProjectCrumb project={project} name={name} onNewThread={undefined} />
  );
}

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
      <WorkspaceDrawerTrigger />
      <div data-conversation-bar-identity="">
        <div data-conversation-bar-meta="">
          {props.project && (
            <ConversationProject
              project={props.project}
              branch={props.branch}
              pullRequest={props.pullRequest}
              onNewThread={props.onNewThread}
            />
          )}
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
  const compact = use(CompactHeaderContext);
  const previewLabel = gt`Preview`;
  const moreLabel = gt`More actions`;
  const moreRef = useRef<HTMLButtonElement>(null);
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
          <WorkspaceMenuItems
            threadRef={threadRef}
            showVersions={compact}
            triggerRef={moreRef}
            onAgents={onAgents}
            onFiles={onFiles}
            onChanges={onChanges}
            onCompare={onCompare}
          />
        </MenuPopup>
      </Menu>
    </>
  );
}

/** The breadcrumb over a conversation, and its title's menu. A role's chat has `RoleChatHeader`. */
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
  const activeProjectName = useProjectName(activeProject);
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(activeThreadEnvironmentId));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const rename = useThreadRename({
    threadRef: activeThreadRef,
    enabled: isServerThread,
    title: activeThreadTitle,
    returnFocusRef: titleButtonRef,
  });
  const renamingTitle = rename.editing;
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: rename.start,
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
    rename.start();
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
  return (
    <div
      className={cn(
        "mh-chat-header flex min-w-0 flex-1 items-center gap-2",
        rightPanelOpen ? "pr-10" : "pr-24 max-sm:pr-28",
      )}
      onContextMenu={handleHeaderContextMenu}
    >
      {!draftHome && (
        <WorkspaceBreadcrumb
          ariaLabel={gt`Thread breadcrumb`}
          className={cn(
            "overflow-clip [overflow-clip-margin:2px]",
            originTitle !== null || renamingTitle !== null
              ? "@container/breadcrumb flex-1"
              : "shrink",
          )}
        >
          {activeProject && !titleOnly ? (
            <>
              <WorkspaceBreadcrumbItem className="group/project-crumb shrink">
                <ProjectCrumb
                  project={activeProject}
                  name={activeProjectName}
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
              <WorkspaceBreadcrumbItem className="min-w-[max(28px,2rem)] max-w-[40%]">
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={originDescription ?? originTitle}
                      onClick={onOpenOrigin}
                      className="inline-flex min-h-[max(28px,2rem)] w-full min-w-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                  label={originDescription ?? originTitle}
                >
                  <WorkspaceBreadcrumbText
                    aria-hidden
                    dir={textDirection(originTitle)}
                    className="@max-[8rem]/breadcrumb:hidden"
                  >
                    {originTitle}
                  </WorkspaceBreadcrumbText>
                  <CornerLeftUpIcon
                    aria-hidden
                    className="hidden size-4 @max-[8rem]/breadcrumb:block"
                  />
                </SharedTooltipTrigger>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </>
          ) : null}
          <WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
            {renamingTitle !== null ? (
              <ThreadTitleInput initialTitle={renamingTitle} rename={rename} />
            ) : isServerThread ? (
              <SharedTooltipTrigger
                render={
                  <button
                    ref={titleButtonRef}
                    type="button"
                    aria-label={gt`Thread actions for ${{ title: activeThreadTitle }}`}
                    aria-haspopup="menu"
                    onClick={openMenuFromTitle}
                    onDoubleClick={rename.canRename ? handleTitleDoubleClick : undefined}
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
            {renamingTitle === null && (
              <ThreadTitleState
                threadRef={isServerThread ? activeThreadRef : null}
                linkOrigin={activeThreadLinkOrigin}
              />
            )}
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
