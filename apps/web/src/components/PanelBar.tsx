import { nextPanelTabIndex } from "@t3tools/client-runtime/state/panel-navigation";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import type { ComponentProps, KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import "./PanelBar.css";

const TAB = '[role="tab"]';

function moveTabFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return;
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>(TAB)];
  const next = nextPanelTabIndex(
    event.key,
    tabs.findIndex((tab) => tab === event.target),
    tabs.length,
    getComputedStyle(event.currentTarget).direction === "rtl",
  );
  if (next === null) return;
  event.preventDefault();
  event.stopPropagation();
  tabs[next]?.focus({ preventScroll: true });
  tabs[next]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The row of tabs. Arrow keys move between them, and Enter or Space opens one. */
export function PanelTabList({ className, ...props }: ComponentProps<"div">) {
  const gt = useGT();
  return (
    <div
      role="tablist"
      aria-label={gt`Panel tabs`}
      onKeyDown={moveTabFocus}
      className={cn("flex h-full w-max min-w-full items-center gap-0.5", className)}
      {...props}
    />
  );
}

/** What a tab draws around its button, which can have controls for the mouse beside it. */
export function PanelTabFrame({
  active,
  className,
  ...props
}: ComponentProps<"div"> & { readonly active: boolean }) {
  return (
    <div
      data-active-tab={active}
      className={cn(
        // Important, as in PanelBar.css: the split chat's stylesheet also sizes these.
        "group/tab relative isolate flex h-7! pointer-coarse:h-9! shrink-0 cursor-pointer items-center gap-0.5! rounded-md text-xs! font-medium! pointer-coarse:text-sm!",
        active
          ? "bg-accent! text-foreground after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-current"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        active &&
          "forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
        className,
      )}
      {...props}
    />
  );
}

/** The tab itself. Its click area fills the frame around it. */
export function PanelTabButton({
  selected,
  focusStop,
  className,
  ...props
}: ComponentProps<"button"> & {
  readonly selected: boolean;
  /** Where the Tab key enters the row: the selected tab, or the first while none is. */
  readonly focusStop: boolean;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      tabIndex={focusStop ? 0 : -1}
      className={cn(
        "flex min-w-0 cursor-pointer items-center gap-1 rounded-md outline-none before:absolute before:inset-0 before:-z-10 before:rounded-md focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-ring",
        className,
      )}
      {...props}
    />
  );
}

/** The bar's one close button. */
export function PanelCloseButton({
  label,
  onClick,
}: {
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={label}
      render={<Button size="icon-sm" variant="ghost-muted" aria-label={label} onClick={onClick} />}
    >
      <XIcon aria-hidden />
    </SharedTooltipTrigger>
  );
}
