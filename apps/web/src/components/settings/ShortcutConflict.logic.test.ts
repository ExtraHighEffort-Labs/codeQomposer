import { describe, expect, it } from "vite-plus/test";
import type { KeybindingCommand, KeybindingRule } from "@t3tools/contracts";
import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
  parseKeybindingShortcut,
} from "@t3tools/shared/keybindings";

import { buildKeybindingRows, type KeybindingRow } from "./KeybindingsSettings.logic";
import { keyboardMarks, keyboardRows, shortcutConflictState } from "./ShortcutConflict.logic";

const rowsFor = (platform: string, custom: ReadonlyArray<KeybindingRule> = []) =>
  buildKeybindingRows(
    mergeWithDefaultKeybindings(compileResolvedKeybindingsConfig(custom)),
    platform,
  );

const rowOf = (rows: ReadonlyArray<KeybindingRow>, command: KeybindingCommand) => {
  const row = rows.find((candidate) => candidate.command === command);
  if (!row) throw new Error(`No row for ${command}`);
  return row;
};

const shortcut = (key: string) => {
  const parsed = parseKeybindingShortcut(key);
  if (!parsed) throw new Error(`Not a shortcut: ${key}`);
  return parsed;
};

describe("ShortcutConflict.logic", () => {
  it.each<{
    platform: string;
    draft: string;
    custom?: ReadonlyArray<KeybindingRule>;
    commands: ReadonlyArray<string>;
    suggestion: string | null;
  }>([
    { platform: "Win32", draft: "mod+j", commands: ["Toggle terminal"], suggestion: "mod+alt+j" },
    { platform: "Win32", draft: "ctrl+j", commands: ["Toggle terminal"], suggestion: "ctrl+alt+j" },
    // Taken only in the terminal is still taken, and the row's own keys are no suggestion.
    {
      platform: "Win32",
      draft: "mod+j",
      custom: [{ command: "diff.toggle", key: "mod+alt+j", when: "terminalFocus" }],
      commands: ["Toggle terminal"],
      suggestion: "mod+alt+shift+j",
    },
    {
      platform: "Win32",
      draft: "mod+d",
      commands: ["Split terminal", "Toggle diff"],
      suggestion: "mod+alt+d",
    },
    // macOS keeps Option-Command-D for the Dock.
    {
      platform: "MacIntel",
      draft: "mod+d",
      commands: ["Split terminal", "Toggle diff"],
      suggestion: "mod+alt+shift+d",
    },
    { platform: "Win32", draft: "mod+alt+a", commands: ["Choose a theme"], suggestion: null },
    { platform: "Win32", draft: "f6", commands: ["Focus next workspace area"], suggestion: null },
  ])(
    "suggests $suggestion when $draft is taken on $platform",
    ({ platform, draft, custom, commands, suggestion }) => {
      const rows = rowsFor(platform, custom);
      const state = shortcutConflictState(rowOf(rows, "preview.toggle"), rows, draft, platform);

      expect(state).toMatchObject({ kind: "taken", commands });
      expect(state.kind === "taken" ? (state.suggestion?.key ?? null) : undefined).toBe(suggestion);
    },
  );

  it("stays quiet on a row's own keys and says when other keys are free, unassigned rows too", () => {
    const rows = rowsFor("Win32", [
      { command: "chat.newLocal", key: "mod+shift+n", when: "false" },
    ]);
    const preview = rowOf(rows, "preview.toggle");
    const unassigned = rowOf(rows, "chat.newLocal");

    expect(shortcutConflictState(preview, rows, "", "Win32").kind).toBe("idle");
    expect(shortcutConflictState(preview, rows, "mod+shift+j", "Win32").kind).toBe("idle");
    expect(shortcutConflictState(preview, rows, "mod+alt+j", "Win32").kind).toBe("free");
    expect(shortcutConflictState(unassigned, rows, "mod+shift+n", "Win32").kind).toBe("idle");
    // Other keys bring back its default condition, which New conversation shares.
    expect(shortcutConflictState(unassigned, rows, "mod+n", "Win32")).toMatchObject({
      kind: "taken",
      commands: ["New conversation"],
    });
  });

  it.each([
    {
      platform: "Win32",
      draft: "mod+j",
      suggestion: "mod+alt+j",
      marks: { ctrl: "pressed", j: "pressed", alt: "candidate" },
    },
    {
      platform: "MacIntel",
      draft: "mod+shift+d",
      suggestion: "mod+alt+shift+d",
      marks: { meta: "pressed", shift: "pressed", d: "pressed", alt: "candidate" },
    },
    { platform: "Win32", draft: "f6", suggestion: null, marks: null },
  ])(
    "marks the keys of $draft on a $platform keyboard",
    ({ platform, draft, suggestion, marks }) => {
      const found = keyboardMarks(
        shortcut(draft),
        suggestion === null ? null : shortcut(suggestion),
        platform,
      );
      const drawn = new Set(keyboardRows(platform).flatMap((row) => row.keys.map((key) => key.id)));

      expect(found && Object.fromEntries(found)).toEqual(marks);
      expect([...(found?.keys() ?? [])].filter((id) => !drawn.has(id))).toEqual([]);
    },
  );
});
