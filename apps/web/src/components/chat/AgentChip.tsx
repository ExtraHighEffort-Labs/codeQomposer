import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

export type AgentRole = "implementer" | "reviewer" | "planner";

export function useAgentRoleLabel(role: AgentRole | undefined) {
  const gt = useGT();
  return role === "implementer"
    ? gt`Implementer`
    : role === "reviewer"
      ? gt`Reviewer`
      : role === "planner"
        ? gt`Planner`
        : null;
}

/**
 * Who did something, with the part they had in it written out. A reviewer's chip is outlined with an
 * inked role, so it cannot be read as the implementer's.
 */
export function AgentChip(props: {
  /** Left off where no part is recorded, such as an ordinary reply. */
  role?: AgentRole | undefined;
  agent: string;
  model?: string | null | undefined;
  className?: string;
}) {
  const role = useAgentRoleLabel(props.role);
  return (
    <span
      className={cn("mh-agent-chip", props.className)}
      data-agent-role={props.role ?? undefined}
    >
      {role !== null ? <span className="mh-agent-chip-role">{role}</span> : null}
      <span className="mh-agent-chip-agent">{props.agent}</span>
      {props.model ? <span className="mh-agent-chip-model">{props.model}</span> : null}
    </span>
  );
}
