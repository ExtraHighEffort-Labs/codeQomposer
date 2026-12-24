import {
  BrowserPreviewPosition,
  DEFAULT_BROWSER_PREVIEW_POSITION,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const POSITION_LABELS: Readonly<Record<BrowserPreviewPosition, string | Msg>> = {
  beside: msg("Beside chat"),
  expanded: msg({ context: "the preview panel fills the window" })`Expanded`,
};

/** The switch alone, for a row that supplies its own title. */
function OpenReadySiteSwitch({ title }: { readonly title: string }) {
  const enabled = useScopedSettings((settings) => settings.openPreviewWhenSiteReady);
  const updateSettings = useUpdateScopedSettings();
  return (
    <ScopedSwitch
      settingKeys={["openPreviewWhenSiteReady"]}
      checked={enabled}
      aria-label={title}
      onCheckedChange={(checked) => updateSettings({ openPreviewWhenSiteReady: Boolean(checked) })}
    />
  );
}

export function OpenReadySiteSetting() {
  const setting = useSearchableSetting()("browser-open-ready-site");
  const gt = useGT();
  const { scope } = useSettingsScope();
  const enabled = useScopedSettings((settings) => settings.openPreviewWhenSiteReady);
  const updateSettings = useUpdateScopedSettings();
  const projectScope = scope.kind === "project" || scope.kind === "checkout";

  return (
    <SettingsRow
      {...setting}
      serverScoped
      settingKeys={["openPreviewWhenSiteReady"]}
      status={
        !projectScope && enabled !== DEFAULT_SERVER_SETTINGS.openPreviewWhenSiteReady
          ? DEFAULT_SERVER_SETTINGS.openPreviewWhenSiteReady
            ? gt`Default is on`
            : gt`Default is off`
          : null
      }
      description={
        projectScope
          ? gt`When an agent in this project finishes a website you asked for, show it in Preview. Turn off to open it yourself.`
          : gt`When an agent finishes a website you asked for, show it in Preview. Turn off to open it yourself. Projects can override it.`
      }
      resetAction={
        enabled !== DEFAULT_SERVER_SETTINGS.openPreviewWhenSiteReady ? (
          <SettingResetButton
            ariaLabel={gt`Reset open preview when a site is ready to default`}
            onClick={() =>
              updateSettings({
                openPreviewWhenSiteReady: DEFAULT_SERVER_SETTINGS.openPreviewWhenSiteReady,
              })
            }
          />
        ) : null
      }
      control={<OpenReadySiteSwitch title={setting.title} />}
    />
  );
}

/** The picker alone, for a row that supplies its own title. */
export function PreviewPositionSelect({ title }: { readonly title: string }) {
  const m = useMessages();
  const position = useClientSettings((settings) => settings.browserPreviewPosition);
  const updateSettings = useUpdateScopedSettings();
  return (
    <Select
      value={position}
      onValueChange={(value) => {
        const next = BrowserPreviewPosition.literals.find((literal) => literal === value);
        if (next !== undefined) updateSettings({ browserPreviewPosition: next });
      }}
    >
      <SelectTrigger size="sm" className="w-auto min-w-0" aria-label={title}>
        <SelectValue>{m(POSITION_LABELS[position])}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {BrowserPreviewPosition.literals.map((literal) => (
          <SelectItem hideIndicator key={literal} value={literal}>
            {m(POSITION_LABELS[literal])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function PreviewPositionSetting() {
  const messages = useMessages();
  const setting = useSearchableSetting()("browser-preview-position");
  const gt = useGT();
  const position = useClientSettings((settings) => settings.browserPreviewPosition);
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      {...setting}
      devicePreference
      status={
        position !== DEFAULT_BROWSER_PREVIEW_POSITION &&
        gt`Default is ${{ position: messages(POSITION_LABELS[DEFAULT_BROWSER_PREVIEW_POSITION]) }}`
      }
      description={gt`Where Preview opens a finished website. Expanded covers the conversation. A panel that's already open keeps its size.`}
      resetAction={
        position !== DEFAULT_BROWSER_PREVIEW_POSITION ? (
          <SettingResetButton
            ariaLabel={gt`Reset preview position to default`}
            onClick={() =>
              updateSettings({ browserPreviewPosition: DEFAULT_BROWSER_PREVIEW_POSITION })
            }
          />
        ) : null
      }
      control={<PreviewPositionSelect title={setting.title} />}
    />
  );
}
