import type { HeadroomSettings } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

export type HeadroomPreset = HeadroomSettings["preset"];

export const HEADROOM_PRESETS: readonly HeadroomPreset[] = [
  "adaptive",
  "lightweight",
  "balanced",
  "performance",
  "custom",
];

export const HEADROOM_PRESET_LABELS: Record<HeadroomPreset, string | Msg> = {
  adaptive: msg({ context: "resource preset" })`Adaptive`,
  lightweight: msg({ context: "resource preset" })`Lightweight`,
  balanced: msg({ context: "resource preset" })`Balanced`,
  performance: msg({ context: "resource preset" })`Performance`,
  custom: msg({ context: "resource preset" })`Custom`,
};

/** The free memory named here is the reserve plus the start size in the server's `policy.ts`. */
export const HEADROOM_PRESET_NOTES: Record<HeadroomPreset, string> = {
  adaptive: msg("Adjusts to free memory and CPU. The first heavy job needs about 3.5 GB free."),
  lightweight: msg("One heavy job at a time. It needs about 5.5 GB free."),
  balanced: msg("Up to two heavy jobs. The first needs about 4.5 GB free, the second 7 GB."),
  performance: msg("Up to four heavy jobs. The first needs about 3.5 GB free, others 6 GB."),
  custom: msg("Set your own limits."),
};
