import {
  roleActivity,
  type RoleActivity,
  splitRoles,
} from "@t3tools/client-runtime/state/role-cards";
import type { EnvironmentId, ProjectId, ProjectRole, ThreadId } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronRightIcon,
  EllipsisIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";
import { useFeatures } from "~/state/features";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type RolesControl, useRoleArchive, useRoleEditor } from "./RoleEditor";
import { RoleAvatar } from "./RoleIdentity";
import { useRoleModelLabel } from "./RoleModelLabel";
import { useRoles } from "./useRoles";

interface TeamRosterProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId?: ThreadId;
  readonly sidebar?: boolean;
  readonly label?: string;
}

/** A project's roles. Every project has its own, and a new one starts empty. */
export function TeamRoster(props: TeamRosterProps) {
  const features = useFeatures(props.environmentId);
  return features.roles ? (
    <ProjectRoster key={JSON.stringify([props.environmentId, props.projectId])} {...props} />
  ) : null;
}

function ProjectRoster({ environmentId, projectId, threadId, sidebar, label }: TeamRosterProps) {
  const gt = useGT();
  const roles = useRoles({
    environmentId,
    projectId,
    ...(threadId && !sidebar ? { threadId } : {}),
  });
  const editor = useRoleEditor({ environmentId, projectId, roles });
  const archive = useRoleArchive(roles);
  const shells = useQuietThreadShells().filter(
    (shell) => shell.environmentId === environmentId && shell.projectId === projectId,
  );
  const { team } = roles;
  const { active, archived } = splitRoles(team);
  return (
    <section aria-label={gt`Team`} className="min-w-0">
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
              activity={roleActivity(role, team?.bindings ?? [], shells, threadId)}
              current={
                sidebar
                  ? threadId !== undefined && role.primaryThreadId === threadId
                  : roles.role?.id === role.id
              }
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

function RoleStatus({ role, activity }: { role: ProjectRole; activity: RoleActivity }) {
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
    activity.status === "working"
      ? gt({ context: "an agent is running" })`Working`
      : activity.status === "needs-you"
        ? gt({ context: "an agent waits for the user" })`Needs you`
        : null;
  return (
    <span className="grid size-4 place-items-center">
      <span
        className={cn(
          "size-1.5 rounded-full transition-colors",
          activity.status === "working"
            ? "bg-run"
            : activity.status === "needs-you"
              ? "bg-you"
              : "bg-border",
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
  current,
  onEdit,
  onArchive,
}: {
  readonly environmentId: EnvironmentId;
  readonly role: ProjectRole;
  readonly roles: RolesControl;
  readonly activity: RoleActivity;
  readonly current: boolean;
  readonly onEdit: () => void;
  readonly onArchive: () => void;
}) {
  const gt = useGT();
  const model = useRoleModelLabel(environmentId, role.projectId, role.modelSelection);
  const { threadId } = activity;
  const continuing = threadId !== null || activity.resumeOnHost;
  const { busy, canManage, canOperate } = roles;
  const actions = canOperate || canManage;

  function openChat() {
    if (busy) return;
    if (threadId) void roles.jump(threadId);
    else if (canOperate) void roles.open(role.id, false);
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
            <bdi>{model}</bdi>
          </span>
        </span>
        {role.unread > 0 && <RoleStatus role={role} activity={activity} />}
      </button>
      {role.unread === 0 && (
        <span
          className={cn(
            "pointer-events-none shrink-0 transition-opacity",
            actions &&
              "not-any-pointer-coarse:absolute not-any-pointer-coarse:end-1.5 not-any-pointer-coarse:group-focus-within/role:opacity-0 not-any-pointer-coarse:group-hover/role:opacity-0 not-any-pointer-coarse:group-has-data-popup-open/role:opacity-0",
          )}
        >
          <RoleStatus role={role} activity={activity} />
        </span>
      )}
      {actions && (
        <div className="relative flex shrink-0 items-center transition-opacity not-any-pointer-coarse:opacity-0 group-focus-within/role:opacity-100 group-hover/role:opacity-100 has-data-popup-open:opacity-100">
          {canOperate && (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Start a fresh chat with ${{ role: role.name }}`}
                  disabled={busy}
                  onClick={() => void roles.open(role.id, true)}
                />
              }
              label={gt`Fresh chat`}
            >
              <MessageSquarePlusIcon aria-hidden="true" />
            </SharedTooltipTrigger>
          )}
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`More actions for ${{ role: role.name }}`}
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
              {canOperate && (
                <MenuItem disabled={busy} onClick={() => void roles.open(role.id, true)}>
                  <MessageSquarePlusIcon aria-hidden="true" />
                  {gt`Start a fresh chat`}
                </MenuItem>
              )}
              {canManage && (
                <>
                  {(threadId || canOperate) && <MenuSeparator />}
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
