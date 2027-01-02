import { X } from "lucide-react";
import type { ReactNode } from "react";

/**
 * A tab's icon, which turns into × under the mouse. Not a button, since a row of tabs holds only
 * tabs: the tab itself takes Delete, and the panel's menu closes it by touch or screen reader. A
 * tap here selects the tab.
 */
export function PanelTabCloseButton({
  children,
  onClick,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
}) {
  return (
    <span
      aria-hidden
      data-panel-tab-close
      className="relative flex size-[max(24px,1.5rem)] shrink-0 cursor-pointer items-center justify-center rounded-sm motion-press hover:bg-muted pointer-coarse:pointer-events-none"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
    >
      <span className="relative flex size-3 items-center justify-center group-hover/tab:hidden">
        {children}
      </span>
      <X className="hidden size-3 group-hover/tab:block" />
    </span>
  );
}
