import { memo, useId, useState } from "react";

import {
  advanceWelcomeArt,
  startWelcomeArt,
  type WelcomeArtMood,
} from "../../onboarding/welcomePage.logic";
import { CableArt } from "../chat/CableArt";

/**
 * The Northwind cableway at the top of Welcome and of the recovery screen. Decorative: it is
 * hidden from assistive technology, so every status it hints at is also in the text beside it.
 * `mood` null means a check is running and keeps the last settled picture.
 */
export function WelcomeArt({
  surface,
  mood,
  workspace,
}: {
  readonly surface: "welcome" | "recovery";
  readonly mood: WelcomeArtMood | null;
  // A confirmed workspace's identity (machine plus folder), or null.
  readonly workspace: string | null;
}) {
  const [seen, setSeen] = useState(() => startWelcomeArt(mood, workspace));
  const shown = advanceWelcomeArt(seen, mood, workspace);
  if (shown !== seen) setSeen(shown);
  return (
    <div
      className="s2-d01"
      data-stage2="D01"
      data-surface={surface}
      data-mood={shown.mood}
      data-workspace={shown.workspace ? "confirmed" : "none"}
      data-cue={shown.cue || undefined}
      aria-hidden="true"
    >
      <Picture
        scene={shown.mood === "ready" ? "access" : shown.workspace ? "project" : "team"}
        mood={shown.mood}
        pulse={shown.cues}
      />
    </div>
  );
}

// Typing and polling bring new props with the same picture, so nothing below re-renders for them.
// Each cue bumps `pulse`, which redraws CableArt's moving parts once so the cue plays from its start.
const Picture = memo(function Picture({
  scene,
  mood,
  pulse,
}: {
  readonly scene: "access" | "project" | "team";
  readonly mood: WelcomeArtMood;
  readonly pulse: number;
}) {
  return (
    <>
      <CableArt phase={scene} pulse={pulse} />
      {mood === "quiet" ? null : <Signals mood={mood} />}
    </>
  );
});

// Drawn in CableArt's viewBox from its own geometry and tokens. Ready warms the station's windows,
// and its lamp after dark; a hold lights the gate's amber signal while the cabin stays at rest.
const PANES =
  "M81.6 80.8H89.6V87.6H81.6ZM93.6 80.8H101.6V87.6H93.6ZM107.4 88.6V86.6Q107.4 84.6 109.6 84.6T111.8 86.6V88.6Z";
const MULLIONS = "M85.6 80.8V87.6M81.6 84.2H89.6M97.6 80.8V87.6M93.6 84.2H101.6";

const Signals = memo(function Signals({ mood }: { readonly mood: "ready" | "hold" }) {
  const lamp = "s2-d01-" + useId().replace(/[^\w-]/g, "") + "-lamp";
  return (
    <svg className="cqart" viewBox="0 0 520 150" aria-hidden="true" focusable="false">
      {mood === "ready" ? (
        <g key="lit" className="s2-d01-lit">
          <defs>
            <radialGradient id={lamp}>
              <stop stopColor="var(--cqart-lamp)" stopOpacity=".6" />
              <stop offset=".45" stopColor="var(--cqart-lamp)" stopOpacity=".2" />
              <stop offset="1" stopColor="var(--cqart-lamp)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse
            className="s2-d01-night"
            cx="98"
            cy="91.4"
            rx="24"
            ry="8.4"
            fill={`url(#${lamp})`}
          />
          <path d={PANES} fill="var(--cqart-lamp)" />
          <path d={MULLIONS} stroke="var(--cqart-trim)" strokeWidth=".8" />
        </g>
      ) : (
        <g key="wait" fill="var(--cqart-signal-wait)">
          <circle className="s2-d01-day" cx="150" cy="88.9" r="7.6" opacity=".16" />
          <circle cx="150" cy="88.9" r="4.8" opacity=".24" />
          <circle cx="150" cy="88.9" r="2.6" opacity=".5" />
          <circle cx="150" cy="88.9" r="1.5" />
        </g>
      )}
    </svg>
  );
});
