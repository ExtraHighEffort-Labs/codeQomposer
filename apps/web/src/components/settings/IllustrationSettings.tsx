import { useGT } from "gt-react";
import { IllustrationModel, useIllustrationModels } from "../sidebar/IllustrationModel";
import { Switch } from "../ui/switch";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";

export function IllustrationSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  const models = useIllustrationModels(
    environment?.environmentId ?? null,
    null,
    settings,
    settings.projectIllustrationModel,
  );
  const permitted = useScopedModelDisabledReason(settings, models.entries, true);
  return (
    <SettingsSection id="appearance-illustrations" title={gt`Project illustrations`}>
      <SettingsRow
        serverScoped
        settingKeys={["autoProjectIllustrations"]}
        {...setting("project-illustrations")}
        title={gt`Draw project illustrations automatically`}
        description={gt`On the first message in a new chat, ask the agent for a sidebar illustration if the project has none. This uses tokens. Turning it off keeps saved artwork.`}
        control={
          <Switch
            aria-label={gt`Draw project illustrations automatically`}
            checked={settings.autoProjectIllustrations}
            onCheckedChange={(autoProjectIllustrations) => update({ autoProjectIllustrations })}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["projectIllustrationModel"]}
        {...setting("project-illustration-model")}
        title={gt`Illustration model`}
        description={
          settings.projectIllustrationModel
            ? gt`Each drawing uses a separate request on this account with the project name and any direction you provide. Usage may be billed.`
            : gt`The current agent draws from the conversation using its tools. Choosing a model here makes a separate request and may cost extra.`
        }
        control={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <IllustrationModel
              source={models}
              automatic
              disabledReason={permitted}
              onPick={(projectIllustrationModel) => update({ projectIllustrationModel })}
            />
            {settings.projectIllustrationModel && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => update({ projectIllustrationModel: null })}
              >
                {gt`Use current agent`}
              </Button>
            )}
          </div>
        }
      />
    </SettingsSection>
  );
}
