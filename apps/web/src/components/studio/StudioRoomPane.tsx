import type { ProjectRole } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { ComponentProps } from "react";

import { useRoles } from "../roles/useRoles";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { StudioRoom } from "./StudioRoom";
import "./studio-focus.css";

/** The Room, with each desk leading to its role's own chat. */
export function StudioRoomPane({
  paused,
  onConnections,
  ...props
}: Omit<ComponentProps<typeof StudioRoom>, "onFocusRole" | "roles"> & {
  /** Its machine cannot be reached. The Room keeps its place and takes no input. */
  readonly paused: boolean;
  readonly onConnections: () => void;
}) {
  const gt = useGT();
  const roles = useRoles({ environmentId: props.environmentId, projectId: props.projectId });
  const focusRole = (role: ProjectRole) => {
    if (paused || roles.busy) return;
    if (roles.canOperate) void roles.open(role.id);
    else if (role.primaryThreadId) void roles.jump(role.primaryThreadId);
    else toastManager.add({ type: "info", title: gt`This role has no chat yet` });
  };
  return (
    <main data-studio-page="" aria-label={gt`Project room`}>
      {paused && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm text-muted-foreground"
        >
          {gt`${{ server: props.host ?? props.environmentId }} is unavailable.`}
          <Button size="xs" variant="outline" onClick={onConnections}>
            {gt`Connections`}
          </Button>
        </div>
      )}
      <div data-studio-pane="" inert={paused}>
        <StudioRoom {...props} roles={roles} onFocusRole={focusRole} />
      </div>
    </main>
  );
}
