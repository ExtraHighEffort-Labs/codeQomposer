import {
  isRuntimeModeAbove,
  type ManagedPolicySummary,
  type ProviderDriverKind,
  RuntimeMode,
} from "@t3tools/contracts";

/** Where a new conversation's mode comes from, before any draft or thread choice. */
export type InheritedRuntimeModeSource = "project" | "environment" | "default";
/**
 * Where the composer's mode comes from. `pending` is a choice on an existing conversation that
 * is saved with the next message; until then the conversation keeps its recorded mode.
 */
export type RuntimeModeSource = "thread" | "pending" | "draft" | InheritedRuntimeModeSource;

export interface InheritedRuntimeMode {
  readonly mode: RuntimeMode;
  readonly source: InheritedRuntimeModeSource;
}

export interface RuntimeModeDefaults {
  /** The project's own override, or null when the project inherits. */
  readonly project: RuntimeMode | null;
  /** The environment's stored default. */
  readonly environment: RuntimeMode;
  /** The built-in default. */
  readonly initial: RuntimeMode;
}

export interface RuntimeModeOrigin {
  /** The mode chosen or recorded, before the provider substitutes one it offers. */
  readonly requested: RuntimeMode;
  readonly source: RuntimeModeSource;
  readonly inherited: InheritedRuntimeMode;
  /** The mode saved on an existing conversation; null for a draft. */
  readonly recorded: RuntimeMode | null;
}

export type RuntimeModeUnavailableReason = "cap" | "provider";

export interface RuntimeModeChoice {
  readonly mode: RuntimeMode;
  readonly unavailable: RuntimeModeUnavailableReason | null;
}

export interface RuntimeModeExplanation extends RuntimeModeOrigin {
  /** What runs: the requested mode, or the provider's narrowest mode when it lacks it. */
  readonly effective: RuntimeMode;
  /** The provider runs another mode than the one requested. */
  readonly replaced: boolean;
  /** The requested mode is above the managed ceiling, so the server refuses to start a turn. */
  readonly blocked: boolean;
  readonly cap: { readonly mode: RuntimeMode; readonly organization: string } | null;
  /** Every mode, unavailable ones with why. */
  readonly choices: ReadonlyArray<RuntimeModeChoice>;
  /**
   * Undo a choice made here: a draft goes back to what it inherits, a pending change back to the
   * conversation's recorded mode. Null when nothing was chosen here or the target is not allowed.
   */
  readonly restore: {
    readonly mode: RuntimeMode;
    readonly to: "inherited" | "recorded";
    readonly source: RuntimeModeSource;
    /** The restored mode allows more than the current choice. */
    readonly raises: boolean;
  } | null;
}

function resolveInheritedRuntimeMode(defaults: RuntimeModeDefaults): InheritedRuntimeMode {
  if (defaults.project !== null) return { mode: defaults.project, source: "project" };
  // A stored value equal to the built-in one reads as the initial default, as Settings shows it.
  if (defaults.environment !== defaults.initial) {
    return { mode: defaults.environment, source: "environment" };
  }
  return { mode: defaults.initial, source: "default" };
}

/** Mirrors the composer's precedence: draft choice, then the thread's recorded mode, then defaults. */
export function resolveRuntimeModeOrigin(input: {
  readonly draftMode: RuntimeMode | null;
  readonly threadMode: RuntimeMode | null;
  readonly defaults: RuntimeModeDefaults;
}): RuntimeModeOrigin {
  const inherited = resolveInheritedRuntimeMode(input.defaults);
  if (input.threadMode !== null) {
    return input.draftMode !== null && input.draftMode !== input.threadMode
      ? { requested: input.draftMode, source: "pending", inherited, recorded: input.threadMode }
      : { requested: input.threadMode, source: "thread", inherited, recorded: input.threadMode };
  }
  if (input.draftMode !== null) {
    return { requested: input.draftMode, source: "draft", inherited, recorded: null };
  }
  return { requested: inherited.mode, source: inherited.source, inherited, recorded: null };
}

function offeredModes(supported: ReadonlyArray<RuntimeMode> | undefined) {
  return supported && supported.length > 0
    ? RuntimeMode.literals.filter((mode) => supported.includes(mode))
    : RuntimeMode.literals;
}

export function explainRuntimeMode(input: {
  readonly origin: RuntimeModeOrigin;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode> | undefined;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}): RuntimeModeExplanation {
  const { origin } = input;
  const offered = offeredModes(input.supportedRuntimeModes);
  // Same substitution as resolveCompatibleRuntimeMode: the narrowest mode the provider offers.
  const effective = offered.includes(origin.requested)
    ? origin.requested
    : (offered[0] ?? origin.requested);
  const ceiling = input.managedPolicy?.limits?.maxRuntimeMode;
  const cap =
    ceiling === undefined || input.managedPolicy === undefined
      ? null
      : { mode: ceiling, organization: input.managedPolicy.organization };
  const choices = RuntimeMode.literals.map((mode): RuntimeModeChoice => ({
    mode,
    unavailable: isRuntimeModeAbove(mode, ceiling)
      ? "cap"
      : offered.includes(mode)
        ? null
        : "provider",
  }));
  const allowed = (mode: RuntimeMode) => !isRuntimeModeAbove(mode, ceiling);
  const target =
    origin.source === "draft"
      ? { mode: origin.inherited.mode, to: "inherited" as const, source: origin.inherited.source }
      : origin.source === "pending" && origin.recorded !== null
        ? { mode: origin.recorded, to: "recorded" as const, source: "thread" as const }
        : null;
  return {
    ...origin,
    effective,
    replaced: effective !== origin.requested,
    // The server compares the recorded mode, not the substitute, with the ceiling.
    blocked: !allowed(origin.requested) || !allowed(effective),
    cap,
    choices,
    restore:
      target === null || target.mode === origin.requested || !allowed(target.mode)
        ? null
        : { ...target, raises: isRuntimeModeAbove(target.mode, origin.requested) },
  };
}

/**
 * Provider behavior worth naming next to a mode, from docs/user/permission-modes.md. Returns a key
 * the view translates; null when the generic description is accurate.
 */
export type ProviderModeNote =
  | "claude-full-access"
  | "no-auto-review"
  | "grok-auto"
  | "grok-no-auto-accept-edits"
  | "antigravity-auto"
  | "antigravity-no-auto"
  | "antigravity-full-access"
  | "supervised-and-full-access-only"
  | "kiro-supervised"
  | "fx-auto"
  | "fx-no-auto-accept-edits"
  | "fx-full-access-version"
  | "acp-own-tools"
  | "not-offered";

type ModeNotes = Partial<Record<RuntimeMode, ProviderModeNote>>;
const OFFERED_NOTES: Readonly<Record<string, ModeNotes>> = {
  claudeAgent: { "full-access": "claude-full-access" },
  opencode: { auto: "no-auto-review" },
  grok: { auto: "grok-auto" },
  antigravity: { auto: "antigravity-auto", "full-access": "antigravity-full-access" },
  kiro: { "approval-required": "kiro-supervised" },
  fx: { auto: "fx-auto" },
};
const MISSING_NOTES: Readonly<Record<string, ModeNotes>> = {
  grok: { "auto-accept-edits": "grok-no-auto-accept-edits" },
  antigravity: { auto: "antigravity-no-auto" },
  fx: { "auto-accept-edits": "fx-no-auto-accept-edits", "full-access": "fx-full-access-version" },
};
const SUPERVISED_AND_FULL_ACCESS_ONLY = new Set(["muse", "kiro"]);

export function providerModeNote(
  driver: ProviderDriverKind | null | undefined,
  mode: RuntimeMode,
  offered: boolean,
): ProviderModeNote | null {
  if (offered) {
    if (driver === "acpRegistry") return "acp-own-tools";
    return (driver && OFFERED_NOTES[driver]?.[mode]) || null;
  }
  if (driver && SUPERVISED_AND_FULL_ACCESS_ONLY.has(driver))
    return "supervised-and-full-access-only";
  return (driver && MISSING_NOTES[driver]?.[mode]) || "not-offered";
}

/** What a new conversation in one settings target starts with, and what resetting the override does. */
export function describeDefaultRuntimeMode(input: {
  readonly defaults: RuntimeModeDefaults;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}) {
  const inherited = resolveInheritedRuntimeMode(input.defaults);
  const parent = resolveInheritedRuntimeMode({ ...input.defaults, project: null });
  const ceiling = input.managedPolicy?.limits?.maxRuntimeMode;
  return {
    mode: inherited.mode,
    source: inherited.source,
    /** Above the ceiling: new conversations must switch to an allowed mode before sending. */
    aboveCap: isRuntimeModeAbove(inherited.mode, ceiling),
    cap:
      ceiling === undefined || input.managedPolicy === undefined
        ? null
        : { mode: ceiling, organization: input.managedPolicy.organization },
    reset:
      inherited.source === "project"
        ? {
            mode: parent.mode,
            source: parent.source,
            raises: isRuntimeModeAbove(parent.mode, inherited.mode),
          }
        : null,
  };
}
