import { RotateCcwIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { ResizableWidthHandlers } from "~/hooks/useResizableWidth";
import { cn } from "~/lib/utils";

interface Props extends Pick<
  ComponentProps<"div">,
  | "tabIndex"
  | "onKeyDown"
  | "onDoubleClick"
  | "aria-valuenow"
  | "aria-valuemin"
  | "aria-valuemax"
  | "aria-controls"
> {
  handlers: ResizableWidthHandlers;
  className?: string;
  label?: string;
}

export function PaneWidthReset({
  label,
  onReset,
  edge,
}: {
  label: string;
  onReset: () => void;
  edge: "left" | "right";
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-pane-width-reset={edge}
            aria-label={label}
            onClick={onReset}
            className="absolute z-40 grid place-items-center rounded-full border border-border bg-card text-muted-foreground shadow-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <RotateCcwIcon aria-hidden size={14} />
          </button>
        }
      />
      <TooltipPopup side={edge}>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function RightPanelResizeHandle({ handlers, className, label, ...separatorProps }: Props) {
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      {...separatorProps}
      className={cn(
        "group absolute inset-y-0 left-0 z-40 w-1 cursor-col-resize touch-none select-none any-pointer-coarse:w-2",
        className,
      )}
      {...handlers}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-0 w-px -translate-x-1/2 bg-transparent transition-colors duration-(--motion-quick) group-hover:bg-border group-focus-visible:bg-primary/60 group-active:bg-primary/60"
      />
    </div>
  );
}
