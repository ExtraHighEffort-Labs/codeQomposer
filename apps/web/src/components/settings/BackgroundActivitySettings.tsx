import { msg, T, useGT, useMessages, type Msg, plural } from "gt-react";
import { type BackgroundActivityProfile } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { Button } from "../ui/button";
import { Select, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { AdvancedSettings } from "./AdvancedSettings";
import {
  backgroundActivityOverrideSettings,
  backgroundActivitySharedPolicySettings,
  durationToSeconds,
  PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
  resolveBackgroundActivityProfileOption,
} from "./SettingsPanels.logic";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { SettingsChoiceItem } from "./SettingsChoiceItem";
import { SettingResetButton, SettingsRow, SettingsSearchTarget } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const PROFILES = ["balanced", "performance", "battery-saver"] as const;

const PROFILE_LABELS: Record<BackgroundActivityProfile | "advanced", string | Msg> = {
  balanced: msg("Balanced"),
  performance: msg("Performance"),
  "battery-saver": msg("Battery saver"),
  advanced: msg({ context: "background activity profile" })`Custom`,
};

const PROFILE_DESCRIPTIONS: Record<BackgroundActivityProfile, string> = {
  balanced: msg(
    "Refreshes Git and agent status while codeQomposer is in front. Pauses when the machine is locked or low on power.",
  ),
  performance: msg("Keeps refreshing Git and agent status while any client is connected."),
  "battery-saver": msg(
    "Like Balanced, but also pauses on battery and does not fetch remote branches.",
  ),
};

const POLICY_NOTES: Record<BackgroundActivityProfile, string> = {
  balanced: msg("Only while codeQomposer is in front."),
  performance: msg("While any client is connected."),
  "battery-saver": msg("Only while codeQomposer is in front."),
};

const INTERVALS = [
  {
    key: "automaticGitFetchInterval",
    title: null,
    description: msg("How often remote branches are fetched. 0 turns it off."),
    min: 0,
    step: 5,
  },
  {
    key: "providerHealthRefreshInterval",
    title: msg("Agent health check interval"),
    description: msg(
      "How often agents are checked for availability, version and sign-in. 0 turns it off.",
    ),
    min: 0,
    step: PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
  },
  {
    key: "hostPowerMonitorActiveInterval",
    title: msg("Power check interval, in use"),
    description: msg("How often this machine's power state is read while a client is active."),
    min: 5,
    step: 5,
  },
  {
    key: "hostPowerMonitorIdleInterval",
    title: msg("Power check interval, idle"),
    description: msg("How often it is read while no client is in front."),
    min: 5,
    step: 30,
  },
] as const;

const PAUSES = [
  { key: "pauseWhenHostLocked", label: msg("Pause while the machine is locked") },
  { key: "pauseWhenHostLowPower", label: msg("Pause while the machine saves power") },
  { key: "pauseWhenClientLowPower", label: msg("Pause while the connected device saves power") },
  { key: "pauseWhenOnBattery", label: msg("Pause while the machine is on battery") },
] as const;

const isProfile = (value: unknown): value is BackgroundActivityProfile =>
  PROFILES.some((profile) => profile === value);

function resetBackgroundActivitySettings() {
  return {
    backgroundActivity: DEFAULT_UNIFIED_SETTINGS.backgroundActivity,
  };
}

function backgroundActivityProfileSettings(profile: BackgroundActivityProfile) {
  return {
    backgroundActivity: {
      schemaVersion: 1 as const,
      profile,
      overrides: {},
    },
  };
}

export function BackgroundActivitySettingsRow() {
  const setting = useSearchableSetting()("background-activity");
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["backgroundActivity"]);
  const { profile } = resolveServerBackgroundActivitySettings(settings);
  const option = resolveBackgroundActivityProfileOption(settings);
  return (
    <SettingsRow
      serverScoped
      settingKeys={["backgroundActivity"]}
      {...setting}
      description={
        option === "advanced"
          ? gt`Uses your own intervals and pauses, under Advanced below. Policy: ${{ profile: m(PROFILE_LABELS[profile]) }}.`
          : m(PROFILE_DESCRIPTIONS[profile])
      }
      resetAction={
        Equal.equals(
          settings.backgroundActivity,
          DEFAULT_UNIFIED_SETTINGS.backgroundActivity,
        ) ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset background activity to default`}
            onClick={() => updateSettings(resetBackgroundActivitySettings())}
          />
        )
      }
      control={
        <Select
          value={mixed ? null : option}
          onValueChange={(value) => {
            if (isProfile(value)) updateSettings(backgroundActivityProfileSettings(value));
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Background activity profile`}>
            <SelectValue>
              {(value: BackgroundActivityProfile | "advanced" | null) =>
                value === null
                  ? gt({ context: "values differ across targets" })`Mixed`
                  : m(PROFILE_LABELS[value])
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {PROFILES.map((value) => (
              <SettingsChoiceItem
                key={value}
                value={value}
                label={m(PROFILE_LABELS[value])}
                note={m(PROFILE_DESCRIPTIONS[value])}
              />
            ))}
            {option === "advanced" ? (
              <SettingsChoiceItem
                value="advanced"
                label={m(PROFILE_LABELS.advanced)}
                note={gt`Your own intervals and pauses. Choosing another profile replaces them.`}
              />
            ) : null}
          </SelectPopup>
        </Select>
      }
    />
  );
}

/** The intervals and pauses behind the profile. They belong to one environment at a time. */
export function BackgroundActivityAdvanced() {
  const setting = useSearchableSetting();
  const gitFetch = setting("git-fetch-interval");
  const { scope, environment } = useSettingsScope();
  const isEnvironmentScope = scope.environmentIds.length === 1 && environment !== null;
  return (
    <AdvancedSettings targetIds={[gitFetch.id]}>
      {isEnvironmentScope ? (
        <BackgroundActivityValues />
      ) : (
        <SettingsSearchTarget id={gitFetch.id}>
          <p className="mh-set-hint">
            <T>Choose one environment beside Applies to, above, to see and change its intervals.</T>
          </p>
        </SettingsSearchTarget>
      )}
    </AdvancedSettings>
  );
}

function BackgroundActivityValues() {
  const gitFetch = useSearchableSetting()("git-fetch-interval");
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const resolved = resolveServerBackgroundActivitySettings(settings);
  const override = (
    patch: Parameters<typeof backgroundActivityOverrideSettings>[2],
    options?: Parameters<typeof updateSettings>[1],
  ) =>
    updateSettings(
      backgroundActivityOverrideSettings(settings.backgroundActivity, resolved, patch),
      options,
    );
  return (
    <>
      <SettingsRow
        serverScoped
        managedPaths={["backgroundActivity"]}
        title={gt`Policy`}
        description={gt`When background work may run once its interval is up. Changing it keeps the values below.`}
        control={
          <Select
            value={resolved.profile}
            onValueChange={(value) => {
              if (isProfile(value))
                updateSettings({
                  backgroundActivity: backgroundActivitySharedPolicySettings(settings, value),
                });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Background activity policy`}>
              <SelectValue>{m(PROFILE_LABELS[resolved.profile])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {PROFILES.map((value) => (
                <SettingsChoiceItem
                  key={value}
                  value={value}
                  label={m(PROFILE_LABELS[value])}
                  note={m(POLICY_NOTES[value])}
                />
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {INTERVALS.map(({ key, title, description, min, step }) => {
        const name = title === null ? gitFetch.title : m(title);
        const interval = durationToSeconds(resolved[key]);
        return (
          <SettingsRow
            key={key}
            {...(title === null ? { id: gitFetch.id } : {})}
            serverScoped
            managedPaths={["backgroundActivity"]}
            title={name}
            description={m(description)}
            control={
              <span className="mh-set-general-unit">
                <IntervalSecondsField
                  labels={{
                    decrease: gt`Decrease ${{ setting: name }}`,
                    input: gt`${{ setting: name }}, in seconds`,
                    increase: gt`Increase ${{ setting: name }}`,
                  }}
                  value={interval}
                  min={min}
                  step={step}
                  onCommit={(seconds, options) =>
                    override({ [key]: Duration.seconds(seconds) }, options)
                  }
                />
                {gt`${plural({ count: interval }, { one: "second", other: "seconds" })}`}
              </span>
            }
          />
        );
      })}
      {PAUSES.map(({ key, label }) => (
        <SettingsRow
          key={key}
          serverScoped
          managedPaths={["backgroundActivity"]}
          title={m(label)}
          control={
            <Switch
              checked={resolved[key]}
              onCheckedChange={(checked) => override({ [key]: Boolean(checked) })}
              aria-label={m(label)}
            />
          }
        />
      ))}
      <SettingsRow
        serverScoped
        managedPaths={["backgroundActivity"]}
        title={gt`Start over`}
        description={gt`Puts the profile, the intervals and the pauses back to their defaults.`}
        control={
          <Button
            size="sm"
            variant="outline"
            onClick={() => updateSettings(resetBackgroundActivitySettings())}
          >
            <T>Reset background activity</T>
          </Button>
        }
      />
    </>
  );
}
