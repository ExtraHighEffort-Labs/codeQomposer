import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { GitForkIcon, PanelsTopLeftIcon, SquareTerminalIcon, GlobeIcon } from "lucide-react";

import {
  TYPOGRAPHY_ADVANCED_STORAGE_KEY,
  resolveTerminalFontSizePreference,
} from "../../appearanceFonts";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Switch } from "../ui/switch";
import { PreferenceSection } from "./AdvancedSettings";
import { OpenReadySiteSetting, PreviewPositionSetting } from "./FinishedSitePreferences";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { StartFromRemoteRow } from "./StartFromRemoteRow";
import { CustomizeLayout } from "./WorkspaceLayout";
import "./WorkspacePreferences.css";

export function WorkspacePreferences() {
  const gt = useGT();
  const { scope, targets } = useSettingsScope();
  const project = scope.kind === "project" || scope.kind === "checkout";
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixedWorktrees = useScopedSettingsMixed(["newWorktreesStartFromOrigin"]);
  const mixedPreview = useScopedSettingsMixed(["openPreviewWhenSiteReady"]);
  const [advanced] = useLocalStorage(TYPOGRAPHY_ADVANCED_STORAGE_KEY, false, Schema.Boolean);
  const fontSize = resolveTerminalFontSizePreference({
    advanced,
    code: settings.fontSizeCode,
    terminal: settings.fontSizeTerminal,
  });
  const closeLabel = gt`Confirm before closing a terminal`;

  return (
    <>
      <PreferenceSection
        id="workspace-layout"
        title={gt`Customize layout`}
        icon={PanelsTopLeftIcon}
        summary={gt`Pane sizes, visibility and saved arrangements on this device`}
        onDemand
      >
        <CustomizeLayout />
      </PreferenceSection>
      <PreferenceSection
        id="workspace-worktrees"
        title={gt`Worktrees`}
        icon={GitForkIcon}
        summary={
          !targets.length
            ? gt`Reconnect to see worktree defaults`
            : mixedWorktrees
              ? gt`Start points vary across machines`
              : settings.newWorktreesStartFromOrigin
                ? gt`Start from the latest remote commit`
                : gt`Start from the local branch`
        }
        targetIds={["start-from-origin"]}
      >
        <StartFromRemoteRow />
        <div data-cq-workspace-links="">
          <Link to="/settings/worktrees">
            <T>Worktrees</T>
          </Link>
          {project && (
            <Link to="/settings/projects" hash="project-actions">
              <T>Project actions</T>
            </Link>
          )}
        </div>
      </PreferenceSection>
      <PreferenceSection
        id="workspace-terminal"
        title={gt`Terminal`}
        icon={SquareTerminalIcon}
        summary={
          settings.confirmTerminalClose
            ? gt`${{ size: fontSize }} px · Ask before closing`
            : gt`${{ size: fontSize }} px · Close without asking`
        }
      >
        <SettingsRow
          devicePreference
          title={closeLabel}
          description={gt`Closing a terminal stops the processes running in it.`}
          control={
            <Switch
              aria-label={closeLabel}
              checked={settings.confirmTerminalClose}
              onCheckedChange={(checked) => updateSettings({ confirmTerminalClose: checked })}
            />
          }
        />
        <div data-cq-workspace-links="">
          <Link to="/settings/appearance" hash={advanced ? "terminal-font" : "code-font"}>
            {advanced ? gt`Terminal font` : gt`Shared monospace font`}
          </Link>
          <Link to="/settings/projects" hash="workspace-layout">
            <T>Terminal height</T>
          </Link>
          <Link to="/settings/general" hash="terminal-close-confirmation">
            <T>Confirmations</T>
          </Link>
        </div>
      </PreferenceSection>
      <PreferenceSection
        id="workspace-preview"
        title={gt`Preview and capture`}
        icon={GlobeIcon}
        summary={
          !targets.length
            ? gt`Preview defaults and SnapShots`
            : mixedPreview
              ? gt`Preview preferences vary across machines`
              : !settings.openPreviewWhenSiteReady
                ? gt`Open finished sites manually`
                : settings.browserPreviewPosition === "beside"
                  ? gt`Open finished sites beside chat`
                  : gt`Open finished sites expanded`
        }
        targetIds={["browser-open-ready-site", "browser-preview-position"]}
      >
        <OpenReadySiteSetting />
        <PreviewPositionSetting />
        <div data-cq-workspace-links="">
          <Link to="/settings/browser">
            <T>Browser</T>
          </Link>
          <Link to="/settings/browser" hash="browser-recordings">
            <T>Recordings</T>
          </Link>
          <Link to="/settings/snap-shot">
            <T>SnapShots</T>
          </Link>
          {hasCloudPublicConfig() && (
            <Link to="/settings/devices">
              <T>Devices</T>
            </Link>
          )}
        </div>
      </PreferenceSection>
    </>
  );
}
