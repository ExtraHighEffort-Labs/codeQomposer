import { supportsAutoCollaborate } from "@t3tools/client-runtime/state/auto-collaborate";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { UsersRoundIcon } from "lucide-react";

import { PreferenceSection } from "./AdvancedSettings";
import { ScopedSwitch } from "./ScopedSwitch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useSettingsFeatures } from "./useSettingsFeatures";

const SETTING_KEYS = ["autoApproveRoleHandoffs"] as const;
const DEFAULT = DEFAULT_SERVER_SETTINGS.autoApproveRoleHandoffs;

/** Whether an Agent Team hands work over by itself, for the machine or one project. */
export function AutoCollaborateSection() {
  const gt = useGT();
  const setting = useSearchableSetting()("auto-collaborate");
  const { features } = useSettingsFeatures();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const checked = useScopedSettings((settings) => settings.autoApproveRoleHandoffs);
  const mixed = useScopedSettingsMixed(SETTING_KEYS);
  const update = useUpdateScopedSettings();
  const outdated = connectedEnvironments.filter(
    (environment) => !supportsAutoCollaborate(environment.serverConfig),
  );
  const anyOn = targets.some((target) => target.settings.autoApproveRoleHandoffs);
  if (outdated.length === connectedEnvironments.length) return null;
  // Hiding Agent Team leaves its roles set up, so a choice that is on can still be turned off.
  if (!features.roles && !anyOn) return null;

  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  return (
    <PreferenceSection
      id="agent-team-handoffs"
      icon={UsersRoundIcon}
      title={gt`Agent Team handoffs`}
      summary={
        mixed
          ? gt`Mixed`
          : checked
            ? gt`Roles hand work to each other automatically`
            : gt`Handoffs wait for your approval`
      }
      targetIds={[setting.id]}
    >
      <SettingsRow
        serverScoped
        settingKeys={SETTING_KEYS}
        {...setting}
        description={
          isProjectScope
            ? gt`Lets roles in this project hand work to each other without waiting for your approval. When off, each handoff asks you first. Every role keeps its own permissions. Longer exchanges use more of your plan.`
            : gt`Lets roles in a project hand work to each other without waiting for your approval. When off, each handoff asks you first. Every role keeps its own permissions. Longer exchanges use more of your plan. A project can choose otherwise.`
        }
        status={
          features.roles
            ? undefined
            : gt`Agent Team is hidden, but this choice still applies to roles already set up.`
        }
        managed={
          outdated.length > 0
            ? gt`Update codeQomposer on ${{
                environments: outdated.map((environment) => environment.label).join(", "),
              }} to change this for every selected machine.`
            : undefined
        }
        resetAction={
          checked === DEFAULT && !mixed ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset ${{ title: setting.title }} to default`}
              tooltip={DEFAULT ? gt`Reset to On` : gt`Reset to Off`}
              onClick={() => update({ autoApproveRoleHandoffs: DEFAULT })}
            />
          )
        }
        control={
          <ScopedSwitch
            settingKeys={SETTING_KEYS}
            checked={checked}
            onCheckedChange={(next) => update({ autoApproveRoleHandoffs: Boolean(next) })}
            aria-label={setting.title}
          />
        }
      />
    </PreferenceSection>
  );
}
