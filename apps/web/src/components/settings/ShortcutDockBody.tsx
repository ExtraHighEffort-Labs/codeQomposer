import { T, Var } from "gt-react";
import { useEffect } from "react";

import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { DockedShortcutEditor } from "./KeybindingsSettings";
import type { ShortcutDockEntry } from "./shortcutDockStore";
import { SettingsScopeProvider, useSettingsScope } from "./SettingsScopeContext";
import type { SettingsScopeSearch } from "./settingsScope";

interface ShortcutDockEditorProps {
  readonly entry: ShortcutDockEntry;
  readonly onClose: () => void;
}

// A dock that moves between the conversation and the panel mounts again; focus moves once.
let focusedEntryId: number | null = null;

export function ShortcutDockBody({
  search,
  onSearchChange,
  ...editor
}: ShortcutDockEditorProps & {
  readonly search: SettingsScopeSearch;
  readonly onSearchChange: (search: SettingsScopeSearch) => void;
}) {
  return (
    <SettingsScopeProvider search={search} onChange={onSearchChange}>
      <ShortcutDockEditor {...editor} />
    </SettingsScopeProvider>
  );
}

function ShortcutDockEditor({ entry, onClose }: ShortcutDockEditorProps) {
  const entryId = entry.id;
  const { scope, connectedEnvironments, configPending } = useSettingsScope();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus into a dock just opened; the request waits for Settings to stop covering it
  useEffect(() => {
    if (focusedEntryId === entryId) return;
    focusedEntryId = entryId;
    requestWorkspaceFocus({
      area: "shortcut-dock",
      selector: "[data-keybinding-capture], [data-shortcut-dock-note]",
    });
  }, [entryId]);

  if (scope.kind === "unavailable") {
    return (
      <p data-shortcut-dock-note="" tabIndex={-1}>
        {scope.message}
      </p>
    );
  }
  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <p data-shortcut-dock-note="" tabIndex={-1}>
        {configPending ? (
          <T>Loading…</T>
        ) : (
          <T>
            Reconnect <Var>{scope.label}</Var> to change its settings.
          </T>
        )}
      </p>
    );
  }
  return <DockedShortcutEditor dock={entry} onClose={onClose} />;
}
