import { createFileRoute } from "@tanstack/react-router";

import { KeybindingsSettingsPanel } from "../components/settings/KeybindingsSettings";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { openShortcutDock } from "../components/settings/ShortcutDock";
import {
  getAppModalReturnThreadTarget,
  useCloseAppModal,
} from "../components/sidebar/mainAppLocation";

function SettingsShortcutsRoute() {
  const { search } = useSettingsScope();
  const close = useCloseAppModal();
  if (!getAppModalReturnThreadTarget()) return <KeybindingsSettingsPanel />;
  return (
    <KeybindingsSettingsPanel
      onOpenDock={(command, draft) => {
        openShortcutDock(command, search, draft);
        void close();
      }}
    />
  );
}

export const Route = createFileRoute("/_chat/settings/keybindings")({
  component: SettingsShortcutsRoute,
});
