import { DEFAULT_SERVER_SETTINGS, isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";

import { firstManagedDenial } from "../../state/managedPolicy";
import {
  runtimeModeConfig,
  runtimeModeDenial,
  runtimeModeOptions,
} from "../chat/runtimeModeConfig";
import { Select, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { replyLabels } from "./InstructionsSettingsProfiles";
import { SettingsChoiceItem } from "./SettingsChoiceItem";
import { SettingsLinkItem } from "./SettingsLinkItem";
import { useSettingsScope } from "./SettingsScopeContext";
import { PreferenceSection } from "./AdvancedSettings";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

function DefaultSource({ field }: { field: "defaultRuntimeMode" | "responseStreamingMode" }) {
  const gt = useGT();
  const m = useMessages();
  const { targets, connectedEnvironments } = useSettingsScope();
  const details = new Set<string>();
  for (const target of targets) {
    const config = connectedEnvironments.find(
      (env) => env.environmentId === target.environmentId,
    )?.serverConfig;
    if (!config) continue;
    const project = target.projectId !== null;
    const parent = project ? config.settings : DEFAULT_SERVER_SETTINGS;
    const permission = field === "defaultRuntimeMode";
    const value = permission
      ? m(runtimeModeConfig[parent.defaultRuntimeMode].label)
      : m(replyLabels[parent.responseStreamingMode]);
    if (permission) {
      const denial = runtimeModeDenial(config.managedPolicy, target.settings.defaultRuntimeMode, m);
      if (denial) details.add(denial);
    }
    if (project && target.sources[field] !== "project") {
      details.add(gt`Inherited from ${{ machine: target.label }} · ${{ value }}`);
      continue;
    }
    if (!project && parent[field] === target.settings[field]) {
      details.add(gt`Machine · Built-in default`);
      continue;
    }
    const reset = project
      ? gt`Project override · Reset to ${{ machine: target.label }} · ${{ value }}`
      : gt`Machine · Reset to ${{ value }}`;
    details.add(
      permission &&
        isRuntimeModeAbove(parent.defaultRuntimeMode, target.settings.defaultRuntimeMode)
        ? gt`${{ reset }} (more access)`
        : reset,
    );
  }
  return [...details].map((detail) => (
    <span key={detail} className="block">
      {detail}
    </span>
  ));
}

export function AgentDefaultsSection() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const { connectedEnvironments, targets } = useSettingsScope();
  const permissionsMixed = useScopedSettingsMixed(["defaultRuntimeMode"]);
  const repliesMixed = useScopedSettingsMixed(["responseStreamingMode"]);
  const browserMixed = useScopedSettingsMixed(["enableAgentBrowserAccess"]);
  const denied = (mode: RuntimeMode) =>
    firstManagedDenial(
      connectedEnvironments.map((env) => env.serverConfig?.managedPolicy),
      (policy) => runtimeModeDenial(policy, mode, m),
    );
  const initial = DEFAULT_SERVER_SETTINGS.defaultRuntimeMode;
  const mode = permissionsMixed || !targets.length ? null : settings.defaultRuntimeMode;
  const replies = repliesMixed || !targets.length ? null : settings.responseStreamingMode;
  const placeholder = targets.length ? gt`Mixed` : gt`Unavailable`;
  return (
    <PreferenceSection
      id="agent-behavior"
      title={gt`Permissions and behavior`}
      icon={ShieldCheckIcon}
      summary={[
        mode ? m(runtimeModeConfig[mode].label) : placeholder,
        replies ? m(replyLabels[replies]) : placeholder,
      ].join(" · ")}
      targetIds={["default-permissions", "response-streaming"]}
      defaultOpen
    >
      <SettingsRow
        serverScoped
        settingKeys={["defaultRuntimeMode"]}
        {...setting("default-permissions")}
        description={gt`What agents may do without asking in new conversations. Existing conversations keep their permissions.`}
        status={<DefaultSource field="defaultRuntimeMode" />}
        resetAction={
          mode !== initial && !denied(initial) ? (
            <SettingResetButton
              ariaLabel={gt`Reset default permissions to ${{ mode: m(runtimeModeConfig[initial].label) }}`}
              tooltip={gt`Reset to ${{ mode: m(runtimeModeConfig[initial].label) }}`}
              onClick={() => update({ defaultRuntimeMode: initial })}
            />
          ) : null
        }
        control={
          <Select
            value={mode}
            onValueChange={(value) => {
              const next = runtimeModeOptions.find((candidate) => candidate === value);
              if (next && !denied(next)) update({ defaultRuntimeMode: next });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Default permissions`}>
              <SelectValue>{mode ? m(runtimeModeConfig[mode].label) : placeholder}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {runtimeModeOptions.map((option) => {
                const reason = denied(option);
                const { icon: Icon, label, description } = runtimeModeConfig[option];
                return (
                  <SettingsChoiceItem
                    key={option}
                    value={option}
                    disabled={reason !== undefined}
                    label={
                      <span className="inline-flex items-center gap-1.5">
                        <Icon aria-hidden className="size-3.5" />
                        {m(label)}
                      </span>
                    }
                    note={reason ?? m(description)}
                  />
                );
              })}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["responseStreamingMode"]}
        {...setting("response-streaming")}
        description={gt`Show each finished paragraph or code block, or wait until the agent finishes its turn.`}
        status={<DefaultSource field="responseStreamingMode" />}
        resetAction={
          replies !== DEFAULT_SERVER_SETTINGS.responseStreamingMode ? (
            <SettingResetButton
              ariaLabel={gt`Reset response streaming to default`}
              onClick={() =>
                update({ responseStreamingMode: DEFAULT_SERVER_SETTINGS.responseStreamingMode })
              }
            />
          ) : null
        }
        control={
          <Select
            value={replies}
            onValueChange={(value) => {
              if (value === "turn" || value === "paragraph")
                update({ responseStreamingMode: value });
            }}
          >
            <SelectTrigger size="sm" aria-label={setting("response-streaming").title}>
              <SelectValue>{replies ? m(replyLabels[replies]) : placeholder}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(["turn", "paragraph"] as const).map((value) => (
                <SettingsChoiceItem key={value} value={value} label={m(replyLabels[value])} />
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsLinkItem
        to="/settings/browser"
        hash={setting("agent-browser-access").id}
        title={setting("agent-browser-access").title}
        note={gt`Manage access to the shared browser in Browser.`}
        value={
          browserMixed || !targets.length
            ? placeholder
            : settings.enableAgentBrowserAccess
              ? gt`On`
              : gt`Off`
        }
      />
      <SettingsLinkItem
        to="/settings/chat"
        hash={setting("follow-up-behavior").id}
        title={setting("follow-up-behavior").title}
        note={
          <T>This device · Queue a message or steer the current run, in Composer and messages.</T>
        }
        value={settings.followUpBehavior === "queue" ? gt`Queue` : gt`Steer`}
      />
    </PreferenceSection>
  );
}
