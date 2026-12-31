import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useAtomValue } from "@effect/atom-react";
import type { ProjectRole } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PanelLeftCloseIcon, PanelLeftIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { useRoles } from "../roles/useRoles";
import { Button } from "../ui/button";
import { useSidebar } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { StudioRoom } from "./StudioRoom";
import type { StudioView } from "./studioView";
import "./studio-focus.css";

export function StudioViewSwitch({
  view,
  onChange,
}: {
  readonly view: StudioView;
  readonly onChange: (view: StudioView) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Project page`}
      value={[view]}
      onValueChange={([next]) => {
        if (next === "room" || next === "overview") onChange(next);
      }}
    >
      <ToggleGroupItem value="room">{gt`Room`}</ToggleGroupItem>
      <ToggleGroupItem value="overview">{gt`Overview`}</ToggleGroupItem>
    </ToggleGroup>
  );
}

/** Folds the sidebar away so the Room has the whole window. Phones have no sidebar beside it. */
export function StudioFocusButton() {
  const gt = useGT();
  const { isMobile, open, toggleSidebar } = useSidebar();
  const shortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "sidebar.toggle",
  );
  if (isMobile) return null;
  const label = open ? gt`Focus on the room` : gt`Show sidebar`;
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={shortcut ? `${label} (${shortcut})` : label}
      render={<button type="button" aria-label={label} onClick={toggleSidebar} />}
    >
      {open ? <PanelLeftCloseIcon aria-hidden /> : <PanelLeftIcon aria-hidden />}
      <span>{open ? gt`Focus` : gt`Show sidebar`}</span>
    </SharedTooltipTrigger>
  );
}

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
