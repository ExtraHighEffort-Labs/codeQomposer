import { splitRoles } from "@t3tools/client-runtime/state/role-cards";
import type { EnvironmentId, ProjectId, ProjectRole } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { MessageSquarePlusIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useFeatures } from "~/state/features";
import { useRoleEditor } from "../roles/RoleEditor";
import { RoleAvatar } from "../roles/RoleIdentity";
import { useRoles } from "../roles/useRoles";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Roles shown before "Show all", so a large team never pushes the page down. */
const ROLES_SHOWN = 6;

interface Target {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export function ProjectQuickActions({
  environmentId,
  projectId,
  showTeam,
  onNewChat,
}: Target & {
  readonly showTeam: boolean;
  readonly onNewChat: (() => void) | undefined;
}) {
  const gt = useGT();
  const features = useFeatures(environmentId);
  return (
    <div className="mx-(--page-inset) flex min-w-0 flex-wrap items-center gap-2 border-b border-border py-3 empty:hidden">
      {onNewChat && (
        <Button size="sm" onClick={onNewChat}>
          <MessageSquarePlusIcon aria-hidden />
          {gt`New chat`}
        </Button>
      )}
      {features.roles && showTeam && (
        <TeamActions
          key={JSON.stringify([environmentId, projectId])}
          environmentId={environmentId}
          projectId={projectId}
        />
      )}
    </div>
  );
}

function TeamActions({ environmentId, projectId }: Target) {
  const gt = useGT();
  const roles = useRoles({ environmentId, projectId });
  const editor = useRoleEditor({ environmentId, projectId, roles });
  const [showAll, setShowAll] = useState(false);
  const { active } = splitRoles(roles.team);
  // While collapsed, a role with something unread must not be the one that is hidden.
  const shown =
    showAll || active.length <= ROLES_SHOWN
      ? active
      : active
          .toSorted((a, b) => Number(b.unread > 0) - Number(a.unread > 0))
          .slice(0, ROLES_SHOWN);

  function openChat(role: ProjectRole) {
    if (roles.canOperate) void roles.open(role.id);
    else if (role.primaryThreadId) void roles.jump(role.primaryThreadId);
  }

  return (
    <>
      {shown.length > 0 && (
        <ul aria-label={gt`Team`} className="contents">
          {shown.map((role) => (
            <li key={role.id} className="flex max-w-full min-w-0">
              <SharedTooltipTrigger
                label={role.name}
                render={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={roles.busy || (!roles.canOperate && !role.primaryThreadId)}
                    onClick={() => openChat(role)}
                  />
                }
              >
                {/* Pulled in so the picture sits as far from the side as from the top and bottom. */}
                <span className="-ms-1 flex sm:-ms-1.5">
                  <RoleAvatar role={role} size="sm" />
                </span>
                <span dir="auto" className="max-w-40 truncate">
                  {role.name}
                </span>
                {role.unread > 0 && (
                  <Badge size="sm">
                    <span aria-hidden className="tabular-nums">
                      {role.unread}
                    </span>
                    <span className="sr-only">
                      {gt`${plural(
                        { count: role.unread },
                        {
                          one: part`${{ count: role.unread }} unread handoff`,
                          other: part`${{ count: role.unread }} unread handoffs`,
                        },
                      )}`}
                    </span>
                  </Badge>
                )}
              </SharedTooltipTrigger>
            </li>
          ))}
        </ul>
      )}
      {active.length > ROLES_SHOWN && (
        <Button
          size="sm"
          variant="ghost-muted"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? gt`Show fewer roles` : gt`Show all ${{ count: active.length }} roles`}
        </Button>
      )}
      {roles.canManage && roles.team && (
        <Button size="sm" variant="ghost-muted" onClick={() => editor.edit(null)}>
          <PlusIcon aria-hidden />
          {gt`New role`}
        </Button>
      )}
      {!roles.team && !roles.error && (
        <p role="status" className="text-xs text-muted-foreground">
          {gt`Loading team…`}
        </p>
      )}
      {roles.error && (
        <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
          {roles.error}
        </p>
      )}
      {editor.dialog}
    </>
  );
}
