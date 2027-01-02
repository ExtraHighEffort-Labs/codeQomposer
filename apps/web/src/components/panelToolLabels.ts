import type { PanelTool } from "@t3tools/client-runtime/state/panel-navigation";
import { type Msg, msg } from "gt-react";

/** What a tool's tab says while none of its pages is open to name it. */
export const PANEL_TOOL_LABELS = {
  design: msg({ context: "right panel tab: visual prototype" })`Design`,
  preview: msg("Preview"),
  "pull-request": msg({ context: "side panel tab, short for pull request" })`PR`,
  diff: msg("Diff"),
  files: msg("Files"),
  tickets: msg("Swarm"),
  knowledge: msg("Knowledge"),
  role: msg("Role"),
} as const satisfies Record<PanelTool, string | Msg>;
