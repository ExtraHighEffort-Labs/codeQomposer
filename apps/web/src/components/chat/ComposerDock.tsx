import { useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { ComposerDockContext, STOP_LANDED_CLICK_GUARD_MS } from "./ComposerDockContext";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { LiveComposerDock } from "./LiveComposerDock";
import { IdleStrip, useStripWork, type StripSource } from "./LiveStrip";
import type { LiveTab } from "./liveTimeline.logic";
import "./ComposerDock.css";

type LiveProps = Omit<
  ComponentProps<typeof LiveComposerDock>,
  "stopRef" | "work" | "open" | "onOpenChange" | "initialTab" | "onTabChange"
>;

export function ComposerDock({
  work: source = null,
  live,
  stopped,
  delivery,
  children,
}: {
  work?: StripSource | null;
  live: LiveProps | null;
  stopped: ReactNode;
  delivery: ReactNode;
  children: ReactNode;
}) {
  const [stopHost, setStopHost] = useState<HTMLDivElement | null>(null);
  const stopClick = useRef<{ x: number; y: number; time: number } | null>(null);
  const work = useStripWork(source);
  const thread = source
    ? scopedThreadKey(source.threadRef)
    : `${live?.environmentId}:${live?.projection?.thread.id}`;
  // Held here because each run gets a new strip.
  const [fold, setFold] = useState<{
    thread: string;
    open: boolean;
    tab: LiveTab | null;
  } | null>(null);
  const { open, tab } = fold?.thread === thread ? fold : { open: false, tab: "activity" as const };
  const setOpen = (next: boolean) => setFold({ thread, open: next, tab });
  // Editing a queued message shows the queue it is in.
  const openQueueFor = live?.openQueueFor ?? null;
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if (openedFor !== openQueueFor) {
    setOpenedFor(openQueueFor);
    if (openQueueFor) setOpen(true);
  }
  // Stop is portaled out of the form. Its replacement can occupy the same spot.
  const guardRepeatStop = (event: MouseEvent<HTMLDivElement>) => {
    if (event.detail === 0 || !(event.target instanceof Element)) return;
    const { clientX: x, clientY: y, timeStamp: time } = event;
    if (event.target.closest("[data-dock-stop]")) {
      stopClick.current = { x, y, time };
      return;
    }
    const previous = stopClick.current;
    if (
      previous &&
      stopped &&
      time - previous.time < STOP_LANDED_CLICK_GUARD_MS &&
      Math.abs(x - previous.x) <= 5 &&
      Math.abs(y - previous.y) <= 5 &&
      event.target.closest("[data-composer-dock]")
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const context =
    live || stopped
      ? {
          stopHost: live ? stopHost : null,
          resumeInDock: Boolean(stopped),
        }
      : null;
  return (
    <ComposerDockContext value={context}>
      <div className="relative" onClickCapture={guardRepeatStop}>
        <div data-composer-dock="">
          {live ? (
            <LiveComposerDock
              key={`${thread}:${live.runId}`}
              {...live}
              work={work}
              open={open}
              onOpenChange={setOpen}
              initialTab={tab}
              onTabChange={(next) => setFold({ thread, open, tab: next })}
              stopRef={setStopHost}
            />
          ) : (
            <>
              {work?.busy && (
                <IdleStrip key={thread} work={work} open={open} onOpenChange={setOpen} />
              )}
              {stopped}
            </>
          )}
          {delivery}
        </div>
        {children}
      </div>
    </ComposerDockContext>
  );
}
