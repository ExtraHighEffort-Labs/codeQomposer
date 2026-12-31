import {
  type EarlierRoleChat,
  earlierRoleChats,
  needsAttention,
  roleActivity,
  type RoleActivity,
  splitRoles,
  studioRoleActivity,
  type StudioRoleActivity,
} from "@t3tools/client-runtime/state/role-cards";
import type { EnvironmentId, ProjectId, ProjectRole, ThreadId } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronRightIcon,
  EllipsisIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { useFeatures } from "~/state/features";
import { textDirection } from "~/textDirection";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { EarlierChatMark } from "./RoleEarlierChats";
import { type RolesControl, useRoleArchive, useRoleEditor } from "./RoleEditor";
import { RoleAvatar } from "./RoleIdentity";
import { useRoleModelLabel } from "./RoleModelLabel";
import { useProjectShells, useRoleChats } from "./useRoleChats";
import { useRoles } from "./useRoles";

interface TeamRosterProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId?: ThreadId;
  readonly sidebar?: boolean;
  readonly label?: string;
  /** Tells this team from the others on screen for people who can't see where it sits. */
  readonly place?: string | undefined;
}

/** A project's roles. Every project has its own, and a new one starts empty. */
export function TeamRoster(props: TeamRosterProps) {
  const features = useFeatures(props.environmentId);
  return features.roles ? (
    <ProjectRoster key={JSON.stringify([props.environmentId, props.projectId])} {...props} />
  ) : null;
}

function ProjectRoster({
  environmentId,
  projectId,
  threadId,
  sidebar,
  label,
  place,
}: TeamRosterProps) {
  const gt = useGT();
  const roles = useRoles({
    environmentId,
    projectId,
    ...(threadId && !sidebar ? { threadId } : {}),
  });
  const editor = useRoleEditor({ environmentId, projectId, roles });
  const archive = useRoleArchive(roles);
  const chats = useRoleChats(environmentId, roles);
  const shells = useProjectShells(environmentId, projectId);
  const { studioRoom } = useFeatures(environmentId);
  const { team } = roles;
  const bindings = team?.bindings ?? [];
  // An open earlier chat has no row of its own, so its role stands for it. A Studio Room thread
  // does have one in Chats while the room is off.
  const openRoleId = bindings.find(
    (binding) => binding.threadId === threadId && (studioRoom || !binding.studio),
  )?.roleId;
  const { active, archived } = splitRoles(team);
  return (
    <section aria-label={place ? gt`Team, ${{ project: place }}` : gt`Team`} className="min-w-0">
      <div className="flex min-h-7 items-center justify-between gap-2 ps-2">
        <h2 className="min-w-0 truncate text-xs font-semibold text-muted-foreground">
          {gt`Team`}
          {label && (
            <>
              {" "}
              ·{" "}
              <SharedTooltipTrigger label={label} render={<bdi />}>
                {label}
              </SharedTooltipTrigger>
            </>
          )}
        </h2>
        {roles.canManage && team && (
          <Button size="compact" variant="ghost-muted" onClick={() => editor.edit(null)}>
            <PlusIcon aria-hidden="true" />
            {gt({ context: "adds a role to the project's team" })`Role`}
          </Button>
        )}
      </div>
      {active.length > 0 && (
        <ul className="grid grid-cols-1 gap-0.5">
          {active.map((role) => (
            <RoleCard
              key={role.id}
              environmentId={environmentId}
              role={role}
              roles={roles}
              activity={roleActivity(role, bindings, shells)}
              earlier={earlierRoleChats(role, bindings, shells).filter(needsAttention)}
              room={studioRoom ? studioRoleActivity(role, bindings, shells) : null}
              current={openRoleId === role.id}
              place={place}
              onRestoreChat={(chat) => void chats.restore(role, chat, role.primaryThreadId)}
              onReset={(status) => void chats.reset(role, status)}
              onEdit={() => editor.edit(role)}
              onArchive={() => void archive(role)}
            />
          ))}
        </ul>
      )}
      {!sidebar && team && active.length === 0 && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {gt`No roles yet. Add a specialist that remembers how you like to work.`}
        </p>
      )}
      {!team && !roles.error && (
        <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
          {gt`Loading team…`}
        </p>
      )}
      {roles.error && (
        <p role="alert" className="px-2 py-1 text-xs text-destructive-foreground wrap-anywhere">
          {roles.error}
        </p>
      )}
      {archived.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group/archived flex min-h-7 w-full items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-10">
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3 transition-transform duration-(--motion-turn) group-data-panel-open/archived:rotate-90"
            />
            {gt`Archived roles (${{ count: archived.length }})`}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <ul className="grid grid-cols-1 gap-0.5">
              {archived.map((role) => (
                <li key={role.id} className="flex min-w-0 items-center gap-2 py-0.5 ps-2">
                  <RoleAvatar role={role} />
                  <span
                    dir="auto"
                    className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                  >
                    {role.name}
                  </span>
                  {roles.canManage && (
                    <SharedTooltipTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt`Restore ${{ role: role.name }}`}
                          disabled={roles.busy}
                          onClick={() =>
                            void roles.archive({
                              projectId,
                              roleId: role.id,
                              expectedRevision: role.revision,
                              archived: false,
                            })
                          }
                        />
                      }
                      label={gt({ context: "brings back an archived role" })`Restore`}
                    >
                      <ArchiveRestoreIcon aria-hidden="true" />
                    </SharedTooltipTrigger>
                  )}
                </li>
              ))}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      )}
      {editor.dialog}
    </section>
  );
}

function RoleStatus({
  role,
  status,
}: {
  readonly role: ProjectRole;
  readonly status: RoleActivity["status"];
}) {
  const gt = useGT();
  const { unread } = role;
  if (unread > 0) {
    const label = gt`${plural(
      { count: unread },
      {
        one: part`${{ count: unread }} unread handoff`,
        other: part`${{ count: unread }} unread handoffs`,
      },
    )}`;
    return (
      <span className="transition-[scale,opacity] duration-(--motion-base) ease-out starting:scale-(--motion-scale) starting:opacity-0">
        <Badge size="sm">
          <span aria-hidden="true" className="tabular-nums">
            {unread}
          </span>
          <span className="sr-only">{label}</span>
        </Badge>
      </span>
    );
  }
  const label =
    status === "working"
      ? gt({ context: "an agent is running" })`Working`
      : status === "needs-you"
        ? gt({ context: "an agent waits for the user" })`Needs you`
        : null;
  return (
    <span className="grid size-4 place-items-center">
      <span
        className={cn(
          "size-1.5 rounded-full transition-colors",
          status === "working" ? "bg-run" : status === "needs-you" ? "bg-you" : "bg-border",
        )}
      />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}

function RoleCard({
  environmentId,
  role,
  roles,
  activity,
  earlier: waiting,
  room,
  current,
  place,
  onRestoreChat,
  onReset,
  onEdit,
  onArchive,
}: {
  readonly environmentId: EnvironmentId;
  readonly role: ProjectRole;
  readonly roles: RolesControl;
  readonly activity: RoleActivity;
  /** Earlier chats that still have something going on. */
  readonly earlier: ReadonlyArray<EarlierRoleChat>;
  /** The role's Studio Room thread, while it has something going on. */
  readonly room: StudioRoleActivity | null;
  readonly current: boolean;
  readonly place: string | undefined;
  readonly onRestoreChat: (threadId: ThreadId) => void;
  readonly onReset: (status: RoleActivity["status"]) => void;
  readonly onEdit: () => void;
  readonly onArchive: () => void;
}) {
  const gt = useGT();
  const model = useRoleModelLabel(environmentId, role.projectId, role.modelSelection);
  const { threadId } = activity;
  const continuing = threadId !== null || activity.resumeOnHost;
  const { busy, canManage, canOperate } = roles;
  // An archived chat opens only once it is the role's chat again.
  const canRestoreChat = canOperate && role.memoryPath !== undefined;
  const earlier = waiting.filter((chat) => !chat.archived || canRestoreChat);
  const actions = canOperate || canManage || earlier.length > 0 || room !== null;
  const roomWaits = room !== null && (room.status === "needs-you" || room.pendingHandoffs > 0);
  const statuses = [activity.status, room?.status];
  const status =
    roomWaits || activity.status === "needs-you"
      ? "needs-you"
      : statuses.includes("working")
        ? "working"
        : "idle";
  const roomHint =
    room?.status === "needs-you"
      ? gt`Needs you in Studio Room`
      : room && room.pendingHandoffs > 0
        ? gt`Handoff waiting in Studio Room`
        : room
          ? gt`Working in Studio Room`
          : null;
  const earlierHint = earlier.some((chat) => chat.status === "needs-you")
    ? gt`Earlier chat needs you`
    : earlier.some((chat) => chat.pendingHandoffs > 0)
      ? gt`Handoff waiting in an earlier chat`
      : earlier.some((chat) => chat.unread > 0)
        ? gt`Unread handoff in an earlier chat`
        : earlier.length > 0
          ? gt`Earlier chat is working`
          : null;
  const hint = roomWaits ? roomHint : (earlierHint ?? roomHint);

  function openChat() {
    if (busy) return;
    if (threadId) void roles.visit(role.id, threadId);
    else if (canOperate) void roles.open(role.id);
  }

  return (
    <li
      className={cn(
        "group/role relative flex min-w-0 items-center gap-1 rounded-lg pe-1.5 transition-colors hover:bg-accent",
        current && "bg-accent",
      )}
    >
      {current && (
        <span
          aria-hidden="true"
          className="absolute inset-y-2 start-0 w-0.5 rounded-full bg-primary transition-[scale,opacity] duration-(--motion-base) ease-out starting:scale-y-(--motion-scale) starting:opacity-0"
        />
      )}
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        aria-description={
          continuing ? gt`Opens this role's chat` : gt`Starts a chat with this role`
        }
        aria-disabled={busy || undefined}
        disabled={!threadId && !canOperate}
        className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-1 ps-2 text-start transition-[scale] duration-(--motion-quick) after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring active:scale-(--motion-press) disabled:cursor-default pointer-coarse:min-h-11"
        onClick={openChat}
      >
        <RoleAvatar role={role} current={current} />
        <span className="min-w-0 flex-1">
          <span dir="auto" className="block truncate text-xs font-semibold text-foreground">
            {role.name}
          </span>
          <span className="block truncate text-2xs text-muted-foreground">
            {hint && <span className="font-medium text-foreground">{hint} · </span>}
            <bdi>{model}</bdi>
          </span>
        </span>
        {role.unread > 0 && <RoleStatus role={role} status={status} />}
      </button>
      {role.unread === 0 && (
        <span
          className={cn(
            "pointer-events-none shrink-0 transition-opacity",
            actions &&
              "not-any-pointer-coarse:absolute not-any-pointer-coarse:end-1.5 not-any-pointer-coarse:group-focus-within/role:opacity-0 not-any-pointer-coarse:group-hover/role:opacity-0 not-any-pointer-coarse:group-has-data-popup-open/role:opacity-0",
          )}
        >
          <RoleStatus role={role} status={status} />
        </span>
      )}
      {actions && (
        <div className="relative flex shrink-0 items-center transition-opacity not-any-pointer-coarse:opacity-0 group-focus-within/role:opacity-100 group-hover/role:opacity-100 has-data-popup-open:opacity-100">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={
                    place
                      ? gt`More actions for ${{ role: role.name }} in ${{ project: place }}`
                      : gt`More actions for ${{ role: role.name }}`
                  }
                />
              }
            >
              <EllipsisIcon aria-hidden="true" />
            </MenuTrigger>
            <MenuPopup align="end">
              {(threadId || canOperate) && (
                <MenuItem disabled={busy} onClick={openChat}>
                  <MessageSquareIcon aria-hidden="true" />
                  {continuing ? gt`Continue chat` : gt`Start chat`}
                </MenuItem>
              )}
              {room && (
                <MenuItem onClick={() => void roles.jump(room.threadId)}>
                  <MessageSquareIcon aria-hidden="true" />
                  {gt`Open Studio Room chat`}
                </MenuItem>
              )}
              {canOperate && role.memoryPath && role.primaryThreadId && (
                <MenuItem disabled={busy} onClick={() => onReset(activity.status)}>
                  <RotateCcwIcon aria-hidden="true" />
                  {gt`Archive & reset chat`}
                </MenuItem>
              )}
              {earlier.length > 0 && (
                <MenuGroup>
                  <MenuGroupLabel>{gt`Earlier chats`}</MenuGroupLabel>
                  {earlier.map((chat) => (
                    <MenuItem
                      key={chat.threadId}
                      disabled={chat.archived && busy}
                      onClick={() =>
                        chat.archived
                          ? onRestoreChat(chat.threadId)
                          : void roles.jump(chat.threadId)
                      }
                    >
                      {chat.archived && <ArchiveRestoreIcon aria-hidden="true" />}
                      <span className="grid max-w-48 min-w-0">
                        <span dir={textDirection(chat.title)} className="truncate">
                          {chat.title || gt`Untitled chat`}
                        </span>
                        {chat.archived && (
                          <span className="text-2xs text-muted-foreground">
                            {gt`Restore as this role's chat`}
                          </span>
                        )}
                      </span>
                      <EarlierChatMark chat={chat} />
                    </MenuItem>
                  ))}
                </MenuGroup>
              )}
              {canManage && (
                <>
                  {(threadId || canOperate || earlier.length > 0 || room) && <MenuSeparator />}
                  <MenuItem onClick={onEdit}>
                    <PencilIcon aria-hidden="true" />
                    {gt`Edit role`}
                  </MenuItem>
                  <MenuItem disabled={busy} onClick={onArchive}>
                    <ArchiveIcon aria-hidden="true" />
                    {gt`Archive role`}
                  </MenuItem>
                </>
              )}
            </MenuPopup>
          </Menu>
        </div>
      )}
    </li>
  );
}
