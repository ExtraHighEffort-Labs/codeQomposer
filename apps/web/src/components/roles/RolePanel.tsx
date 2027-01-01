import { patchRole, roleActivity, type RolePatch } from "@t3tools/client-runtime/state/role-cards";
import { isRoleProviderBlocked } from "@t3tools/client-runtime/state/roles";
import type { ProjectId, ProjectRole, ScopedThreadRef } from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  ArchiveRestoreIcon,
  BookOpenIcon,
  MessageSquareIcon,
  PencilIcon,
  RotateCcwIcon,
} from "lucide-react";
import { type ReactNode, useId } from "react";

import { useFeatures } from "~/state/features";
import { textDirection } from "~/textDirection";
import { openKnowledge } from "../knowledge/openKnowledge";
import { useBuiltInNotes } from "../knowledge/useKnowledgePanel";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { RoleEarlierChats } from "./RoleEarlierChats";
import { type RolesControl, useRoleEditor } from "./RoleEditor";
import { RoleGuidanceStatus, RolePermissionSelect, WORKSPACE_LABELS } from "./RoleFields";
import { RoleAvatar } from "./RoleIdentity";
import { RoleMemorySection } from "./RoleMemorySection";
import { RoleMessageButton } from "./RoleMessageDialog";
import { RoleUnreadMessages } from "./RoleMessageReceipt";
import { RoleModelPicker } from "./RoleModelPicker";
import { TeamRoster } from "./TeamRoster";
import { useProjectShells, useRoleChats } from "./useRoleChats";
import { useRoleModel } from "./useRoleModel";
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
  const builtInNotes = useBuiltInNotes(environmentId, projectId);
  const editor = useRoleEditor({ environmentId, projectId, roles });
  const { busy, canManage, canOperate, chatArchived } = roles;
  const chats = useRoleChats(environmentId, roles);
  const { entry } = useRoleModel(environmentId, projectId, role.modelSelection);
  const { allowedMcpServers, memoryPath, primaryThreadId } = role;
  const { status } = roleActivity(
    role,
    roles.team?.bindings ?? [],
    useProjectShells(environmentId, projectId),
  );
  // A 0.1.1 host can leave the current chat unnamed.
  const earlier = primaryThreadId ? primaryThreadId !== threadId : memoryPath !== undefined;
  const sharedFrom = roles.team?.bindings.find((b) => b.threadId === threadId)?.sharedFrom;
  const locked = busy || !canManage || role.archived;

  const save = (patch: RolePatch) =>
    void roles.save({
      projectId,
      role: patchRole(role, patch),
      expectedRevision: role.revision,
    });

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
          {chatArchived
            ? gt`This role is archived. Its setup, memory and handoffs stay as they are until it is restored.`
            : gt`This role is archived. You can still send messages in this chat. Its setup, memory and handoffs stay as they are until it is restored.`}
        </p>
      )}

      {sharedFrom && (
        <div className="text-xs text-muted-foreground">
          <p>
            {gt`Shared with the team`} <RelativeTime timestamp={sharedFrom} />
          </p>
          <p>{gt`Teammates can't see what came before that, but this role still remembers it.`}</p>
        </div>
      )}

      {!role.archived && earlier && (
        <div className="grid grid-cols-1 gap-2 rounded-lg border border-dashed p-3">
          <p className="text-xs text-muted-foreground">
            {gt`This is an earlier chat. New handoffs go to the role's current chat.`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {(primaryThreadId || canOperate) && (
              <Button
                size="compact"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void (primaryThreadId
                    ? roles.visit(role.id, primaryThreadId)
                    : roles.open(role.id))
                }
              >
                <MessageSquareIcon aria-hidden="true" />
                {primaryThreadId ? gt`Go to the role's chat` : gt`Start chat`}
              </Button>
            )}
            {canOperate && memoryPath && (
              <Button
                size="compact"
                variant="ghost-muted"
                disabled={busy}
                onClick={() => void chats.restore(role, threadId, primaryThreadId)}
              >
                {gt`Use as this role's chat`}
              </Button>
            )}
          </div>
        </div>
      )}

      {!role.archived && (
        <div className="flex flex-wrap items-center gap-2">
          {!chatArchived && <RoleMessageButton threadRef={threadRef} projectId={projectId} />}
          {canOperate && memoryPath && primaryThreadId && !earlier && (
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => void chats.reset(role, status)}
            >
              <RotateCcwIcon aria-hidden="true" />
              {gt`Archive & reset chat`}
            </Button>
          )}
        </div>
      )}

      <RoleUnreadMessages threadRef={threadRef} projectId={projectId} />
      <RoleEarlierChats role={role} roles={roles} threadRef={threadRef} onUse={chats.restore} />

      <section
        aria-labelledby={`${id}-instructions`}
        className="grid grid-cols-1 gap-2 rounded-lg border bg-card p-3"
      >
        <h3 id={`${id}-instructions`} className="font-medium">{gt`Standing instructions`}</h3>
        <RoleGuidanceStatus role={role} />
        <div className="flex min-w-0 items-center gap-1 rounded-md bg-muted px-2 py-1">
          <code dir="ltr" className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">
            {role.rolePath}
          </code>
          {features.knowledge && builtInNotes && role.guidanceStatus !== "missing" && (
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

      {memoryPath && (
        <RoleMemorySection
          key={role.id}
          role={role}
          path={memoryPath}
          threadRef={threadRef}
          canOperate={canOperate}
          locked={locked}
          onAutomatic={(autoRefreshMemory) => save({ autoRefreshMemory })}
        />
      )}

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
              access={role}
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
              readOnlyRefusal={
                entry &&
                role.permissionMode !== "read-only" &&
                isRoleProviderBlocked("read-only", entry.snapshot)
                  ? gt`${{ agent: entry.displayName }} can't keep the project read-only. Choose another model first.`
                  : undefined
              }
              onChange={(permissionMode) => save({ permissionMode })}
            />
          </DefaultRow>
          <DefaultRow label={gt`Works in`}>{m(WORKSPACE_LABELS[role.workspaceMode])}</DefaultRow>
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

      {editor.dialog}
    </>
  );
}
