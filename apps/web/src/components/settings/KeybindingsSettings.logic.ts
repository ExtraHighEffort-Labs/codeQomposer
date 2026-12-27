import {
  STATIC_KEYBINDING_COMMANDS,
  type ClientSettings,
  type KeybindingCommand,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  createKeybindingShortcutMatcher,
  ctrlShiftPunctuationKey,
  duplicateSymbolLetterKey,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
  US_SHIFTED_TO_UNSHIFTED_KEYS,
} from "@t3tools/shared/keybindings";
import { foldSearchText } from "@t3tools/shared/path";
import { mSource, msg, type Msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import {
  formatShortcutKeyParts,
  formatShortcutLabel,
  shortcutConflictKey,
  shortcutForContext,
  shortcutKeyFromEvent,
} from "../../keybindings";
import { getKeyboardLayoutMap } from "@t3tools/shared/keyboardLayout";
import { isMacPlatform } from "../../lib/utils";
import { METRIC_OPTIONS, WINDOW_OPTIONS } from "../usage/usageShortcuts";

// Rank every usage command; mixing rank and alphabetical comparisons makes order input-dependent.
const usageCommandOrder = new Map<KeybindingCommand, number>(
  [
    "usage.open" as const,
    ...[...METRIC_OPTIONS, ...WINDOW_OPTIONS].map((option) => option.command),
  ].map((command, index) => [command, index]),
);

const firstUsageCommand = METRIC_OPTIONS[0].command;

function compareCommands(
  left: KeybindingCommand,
  right: KeybindingCommand,
  key: (command: KeybindingCommand) => string,
): number {
  const leftRank = usageCommandOrder.get(left);
  const rightRank = usageCommandOrder.get(right);
  if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
  return key(leftRank === undefined ? left : firstUsageCommand).localeCompare(
    key(rightRank === undefined ? right : firstUsageCommand),
  );
}

export type KeybindingSource = "Default" | "Custom" | "Project";

export interface KeybindingRow {
  readonly id: string;
  readonly command: KeybindingCommand;
  readonly key: string;
  readonly when: string;
  readonly source: KeybindingSource;
  readonly isUnassigned: boolean;
  readonly defaultKey: string | null;
  readonly defaultWhen: string;
  readonly binding: ResolvedKeybindingRule;
  readonly conflicts: ReadonlyArray<string>;
  readonly previewLabels: ReadonlyArray<string>;
}

export type WhenVariableOption = string;
export type KeybindingCommandOption = KeybindingCommand;

const CORE_WHEN_VARIABLES = [
  "terminalFocus",
  "terminalOpen",
  "previewOpen",
  "composerEmpty",
  "isWeb",
  "isDesktop",
  "true",
  "false",
] as const;

const DEFAULT_WHEN_VARIABLES = new Set<string>(CORE_WHEN_VARIABLES);
for (const binding of DEFAULT_RESOLVED_KEYBINDINGS) {
  collectWhenIdentifiersFromNode(binding.whenAst, DEFAULT_WHEN_VARIABLES);
}

export const DEFAULT_WHEN_VARIABLE =
  [...DEFAULT_WHEN_VARIABLES].find(
    (identifier) => identifier !== "true" && identifier !== "false",
  ) ?? "terminalFocus";
const KNOWN_WHEN_VARIABLES = new Set(DEFAULT_WHEN_VARIABLES);

function shortcutToKeybindingParts(shortcut: KeybindingShortcut): ReadonlyArray<string> {
  const parts: string[] = [];
  if (shortcut.modKey) parts.push("mod");
  if (shortcut.metaKey) parts.push("meta");
  if (shortcut.ctrlKey) parts.push("ctrl");
  if (shortcut.altKey) parts.push("alt");
  if (shortcut.shiftKey) parts.push("shift");
  parts.push(shortcut.key === " " ? "space" : shortcut.key === "escape" ? "esc" : shortcut.key);
  return parts;
}

export function shortcutToKeybindingInput(shortcut: KeybindingShortcut): string {
  return shortcutToKeybindingParts(shortcut).join("+");
}

/** One label for each key of a shortcut, in the order people press them. */
export function shortcutKeyLabels(
  shortcut: KeybindingShortcut,
  platform = navigator.platform,
): ReadonlyArray<string> {
  return formatShortcutKeyParts(shortcut, platform);
}

/** A recorded or pasted shortcut as people read it. Text that is not a shortcut stays as it is. */
export function keyDraftLabel(keyDraft: string, platform = navigator.platform): string {
  const shortcut = isShortcutDraft(keyDraft) ? parseKeybindingShortcut(keyDraft) : null;
  return shortcut ? formatShortcutLabel(shortcut, platform) : keyDraft;
}

export function isShortcutDraft(keyDraft: string): boolean {
  return keyDraft.trim().length > 0 && parseKeybindingShortcut(keyDraft) !== null;
}

/** Plain words for each condition: when it holds, and when it does not. */
const WHEN_PHRASES: Record<string, readonly [holds: string | Msg, fails: string | Msg]> = {
  terminalFocus: [msg("in the terminal"), msg("outside the terminal")],
  terminalOpen: [msg("terminal open"), msg("terminal closed")],
  previewFocus: [msg("in the preview"), msg("outside the preview")],
  previewOpen: [msg("preview open"), msg("preview closed")],
  rightPanelOpen: [msg("right panel open"), msg("right panel closed")],
  modelPickerOpen: [msg("model picker open"), msg("model picker closed")],
  composerFocus: [msg("in the composer"), msg("outside the composer")],
  composerEmpty: [msg("composer empty"), msg("composer not empty")],
  editableFocus: [msg("in a text field"), msg("outside text fields")],
  turnRunning: [msg("while an agent works"), msg("while no agent works")],
  draftThreadRoute: [msg("in a new conversation"), msg("in an existing conversation")],
  usagePageOpen: [msg("on the Usage page"), msg("away from the Usage page")],
  isDesktop: [msg("in the desktop app"), msg("in a browser")],
  isWeb: [msg("in a browser"), msg("in the desktop app")],
  true: [
    msg({ context: "when a shortcut applies" })`always`,
    msg({ context: "when a shortcut applies" })`never`,
  ],
  false: [
    msg({ context: "when a shortcut applies" })`never`,
    msg({ context: "when a shortcut applies" })`always`,
  ],
};

/** The plain words for one condition, or null for one codeQomposer does not know. */
export function whenVariableLabel(name: string, resolve: MessageResolver = mSource): string | null {
  const phrases = Object.hasOwn(WHEN_PHRASES, name) ? WHEN_PHRASES[name] : undefined;
  return phrases ? resolve(phrases[0]) : null;
}

/**
 * When a shortcut applies, in plain words. Null for conditions too involved to say plainly or not
 * known here, which show their expression instead.
 */
export function whenSummary(
  node: KeybindingWhenNode | undefined,
  resolve: MessageResolver = mSource,
): string | null {
  if (!node) return resolve(msg({ context: "when a shortcut applies" })`always`);
  const leaf = (candidate: KeybindingWhenNode): string | null => {
    const negated = candidate.type === "not";
    const identifier = negated ? candidate.node : candidate;
    if (identifier.type !== "identifier") return null;
    const phrases = Object.hasOwn(WHEN_PHRASES, identifier.name)
      ? WHEN_PHRASES[identifier.name]
      : undefined;
    return phrases ? resolve(phrases[negated ? 1 : 0]) : null;
  };
  if (node.type !== "and" && node.type !== "or") return leaf(node);
  const operator = node.type;
  const flatten = (candidate: KeybindingWhenNode): KeybindingWhenNode[] =>
    candidate.type === operator
      ? [...flatten(candidate.left), ...flatten(candidate.right)]
      : [candidate];
  const phrases: string[] = [];
  for (const child of flatten(node)) {
    const phrase = leaf(child);
    if (phrase === null) return null;
    phrases.push(phrase);
  }
  return phrases.reduce((first, second) =>
    operator === "and"
      ? resolve(msg({ context: "two conditions that must both hold" })`${{ first }}, ${{ second }}`)
      : resolve(
          msg({ context: "two conditions, either is enough" })`${{ first }} or ${{ second }}`,
        ),
  );
}

export function whenAstToExpression(node: KeybindingWhenNode | undefined): string {
  if (!node) return "";
  switch (node.type) {
    case "identifier":
      return node.name;
    case "not":
      return `!${wrapWhenExpression(node.node)}`;
    case "and":
      return `${wrapWhenExpression(node.left)} && ${wrapWhenExpression(node.right)}`;
    case "or":
      return `${wrapWhenExpression(node.left)} || ${wrapWhenExpression(node.right)}`;
  }
}

export function whenNodeRemoveLabel(
  node: KeybindingWhenNode,
  depth: number,
  resolve: MessageResolver = mSource,
): string {
  if (depth === 0) return resolve(msg("Clear all conditions"));
  if (node.type === "identifier" || (node.type === "not" && node.node.type === "identifier")) {
    return resolve(msg("Remove condition"));
  }
  return resolve(msg("Remove group and its conditions"));
}

function wrapWhenExpression(node: KeybindingWhenNode): string {
  if (node.type === "identifier" || node.type === "not") return whenAstToExpression(node);
  return `(${whenAstToExpression(node)})`;
}

export function parseWhenExpressionDraft(
  expression: string,
  resolve: MessageResolver = mSource,
): { ok: true; value: KeybindingWhenNode | undefined } | { ok: false; message: string } {
  const trimmed = expression.trim();
  if (trimmed.length === 0) return { ok: true, value: undefined };

  const ast = parseKeybindingWhenExpression(trimmed);
  if (!ast) {
    return {
      ok: false,
      message: resolve(msg("Join condition names with !, &&, || and parentheses.")),
    };
  }

  return { ok: true, value: ast };
}

function sourceForBinding(binding: ResolvedKeybindingRule): KeybindingSource {
  if (String(binding.command).startsWith("script.")) {
    const source: KeybindingSource = "Project";
    return source;
  }

  const bindingKey = shortcutToKeybindingInput(binding.shortcut);
  const bindingWhen = whenAstToExpression(binding.whenAst);
  const isDefault = DEFAULT_RESOLVED_KEYBINDINGS.some(
    (entry) =>
      entry.command === binding.command &&
      shortcutToKeybindingInput(entry.shortcut) === bindingKey &&
      whenAstToExpression(entry.whenAst) === bindingWhen,
  );

  const source: KeybindingSource = isDefault ? "Default" : "Custom";
  return source;
}

function defaultBindingForBinding(
  binding: ResolvedKeybindingRule,
  keybindings: ResolvedKeybindingsConfig,
): ResolvedKeybindingRule | undefined {
  const bindingKey = shortcutToKeybindingInput(binding.shortcut);
  const bindingWhen = whenAstToExpression(binding.whenAst);
  const isBound = (entry: ResolvedKeybindingRule) =>
    keybindings.some(
      (other) =>
        other.command === entry.command &&
        shortcutToKeybindingInput(other.shortcut) === shortcutToKeybindingInput(entry.shortcut) &&
        [whenAstToExpression(entry.whenAst), "false"].includes(whenAstToExpression(other.whenAst)),
    );
  // An edited row does not record which default it replaced; a default the command still has,
  // or that is unassigned, cannot be it.
  const findDefault = (matches: (entry: ResolvedKeybindingRule) => boolean) =>
    DEFAULT_RESOLVED_KEYBINDINGS.find((entry) => matches(entry) && !isBound(entry)) ??
    DEFAULT_RESOLVED_KEYBINDINGS.find(matches);

  return (
    DEFAULT_RESOLVED_KEYBINDINGS.find(
      (entry) =>
        entry.command === binding.command &&
        shortcutToKeybindingInput(entry.shortcut) === bindingKey &&
        whenAstToExpression(entry.whenAst) === bindingWhen,
    ) ??
    (bindingWhen === "false"
      ? DEFAULT_RESOLVED_KEYBINDINGS.find(
          (entry) =>
            entry.command === binding.command &&
            shortcutToKeybindingInput(entry.shortcut) === bindingKey,
        )
      : undefined) ??
    findDefault(
      (entry) =>
        entry.command === binding.command && whenAstToExpression(entry.whenAst) === bindingWhen,
    ) ??
    findDefault((entry) => entry.command === binding.command)
  );
}

function keybindingRowId(command: KeybindingCommand, key: string, when: string): string {
  return `${command}\u0000${key}\u0000${when}`;
}

function conflictsWithWhen(leftWhen: string, rightWhen: string): boolean {
  if (leftWhen === "false" || rightWhen === "false") return false;
  // An empty condition and "true" are both always active.
  const always = (when: string) => when.length === 0 || when === "true";
  return always(leftWhen) || always(rightWhen) || leftWhen === rightWhen;
}

export function keybindingConflictLabels(
  rows: ReadonlyArray<KeybindingRow>,
  input: { readonly rowId: string; readonly key: string; readonly when: string },
  platform = navigator.platform,
  resolve: MessageResolver = mSource,
): ReadonlyArray<string> {
  if (input.key.trim().length === 0) return [];
  const shortcut = parseKeybindingShortcut(input.key);
  if (!shortcut) return [];
  // Compare resolved chords so mod+k and ctrl+k collide where mod is Ctrl.
  const conflictKey = shortcutConflictKey(shortcut, platform);
  const conflicts: Array<string> = [];
  for (const candidate of rows) {
    if (
      candidate.id !== input.rowId &&
      shortcutConflictKey(candidate.binding.shortcut, platform) === conflictKey &&
      conflictsWithWhen(candidate.when, input.when)
    ) {
      conflicts.push(commandLabel(candidate.command, resolve));
    }
  }
  return [...new Set(conflicts)].toSorted();
}

export interface KeybindingGroup {
  readonly id: string;
  readonly title: string | Msg;
  readonly rows: ReadonlyArray<KeybindingRow>;
}

const KEYBINDING_GROUPS = [
  {
    id: "navigation",
    title: msg("Navigation"),
    prefixes: [
      "sidebar",
      "rightPanel",
      "threadPanel",
      "commandPalette",
      "filePicker",
      "projectSearch",
      "editor",
      "navigation",
      "view",
      "workspace",
    ],
  },
  { id: "threads", title: msg("Conversations"), prefixes: ["thread", "chat", "pullRequest"] },
  { id: "composer", title: msg("Composer"), prefixes: ["composer", "modelPicker"] },
  { id: "terminal", title: msg("Terminal"), prefixes: ["terminal"] },
  { id: "preview", title: msg("Preview and diffs"), prefixes: ["preview", "design", "diff"] },
  {
    id: "appearance",
    title: msg("Appearance"),
    prefixes: ["theme", "appearance", "themeEditor"],
  },
  { id: "usage", title: msg("Usage"), prefixes: ["usage"] },
  { id: "scripts", title: msg("Project scripts"), prefixes: ["script"] },
] as const;
const OTHER_KEYBINDING_GROUP = {
  id: "other",
  title: msg({ context: "keybinding group" })`Other`,
} as const;

function keybindingGroupFor(command: KeybindingCommand): { id: string; title: string | Msg } {
  const prefix = String(command).split(".")[0] ?? "";
  return (
    KEYBINDING_GROUPS.find((group) => (group.prefixes as ReadonlyArray<string>).includes(prefix)) ??
    OTHER_KEYBINDING_GROUP
  );
}

export function groupKeybindingRows(
  rows: ReadonlyArray<KeybindingRow>,
): ReadonlyArray<KeybindingGroup> {
  const rowsByGroup = new Map<string, Array<KeybindingRow>>();
  for (const row of rows) {
    const group = keybindingGroupFor(row.command);
    const bucket = rowsByGroup.get(group.id);
    if (bucket) bucket.push(row);
    else rowsByGroup.set(group.id, [row]);
  }
  return [...KEYBINDING_GROUPS, OTHER_KEYBINDING_GROUP].flatMap((group) => {
    const groupRows = rowsByGroup.get(group.id);
    return groupRows ? [{ id: group.id, title: group.title, rows: groupRows }] : [];
  });
}

export function buildKeybindingRows(
  keybindings: ResolvedKeybindingsConfig,
  platform = navigator.platform,
  sendShortcut: ClientSettings["sendShortcut"] = "enter",
  resolve: MessageResolver = mSource,
): ReadonlyArray<KeybindingRow> {
  // Multiline sending can use either shortcut; settings have no active composer prompt.
  const modifierModes =
    sendShortcut === "mod-enter-multiline" ? [false, true] : [sendShortcut === "mod-enter"];
  const previewLabels = keybindings.map(() => new Set<string>());
  for (const composerRequiresModifier of modifierModes) {
    const laterBindings = new Set<string>();
    for (let index = keybindings.length - 1; index >= 0; index--) {
      const binding = keybindings[index]!;
      const when = whenAstToExpression(binding.whenAst);
      if (when === "false") continue;
      const shortcut = shortcutForContext(binding, { composerRequiresModifier });
      const key = shortcutConflictKey(shortcut, platform);
      const conditionKey = `${key}:${when === "true" ? "" : when}`;
      // Distinct conditions may still apply in other focus contexts.
      if (!laterBindings.has(`${key}:`) && !laterBindings.has(conditionKey)) {
        previewLabels[index]!.add(formatShortcutLabel(shortcut, platform));
      }
      laterBindings.add(conditionKey);
    }
  }
  const rowsById = new Map<string, KeybindingRow>();
  for (const [index, binding] of keybindings.entries()) {
    const defaultBinding = defaultBindingForBinding(binding, keybindings);
    const key = shortcutToKeybindingInput(binding.shortcut);
    const when = whenAstToExpression(binding.whenAst);
    const id = keybindingRowId(binding.command, key, when);
    rowsById.set(id, {
      id,
      command: binding.command,
      key,
      when,
      source: sourceForBinding(binding),
      isUnassigned: when === "false",
      defaultKey: defaultBinding ? shortcutToKeybindingInput(defaultBinding.shortcut) : null,
      defaultWhen: whenAstToExpression(defaultBinding?.whenAst),
      binding,
      conflicts: [],
      previewLabels: [...previewLabels[index]!],
    });
  }
  const rows = [...rowsById.values()];

  const byChord = new Map<string, KeybindingRow[]>();
  for (const row of rows) {
    if (row.isUnassigned) continue;
    const chord = shortcutConflictKey(row.binding.shortcut, platform);
    const bucket = byChord.get(chord);
    if (bucket) bucket.push(row);
    else byChord.set(chord, [row]);
  }

  const rowsWithConflicts = rows.map((row) => {
    const candidates = byChord.get(shortcutConflictKey(row.binding.shortcut, platform));
    if (row.isUnassigned || !candidates || candidates.length < 2) return row;
    const conflicts = keybindingConflictLabels(
      candidates.filter((candidate) => candidate.command !== row.command),
      {
        rowId: row.id,
        key: row.key,
        when: row.when,
      },
      platform,
      resolve,
    );
    return conflicts.length > 0 ? { ...row, conflicts } : row;
  });

  rowsWithConflicts.sort((left, right) => {
    const commandCompare = compareCommands(left.command, right.command, (command) => command);
    if (commandCompare !== 0) return commandCompare;
    return left.key.localeCompare(right.key);
  });

  return rowsWithConflicts;
}

const SOURCE_ADDED = msg({ context: "a keyboard shortcut that has no default" })`Added`;
const SOURCE_CHANGED = msg({
  context: "a keyboard shortcut that differs from its default",
})`Changed`;
const SOURCE_PROJECT = msg({ context: "keybinding source badge" })`Project`;

/** The word a row shows for where its shortcut comes from. A default shows none. */
export function keybindingSourceLabel(
  row: Pick<KeybindingRow, "source" | "defaultKey">,
  resolve: MessageResolver = mSource,
): string | null {
  switch (row.source) {
    case "Default":
      return null;
    case "Project":
      return resolve(SOURCE_PROJECT);
    case "Custom":
      return resolve(row.defaultKey === null ? SOURCE_ADDED : SOURCE_CHANGED);
  }
}

// Queries often omit accents and labels can arrive decomposed, so "creer" and "cre\u0301er" match "Créer".
function matchesSearchQuery(text: string, query: string): boolean {
  return foldSearchText(text).includes(foldSearchText(query.trim()));
}

export function commandMatchesQuery(
  command: KeybindingCommand,
  query: string,
  resolve: MessageResolver = mSource,
): boolean {
  return matchesSearchQuery(`${command} ${commandLabel(command, resolve)}`, query);
}

const shortcutSearchAliases = new Map([
  ["cmd", "meta"],
  ["command", "meta"],
  ["⌘", "meta"],
  ["control", "ctrl"],
  ["⌃", "ctrl"],
  ["option", "alt"],
  ["⌥", "alt"],
  ["⇧", "shift"],
  ["escape", "esc"],
]);

function shortcutSearchToken(part: string): string {
  const token = foldSearchText(part);
  return shortcutSearchAliases.get(token) ?? token;
}

function shortcutMatchesQuery(
  shortcut: KeybindingShortcut,
  tokens: ReadonlyArray<string>,
  platform: string,
): boolean {
  if (tokens.length === 0) return false;
  const parts = [
    ...shortcutToKeybindingParts(shortcut),
    ...formatShortcutKeyParts(shortcut, platform),
  ].map(shortcutSearchToken);
  return tokens.every((token) => parts.includes(token));
}

const UNASSIGNED_LABEL = msg({
  context: "keyboard shortcut with no key assigned",
})`Unassigned`;

export function filterKeybindingRows(
  rows: ReadonlyArray<KeybindingRow>,
  query: string,
  resolve: MessageResolver = mSource,
  platform = navigator.platform,
): ReadonlyArray<KeybindingRow> {
  const textQuery = foldSearchText(query.trim());
  if (textQuery.length === 0) return rows;
  if (textQuery === "+") return rows.filter((row) => row.binding.shortcut.key === "+");
  const shortcutTokens = textQuery
    .replace(/[⌘⌃⌥⇧]/g, " $& ")
    .split(/[+\s]+/)
    .filter(Boolean)
    .map(shortcutSearchToken);
  // A leading +, a doubled separator (cmd++), or a trailing + in ⌘+ denotes the key itself.
  if (/^\+|\+\s*\+|[⌘⌃⌥⇧]\s*\+$/.test(textQuery)) shortcutTokens.push("+");
  return rows.filter(
    (row) =>
      shortcutMatchesQuery(row.binding.shortcut, shortcutTokens, platform) ||
      [
        row.command,
        commandLabel(row.command, resolve),
        row.key,
        // People search for the words and keys they see, not only for what the file stores.
        row.isUnassigned ? resolve(UNASSIGNED_LABEL) : "",
        formatShortcutLabel(row.binding.shortcut, platform),
        row.when,
        whenSummary(row.binding.whenAst, resolve) ?? "",
        row.source,
        keybindingSourceLabel(row, resolve) ?? "",
      ].some((text) => foldSearchText(text).includes(textQuery)),
  );
}

export type ShortcutFilter = "all" | "modified" | "unassigned" | "conflicts";

export function shortcutList(
  rows: ReadonlyArray<KeybindingRow>,
  commands: ReadonlyArray<KeybindingCommand>,
  filter: ShortcutFilter,
  query: string,
  hasOverride: (row: KeybindingRow) => boolean,
  resolve: MessageResolver = mSource,
  platform = navigator.platform,
) {
  const matches = filterKeybindingRows(rows, query, resolve, platform);
  const bound = new Set(rows.map((row) => row.command));
  const matchesUnassigned = matchesSearchQuery(resolve(UNASSIGNED_LABEL), query);
  const unbound =
    filter === "all" || filter === "unassigned"
      ? commands.filter(
          (command) =>
            !bound.has(command) &&
            (matchesUnassigned || commandMatchesQuery(command, query, resolve)),
        )
      : [];
  return {
    unbound,
    rows: matches.filter((row) => {
      switch (filter) {
        case "all":
          return true;
        case "modified":
          return row.source !== "Default" || hasOverride(row);
        case "unassigned":
          return row.isUnassigned;
        case "conflicts":
          return row.conflicts.length > 0;
      }
    }),
  };
}

function collectWhenIdentifiersFromNode(
  node: KeybindingWhenNode | undefined,
  identifiers: Set<string>,
): void {
  if (!node) return;
  switch (node.type) {
    case "identifier":
      identifiers.add(node.name);
      return;
    case "not":
      collectWhenIdentifiersFromNode(node.node, identifiers);
      return;
    case "and":
    case "or":
      collectWhenIdentifiersFromNode(node.left, identifiers);
      collectWhenIdentifiersFromNode(node.right, identifiers);
      return;
  }
}

function isKnownWhenVariable(identifier: string): boolean {
  return KNOWN_WHEN_VARIABLES.has(identifier);
}

export function unknownWhenVariables(node: KeybindingWhenNode | undefined): ReadonlyArray<string> {
  const identifiers = new Set<string>();
  collectWhenIdentifiersFromNode(node, identifiers);
  return [...identifiers].filter((identifier) => !isKnownWhenVariable(identifier)).toSorted();
}

export function buildWhenVariableOptions(): ReadonlyArray<WhenVariableOption> {
  return [...KNOWN_WHEN_VARIABLES].toSorted((left, right) => {
    const leftCoreIndex = CORE_WHEN_VARIABLES.indexOf(left as (typeof CORE_WHEN_VARIABLES)[number]);
    const rightCoreIndex = CORE_WHEN_VARIABLES.indexOf(
      right as (typeof CORE_WHEN_VARIABLES)[number],
    );
    if (leftCoreIndex !== -1 || rightCoreIndex !== -1) {
      return (
        (leftCoreIndex === -1 ? Number.MAX_SAFE_INTEGER : leftCoreIndex) -
        (rightCoreIndex === -1 ? Number.MAX_SAFE_INTEGER : rightCoreIndex)
      );
    }
    return left.localeCompare(right);
  });
}

export function buildKeybindingCommandOptions(
  keybindings: ResolvedKeybindingsConfig,
  resolve: MessageResolver = mSource,
): ReadonlyArray<KeybindingCommandOption> {
  const commands = new Set<KeybindingCommand>(STATIC_KEYBINDING_COMMANDS);
  for (const binding of keybindings) {
    commands.add(binding.command);
  }
  const labels = new Map<KeybindingCommand, string>();
  const label = (command: KeybindingCommand) => {
    const cached = labels.get(command);
    if (cached !== undefined) return cached;
    const text = commandLabel(command, resolve);
    labels.set(command, text);
    return text;
  };
  return [...commands].toSorted((left, right) => compareCommands(left, right, label));
}

const COMMAND_LABELS: Partial<Record<KeybindingCommand, string>> = {
  "workspace.focusNext": msg("Focus next workspace area"),
  "workspace.focusPrevious": msg("Focus previous workspace area"),
  "composer.sendAlternate": msg("Send the other way (queue or steer)"),
  "composer.sendBackground": msg("Start in the background"),
  "composer.sendAndNewThread": msg("Send and start a new conversation"),
  "composer.sendAndNextThread": msg("Send and go to the next conversation"),
  "composer.dictation": msg("Start or finish dictation"),
  "thread.steerQueuedMessage": msg("Send first queued message"),
  "thread.editQueuedMessage": msg("Edit last queued message"),
  "thread.copyReference": msg("Copy right panel link or conversation reference"),
  "thread.recent.next": msg("Next recent conversation"),
  "thread.recent.previous": msg("Previous recent conversation"),
  "sidebar.toggle": msg("Toggle sidebar"),
  "navigation.back": msg("Go back"),
  "navigation.forward": msg("Go forward"),
  "terminal.toggle": msg("Toggle terminal"),
  "terminal.split": msg("Split terminal"),
  "terminal.splitVertical": msg("Split terminal vertically"),
  "terminal.new": msg("New terminal"),
  "terminal.close": msg("Close terminal"),
  "terminal.previous": msg("Previous terminal"),
  "terminal.next": msg("Next terminal"),
  "rightPanel.toggle": msg("Toggle right panel"),
  "rightPanel.new": msg("New right panel tab"),
  "threadPanel.toggle": msg("Toggle conversation details"),
  "rightPanel.toggleMaximized": msg("Maximize or restore right panel"),
  "rightPanel.close": msg("Close right panel tab"),
  "pullRequest.copyNumber": msg("Copy pull request number"),
  "design.toggle": msg("Switch between Design and Code"),
  "diff.toggle": msg("Toggle diff"),
  "preview.toggle": msg("Toggle preview"),
  "preview.refresh": msg("Reload preview"),
  "preview.zoomIn": msg("Zoom in on preview"),
  "preview.zoomOut": msg("Zoom out of preview"),
  "preview.resetZoom": msg("Reset preview zoom"),
  "commandPalette.toggle": msg("Toggle command palette"),
  "filePicker.toggle": msg("Toggle file picker"),
  "projectSearch.toggle": msg("Toggle project search"),
  "usage.open": msg("Toggle usage"),
  "theme.select": msg("Choose a theme"),
  "appearance.cycle": msg("Switch between system, light and dark"),
  "themeEditor.toggle": msg("Toggle theme editor"),
  "composer.stash": msg("Stash or restore the prompt"),
  "composer.host": msg("Choose the environment"),
  "composer.cycleHost": msg("Switch to the next environment"),
  "composer.effort": msg("Choose the effort"),
  "composer.increaseEffort": msg("Increase effort"),
  "composer.decreaseEffort": msg("Decrease effort"),
  "composer.mode": msg("Choose the permissions"),
  "composer.cycleMode": msg("Cycle composer modes"),
  "composer.workspace": msg("Choose the workspace"),
  "composer.previousWorktree": msg("Use the previous worktree"),
  "composer.branch": msg("Choose the branch"),
  "chat.new": msg("New conversation"),
  "chat.newLocal": msg("New conversation in this project"),
  "chat.newWithoutProject": msg("New conversation without a project"),
  "chat.find": msg("Find in conversation"),
  "chat.citeSelection": msg("Cite the selected text"),
  "editor.openFavorite": msg("Open in your editor"),
  "modelPicker.toggle": msg("Choose the model"),
  "modelPicker.previousProvider": msg("Previous provider in the model picker"),
  "modelPicker.nextProvider": msg("Next provider in the model picker"),
  "thread.stop": msg("Stop the agent"),
  "thread.previous": msg("Previous conversation"),
  "thread.next": msg("Next conversation"),
  "thread.previousTurn": msg("Jump to the previous turn"),
  "thread.nextTurn": msg("Jump to the next turn"),
  "thread.toggleRead": msg("Mark conversation read or unread"),
  "thread.settle": msg("Settle conversation"),
  "thread.pin": msg("Pin conversation"),
  "thread.popout": msg("Pop conversation out into a window"),
  "thread.regenerateTitle": msg("Regenerate conversation title"),
  "thread.undo": msg("Undo the last conversation change"),
};

// Whole labels: search titles keep the encoded message, which cannot nest another one.
const USAGE_COMMAND_LABELS: Record<
  (typeof METRIC_OPTIONS)[number]["command"] | (typeof WINDOW_OPTIONS)[number]["command"],
  string
> = {
  "usage.cost": msg("Show usage cost"),
  "usage.tokens": msg("Show usage tokens"),
  "usage.limits": msg("Show usage limits"),
  "usage.period.day": msg("Show usage for the past 24 hours"),
  "usage.period.week": msg("Show usage for 7 days"),
  "usage.period.month": msg("Show usage for 30 days"),
  "usage.period.quarter": msg("Show usage for 90 days"),
};

const LATE_COMMAND_LABELS: Partial<Record<KeybindingCommand, string>> = {
  "view.reopenClosed": msg("Reopen closed tab"),
  "preview.focusUrl": msg("Focus preview address"),
  "preview.find": msg("Find in preview"),
};

export function commandLabel(
  command: KeybindingCommand,
  resolve: MessageResolver = mSource,
): string {
  const label = COMMAND_LABELS[command];
  if (label) return resolve(label);
  const usageLabel = USAGE_COMMAND_LABELS[command as keyof typeof USAGE_COMMAND_LABELS];
  if (usageLabel) return resolve(usageLabel);
  const lateLabel = LATE_COMMAND_LABELS[command];
  if (lateLabel) return resolve(lateLabel);
  const raw = String(command);
  if (raw.startsWith("thread.jump.")) {
    return resolve(msg`Jump to conversation ${{ n: raw.slice("thread.jump.".length) }}`);
  }
  if (raw.startsWith("modelPicker.jump.")) {
    return resolve(
      msg`Choose model ${{ n: raw.slice("modelPicker.jump.".length) }} in the model picker`,
    );
  }
  if (raw.startsWith("script.") && raw.endsWith(".run")) {
    return resolve(
      msg`Run script: ${{ name: titleCaseCommandSegment(raw.slice("script.".length, -".run".length)) }}`,
    );
  }
  return raw.split(".").map(titleCaseCommandSegment).join(": ");
}

function titleCaseCommandSegment(segment: string): string {
  const words: Array<string> = [];
  for (const part of segment.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[-_\s]+/)) {
    if (part.length > 0) {
      words.push(part.slice(0, 1).toUpperCase() + part.slice(1));
    }
  }
  return words.join(" ");
}

function recordedLayoutShortcutKey(
  event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  platform: string,
): string {
  const letterKey = duplicateSymbolLetterKey(event, getKeyboardLayoutMap());
  if (letterKey) return letterKey;
  const physicalKey = shortcutKeyFromEvent(event, platform);
  const layoutKey = ctrlShiftPunctuationKey(event) ?? event.key.toLowerCase();
  if (layoutKey.length !== 1 || (event.altKey && isMacPlatform(platform))) return physicalKey;
  // A non-Latin letter (Cyrillic, Greek, ...) stops matching once the user switches to a Latin layout.
  if (/^\p{L}$/u.test(layoutKey) && !/\p{Script=Latin}/u.test(layoutKey)) {
    return /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : physicalKey;
  }
  if (event.altKey) return physicalKey;
  // Normalize only US shifted glyphs at their US position. Other layouts can
  // produce the same glyph without Shift or at a different position.
  const unshiftedKey = event.shiftKey ? US_SHIFTED_TO_UNSHIFTED_KEYS.get(layoutKey) : undefined;
  return unshiftedKey === physicalKey ? physicalKey : layoutKey;
}

/** Esc with a modifier is a shortcut to record, not a cancel. */
export function isBareEscape(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return (
    event.key === "Escape" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
  );
}

function normalizeShortcutKeyToken(key: string): string | null {
  const normalized = key.toLowerCase();
  if (
    normalized === "meta" ||
    normalized === "control" ||
    normalized === "ctrl" ||
    normalized === "shift" ||
    normalized === "alt" ||
    normalized === "option"
  ) {
    return null;
  }
  if (normalized === " ") return "space";
  if (normalized === "escape") return "esc";
  if (normalized === "arrowup") return "arrowup";
  if (normalized === "arrowdown") return "arrowdown";
  if (normalized === "arrowleft") return "arrowleft";
  if (normalized === "arrowright") return "arrowright";
  if (normalized.length === 1) return normalized;
  if (/^f\d{1,2}$/.test(normalized)) return normalized;
  if (normalized === "enter" || normalized === "tab" || normalized === "backspace") {
    return normalized;
  }
  if (normalized === "delete" || normalized === "home" || normalized === "end") {
    return normalized;
  }
  if (normalized === "insert") return normalized;
  if (normalized === "pageup" || normalized === "pagedown") return normalized;
  return null;
}

export function keybindingFromKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> &
    Partial<Pick<KeyboardEvent, "getModifierState">>,
  platform: string,
  options?: {
    readonly layoutCharacter?: boolean;
  },
): string | null {
  // AltGr text can look like a plain letter or Ctrl+Alt chord that will never match this press.
  if (createKeybindingShortcutMatcher(event, platform).keys.size === 0) return null;
  const key = options?.layoutCharacter
    ? recordedLayoutShortcutKey(event, platform)
    : shortcutKeyFromEvent(event, platform);
  // Matching resolves a dead letter key (US Mac Option+E) to its letter.
  const deadLetter =
    key === "dead" && (event.altKey || event.metaKey || event.ctrlKey)
      ? event.code.match(/^Key([A-Z])$/)?.[1]
      : undefined;
  const keyToken = normalizeShortcutKeyToken(deadLetter ?? key);
  if (!keyToken) return null;

  const parts: string[] = [];
  if (isMacPlatform(platform)) {
    if (event.metaKey) parts.push("mod");
    if (event.ctrlKey) parts.push("ctrl");
  } else {
    if (event.ctrlKey) parts.push("mod");
    if (event.metaKey) parts.push("meta");
  }
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  parts.push(keyToken);
  return parts.join("+");
}
