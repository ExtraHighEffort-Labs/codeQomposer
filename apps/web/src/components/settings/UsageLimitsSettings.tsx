import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { useEnvironmentSettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentSessionState } from "../../state/session";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  classifyProviderEnvironmentAccess,
  resolveRemoteOperateAccess,
} from "./ProviderSettingsPanel.logic";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsLinkItem } from "./SettingsLinkItem";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { UsageProviderSettings } from "./UsageProviderSettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Guard levels offered for an automatic resume, as a share of a provider usage window. */
const AUTO_RESUME_QUOTA_PERCENTS = [70, 80, 90, 95] as const;

export function UsageLimitsSettingsPanel({ actions }: { actions?: ReactNode } = {}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { connectedEnvironments, scope } = useSettingsScope();
  const inProject = scope.kind === "project" || scope.kind === "checkout";

  return (
    <SettingsPageContainer actions={actions}>
      <SettingsSection id="usage-limits" title={gt`When a limit is reached`}>
        <SettingsRow
          serverScoped
          {...setting("auto-resume-limited-threads")}
          description={gt`Continue conversations by themselves when their usage limits reset. You can cancel it in each conversation.`}
          settingKeys={["autoResumeLimitedThreads"]}
          control={
            <ScopedSwitch
              settingKeys={["autoResumeLimitedThreads"]}
              checked={settings.autoResumeLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ autoResumeLimitedThreads: Boolean(checked) })
              }
              aria-label={gt`Resume after usage limits`}
            />
          }
        />
        <SettingsRow
          serverScoped
          {...setting("auto-resume-quota-guard")}
          description={gt`Before an automatic resume, read the provider's usage again and resume only while it is fresh and every window is below this level. Off resumes at the reset without checking.`}
          settingKeys={["autoResumeQuotaPercent"]}
          control={
            <Select
              value={String(settings.autoResumeQuotaPercent ?? "off")}
              onValueChange={(value) => {
                if (value === "off") updateSettings({ autoResumeQuotaPercent: null });
                else if (value !== null && /^\d+$/.test(value))
                  updateSettings({ autoResumeQuotaPercent: Number(value) });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-0"
                aria-label={gt`Auto-resume quota guard`}
              >
                <SelectValue>
                  {settings.autoResumeQuotaPercent === null
                    ? gt`Off`
                    : gt`Below ${{ percent: settings.autoResumeQuotaPercent }}%`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="off">
                  <T>Off</T>
                </SelectItem>
                {AUTO_RESUME_QUOTA_PERCENTS.map((percent) => (
                  <SelectItem key={percent} value={String(percent)}>
                    {gt`Below ${{ percent }}%`}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          serverScoped
          {...setting("snooze-limited-threads")}
          description={gt`Move conversations out of the way until their usage limits reset. They continue by themselves only when the first setting is on.`}
          settingKeys={["snoozeLimitedThreads"]}
          control={
            <ScopedSwitch
              settingKeys={["snoozeLimitedThreads"]}
              checked={settings.snoozeLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ snoozeLimitedThreads: Boolean(checked) })
              }
              aria-label={gt`Snooze until limits reset`}
            />
          }
        />
        <SettingsLinkItem
          to="/settings/threads"
          hash={setting("fallback-model").id}
          {...(inProject
            ? {
                // The environment's choice, so the link leaves the project behind.
                scope: {
                  project: undefined,
                  checkout: undefined,
                  machine: scope.environmentIds.length === 1 ? scope.environmentIds[0] : undefined,
                },
              }
            : {})}
          title={setting("fallback-model").title}
          note={gt`The model a new conversation uses when its own provider is out of usage. Set in Conversations.`}
        />
      </SettingsSection>

      <SettingsSection id="usage-display" title={gt`Usage bars`}>
        <ShowUsageConsumedRow />
      </SettingsSection>

      {connectedEnvironments.map((environment, index) => (
        <EnvironmentUsageSources
          key={environment.environmentId}
          environment={environment}
          anchor={index === 0}
          named={connectedEnvironments.length > 1}
        />
      ))}

      <SettingsSection id="usage-elsewhere" title={gt`Set elsewhere`}>
        <SettingsLinkItem
          to="/usage"
          title={gt`Usage and timing`}
          note={gt`What each provider reports now, what it cost, and your own prices.`}
        />
        <p className="mh-set-hint">
          <T>
            A queue of planned tasks has its own allowance and quota guard. You set them when you
            start that queue, and they end with it.
          </T>
        </p>
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function ShowUsageConsumedRow() {
  const gt = useGT();
  const setting = useSearchableSetting()("usage-limits-show-used");
  const settings = useScopedSettings();
  const updateSettings = useUpdatePrimarySettings();
  return (
    <SettingsRow
      {...setting}
      devicePreference
      description={gt`Fills usage limit bars from 0% to 100% used, instead of draining what is left.`}
      resetAction={
        settings.usageLimitsShowUsed ? (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ title: setting.title }} to default`}
            tooltip={gt`Reset to Off`}
            onClick={() => updateSettings({ usageLimitsShowUsed: false })}
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.usageLimitsShowUsed}
          onCheckedChange={(checked) => updateSettings({ usageLimitsShowUsed: Boolean(checked) })}
          aria-label={setting.title}
        />
      }
    />
  );
}

function EnvironmentUsageSources({
  environment,
  anchor,
  named,
}: {
  environment: EnvironmentPresentation;
  anchor: boolean;
  named: boolean;
}) {
  const sources = useEnvironmentSettings(
    environment.environmentId,
    (settings) => settings.usageLimitSources,
  );
  const session = useEnvironmentSessionState(environment.environmentId);
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess: resolveRemoteOperateAccess({
      session: session.data,
      isPending: session.isPending,
      hasError: session.hasError,
    }),
  });
  return (
    <UsageProviderSettings
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      sources={sources}
      readOnly={access.kind !== "editable"}
      anchor={anchor}
      named={named}
    />
  );
}
