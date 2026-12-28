import { patchRole } from "@t3tools/client-runtime/state/role-cards";
import type { ProjectRole, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { openRole } from "./openRole";
import { CADENCE_LABELS } from "./RoleFields";
import { RoleHandoffButton } from "./RoleHandoffs";
import { RoleAvatar } from "./RoleIdentity";
import type { useRoles } from "./useRoles";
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
  const details = [archived, permission, m(CADENCE_LABELS[role.sessionCadence])]
    .filter(Boolean)
    .join(" · ");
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
            aria-label={gt`Role: ${{ role: role.name }}. ${{ details }}. Open role card`}
            onClick={() => openRole(threadRef)}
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

export function RoleHeaderActions({
  threadRef,
  role,
  controls,
}: RoleHeaderProps & { readonly controls: ReturnType<typeof useRoles> }) {
  const gt = useGT();
  const continuous = role.sessionCadence === "continuous";
  const next = continuous ? "fresh-per-task" : "continuous";
  const change = continuous ? gt`Start a fresh chat for each task` : gt`Keep one continuous chat`;
  const label = continuous ? gt`Continuous` : gt`Fresh per task`;
  const action = controls.canManage ? gt`${{ label }}. ${{ change }}` : label;
  return (
    <div data-role-actions="" className="ms-auto flex shrink-0 items-center gap-1">
      <div data-role-cadence="">
        <SharedTooltipTrigger
          label={controls.error ?? (controls.canManage ? change : label)}
          render={
            <Button
              size="sm"
              variant="ghost"
              aria-label={controls.error ? `${action}. ${controls.error}` : action}
              disabled={!controls.canManage || controls.busy}
              onClick={() =>
                void controls.save(
                  {
                    projectId: role.projectId,
                    expectedRevision: role.revision,
                    role: patchRole(role, { sessionCadence: next }),
                  },
                  (description) =>
                    toastManager.add({
                      type: "error",
                      title: gt`Couldn’t change chat cadence`,
                      description,
                    }),
                )
              }
            />
          }
        >
          <span className="text-xs">{label}</span>
        </SharedTooltipTrigger>
      </div>
      <RoleHandoffButton threadRef={threadRef} projectId={role.projectId} inHeader />
    </div>
  );
}
