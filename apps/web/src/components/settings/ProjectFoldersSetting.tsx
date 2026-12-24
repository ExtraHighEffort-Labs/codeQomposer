import { useGT } from "gt-react";

import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/**
 * Projects as folders with their conversations inside, the default since Preview.25. Its own key,
 * so profiles that stored the earlier default of off still get folders.
 */
export function ProjectFoldersRow() {
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const folders = setting("boring-sidebar");
  const twoLines = setting("boring-sidebar-multiline");
  return (
    <>
      <SettingsRow
        {...folders}
        description={gt`Each project is a folder with its conversations inside. Pinned ones stay on top, snoozed and settled ones below. Off: one list ordered by activity.`}
        control={
          <Switch
            checked={settings.projectFoldersEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ projectFoldersEnabled: Boolean(checked) })
            }
            aria-label={folders.title}
          />
        }
      />
      {settings.projectFoldersEnabled ? (
        <div className="mh-set-indent">
          <SettingsRow
            {...twoLines}
            description={gt`Conversations in a folder show their title, then the items you chose under Sidebar conversation rows.`}
            control={
              <Switch
                checked={settings.boringSidebarMultilineRows}
                onCheckedChange={(checked) =>
                  updateSettings({ boringSidebarMultilineRows: Boolean(checked) })
                }
                aria-label={twoLines.title}
              />
            }
          />
        </div>
      ) : null}
    </>
  );
}
