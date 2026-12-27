import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type KeybindingCommand,
  type KeybindingShortcut,
  THREAD_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts";
import {
  type HtmlRenderShortcut,
  htmlRenderShortcutsMessage,
  readHtmlRenderKeyDown,
} from "@t3tools/shared/htmlRender";
import {
  isMacPlatform,
  matchesKeybindingShortcut,
  normalizeEventKey,
} from "@t3tools/shared/keybindings";

import { shortcutConflictKey } from "~/keybindings";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";

/** Only commands that change what the reader sees, never one that changes a conversation. */
export const FRAME_SHORTCUT_COMMANDS: readonly KeybindingCommand[] = [
  "commandPalette.toggle",
  "filePicker.toggle",
  "projectSearch.toggle",
  "sidebar.toggle",
  "rightPanel.toggle",
  "rightPanel.toggleMaximized",
  "threadPanel.toggle",
  "terminal.toggle",
  "preview.toggle",
  "navigation.back",
  "navigation.forward",
  "thread.previous",
  "thread.next",
  ...THREAD_JUMP_KEYBINDING_COMMANDS,
];

const DESIGN_SHORTCUT_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  ...FRAME_SHORTCUT_COMMANDS,
  "rightPanel.close",
  "diff.toggle",
]);

/**
 * The app's shortcuts for a framed page. A focused frame keeps every key press, so the page
 * reports these and they run again from the frame's element.
 */
export function useFrameShortcuts(
  environmentId: EnvironmentId | null,
  commands: ReadonlySet<KeybindingCommand> = DESIGN_SHORTCUT_COMMANDS,
) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const environmentKeybindings = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.keybindings,
  );
  const mac = isMacPlatform(navigator.platform);
  const resolve = (shortcut: KeybindingShortcut): HtmlRenderShortcut => ({
    key: shortcut.key,
    metaKey: shortcut.metaKey || (shortcut.modKey && mac),
    ctrlKey: shortcut.ctrlKey || (shortcut.modKey && !mac),
    shiftKey: shortcut.shiftKey,
    altKey: shortcut.altKey,
  });
  // Only Cmd/Ctrl chords no other command uses, whatever its `when`: live resolution could
  // otherwise type in the composer.
  const blocked = [...keybindings, ...(environmentKeybindings ?? [])]
    .filter(({ command }) => !commands.has(command))
    .map(({ shortcut }) => resolve(shortcut));
  const allowedByKey = new Map<string, HtmlRenderShortcut>();
  for (const { command, shortcut } of keybindings) {
    if (commands.has(command) && (shortcut.metaKey || shortcut.ctrlKey || shortcut.modKey))
      allowedByKey.set(shortcutConflictKey(shortcut), resolve(shortcut));
  }
  const allowed = [...allowedByKey.values()];
  // Pages can forge key/code pairs; reject pairs matching other bindings and require named keys to
  // match the shortcut.
  const isShortcut = (key: NonNullable<ReturnType<typeof readHtmlRenderKeyDown>>) => {
    const matches = (shortcut: HtmlRenderShortcut) =>
      matchesKeybindingShortcut(key, { ...shortcut, modKey: false }, navigator.platform);
    const matched = allowed.filter(matches);
    return (
      matched.length > 0 &&
      !blocked.some(matches) &&
      (key.key.length === 1 ||
        key.key === "Dead" ||
        matched.some((shortcut) => shortcut.key === normalizeEventKey(key.key)))
    );
  };
  return {
    message: htmlRenderShortcutsMessage(allowed, blocked),
    /** Runs a reported key press as if the frame's element had it. */
    replay: (frame: HTMLIFrameElement, data: unknown) => {
      const key = readHtmlRenderKeyDown(data);
      if (!key || frame.ownerDocument.activeElement !== frame || !isShortcut(key)) return;
      const view = frame.ownerDocument.defaultView ?? window;
      frame.dispatchEvent(
        new view.KeyboardEvent("keydown", { ...key, view, bubbles: true, cancelable: true }),
      );
    },
  };
}
