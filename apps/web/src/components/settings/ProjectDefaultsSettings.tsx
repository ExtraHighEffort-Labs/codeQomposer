import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contract-labels";
import {
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  type RuntimeMode,
  type WorktreeSubmodules,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import {
  defaultModelSelectionsAreMixed,
  getCustomModelOptionsByInstance,
} from "../../modelSelection";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { firstManagedDenial } from "../../state/managedPolicy";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { resolveEnvModeLabel, WORKTREE_SUBMODULES_LABELS } from "../BranchToolbar.logic";
import { describeDefaultRuntimeMode } from "../chat/composerPermission.logic";
import { agentNames } from "../chat/planAgents";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { PULL_REQUEST_MERGE_METHOD_LABELS } from "../pullRequest/pullRequestDetail.logic";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { Switch } from "../ui/switch";
import type { ProjectSettingsCategory } from "./ProjectSettingsPanel";
import { SettingsLinkItem } from "./SettingsLinkItem";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useDefaultModelPresentation } from "./useDefaultModelPresentation";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingSource,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const WORKTREE_SUBMODULES_OPTIONS = ["recursive", "top-level", "none"] as const;
function isWorktreeSubmodules(value: string | null): value is WorktreeSubmodules {
  return value !== null && (WORKTREE_SUBMODULES_OPTIONS as readonly string[]).includes(value);
}

export function ProjectDefaultsSettings({ category }: { category: ProjectSettingsCategory }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { scope, target, targets, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const clientSettings = useClientSettings();
  const updateSettings = useUpdateScopedSettings();
  const navigate = useNavigate();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const { representative, providers, entries, presentation } = useDefaultModelPresentation();
  const selection = presentation.selection;
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const activeEntry = entries.find((entry) => entry.instanceId === selection?.instanceId);
  const mixedModel = defaultModelSelectionsAreMixed(
    clientSettings,
    targets.map((candidate) => ({
      projectId: candidate.projectId,
      settings: candidate.settings,
      providers: providersByEnvironment.get(candidate.environmentId) ?? EMPTY_SERVER_PROVIDERS,
    })),
  );
  const automaticModel =
    targets.length > 0 &&
    targets.every((candidate) => candidate.settings.defaultModelSelection === null);
  const mixedFallback = useScopedSettingsMixed(["fallbackModelSelection"]);
  const fallbackSelection = settings.fallbackModelSelection ?? selection;
  const fallbackEntry = entries.find((entry) => entry.instanceId === fallbackSelection?.instanceId);
  const fallbackModelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    fallbackSelection?.instanceId,
    fallbackSelection?.model,
  );
  const mixedPermissions = useScopedSettingsMixed(["defaultRuntimeMode"]);
  const PermissionIcon = runtimeModeConfig[settings.defaultRuntimeMode].icon;
  const mixedWorkspace = useScopedSettingsMixed(["defaultThreadEnvMode"]);
  const mixedAutoPull = useScopedSettingsMixed(["defaultAutoPull"]);
  const mixedAgentCredits = useScopedSettingsMixed(["removeAgentCreditsOnMerge"]);
  const mixedMergeMethod = useScopedSettingsMixed(["pullRequestMergeMethod"]);
  const modelSource = useScopedSettingSource(["defaultModelSelection"]);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const unavailable = connectedEnvironments.length === 0;
  const effective = target
    ? resolveProjectSettings(target.settings, null, null, null).settings
    : null;
  const permissionConfig = target
    ? connectedEnvironments.find(
        (environment) => environment.environmentId === target.environmentId,
      )?.serverConfig
    : undefined;
  // One target only: across several, Mixed already says the values differ.
  const startingPermission =
    target && !mixedPermissions && targets.length === 1
      ? describeDefaultRuntimeMode({
          defaults: {
            project:
              isProjectScope && target.sources.defaultRuntimeMode === "project"
                ? target.settings.defaultRuntimeMode
                : null,
            environment:
              permissionConfig?.settings.defaultRuntimeMode ?? target.settings.defaultRuntimeMode,
            initial: DEFAULT_SERVER_SETTINGS.defaultRuntimeMode,
          },
          managedPolicy: permissionConfig?.managedPolicy,
        })
      : null;
  const permissionLabel = (mode: RuntimeMode) => m(runtimeModeConfig[mode].label);
  const permissionReset = startingPermission?.reset ?? null;
  const permissionResetValues = permissionReset
    ? {
        parent:
          permissionReset.source === "environment"
            ? gt`${{ environment: target?.label ?? "" }}'s default`
            : gt`the initial default`,
        mode: permissionLabel(permissionReset.mode),
        current: permissionLabel(settings.defaultRuntimeMode),
      }
    : null;
  const permissionNotes = [
    startingPermission?.aboveCap && startingPermission.cap
      ? gt`${{ mode: permissionLabel(startingPermission.mode) }} is above ${{ organization: startingPermission.cap.organization }}'s limit of ${{ cap: permissionLabel(startingPermission.cap.mode) }}. A new conversation must switch to an allowed mode before it can send.`
      : null,
    permissionReset && permissionResetValues
      ? permissionReset.raises
        ? gt`Resetting uses ${{ parent: permissionResetValues.parent }}, ${{ mode: permissionResetValues.mode }}, which allows more than ${{ current: permissionResetValues.current }}. Existing conversations keep their mode.`
        : gt`Resetting uses ${{ parent: permissionResetValues.parent }}, ${{ mode: permissionResetValues.mode }}.`
      : null,
  ].filter((note) => note !== null);
  const permissionStatus =
    permissionNotes.length === 0
      ? null
      : permissionNotes.map((note) => (
          <span key={note} className="block">
            {note}
          </span>
        ));

  const modelDisabledReason = useScopedModelDisabledReason(settings, entries);
  const effortDisabledReason = selection
    ? modelDisabledReason(selection.instanceId, selection.model)
    : null;

  const setModel = (value: ModelSelection | null) => {
    const reason = value ? modelDisabledReason(value.instanceId, value.model) : null;
    if (reason) {
      toastManager.add({
        type: "error",
        title: gt`Default model not saved`,
        description: reason,
      });
      return;
    }
    updateSettings({ defaultModelSelection: value });
  };

  const modelRow = (
    <SettingsRow
      serverScoped
      settingKeys={["defaultModelSelection"]}
      mixed={mixedModel}
      {...searchableSetting("default-model")}
      description={
        isProjectScope
          ? gt`What a new conversation in this project starts with.`
          : !unavailable && modelSource !== "project" && automaticModel
            ? gt`Chosen automatically for new conversations. A project can use another.`
            : gt`What a new conversation starts with. A project can use another.`
      }
      status={
        mixedModel
          ? automaticModel
            ? gt`The automatic models differ. Choose one environment above, or a model for all of them, to set the effort.`
            : gt`The models differ. Choose one environment above, or a model for all of them, to set the effort.`
          : (presentation.providerNote ?? effortDisabledReason)
      }
      resetAction={
        settings.defaultModelSelection !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset default model to default`}
            onClick={() => setModel(null)}
          />
        ) : null
      }
      control={
        selection ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={representative?.environmentId ?? null}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              {...(mixedModel
                ? {
                    triggerLabel: automaticModel
                      ? gt`Automatic (mixed)`
                      : gt({ context: "values differ across targets" })`Mixed`,
                  }
                : {})}
              getModelDisabledReason={modelDisabledReason}
              onOpenProviderSetup={(instanceId) => {
                if (representative)
                  void navigate({
                    to: "/settings/providers",
                    search: { environmentId: representative.environmentId, instanceId },
                  });
              }}
              onInstanceModelChange={(instanceId, model) =>
                setModel(pickModelSelection(mixedModel ? null : selection, instanceId, model))
              }
            />
            {!mixedModel && !presentation.providerNote && !effortDisabledReason && activeEntry ? (
              <TraitsPicker
                provider={activeEntry.driverKind}
                models={activeEntry.models}
                model={selection.model}
                modelOptions={selection.options ?? []}
                closeOnClick={false}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  setModel(createModelSelection(selection.instanceId, selection.model, options))
                }
              />
            ) : null}
          </div>
        ) : (
          <span className="mh-set-quiet text-sm">
            {mixedModel
              ? gt({ context: "values differ across targets" })`Mixed`
              : gt`No providers available`}
          </span>
        )
      }
    />
  );
  const workspaceRow = (
    <SettingsRow
      serverScoped
      settingKeys={["defaultThreadEnvMode"]}
      mixed={mixedWorkspace}
      id={searchableSetting("new-threads").id}
      title={gt`Workspace`}
      description={
        isProjectScope
          ? gt`Where a new conversation in this project works.`
          : gt`Where a new conversation works. A project or its t3.json can choose otherwise.`
      }
      resetAction={
        !isProjectScope && settings.defaultThreadEnvMode !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset default workspace to default`}
            onClick={() => updateSettings({ defaultThreadEnvMode: null })}
          />
        ) : null
      }
      control={
        <Select
          value={mixedWorkspace ? null : (effective?.defaultThreadEnvMode ?? null)}
          onValueChange={(value) => {
            if (value === "local" || value === "worktree")
              updateSettings({ defaultThreadEnvMode: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Default workspace`}>
            <SelectValue>
              {(value: string | null) =>
                value === "local" || value === "worktree"
                  ? resolveEnvModeLabel(value, m)
                  : unavailable
                    ? gt({ context: "setting value cannot be read" })`Unavailable`
                    : gt({ context: "values differ across targets" })`Mixed`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value="local">{resolveEnvModeLabel("local", m)}</SelectItem>
            <SelectItem value="worktree">{resolveEnvModeLabel("worktree", m)}</SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );

  const permissionsRow = (
    <SettingsRow
      serverScoped
      settingKeys={["defaultRuntimeMode"]}
      mixed={mixedPermissions}
      {...searchableSetting("default-permissions")}
      description={
        isProjectScope
          ? gt`What an agent may do without asking, in this project's new conversations.`
          : gt`What an agent may do without asking, in a new conversation. A project can choose its own.`
      }
      status={permissionStatus}
      resetAction={
        settings.defaultRuntimeMode !== DEFAULT_SERVER_SETTINGS.defaultRuntimeMode ? (
          <SettingResetButton
            ariaLabel={gt`Reset default permissions to default`}
            // Name the mode a reset grants: the built-in default can allow more than the current one.
            tooltip={gt`Reset to ${{ mode: permissionLabel(DEFAULT_SERVER_SETTINGS.defaultRuntimeMode) }}`}
            onClick={() =>
              updateSettings({
                defaultRuntimeMode: DEFAULT_SERVER_SETTINGS.defaultRuntimeMode,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={mixedPermissions ? null : settings.defaultRuntimeMode}
          onValueChange={(value) => {
            if (value) updateSettings({ defaultRuntimeMode: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Default permissions`}>
            {!mixedPermissions && (
              <PermissionIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <SelectValue>
              {mixedPermissions
                ? gt({ context: "values differ across targets" })`Mixed`
                : m(runtimeModeConfig[settings.defaultRuntimeMode].label)}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {runtimeModeOptions.map((mode) => {
              const option = runtimeModeConfig[mode];
              const Icon = option.icon;
              const managedReason = firstManagedDenial(
                connectedEnvironments.map((environment) => environment.serverConfig?.managedPolicy),
                (policy) => managedRuntimeModeDenial(policy, mode, m),
              );
              return (
                <SelectItem
                  key={mode}
                  value={mode}
                  disabled={managedReason !== undefined}
                  className="min-w-64"
                >
                  <div className="grid gap-0.5">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                      {m(option.label)}
                    </span>
                    <span className="text-xs leading-4 text-muted-foreground">
                      {managedReason ?? m(option.description)}
                    </span>
                  </div>
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
      }
    />
  );

  const fallbackRow = !isProjectScope ? (
    <SettingsRow
      serverScoped
      settingKeys={["fallbackModelSelection"]}
      mixed={mixedFallback}
      {...searchableSetting("fallback-model")}
      description={gt`Starts a new conversation when the default model's provider is out of usage.`}
      resetAction={
        mixedFallback || settings.fallbackModelSelection !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset fallback model to default`}
            onClick={() => updateSettings({ fallbackModelSelection: null })}
          />
        ) : null
      }
      control={
        fallbackSelection ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={representative?.environmentId ?? null}
              activeInstanceId={fallbackSelection.instanceId}
              model={fallbackSelection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={fallbackModelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel={gt`Fallback model`}
              {...(mixedFallback
                ? { triggerLabel: gt({ context: "values differ across targets" })`Mixed` }
                : settings.fallbackModelSelection === null
                  ? { triggerLabel: gt({ context: "no fallback model" })`None` }
                  : {})}
              getModelDisabledReason={modelDisabledReason}
              onInstanceModelChange={(instanceId, model) => {
                const reason = modelDisabledReason(instanceId, model);
                if (reason) {
                  toastManager.add({
                    type: "error",
                    title: gt`Fallback model not saved`,
                    description: reason,
                  });
                  return;
                }
                updateSettings({
                  fallbackModelSelection: pickModelSelection(
                    mixedFallback ? null : settings.fallbackModelSelection,
                    instanceId,
                    model,
                  ),
                });
              }}
            />
            {settings.fallbackModelSelection !== null && fallbackEntry && !mixedFallback ? (
              <TraitsPicker
                provider={fallbackEntry.driverKind}
                models={fallbackEntry.models}
                model={fallbackSelection.model}
                modelOptions={fallbackSelection.options ?? []}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  updateSettings({
                    fallbackModelSelection: createModelSelection(
                      fallbackSelection.instanceId,
                      fallbackSelection.model,
                      options,
                    ),
                  })
                }
              />
            ) : null}
          </div>
        ) : (
          <span className="mh-set-quiet text-sm">
            <T>No providers available</T>
          </span>
        )
      }
    />
  ) : category === "project" ? (
    // The environment's choice: a project shows it and opens it where it is set.
    <SettingsLinkItem
      to="/settings/threads"
      hash={searchableSetting("fallback-model").id}
      scope={{
        project: undefined,
        checkout: undefined,
        machine: scope.environmentIds.length === 1 ? scope.environmentIds[0] : undefined,
      }}
      title={searchableSetting("fallback-model").title}
      note={gt`Used when the default model's provider is out of usage. Every project on the environment shares it. Set in Conversations.`}
      value={
        mixedFallback
          ? gt({ context: "values differ across targets" })`Mixed`
          : settings.fallbackModelSelection === null
            ? gt({ context: "no fallback model" })`None`
            : agentNames(
                { entries, options: fallbackModelOptions },
                settings.fallbackModelSelection,
              ).model
      }
    />
  ) : null;

  if (category !== "source-control") {
    return (
      <SettingsSection id="project-defaults" title={searchableSetting("new-threads").title}>
        {modelRow}
        {fallbackRow}
        {category === "project" ? (
          permissionsRow
        ) : (
          <SettingsLinkItem
            to="/settings/instructions"
            hash="default-permissions"
            title={gt`Permissions`}
            note={gt`Set permissions for new conversations in Agents.`}
            value={mixedPermissions ? gt`Mixed` : permissionLabel(settings.defaultRuntimeMode)}
          />
        )}
        {workspaceRow}
      </SettingsSection>
    );
  }

  return (
    <SettingsSection id="source-control-defaults" title={gt`Repositories`}>
      <SettingsRow
        serverScoped
        settingKeys={["defaultAutoPull"]}
        mixed={mixedAutoPull}
        {...searchableSetting("automatic-pull")}
        description={
          isProjectScope
            ? gt`Keeps this project's default branch current while its checkout has no local changes or commits.`
            : gt`Keeps the default branch current while a checkout has no local changes or commits. A project can choose otherwise.`
        }
        resetAction={
          settings.defaultAutoPull ? (
            <SettingResetButton
              ariaLabel={gt`Reset default automatic pull to default`}
              tooltip={gt`Reset automatic pull to off`}
              onClick={() => updateSettings({ defaultAutoPull: false })}
            />
          ) : null
        }
        control={
          <Switch
            aria-label={gt`Default automatic pull`}
            mixed={mixedAutoPull}
            checked={mixedAutoPull ? false : settings.defaultAutoPull}
            onCheckedChange={(enabled) => updateSettings({ defaultAutoPull: enabled })}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["removeAgentCreditsOnMerge"]}
        mixed={mixedAgentCredits}
        {...searchableSetting("remove-agent-credits-on-merge")}
        description={gt`Leaves agent credits out of merge and squash messages where the host allows it, and keeps people. Covers auto-merge, not merge queues, stack merges or existing commits.`}
        resetAction={
          settings.removeAgentCreditsOnMerge ? (
            <SettingResetButton
              ariaLabel={gt`Reset agent credit removal to default`}
              tooltip={gt`Keep agent credits`}
              onClick={() => updateSettings({ removeAgentCreditsOnMerge: false })}
            />
          ) : null
        }
        control={
          <Switch
            aria-label={gt`Remove agent credits when merging`}
            mixed={mixedAgentCredits}
            checked={mixedAgentCredits ? false : settings.removeAgentCreditsOnMerge}
            onCheckedChange={(enabled) => updateSettings({ removeAgentCreditsOnMerge: enabled })}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["pullRequestMergeMethod"]}
        mixed={mixedMergeMethod}
        {...searchableSetting("pull-request-merge-method")}
        description={
          isProjectScope
            ? gt`What a pull request in this project offers first.`
            : gt`What a pull request offers first. Last selected is the method you used most recently on this device.`
        }
        resetAction={
          settings.pullRequestMergeMethod !== null ? (
            <SettingResetButton
              ariaLabel={gt`Reset default merge method to default`}
              tooltip={gt`Reset to last selected`}
              onClick={() => updateSettings({ pullRequestMergeMethod: null })}
            />
          ) : null
        }
        control={
          <Select
            value={mixedMergeMethod ? null : (settings.pullRequestMergeMethod ?? "last")}
            onValueChange={(value) => {
              if (value === "last") updateSettings({ pullRequestMergeMethod: null });
              else if (value === "merge" || value === "squash" || value === "rebase")
                updateSettings({ pullRequestMergeMethod: value });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Default pull request merge method`}>
              <SelectValue>
                {(value: string | null) =>
                  value === "merge" || value === "squash" || value === "rebase"
                    ? m(PULL_REQUEST_MERGE_METHOD_LABELS[value])
                    : value === "last"
                      ? gt`Last selected`
                      : gt({ context: "values differ across targets" })`Mixed`
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="last">
                <T>Last selected</T>
              </SelectItem>
              <SelectItem value="merge">{m(PULL_REQUEST_MERGE_METHOD_LABELS.merge)}</SelectItem>
              <SelectItem value="squash">{m(PULL_REQUEST_MERGE_METHOD_LABELS.squash)}</SelectItem>
              <SelectItem value="rebase">{m(PULL_REQUEST_MERGE_METHOD_LABELS.rebase)}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}

export function WorktreeSubmodulesRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, target, connectedEnvironments } = useSettingsScope();
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixedSubmodules = useScopedSettingsMixed(["worktreeSubmodules"]);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const unavailable = connectedEnvironments.length === 0;
  const effective = target
    ? resolveProjectSettings(target.settings, null, null, null).settings
    : null;

  return (
    <SettingsRow
      serverScoped
      settingKeys={["worktreeSubmodules"]}
      mixed={mixedSubmodules}
      {...searchableSetting("worktree-submodules")}
      description={
        isProjectScope
          ? gt`Which git submodules a new worktree of this project gets.`
          : gt`Which git submodules a new worktree gets. A project or its t3.json can choose otherwise.`
      }
      resetAction={
        !isProjectScope && settings.worktreeSubmodules !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset submodules to default`}
            onClick={() => updateSettings({ worktreeSubmodules: null })}
          />
        ) : null
      }
      control={
        <Select
          value={mixedSubmodules ? null : (effective?.worktreeSubmodules ?? null)}
          onValueChange={(value) => {
            if (isWorktreeSubmodules(value)) updateSettings({ worktreeSubmodules: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Submodules`}>
            <SelectValue>
              {(value: string | null) =>
                isWorktreeSubmodules(value)
                  ? m(WORKTREE_SUBMODULES_LABELS[value])
                  : unavailable
                    ? gt({ context: "setting value cannot be read" })`Unavailable`
                    : gt({ context: "values differ across targets" })`Mixed`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {WORKTREE_SUBMODULES_OPTIONS.map((option) => (
              <SelectItem key={option} value={option}>
                {m(WORKTREE_SUBMODULES_LABELS[option])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
