import { useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { ComposerDockContext, STOP_LANDED_CLICK_GUARD_MS } from "./ComposerDockContext";
import { LiveComposerDock } from "./LiveComposerDock";
import type { LiveTab } from "./liveTimeline.logic";
import "./ComposerDock.css";

type LiveProps = Omit<
  ComponentProps<typeof LiveComposerDock>,
  "stopRef" | "agentRuns" | "initialTab" | "onTabChange"
>;

export function ComposerDock({
  agentRuns,
  live,
  stopped,
  delivery,
  children,
}: {
  agentRuns?: ReactNode;
  live: LiveProps | null;
  stopped: ReactNode;
  delivery: ReactNode;
  children: ReactNode;
}) {
  const [stopHost, setStopHost] = useState<HTMLDivElement | null>(null);
  const stopClick = useRef<{ x: number; y: number; time: number } | null>(null);
  // Held here because each run gets a new dock.
  const [chosen, setChosen] = useState<{ thread: string; tab: LiveTab | null } | null>(null);
  const thread = `${live?.environmentId}:${live?.projection?.thread.id}`;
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
          {!live && agentRuns}
          {live ? (
            <LiveComposerDock
              key={`${thread}:${live.runId}`}
              {...live}
              initialTab={chosen?.thread === thread ? chosen.tab : null}
              onTabChange={(tab) => setChosen({ thread, tab })}
              agentRuns={agentRuns}
              stopRef={setStopHost}
            />
          ) : (
            stopped
          )}
          {delivery}
        </div>
        {children}
      </div>
    </ComposerDockContext>
  );
}
