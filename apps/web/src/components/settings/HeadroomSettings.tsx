import { DEFAULT_HEADROOM_SETTINGS } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { msg, T, useGT, useMessages } from "gt-react";
import { CpuIcon } from "lucide-react";

import { useServerConfigs } from "../../state/entities";
import {
  HEADROOM_PRESET_LABELS,
  HEADROOM_PRESET_NOTES,
  HEADROOM_PRESETS,
  type HeadroomPreset,
} from "../headroom/headroomPresets";
import { Select, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { PreferenceSection } from "./AdvancedSettings";
import { SettingsChoiceItem } from "./SettingsChoiceItem";
import { SettingsNumberField } from "./SettingsNumberField";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const MIB_PER_GB = 1024;

const LIMITS = [
  {
    key: "maxAgents",
    title: msg("Agents at once"),
    description: msg("More agents wait for one to finish."),
    unit: null,
    scale: 1,
    min: 1,
    max: 64,
    step: 1,
  },
  {
    key: "maxHeavyJobs",
    title: msg("Heavy jobs at once"),
    description: msg("Builds, type checks and large test runs."),
    unit: null,
    scale: 1,
    min: 1,
    max: 16,
    step: 1,
  },
  {
    key: "memoryMiB",
    title: msg("Memory per job"),
    description: msg("The most each heavy job may use. It doesn't have to be free first."),
    unit: "GB",
    scale: MIB_PER_GB,
    min: 0.25,
    max: 128,
    step: 0.25,
  },
  {
    key: "heavyStartMiB",
    title: msg("Free memory to start a job"),
    description: msg(
      "What the first heavy job needs on top of the memory you keep free. A job beside it needs up to 4 GB.",
    ),
    unit: "GB",
    scale: MIB_PER_GB,
    min: 0.25,
    max: 128,
    step: 0.25,
  },
  {
    key: "reservedMiB",
    title: msg("Memory to keep free"),
    description: msg("Left for your other apps. New work waits when less is free."),
    unit: "GB",
    scale: MIB_PER_GB,
    min: 0,
    max: 128,
    step: 0.5,
  },
  {
    key: "cpuPercent",
    title: msg("CPU target"),
    description: msg("New work waits while the machine is busier than this."),
    unit: "%",
    scale: 1,
    min: 10,
    max: 100,
    step: 5,
  },
] as const;

/** Hidden until a connected server says it manages resources. */
export function HeadroomSettingsSection() {
  const gt = useGT();
  const m = useMessages();
  const { connectedEnvironments, scope } = useSettingsScope();
  const configs = useServerConfigs();
  const headroom = useScopedSettings((settings) => settings.headroom);
  const mixed = useScopedSettingsMixed(["headroom"]);
  const update = useUpdateScopedSettings();
  const supported = connectedEnvironments.some(
    ({ environmentId }) => configs.get(environmentId)?.headroom === true,
  );
  // An older server would drop these settings without an error.
  const hasControls = connectedEnvironments.every(
    ({ environmentId }) => configs.get(environmentId)?.headroomControls === true,
  );
  if (!supported) return null;
  const mixedLabel = gt({ context: "values differ across targets" })`Mixed`;
  const isMachineScope = scope.kind !== "project" && scope.kind !== "checkout";
  const priorityTitle = gt`Prioritize the active project`;
  const waitTitle = gt`Wait for free resources`;

  return (
    <PreferenceSection
      id="resource-management"
      icon={CpuIcon}
      title={gt`Resource management`}
      summary={
        mixed
          ? mixedLabel
          : headroom.enabled
            ? m(HEADROOM_PRESET_LABELS[headroom.preset])
            : gt({ context: "resource limits are paused" })`Paused`
      }
    >
      <SettingsRow
        serverScoped
        settingKeys={["headroom"]}
        title={gt`Resource preset`}
        description={gt`Set how many agents and heavy jobs can run at once. Work beside a running heavy job needs more free memory. Smaller machines use lower limits.`}
        resetAction={
          !mixed && Equal.equals(headroom, DEFAULT_HEADROOM_SETTINGS) ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset resource management to default`}
              onClick={() => update({ headroom: DEFAULT_HEADROOM_SETTINGS })}
            />
          )
        }
        control={
          <Select
            value={mixed ? null : headroom.preset}
            onValueChange={(value) => {
              const preset = HEADROOM_PRESETS.find((candidate) => candidate === value);
              if (preset) update({ headroom: { preset } });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Resource preset`}>
              <SelectValue>
                {(value: HeadroomPreset | null) =>
                  value === null ? mixedLabel : m(HEADROOM_PRESET_LABELS[value])
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {HEADROOM_PRESETS.map((preset) => (
                <SettingsChoiceItem
                  key={preset}
                  value={preset}
                  label={m(HEADROOM_PRESET_LABELS[preset])}
                  note={m(HEADROOM_PRESET_NOTES[preset])}
                />
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {hasControls && !mixed ? (
        <SettingsRow
          serverScoped
          managedPaths={["headroom.enabled"]}
          title={waitTitle}
          description={gt`Turn off to start all work at once, even on a busy machine. Heavy jobs keep their memory cap.`}
          control={
            <Switch
              checked={headroom.enabled}
              aria-label={waitTitle}
              onCheckedChange={(checked) => update({ headroom: { enabled: Boolean(checked) } })}
            />
          }
        />
      ) : null}
      {mixed && isMachineScope ? (
        <p className="mh-set-hint">
          <T>Choose one machine beside Applies to, above, to see and change its own limits.</T>
        </p>
      ) : null}
      {!mixed && isMachineScope && headroom.preset === "custom" ? (
        <>
          {LIMITS.filter(({ key }) => hasControls || key !== "heavyStartMiB").map(
            ({ key, title, description, unit, scale, min, max, step }) => {
              const name = m(title);
              return (
                <SettingsRow
                  key={key}
                  serverScoped
                  managedPaths={[`headroom.${key}`]}
                  title={name}
                  description={m(description)}
                  control={
                    <span className="mh-set-general-unit">
                      <SettingsNumberField
                        slider
                        labels={{
                          decrease: gt`Decrease ${{ setting: name }}`,
                          input: unit ? gt`${{ setting: name }}, in ${{ unit }}` : name,
                          increase: gt`Increase ${{ setting: name }}`,
                        }}
                        value={headroom[key] / scale}
                        min={min}
                        max={max}
                        step={step}
                        normalize={(next) =>
                          Math.round(Math.min(max, Math.max(min, next)) * scale) / scale
                        }
                        onCommit={(next, options) =>
                          update({ headroom: { [key]: Math.round(next * scale) } }, options)
                        }
                      />
                      <span className="w-5">{unit}</span>
                    </span>
                  }
                />
              );
            },
          )}
          <SettingsRow
            serverScoped
            managedPaths={["headroom.prioritizeActiveProject"]}
            title={priorityTitle}
            description={gt`Waiting work in the project you are looking at starts first.`}
            control={
              <Switch
                checked={headroom.prioritizeActiveProject}
                aria-label={priorityTitle}
                onCheckedChange={(checked) =>
                  update({ headroom: { prioritizeActiveProject: Boolean(checked) } })
                }
              />
            }
          />
        </>
      ) : null}
    </PreferenceSection>
  );
}
