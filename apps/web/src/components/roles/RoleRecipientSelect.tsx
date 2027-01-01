import type { ProjectRole } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import type { ComponentProps } from "react";

import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WORKSPACE_LABELS } from "./RoleFields";
import { RoleAvatar } from "./RoleIdentity";

export function RoleRecipient({
  role,
  permissionShown = false,
}: {
  readonly role: ProjectRole;
  /** True where a control beside this already says the role is read-only. */
  readonly permissionShown?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <RoleAvatar role={role} size="xs" />
      <span dir="auto" className="min-w-0 truncate">
        @{role.name}
      </span>
      {!(permissionShown && role.permissionMode === "read-only") && (
        <Badge variant="chip" size="sm">
          {role.permissionMode === "read-only"
            ? gt({ context: "permission mode, agent cannot change files" })`Read-only`
            : m(WORKSPACE_LABELS[role.workspaceMode])}
        </Badge>
      )}
    </span>
  );
}

/** Picks a teammate by picture, name and what they do. */
export function RoleRecipientSelect({
  id,
  label,
  targets,
  target,
  disabled,
  compact = false,
  permissionShown = false,
  error,
  finalFocus,
  onChange,
}: {
  readonly id?: string;
  /** Names the control where no visible label does. */
  readonly label?: string;
  readonly targets: readonly ProjectRole[];
  readonly target: ProjectRole | undefined;
  readonly disabled: boolean;
  readonly compact?: boolean;
  /** Leaves Read-only off the closed control, where one beside it already says so. */
  readonly permissionShown?: boolean;
  /** The id of the message that explains what is wrong with the choice. */
  readonly error?: string | undefined;
  /** What takes focus once the list closes. The trigger when absent. */
  readonly finalFocus?: ComponentProps<typeof SelectPopup>["finalFocus"];
  readonly onChange: (roleId: string) => void;
}) {
  const gt = useGT();
  return (
    <Select
      value={target?.id ?? null}
      disabled={disabled}
      onValueChange={(value) => {
        if (value) onChange(value);
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error}
        {...(compact && { size: "compact", variant: "ghost" })}
      >
        <SelectValue>
          {target ? (
            <RoleRecipient role={target} permissionShown={permissionShown} />
          ) : (
            gt`Choose a role`
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false} finalFocus={finalFocus}>
        {targets.map((role) => (
          <SelectItem key={role.id} value={role.id}>
            <RoleRecipient role={role} />
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
