import type {
  EnvironmentId,
  ProjectId,
  StorageCleanupReport,
  StorageCleanupSettings,
  WorktreeCleanupRules,
  WorktreeKeepWhen,
} from "@t3tools/contracts";

export type WorktreeRuleKey = keyof WorktreeCleanupRules;
export type ProjectCleanupMode = "inherit" | "off" | "custom";

/** Display order: the rules first, then what a removal must spare. */
export const WORKTREE_RULE_KEYS = [
  "worktreeOnDelete",
  "worktreeOnMerge",
  "worktreeAfterDays",
  "worktreeSettledAfterDays",
  "worktreeUnchanged",
  "worktreeLimit",
  "worktreeKeepWhen",
] as const satisfies readonly WorktreeRuleKey[];

/** Unsaved cleanup edits, tied to the scope they were made in so a scope change drops them. */
export interface CleanupDraft {
  readonly scopeKey: string;
  readonly mode?: ProjectCleanupMode;
  readonly rules: Partial<WorktreeCleanupRules>;
}

export interface CleanupChange {
  readonly key: WorktreeRuleKey;
  readonly before: WorktreeCleanupRules[WorktreeRuleKey];
  readonly after: WorktreeCleanupRules[WorktreeRuleKey];
  /** The selected targets disagreed before, so `before` is only the first target's value. */
  readonly mixed: boolean;
}

export const worktreeRulesOf = (settings: StorageCleanupSettings): WorktreeCleanupRules => ({
  worktreeKeepWhen: settings.worktreeKeepWhen,
  worktreeAfterDays: settings.worktreeAfterDays,
  worktreeSettledAfterDays: settings.worktreeSettledAfterDays,
  worktreeOnMerge: settings.worktreeOnMerge,
  worktreeOnDelete: settings.worktreeOnDelete,
  worktreeUnchanged: settings.worktreeUnchanged,
  worktreeLimit: settings.worktreeLimit,
});

/** What resolveWorktreeCleanup gives a project whose cleanup is off. */
const offRules = (keepWhen: WorktreeKeepWhen): WorktreeCleanupRules => ({
  worktreeKeepWhen: keepWhen,
  worktreeAfterDays: null,
  worktreeSettledAfterDays: null,
  worktreeOnMerge: false,
  worktreeOnDelete: false,
  worktreeUnchanged: false,
  worktreeLimit: null,
});

/**
 * The rules that apply once the draft is saved. A project that turns custom starts from the rules
 * it has now, as the settings writer merges them, and one that inherits takes its machine's.
 */
export function rulesAfterSave(input: {
  readonly current: WorktreeCleanupRules;
  readonly machine: WorktreeCleanupRules;
  readonly draft: Partial<WorktreeCleanupRules>;
  readonly mode: ProjectCleanupMode | null;
}): WorktreeCleanupRules {
  if (input.mode === "inherit") return input.machine;
  if (input.mode === "off") return offRules(input.machine.worktreeKeepWhen);
  return { ...input.current, ...input.draft };
}

/** The rules a draft changes. A value drafted over a mixed selection is a change everywhere. */
export function cleanupChanges(
  saved: WorktreeCleanupRules,
  draft: Partial<WorktreeCleanupRules>,
  mixed: ReadonlySet<WorktreeRuleKey>,
): CleanupChange[] {
  return WORKTREE_RULE_KEYS.flatMap((key) => {
    if (!(key in draft)) return [];
    const after = draft[key] as WorktreeCleanupRules[WorktreeRuleKey];
    const isMixed = mixed.has(key);
    return after === saved[key] && !isMixed
      ? []
      : [{ key, before: saved[key], after, mixed: isMixed }];
  });
}

/** Only the changed rules, so each target keeps the rest of its own. */
export function cleanupRulesPatch(
  changes: readonly CleanupChange[],
): Partial<WorktreeCleanupRules> {
  const patch: Partial<Record<WorktreeRuleKey, unknown>> = {};
  for (const { key, after } of changes) patch[key] = after;
  return patch as Partial<WorktreeCleanupRules>;
}

/** Protects more as the number grows: any-local-files spares ignored files too. */
const KEEP_STRENGTH: Record<WorktreeKeepWhen, number> = {
  "tracked-changes": 0,
  "uncommitted-changes": 1,
  "any-local-files": 2,
};

const reachesFurther = (before: number | null, after: number | null) =>
  after !== null && (before === null || after < before);

/** The rules that, after saving, reach worktrees they did not reach before. */
export function widenedRules(
  before: WorktreeCleanupRules,
  after: WorktreeCleanupRules,
): WorktreeRuleKey[] {
  return WORKTREE_RULE_KEYS.filter((key) => {
    switch (key) {
      case "worktreeKeepWhen":
        return KEEP_STRENGTH[after.worktreeKeepWhen] < KEEP_STRENGTH[before.worktreeKeepWhen];
      case "worktreeAfterDays":
      case "worktreeSettledAfterDays":
      case "worktreeLimit":
        return reachesFurther(before[key], after[key]);
      default:
        return after[key] && !before[key];
    }
  });
}

/** Worktrees on disk for the chosen machines or projects, or null until a machine has counted. */
export function worktreesOnDisk(
  reports: ReadonlyMap<EnvironmentId, StorageCleanupReport | null>,
  targets: readonly {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
  }[],
): { readonly total: number; readonly largest: number } | null {
  const counted = targets.flatMap(({ environmentId, projectId }) => {
    const worktrees = reports.get(environmentId)?.worktrees;
    return worktrees === undefined
      ? []
      : [worktrees.filter((entry) => projectId === null || entry.projectId === projectId)];
  });
  if (counted.length === 0) return null;
  const counts = counted.flat().map(({ count }) => count);
  return { total: counts.reduce((sum, count) => sum + count, 0), largest: Math.max(0, ...counts) };
}

/** Removal rules that are on, in display order, without the protection choice. */
export const activeRemovalRules = (rules: WorktreeCleanupRules): WorktreeRuleKey[] =>
  WORKTREE_RULE_KEYS.filter(
    (key) => key !== "worktreeKeepWhen" && rules[key] !== null && rules[key] !== false,
  );
