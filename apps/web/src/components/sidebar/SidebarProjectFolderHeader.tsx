import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";

import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronRightIcon, EllipsisIcon, LayoutListIcon, PinIcon } from "lucide-react";
import { msg, useGT, useMessages, plural, part } from "gt-react";
import { memo, useState } from "react";

import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  useEnvironmentMachines,
} from "../../state/environments";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot } from "../Sidebar.logic";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { projectHostName } from "../project/ProjectOverviewPage.logic";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { groupPostcard } from "./Postcard.logic";
import { PostcardArt, postcardBackground } from "./PostcardArt";
import "./Postcard.css";

const PROJECT_DRAG_TYPE = "application/x-t3-project-folder";

/** What a folder says about the threads it hides; the color only repeats it. */
const HIDDEN_STATUS = {
  attention: ({ count }: { count: number }) =>
    msg`${plural({ count }, { one: part`${{ count }} needs you`, other: part`${{ count }} need you` })}`,
  failed: ({ count }: { count: number }) => msg`${{ count }} failed`,
  unread: ({ count }: { count: number }) => msg`${{ count }} unread`,
  working: ({ count }: { count: number }) => msg`${{ count }} working`,
} as const;

function folderSection(group: SidebarProjectSnapshot) {
  return group.archived ? "archived" : group.pinned ? "pinned" : "open";
}

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  threadCount: number;
  /** Threads of this project at work, shown on every tab. */
  workingCount: number;
  /** Threads this folder is not listing: all but the open one while closed, or those behind "Show more". */
  hiddenThreads: readonly EnvironmentThreadShell[];
  /** Added this week and still without a conversation: the open folder says so and offers its overview. */
  isNew?: boolean;
  /** Where the project lives, for telling two folders with one name apart. */
  machineLabel?: string;
  /** Replaces what the hidden threads wait for. */
  summary?: string;
  /** Holds the conversation on screen. */
  active?: boolean;
  /** Set while projects are in manual order. */
  onDragProject?: ((key: string | null) => void) | undefined;
  draggedProject?: SidebarProjectSnapshot | undefined;
  onDropProject?: ((group: SidebarProjectSnapshot) => void) | undefined;
  onToggle: (group: SidebarProjectSnapshot) => void;
  onOpenOverview: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
    custom?: boolean,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, collapsed, hiddenThreads } = props;
  const artwork = groupPostcard(group);
  const [dragOver, setDragOver] = useState(false);
  const canDrop =
    props.onDragProject &&
    props.draggedProject &&
    props.draggedProject !== group &&
    folderSection(props.draggedProject) === folderSection(group);
  if (dragOver && !canDrop) setDragOver(false);
  const rowId = sidebarFolderRowId(group.projectKey);
  const machine = useEnvironmentMachines().get(group.environmentId) ?? "server";
  const needsVisits = hiddenThreads.some((thread) => thread.lastVisitedAt === undefined);
  const visits = useUiStateStore((state) => (needsVisits ? state.threadLastVisitedAtById : null));
  const hidden = !visits
    ? hiddenThreads
    : hiddenThreads.map((thread) =>
        thread.lastVisitedAt !== undefined
          ? thread
          : {
              ...thread,
              lastVisitedAt:
                visits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
            },
      );
  const dot = resolveSidebarFolderDot(hidden);
  const identities = useEnvironmentIdentities();
  const connected = useConnectedEnvironmentIds();
  const hosts = new Map(
    group.memberProjects.map((member) => [
      member.environmentId,
      projectHostName(member, identities),
    ]),
  );
  const unavailable = [...hosts.keys()].filter((id) => !connected.includes(id));
  const machineLabel = [...hosts.values()].join(", ") || props.machineLabel || group.environmentId;
  const hostStatus =
    unavailable.length === 0
      ? null
      : unavailable.length === hosts.size
        ? gt`Unavailable`
        : gt`${{ count: unavailable.length }} offline`;
  const overview = gt`Overview of ${{ project: group.displayName }}`;
  // The working count speaks for hidden running threads too.
  const hiddenDot = dot?.status === "working" ? null : dot;
  const waiting =
    props.summary ??
    (hiddenDot ? m(HIDDEN_STATUS[hiddenDot.status]({ count: hiddenDot.count })) : null);
  const working =
    props.workingCount > 0 ? m(HIDDEN_STATUS.working({ count: props.workingCount })) : null;
  const summary =
    [waiting, working].filter(Boolean).join(" · ") ||
    gt`${plural(
      { count: props.threadCount },
      {
        one: part`${{ count: props.threadCount }} thread`,
        other: part`${{ count: props.threadCount }} threads`,
      },
    )}`;
  return (
    <li
      data-testid="sidebar-project-folder"
      data-collapsed={collapsed || undefined}
      className="list-none"
    >
      <div
        className="cq-project-header"
        data-postcard={postcardBackground(artwork, group.projectKey)}
        data-project-folder={group.projectKey}
        draggable={!!props.onDragProject}
        onDragStart={(event) => {
          event.dataTransfer.setData(PROJECT_DRAG_TYPE, "");
          event.dataTransfer.effectAllowed = "move";
          props.onDragProject?.(group.projectKey);
        }}
        onDragEnd={() => props.onDragProject?.(null)}
        onDragOver={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragOver(true);
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          setDragOver(false);
        }}
        onDrop={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          setDragOver(false);
          props.onDropProject?.(group);
        }}
        data-thread-move-over={dragOver ? "" : undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
      >
        {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
        <button
          type="button"
          className="cq-project-toggle"
          data-sidebar-row={rowId}
          aria-label={gt`${{ project: group.displayName }} conversations`}
          aria-description={[machineLabel, hostStatus, summary].filter(Boolean).join(" · ")}
          aria-expanded={!collapsed}
          onClick={() => props.onToggle(group)}
        >
          <ChevronRightIcon size={15} aria-hidden />
        </button>
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              className="cq-project-overview"
              data-sidebar-action-for={rowId}
              aria-label={overview}
              aria-description={[machineLabel, hostStatus, group.pinned && gt`Pinned`]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => props.onOpenOverview(group)}
            />
          }
          label={[overview, machineLabel, hostStatus, summary].filter(Boolean).join(" · ")}
        >
          <span data-postcard-line="name">
            <span className="truncate" dir={textDirection(group.displayName)}>
              {group.displayName}
            </span>
            {group.pinned && <PinIcon aria-hidden />}
          </span>
          <span data-postcard-line="about">
            <EnvironmentMachineIcon kind={machine} className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{machineLabel}</span>
            {(hostStatus || waiting || working) && (
              <span data-postcard-counts="" className="truncate">
                {(hostStatus || waiting) && (
                  <span data-postcard-status={hiddenDot?.status}>· {hostStatus ?? waiting}</span>
                )}
                {working && <span data-postcard-status="working">· {working}</span>}
              </span>
            )}
          </span>
        </SharedTooltipTrigger>
        <button
          type="button"
          className="cq-project-more"
          data-sidebar-action-for={rowId}
          aria-label={gt`Project actions for ${{ project: group.displayName }}`}
          aria-haspopup="dialog"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            props.onContextMenu(
              group,
              { x: rect.right, y: rect.top },
              contextMenuSourceOf(event),
              true,
            );
          }}
        >
          <EllipsisIcon size={16} aria-hidden />
        </button>
      </div>
      {props.isNew && !collapsed ? (
        // Stacked, so neither the note nor the action is cut short at the sidebar's width; lined up
        // with the project's name.
        <div
          data-testid="sidebar-project-folder-empty"
          className="flex flex-col items-start gap-1.5 ps-7 pe-3 pt-2.5 pb-3 text-xs text-sidebar-muted-foreground"
        >
          <span>{gt`No conversations yet`}</span>
          <Button
            data-sidebar-action-for={rowId}
            size="xs"
            variant="outline"
            onClick={() => props.onOpenOverview(group)}
          >
            <LayoutListIcon aria-hidden />
            {gt`Open overview`}
          </Button>
        </div>
      ) : null}
    </li>
  );
});
