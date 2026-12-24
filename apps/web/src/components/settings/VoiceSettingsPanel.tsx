import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { ReadAloudSettingsSection } from "./ReadAloudSettingsSection";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import {
  cancelEnvironmentSpeechModelDownload,
  downloadEnvironmentSpeechModel,
  installEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  linkEnvironmentSpeechModels,
  removeEnvironmentSpeechModel,
  selectEnvironmentSpeechModel,
  speechModelDownloadErrorDetail,
  unloadEnvironmentSpeechModel,
  updateEnvironmentSpeechAcceleration,
  updateEnvironmentSpeechModelUnloadTimeout,
} from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  CLOUD_SPEECH_LABELS,
  CloudSpeechProvider,
  DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL,
  DEFAULT_SPEECH_POST_PROCESSING_PROMPT,
  type EnvironmentId,
  type EnvironmentSpeechModel,
  type EnvironmentSpeechStatus,
  type ProjectId,
  type SpeechAcceleration,
  type SpeechBenchmarkTier,
  type SpeechCustomWords,
  type SpeechModelUnloadTimeout,
  type VoiceShortcutMode,
  sessionGrantsScope,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";
import {
  cloudSpeechLanguages,
  chooseSetupSpeechModel,
  recommendSpeechModels,
  speechModelDownloadPercent,
  type SpeechRecommendationRole,
} from "@t3tools/shared/speech";
import { Link } from "@tanstack/react-router";
import {
  DownloadIcon,
  LaptopIcon,
  MonitorIcon,
  MicOffIcon,
  MicIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, Fragment } from "react";
import { msg, T, useGT, useLocale, useMessages, Var, plural, part, type Msg } from "gt-react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { supportsAppleSpeechLocale, useAppleSpeechLocales } from "../../speech/appleSpeech";
import { textDirection } from "~/textDirection";
import {
  listAudioInputs,
  updateMicrophoneOrder,
  type BrowserMicrophone,
} from "../../speech/browserMicrophones";
import {
  microphoneOrder,
  preferredMicrophoneId,
  rememberMicrophones,
} from "../../speech/microphoneOrder";
import { preferredSpeechLanguages } from "../../speech/preferredSpeechLanguages";
import {
  chooseAudioDestination,
  chooseTranscriptCleanup,
  useCleanupGrant,
  useRawAudioChoice,
} from "../../speech/voiceConsent";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { useTextGenerationTargets } from "../../textGenerators";
import {
  type EnvironmentPresentation,
  useEnvironments,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "../../state/environments";
import {
  useEnvironmentScope,
  useEnvironmentSessionState,
  usePreparedConnection,
} from "../../state/session";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import {
  useEnvironmentSpeechInput,
  APPLE_SPEECH_LABEL,
  useVoiceTranscriptionDestination,
} from "../../speech/useEnvironmentSpeechInput";
import { ComposerSpeechControls } from "../chat/ComposerSpeechButton";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { SpeechProviderIcon as CloudSpeechLogo } from "./SpeechProviderIcon";
import { TraitsPicker } from "../chat/TraitsPicker";
import { VoiceInputSetup } from "../chat/VoiceInputSetup";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { MicrophoneOrderList } from "./MicrophoneOrderList";
import { MicrophoneTest } from "./MicrophoneTest";
import { CloudVoiceConfiguration, OpenRouterDictationModel } from "./CloudVoiceConfiguration";
import {
  ModelBenchmarks,
  orderSpeechLanguages,
  useSpeechModelSizeFormatter,
} from "./SpeechModelComparison";
import { SettingsGroup } from "./SettingsGroup";
import { SpeechLanguageSelect } from "./SpeechLanguageSelect";
import { firstSpeechModels, filterSpeechModels, type SpeechModelSort } from "./speechModelBrowser";
import {
  DICTIONARY_LIMIT,
  dictionaryAliasProblem,
  type DictionaryProblem,
  draftDictionaryTerms,
  dictionaryTermProblem,
  normalizeDictionaryTerm,
} from "./voiceDictionary";
import { AdvancedSettings, useAdvancedSettingsOpen } from "./AdvancedSettings";
import { ModelCatalogToolbar } from "./ModelCatalogToolbar";
import {
  scrollToSettingsTarget,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsInertControl,
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSection,
  useSettingsControlLock,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const OFF = "off";
const UNSET = "unset";
const DEVICE = "device";
const SHORTCUT_MODES: Record<VoiceShortcutMode, { label: string | Msg; hint: string }> = {
  auto: {
    label: msg({ context: "dictation shortcut mode" })`Auto`,
    hint: msg("Tap to toggle, hold to talk"),
  },
  hold: {
    label: msg({ context: "dictation shortcut mode: record while the key is held" })`Hold`,
    hint: msg("Record while held"),
  },
  toggle: {
    label: msg({ context: "dictation shortcut mode: tap to start and stop" })`Toggle`,
    hint: msg("Tap to start, tap to stop"),
  },
};
const UNLOAD_LABELS: Record<SpeechModelUnloadTimeout, string | Msg> = {
  never: msg({ context: "unload the speech model" })`Never`,
  immediately: msg("Immediately"),
  min_2: msg("After 2 minutes"),
  min_5: msg("After 5 minutes"),
  min_10: msg("After 10 minutes"),
  min_15: msg("After 15 minutes"),
  hour_1: msg("After 1 hour"),
};
type ModelCardProps = {
  readonly model: EnvironmentSpeechModel;
  readonly comparisonLanguages: readonly string[];
  readonly recommendation: SpeechRecommendationRole | undefined;
  readonly benchmarkTier: SpeechBenchmarkTier | undefined;
  readonly busy: boolean;
  readonly canCancel: boolean;
  readonly onDownload: () => void;
  readonly onSelect: () => void;
  readonly onCancel: () => void;
  readonly onDelete: () => void;
  readonly testControls?: ReactNode;
  /** Keeps the controls under the text, so a live test never squeezes the model's details. */
  readonly stacked?: boolean;
  readonly children?: ReactNode;
};

/** A word or two with what they mean, shown on hover or focus. */
function Explained(props: { children: string; explanation: string }) {
  return (
    <SharedTooltipTrigger
      render={<button type="button" className="mh-set-voice-explained" />}
      label={props.explanation}
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

function ModelCard(props: ModelCardProps) {
  const formatSize = useSpeechModelSizeFormatter();
  const gt = useGT();
  const locale = useLocale();
  const { model } = props;
  const downloading = model.state === "downloading" || model.state === "verifying";
  const removeLabel = model.linkedFrom
    ? gt`Stop using your ${{ name: model.name }} file; the file stays on disk`
    : gt`Delete ${{ name: model.name }}`;
  const percent = speechModelDownloadPercent(model.downloaded ?? 0, model.size);
  return (
    <div className="mh-set-voice-model" data-stacked={props.stacked ? "" : undefined}>
      <div className="mh-set-voice-model-body">
        <div className="mh-set-voice-model-title">
          <h3>{model.name}</h3>
          {props.recommendation === "recommended" ? (
            <Explained
              explanation={gt`Balanced accuracy and speed for your selected languages on Handy’s reference benchmarks.`}
            >
              {gt`Recommended`}
            </Explained>
          ) : props.recommendation === "faster" ? (
            <Explained
              explanation={gt`Quicker than Recommended on this reference tier, with useful accuracy.`}
            >
              {gt({ context: "speech model, quicker than Recommended" })`Faster`}
            </Explained>
          ) : props.recommendation ? (
            <Explained
              explanation={gt`Higher accuracy with a longer reference processing budget for your selected languages.`}
            >
              {gt`More accurate`}
            </Explained>
          ) : null}
        </div>
        {model.description ? <p>{model.description}</p> : null}
        {model.linkedFrom ? (
          <p className="break-all">
            <T>
              Using your file at <Var>{model.linkedFrom}</Var>
            </T>
          </p>
        ) : null}
        <ModelBenchmarks
          model={model}
          languages={props.comparisonLanguages}
          tier={props.benchmarkTier}
          facts={[
            ...(model.languages.length > 1
              ? [
                  gt`${plural(
                    { count: model.languages.length },
                    {
                      one: part`${{ count: model.languages.length }} language`,
                      other: part`${{ count: model.languages.length }} languages`,
                    },
                  )}`,
                ]
              : model.benchmark
                ? []
                : [speechLanguageLabel(model.languages[0] ?? "", locale)]),
            formatSize(model.size),
          ]}
        >
          {model.supportsStreaming ? (
            <Explained explanation={gt`This model can transcribe speech while you record.`}>
              {gt({ context: "speech model capability" })`Streaming`}
            </Explained>
          ) : null}
          {model.supportsTranslation ? (
            <Explained
              explanation={gt`Can write English text from speech in another language. Turn on Translate to English to use it.`}
            >
              {gt`Translates to English`}
            </Explained>
          ) : null}
        </ModelBenchmarks>
        {downloading ? (
          <div className="mh-set-voice-progress">
            <div
              role="progressbar"
              aria-label={gt`${{ name: model.name }} download progress`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <span style={{ width: `${percent}%` }} />
            </div>
            <p>
              {model.state === "verifying"
                ? gt`Downloaded. Checking the file.`
                : model.downloaded === undefined
                  ? gt`Starting the download`
                  : gt`${{ percent }}% downloaded, ${{ done: formatSize(model.downloaded) }} of ${{ size: formatSize(model.size) }}`}
            </p>
          </div>
        ) : null}
        {props.children}
      </div>
      <div className="mh-set-voice-model-end">
        {props.testControls}
        {downloading ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={gt`Cancel ${{ name: model.name }} download`}
            disabled={!props.canCancel}
            onClick={props.onCancel}
          >
            <T>Cancel</T>
          </Button>
        ) : model.state === "downloadable" ? (
          <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onDownload}>
            <DownloadIcon />
            <T>Download</T>
          </Button>
        ) : model.active ? (
          <span className="mh-set-voice-used">{gt({ context: "speech model" })`In use`}</span>
        ) : (
          <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onSelect}>
            <T>Use model</T>
          </Button>
        )}
        {model.state === "installed" ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                disabled={props.busy}
                aria-label={removeLabel}
                onClick={props.onDelete}
              />
            }
            label={removeLabel}
          >
            {model.linkedFrom ? <UnplugIcon /> : <Trash2Icon />}
          </SharedTooltipTrigger>
        ) : null}
      </div>
    </div>
  );
}

const FEW_WORDS = 12;

function DictionaryEditor(props: {
  readonly label: string;
  readonly words: SpeechCustomWords;
  readonly disabled?: boolean;
  readonly onChange: (words: SpeechCustomWords) => void;
}) {
  const gt = useGT();
  const { words, label, disabled = false, onChange } = props;
  const problemId = useId();
  const [termDraft, setTermDraft] = useState("");
  const termInputRef = useRef<HTMLTextAreaElement>(null);
  const [reported, setReported] = useState(false);
  const [aliasTerm, setAliasTerm] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const draftProblem = dictionaryTermProblem(words, termDraft);
  const problem = reported ? draftProblem : null;
  const addTerm = () => {
    if (disabled || !termDraft.trim()) return;
    if (draftProblem) {
      setReported(true);
      return;
    }
    const terms = draftDictionaryTerms(words, termDraft);
    onChange([...words, ...terms.map((term) => ({ term, aliases: [] }))]);
    setTermDraft("");
    // New words join at the end, where the short list would leave them out.
    if (words.length + terms.length > FEW_WORDS) setAll(true);
    termInputRef.current?.focus();
  };
  return (
    <div className="mh-set-voice-words">
      <div className="mh-set-voice-add">
        {/* One line while empty, so a wrapped placeholder never makes the field taller than Add. */}
        <div className="min-w-0 flex-1 [&_textarea]:placeholder-shown:whitespace-nowrap">
          <Textarea
            ref={termInputRef}
            value={termDraft}
            rows={1}
            maxLength={5_100}
            disabled={disabled}
            placeholder={gt`Add words, separated by commas`}
            aria-label={gt`Add a word or phrase to the ${{ label }}`}
            aria-invalid={problem !== null || undefined}
            aria-describedby={problem ? problemId : undefined}
            onBlur={() => setReported(termDraft.trim() !== "")}
            onChange={(event) => {
              setTermDraft(event.target.value);
              setReported(false);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key !== "Enter" || event.shiftKey) return;
              event.preventDefault();
              addTerm();
            }}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !termDraft.trim()}
          onClick={addTerm}
        >
          <PlusIcon />
          <T>Add</T>
        </Button>
      </div>
      {problem ? (
        <p id={problemId} role="alert" className="mh-set-voice-error">
          <DictionaryProblemText problem={problem} />
        </p>
      ) : null}
      {words.length > 0 ? (
        <ul aria-label={gt`${{ label }} entries`}>
          {(all ? words : words.slice(0, FEW_WORDS)).map(({ term, aliases }) => (
            <li key={term}>
              <span>
                <b>
                  <bdi dir={textDirection(term)}>{term}</bdi>
                </b>
                {aliases.length > 0 ? (
                  <span className="mh-set-quiet">
                    <T>
                      instead of{" "}
                      <Var>
                        {aliases.map((alias, index) => (
                          <Fragment key={alias}>
                            {index > 0 ? ", " : null}
                            <bdi dir={textDirection(alias)}>{alias}</bdi>
                          </Fragment>
                        ))}
                      </Var>
                    </T>
                  </span>
                ) : null}
              </span>
              {aliasTerm === term ? null : (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={disabled || aliases.length >= 8}
                  aria-label={gt`Add an alias for ${{ term }}`}
                  onClick={() => setAliasTerm(term)}
                >
                  <T>Alias</T>
                </Button>
              )}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                disabled={disabled}
                aria-label={gt`Remove ${{ term }}`}
                onClick={() => onChange(words.filter((entry) => entry.term !== term))}
              >
                <XIcon />
              </Button>
              {aliasTerm === term ? (
                <AliasField
                  term={term}
                  words={words}
                  close={() => setAliasTerm(null)}
                  onAdd={(alias) =>
                    onChange(
                      words.map((entry) =>
                        entry.term === term && entry.aliases.length < 8
                          ? { term, aliases: [...entry.aliases, alias] }
                          : entry,
                      ),
                    )
                  }
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {words.length > FEW_WORDS ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            aria-expanded={all}
            onClick={() => setAll((value) => !value)}
          >
            {all ? gt`Show fewer` : gt`Show all ${{ count: words.length }}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function DictionaryProblemText({ problem }: { problem: DictionaryProblem }) {
  const gt = useGT();
  switch (problem.kind) {
    case "too-long":
      return gt`“${{ term: `${problem.term.slice(0, 24)}…` }}” is too long. Use at most 50 characters.`;
    case "already-here":
      return gt`“${{ term: problem.term }}” is already in this dictionary.`;
    case "full":
      return gt`A dictionary holds ${{ limit: DICTIONARY_LIMIT }} entries and this one has ${{ count: problem.count }}. Remove some, then add.`;
  }
}

/** What dictation hears in place of a term. */
function AliasField(props: {
  readonly term: string;
  readonly words: SpeechCustomWords;
  readonly onAdd: (alias: string) => void;
  readonly close: () => void;
}) {
  const gt = useGT();
  const problemId = useId();
  const [draft, setDraft] = useState("");
  const [reported, setReported] = useState(false);
  const draftProblem = dictionaryAliasProblem(props.words, draft);
  const problem = reported ? draftProblem : null;
  const add = () => {
    const alias = normalizeDictionaryTerm(draft);
    if (!alias) return;
    if (draftProblem) {
      setReported(true);
      return;
    }
    props.onAdd(alias);
    props.close();
  };
  return (
    <div className="mh-set-voice-alias">
      <div className="mh-set-voice-add">
        <div className="min-w-0 flex-1">
          <Input
            autoFocus
            dir="auto"
            size="sm"
            value={draft}
            maxLength={50}
            aria-label={gt`Alias for ${{ term: props.term }}`}
            placeholder={gt`What dictation writes instead`}
            aria-invalid={problem !== null || undefined}
            aria-describedby={problem ? problemId : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setReported(false);
            }}
            onBlur={() => {
              if (draft.trim()) setReported(true);
              else props.close();
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") {
                event.stopPropagation();
                // Closing unmounts the focused field, and a control the dialog focuses instead could
                // swallow the next Esc through its tooltip; the surface keeps Esc closing Settings.
                event.currentTarget.closest<HTMLElement>("[data-app-modal]")?.focus();
                props.close();
              }
              if (event.key !== "Enter") return;
              event.preventDefault();
              add();
            }}
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!draft.trim()}
          aria-label={gt`Save the alias for ${{ term: props.term }}`}
          onClick={add}
        >
          {gt({ context: "verb" })`Save`}
        </Button>
        <Button type="button" size="sm" variant="ghost-muted" onClick={props.close}>
          <T>Cancel</T>
        </Button>
      </div>
      {problem ? (
        <p id={problemId} role="alert" className="mh-set-voice-error">
          <DictionaryProblemText problem={problem} />
        </p>
      ) : null}
    </div>
  );
}

/** Device-saved editor content, locked with the reason its row shows while a project is selected. */
function DeviceEditorLock({ children }: { children: ReactNode }) {
  const { reason } = useSettingsControlLock({ devicePreference: true });
  if (reason === undefined) return children;
  return (
    <SettingsInertControl reason={reason} className="block w-full">
      {children}
    </SettingsInertControl>
  );
}

/** Vocabulary stored on the environment with the project, read by everyone who dictates there. */
function ProjectDictionaryRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const scope = useOptionalSettingsScope();
  const words = useScopedSettings((settings) => settings.speechProjectCustomWords);
  const updateScopedSettings = useUpdateScopedSettings();
  if (scope === null) return null;
  const isProjectScope = scope.scope.kind === "project" || scope.scope.kind === "checkout";
  return (
    <SettingsRow
      serverScoped
      settingKeys={["speechProjectCustomWords"]}
      {...setting("speech-project-dictionary")}
      title={isProjectScope ? gt`Project dictionary` : gt`Shared dictionary`}
      description={
        isProjectScope
          ? gt`Used by everyone who dictates in ${{ label: scope.scope.label }}.`
          : gt`Used by everyone who dictates on this environment.`
      }
    >
      <DictionaryEditor
        label={isProjectScope ? gt`project dictionary` : gt`shared dictionary`}
        words={words}
        disabled={scope.connectedEnvironments.length === 0}
        onChange={(next) => updateScopedSettings({ speechProjectCustomWords: next })}
      />
    </SettingsRow>
  );
}

/** Cleanup runs on the draft's environment, so its model is an environment setting there. */
function CleanupModelRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const { environment, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const providers =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const targets = useTextGenerationTargets({
    environmentId: environment?.environmentId ?? null,
    settings,
    providers: providers.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: null,
    selections: [
      settings.speechPostProcessingModelSelection,
      settings.textGenerationModelSelection,
    ],
  });
  const textGenerationProviders = targets.providers;
  const instanceEntries = targets.entries;
  const hasProvider = instanceEntries.some((entry) => entry.enabled && entry.isAvailable);
  const dedicated = settings.speechPostProcessingModelSelection !== null;
  const selection = resolveAppModelSelectionState(
    {
      ...settings,
      textGenerationModelSelection: resolveSpeechPostProcessingModelSelection(
        settings,
        textGenerationProviders,
      ),
    },
    textGenerationProviders,
  );
  const modelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    settings,
    textGenerationProviders,
    selection.instanceId,
    selection.model,
  );
  const instanceEntry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
  const modelDisabledReason = useScopedModelDisabledReason(settings, instanceEntries, true);
  const setModel = (next: ReturnType<typeof createModelSelection>) => {
    const reason = modelDisabledReason(next.instanceId, next.model);
    if (reason) {
      toastManager.add({
        type: "error",
        title: gt`Cleanup model not saved`,
        description: reason,
      });
      return;
    }
    updateSettings({ speechPostProcessingModelSelection: next });
  };
  return (
    <SettingsRow
      serverScoped
      settingKeys={["speechPostProcessingModelSelection"]}
      {...setting("speech-post-processing-model")}
      title={gt`Cleanup model`}
      description={gt`A model only for this, such as a cheaper or faster one. Off uses the environment’s text generation model.`}
      control={
        connectedEnvironments.length === 0 ? (
          <span className="mh-set-quiet">
            <T>Connect an environment first.</T>
          </span>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
            {dedicated && (!hasProvider || !instanceEntry) ? (
              <span className="mh-set-quiet">
                <T>No text generation providers available.</T>
              </span>
            ) : null}
            {dedicated && hasProvider && instanceEntry ? (
              <>
                <ProviderModelPicker
                  environmentId={environment?.environmentId ?? null}
                  activeInstanceId={selection.instanceId}
                  model={selection.model}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  getModelDisabledReason={modelDisabledReason}
                  onInstanceModelChange={(instanceId, model) =>
                    setModel(pickModelSelection(selection, instanceId, model))
                  }
                />
                <TraitsPicker
                  provider={instanceEntry.driverKind}
                  models={instanceEntry.models}
                  model={selection.model}
                  modelOptions={selection.options ?? []}
                  allowPromptInjectedEffort={false}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onModelOptionsChange={(options) =>
                    setModel(createModelSelection(selection.instanceId, selection.model, options))
                  }
                />
              </>
            ) : null}
            <Switch
              checked={dedicated}
              disabled={!dedicated && !hasProvider}
              onCheckedChange={(checked) =>
                updateSettings({
                  speechPostProcessingModelSelection: checked
                    ? createModelSelection(
                        settings.textGenerationModelSelection.instanceId,
                        settings.textGenerationModelSelection.model,
                        settings.textGenerationModelSelection.options,
                      )
                    : null,
                })
              }
              aria-label={gt`Use a separate cleanup model`}
            />
          </div>
        )
      }
    />
  );
}

function useVoiceModels(prepared: PreparedConnection | null) {
  const m = useMessages();
  const gt = useGT();
  const canManage = useEnvironmentScope(prepared?.environmentId ?? null, AuthSettingsWriteScope);
  const [models, setModels] = useState<readonly EnvironmentSpeechModel[]>([]);
  const [status, setStatus] = useState<EnvironmentSpeechStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requestedDownload, setRequestedDownload] = useState<string | null>(null);
  const [actionConnection, setActionConnection] = useState(prepared);
  if (actionConnection !== prepared) {
    setActionConnection(prepared);
    setBusy(false);
    setRequestedDownload(null);
    setModels([]);
    setStatus(null);
    setFailed(false);
  }
  const epoch = useRef(0);
  const refreshRevision = useRef(0);
  const refresh = useStableCallback(
    async (connection: PreparedConnection, mode: "foreground" | "progress") => {
      const current = epoch.current;
      const revision = ++refreshRevision.current;
      try {
        const [nextStatus, nextModels] = await Promise.all([
          runEnvironmentSpeech(getEnvironmentSpeechStatus(connection)),
          runEnvironmentSpeech(getEnvironmentSpeechModels(connection, mode === "foreground")),
        ]);
        if (current !== epoch.current || revision !== refreshRevision.current) return;
        setFailed(false);
        setStatus(nextStatus);
        setModels((previous) => {
          if (mode === "foreground") return nextModels.models;
          const benchmarks = new Map(previous.map((model) => [model.id, model.benchmark]));
          return nextModels.models.map((model) => {
            const benchmark = benchmarks.get(model.id);
            return benchmark ? { ...model, benchmark } : model;
          });
        });
      } catch (error) {
        if (mode === "progress") return;
        if (current !== epoch.current || revision !== refreshRevision.current) return;
        setFailed(true);
        toastManager.add({
          type: "error",
          title: gt`Could not load transcription models`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, m) ?? error.message)
              : String(error),
        });
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the environment's model catalog when its connection becomes available
  useEffect(() => {
    epoch.current += 1;
    if (prepared) void refresh(prepared, "foreground");
    return () => {
      epoch.current += 1;
    };
  }, [prepared, refresh]);
  const downloading =
    requestedDownload !== null ||
    models.some((model) => model.state === "downloading" || model.state === "verifying");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls progress while a local request or the environment reports an active download
  useEffect(() => {
    if (!prepared || !downloading) return;
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      await refresh(prepared, "progress");
      if (!cancelled) timer = window.setTimeout(() => void poll(), 1_000);
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [downloading, prepared, refresh]);

  const run = async (label: string, work: () => Promise<unknown>, downloadId?: string) => {
    if (!prepared || !canManage) return false;
    const current = epoch.current;
    let worked = true;
    if (downloadId) setRequestedDownload(downloadId);
    else setBusy(true);
    try {
      await work();
    } catch (error) {
      worked = false;
      if (current === epoch.current)
        toastManager.add({
          type: "error",
          title: label,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, m) ?? error.message)
              : String(error),
          ...(speechModelDownloadErrorDetail(error) !== undefined
            ? { data: { fullDescription: true } }
            : {}),
        });
    }
    if (current === epoch.current) {
      if (downloadId) setRequestedDownload(null);
      else setBusy(false);
      await refresh(prepared, "foreground");
    }
    return worked;
  };
  return {
    models,
    status,
    failed: failed && status === null,
    loading: prepared !== null && status === null && !failed,
    retry: () => {
      if (!prepared) return;
      setFailed(false);
      void refresh(prepared, "foreground");
    },
    run,
    canManage,
    controlsDisabled: busy || downloading || !canManage,
    canCancel: canManage && !busy,
    requestedDownload,
  };
}

type VoiceModels = ReturnType<typeof useVoiceModels>;

function SpeechModelMemoryRow({
  prepared,
  catalog: { controlsDisabled, run },
}: {
  prepared: PreparedConnection;
  catalog: VoiceModels;
}) {
  const gt = useGT();
  const [loadState, setLoadState] = useState<
    Extract<EnvironmentSpeechStatus, { supported: true }>["modelLoadState"] | null
  >();
  const advancedOpen = useAdvancedSettingsOpen();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- model memory changes on the environment while Advanced is open
  useEffect(() => {
    if (controlsDisabled || !advancedOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    const poll = async () => {
      const next = await runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared), {
        signal,
      }).catch(() => null);
      if (signal.aborted) return;
      setLoadState(next?.supported ? (next.modelLoadState ?? null) : null);
      timer = window.setTimeout(() => void poll(), 1_000);
    };
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [advancedOpen, controlsDisabled, prepared]);

  const description =
    loadState === "busy"
      ? gt`The speech engine is busy.`
      : loadState === "unloaded"
        ? gt`No speech model is loaded.`
        : loadState === null
          ? gt`Model memory status is unavailable.`
          : gt`The model reloads the next time you transcribe.`;
  return (
    <SettingsRow
      title={gt`Model memory`}
      description={<span aria-live="polite">{description}</span>}
      control={
        <Button
          variant="outline"
          size="sm"
          disabled={controlsDisabled || loadState !== "loaded"}
          onClick={() => {
            setLoadState(undefined);
            void run(gt`Could not unload the model`, () =>
              runEnvironmentSpeech(unloadEnvironmentSpeechModel(prepared)),
            );
          }}
        >
          <T>Unload now</T>
        </Button>
      }
    />
  );
}

/** Rows about how one environment runs its model. Shown once it says it can. */
function EngineRows({ prepared, catalog }: { prepared: PreparedConnection; catalog: VoiceModels }) {
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useClientSettings();
  const { run, controlsDisabled, status } = catalog;
  if (!status?.supported) return null;
  const supported = status;
  return (
    <>
      <SettingsRow
        {...setting("speech-streaming")}
        title={gt`Streaming transcription`}
        devicePreference
        description={
          supported.supportsStreaming
            ? gt`Transcribe while recording. Either way, the draft updates after you stop. Turn off to transcribe after stopping, which may help when transcription falls behind.`
            : gt`This model doesn’t support native streaming.`
        }
        control={
          <Switch
            aria-label={gt`Streaming transcription`}
            disabled={!supported.supportsStreaming}
            checked={settings.speechStreaming}
            onCheckedChange={(checked) => void updateClientSettings({ speechStreaming: checked })}
          />
        }
      />
      <SettingsRow
        {...setting("speech-hardware")}
        title={gt`Hardware`}
        description={gt`What the model runs on. Auto uses the environment’s GPU when it has one.`}
        control={
          <Select
            value={supported.acceleration}
            disabled={controlsDisabled}
            onValueChange={(value) => {
              if (value)
                void run(gt`Could not change transcription hardware`, () =>
                  runEnvironmentSpeech(
                    updateEnvironmentSpeechAcceleration(prepared, value as SpeechAcceleration),
                  ),
                );
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Transcription hardware`} className="max-w-72">
              <SelectValue>
                {supported.acceleration === "auto"
                  ? gt`Auto`
                  : supported.acceleration === "cpu"
                    ? gt`CPU`
                    : (supported.gpuDevices.find(
                        (device) => `gpu:${device.id}` === supported.acceleration,
                      )?.name ?? gt`Selected GPU`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="auto">
                <T>Auto</T>
              </SelectItem>
              <SelectItem value="cpu">
                <T>CPU</T>
              </SelectItem>
              {supported.gpuDevices.map((device) => (
                <SelectItem key={device.id} value={`gpu:${device.id}`}>
                  {device.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`Unload model`}
        description={gt`Release the model’s memory on the environment after it sits idle.`}
        control={
          <Select
            value={supported.modelUnloadTimeout}
            disabled={controlsDisabled}
            onValueChange={(value) => {
              if (value)
                void run(gt`Could not change when the model unloads`, () =>
                  runEnvironmentSpeech(
                    updateEnvironmentSpeechModelUnloadTimeout(
                      prepared,
                      value as SpeechModelUnloadTimeout,
                    ),
                  ),
                );
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Unload model`} className="max-w-72">
              <SelectValue>{messages(UNLOAD_LABELS[supported.modelUnloadTimeout])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(Object.keys(UNLOAD_LABELS) as SpeechModelUnloadTimeout[]).map((timeout) => (
                <SelectItem key={timeout} value={timeout}>
                  {messages(UNLOAD_LABELS[timeout])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {supported.modelLoadState !== undefined && (
        <SpeechModelMemoryRow prepared={prepared} catalog={catalog} />
      )}
    </>
  );
}

function SpeechModelBrowser(props: {
  prepared: PreparedConnection;
  catalog: VoiceModels;
  testEnvironmentId: EnvironmentId;
  projectId: ProjectId | null;
  projectName: string | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const {
    prepared,
    catalog: {
      status,
      models,
      failed,
      retry,
      run,
      canManage,
      controlsDisabled,
      canCancel,
      requestedDownload,
    },
  } = props;
  const linkProblemId = useId();
  const linkFieldId = useId();
  const [linkFailed, setLinkFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SpeechModelSort>("recommended");
  const [downloadedOnly, setDownloadedOnly] = useState(false);
  const [existingPath, setExistingPath] = useState("");
  const canReadFiles = useEnvironmentScope(prepared.environmentId, AuthFilesystemReadScope);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [preferred] = useState(preferredSpeechLanguages);
  const supportedLanguages = [...new Set(models.flatMap((model) => model.languages))];
  const defaultLanguage = preferred.find((code) => supportedLanguages.includes(code));
  const selectedLanguages = selection ?? (defaultLanguage ? [defaultLanguage] : []);
  const languages = orderSpeechLanguages(supportedLanguages, preferred, locale);
  const accuracyLanguage = selectedLanguages[0] ?? "en";
  const sortLabels: Record<SpeechModelSort, string> = {
    recommended: gt`Recommended`,
    size: gt`Smallest`,
    accuracy: gt`Most accurate`,
    speed: gt`Fastest`,
  };
  const benchmarkTier = status?.supported ? status.benchmarkTier : undefined;
  const recommendations = recommendSpeechModels(models, selectedLanguages, benchmarkTier);
  const sortedModels = filterSpeechModels(
    models,
    {
      search,
      locale,
      languages: selectedLanguages,
      downloadedOnly,
      sort,
      accuracyLanguage,
      benchmarkTier,
    },
    recommendations,
  );
  const activeModel = models.find((model) => model.active);
  const shownModels = showAll ? sortedModels : firstSpeechModels(sortedModels);
  const renderedModels =
    activeModel && !shownModels.includes(activeModel) ? [activeModel, ...shownModels] : shownModels;

  if (!status)
    return failed ? (
      <div className="mh-set-empty">
        <b>{gt`The models on ${{ environment: prepared.label }} could not be read.`}</b>
        <p>
          <T>Check that it is running and connected, then try again.</T>
        </p>
        <Button size="sm" variant="outline" onClick={retry}>
          <T>Retry</T>
        </Button>
      </div>
    ) : (
      <p role="status" className="mh-set-empty">
        {gt`Reading the models on ${{ environment: prepared.label }}`}
      </p>
    );
  if (!status.supported)
    return (
      <p className="mh-set-empty">
        {gt`This environment can’t transcribe audio: ${{ reason: status.reason }}.`}
      </p>
    );
  return (
    <>
      {canManage ? null : (
        <p className="mh-set-hint">
          {gt`This connection lacks permission to change models on ${{ environment: prepared.label }}.`}
        </p>
      )}
      <ModelCatalogToolbar
        searchLabel={gt`Search transcription models`}
        search={search}
        onSearch={setSearch}
        languages={languages}
        selectedLanguages={selectedLanguages}
        onSelectLanguages={setSelection}
        sort={sort}
        sortLabels={sortLabels}
        sortMenuLabel={(value) =>
          value === "accuracy"
            ? gt`Most accurate in ${{ language: speechLanguageLabel(accuracyLanguage, locale) }}`
            : sortLabels[value]
        }
        onSort={setSort}
        downloadedOnly={downloadedOnly}
        onDownloadedOnly={setDownloadedOnly}
      />
      <div className="mh-set-voice-models" role="region" aria-label={gt`Transcription models`}>
        {sortedModels.length === 0 && (
          <p className="mh-set-empty">
            <T>No models match.</T>
          </p>
        )}
        {renderedModels.map((model) => {
          const card: ModelCardProps = {
            model:
              model.id === requestedDownload && model.state === "downloadable"
                ? { ...model, state: "downloading" }
                : model,
            busy: controlsDisabled,
            canCancel,
            comparisonLanguages: selectedLanguages,
            recommendation: recommendations.get(model.id),
            benchmarkTier: status.benchmarkTier,
            onDownload: () =>
              void run(
                gt`Could not download the model`,
                () => runEnvironmentSpeech(downloadEnvironmentSpeechModel(prepared, model.id)),
                model.id,
              ),
            onSelect: () =>
              void run(gt`Could not select the model`, () =>
                runEnvironmentSpeech(selectEnvironmentSpeechModel(prepared, model.id)),
              ),
            onCancel: () =>
              void run(gt`Could not cancel the download`, () =>
                runEnvironmentSpeech(cancelEnvironmentSpeechModelDownload(prepared, model.id)),
              ),
            onDelete: () =>
              void run(gt`Could not delete the model`, () =>
                runEnvironmentSpeech(removeEnvironmentSpeechModel(prepared, model.id)),
              ),
          };
          return model.active ? (
            <TranscriptionTest
              key={model.id}
              card={card}
              hidden={!shownModels.includes(model)}
              environmentId={props.testEnvironmentId}
              projectId={props.projectId}
              projectName={props.projectName}
            />
          ) : (
            <ModelCard key={model.id} {...card} />
          );
        })}
      </div>
      {sortedModels.length > shownModels.length || showAll ? (
        <div className="mh-set-voice-rest">
          <Button
            size="sm"
            variant="ghost-muted"
            aria-expanded={showAll}
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll
              ? gt`Show fewer models`
              : gt`Show all ${{ count: sortedModels.length }} models`}
          </Button>
        </div>
      ) : null}
      {status.supportsModelLinking && canReadFiles ? (
        <form
          className="mh-set-voice-field"
          onSubmit={(event) => {
            event.preventDefault();
            void run(gt`Could not use a model from that path`, async () => {
              await runEnvironmentSpeech(linkEnvironmentSpeechModels(prepared, existingPath));
              setExistingPath("");
            }).then((worked) => setLinkFailed(!worked));
          }}
        >
          <Label htmlFor={linkFieldId}>
            <T>Use a model you already have</T>
          </Label>
          <div className="mh-set-voice-add">
            <div className="min-w-0 flex-1">
              <Input
                id={linkFieldId}
                placeholder={gt`File or folder path`}
                dir="ltr"
                value={existingPath}
                aria-invalid={linkFailed || undefined}
                aria-describedby={linkProblemId}
                onChange={(e) => {
                  setExistingPath(e.target.value);
                  setLinkFailed(false);
                }}
              />
            </div>
            <Button
              type="submit"
              variant="outline"
              disabled={controlsDisabled || !existingPath.trim()}
            >
              <T>Use existing</T>
            </Button>
          </div>
          <p
            id={linkProblemId}
            role={linkFailed ? "alert" : undefined}
            className={linkFailed ? "mh-set-voice-error" : "mh-set-voice-note"}
          >
            {linkFailed
              ? gt`No model was added. Check the path and that it is on ${{ environment: prepared.label }}.`
              : gt`A path on ${{ environment: prepared.label }}. The file stays where it is.`}
          </p>
        </form>
      ) : null}
    </>
  );
}

function TranscriptionTest(props: {
  readonly card: ModelCardProps;
  readonly hidden: boolean;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projectName: string | null;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const [transcript, setTranscript] = useState<string | null>(null);
  const draft = transcript ?? "";
  const [showTranscript, setShowTranscript] = useState(false);
  const draftRef = useRef(draft);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed draft to the asynchronous transcription controller
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const speech = useEnvironmentSpeechInput({
    environmentId: props.environmentId,
    projectId: props.projectId,
    projectName: props.projectName,
    ownerKey: JSON.stringify([props.environmentId, props.projectId]),
    cleanup: false,
    readDraft: () => ({
      text: draftRef.current,
      selection: { start: draftRef.current.length, end: draftRef.current.length },
    }),
    commitDraft: (text) => setTranscript(text),
  });
  return (
    <SettingsSearchTarget {...setting("transcription-test")} hidden={props.hidden}>
      <ModelCard
        {...props.card}
        stacked={showTranscript}
        testControls={
          <div className="mh-set-voice-model-test">
            {speech.state.phase === "idle" ? null : (
              <ComposerSpeechControls
                state={speech.state}
                onStart={() => void speech.start()}
                onStop={() => void speech.stop()}
                onCancel={() => speech.cancel()}
                onSkipPostProcessing={() => speech.skipPostProcessing()}
              />
            )}
            {speech.available ? (
              speech.state.phase === "idle" ? (
                <Button
                  size="sm"
                  variant="outline"
                  onPointerEnter={speech.prewarm}
                  onFocus={speech.prewarm}
                  onClick={() => {
                    setShowTranscript(true);
                    void speech.start();
                  }}
                >
                  <MicIcon />
                  <T>Test model</T>
                </Button>
              ) : null
            ) : (
              <span className="mh-set-quiet">
                {speech.status?.supported === false
                  ? speech.status.reason
                  : gt`Waiting for the environment to connect`}
              </span>
            )}
          </div>
        }
      >
        {showTranscript ? (
          <div className="mh-set-voice-heard">
            <div>
              {speech.preview || transcript !== null ? null : (
                <p className="mh-set-quiet">
                  <T>
                    Say a sentence. Cleanup is skipped, so you see exactly what the model heard.
                  </T>
                </p>
              )}
              {speech.preview || transcript !== null ? (
                <p
                  role="status"
                  aria-label={gt`Test transcript`}
                  className="select-text whitespace-pre-wrap break-words"
                >
                  {speech.preview ? (
                    <>
                      {speech.preview.committed}
                      <span className="mh-set-quiet">{speech.preview.tentative}</span>
                    </>
                  ) : (
                    transcript || gt`No speech recognized. Try again.`
                  )}
                </p>
              ) : null}
            </div>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Close model test`}
              onClick={() => {
                speech.cancel();
                setShowTranscript(false);
              }}
            >
              <XIcon />
            </Button>
          </div>
        ) : null}
      </ModelCard>
      <VoiceInputSetup
        environmentId={speech.transcriptionEnvironmentId}
        open={speech.setup.open}
        step={speech.setup.step}
        status={speech.status}
        model={speech.setup.model}
        language={speech.setup.language}
        downloading={speech.setup.downloading}
        error={speech.setup.error}
        onOpenChange={speech.setup.setOpen}
        onRetryCatalog={speech.setup.retryCatalog}
        onDownload={() => void speech.setup.download()}
        onCancelDownload={() => void speech.setup.cancelDownload()}
        onStartRecording={() => void speech.setup.startRecording()}
      />
    </SettingsSearchTarget>
  );
}

/** The chosen environment's model and the way to the list. The list itself tells loading and errors. */
function EnvironmentModelRow(props: {
  environment: EnvironmentPresentation | undefined;
  prepared: PreparedConnection | null;
  /** The dictation language setting, which picks the model offered before any is chosen. */
  language: string;
  catalog: VoiceModels;
}) {
  const setting = useSearchableSetting();
  const formatSize = useSpeechModelSizeFormatter();
  const gt = useGT();
  const [preferred] = useState(preferredSpeechLanguages);
  const { environment, prepared, catalog } = props;
  const { status } = catalog;
  const session = useEnvironmentSessionState(environment?.environmentId ?? null);
  const toModels = (label: string) => (
    <Button
      size="sm"
      variant="outline"
      onClick={() => scrollToSettingsTarget(setting("speech-models").id)}
    >
      {label}
    </Button>
  );
  if (!prepared) {
    const connected = environment?.connection.phase === "connected";
    const denied =
      environment?.serverConfig != null &&
      session.data !== null &&
      !sessionGrantsScope(session.data, AuthOrchestrationOperateScope);
    return (
      <SettingsRow
        title={gt`Model`}
        description={
          environment === undefined
            ? gt`That environment is no longer here. Choose another one above.`
            : connected
              ? denied
                ? gt`This connection lacks permission to dictate on ${{ environment: environment.label }}.`
                : session.hasError
                  ? gt`Could not check whether this connection may dictate on ${{ environment: environment.label }}.`
                  : gt`Checking whether ${{ environment: environment.label }} can take dictation.`
              : gt`${{ environment: environment.label }} is not connected, so dictation waits for it.`
        }
        control={
          connected ? null : (
            <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
              <T>Open Connections</T>
            </Button>
          )
        }
      />
    );
  }
  const download = catalog.models.find(
    (model) =>
      model.id === catalog.requestedDownload ||
      model.state === "downloading" ||
      model.state === "verifying",
  );
  if (!status?.supported) return null;
  if (status.state === "missing-model") {
    // Offer what first-use setup would: a model that hears the chosen language.
    const offer =
      download || !catalog.canManage
        ? null
        : (chooseSetupSpeechModel(catalog.models, {
            selectedModelId: status.modelId,
            intent: props.language,
            preferred,
            benchmarkTier: status.benchmarkTier,
          })?.model ?? null);
    const offerFits = offer?.state === "downloadable" || offer?.state === "installed";
    return (
      <SettingsRow
        title={gt`Model`}
        description={
          download
            ? gt`${{ model: download.name }} is downloading. You can dictate when it is done.`
            : offer && offerFits
              ? gt`${{ environment: prepared.label }} has no model in use yet. ${{ model: offer.name }} (${{ size: formatSize(offer.size) }}) fits your language.`
              : gt`${{ environment: prepared.label }} has no model yet. Download one to dictate.`
        }
        control={
          offer && offerFits ? (
            <div className="flex flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
              {offer.state === "downloadable" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={catalog.controlsDisabled}
                  onClick={() =>
                    void catalog.run(
                      gt`Could not download the model`,
                      () => runEnvironmentSpeech(installEnvironmentSpeechModel(prepared, offer.id)),
                      offer.id,
                    )
                  }
                >
                  <DownloadIcon />
                  {gt`Download ${{ model: offer.name }}`}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={catalog.controlsDisabled}
                  onClick={() =>
                    void catalog.run(gt`Could not select the model`, () =>
                      runEnvironmentSpeech(selectEnvironmentSpeechModel(prepared, offer.id)),
                    )
                  }
                >
                  {gt`Use ${{ model: offer.name }}`}
                </Button>
              )}
              {toModels(gt`See all models`)}
            </div>
          ) : (
            toModels(download ? gt`See progress` : gt`Choose a model`)
          )
        }
      />
    );
  }
  return (
    <SettingsRow
      title={gt`Model`}
      description={gt`${{ model: status.model }}, ready on ${{ environment: prepared.label }}.`}
      control={toModels(gt`Change model`)}
    />
  );
}

/** What a cloud provider needs: a key saved on the environment and, for OpenRouter, a model. */
function CloudProviderRows(props: {
  provider: CloudSpeechProvider;
  model: string | undefined;
  environment: EnvironmentPresentation | undefined;
  canManageKey: boolean;
  onManage: () => void;
}) {
  const gt = useGT();
  const { provider, environment } = props;
  return (
    <>
      {provider === "openrouter" && environment ? (
        <SettingsRow
          title={gt({ context: "speech-to-text model setting" })`Model`}
          devicePreference
          description={gt`The OpenRouter model that transcribes your dictation.`}
          control={
            <div className="grid w-64 max-w-full gap-1">
              <OpenRouterDictationModel
                environmentId={environment.environmentId}
                model={props.model ?? DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL}
              />
            </div>
          }
        />
      ) : null}
      <SettingsRow
        title={gt`API key`}
        description={
          environment === undefined
            ? gt`The environment that holds the key is no longer here. Choose another one above.`
            : props.canManageKey
              ? gt`Kept on ${{ environment: environment.label }}.`
              : gt`Kept on ${{ environment: environment.label }}. This connection can’t change it.`
        }
        control={
          environment && props.canManageKey ? (
            <Button size="sm" variant="outline" type="button" onClick={props.onManage}>
              {gt`Manage key`}
            </Button>
          ) : null
        }
      />
    </>
  );
}

export function VoiceSettingsPanel() {
  const [rawAudio, setRawAudio] = useRawAudioChoice();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const cleanupEnabled = useCleanupGrant() !== null;
  const settings = useClientSettings();
  const settingsScope = useOptionalSettingsScope();
  const destination = useVoiceTranscriptionDestination();
  const appleSpeechLocales = useAppleSpeechLocales();
  const appleSpeechLanguages =
    !appleSpeechLocales.includes(settings.speechLanguage) &&
    supportsAppleSpeechLocale(appleSpeechLocales, settings.speechLanguage)
      ? [...appleSpeechLocales, settings.speechLanguage]
      : appleSpeechLocales;
  const appleSpeechAvailable = appleSpeechLocales.length > 0;
  const appleSpeechLabel = appleSpeechAvailable
    ? APPLE_SPEECH_LABEL
    : gt`Apple Speech (unavailable)`;
  const canManageKey = useEnvironmentScope(destination.environmentId, AuthSettingsWriteScope);
  const [pendingCloud, setPendingCloud] = useState<{
    provider: CloudSpeechProvider;
    environmentId: EnvironmentId;
  } | null>(null);
  const { environments } = useEnvironments();
  const [microphones, setMicrophones] = useState<BrowserMicrophone[]>([]);
  // Before the first mic press picks it, the same-machine environment is what dictation will use.
  const localDefaultPrepared = Option.getOrNull(
    usePreparedConnection(destination.localDefaultEnvironmentId ?? null),
  );
  const prepared = destination.cloudProvider
    ? null
    : (destination.prepared ?? localDefaultPrepared);
  const catalog = useVoiceModels(prepared);

  const microphoneRefreshId = useRef(0);
  const refreshMicrophones = useStableCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const requestId = ++microphoneRefreshId.current;
    const devices = await listAudioInputs().catch(() => null);
    if (requestId !== microphoneRefreshId.current) return;
    if (devices === null) {
      setMicrophones([]);
      return;
    }
    setMicrophones(devices);
    updateMicrophoneOrder((order) => rememberMicrophones(order, devices));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to microphone device changes while settings are open
  useEffect(() => {
    queueMicrotask(() => void refreshMicrophones());
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return;
    const onChange = () => void refreshMicrophones();
    mediaDevices.addEventListener("devicechange", onChange);
    return () => mediaDevices.removeEventListener("devicechange", onChange);
  }, [refreshMicrophones]);
  const modelStatus = catalog.status;
  const target = settingsScope?.target;
  const members = settingsScope?.scope.members;
  const project =
    members?.find(
      (member) => member.environmentId === target?.environmentId && member.id === target.projectId,
    ) ?? members?.[0];

  const order = microphoneOrder(settings);
  const selectedMicrophone = preferredMicrophoneId(order, microphones);
  const environmentChoices = environments.map((environment) => ({
    environment,
    value: JSON.stringify(["environment", environment.environmentId]),
  }));
  const cloudGroups = environments
    .filter(
      (environment) => environment.serverConfig?.environment.capabilities.cloudVoiceTranscription,
    )
    .map((environment) => ({
      environment,
      choices: CloudSpeechProvider.literals.map((provider) => ({
        environment,
        provider,
        value: JSON.stringify(["cloud", environment.environmentId, provider]),
      })),
    }));
  const cloudChoices = cloudGroups.flatMap((group) => group.choices);
  const destinationValue = destination.device
    ? DEVICE
    : destination.cloudProvider
      ? JSON.stringify(["cloud", destination.environmentId, destination.cloudProvider])
      : destination.environmentId
        ? JSON.stringify(["environment", destination.environmentId])
        : destination.offerFirstRunSetup
          ? UNSET
          : OFF;
  const cloudEnvironment = environments.find(
    (env) => env.environmentId === pendingCloud?.environmentId,
  );
  const chosenEnvironment = environments.find(
    (environment) => environment.environmentId === destination.environmentId,
  );
  const chosenUnsupported =
    !destination.cloudProvider &&
    chosenEnvironment?.serverConfig != null &&
    chosenEnvironment.serverConfig.environment.capabilities.voiceTranscription !== true;
  const localDefaultEnvironment = environments.find(
    (environment) => environment.environmentId === destination.localDefaultEnvironmentId,
  );
  const model = prepared && modelStatus?.supported ? modelStatus : null;
  const usesLocalDefault = destinationValue === UNSET && localDefaultEnvironment !== undefined;

  return (
    <SettingsPageContainer
      searchTargetFallbacks={{
        "speech-language":
          model || destination.cloudProvider || destination.device
            ? undefined
            : "voice-transcription-destination",
        "speech-models": prepared ? undefined : "voice-transcription-destination",
        "speech-hardware": prepared && model ? undefined : "voice-transcription-destination",
        "speech-streaming": prepared && model ? undefined : "voice-transcription-destination",
        "transcription-test": !prepared
          ? "voice-transcription-destination"
          : !model || model.state === "missing-model"
            ? "speech-models"
            : undefined,
        "speech-post-processing-model":
          cleanupEnabled && settingsScope ? undefined : "speech-post-processing",
        "speech-correction-word": cleanupEnabled ? undefined : "speech-post-processing",
      }}
    >
      <SettingsSection id="voice-transcription" title={gt`Dictation`}>
        <SettingsRow
          {...setting("voice-transcription-destination")}
          devicePreference
          description={
            destination.environmentId && chosenUnsupported
              ? gt`${{ label: chosenEnvironment.label }} can’t transcribe audio locally. Choose another destination.`
              : usesLocalDefault
                ? gt`Your first dictation uses ${{ label: localDefaultEnvironment.label }}, so audio stays on this computer.`
                : destination.environmentId || destination.device
                  ? gt`Where your speech is turned into text.`
                  : gt`Where your speech is turned into text. Dictation is off until you choose.`
          }
          control={
            <Select
              value={destinationValue}
              onValueChange={(value) => {
                if (!value) return;
                const cloud = cloudChoices.find((choice) => choice.value === value);
                if (cloud) {
                  setPendingCloud({
                    environmentId: cloud.environment.environmentId,
                    provider: cloud.provider,
                  });
                  return;
                }
                setPendingCloud(null);
                const chosen = environmentChoices.find((choice) => choice.value === value);
                if (value === OFF) chooseAudioDestination(null);
                else if (value === DEVICE) chooseAudioDestination({ kind: "device" });
                else if (chosen)
                  chooseAudioDestination({
                    kind: "environment",
                    environmentId: chosen.environment.environmentId,
                  });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Transcribe with`} className="max-w-72">
                <SelectValue>
                  <span className="flex min-w-0 items-center gap-2">
                    {destination.device ? (
                      <LaptopIcon aria-hidden className="size-4" />
                    ) : destination.cloudProvider ? (
                      <CloudSpeechLogo provider={destination.cloudProvider} />
                    ) : destination.environmentId || usesLocalDefault ? (
                      <MonitorIcon aria-hidden className="size-4" />
                    ) : (
                      <MicOffIcon aria-hidden className="size-4" />
                    )}
                    <span className="truncate">
                      {destination.device ? (
                        appleSpeechLabel
                      ) : destination.cloudProvider ? (
                        <T>
                          <Var>{CLOUD_SPEECH_LABELS[destination.cloudProvider]}</Var>
                          <span className="mh-set-quiet">
                            {" "}
                            via <Var>{chosenEnvironment?.label ?? gt`unavailable environment`}</Var>
                          </span>
                        </T>
                      ) : destination.environmentId ? (
                        (chosenEnvironment?.label ?? gt`Chosen environment (unavailable)`)
                      ) : usesLocalDefault ? (
                        localDefaultEnvironment.label
                      ) : destination.offerFirstRunSetup ? (
                        gt`Not set`
                      ) : (
                        gt`Off`
                      )}
                    </span>
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value={OFF}>
                  <span className="flex items-center gap-2">
                    <MicOffIcon aria-hidden className="size-4" />
                    <T>Off</T>
                  </span>
                </SelectItem>
                {(appleSpeechAvailable || destination.device) && (
                  <SelectGroup>
                    <SelectGroupLabel>
                      <T>On this Mac</T>
                    </SelectGroupLabel>
                    <SelectItem value={DEVICE}>
                      <span className="flex items-center gap-2">
                        <LaptopIcon aria-hidden className="size-4" />
                        {appleSpeechLabel}
                      </span>
                    </SelectItem>
                  </SelectGroup>
                )}
                {environmentChoices.length > 0 && (
                  <SelectGroup>
                    <SelectGroupLabel>
                      <T>On an environment</T>
                    </SelectGroupLabel>
                    {environmentChoices.map(({ environment, value }) => (
                      <SelectItem key={value} value={value}>
                        <span className="flex items-center gap-2">
                          <MonitorIcon aria-hidden className="size-4" />
                          {environment.label}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )}
                {cloudGroups.map(({ environment, choices }) => (
                  <SelectGroup key={environment.environmentId}>
                    <SelectGroupLabel>
                      <T>
                        Cloud via <Var>{environment.label}</Var>
                      </T>
                    </SelectGroupLabel>
                    {choices.map(({ value, provider }) => (
                      <SelectItem
                        key={value}
                        value={value}
                        aria-label={gt`${{ provider: CLOUD_SPEECH_LABELS[provider] }} via ${{ environment: environment.label }}`}
                      >
                        <span className="flex items-center gap-2">
                          <CloudSpeechLogo provider={provider} />
                          {CLOUD_SPEECH_LABELS[provider]}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
                {destination.environmentId &&
                (!chosenEnvironment ||
                  (destination.cloudProvider &&
                    !cloudChoices.some((option) => option.value === destinationValue))) ? (
                  <SelectItem value={destinationValue}>
                    <T>Chosen environment (unavailable)</T>
                  </SelectItem>
                ) : null}
              </SelectPopup>
            </Select>
          }
        />
        {pendingCloud && cloudEnvironment && (
          <CloudVoiceConfiguration
            key={JSON.stringify(pendingCloud)}
            provider={pendingCloud.provider}
            environment={cloudEnvironment}
            active={
              destination.environmentId === pendingCloud.environmentId &&
              destination.cloudProvider === pendingCloud.provider
            }
            close={() => setPendingCloud(null)}
          />
        )}
        {(destination.environmentId === null && !usesLocalDefault) ||
        chosenUnsupported ||
        (prepared && !modelStatus?.supported) ? null : (
          <SettingsGroup className="mh-set-indent">
            {destination.cloudProvider ? (
              <CloudProviderRows
                provider={destination.cloudProvider}
                model={destination.cloudModel}
                environment={chosenEnvironment}
                canManageKey={canManageKey}
                onManage={() => {
                  if (destination.cloudProvider && chosenEnvironment)
                    setPendingCloud({
                      provider: destination.cloudProvider,
                      environmentId: chosenEnvironment.environmentId,
                    });
                }}
              />
            ) : (
              <EnvironmentModelRow
                environment={usesLocalDefault ? localDefaultEnvironment : chosenEnvironment}
                prepared={prepared}
                language={settings.speechLanguage}
                catalog={catalog}
              />
            )}
          </SettingsGroup>
        )}
        <SettingsRow
          {...setting("dictation-shortcut-mode")}
          title={gt`Dictation shortcut`}
          devicePreference
          description={`${messages(SHORTCUT_MODES[settings.voiceShortcutMode].hint)}.`}
          control={
            <Select
              value={settings.voiceShortcutMode}
              onValueChange={(value) => {
                if (value)
                  void updateClientSettings({ voiceShortcutMode: value as VoiceShortcutMode });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Dictation shortcut mode`}>
                <SelectValue>
                  {messages(SHORTCUT_MODES[settings.voiceShortcutMode].label)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {(Object.keys(SHORTCUT_MODES) as VoiceShortcutMode[]).map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    <span className="flex flex-col">
                      {messages(SHORTCUT_MODES[mode].label)}
                      <span className="text-xs text-muted-foreground">
                        {messages(SHORTCUT_MODES[mode].hint)}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        {!destination.cloudProvider && !destination.device && catalog.loading ? (
          <SettingsRow
            title={gt`Language`}
            description={gt`Checking which languages the model supports.`}
            control={<Skeleton shape="card" className="h-8 w-40 sm:h-7" />}
          />
        ) : null}
        {(model || destination.cloudProvider || destination.device) && (
          <SettingsRow
            {...setting("speech-language")}
            devicePreference
            description={
              destination.device
                ? gt`Automatic uses your Mac’s language. The first use of a language downloads it.`
                : destination.cloudProvider
                  ? gt`The provider detects your language automatically.`
                  : model?.supportsLanguageDetection
                    ? gt`${{ model: model.model }} detects the language automatically.`
                    : model
                      ? gt`${{ model: model.model }} uses one fixed language.`
                      : gt`This model uses one fixed language.`
            }
            control={
              <SpeechLanguageSelect
                automaticLabel={
                  destination.device
                    ? gt({ context: "automatic language detection" })`Auto`
                    : undefined
                }
                model={
                  destination.device
                    ? { languages: appleSpeechLanguages, supportsLanguageDetection: true }
                    : destination.cloudProvider
                      ? cloudSpeechLanguages
                      : model
                }
              />
            }
          />
        )}
        {model?.supportsTranslation ? (
          <SettingsRow
            title={gt`Translate to English`}
            devicePreference
            description={gt`Speak any language and get English text.`}
            control={
              <Switch
                aria-label={gt`Translate to English`}
                checked={settings.speechTranslateToEnglish}
                onCheckedChange={(checked) =>
                  void updateClientSettings({ speechTranslateToEnglish: checked })
                }
              />
            }
          />
        ) : null}
        <SettingsRow
          {...setting("voice-raw-audio")}
          devicePreference
          description={gt`Attach a recording instead of transcribing it when the model supports audio.`}
          control={
            <Switch
              aria-label={gt`Raw audio`}
              checked={rawAudio === true}
              onCheckedChange={setRawAudio}
            />
          }
        />
      </SettingsSection>

      {prepared ? (
        <SettingsSection
          {...setting("speech-models")}
          description={
            modelStatus?.supported
              ? gt`Grades and seconds per 30 s use Handy’s reference ${{ tier: modelStatus.benchmarkTier === "cpu" ? "CPU" : "GPU" }}, not your hardware. Select languages for balanced recommendations.`
              : gt`What ${{ environment: prepared.label }} can turn speech into text with.`
          }
        >
          <SpeechModelBrowser
            key={prepared.environmentId}
            prepared={prepared}
            catalog={catalog}
            testEnvironmentId={
              project?.environmentId ?? target?.environmentId ?? prepared.environmentId
            }
            projectId={project?.id ?? null}
            projectName={project?.title ?? null}
          />
        </SettingsSection>
      ) : null}

      <SettingsSection
        id="voice-input"
        title={gt`Microphone`}
        description={gt`Dictation uses the first connected microphone in this list.`}
        headerAction={
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt`Refresh microphones`}
                onClick={() => void refreshMicrophones()}
              >
                <RefreshCwIcon />
              </Button>
            }
            label={<T>Refresh microphones</T>}
          />
        }
      >
        <SettingsSearchTarget {...setting("voice-microphone")}>
          <DeviceEditorLock>
            <MicrophoneOrderList order={order} devices={microphones} />
          </DeviceEditorLock>
        </SettingsSearchTarget>
        <MicrophoneTest
          key={selectedMicrophone}
          microphoneId={selectedMicrophone}
          onMicrophoneAccess={() => void refreshMicrophones()}
        />
      </SettingsSection>

      <SettingsSection
        id="voice-dictionary"
        title={gt`Words`}
        description={gt`Names and terms dictation should spell your way.`}
      >
        <SettingsRow
          {...setting("speech-dictionary")}
          title={gt`Your dictionary`}
          devicePreference
          description={gt`Used when you dictate. Saved on this device.`}
        >
          <DeviceEditorLock>
            <DictionaryEditor
              label={gt`dictionary`}
              words={settings.speechCustomWords}
              onChange={(words) => void updateClientSettings({ speechCustomWords: words })}
            />
          </DeviceEditorLock>
        </SettingsRow>
        <ProjectDictionaryRow />
      </SettingsSection>

      <SettingsSection id="voice-transcripts" title={gt`Transcripts`}>
        <SettingsRow
          {...setting("remove-filler-words")}
          title={gt`Remove filler words`}
          devicePreference
          description={
            destination.device
              ? gt`Not available with Apple Speech.`
              : gt`Drop “um” and “uh” from transcripts.`
          }
          control={
            <Switch
              aria-label={gt`Remove filler words`}
              disabled={destination.device}
              checked={settings.speechRemoveFillerWords}
              onCheckedChange={(checked) =>
                void updateClientSettings({ speechRemoveFillerWords: checked })
              }
            />
          }
        />
        <SettingsRow
          {...setting("speech-post-processing")}
          devicePreference
          description={gt`Off by default. Sends the transcript and nearby draft text, never audio, to the cleanup model.`}
          control={
            <Switch
              aria-label={gt`Clean up transcripts`}
              checked={cleanupEnabled}
              onCheckedChange={chooseTranscriptCleanup}
            />
          }
        />
        {cleanupEnabled ? (
          <SettingsGroup className="mh-set-indent">
            <SettingsRow
              title={gt`Instructions`}
              devicePreference
              description={
                settings.speechPostProcessingPrompt.mode === "custom"
                  ? gt`Your own instructions for cleanup.`
                  : gt`Fix punctuation, numbers, lists, and spoken corrections.`
              }
              control={
                <Select
                  value={settings.speechPostProcessingPrompt.mode}
                  onValueChange={(value) => {
                    if (value === "default" || value === "custom")
                      void updateClientSettings({
                        speechPostProcessingPrompt: {
                          mode: value,
                          customInstructions:
                            value === "custom" &&
                            !settings.speechPostProcessingPrompt.customInstructions.trim()
                              ? DEFAULT_SPEECH_POST_PROCESSING_PROMPT
                              : settings.speechPostProcessingPrompt.customInstructions,
                        },
                      });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Cleanup instructions`}>
                    <SelectValue>
                      {settings.speechPostProcessingPrompt.mode === "custom"
                        ? gt`Custom`
                        : gt`Built-in`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="default">
                      <T>Built-in</T>
                    </SelectItem>
                    <SelectItem value="custom">
                      <T>Custom</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              }
            >
              {settings.speechPostProcessingPrompt.mode === "custom" ? (
                <div className="mh-set-voice-words">
                  <DeviceEditorLock>
                    <Textarea
                      aria-label={gt`Custom cleanup instructions`}
                      maxLength={10_000}
                      value={settings.speechPostProcessingPrompt.customInstructions}
                      onChange={(event) =>
                        void updateClientSettings({
                          speechPostProcessingPrompt: {
                            mode: "custom",
                            customInstructions: event.target.value,
                          },
                        })
                      }
                    />
                  </DeviceEditorLock>
                </div>
              ) : null}
            </SettingsRow>
            {settingsScope !== null ? <CleanupModelRow /> : null}
            <SettingsRow
              {...setting("speech-correction-word")}
              title={gt`Correction cue`}
              devicePreference
              description={gt`The phrase you say to fix a mistake, like “scratch that”.`}
              control={
                <Input
                  key={settings.speechCorrectionWord}
                  defaultValue={settings.speechCorrectionWord}
                  maxLength={50}
                  placeholder="sorry"
                  aria-label={gt`Correction cue`}
                  dir="auto"
                  className="@min-[32rem]/settings-row:w-40"
                  onBlur={(event) => {
                    const next = event.target.value.trim();
                    if (next !== settings.speechCorrectionWord)
                      void updateClientSettings({ speechCorrectionWord: next });
                  }}
                />
              }
            />
          </SettingsGroup>
        ) : null}
      </SettingsSection>

      <SettingsSection title={gt`Advanced`} hideTitle>
        <AdvancedSettings
          targetIds={[
            setting("speech-silence-filtering").id,
            setting("speech-streaming").id,
            setting("speech-hardware").id,
          ]}
        >
          <SettingsRow
            {...setting("speech-silence-filtering")}
            title={gt`Silence filtering`}
            devicePreference
            description={
              destination.device
                ? gt`Apple Speech handles silence itself.`
                : destination.cloudProvider === "openai"
                  ? gt`OpenAI handles silence itself.`
                  : gt`Skip silence and background noise before transcribing.`
            }
            control={
              <Switch
                aria-label={gt`Silence filtering`}
                disabled={destination.device || destination.cloudProvider === "openai"}
                checked={settings.speechSilenceFiltering}
                onCheckedChange={(checked) =>
                  void updateClientSettings({ speechSilenceFiltering: checked })
                }
              />
            }
          />
          {prepared ? <EngineRows prepared={prepared} catalog={catalog} /> : null}
        </AdvancedSettings>
      </SettingsSection>
      <ReadAloudSettingsSection />
    </SettingsPageContainer>
  );
}
