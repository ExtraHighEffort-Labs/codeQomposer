import { createContext, use, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";

import { cn } from "~/lib/utils";

interface ContextSlotValue {
  readonly element: HTMLElement | null;
  readonly attach: (element: HTMLElement | null) => void;
}

/** Where a new conversation's environment, worktree and branch show: inside the card. */
const ContextSlotContext = createContext<ContextSlotValue | null>(null);

function Shell({
  contextRow = false,
  className,
  ...props
}: ComponentProps<"div"> & { contextRow?: boolean }) {
  const [element, attach] = useState<HTMLElement | null>(null);
  return (
    <ContextSlotContext value={{ element, attach }}>
      <div
        data-slot="composer-shell"
        data-context-row={contextRow || undefined}
        className={cn(
          "@container/composer-surface group/composer-surface relative isolate mx-auto w-full max-w-(--chat-content-max-width)",
          "[--chat-composer-glass-surface:var(--card)] [--chat-composer-outline:var(--border)]",
          "[html[data-theme-id]_&]:[--chat-composer-glass-surface:var(--app-theme-surface-raised)] [html[data-theme-id]_&]:[--chat-composer-outline:var(--app-theme-toolbar-border)]",
          className,
        )}
        {...props}
      />
    </ContextSlotContext>
  );
}

function Host({ className, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="composer-host" className={cn("relative z-10 w-full", className)} {...props} />
  );
}

/** The card itself: one hairline that darkens on focus, and the composer shadow. */
export function composerMainSurfaceClassName(className?: string) {
  return cn("mh-composer-card group relative z-10", className);
}

/** Takes the context strip into the card. It stays empty when the thread has no strip. */
function ContextSlot({ className, ...props }: ComponentProps<"div">) {
  const slot = use(ContextSlotContext);
  return (
    <div
      ref={slot?.attach}
      data-slot="composer-context-slot"
      className={cn("empty:hidden", className)}
      {...props}
    />
  );
}

/** Whether the context strip currently sits inside the card, where the row below it has the controls. */
export function useComposerContextInCard(): boolean {
  return use(ContextSlotContext)?.element != null;
}

/** The environment, worktree and branch row, inside the card when it offers a slot and under it otherwise. */
function ContextStrip({ className, ...props }: ComponentProps<"div">) {
  const slot = use(ContextSlotContext)?.element ?? null;
  const strip = (
    <div
      data-slot="composer-context-strip"
      data-in-card={slot !== null || undefined}
      className={cn(
        "group/composer-context relative flex w-full items-center gap-2 overflow-x-clip text-muted-foreground",
        slot === null && "surface-glass px-2 pt-2",
        className,
      )}
      {...props}
    />
  );
  return slot === null ? strip : createPortal(strip, slot);
}

export const ComposerSurface = { Shell, Host, ContextSlot, ContextStrip };
