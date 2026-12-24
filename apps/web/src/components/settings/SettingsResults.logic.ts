import { STATIC_KEYBINDING_COMMANDS, type KeybindingCommand } from "@t3tools/contracts";

import type { KeybindingRow } from "./KeybindingsSettings.logic";
import {
  keybindingSearchAnchorId,
  settingsResultPage,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";

/** The element the search field's `aria-controls` names. */
export const SETTINGS_RESULTS_ID = "settings-search-results";

/** The element the search field's `aria-activedescendant` names for a result. */
export function settingsResultId(item: Pick<SettingsSearchItem, "id">) {
  return `settings-search-result-${item.id}`;
}

export interface SettingsResultGroup {
  readonly to: SettingsPath;
  /** Each result with its place in the list the search returned. */
  readonly entries: ReadonlyArray<{ readonly item: SettingsSearchItem; readonly index: number }>;
}

/** Group by the page each result is listed under, without changing the individual result links. */
export function groupSettingsResults(
  results: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsResultGroup> {
  const groups = new Map<SettingsPath, { item: SettingsSearchItem; index: number }[]>();
  results.forEach((item, index) => {
    const destination = settingsResultPage(item);
    const entries = groups.get(destination);
    if (entries) entries.push({ item, index });
    else groups.set(destination, [{ item, index }]);
  });
  return [...groups].map(([to, entries]) => ({ to, entries }));
}

/**
 * Results in the order the pane shows them. Moving through these never jumps between groups, so
 * the search field should move through this list rather than the one the search returned.
 */
export function orderSettingsResults(
  results: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsSearchItem> {
  return groupSettingsResults(results).flatMap((group) => group.entries.map(({ item }) => item));
}

const SHORTCUT_COMMANDS = new Map<string, KeybindingCommand>(
  STATIC_KEYBINDING_COMMANDS.map((command) => [keybindingSearchAnchorId(command), command]),
);

/** The command a shortcut result is for, or null for any other result. */
export function shortcutResultCommand(item: SettingsSearchItem): KeybindingCommand | null {
  return item.to === "/settings/keybindings" ? (SHORTCUT_COMMANDS.get(item.id) ?? null) : null;
}

/**
 * The shortcut a result shows: the selected project's own when it has one, otherwise the one every
 * project shares. A command can have several; the first is the one search lands on.
 */
export function resolveShortcutResult(
  command: KeybindingCommand,
  sharedRows: ReadonlyArray<KeybindingRow>,
  projectRows: ReadonlyArray<KeybindingRow> | null,
): { readonly row: KeybindingRow | null; readonly projectOwned: boolean } {
  const shared = sharedRows.find((row) => row.command === command) ?? null;
  const own = projectRows?.find((row) => row.command === command);
  return own && own.id !== shared?.id
    ? { row: own, projectOwned: true }
    : { row: shared, projectOwned: false };
}
