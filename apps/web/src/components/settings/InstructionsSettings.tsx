import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import {
  globalIdleCompaction,
  IDLE_COMPACTION_MODES,
  type IdleCompactionMode,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import {
  clearProjectSettingsOverrides,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import * as Equal from "effect/Equal";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { FileTextIcon, GaugeIcon, NetworkIcon, PenLineIcon, TextIcon } from "lucide-react";

import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
  selectsPlanAgent,
} from "../../modelSelection";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useTextGenerationTargets } from "../../textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { PreferenceSection } from "./AdvancedSettings";
import { AutoCollaborateSection } from "./AutoCollaborateSettings";
import { HeadroomSettingsSection } from "./HeadroomSettings";
import { AgentDefaultsSection } from "./InstructionsSettingsDefaults";
import { AgentProfilesSection } from "./InstructionsSettingsProfiles";
import "./InstructionsSettings.css";
import { scopedIdleCompaction } from "./scopedSettings";
import { SettingsLinkItem } from "./SettingsLinkItem";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
} from "./settingsLayout";
import { SETTINGS_SECTION_LABELS, useSearchableSetting } from "./settingsSearch";
import { ThreadTitleInstructionsSettings } from "./ThreadTitleInstructionsSettings";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useSettingsFeatures } from "./useSettingsFeatures";

const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");

export function InstructionsSettingsPanel() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const { features } = useSettingsFeatures();
  return (
    <SettingsPageContainer
      title={gt`Agents`}
      description={gt`Set machine defaults or choose a project to override them. Reset a project value to follow the machine again.`}
    >
      <AgentProfilesSection />
      <div>
        <AgentDefaultsSection />
        <PreferenceSection
          id="agent-delegation"
          icon={NetworkIcon}
          title={gt`Delegation`}
          summary={gt`Delegated tasks inherit the parent conversation’s permissions`}
        >
          <p className="mh-set-hint">
            <T>
              When codeQomposer delegates work, a child can use the same permissions as its parent
              or fewer. If the provider cannot inherit that mode, codeQomposer uses a more
              restrictive one.
            </T>
          </p>
        </PreferenceSection>

        <AutoCollaborateSection />

        {features.swarm ? <HeadroomSettingsSection /> : null}

        <PreferenceSection
          id="agent-instructions"
          icon={FileTextIcon}
          title={gt`Agent instructions`}
          summary={gt`Repository files such as AGENTS.md and CLAUDE.md`}
        >
          <p className="mh-set-hint">
            <T>
              Agents read the instruction files in a repository, such as AGENTS.md and CLAUDE.md, by
              themselves. codeQomposer adds a short note that says where the agent is working, and
              leaves those files alone.
            </T>
          </p>
        </PreferenceSection>

        <PreferenceSection
          id="context"
          title={gt`Context`}
          icon={GaugeIcon}
          summary={gt`Idle conversation compaction on this machine`}
          targetIds={["compact-idle-threads"]}
          defaultOpen
        >
          <CompactIdleThreadsRow />
        </PreferenceSection>

        <TextGenerationSection />

        <PreferenceSection
          id="writing-instructions"
          icon={PenLineIcon}
          title={gt`Instructions for generated text`}
          summary={gt`Source control, reviews, branch names and dictation`}
        >
          <SettingsLinkItem
            to="/settings/source-control"
            hash={setting("source-control-writing-style").id}
            title={setting("source-control-writing-style").title}
            note={m(SETTINGS_SECTION_LABELS["/settings/source-control"])}
          />
          <SettingsLinkItem
            to="/settings/source-control"
            hash={setting("review-guide-instructions").id}
            title={setting("review-guide-instructions").title}
            note={m(SETTINGS_SECTION_LABELS["/settings/source-control"])}
          />
          <SettingsLinkItem
            to="/settings/worktrees"
            hash={setting("worktree-branch-naming").id}
            title={setting("worktree-branch-naming").title}
            note={m(SETTINGS_SECTION_LABELS["/settings/worktrees"])}
          />
          <SettingsLinkItem
            to="/settings/voice"
            hash={setting("speech-post-processing").id}
            title={setting("speech-post-processing").title}
            note={m(SETTINGS_SECTION_LABELS["/settings/voice"])}
          />
        </PreferenceSection>
      </div>
    </SettingsPageContainer>
  );
}

function TextGenerationSection() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const navigate = useNavigate();
  const { environment, connectedEnvironments, target, targets, configPending } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const hasServerTargets = connectedEnvironments.length > 0;
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const serverProviders =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const textGenerationTargets = useTextGenerationTargets({
    environmentId,
    settings,
    providers: serverProviders.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: target?.projectId ?? null,
    selections: [settings.textGenerationModelSelection],
  });
  const textGenerationProviders = textGenerationTargets.providers;
  const textGenerationModelSelection = resolveAppModelSelectionState(
    settings,
    textGenerationProviders,
    textGenerationTargets.entries,
  );
  const textGenInstanceId = textGenerationModelSelection.instanceId;
  const textGenModel = textGenerationModelSelection.model;
  const textGenModelOptions = textGenerationModelSelection.options;
  const textGenerationModelInstanceEntries = textGenerationTargets.entries;
  const hasTextGenerationProvider = textGenerationModelInstanceEntries.some(
    (entry) => entry.enabled && entry.isAvailable,
  );
  const textGenInstanceEntry = textGenerationModelInstanceEntries.find(
    (entry) => entry.instanceId === textGenInstanceId,
  );
  const textGenProvider: ProviderDriverKind =
    textGenInstanceEntry?.driverKind ?? DEFAULT_DRIVER_KIND;
  const textGenerationModelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    settings,
    textGenerationProviders,
    textGenInstanceId,
    textGenModel,
  );
  const isTextGenerationModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );
  const textGenerationModelDisabledReason = useScopedModelDisabledReason(
    settings,
    textGenerationModelInstanceEntries,
    true,
  );
  const mixedTextGenerationModel = useScopedSettingsMixed(["textGenerationModelSelection"]);
  const inherited = new Set<string>();
  for (const candidate of targets) {
    if (!candidate.projectId) continue;
    const parent = connectedEnvironments.find(
      (env) => env.environmentId === candidate.environmentId,
    )?.serverConfig?.settings;
    if (!parent) continue;
    // The machine's selected model may be disabled in this project.
    const id = candidate.projectId;
    const overridden = candidate.sources.textGenerationModelSelection === "project";
    const model = overridden
      ? resolveProjectSettings(
          {
            ...parent,
            projectSettingsOverrides: {
              ...parent.projectSettingsOverrides,
              [id]:
                clearProjectSettingsOverrides(parent, id, ["textGenerationModelSelection"]) ?? {},
            },
          },
          id,
        ).settings.textGenerationModelSelection.model
      : candidate.settings.textGenerationModelSelection.model;
    const values = { machine: candidate.label, model };
    inherited.add(
      overridden
        ? gt`Project override · Reset to ${{ machine: values.machine }} · ${{ model: values.model }}`
        : gt`Inherited from ${{ machine: values.machine }} · ${{ model: values.model }}`,
    );
  }

  return (
    <PreferenceSection
      id="text-generation"
      title={gt`Text generation`}
      icon={TextIcon}
      summary={gt`Model and instructions for conversation titles`}
      targetIds={["text-generation-model", "thread-title-instructions"]}
      defaultOpen
    >
      <SettingsRow
        serverScoped
        settingKeys={["textGenerationModelSelection"]}
        {...setting("text-generation-model")}
        status={
          inherited.size > 0
            ? [...inherited].map((entry) => (
                <span className="block" key={entry}>
                  {entry}
                </span>
              ))
            : gt`Machine`
        }
        description={gt`For conversation titles and other generated text. Source control has its own model. Text generators from Providers & models also appear here.`}
        resetAction={
          hasServerTargets && isTextGenerationModelDirty ? (
            <SettingResetButton
              ariaLabel={gt`Reset text generation model to default`}
              onClick={() =>
                updateSettings({
                  textGenerationModelSelection:
                    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
                })
              }
            />
          ) : null
        }
        control={
          !hasServerTargets ? (
            <span className="text-sm text-muted-foreground">
              {configPending ? (
                <T>Loading…</T>
              ) : (
                <T>Connect an environment to choose its text generation model.</T>
              )}
            </span>
          ) : !hasTextGenerationProvider ? (
            <span className="text-sm text-muted-foreground">
              <T>No text generation providers available.</T>
            </span>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={textGenInstanceId}
                model={textGenModel}
                lockedProvider={null}
                instanceEntries={textGenerationModelInstanceEntries}
                modelOptionsByInstance={textGenerationModelOptionsByInstance}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                {...(mixedTextGenerationModel ? { triggerLabel: gt`Mixed` } : {})}
                getModelDisabledReason={textGenerationModelDisabledReason}
                {...(environmentId
                  ? {
                      onOpenProviderSetup: (instanceId: ProviderInstanceId) => {
                        void navigate({
                          to: "/settings/providers",
                          search: { environmentId, instanceId },
                        });
                      },
                    }
                  : {})}
                onInstanceModelChange={(instanceId, model) => {
                  const reason = textGenerationModelDisabledReason(instanceId, model);
                  if (reason) {
                    toastManager.add({
                      type: "error",
                      title: gt`Text generation model not saved`,
                      description: reason,
                    });
                    return;
                  }
                  updateSettings({
                    textGenerationModelSelection: resolveAppModelSelectionState(
                      {
                        ...settings,
                        textGenerationModelSelection: pickModelSelection(
                          textGenerationModelSelection,
                          instanceId,
                          model,
                        ),
                      },
                      textGenerationProviders,
                      textGenerationTargets.entries,
                    ),
                  });
                }}
              />
              {textGenInstanceEntry ? (
                <TraitsPicker
                  provider={textGenProvider}
                  models={textGenInstanceEntry?.models ?? []}
                  model={textGenModel}
                  modelOptions={textGenModelOptions}
                  allowPromptInjectedEffort={false}
                  includePlanAgent={selectsPlanAgent(textGenModelOptions)}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onModelOptionsChange={(nextOptions) => {
                    updateSettings({
                      textGenerationModelSelection: resolveAppModelSelectionState(
                        {
                          ...settings,
                          textGenerationModelSelection: createModelSelection(
                            textGenInstanceId,
                            textGenModel,
                            nextOptions,
                          ),
                        },
                        textGenerationProviders,
                        textGenerationTargets.entries,
                      ),
                    });
                  }}
                />
              ) : null}
            </div>
          )
        }
      />
      <ThreadTitleInstructionsSettings />
    </PreferenceSection>
  );
}

const IDLE_COMPACTION_MODE_LABELS: Record<IdleCompactionMode, string | Msg> = {
  onReturn: msg("When you return"),
  beforeCacheExpires: msg("Before the cache expires (beta)"),
  off: msg({ context: "idle conversation compaction mode" })`Never`,
};

function CompactIdleThreadsRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { targets, scope } = useSettingsScope();
  const idleCompaction = scopedIdleCompaction(targets.length > 0 ? targets : [{ settings }]);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["idleCompaction", "compactIdleThreads"]}
      mixed={idleCompaction.mixed}
      {...setting("compact-idle-threads")}
      status={
        scope.kind === "project" || scope.kind === "checkout"
          ? gt`Inherited from the machine. Select all projects to change this setting.`
          : gt`Machine`
      }
      description={gt`When to compact an idle Claude conversation over 200,000 tokens: after you return, just before its prompt cache expires, or never. Each Claude provider can override this.`}
      resetAction={
        globalIdleCompaction(settings) !== globalIdleCompaction(DEFAULT_UNIFIED_SETTINGS) ? (
          <SettingResetButton
            ariaLabel={gt`Reset compact idle conversations to default`}
            onClick={() =>
              updateSettings({ idleCompaction: globalIdleCompaction(DEFAULT_UNIFIED_SETTINGS) })
            }
          />
        ) : null
      }
      control={
        <Select
          value={idleCompaction.mixed ? null : globalIdleCompaction(settings)}
          onValueChange={(value) => {
            const mode = IDLE_COMPACTION_MODES.find((candidate) => candidate.value === value);
            if (mode) updateSettings({ idleCompaction: mode.value });
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-full sm:w-56"
            aria-label={gt`Compact idle conversations`}
          >
            <SelectValue>
              {(value: string | null) =>
                value === null
                  ? gt`Mixed`
                  : IDLE_COMPACTION_MODES.some((mode) => mode.value === value)
                    ? messages(IDLE_COMPACTION_MODE_LABELS[value as IdleCompactionMode])
                    : undefined
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {IDLE_COMPACTION_MODES.map((mode) => (
              <SelectItem
                hideIndicator
                key={mode.value}
                value={mode.value}
                // A server from before modes has only the on/off switch, so it cannot store "Never".
                disabled={mode.value === "off" && !idleCompaction.neverAvailable}
              >
                {messages(IDLE_COMPACTION_MODE_LABELS[mode.value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
