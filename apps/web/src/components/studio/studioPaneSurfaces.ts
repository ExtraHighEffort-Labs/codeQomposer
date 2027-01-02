import type { StudioPaneKind } from "@t3tools/client-runtime/state/panel-navigation";
import type { RightPanelSurface } from "~/rightPanelStore";

export type StudioPaneSurface = Extract<RightPanelSurface, { kind: StudioPaneKind }>;
