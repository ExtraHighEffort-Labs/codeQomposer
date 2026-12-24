import {
  type EnvironmentId,
  isSecretReference,
  type ModelSelection,
  type ProviderInstanceId,
  type SecretReference,
  type ServerProvider,
  TextGeneratorConfig,
  type TextGeneratorModel,
  type TextGeneratorUpdate,
} from "@t3tools/contracts";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import {
  createModelSelection,
  getModelSelectionStringOptionValue,
  pickModelSelection,
} from "@t3tools/shared/model";
import { foldSearchText } from "@t3tools/shared/path";
import { promptSuggestionChoicePatch } from "@t3tools/shared/serverSettings";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { formatEnvironmentQueryError } from "~/state/query";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CheckIcon, LockIcon, MoreVertical, PlusIcon, ServerIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { msg, T, useGT, useMessages, Var, plural, part } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useServerConfigs } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import {
  checkTextGeneratorConfig,
  rereadTextGeneratorModels,
  nextTextGeneratorId,
  refreshTextGeneratorModels,
  testTextGeneratorModel,
  useTextGenerationTargets,
  useTextGeneratorModels,
  TEXT_GENERATOR_PRESETS,
  type TextGeneratorPreset,
  textGeneratorBrand,
  textGeneratorDisplayName,
  textGeneratorHost,
} from "../../textGenerators";
import { getTextGenerationModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { useSearchableSetting } from "./settingsSearch";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsSection } from "./settingsLayout";

const decodeTextGenerator = Schema.decodeUnknownOption(TextGeneratorConfig);

type Saved = { readonly id: ProviderInstanceId; readonly config: TextGeneratorConfig };
type Editing = Saved | "new";

/** Rows that list, add, edit, and remove one environment's text generators. */
export function TextGeneratorsSettings({
  environmentId,
  environmentLabel,
  providers,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly readOnly: boolean;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const acceptsUpdates =
    useServerConfigs().get(environmentId)?.environment.capabilities.textGeneratorUpdates === true;
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<ProviderInstanceId | null>(null);
  const [viewing, setViewing] = useState<Saved | null>(null);
  const generators = Object.entries(settings.textGenerators) as Array<
    [ProviderInstanceId, TextGeneratorConfig]
  >;
  const removingConfig = removing === null ? undefined : settings.textGenerators[removing];

  return (
    <>
      <SettingsSection
        {...setting("text-generators")}
        description={gt`Model APIs that write conversation titles, commit messages and other short text, so no coding agent has to start for them.`}
        headerAction={
          !readOnly ? (
            <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
              <PlusIcon className="size-3" aria-hidden />
              <T>Add generator</T>
            </Button>
          ) : null
        }
      >
        {readOnly && generators.length > 0 ? (
          <p className="s2-b08-note">
            <LockIcon className="size-3.5" aria-hidden />
            {gt`This connection can view the text generators, not change or test them.`}
          </p>
        ) : null}
        {generators.length === 0 ? (
          <div className="mh-set-empty">
            <h3>
              <T>No text generators yet</T>
            </h3>
            <p>
              {readOnly
                ? gt`The text generation model writes this text.`
                : gt`Add one with an API key, or with the address of a model server you run.`}
            </p>
          </div>
        ) : null}
        {generators.length > 0 ? (
          <ul className="s2-b08-list" data-stage2="B08" aria-label={gt`Text generators`}>
            {generators.map(([id, config]) => {
              const name = textGeneratorDisplayName(config, messages);
              return (
                <li key={id} data-slot="settings-row" className="s2-b08-item">
                  <ProviderInstanceIcon
                    driverKind={textGeneratorBrand(config)}
                    displayName={name}
                    badgeContent="none"
                  />
                  <div className="mh-set-item-body">
                    <h3 className="mh-set-item-title">{name}</h3>
                    <span className="mh-set-item-note">
                      {config.baseUrl.replace(/^https?:\/\//, "")}
                    </span>
                  </div>
                  <div className="mh-set-item-end">
                    {config.enabled ? null : gt({ context: "text generator state" })`Off`}
                    {readOnly ? null : (
                      <>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!config.enabled}
                          aria-label={gt`Test ${{ name }}`}
                          onClick={() => setViewing({ id, config })}
                        >
                          <T>Test</T>
                        </Button>
                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                size="icon-sm"
                                variant="ghost-muted"
                                aria-label={gt`More actions for ${{ name }}`}
                              />
                            }
                          >
                            <MoreVertical />
                          </MenuTrigger>
                          <MenuPopup align="end">
                            <MenuItem onClick={() => setEditing({ id, config })}>
                              <T>Edit</T>
                            </MenuItem>
                            <MenuItem
                              disabled={!config.enabled}
                              onClick={() => setViewing({ id, config })}
                            >
                              <T>Show models</T>
                            </MenuItem>
                            <MenuItem variant="destructive" onClick={() => setRemoving(id)}>
                              <T>Remove</T>
                            </MenuItem>
                          </MenuPopup>
                        </Menu>
                        <Switch
                          checked={config.enabled}
                          onCheckedChange={(enabled) => {
                            const next = { ...config, enabled };
                            updateSettings({
                              textGenerators: { [id]: acceptsUpdates ? { update: next } : next },
                            });
                          }}
                          aria-label={gt`Enable ${{ name }}`}
                        />
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
        {generators.length > 0 ? (
          <div className="mh-set-agent-tasks">
            <div>
              <PromptSuggestionFallbackRow environmentId={environmentId} readOnly={readOnly} />
            </div>
          </div>
        ) : null}
      </SettingsSection>
      {editing !== null ? (
        <TextGeneratorWizard
          environmentId={environmentId}
          editing={editing}
          generators={settings.textGenerators}
          providers={providers}
          onClose={() => setEditing(null)}
          onSave={(id, entry) =>
            new Promise<boolean>((resolve) =>
              updateSettings(
                // Older servers reject `{ update }`; they keep the plain upsert they always took.
                {
                  textGenerators: {
                    [id]: "update" in entry && !acceptsUpdates ? entry.update : entry,
                  },
                },
                {
                  onSaved: () => {
                    rereadTextGeneratorModels(environmentId, id);
                    resolve(true);
                  },
                  onFailed: () => resolve(false),
                },
              ),
            )
          }
          newId={(preset) => nextTextGeneratorId(preset.id, settings, providers)}
        />
      ) : null}
      {viewing !== null ? (
        <TextGeneratorModelsDialog
          environmentId={environmentId}
          saved={viewing}
          onClose={() => setViewing(null)}
        />
      ) : null}
      <AlertDialog
        open={removingConfig !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove{" "}
                <Var>
                  {removingConfig ? textGeneratorDisplayName(removingConfig, messages) : ""}
                </Var>
                ?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This deletes the API key stored on <Var>{environmentLabel}</Var>. Anything set to
                use this generator falls back to the text generation model.
              </T>
              {settings.promptSuggestionModelSelection?.instanceId === removing ? (
                <>
                  {" "}
                  <T>Next prompt suggestions from it turn off.</T>
                </>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (removing !== null) updateSettings({ textGenerators: { [removing]: null } });
                setRemoving(null);
              }}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

const STEPS = [msg({ context: "wizard step" })`Connect`, msg("Use it")] as const;

/** Which fields of the Connect step were left at least once since they last changed. */
const NOTHING_CHECKED = { url: false, key: false };

/** Text tasks a generator can write, in the order the settings pages show them. */
const TASKS = [
  {
    key: "textGenerationModelSelection",
    label: msg("Conversation titles and other generated text"),
  },
  {
    key: "sourceControlWriterModelSelection",
    label: msg("Commit messages, pull requests and branch names"),
  },
  { key: "speechPostProcessingModelSelection", label: msg("Voice transcript cleanup") },
] as const;

/**
 * Connect checks the settings by listing the service's models and saves the generator; Use it then
 * shows each text task's model picker, so any of them can switch to it. The key goes once to the
 * environment's secret storage; settings keep only a redaction marker.
 */
function TextGeneratorWizard({
  environmentId,
  editing,
  generators,
  providers,
  onClose,
  onSave,
  newId,
}: {
  readonly environmentId: EnvironmentId;
  readonly editing: Editing;
  readonly generators: Readonly<Record<ProviderInstanceId, TextGeneratorConfig>>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly onClose: () => void;
  readonly onSave: (
    id: ProviderInstanceId,
    entry: TextGeneratorConfig | TextGeneratorUpdate,
  ) => Promise<boolean>;
  readonly newId: (preset: TextGeneratorPreset) => ProviderInstanceId;
}) {
  const messages = useMessages();
  const gt = useGT();
  const formId = useId();
  const existing = editing === "new" ? null : editing.config;
  const [step, setStep] = useState(0);
  const [preset, setPreset] = useState(TEXT_GENERATOR_PRESETS[0]!);
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? preset.baseUrl);
  const [label, setLabel] = useState(existing?.label ?? "");
  const secretSources = useSecretSources(environmentId);
  const [keyDraft, setKeyDraft] = useState<string | SecretReference>(
    isSecretReference(existing?.apiKey) ? existing.apiKey : "",
  );
  const [keyValid, setKeyValid] = useState(true);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checked, setChecked] = useState(NOTHING_CHECKED);
  const [keyTouched, setKeyTouched] = useState(false);
  const [modelCount, setModelCount] = useState(0);
  // Fixed once saved, so editing the form again after Back updates the same generator.
  const [savedId, setSavedId] = useState<ProviderInstanceId | null>(
    editing === "new" ? null : editing.id,
  );

  // A saved literal key arrives redacted; sending the marker back keeps it.
  const storedKey = typeof existing?.apiKey === "string" ? existing.apiKey : "";
  const apiKey = typeof keyDraft === "string" ? keyDraft.trim() || storedKey : keyDraft;
  const kind = existing?.kind ?? preset.kind;
  const config = decodeTextGenerator({
    kind,
    ...(label.trim() ? { label: label.trim() } : {}),
    baseUrl: baseUrl.trim(),
    apiKey,
    enabled: existing?.enabled ?? true,
  });
  const keyRequired = existing === null && preset.id !== "custom";
  // Presets know their URL; only a custom endpoint, or one already saved as such, asks for it.
  const showBaseUrl =
    existing === null
      ? preset.id === "custom"
      : !["openai", "anthropic", "openrouter"].includes(textGeneratorBrand(existing));
  const canConnect = keyValid && Option.isSome(config) && (!keyRequired || apiKey !== "");
  const urlProblem =
    showBaseUrl &&
    checked.url &&
    Option.isNone(decodeTextGenerator({ kind, baseUrl: baseUrl.trim(), apiKey: "" }))
      ? baseUrl.trim()
        ? gt`Enter a full address that starts with http:// or https:// and has no ? or # part.`
        : gt`Enter the address of the API.`
      : null;
  const keyProblem =
    keyRequired && checked.key && keyDraft === ""
      ? gt`Enter an API key for ${{ service: messages(preset.label) }}.`
      : null;
  const name = Option.isSome(config)
    ? textGeneratorDisplayName(config.value, messages)
    : messages(preset.label);

  // Another client or an agent removed the saved generator; saving would add it back.
  const removed = savedId !== null && !Object.hasOwn(generators, savedId);

  const connect = async () => {
    setChecked({ url: true, key: true });
    if (!canConnect || checking || removed) return;
    const id = savedId ?? newId(preset);
    setChecking(true);
    setCheckError(null);
    // The form is disabled while this runs, so the checked config is the one saved below.
    const result = await checkTextGeneratorConfig(environmentId, id, config.value);
    if ("error" in result) {
      setChecking(false);
      setCheckError(result.error);
      return;
    }
    // A removal can land during the check, after this render read `generators`.
    const latest = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
    if (savedId !== null && latest !== null && !Object.hasOwn(latest.textGenerators, savedId)) {
      setChecking(false);
      return;
    }
    const saved = await onSave(id, savedId === null ? config.value : { update: config.value });
    setChecking(false);
    // A failed save raises its own notice.
    if (!saved) return;
    setSavedId(id);
    setModelCount(result.models.length);
    setStep(1);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <WizardPopup>
        <WizardHeader
          title={
            existing
              ? gt`Edit ${{ name: textGeneratorDisplayName(existing, messages) }}`
              : gt`Add a text generator`
          }
          description={gt`Connect a model API for conversation titles, commit messages and other short text. The API key is stored on this environment.`}
        >
          <div>
            <WizardSteps
              steps={STEPS.map((step) => messages(step))}
              currentStep={step}
              isStepDisabled={(index) => index > step}
              onStepChange={setStep}
            />
          </div>
        </WizardHeader>
        <WizardPanel>
          {step === 0 ? (
            <form
              id={formId}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void connect();
              }}
            >
              <fieldset disabled={checking} className="contents">
                {existing === null ? (
                  <div className="mh-set-agent-field">
                    <b id="text-generator-service">
                      <T>Service</T>
                    </b>
                    <RadioGroupPrimitive
                      aria-labelledby="text-generator-service"
                      className="mh-set-agent-options grid gap-x-2 gap-y-0.5"
                      disabled={checking}
                      value={preset.id}
                      onValueChange={(value) => {
                        const next = TEXT_GENERATOR_PRESETS.find(
                          (candidate) => candidate.id === value,
                        );
                        if (next === undefined) return;
                        setPreset(next);
                        setBaseUrl(next.baseUrl);
                        setChecked(NOTHING_CHECKED);
                        setCheckError(null);
                      }}
                    >
                      {TEXT_GENERATOR_PRESETS.map((candidate) => (
                        <RadioPrimitive.Root key={candidate.id} value={candidate.id}>
                          {candidate.id === "custom" ? (
                            <ServerIcon className="size-4" aria-hidden />
                          ) : (
                            <ProviderInstanceIcon
                              driverKind={textGeneratorBrand(candidate)}
                              displayName={candidate.label}
                              badgeContent="none"
                            />
                          )}
                          <span data-name="">
                            {candidate.id === "custom" ? gt`Custom` : messages(candidate.label)}
                          </span>
                          <RadioPrimitive.Indicator aria-hidden>
                            <CheckIcon />
                          </RadioPrimitive.Indicator>
                        </RadioPrimitive.Root>
                      ))}
                    </RadioGroupPrimitive>
                  </div>
                ) : null}
                {showBaseUrl ? (
                  <div className="mh-set-agent-field">
                    <label htmlFor="text-generator-url">
                      <T>Base URL</T>
                    </label>
                    <Input
                      id="text-generator-url"
                      placeholder="http://localhost:11434/v1"
                      value={baseUrl}
                      aria-describedby="text-generator-url-help"
                      aria-invalid={urlProblem !== null || undefined}
                      onChange={(event) => {
                        setBaseUrl(event.target.value);
                        setChecked((current) => ({ ...current, url: false }));
                        setCheckError(null);
                      }}
                      onBlur={() => setChecked((current) => ({ ...current, url: true }))}
                      spellCheck={false}
                      autoFocus={existing === null && preset.id === "custom"}
                    />
                    <FieldHelp id="text-generator-url-help" problem={urlProblem}>
                      {gt`Where the API answers, up to and including its version.`}
                    </FieldHelp>
                  </div>
                ) : null}
                <div
                  className="mh-set-agent-field"
                  onBlur={(event) => {
                    // Moving to the key's own source menu does not leave the field.
                    if (keyTouched && !event.currentTarget.contains(event.relatedTarget))
                      setChecked((current) => ({ ...current, key: true }));
                  }}
                >
                  <label htmlFor="text-generator-key">
                    {keyRequired ? gt`API key` : gt`API key (optional)`}
                  </label>
                  <SecretSourceInput
                    id="text-generator-key"
                    aria-label={gt`API key`}
                    aria-describedby="text-generator-key-help"
                    aria-invalid={keyProblem !== null || undefined}
                    value={keyDraft}
                    configured={storedKey !== ""}
                    sources={secretSources}
                    onChange={(event) => {
                      setKeyDraft(event.target.value);
                      setKeyTouched(true);
                      setChecked((current) => ({ ...current, key: false }));
                      setCheckError(null);
                    }}
                    onSecretChange={(secret) => setKeyDraft(secret ?? "")}
                    autoFocus={existing === null && preset.id !== "custom"}
                    onValidityChange={setKeyValid}
                  />
                  <FieldHelp id="text-generator-key-help" problem={keyProblem}>
                    {gt`Sent to this environment once and not shown again.`}
                  </FieldHelp>
                </div>
                <div className="mh-set-agent-field">
                  <label htmlFor="text-generator-label">
                    <T>Name (optional)</T>
                  </label>
                  <Input
                    id="text-generator-label"
                    placeholder={
                      existing !== null
                        ? textGeneratorDisplayName(existing, messages)
                        : preset.id === "custom"
                          ? gt`e.g. My local model`
                          : messages(preset.label)
                    }
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                  />
                </div>
                {removed ? (
                  <p role="alert" className="mh-set-agent-problem">
                    <T>This text generator no longer exists.</T>
                  </p>
                ) : null}
                {checkError ? (
                  <p role="alert" className="mh-set-agent-problem">
                    {gt`Couldn't list the models: ${{ error: checkError }}`}
                  </p>
                ) : (
                  <p className="mh-set-row-note">
                    {gt`Connect checks the address and key by listing the models. It sends no prompt; test a model after it is saved.`}
                  </p>
                )}
              </fieldset>
            </form>
          ) : (
            <div className="mh-set-agent-tasks">
              <p className="mh-set-row-note">
                {gt`${plural(
                  { count: modelCount },
                  {
                    one: part`${{ name }} is connected and lists ${{ count: modelCount }} model. Switch any of these to it, or keep what they use now.`,
                    other: part`${{ name }} is connected and lists ${{ count: modelCount }} models. Switch any of these to it, or keep what they use now.`,
                  },
                )}`}
              </p>
              <div>
                {TASKS.map((task) => (
                  <TextGenerationTaskPicker
                    key={task.key}
                    environmentId={environmentId}
                    providers={providers}
                    settingKey={task.key}
                    label={messages(task.label)}
                  />
                ))}
                <PromptSuggestionFallbackRow
                  environmentId={environmentId}
                  generatorId={savedId}
                  readOnly={false}
                />
              </div>
            </div>
          )}
        </WizardPanel>
        <WizardFooter
          leading={
            step > 0 ? (
              <Button variant="ghost" onClick={() => setStep(0)}>
                <T>Back</T>
              </Button>
            ) : null
          }
        >
          {step === 0 ? (
            <>
              <Button variant="outline" onClick={onClose}>
                <T>Cancel</T>
              </Button>
              <Button type="submit" form={formId} disabled={!canConnect || checking || removed}>
                {checking ? <Spinner /> : null}
                {checking
                  ? gt`Connecting`
                  : checkError
                    ? gt`Try again`
                    : existing
                      ? gt`Save and continue`
                      : gt`Connect`}
              </Button>
            </>
          ) : (
            // Connect's button unmounts here; without this, focus lands on the step list.
            <Button autoFocus onClick={onClose}>
              <T>Done</T>
            </Button>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}

/** One text task's model, saved as it changes, with every text generation target to pick from. */
function TextGenerationTaskPicker({
  environmentId,
  providers,
  settingKey,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settingKey: (typeof TASKS)[number]["key"];
  readonly label: string;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const own = settings[settingKey];
  // Source control and voice follow the text generation model until they get their own.
  const selection = own ?? settings.textGenerationModelSelection;
  const targets = useTextGenerationTargets({
    environmentId,
    settings,
    providers: providers.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: null,
    selections: [selection],
  });
  const entry = targets.entries.find((candidate) => candidate.instanceId === selection.instanceId);
  // Only a text generator's model can be tried cheaply; agents start a whole session.
  const testable = Object.hasOwn(settings.textGenerators, selection.instanceId);
  const listFailure = testable
    ? targets.providers.find(
        (provider) => provider.instanceId === selection.instanceId && provider.status === "error",
      )
    : undefined;
  const [retrying, setRetrying] = useState(false);
  const retryList = async () => {
    setRetrying(true);
    await refreshTextGeneratorModels(environmentId, selection.instanceId);
    setRetrying(false);
  };
  const follow =
    own === null || settingKey === "textGenerationModelSelection"
      ? null
      : () =>
          updateSettings(
            settingKey === "sourceControlWriterModelSelection"
              ? { sourceControlWriterModelSelection: null }
              : { speechPostProcessingModelSelection: null },
          );
  const chosenEffort = getModelSelectionStringOptionValue(selection, "reasoningEffort");
  const effort = chosenEffort === "default" ? undefined : chosenEffort;
  const testKey = `${selection.instanceId}:${selection.model}:${effort ?? ""}`;
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{
    readonly key: string;
    readonly error: string | null;
  } | null>(null);
  const shown = result?.key === testKey ? result : null;
  const test = async () => {
    setTesting(true);
    const error = await testTextGeneratorModel(
      environmentId,
      selection.instanceId,
      selection.model,
      effort,
    );
    setTesting(false);
    setResult({ key: testKey, error });
  };
  return (
    <div>
      <div>
        <b>{label}</b>
        {shown?.error ? (
          <span role="alert" className="mh-set-agent-problem">
            {shown.error}
          </span>
        ) : shown ? (
          <span role="status">
            <T>
              <Var>{selection.model}</Var> answered. It works.
            </T>
          </span>
        ) : own === null ? (
          <span>
            <T>Follows the text generation model</T>
          </span>
        ) : null}
      </div>
      {listFailure ? (
        <div role="alert" className="s2-b08-message" data-tone="bad">
          <span>
            {gt`Couldn't list ${{ name: listFailure.displayName ?? selection.instanceId }}'s models: ${{ error: listFailure.message ?? gt`The service didn't answer.` }}`}
          </span>
          <Button
            size="xs"
            variant="outline"
            aria-busy={retrying}
            disabled={retrying}
            onClick={() => void retryList()}
          >
            <T>Try again</T>
          </Button>
        </div>
      ) : null}
      <div>
        <ProviderModelPicker
          environmentId={environmentId}
          activeInstanceId={selection.instanceId}
          model={selection.model}
          lockedProvider={null}
          instanceEntries={targets.entries}
          modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
            settings,
            targets.providers,
            selection.instanceId,
            selection.model,
          )}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onInstanceModelChange={(instanceId, model) =>
            updateSettings({ [settingKey]: pickModelSelection(selection, instanceId, model) })
          }
        />
        {entry ? (
          <TraitsPicker
            provider={entry.driverKind}
            models={entry.models}
            model={selection.model}
            modelOptions={selection.options ?? []}
            allowPromptInjectedEffort={false}
            includePlanAgent={selectsPlanAgent(selection.options)}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={(options) =>
              updateSettings({
                [settingKey]: createModelSelection(selection.instanceId, selection.model, options),
              })
            }
          />
        ) : null}
        {testable ? (
          <Button
            size="xs"
            variant="outline"
            aria-busy={testing}
            disabled={testing}
            onClick={() => void test()}
          >
            {/* Keeps the label's width while testing, so the row never reflows. */}
            <span className="relative">
              <span className={testing ? "invisible" : undefined}>
                <T>Test</T>
              </span>
              {testing ? (
                <span className="absolute inset-0 flex items-center justify-center">
                  <Spinner />
                </span>
              ) : null}
            </span>
          </Button>
        ) : null}
        {follow ? (
          <Button size="xs" variant="ghost-muted" onClick={follow}>
            {gt`Follow the text generation model`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The switch and model for predicting the next prompt with a text generator, for agents that don't
 * suggest one. Off until turned on here, since it sends messages to another service.
 */
function PromptSuggestionFallbackRow({
  environmentId,
  generatorId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  /** The only generator the switch may turn on; the text generation model's, else the first, if unset. */
  readonly generatorId?: ProviderInstanceId | null;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const hintId = useId();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const supported =
    useServerConfigs().get(environmentId)?.environment.capabilities.promptSuggestionFallback ===
    true;
  const selection = settings.promptSuggestionModelSelection;
  const targets = useTextGenerationTargets({
    environmentId,
    settings,
    providers: [],
    projectId: null,
    selections: [selection],
  });
  const titleModel = settings.textGenerationModelSelection;
  const usable = (id: ProviderInstanceId | null | undefined) =>
    targets.providers.find((provider) => provider.instanceId === id);
  const target = generatorId
    ? usable(generatorId)
    : (usable(titleModel.instanceId) ?? targets.providers[0]);
  // The title model if it is this generator's, else a model that looks cheap.
  const startModel =
    target === undefined
      ? undefined
      : target.instanceId === titleModel.instanceId
        ? titleModel.model
        : (
            target.models.find((model) =>
              /(?:^|[^a-z])(?:haiku|mini|flash|nano)(?:$|[^a-z])/i.test(model.slug),
            ) ?? target.models[0]
          )?.slug;
  const on = selection !== null && usable(selection.instanceId) !== undefined;
  const entry = targets.entries.find((candidate) => candidate.instanceId === selection?.instanceId);
  const choose = (next: ModelSelection | null) =>
    updateSettings(promptSuggestionChoicePatch(settings, next));

  // The same saved address `choose` sends as the one the user saw.
  const destination = on ? selection.instanceId : target?.instanceId;
  const config = destination === undefined ? undefined : settings.textGenerators[destination];
  const host = config === undefined ? "" : textGeneratorHost(config);
  const model = target?.models.find((candidate) => candidate.slug === startModel)?.name;
  const generator = target?.displayName ?? target?.instanceId;

  const hint = on
    ? gt`Sends to ${{ host }}.`
    : target === undefined
      ? gt`Turn on this generator to use it for suggestions.`
      : startModel === undefined || readOnly
        ? null
        : generator === host
          ? gt`Turning this on uses ${{ model: model ?? startModel }} at ${{ host }}.`
          : gt`Turning this on uses ${{ model: model ?? startModel }} from ${{ generator }} at ${{ host }}.`;

  if (!supported || (target === undefined && !generatorId)) return null;
  return (
    <div>
      <div>
        <b>
          <T>Next prompt suggestions for other agents</T>
        </b>
        <span>
          <T>
            For agents that don’t suggest one. Sends the latest messages to the chosen text
            generator, at one extra request per reply.
          </T>
        </span>
        {hint === null ? null : <span id={hintId}>{hint}</span>}
        {on && !settings.promptSuggestionsEnabled ? (
          <span role="status">
            <T>
              Nothing is suggested until{" "}
              <Link
                to="/settings/general"
                hash="prompt-suggestions"
                className="underline underline-offset-2"
              >
                Suggest next prompt
              </Link>{" "}
              is also on.
            </T>
          </span>
        ) : null}
      </div>
      <div>
        {on && !readOnly && entry ? (
          <>
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={targets.entries}
              modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
                settings,
                targets.providers,
                selection.instanceId,
                selection.model,
              )}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onInstanceModelChange={(instanceId, model) =>
                choose(pickModelSelection(selection, instanceId, model))
              }
            />
            <TraitsPicker
              provider={entry.driverKind}
              models={entry.models}
              model={selection.model}
              modelOptions={selection.options ?? []}
              allowPromptInjectedEffort={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onModelOptionsChange={(options) =>
                choose(createModelSelection(selection.instanceId, selection.model, options))
              }
            />
          </>
        ) : null}
        <Switch
          checked={on}
          disabled={readOnly || (!on && startModel === undefined)}
          onCheckedChange={(checked) =>
            choose(
              checked && target !== undefined && startModel !== undefined
                ? createModelSelection(target.instanceId, startModel)
                : null,
            )
          }
          aria-label={gt`Suggest next prompts with a text generator`}
          aria-describedby={hint === null ? undefined : hintId}
        />
      </div>
    </div>
  );
}

function FieldHelp({
  id,
  problem,
  children,
}: {
  readonly id: string;
  readonly problem: string | null;
  readonly children: ReactNode;
}) {
  return (
    <p
      id={id}
      role={problem === null ? undefined : "alert"}
      className={problem === null ? "mh-set-row-note" : "mh-set-agent-problem"}
    >
      {problem ?? children}
    </p>
  );
}

function TextGeneratorModelList({
  models,
  picked,
  onPick,
}: {
  readonly models: ReadonlyArray<TextGeneratorModel>;
  readonly picked: string | null;
  readonly onPick: (model: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const needle = foldSearchText(query.trim());
  const shown = needle
    ? models.filter(
        (model) =>
          foldSearchText(model.id).includes(needle) || foldSearchText(model.name).includes(needle),
      )
    : models;
  return (
    <div className="mh-set-agent-catalog">
      {models.length > 8 ? (
        // Native search inputs clear on Escape even during IME composition.
        <Input
          type="text"
          role="searchbox"
          enterKeyHint="search"
          placeholder={gt`Search models`}
          aria-label={gt`Search models`}
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && (query || event.repeat)) {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }
          }}
        />
      ) : null}
      {shown.length === 0 ? (
        <p className="mh-set-hint">
          {needle
            ? gt`No model matches. Clear the search to see all of them.`
            : gt`The API lists no models.`}
        </p>
      ) : (
        <ul aria-label={gt`Models`}>
          {shown.map((model) => (
            <li key={model.id}>
              <button
                type="button"
                className="s2-b08-pick"
                aria-pressed={picked === model.id}
                onClick={() => onPick(model.id)}
              >
                <span>{model.name}</span>
                {model.name !== model.id ? <code>{model.id}</code> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A saved generator's models, with a refresh that asks the API again. */
function TextGeneratorModelsDialog({
  environmentId,
  saved,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly saved: Saved;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const name = textGeneratorDisplayName(saved.config, messages);
  const result = useTextGeneratorModels(environmentId, saved.id, saved.config);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<{
    readonly model: string;
    readonly error: string | null;
  } | null>(null);
  const refresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    const outcome = await refreshTextGeneratorModels(environmentId, saved.id);
    setRefreshing(false);
    if ("error" in outcome) setRefreshError(outcome.error);
  };
  // Testing is its own request: it sends one tiny prompt and changes no setting.
  const test = async (model: string) => {
    setTesting(true);
    setTested(null);
    const error = await testTextGeneratorModel(environmentId, saved.id, model);
    setTesting(false);
    setTested({ model, error });
  };
  const models = AsyncResult.isSuccess(result) ? result.value : null;
  const error =
    refreshError ??
    (result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, messages) : undefined);
  const testModel = picked !== null && models?.some((model) => model.id === picked) ? picked : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`${{ name }} models`}</DialogTitle>
          <DialogDescription>
            {models === null
              ? error
                ? gt`The model list couldn't load.`
                : gt`Loading the model list.`
              : gt`${plural(
                  { count: models.length },
                  {
                    one: part`${{ count: models.length }} model available. Pick one in a text generation model picker.`,
                    other: part`${{ count: models.length }} models available. Pick one in a text generation model picker.`,
                  },
                )}`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {error ? (
            <p role="alert" className="s2-b08-message" data-tone="bad">
              <span>{gt`Couldn't load ${{ name }} models: ${{ error }}`}</span>
            </p>
          ) : null}
          {models === null ? (
            error ? null : (
              <Spinner tone="muted" />
            )
          ) : (
            <TextGeneratorModelList models={models} picked={testModel} onPick={setPicked} />
          )}
          <p className="s2-b08-status" role="status">
            {testing && testModel ? (
              gt`Testing ${{ model: testModel }} with one short request…`
            ) : tested?.error ? (
              <span className="mh-set-agent-problem">
                {gt`${{ model: tested.model }} didn't answer: ${{ error: tested.error }}`}
              </span>
            ) : tested ? (
              <T>
                <Var>{tested.model}</Var> answered. It works.
              </T>
            ) : models !== null && models.length > 0 ? (
              gt`Pick a model to test it. Nothing is tested until you choose Test.`
            ) : null}
          </p>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            variant="outline"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            <RefreshIcon refreshing={refreshing} />
            {error ? gt`Try again` : gt`Refresh`}
          </Button>
          <Button
            variant="outline"
            aria-busy={testing}
            disabled={testModel === null || testing}
            onClick={() => {
              if (testModel !== null) void test(testModel);
            }}
          >
            <T>Test</T>
          </Button>
          <Button onClick={onClose}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
