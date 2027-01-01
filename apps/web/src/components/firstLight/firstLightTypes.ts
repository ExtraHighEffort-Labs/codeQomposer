import type { DesktopFirstLightReview } from "@t3tools/contracts";

export type SetupLocation = {
  directory: string;
  label: string;
  base: string;
  freeBytes: number | null;
  fixed: boolean;
};

export type SetupInfo = {
  version: string;
  machine: string;
  user: string;
  location: SetupLocation;
  downloadBytes: number;
  installedBytes: number;
  sha256: string;
  verified: boolean;
  checksumsPresent: boolean;
  startMenu: boolean;
  desktop: boolean;
};

export type SetupChoice = { directory: string; startMenu: boolean; desktop: boolean };

export type LocalProfile = {
  machine: string;
  user: string | null;
  projects: ReadonlyArray<{ id: string; name: string; chats: number }>;
  draftCount: number;
  resume: { title: string; branch: string | null; draft: string | null } | null;
};

export type MaintenanceReview = Omit<DesktopFirstLightReview, "id">;
