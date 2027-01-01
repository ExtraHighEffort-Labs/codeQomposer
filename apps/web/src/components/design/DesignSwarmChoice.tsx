import type { ProjectRole, ProposeRoleHandoffInput, RoleHandoff } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { HammerIcon, NetworkIcon } from "lucide-react";
import { useState } from "react";

import { MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuItem, MenuItemLabel } from "../ui/menu";

/** Undefined builds the design directly. */
export type DesignSwarm = ProposeRoleHandoffInput["designSwarm"];

/** The ways a role that can lead a Swarm builds a design. Each opening starts without a pause. */
export function DesignSwarmChoice({
  role,
  onImplement,
}: {
  readonly role: ProjectRole;
  readonly onImplement: (designSwarm: DesignSwarm) => void;
}) {
  const gt = useGT();
  const [pause, setPause] = useState(false);
  return (
    <MenuGroup>
      <MenuGroupLabel dir="auto">@{role.name}</MenuGroupLabel>
      <MenuItem onClick={() => onImplement(undefined)}>
        <HammerIcon aria-hidden />
        <MenuItemLabel>{gt`Implement directly`}</MenuItemLabel>
      </MenuItem>
      <MenuItem onClick={() => onImplement(pause ? "pause-after-spec" : "auto-dispatch")}>
        <NetworkIcon aria-hidden />
        <MenuItemLabel>{gt`Implement with Swarm`}</MenuItemLabel>
      </MenuItem>
      <MenuCheckboxItem
        checked={pause}
        onCheckedChange={setPause}
        aria-description={gt`Review the spec before subagents start.`}
      >
        {gt`Pause after spec`}
      </MenuCheckboxItem>
    </MenuGroup>
  );
}

/** Says on a message that still waits that approving it starts a Swarm. */
export function DesignSwarmNote({ handoff }: { readonly handoff: RoleHandoff }) {
  const gt = useGT();
  if (handoff.designSwarm === undefined) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {handoff.designSwarm === "pause-after-spec"
        ? gt`Builds with a Swarm that pauses after its spec.`
        : gt`Builds with a Swarm.`}
    </p>
  );
}
