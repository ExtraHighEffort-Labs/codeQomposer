import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { DEFAULT_UNIFIED_SETTINGS, type ClientOs, type ClientSettings } from "@t3tools/contracts";

import { browserClientOs } from "../../connection/clientMetadata";

/** The operating system as people name it, or null when the browser does not say. */
function systemName(os: ClientOs): string | null {
  return os === "other" || os === "unknown" ? null : os;
}

/** The system this device runs, whose light, dark and motion choices the app follows. */
export function deviceSystemName(): string | null {
  return systemName(
    browserClientOs({
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      maxTouchPoints: navigator.maxTouchPoints,
    }),
  );
}

export interface DensityPreviewRow {
  readonly key: string;
  readonly title: string;
  readonly pinned: boolean;
  readonly updatedAt: string;
}

type PreviewShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "title" | "pinnedAt" | "updatedAt" | "archivedAt" | "deletedAt"
>;

function updatedAtMs(shell: PreviewShell): number {
  const ms = Date.parse(shell.updatedAt);
  return Number.isNaN(ms) ? 0 : ms;
}

/** The conversations a sidebar lists first: pinned ones, then the most recently updated. */
export function densityPreviewRows(
  shells: ReadonlyArray<PreviewShell>,
  limit: number,
): ReadonlyArray<DensityPreviewRow> {
  return shells
    .filter(
      (shell) =>
        shell.archivedAt === null && shell.deletedAt === null && shell.title.trim().length > 0,
    )
    .toSorted(
      (left, right) =>
        Number(right.pinnedAt !== null) - Number(left.pinnedAt !== null) ||
        updatedAtMs(right) - updatedAtMs(left),
    )
    .slice(0, limit)
    .map((shell) => ({
      key: `${shell.environmentId}:${shell.id}`,
      title: shell.title.trim(),
      pinned: shell.pinnedAt !== null,
      updatedAt: shell.updatedAt,
    }));
}

type PresetSettings = Pick<
  ClientSettings,
  "interfaceDensity" | "fontSizeInterface" | "fontSizeInterfaceChosen"
>;
const automaticSize = {
  fontSizeInterface: DEFAULT_UNIFIED_SETTINGS.fontSizeInterface,
  fontSizeInterfaceChosen: DEFAULT_UNIFIED_SETTINGS.fontSizeInterfaceChosen,
};

export const APPEARANCE_PRESETS = {
  compact: { interfaceDensity: "compact", ...automaticSize },
  balanced: { interfaceDensity: "comfortable", ...automaticSize },
  spacious: {
    interfaceDensity: "comfortable",
    fontSizeInterface: 18,
    fontSizeInterfaceChosen: true,
  },
} as const satisfies Record<string, PresetSettings>;

export type AppearancePreset = keyof typeof APPEARANCE_PRESETS;

export function appearancePreset(settings: PresetSettings): AppearancePreset | null {
  for (const name of ["compact", "balanced", "spacious"] as const) {
    const preset = APPEARANCE_PRESETS[name];
    if (
      settings.interfaceDensity === preset.interfaceDensity &&
      settings.fontSizeInterface === preset.fontSizeInterface &&
      settings.fontSizeInterfaceChosen === preset.fontSizeInterfaceChosen
    )
      return name;
  }
  return null;
}
