import { type RolePatch, patchRole } from "@t3tools/client-runtime/state/role-cards";
import type { ProjectId, ProjectRole, ScopedThreadRef } from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  ArchiveRestoreIcon,
  BookOpenIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  RefreshCwIcon,
} from "lucide-react";
import { type ReactNode, useId } from "react";

import { useFeatures } from "~/state/features";
import { textDirection } from "~/textDirection";
import { openKnowledge } from "../knowledge/openKnowledge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { type RolesControl, useRoleEditor } from "./RoleEditor";
import {
  CADENCE_LABELS,
  RoleGuidanceStatus,
  RolePermissionSelect,
  WORKSPACE_LABELS,
} from "./RoleFields";
import { RoleHandoffButton } from "./RoleHandoffs";
import { RoleAvatar } from "./RoleIdentity";
import { RoleModelPicker } from "./RoleModelPicker";
import { TeamRoster } from "./TeamRoster";
import { useRoles } from "./useRoles";

interface RolePanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
}

export function RolePanel(props: RolePanelProps) {
  const { environmentId, threadId } = props.threadRef;
  const features = useFeatures(environmentId);
  return features.roles ? (
    <ThreadRole key={JSON.stringify([environmentId, props.projectId, threadId])} {...props} />
  ) : null;
}

function ThreadRole({ threadRef, projectId }: RolePanelProps) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const roles = useRoles({ environmentId, projectId, threadId });
  const { role, team, error } = roles;
  return (
    <section
      aria-label={gt({ context: "panel for a project's agent role" })`Role`}
      className="@container h-full min-h-0 min-w-0 overflow-y-auto overscroll-contain text-sm"
    >
      <div className="grid grid-cols-1 gap-3 p-3 @lg:p-4">
        {error && (
          <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
            {error}
          </p>
        )}
        {role ? (
          <RoleDetail role={role} roles={roles} threadRef={threadRef} projectId={projectId} />
        ) : team ? (
          <>
            <div className="grid grid-cols-1 gap-1 rounded-lg border border-dashed p-4">
              <h2 className="font-semibold">{gt`This chat has no role`}</h2>
              <p className="text-xs text-muted-foreground">
                {gt`Open a role below to work with one of this project's specialists.`}
              </p>
            </div>
            <TeamRoster environmentId={environmentId} projectId={projectId} threadId={threadId} />
          </>
        ) : (
          !error && (
            <p role="status" className="text-muted-foreground">
              {gt`Loading role…`}
            </p>
          )
        )}
      </div>
    </section>
  );
}

function DefaultRow({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 @sm:grid-cols-[8rem_minmax(0,1fr)] @sm:items-center">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 text-sm">{children}</dd>
    </div>
  );
}

function RoleDetail({
  role,
  roles,
  threadRef,
  projectId,
}: RolePanelProps & { readonly role: ProjectRole; readonly roles: RolesControl }) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { environmentId, threadId } = threadRef;
  const features = useFeatures(environmentId);
  const editor = useRoleEditor({ environmentId, projectId, roles });
  const { busy, canManage, canOperate } = roles;
  const { allowedMcpServers, primaryThreadId } = role;
  const locked = busy || !canManage || role.archived;

  const save = (patch: RolePatch) =>
    void roles.save({
      projectId,
      role: patchRole(role, patch),
      expectedRevision: role.revision,
    });

  async function refresh() {
    if (await roles.refresh()) {
      toastManager.add({ type: "success", title: gt`Memory refresh requested` });
    }
  }

  return (
    <>
      <header className="flex min-w-0 items-center gap-2">
        <RoleAvatar role={role} current />
        <h2 dir="auto" className="min-w-0 flex-1 truncate font-semibold">
          {role.name}
        </h2>
        {canManage &&
          (role.archived ? (
            <Button
              size="compact"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void roles.archive({
                  projectId,
                  roleId: role.id,
                  expectedRevision: role.revision,
                  archived: false,
                })
              }
            >
              <ArchiveRestoreIcon aria-hidden="true" />
              {gt({ context: "brings back an archived role" })`Restore`}
            </Button>
          ) : (
            <Button size="compact" variant="outline" onClick={() => editor.edit(role)}>
              <PencilIcon aria-hidden="true" />
              {gt({ context: "button, edits a role" })`Edit`}
            </Button>
          ))}
      </header>
      {role.archived && (
        <p className="text-xs text-muted-foreground">
          {gt`This role is archived. Restore it to change it or start new chats.`}
        </p>
      )}

      {!role.archived && (
        <div className="flex flex-wrap items-center gap-2">
          {primaryThreadId && primaryThreadId !== threadId && (
            <Button
              size="compact"
              variant="outline"
              disabled={busy}
              onClick={() => void roles.jump(primaryThreadId)}
            >
              <MessageSquareIcon aria-hidden="true" />
              {gt`Go to main chat`}
            </Button>
          )}
          {canOperate && (
            <Button
              size="compact"
              variant="outline"
              disabled={busy}
              onClick={() => void roles.open(role.id, true)}
            >
              <MessageSquarePlusIcon aria-hidden="true" />
              {gt`Fresh chat`}
            </Button>
          )}
          <RoleHandoffButton threadRef={threadRef} projectId={projectId} />
        </div>
      )}

      <section
        aria-labelledby={`${id}-instructions`}
        className="grid grid-cols-1 gap-2 rounded-lg border bg-card p-3"
      >
        <h3 id={`${id}-instructions`} className="font-medium">{gt`Standing instructions`}</h3>
        <RoleGuidanceStatus role={role} />
        <div className="flex min-w-0 items-center gap-1 rounded-md bg-muted px-2 py-1">
          <code className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">{role.rolePath}</code>
          {features.knowledge && role.guidanceStatus !== "missing" && (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Open role file in Knowledge`}
                  onClick={() => openKnowledge(threadRef, role.rolePath)}
                />
              }
              label={gt`Open in Knowledge`}
            >
              <BookOpenIcon aria-hidden="true" />
            </SharedTooltipTrigger>
          )}
        </div>
        <div
          role="region"
          aria-labelledby={`${id}-instructions`}
          tabIndex={0}
          dir={textDirection(role.instructions)}
          className="max-h-72 overflow-y-auto rounded-md text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {role.instructions}
        </div>
      </section>

      <section
        aria-labelledby={`${id}-defaults`}
        className="grid grid-cols-1 gap-3 rounded-lg border bg-card p-3"
      >
        <h3 id={`${id}-defaults`} className="font-medium">{gt`Defaults`}</h3>
        <dl className="grid grid-cols-1 gap-3">
          <DefaultRow label={gt`Model`}>
            <RoleModelPicker
              environmentId={environmentId}
              projectId={projectId}
              selection={role.modelSelection}
              disabled={locked}
              onPick={(modelSelection) => save({ modelSelection })}
            />
          </DefaultRow>
          <DefaultRow label={gt`Permissions`}>
            <RolePermissionSelect
              size="sm"
              environmentId={environmentId}
              value={role.permissionMode}
              disabled={locked}
              onChange={(permissionMode) => save({ permissionMode })}
            />
          </DefaultRow>
          <DefaultRow label={gt`Works in`}>{m(WORKSPACE_LABELS[role.workspaceMode])}</DefaultRow>
          <DefaultRow label={gt`Chats`}>{m(CADENCE_LABELS[role.sessionCadence])}</DefaultRow>
          <DefaultRow label={gt`Tool servers`}>
            {role.permissionMode === "read-only"
              ? gt`None (read-only role)`
              : !allowedMcpServers
                ? gt`Everything this project can use`
                : allowedMcpServers.length === 0
                  ? gt({ context: "a role may use no tool servers" })`None`
                  : gt`${plural(
                      { count: allowedMcpServers.length },
                      {
                        one: part`${{ count: allowedMcpServers.length }} server`,
                        other: part`${{ count: allowedMcpServers.length }} servers`,
                      },
                    )}`}
          </DefaultRow>
        </dl>
      </section>

      <section
        aria-label={gt`Project memory`}
        className="grid grid-cols-1 gap-2 rounded-lg border bg-card p-3"
      >
        <label className="flex min-h-8 cursor-pointer items-center gap-3">
          <span className="min-w-0 flex-1 font-medium">{gt`Keep project notes fresh`}</span>
          <Switch
            checked={role.autoRefreshMemory}
            disabled={locked}
            aria-label={gt`Keep project notes fresh`}
            aria-describedby={`${id}-memory`}
            onCheckedChange={(autoRefreshMemory) => save({ autoRefreshMemory })}
          />
        </label>
        <p id={`${id}-memory`} className="text-xs text-muted-foreground">
          {gt`Reads the latest notes at handoffs and before a long chat is compacted.`}
        </p>
        {canOperate && !role.archived && (
          <div>
            <Button size="compact" variant="outline" disabled={busy} onClick={() => void refresh()}>
              <RefreshCwIcon aria-hidden="true" />
              {gt`Refresh now`}
            </Button>
          </div>
        )}
      </section>
      {editor.dialog}
    </>
  );
}
