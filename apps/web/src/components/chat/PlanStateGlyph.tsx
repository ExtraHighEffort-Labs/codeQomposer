import { type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";

/**
 * One vocabulary of states for plans, checks and reviews. The glyph carries the state's shape and
 * color; callers always print the state's words beside it, so it stays decorative for readers.
 */
export type PlanState =
  | "notStarted"
  | "ready"
  | "queued"
  | "inProgress"
  | "done"
  | "needsReview"
  | "accepted"
  | "passed"
  | "needsWork"
  | "needsAttention"
  | "failed"
  | "paused"
  | "stale"
  | "unavailable";

const RING = <circle cx="8" cy="8" r="5.25" className="stroke-current" />;

const GLYPHS: Record<PlanState, ReactNode> = {
  notStarted: <circle cx="8" cy="8" r="5.25" className="stroke-current" strokeDasharray="2 2.4" />,
  ready: (
    <>
      {RING}
      <circle cx="8" cy="8" r="1.6" className="fill-current" />
    </>
  ),
  queued: (
    <>
      {RING}
      <path d="M8 5.4V8l1.6 1" className="stroke-current" />
    </>
  ),
  inProgress: (
    <>
      <circle cx="8" cy="8" r="5.25" className="stroke-current" opacity="0.28" />
      <path d="M8 2.75A5.25 5.25 0 0 1 13.25 8" className="stroke-current" strokeWidth="1.8" />
    </>
  ),
  done: (
    <>
      {RING}
      <path d="m5.6 8.2 1.7 1.7 3.2-3.5" pathLength={1} className="mh-glyph-tick stroke-current" />
    </>
  ),
  needsReview: (
    <>
      <circle cx="8" cy="8" r="6" className="fill-you stroke-you-line" strokeWidth="1" />
      <circle cx="8" cy="8" r="2" className="fill-you-ink" />
    </>
  ),
  accepted: (
    <>
      <circle cx="8" cy="8" r="6" className="fill-current" />
      <path
        d="m5.3 8.2 1.9 1.9 3.5-3.9"
        pathLength={1}
        className="mh-glyph-tick stroke-card"
        strokeWidth="1.7"
      />
    </>
  ),
  passed: (
    <path
      d="m3.4 8.6 3 3 6.2-6.8"
      pathLength={1}
      className="mh-glyph-tick stroke-current"
      strokeWidth="1.7"
    />
  ),
  needsWork: (
    <>
      {RING}
      <path
        d="M5.4 8.6a2.7 2.7 0 1 0 .8-2.3L5.2 7.2M5.2 5v2.2h2.2"
        className="stroke-current"
        strokeWidth="1.3"
      />
    </>
  ),
  needsAttention: (
    <>
      <path d="M8 2.6 14 13H2z" className="stroke-current" />
      <path d="M8 6.6v3M8 11.2v.1" className="stroke-current" />
    </>
  ),
  failed: (
    <>
      <circle cx="8" cy="8" r="6" className="fill-current" />
      <path d="m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4" className="stroke-card" strokeWidth="1.6" />
    </>
  ),
  paused: (
    <>
      {RING}
      <path d="M6.6 6v4M9.4 6v4" className="stroke-current" />
    </>
  ),
  stale: <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.6v3h-3" className="stroke-current" />,
  unavailable: (
    <>
      {RING}
      <path d="M5.8 8h4.4" className="stroke-current" />
    </>
  ),
};

export function PlanStateGlyph({ state, className }: { state: PlanState; className?: string }) {
  // A change of state is worth seeing; a list that has just opened is not.
  const [first] = useState(state);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      data-mh-state={state}
      ref={state === "inProgress" ? observeVisibleAnimation : undefined}
      className={cn(
        "mh-glyph size-4 shrink-0",
        state === "inProgress" && "mh-glyph-spin",
        className,
      )}
    >
      <g key={state} className={state === first ? undefined : "mh-glyph-changed"}>
        {GLYPHS[state]}
      </g>
    </svg>
  );
}
