import type { KeybindingShortcut } from "@t3tools/contracts";
import {
  EVENT_CODE_SHORTCUT_KEYS,
  isMacPlatform,
  parseKeybindingShortcut,
} from "@t3tools/shared/keybindings";

import { mSource } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { formatShortcutKeyLabel, shortcutConflictKey } from "../../keybindings";
import {
  isShortcutDraft,
  keybindingConflictLabels,
  shortcutToKeybindingInput,
  type KeybindingRow,
} from "./KeybindingsSettings.logic";

export interface ShortcutSuggestion {
  /** Keybinding input that keeps the draft's own words for its modifiers, such as `ctrl` or `mod`. */
  readonly key: string;
  readonly shortcut: KeybindingShortcut;
}

export type ShortcutConflictState =
  | { readonly kind: "idle" }
  | { readonly kind: "free"; readonly shortcut: KeybindingShortcut }
  | {
      readonly kind: "taken";
      readonly shortcut: KeybindingShortcut;
      readonly commands: ReadonlyArray<string>;
      readonly suggestion: ShortcutSuggestion | null;
    };

const IDLE: ShortcutConflictState = { kind: "idle" };

// Letters, digits and punctuation still match with Alt or Shift added. Named keys are left out:
// the system owns many of their chords, such as Ctrl+Alt+Delete.
const SUGGESTED_KEYS: ReadonlySet<string> = new Set([
  ..."abcdefghijklmnopqrstuvwxyz",
  ...Object.values(EVENT_CODE_SHORTCUT_KEYS),
]);

// Chords that the system, the browser or the desktop app's menu answer first.
const RESERVED_EVERYWHERE = ["mod+shift+r", "mod+shift+v", "mod+shift+w"];
const RESERVED_ON_MAC = [
  "mod+alt+d",
  "mod+alt+h",
  "mod+alt+i",
  "mod+alt+m",
  "mod+shift+3",
  "mod+shift+4",
  "mod+shift+5",
  "mod+shift+6",
  "mod+shift+q",
  "mod+shift+/",
  "mod+shift+`",
];
const RESERVED_ELSEWHERE = ["mod+shift+i", "mod+alt+t", "mod+alt+l"];

const EXTRA_MODIFIERS = [
  { altKey: true, shiftKey: false },
  { altKey: false, shiftKey: true },
  { altKey: true, shiftKey: true },
] as const;

/**
 * What the keys being recorded for `row` collide with, and the nearest variant of them that no
 * shortcut uses. Idle while there is nothing to say: no usable keys yet, or the row's own keys
 * with nothing else on them.
 */
export function shortcutConflictState(
  row: KeybindingRow,
  allRows: ReadonlyArray<KeybindingRow>,
  draftKey: string,
  platform = navigator.platform,
  resolve: MessageResolver = mSource,
): ShortcutConflictState {
  const shortcut = isShortcutDraft(draftKey) ? parseKeybindingShortcut(draftKey) : null;
  if (!shortcut) return IDLE;
  const ownKeys =
    shortcutConflictKey(shortcut, platform) === shortcutConflictKey(row.binding.shortcut, platform);
  // A row as saved unassigned keeps its old keys as the draft until other keys are recorded.
  const unassigned = row.isUnassigned && row.when === "false";
  if (unassigned && ownKeys) return IDLE;
  const commands = keybindingConflictLabels(
    allRows,
    // New keys bring back the default condition, as the editor does.
    { rowId: row.id, key: draftKey, when: unassigned ? row.defaultWhen : row.when },
    platform,
    resolve,
  );
  if (commands.length === 0) {
    return ownKeys && !row.isUnassigned ? IDLE : { kind: "free", shortcut };
  }
  return {
    kind: "taken",
    shortcut,
    commands,
    suggestion: freeVariant(row, allRows, shortcut, platform, resolve),
  };
}

/** The draft's keys with Alt, Shift or both, keeping all of its own first. */
function freeVariant(
  row: KeybindingRow,
  allRows: ReadonlyArray<KeybindingRow>,
  draft: KeybindingShortcut,
  platform: string,
  resolve: MessageResolver,
): ShortcutSuggestion | null {
  if (!SUGGESTED_KEYS.has(draft.key)) return null;
  const mac = isMacPlatform(platform);
  // The Windows key belongs to the system, so a variant uses Ctrl instead.
  const metaKey = mac && draft.metaKey;
  const base = { ...draft, metaKey, modKey: draft.modKey || !(draft.ctrlKey || metaKey) };
  const skipped = new Set(
    [
      ...RESERVED_EVERYWHERE,
      ...(mac ? RESERVED_ON_MAC : RESERVED_ELSEWHERE),
      shortcutToKeybindingInput(draft),
      ...(row.isUnassigned ? [] : [row.key]),
    ].flatMap((key) => {
      const reserved = parseKeybindingShortcut(key);
      return reserved ? [shortcutConflictKey(reserved, platform)] : [];
    }),
  );
  const keepsDraft = (extra: (typeof EXTRA_MODIFIERS)[number]) =>
    (extra.altKey || !draft.altKey) && (extra.shiftKey || !draft.shiftKey);
  for (const extra of [
    ...EXTRA_MODIFIERS.filter(keepsDraft),
    ...EXTRA_MODIFIERS.filter((extra) => !keepsDraft(extra)),
  ]) {
    const shortcut: KeybindingShortcut = { ...base, ...extra };
    if (skipped.has(shortcutConflictKey(shortcut, platform))) continue;
    const key = shortcutToKeybindingInput(shortcut);
    // No condition meets every rule that can apply, so the variant is free wherever it runs.
    const usedBy = keybindingConflictLabels(
      allRows,
      { rowId: row.id, key, when: "" },
      platform,
      resolve,
    );
    if (usedBy.length === 0) return { key, shortcut };
  }
  return null;
}

export type KeyMark = "pressed" | "candidate";

export interface KeyCap {
  readonly id: string;
  readonly legend: string;
  /** In key widths; each row shares out its width by these. */
  readonly width: number;
}

export interface KeyRow {
  readonly id: string;
  readonly keys: ReadonlyArray<KeyCap>;
}

const NAMED_DRAWN_KEYS: ReadonlySet<string> = new Set(["backspace", "tab", "enter", "space"]);

/** A US keyboard, which is where shortcuts that use Alt find their keys. */
export function keyboardRows(platform = navigator.platform): ReadonlyArray<KeyRow> {
  const mac = isMacPlatform(platform);
  const keys = (text: string) =>
    [...text].map((id) => ({ id, legend: formatShortcutKeyLabel(id), width: 1 }));
  const named = (id: string, pc: string, apple: string, width: number) => ({
    id,
    legend: mac ? apple : pc,
    width,
  });
  return [
    {
      id: "numbers",
      keys: [...keys("`1234567890-="), named("backspace", "Backspace", "delete", 2.4)],
    },
    {
      id: "top",
      keys: [
        named("tab", "Tab", "tab", 1.5),
        ...keys("qwertyuiop[]"),
        named("\\", "\\", "\\", 1.5),
      ],
    },
    {
      id: "home",
      keys: [
        named("capslock", "Caps", "caps", 1.8),
        ...keys("asdfghjkl;'"),
        named("enter", "Enter", "return", 2.2),
      ],
    },
    {
      id: "bottom",
      keys: [
        named("shift", "Shift", "⇧", 2.4),
        ...keys("zxcvbnm,./"),
        named("shift-right", "Shift", "⇧", 2.6),
      ],
    },
    {
      id: "space",
      keys: mac
        ? [
            named("fn", "fn", "fn", 1.2),
            named("ctrl", "⌃", "⌃", 1.2),
            named("alt", "⌥", "⌥", 1.2),
            named("meta", "⌘", "⌘", 1.5),
            named("space", "", "", 6.2),
            named("meta-right", "⌘", "⌘", 1.5),
            named("alt-right", "⌥", "⌥", 1.2),
          ]
        : [
            named("ctrl", "Ctrl", "Ctrl", 1.5),
            named("meta", "Win", "Win", 1.2),
            named("alt", "Alt", "Alt", 1.2),
            named("space", "", "", 6.2),
            named("alt-right", "Alt", "Alt", 1.2),
            named("menu", "Menu", "Menu", 1.2),
            named("ctrl-right", "Ctrl", "Ctrl", 1.5),
          ],
    },
  ];
}

function drawnKeys(shortcut: KeybindingShortcut, platform: string): ReadonlyArray<string> | null {
  const key = shortcut.key === " " ? "space" : shortcut.key;
  if (!SUGGESTED_KEYS.has(key) && !NAMED_DRAWN_KEYS.has(key)) return null;
  const mac = isMacPlatform(platform);
  return [
    ...(shortcut.ctrlKey || (shortcut.modKey && !mac) ? ["ctrl"] : []),
    ...(shortcut.metaKey || (shortcut.modKey && mac) ? ["meta"] : []),
    ...(shortcut.altKey ? ["alt"] : []),
    ...(shortcut.shiftKey ? ["shift"] : []),
    key,
  ];
}

/**
 * The recorded keys as pressed, and what the suggestion adds to them as candidates. Null when a key
 * is not on the drawn keyboard, which then is not shown.
 */
export function keyboardMarks(
  shortcut: KeybindingShortcut,
  suggestion: KeybindingShortcut | null,
  platform = navigator.platform,
): ReadonlyMap<string, KeyMark> | null {
  const pressed = drawnKeys(shortcut, platform);
  if (!pressed) return null;
  const marks = new Map<string, KeyMark>(pressed.map((id) => [id, "pressed"]));
  for (const id of (suggestion && drawnKeys(suggestion, platform)) ?? []) {
    if (!marks.has(id)) marks.set(id, "candidate");
  }
  return marks;
}
