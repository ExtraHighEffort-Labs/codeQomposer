import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useId } from "react";

import { useAutoCollaborate } from "~/state/autoCollaborate";
import { Switch } from "../ui/switch";

/** Whether this project's teammates hand work to each other unasked. Absent on older hosts. */
export function StudioHandoffMode({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const hintId = useId();
  const control = useAutoCollaborate({ environmentId, projectId });
  if (control === null) return null;
  const { on, managedBy, canEdit, pending, save } = control;
  return (
    <label data-studio-handoff-mode="">
      <Switch
        size="sm"
        checked={on}
        disabled={!canEdit || pending}
        aria-label={gt`Auto-collaborate`}
        aria-describedby={hintId}
        onCheckedChange={save}
      />
      <span>
        {gt`Auto-collaborate`}
        <small id={hintId}>
          {managedBy
            ? gt`Managed by ${{ organization: managedBy }}.`
            : on
              ? gt`Handoffs send themselves`
              : gt`Handoffs ask you first`}
        </small>
      </span>
    </label>
  );
}
