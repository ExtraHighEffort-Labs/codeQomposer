import { useGT } from "gt-react";
import {
  FileDiffIcon,
  MonitorIcon,
  PenToolIcon,
  SlidersHorizontalIcon,
  SquareMenuIcon,
  type LucideIcon,
} from "lucide-react";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { PanelLayoutControls, type PanelLayoutControlsProps } from "./PanelLayoutControls";

interface PaneToggle {
  readonly open: boolean;
  /** Undefined where this chat cannot show the pane now. */
  readonly onToggle: (() => void) | undefined;
}

export interface ChatHeaderPanesProps {
  /** Undefined without Design Mode. */
  readonly design: PaneToggle | undefined;
  readonly preview: PaneToggle;
  readonly diff: PaneToggle;
  readonly layout: PanelLayoutControlsProps;
  /** True beside an open right panel, whose own bar has the terminal and panel controls. */
  readonly split: boolean;
}

function PaneButton({
  label,
  tooltip = label,
  icon: Icon,
  open,
  onToggle,
  details,
}: PaneToggle & {
  readonly label: string;
  readonly tooltip?: string;
  readonly icon: LucideIcon;
  /** The details toggle: a popover of them hangs from it, and its handle opens and closes that. */
  readonly details?: { readonly handle: PanelLayoutControlsProps["threadPanelPopoverHandle"] };
}) {
  const toggle = (
    <Toggle
      size="segmented"
      variant="segmented"
      aria-label={label}
      pressed={open}
      disabled={onToggle === undefined}
      onPressedChange={details?.handle ? undefined : onToggle}
    >
      <Icon aria-hidden data-pane-icon="" />
      <span data-pane-label="">{label}</span>
    </Toggle>
  );
  return (
    <SharedTooltipTrigger
      render={
        <span className="flex shrink-0" data-thread-panel-toggle={details ? "" : undefined} />
      }
      label={tooltip}
      side="bottom"
    >
      {details?.handle ? <PopoverTrigger handle={details.handle} render={toggle} /> : toggle}
    </SharedTooltipTrigger>
  );
}

function Panes({ design, preview, diff, layout, split }: ChatHeaderPanesProps) {
  const gt = useGT();
  const shortcut = layout.threadPanelShortcutLabel;
  return (
    <div data-chat-panes="">
      <div
        role="group"
        aria-label={gt`Panes`}
        className="isolate flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
      >
        {design && (
          <PaneButton
            {...design}
            label={gt({ context: "right panel tab: visual prototype" })`Design`}
            icon={PenToolIcon}
          />
        )}
        <PaneButton {...preview} label={gt`Preview`} icon={MonitorIcon} />
        <PaneButton {...diff} label={gt`Diff`} icon={FileDiffIcon} />
        <PaneButton
          label={gt`Details`}
          tooltip={
            shortcut ? gt`Toggle thread details (${{ shortcut }})` : gt`Toggle thread details`
          }
          icon={SquareMenuIcon}
          open={layout.threadPanelOpen}
          onToggle={layout.onToggleThreadPanel}
          details={{
            handle:
              layout.threadPanelPresentation === "popover"
                ? layout.threadPanelPopoverHandle
                : undefined,
          }}
        />
      </div>
      {!split && <PanelLayoutControls {...layout} showThreadPanelControl={false} />}
    </div>
  );
}

/** The chat's panes, in the header where they fit and behind one button where they do not. */
export function ChatHeaderPanes({
  compact,
  ...panes
}: ChatHeaderPanesProps & { readonly compact: boolean }) {
  const gt = useGT();
  const label = gt`Workspace panel`;
  if (!compact) return <Panes {...panes} />;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button size="icon-sm" variant="ghost" aria-label={label} data-thread-panel-toggle="" />
        }
      >
        <SlidersHorizontalIcon aria-hidden />
      </PopoverTrigger>
      <PopoverPopup align="end" padding="compact" touchBackdrop>
        <Panes {...panes} />
      </PopoverPopup>
    </Popover>
  );
}
