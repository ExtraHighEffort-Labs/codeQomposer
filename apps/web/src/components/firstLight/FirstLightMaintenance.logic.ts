import type { LocalProfile, MaintenanceReview } from "./firstLightTypes";

export type MaintenanceBlocker = "unverified" | "active-runs" | "unsaved-drafts" | "incompatible";

export type MaintenanceReadiness = {
  readonly blockers: ReadonlyArray<MaintenanceBlocker>;
  readonly activeRunCount: number | null;
  readonly canConfirm: boolean;
};

export type NormalizedReleaseNote = {
  readonly key: string;
  readonly numeral: string;
  readonly title: string;
  readonly detail: string;
};

export type LocalWorkSummary = {
  readonly projects: number;
  readonly chats: number | null;
  readonly drafts: number | null;
};

const COUNT_FORMATTER = new Intl.NumberFormat("en-US");

const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function normalizeCount(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

export function formatCount(value: number): string {
  return COUNT_FORMATTER.format(value);
}

export function toLowerRoman(value: number): string {
  if (!Number.isInteger(value) || value < 1 || value >= 4000) return String(value);
  let remaining = value;
  let result = "";
  for (const [arabic, symbol] of ROMAN_NUMERALS) {
    while (remaining >= arabic) {
      result += symbol;
      remaining -= arabic;
    }
  }
  return result;
}

export function normalizeReleaseNotes(
  notes: MaintenanceReview["notes"],
): ReadonlyArray<NormalizedReleaseNote> {
  const normalized: NormalizedReleaseNote[] = [];
  const occurrences = new Map<string, number>();
  for (const note of notes) {
    const title = note.title.trim();
    const detail = note.detail.trim();
    if (title || detail) {
      const signature = `${title}\u0000${detail}`;
      const seen = (occurrences.get(signature) ?? 0) + 1;
      occurrences.set(signature, seen);
      normalized.push({
        key: `${signature}#${seen}`,
        numeral: toLowerRoman(normalized.length + 1),
        title,
        detail,
      });
    }
  }
  return normalized;
}

export function summarizeLocalWork(profile: LocalProfile): LocalWorkSummary {
  let chatTotal = 0;
  let chatsValid = true;
  for (const project of profile.projects) {
    const count = normalizeCount(project.chats);
    if (count === null) {
      chatsValid = false;
      break;
    }
    chatTotal += count;
  }
  return {
    projects: profile.projects.length,
    chats: chatsValid ? chatTotal : null,
    drafts: normalizeCount(profile.draftCount),
  };
}

export function resolveDraftProjectLabel(
  profile: LocalProfile,
  draftCount: number | null,
): string | null {
  if (draftCount !== 1) return null;
  const firstProjectName = profile.projects[0]?.name.trim();
  if (!firstProjectName) return null;
  if (profile.projects.length === 1 || profile.resume?.draft?.trim()) {
    return firstProjectName;
  }
  return null;
}

export function resolveMaintenanceReadiness({
  mode,
  review,
  activeRuns,
  draftsSaved,
  busy,
}: {
  readonly mode: "update" | "rollback";
  readonly review: Pick<MaintenanceReview, "verified" | "compatible">;
  readonly activeRuns: number;
  readonly draftsSaved: boolean;
  readonly busy: boolean;
}): MaintenanceReadiness {
  const blockers: MaintenanceBlocker[] = [];
  const activeRunCount = normalizeCount(activeRuns);

  if (!review.verified) {
    blockers.push("unverified");
  }
  if (activeRunCount === null || activeRunCount > 0) {
    blockers.push("active-runs");
  }
  if (!draftsSaved) {
    blockers.push("unsaved-drafts");
  }
  if (mode === "rollback" && !review.compatible) {
    blockers.push("incompatible");
  }

  return {
    blockers,
    activeRunCount,
    canConfirm: !busy && blockers.length === 0,
  };
}
