import type {
  ModelSelection,
  ProjectId,
  ProjectRole,
  RuntimeMode,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { BookOpenIcon, CpuIcon, EyeIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useFeatures } from "~/state/features";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { openKnowledge } from "../knowledge/openKnowledge";
import { useBuiltInNotes } from "../knowledge/useKnowledgePanel";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openRole } from "./openRole";
import { RoleAvatar } from "./RoleIdentity";
import { useRoleModelLabel } from "./RoleModelLabel";
import { useRoles } from "./useRoles";

export interface RoleWelcomeProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly selection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
}

export function RoleWelcome({ children, ...props }: RoleWelcomeProps & { children: ReactNode }) {
  const { role } = useRoles({ ...props.threadRef, projectId: props.projectId });
  return role && !role.archived ? <Welcome {...props} role={role} /> : children;
}

function Welcome({
  threadRef,
  selection,
  runtimeMode,
  role,
}: RoleWelcomeProps & { role: ProjectRole }) {
  const gt = useGT();
  const m = useMessages();
  const features = useFeatures(threadRef.environmentId);
  const builtInNotes = useBuiltInNotes(threadRef.environmentId, role.projectId);
  const knowledge = features.knowledge && builtInNotes;
  const model = useRoleModelLabel(threadRef.environmentId, role.projectId, selection);
  const readOnly = role.permissionMode === "read-only";
  const ModeIcon = readOnly ? EyeIcon : runtimeModeConfig[runtimeMode].icon;
  const permission = readOnly
    ? gt({ context: "permission mode, agent cannot change files" })`Read-only`
    : m(runtimeModeConfig[runtimeMode].label);
  const openLabel = knowledge ? gt`Open role file in Knowledge` : gt`Open role card`;
  return (
    <div
      data-role-welcome=""
      className="flex max-h-full min-w-0 flex-col items-center gap-3 overflow-y-auto scrollbar-gutter-both px-4 py-3 text-center"
    >
      <h3 className="flex max-w-full items-center gap-2 text-xl font-semibold text-balance">
        <RoleAvatar role={role} current size="lg" />
        <bdi className="min-w-0 wrap-anywhere">{role.name}</bdi>
      </h3>
      <div className="flex max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <CpuIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="sr-only">{gt`Model`}</span>
          <bdi className="min-w-0 wrap-anywhere">{model}</bdi>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <ModeIcon aria-hidden className="size-3.5" />
          <span className="sr-only">{gt`Permissions`}</span>
          {permission}
        </span>
      </div>
      <SharedTooltipTrigger
        label={openLabel}
        render={
          <Button
            variant="outline"
            size="sm-multiline"
            onClick={() =>
              knowledge ? openKnowledge(threadRef, role.rolePath) : openRole(threadRef)
            }
          />
        }
      >
        <BookOpenIcon aria-hidden />
        <code dir="ltr" className="min-w-0 font-mono text-xs wrap-anywhere">
          {role.rolePath}
        </code>
      </SharedTooltipTrigger>
    </div>
  );
}
