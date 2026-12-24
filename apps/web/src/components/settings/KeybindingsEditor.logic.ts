import {
  isStaticKeybindingCommand,
  type KeybindingCommand,
  type KeybindingRule,
  type KeybindingsConfig,
  type ServerRemoveKeybindingInput,
  type ServerUpsertKeybindingInput,
} from "@t3tools/contracts";
import {
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
} from "@t3tools/shared/keybindings";

import { mSource } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import {
  commandLabel,
  isShortcutDraft,
  keybindingConflictLabels,
  shortcutToKeybindingInput,
  whenAstToExpression,
  type KeybindingRow,
} from "./KeybindingsSettings.logic";

/** Where a saved shortcut applies: the selected project only, or every project. */
export type ShortcutScope = "project" | "all";

/** A shortcut in the spelling rows use, so a draft finds the row it turns into. */
export interface ShortcutTarget {
  readonly command: KeybindingCommand;
  readonly key: string;
  readonly when: string;
}

/** One write, and the write that takes it back. */
export type ShortcutStep =
  | { readonly kind: "upsert"; readonly input: ServerUpsertKeybindingInput }
  | { readonly kind: "remove"; readonly input: ServerRemoveKeybindingInput }
  | {
      readonly kind: "project";
      readonly command: KeybindingCommand;
      readonly rule: KeybindingRule | null;
    };

export interface ShortcutChange {
  readonly steps: ReadonlyArray<ShortcutStep>;
  readonly undo: ReadonlyArray<ShortcutStep>;
  /** The row the change leaves, if one. */
  readonly result: ShortcutTarget | null;
  /** The row undoing it brings back, if one. */
  readonly restore: ShortcutTarget | null;
}

function normalizeShortcutTarget(target: ShortcutTarget): ShortcutTarget {
  const shortcut = parseKeybindingShortcut(target.key);
  const when = target.when.trim();
  const whenAst = when.length > 0 ? parseKeybindingWhenExpression(when) : null;
  return {
    command: target.command,
    key: shortcut ? shortcutToKeybindingInput(shortcut) : target.key.trim(),
    when: whenAst ? whenAstToExpression(whenAst) : when,
  };
}

export function shortcutTargetOf(row: Pick<KeybindingRow, "command" | "key" | "when">) {
  return { command: row.command, key: row.key, when: row.when } satisfies ShortcutTarget;
}

export function isSameShortcutTarget(left: ShortcutTarget, right: ShortcutTarget): boolean {
  const a = normalizeShortcutTarget(left);
  const b = normalizeShortcutTarget(right);
  return a.command === b.command && a.key === b.key && a.when === b.when;
}

export function findShortcutRow<Row extends KeybindingRow>(
  rows: ReadonlyArray<Row>,
  target: ShortcutTarget | null,
): Row | undefined {
  if (target === null) return undefined;
  return rows.find((row) => isSameShortcutTarget(shortcutTargetOf(row), target));
}

function targetInput(target: ShortcutTarget): ServerRemoveKeybindingInput {
  const normalized = normalizeShortcutTarget(target);
  return {
    command: normalized.command,
    key: normalized.key,
    ...(normalized.when.length > 0 ? { when: normalized.when } : {}),
  };
}

function ruleOf(target: ShortcutTarget): KeybindingRule {
  return targetInput(target);
}

/** The rule a project keeps for a command. A later rule wins, as it does when shortcuts resolve. */
function projectRuleFor(
  rules: KeybindingsConfig,
  command: KeybindingCommand,
): KeybindingRule | undefined {
  return rules.findLast((rule) => rule.command === command);
}

/** Whether a row shows the project's own rule rather than the one every project shares. */
export function isProjectRow(
  row: Pick<KeybindingRow, "command" | "key" | "when">,
  rules: KeybindingsConfig,
): boolean {
  const rule = projectRuleFor(rules, row.command);
  return (
    rule !== undefined &&
    isSameShortcutTarget(shortcutTargetOf(row), {
      command: rule.command,
      key: rule.key,
      when: rule.when ?? "",
    })
  );
}

/**
 * Rows of other commands a draft would share keys with, by the existing conflict rule. Another
 * binding of the same command is not a collision.
 */
export function clashingRows<Row extends KeybindingRow>(
  rows: ReadonlyArray<Row>,
  editing: Pick<KeybindingRow, "id" | "command">,
  draft: { readonly key: string; readonly when: string },
  platform = navigator.platform,
): ReadonlyArray<Row> {
  return rows.filter(
    (candidate) =>
      candidate.command !== editing.command &&
      keybindingConflictLabels([candidate], { rowId: editing.id, ...draft }, platform).length > 0,
  );
}

export function clashLabels(
  rows: ReadonlyArray<Pick<KeybindingRow, "command">>,
  resolve: MessageResolver = mSource,
): ReadonlyArray<string> {
  return [...new Set(rows.map((row) => commandLabel(row.command, resolve)))].toSorted();
}

/** What the editor starts from: an unassigned shortcut has no keys, and its usual condition. */
export function initialShortcutDraft(
  row: Pick<KeybindingRow, "key" | "when" | "isUnassigned" | "defaultWhen"> | null,
): { readonly key: string; readonly when: string } {
  if (row === null) return { key: "", when: "" };
  return row.isUnassigned ? { key: "", when: row.defaultWhen } : { key: row.key, when: row.when };
}

/**
 * Saving a draft. For one project it becomes that project's rule for the command. For all projects
 * it replaces the shared row, and a project rule for the command goes so the project follows it.
 */
function planShortcutSave(input: {
  readonly row: KeybindingRow | null;
  readonly sharedRow: KeybindingRow | null;
  readonly draft: ShortcutTarget;
  readonly scope: ShortcutScope;
  readonly projectRule: KeybindingRule | null;
}): ShortcutChange {
  const draft = normalizeShortcutTarget(input.draft);
  const restore = input.row ? shortcutTargetOf(input.row) : null;
  if (input.scope === "project") {
    return {
      steps: [{ kind: "project", command: draft.command, rule: ruleOf(draft) }],
      undo: [{ kind: "project", command: draft.command, rule: input.projectRule }],
      result: draft,
      restore,
    };
  }
  const replaced = input.sharedRow ? shortcutTargetOf(input.sharedRow) : null;
  const save: ShortcutStep = {
    kind: "upsert",
    input: { ...targetInput(draft), ...(replaced ? { replace: targetInput(replaced) } : {}) },
  };
  const takeBack: ShortcutStep = replaced
    ? { kind: "upsert", input: { ...targetInput(replaced), replace: targetInput(draft) } }
    : { kind: "remove", input: targetInput(draft) };
  if (input.projectRule === null) {
    return { steps: [save], undo: [takeBack], result: draft, restore };
  }
  return {
    steps: [save, { kind: "project", command: draft.command, rule: null }],
    undo: [{ kind: "project", command: draft.command, rule: input.projectRule }, takeBack],
    result: draft,
    restore,
  };
}

/** Back to the default: a project drops its own rule, a changed shared row takes its default keys. */
function planShortcutReset(input: {
  readonly row: KeybindingRow;
  readonly sharedRow: KeybindingRow | null;
  readonly projectRule: KeybindingRule | null;
}): ShortcutChange | null {
  const { row } = input;
  if (input.projectRule !== null) {
    return {
      steps: [{ kind: "project", command: row.command, rule: null }],
      undo: [{ kind: "project", command: row.command, rule: input.projectRule }],
      result: input.sharedRow ? shortcutTargetOf(input.sharedRow) : null,
      restore: shortcutTargetOf(row),
    };
  }
  const defaults = defaultTarget(row);
  if (defaults === null || isSameShortcutTarget(defaults, shortcutTargetOf(row))) return null;
  return {
    steps: [{ kind: "upsert", input: { ...targetInput(defaults), replace: targetInput(row) } }],
    undo: [{ kind: "upsert", input: { ...targetInput(row), replace: targetInput(defaults) } }],
    result: defaults,
    restore: shortcutTargetOf(row),
  };
}

function defaultTarget(
  row: Pick<KeybindingRow, "command" | "defaultKey" | "defaultWhen">,
): ShortcutTarget | null {
  return row.defaultKey === null
    ? null
    : { command: row.command, key: row.defaultKey, when: row.defaultWhen };
}

export function planShortcutRemove(row: KeybindingRow): ShortcutChange {
  return {
    steps: [{ kind: "remove", input: targetInput(row) }],
    undo: [{ kind: "upsert", input: targetInput(row) }],
    result: null,
    restore: shortcutTargetOf(row),
  };
}

export function planShortcutAdd(draft: ShortcutTarget): ShortcutChange {
  const target = normalizeShortcutTarget(draft);
  return {
    steps: [{ kind: "upsert", input: targetInput(target) }],
    undo: [{ kind: "remove", input: targetInput(target) }],
    result: target,
    restore: null,
  };
}

/** What a shortcut change is checked and written against. */
export interface ShortcutContext {
  readonly projectKey: string | null;
  /** The project a project-only change goes to, if one. */
  readonly projectLabel: string | null;
  /** Whether the list shows that project's shortcuts rather than every project's. */
  readonly projectSelected: boolean;
  readonly projectRules: KeybindingsConfig;
  readonly canWriteAll: boolean;
  readonly canWriteProject: boolean;
  readonly globalRows: ReadonlyArray<KeybindingRow>;
  /** Every project's shortcuts with the project's own rules in place. */
  readonly projectRows: ReadonlyArray<KeybindingRow>;
}

/** Projects keep rules for built-in commands only. */
export function canWriteScope(
  context: ShortcutContext,
  scope: ShortcutScope,
  command: KeybindingCommand,
): boolean {
  return scope === "project"
    ? context.projectLabel !== null && context.canWriteProject && isStaticKeybindingCommand(command)
    : context.canWriteAll;
}

/** An edit starts where the list is: the project shown, or every project. */
export function initialShortcutScope(
  context: ShortcutContext,
  command: KeybindingCommand,
): ShortcutScope | null {
  const scope: ShortcutScope = context.projectSelected ? "project" : "all";
  return canWriteScope(context, scope, command) ? scope : null;
}

/** A project-only draft whose project is no longer the one here applies nowhere until picked again. */
function draftShortcutScope(
  context: Pick<ShortcutContext, "projectKey">,
  draft: { readonly scope: ShortcutScope | null; readonly project: string | null },
): ShortcutScope | null {
  return draft.scope === "project" && draft.project !== context.projectKey ? null : draft.scope;
}

/** The rows a change for `scope` must not collide with. Every project includes this one's own rules. */
export function scopeShortcutRows(
  context: ShortcutContext,
  scope: ShortcutScope,
): ReadonlyArray<KeybindingRow> {
  if (scope === "project") return context.projectRows;
  if (context.projectLabel === null) return context.globalRows;
  const rows = new Map(context.globalRows.map((row) => [row.id, row]));
  for (const row of context.projectRows) {
    if (isProjectRow(row, context.projectRules)) rows.set(row.id, row);
  }
  return [...rows.values()];
}

/** The shared row a change for every project replaces. */
function sharedShortcutRow(
  context: Pick<ShortcutContext, "globalRows">,
  row: KeybindingRow | null,
  command: KeybindingCommand,
): KeybindingRow | null {
  return (
    findShortcutRow(context.globalRows, row ? shortcutTargetOf(row) : null) ??
    context.globalRows.find((candidate) => candidate.command === command) ??
    null
  );
}

export type ShortcutBlock = "scope" | "access" | null;

export interface ShortcutDraftState {
  readonly key: string;
  readonly when: string;
  readonly isWhenValid: boolean;
  readonly scope: ShortcutScope | null;
  readonly project: string | null;
}

/**
 * Whether a draft can be saved, and what saving writes. Keys cleared from an assigned shortcut save
 * it unassigned. Keys another command uses where the draft applies are refused.
 */
export function shortcutDraftModel(
  context: ShortcutContext,
  row: KeybindingRow | null,
  command: KeybindingCommand,
  draft: ShortcutDraftState,
  platform = navigator.platform,
) {
  const scope = draftShortcutScope(context, draft);
  const conflictRows = scopeShortcutRows(
    context,
    scope ?? (context.projectSelected ? "project" : "all"),
  ).filter((candidate) => candidate.command !== command);
  const clashes = clashingRows(
    conflictRows,
    { id: row?.id ?? "", command },
    { key: draft.key, when: draft.when },
    platform,
  );
  const baseline = initialShortcutDraft(row);
  const keysChanged = !isSameShortcutTarget(
    { command, key: draft.key, when: draft.when },
    { command, ...baseline },
  );
  // A project rule taken to every project is a change even with the same keys: the rule goes.
  const leavesProjectRule =
    scope === "all" &&
    row !== null &&
    context.projectSelected &&
    isProjectRow(row, context.projectRules);
  const target: ShortcutTarget | null = isShortcutDraft(draft.key)
    ? { command, key: draft.key, when: draft.when }
    : row !== null && !row.isUnassigned
      ? { command, key: row.key, when: "false" }
      : null;
  const blocked: ShortcutBlock =
    scope === null ? "scope" : canWriteScope(context, scope, command) ? null : "access";
  const dirty = keysChanged || leavesProjectRule;
  return {
    scope,
    conflictRows,
    clashes,
    dirty,
    blocked,
    target,
    canSave:
      dirty && blocked === null && draft.isWhenValid && clashes.length === 0 && target !== null,
  };
}

/**
 * Saving where the list is. Only a project's own list hands its rule over to every project; from
 * the shared list, a change for every project leaves the project's rule alone.
 */
export function shortcutSavePlan(
  context: ShortcutContext,
  row: KeybindingRow | null,
  target: ShortcutTarget,
  scope: ShortcutScope,
): ShortcutChange {
  const projectRule = projectRuleFor(context.projectRules, target.command) ?? null;
  return planShortcutSave({
    row,
    sharedRow: sharedShortcutRow(context, row, target.command),
    draft: target,
    scope,
    projectRule: scope === "all" && !context.projectSelected ? null : projectRule,
  });
}

/** In a project's list its own rule goes; otherwise a changed shortcut takes its default keys. */
export function shortcutResetPlan(
  context: ShortcutContext,
  row: KeybindingRow,
): ShortcutChange | null {
  const projectRule =
    context.projectSelected && isProjectRow(row, context.projectRules)
      ? (projectRuleFor(context.projectRules, row.command) ?? null)
      : null;
  if (projectRule !== null) {
    return canWriteScope(context, "project", row.command)
      ? planShortcutReset({
          row,
          sharedRow: sharedShortcutRow(context, null, row.command),
          projectRule,
        })
      : null;
  }
  if (context.projectSelected || !context.canWriteAll || row.source !== "Custom") return null;
  return planShortcutReset({ row, sharedRow: null, projectRule: null });
}

/** Unassigning where the list is. A shortcut someone added is removed instead. */
export function shortcutUnassignPlan(
  context: ShortcutContext,
  row: KeybindingRow,
): ShortcutChange | null {
  const scope: ShortcutScope = context.projectSelected ? "project" : "all";
  if (row.isUnassigned || !canWriteScope(context, scope, row.command)) return null;
  if (scope === "all" && row.source !== "Default") return null;
  return shortcutSavePlan(
    context,
    row,
    { command: row.command, key: row.key, when: "false" },
    scope,
  );
}

/** Removing a shortcut someone added, which only the shared list offers. */
export function shortcutRemovePlan(
  context: ShortcutContext,
  row: KeybindingRow,
): ShortcutChange | null {
  if (context.projectSelected || !context.canWriteAll) return null;
  if (row.source === "Default" || (row.isUnassigned && row.defaultKey !== null)) return null;
  return planShortcutRemove(row);
}

/** Whether a change writes a project's own rule, as opposed to clearing one or writing for all. */
export function writesProjectRule(change: ShortcutChange): boolean {
  return change.steps.some((step) => step.kind === "project" && step.rule !== null);
}
