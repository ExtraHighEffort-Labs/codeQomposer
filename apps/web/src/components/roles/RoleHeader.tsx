import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectRole, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openRole } from "./openRole";
import { RoleMessageButton } from "./RoleMessageDialog";
import { RoleAvatar } from "./RoleIdentity";
import { useRoles } from "./useRoles";
import "./role-handoffs.css";

interface RoleHeaderProps {
  readonly threadRef: ScopedThreadRef;
  readonly role: ProjectRole;
}

export function RoleHeaderBadge({
  threadRef,
  role,
  showName,
}: RoleHeaderProps & { readonly showName: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const permission =
    role.permissionMode === "read-only"
      ? gt({ context: "permission mode, agent cannot change files" })`Read-only`
      : m(runtimeModeConfig[role.permissionMode].label);
  const archived = role.archived ? gt`Archived` : null;
  const details = [archived, permission].filter(Boolean).join(" · ");
  return (
    <div data-role-badge="" className="min-w-0 shrink-0">
      <SharedTooltipTrigger
        label={
          <>
            <bdi>{role.name}</bdi> · {details}
          </>
        }
        render={
          <Button
            size="compact"
            variant="ghost"
            // Its name changes with the role, so the panel sheet finds it by id to return focus.
            id={`role-badge-${scopedThreadKey(threadRef)}`}
            aria-label={gt`Role: ${{ role: role.name }}. ${{ details }}. Open role card`}
            onClick={({ currentTarget }) => {
              // Safari leaves a clicked button unfocused.
              currentTarget.focus({ preventScroll: true });
              openRole(threadRef);
            }}
          />
        }
      >
        <RoleAvatar role={role} current />
        {archived && <span className="text-xs text-muted-foreground">{archived}</span>}
        {showName && (
          <span data-role-header-name="" dir="auto" className="max-w-36 truncate text-xs">
            {role.name}
          </span>
        )}
      </SharedTooltipTrigger>
    </div>
  );
}

export function RoleHeaderActions({ threadRef, role }: RoleHeaderProps) {
  const { chatArchived } = useRoles({ ...threadRef, projectId: role.projectId });
  // The host takes handoffs from open chats only.
  if (chatArchived) return null;
  return (
    <div data-role-actions="" className="ms-auto flex shrink-0 items-center">
      <RoleMessageButton threadRef={threadRef} projectId={role.projectId} inHeader />
    </div>
  );
}
