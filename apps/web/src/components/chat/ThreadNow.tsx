import type { ScopedThreadRef } from "@t3tools/contracts";
import { CircleAlertIcon, RefreshCwIcon } from "lucide-react";
import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { ThreadSyncPhase } from "@t3tools/client-runtime/state/threads";

import { useThreadLoadFailure } from "../../state/threads";
import { observeResize } from "~/lib/observeResize";
import { threadSyncLabel } from "../../threadSync";
import { LiveRecovery } from "./LiveRecovery";
import { cn } from "~/lib/utils";
import { useGT, useMessages } from "gt-react";

interface ThreadNowDisclosureState {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly panelId: string;
}

const ThreadNowDisclosureContext = createContext<ThreadNowDisclosureState | null>(null);

export function useThreadNowDisclosure(): ThreadNowDisclosureState {
  const ctx = use(ThreadNowDisclosureContext);
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const fallbackPanelId = useId();
  return ctx ?? { open: fallbackOpen, setOpen: setFallbackOpen, panelId: fallbackPanelId };
}

/** A line of thread state for the end of the timeline. */
export interface ThreadNowItem {
  readonly id: string;
  readonly recovery?: boolean;
  readonly meta?: ReactNode;
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
  readonly details?: ReactNode;
}

/** Matches ThreadStatusLine, so every line at the end of the timeline reads as one family. */
const lineClassName = cn(
  "chat-content-lane mh-status-line [&_svg]:size-3.5 [&_svg]:shrink-0",
  // Inline actions keep their text size but get a finger-sized hit area on touch.
  "pointer-coarse:[&_[data-slot=inline-button]]:relative pointer-coarse:[&_[data-slot=inline-button]]:after:absolute pointer-coarse:[&_[data-slot=inline-button]]:after:-inset-x-1.5 pointer-coarse:[&_[data-slot=inline-button]]:after:-inset-y-3.5",
  "transition-opacity duration-(--motion-quick) ease-out starting:opacity-0 motion-reduce:transition-none",
);

/** One line of thread state at the end of the timeline: icon, title, detail, then actions. */
function ThreadNowLine({
  item,
  announce = false,
}: {
  readonly item: ThreadNowItem;
  /** Announces the line when it appears; only for something that needs the user. */
  readonly announce?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const textRef = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows whether the text fits, and new text can overflow without a resize; actions that only repeat the text show when it does not fit
  useLayoutEffect(() => {
    const text = textRef.current;
    if (!text) return;
    const measure = () =>
      text.parentElement?.toggleAttribute("data-text-cut-off", text.scrollWidth > text.clientWidth);
    measure();
    return observeResize(text, measure);
  });
  if (item.recovery) {
    return (
      <div className="chat-content-lane" data-thread-now-line="true">
        <LiveRecovery
          role={announce ? "alert" : "status"}
          title={item.title}
          icon={item.icon}
          description={item.description}
          actions={item.actions}
          meta={item.meta}
        />
      </div>
    );
  }
  return (
    <ThreadNowDisclosureContext value={{ open, setOpen, panelId }}>
      <div className="mx-auto w-full max-w-(--chat-content-max-width)">
        <div
          className={cn(lineClassName, "items-baseline", open && item.details && "pb-0.5")}
          data-thread-now-line="true"
        >
          <span aria-hidden className="mh-act-icon self-center">
            {item.icon}
          </span>
          {/* Actions stay outside the alert: their timer would be announced every second. */}
          <span
            role={announce ? "alert" : undefined}
            dir="auto"
            ref={textRef}
            className="min-w-0 truncate"
          >
            {item.title}
            {item.description ? (
              <>
                {" "}
                <span className="ms-0.5 text-muted-foreground">{item.description}</span>
              </>
            ) : null}
          </span>
          {item.actions ? (
            <span className="ms-1.5 flex shrink-0 items-baseline gap-2.5">{item.actions}</span>
          ) : null}
        </div>
        {item.details}
      </div>
    </ThreadNowDisclosureContext>
  );
}

/** One line of sync status. Messages that failed to load offer a retry, which stays clickable. */
export function ThreadSyncStatus({
  phase,
  threadRef,
}: {
  readonly phase: ThreadSyncPhase;
  /** The thread whose messages are loading, so a failed load can say so and offer a retry. */
  readonly threadRef: ScopedThreadRef | null;
}) {
  const m = useMessages();
  const gt = useGT();
  // Mounted only while messages load, so following the thread here costs nothing once they show.
  const load = useThreadLoadFailure(threadRef?.environmentId ?? null, threadRef?.threadId ?? null);
  if (phase === "loading" && load.failed) {
    return (
      <div className="chat-content-lane pointer-events-auto" data-thread-load-failed="true">
        <LiveRecovery
          role="alert"
          title={gt`Messages could not be loaded.`}
          actions={
            <button type="button" className="cq-recovery-primary" onClick={load.retry}>
              <RefreshCwIcon size={15} aria-hidden />
              {gt`Try again`}
            </button>
          }
        />
      </div>
    );
  }
  return (
    <div
      className={cn(lineClassName, "pb-0")}
      role={phase === "failed" ? "alert" : "status"}
      data-composer-sync-status={phase}
    >
      <span aria-hidden className="mh-act-icon">
        {phase === "failed" ? <CircleAlertIcon /> : <RefreshCwIcon />}
      </span>
      <span className="truncate">{threadSyncLabel(phase, m)}</span>
    </div>
  );
}

/**
 * What the thread is doing now, at the end of the timeline: what needs you, background work,
 * then the goal.
 */
export function ThreadNow({
  attention,
  work,
  goal,
}: {
  /** Something that needs you elsewhere, such as a subagent's question. */
  readonly attention: ThreadNowItem | null;
  readonly work: ThreadNowItem | null;
  readonly goal: ThreadNowItem | null;
}): ReactNode {
  return (
    <>
      {attention ? <ThreadNowLine item={attention} announce /> : null}
      {work ? <ThreadNowLine item={work} /> : null}
      {goal ? <ThreadNowLine item={goal} /> : null}
    </>
  );
}
