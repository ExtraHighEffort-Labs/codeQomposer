import {
  type KeybindingRule,
  type KeybindingsConfig,
  ProjectSettingsOverrides,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";

type Fields = Readonly<Record<string, unknown>>;
type Entries = Readonly<Record<string, ProjectSettingsOverrides>>;

const knownKeys = new Set(Object.keys(ProjectSettingsOverrides.fields));

function pickKeys(entry: ProjectSettingsOverrides, known: boolean): Fields {
  return Object.fromEntries(
    Object.entries<unknown>(entry).filter(([key]) => knownKeys.has(key) === known),
  );
}

/** Applies what `edited` changed from `base`. An undefined field counts as absent everywhere. */
function mergeFields(
  stored: Fields = {},
  edited: Fields = {},
  base: Fields = {},
): Record<string, unknown> {
  const next = { ...stored };
  // Provider ids are keys here, and one may be named like an inherited member.
  const own = (fields: Fields, key: string) =>
    Object.hasOwn(fields, key) ? fields[key] : undefined;
  for (const key of new Set([...Object.keys(base), ...Object.keys(edited)])) {
    const value = own(edited, key);
    if (Equal.equals(value, own(base, key))) continue;
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

/**
 * Whether planned work may use connectors is consent, so an edit only replaces the choice it was
 * made from. Turning it off always applies to whoever saw it on.
 */
function mergeConnectorChoice(
  stored: boolean | undefined,
  edited: boolean | undefined,
  base: boolean | undefined,
): boolean | undefined {
  if (edited === base) return stored;
  if (base === true && edited === false) return false;
  return stored === base ? edited : stored;
}

function rulesByCommand(rules: KeybindingsConfig = []): Map<string, KeybindingRule[]> {
  const byCommand = new Map<string, KeybindingRule[]>();
  for (const rule of rules) {
    const group = byCommand.get(rule.command);
    if (group === undefined) byCommand.set(rule.command, [rule]);
    else group.push(rule);
  }
  return byCommand;
}

/**
 * Applies the commands whose rules `edited` changed from `base`, so edits to different commands
 * both land, and commands a client cannot read stay. A changed command moves last, where it wins
 * a key it shares with another command.
 */
function mergeShortcutOverrides(
  stored: KeybindingsConfig | undefined,
  edited: KeybindingsConfig | undefined,
  base: KeybindingsConfig | undefined,
): KeybindingRule[] {
  const next = rulesByCommand(stored);
  const editedRules = rulesByCommand(edited);
  const baseRules = rulesByCommand(base);
  for (const command of new Set([...baseRules.keys(), ...editedRules.keys()])) {
    const rules = editedRules.get(command);
    if (Equal.equals(rules, baseRules.get(command))) continue;
    next.delete(command);
    if (rules !== undefined) next.set(command, rules);
  }
  return [...next.values()].flat();
}

function mergeEntry(
  stored: ProjectSettingsOverrides,
  edited: ProjectSettingsOverrides,
  base: ProjectSettingsOverrides,
): ProjectSettingsOverrides {
  const next = mergeFields(pickKeys(stored, true), pickKeys(edited, true), pickKeys(base, true));

  const workflow = mergeFields(stored.workflow, edited.workflow, base.workflow);
  const allowExternalConnectors = mergeConnectorChoice(
    stored.workflow?.allowExternalConnectors,
    edited.workflow?.allowExternalConnectors,
    base.workflow?.allowExternalConnectors,
  );
  if (allowExternalConnectors === undefined) delete workflow.allowExternalConnectors;
  else workflow.allowExternalConnectors = allowExternalConnectors;
  if (Object.keys(workflow).length > 0) next.workflow = workflow;
  else delete next.workflow;

  const providerInstances = mergeFields(
    stored.providerInstances,
    edited.providerInstances,
    base.providerInstances,
  );
  if (Object.hasOwn(edited, "providerInstances") || Object.keys(providerInstances).length > 0) {
    next.providerInstances = providerInstances;
  } else {
    delete next.providerInstances;
  }

  const shortcutOverrides = mergeShortcutOverrides(
    stored.shortcutOverrides,
    edited.shortcutOverrides,
    base.shortcutOverrides,
  );
  if (shortcutOverrides.length > 0) next.shortcutOverrides = shortcutOverrides;
  else delete next.shortcutOverrides;

  // Preserve downgraded storage, but reject new unknown writes so clients can detect unsupported settings.
  const unknown = Object.fromEntries(
    Object.entries(pickKeys(stored, false)).filter(
      ([key]) => !Object.hasOwn(base, key) || Object.hasOwn(edited, key),
    ),
  );
  return { ...unknown, ...next } as ProjectSettingsOverrides;
}

/**
 * Older clients send whole entries with nothing to compare, possibly from an old copy. No client
 * removes the workflow or project shortcuts by leaving them out, so an entry without them keeps
 * them, and none may turn connectors or automatic handoffs back on over an explicit off.
 */
function replaceEntry(
  stored: ProjectSettingsOverrides,
  edited: ProjectSettingsOverrides | null,
): ProjectSettingsOverrides {
  const storedShortcuts =
    stored.shortcutOverrides === undefined ? {} : { shortcutOverrides: stored.shortcutOverrides };
  const storedKnowledge = stored.knowledge === undefined ? {} : { knowledge: stored.knowledge };
  const storedHandoffsOff =
    stored.autoApproveRoleHandoffs === false ? { autoApproveRoleHandoffs: false } : {};
  if (edited === null) {
    return {
      ...storedKnowledge,
      ...storedHandoffsOff,
      ...(stored.workflow === undefined ? {} : { workflow: stored.workflow }),
      ...storedShortcuts,
    };
  }
  const storedChoice = stored.workflow?.allowExternalConnectors;
  const keepsChoice =
    storedChoice !== undefined &&
    (edited.workflow?.allowExternalConnectors === undefined || storedChoice === false);
  const workflow =
    edited.workflow === undefined
      ? stored.workflow
      : keepsChoice
        ? { ...edited.workflow, allowExternalConnectors: storedChoice }
        : edited.workflow;
  return {
    ...pickKeys(stored, false),
    ...pickKeys(edited, true),
    ...storedKnowledge,
    ...storedHandoffsOff,
    ...(workflow === undefined ? {} : { workflow }),
    ...(Object.hasOwn(edited, "providerInstances") || stored.providerInstances === undefined
      ? {}
      : { providerInstances: stored.providerInstances }),
    ...(edited.shortcutOverrides === undefined ? storedShortcuts : {}),
  };
}

/** Applies edited entries to the stored ones. `base` holds the entry each edit was built from. */
export function mergeProjectSettingsOverrides(
  stored: Entries,
  edited: Readonly<Record<string, ProjectSettingsOverrides | null>>,
  base: Entries,
): Record<string, ProjectSettingsOverrides> {
  const next = new Map(Object.entries(stored));
  for (const [projectId, entry] of Object.entries(edited)) {
    const current = stored[projectId] ?? {};
    next.set(
      projectId,
      Object.hasOwn(base, projectId)
        ? mergeEntry(current, entry ?? {}, base[projectId]!)
        : replaceEntry(current, entry),
    );
  }
  return Object.fromEntries(next);
}
