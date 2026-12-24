import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useState, type SetStateAction } from "react";
import { ProviderDriverKind, type ServerProviderModel } from "@t3tools/contracts";
import { type CustomModelDefinition, normalizeCustomModelSlug } from "@t3tools/shared/model";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  acceptedReasoningValues,
  DESCRIPTOR_PRESETS_BY_KIND,
  type CustomModelDraft,
  type EditorChoice,
  type EditorDescriptor,
  choiceFromPreset,
  definitionFromDraft,
  descriptorFromPreset,
  resolveDescriptorPreset,
  descriptorsFromCapabilities,
  draftFromDefinition,
  draftPreview,
  emptyEditorChoice,
  emptyEditorDescriptor,
  findDraftProblem,
  type DraftProblem,
} from "./customModelEditor.logic";

const CUSTOM_ID_VALUE = "__custom__";
const START_FROM_NONE = "__none__";

const CUSTOM_MODEL_PLACEHOLDER_BY_KIND: Partial<Record<ProviderDriverKind, string>> = {
  [ProviderDriverKind.make("codex")]: "gpt-6.7-codex-ultra-preview",
  [ProviderDriverKind.make("claudeAgent")]: "claude-sonnet-5",
  [ProviderDriverKind.make("cursor")]: "claude-sonnet-4-6",
  [ProviderDriverKind.make("opencode")]: "openai/gpt-5",
  [ProviderDriverKind.make("pi")]: "anthropic/claude-sonnet-5",
};

interface CustomModelEditorProps {
  readonly instanceId: string;
  readonly driverKind: ProviderDriverKind | null;
  readonly entry: CustomModelDefinition;
  /** Add asks for the model ID; edit keeps the saved one. */
  readonly mode?: "add" | "edit";
  readonly builtInModels: ReadonlyArray<ServerProviderModel>;
  readonly saving?: boolean;
  /** The last save of this draft failed, so its entries are kept for another try. */
  readonly failed?: boolean;
  /** Checks a new model's ID against the models this provider already has. */
  readonly findSlugProblem?: (slug: string) => string | null;
  readonly onSave: (next: CustomModelDefinition) => void;
  readonly onCancel: () => void;
  readonly onDraftChange: () => void;
}

export function CustomModelEditor({
  instanceId,
  driverKind,
  entry,
  mode = "edit",
  builtInModels,
  saving = false,
  failed = false,
  findSlugProblem,
  onSave,
  onCancel,
  onDraftChange,
}: CustomModelEditorProps) {
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState<CustomModelDraft>(() => draftFromDefinition(entry));
  const [problem, setProblem] = useState<DraftProblem | null>(null);
  const [slugProblem, setSlugProblem] = useState<string | null>(null);
  const updateDraft = (next: SetStateAction<CustomModelDraft>) => {
    onDraftChange();
    setDraft(next);
  };
  const presets = (driverKind ? (DESCRIPTOR_PRESETS_BY_KIND[driverKind] ?? []) : []).map((preset) =>
    resolveDescriptorPreset(preset, m),
  );
  const startFromCandidates = builtInModels.filter(
    (model) => (model.capabilities?.optionDescriptors?.length ?? 0) > 0,
  );
  const domId = (suffix: string) => `provider-instance-${instanceId}-custom-model-${suffix}`;
  const isAdding = mode === "add";
  const preview = draftPreview(draft);

  const updateDescriptor = (key: string, patch: Partial<EditorDescriptor>) => {
    setProblem(null);
    updateDraft((current) => ({
      ...current,
      descriptors: current.descriptors.map((descriptor) =>
        descriptor.key === key ? { ...descriptor, ...patch } : descriptor,
      ),
    }));
  };

  const updateChoice = (descriptorKey: string, choiceKey: string, patch: Partial<EditorChoice>) => {
    setProblem(null);
    updateDraft((current) => ({
      ...current,
      descriptors: current.descriptors.map((descriptor) => {
        if (descriptor.key !== descriptorKey) return descriptor;
        return {
          ...descriptor,
          choices: descriptor.choices.map((choice) => {
            if (choice.key === choiceKey) return { ...choice, ...patch };
            return patch.isDefault ? { ...choice, isDefault: false } : choice;
          }),
        };
      }),
    }));
  };

  const removeDescriptor = (key: string) => {
    setProblem(null);
    updateDraft((current) => ({
      ...current,
      descriptors: current.descriptors.filter((descriptor) => descriptor.key !== key),
    }));
  };

  const addDescriptor = (descriptor: EditorDescriptor) => {
    setProblem(null);
    updateDraft((current) => ({ ...current, descriptors: [...current.descriptors, descriptor] }));
  };

  const applyPresetId = (descriptor: EditorDescriptor, value: string | null) => {
    if (value === null) return;
    if (value === CUSTOM_ID_VALUE) {
      updateDescriptor(descriptor.key, { id: "" });
      return;
    }
    const preset = presets.find((candidate) => candidate.id === value);
    if (!preset) return;
    updateDescriptor(descriptor.key, {
      id: preset.id,
      label: preset.label,
      type: preset.type,
      choices: (preset.choices ?? []).map(choiceFromPreset),
      currentBooleanValue: undefined,
      description: undefined,
    });
  };

  const handleStartFrom = (slug: string | null) => {
    if (slug === null || slug === START_FROM_NONE) return;
    const model = startFromCandidates.find((candidate) => candidate.slug === slug);
    if (!model) return;
    setProblem(null);
    updateDraft((current) => ({
      ...current,
      descriptors: descriptorsFromCapabilities(model.capabilities, driverKind),
    }));
  };

  const handleSave = () => {
    if (saving) return;
    const slug = isAdding ? (normalizeCustomModelSlug(draft.slug) ?? "") : draft.slug;
    const foundSlugProblem = isAdding ? (findSlugProblem?.(slug) ?? null) : null;
    setSlugProblem(foundSlugProblem);
    if (foundSlugProblem) {
      document.getElementById(domId("slug"))?.focus();
      return;
    }
    const found = findDraftProblem(draft, m, acceptedReasoningValues(builtInModels, driverKind));
    if (found) {
      setProblem(found);
      return;
    }
    onSave(definitionFromDraft({ ...draft, slug }));
  };

  const idSelectValue = (descriptor: EditorDescriptor) =>
    presets.some((preset) => preset.id === descriptor.id) ? descriptor.id : CUSTOM_ID_VALUE;

  const problemProps = (
    descriptor: EditorDescriptor,
    field: DraftProblem["field"],
    choice?: EditorChoice,
  ) =>
    problem?.descriptorKey === descriptor.key &&
    problem.field === field &&
    problem.choiceKey === choice?.key
      ? { "aria-invalid": true as const, "aria-describedby": domId(`${descriptor.key}-problem`) }
      : {};

  const renderChoice = (descriptor: EditorDescriptor, choice: EditorChoice) => (
    <li key={choice.key}>
      <label>
        <span>{gt({ context: "a choice's stored value" })`Value`}</span>
        <Input
          size="compact"
          value={choice.id}
          onChange={(event) => updateChoice(descriptor.key, choice.key, { id: event.target.value })}
          font="mono"
          spellCheck={false}
          aria-label={gt`Choice value`}
          {...problemProps(descriptor, "choices", choice)}
        />
      </label>
      <label>
        <span>{gt({ context: "noun, display name" })`Label`}</span>
        <Input
          size="compact"
          value={choice.label}
          onChange={(event) =>
            updateChoice(descriptor.key, choice.key, { label: event.target.value })
          }
          aria-label={gt`Choice label`}
        />
      </label>
      <label data-switch="">
        <Switch
          size="sm"
          checked={choice.isDefault}
          onCheckedChange={(checked) =>
            updateChoice(descriptor.key, choice.key, { isDefault: checked })
          }
          aria-label={gt`Default choice`}
        />
        {gt({ context: "marks the default choice" })`Default`}
      </label>
      <Button
        size="icon-xs"
        variant="ghost-destructive"
        aria-label={gt`Remove choice`}
        onClick={() =>
          updateDescriptor(descriptor.key, {
            choices: descriptor.choices.filter((candidate) => candidate.key !== choice.key),
          })
        }
      >
        <XIcon className="size-3.5" />
      </Button>
    </li>
  );

  const renderDescriptor = (descriptor: EditorDescriptor, index: number) => (
    <fieldset key={descriptor.key} className="mh-set-agent-option">
      <legend className="sr-only">{gt`Option ${{ number: index + 1 }}`}</legend>
      <div className="mh-set-agent-option-head">
        <b aria-hidden>{gt`Option ${{ number: index + 1 }}`}</b>
        <Button
          size="icon-xs"
          variant="ghost-destructive"
          aria-label={gt`Remove option ${{ number: index + 1 }}`}
          onClick={() => removeDescriptor(descriptor.key)}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      <div className="mh-set-agent-option-fields">
        <div>
          <span>
            <T>ID</T>
          </span>
          {presets.length > 0 ? (
            <Select
              value={idSelectValue(descriptor)}
              onValueChange={(value) => applyPresetId(descriptor, value)}
            >
              <SelectTrigger
                size="compact"
                className="w-full"
                aria-label={gt`Option id`}
                {...(idSelectValue(descriptor) === CUSTOM_ID_VALUE
                  ? {}
                  : problemProps(descriptor, "id"))}
              >
                <SelectValue>
                  {idSelectValue(descriptor) === CUSTOM_ID_VALUE ? gt`Custom…` : descriptor.id}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {presets.map((preset) => (
                  <SelectItem key={preset.id} value={preset.id}>
                    <span className="flex items-baseline gap-2">
                      <code className="font-mono text-xs">{preset.id}</code>
                      <span className="text-muted-foreground">{preset.label}</span>
                    </span>
                  </SelectItem>
                ))}
                <SelectItem value={CUSTOM_ID_VALUE}>
                  <T>Custom…</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          ) : null}
          {idSelectValue(descriptor) === CUSTOM_ID_VALUE ? (
            <Input
              size="compact"
              value={descriptor.id}
              onChange={(event) => updateDescriptor(descriptor.key, { id: event.target.value })}
              placeholder="optionId"
              font="mono"
              spellCheck={false}
              aria-label={gt`Option id`}
              {...problemProps(descriptor, "id")}
            />
          ) : null}
        </div>
        <label>
          <span>{gt({ context: "noun, display name" })`Label`}</span>
          <Input
            size="compact"
            value={descriptor.label}
            onChange={(event) => updateDescriptor(descriptor.key, { label: event.target.value })}
            aria-label={gt`Option label`}
            dir="auto"
            {...problemProps(descriptor, "label")}
          />
        </label>
        <div>
          <span id={domId(`${descriptor.key}-kind`)}>
            {gt({ context: "noun, type of model option" })`Kind`}
          </span>
          <Select
            value={descriptor.type}
            onValueChange={(value) =>
              updateDescriptor(descriptor.key, { type: value === "boolean" ? "boolean" : "select" })
            }
          >
            <SelectTrigger
              size="compact"
              className="w-full"
              aria-labelledby={domId(`${descriptor.key}-kind`)}
            >
              <SelectValue>
                {descriptor.type === "boolean"
                  ? gt({ context: "noun, on/off option type" })`Toggle`
                  : gt`Choices`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="select">
                <T>Choices</T>
              </SelectItem>
              <SelectItem value="boolean">
                {gt({ context: "noun, on/off option type" })`Toggle`}
              </SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>
      {descriptor.type === "select" ? (
        <div className="mh-set-agent-choices">
          <ul>{descriptor.choices.map((choice) => renderChoice(descriptor, choice))}</ul>
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-describedby={problemProps(descriptor, "choices")["aria-describedby"]}
            onClick={() =>
              updateDescriptor(descriptor.key, {
                choices: [...descriptor.choices, emptyEditorChoice()],
              })
            }
          >
            <PlusIcon className="size-3" />
            <T>Add choice</T>
          </Button>
        </div>
      ) : null}
      {problem?.descriptorKey === descriptor.key ? (
        <p id={domId(`${descriptor.key}-problem`)} role="alert" className="mh-set-agent-problem">
          {problem.message}
        </p>
      ) : null}
    </fieldset>
  );

  return (
    <form
      noValidate
      className="s2-b06-editor"
      data-stage2="B06"
      aria-label={isAdding ? gt`Add custom model` : gt`Edit ${{ name: entry.name || entry.slug }}`}
      onSubmit={(event) => {
        event.preventDefault();
        handleSave();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      {isAdding ? (
        <div className="mh-set-agent-field">
          <label htmlFor={domId("slug")}>
            <T>Model ID</T>
          </label>
          <Input
            id={domId("slug")}
            size="sm"
            font="mono"
            autoFocus
            readOnly={saving}
            value={draft.slug}
            onChange={(event) => {
              setSlugProblem(null);
              updateDraft((current) => ({ ...current, slug: event.target.value }));
            }}
            placeholder={driverKind ? CUSTOM_MODEL_PLACEHOLDER_BY_KIND[driverKind] : "model-slug"}
            spellCheck={false}
            autoComplete="off"
            aria-describedby={slugProblem ? domId("slug-error") : domId("slug-help")}
            aria-invalid={slugProblem !== null || undefined}
          />
          {slugProblem ? (
            <p id={domId("slug-error")} role="alert" className="mh-set-agent-problem">
              {slugProblem}
            </p>
          ) : (
            <p id={domId("slug-help")} className="mh-set-row-note">
              <T>The name the provider's own tool uses for the model.</T>
            </p>
          )}
        </div>
      ) : (
        <p className="s2-b06-editor-id">
          <span>
            <T>Model ID</T>
          </span>{" "}
          <code>{entry.slug}</code>
        </p>
      )}

      <div className="mh-set-agent-field">
        <label htmlFor={domId("name")}>
          <T>Model name</T>
        </label>
        <Input
          id={domId("name")}
          size="sm"
          className="w-full max-w-72"
          autoFocus={!isAdding}
          value={draft.name}
          onChange={(event) => updateDraft((current) => ({ ...current, name: event.target.value }))}
          placeholder={draft.slug}
          spellCheck={false}
          autoComplete="off"
        />
      </div>

      <div className="mh-set-agent-field">
        <div className="mh-set-agent-option-head">
          <b>
            <T>Options in the composer</T>
          </b>
          {startFromCandidates.length > 0 ? (
            <Select value={START_FROM_NONE} onValueChange={handleStartFrom}>
              <SelectTrigger
                size="compact"
                className="w-auto"
                aria-label={gt`Copy options from a built-in model`}
              >
                <SelectValue>
                  <T>Copy from a model</T>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {startFromCandidates.map((model) => (
                  <SelectItem key={model.slug} value={model.slug}>
                    {model.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </div>
        {draft.descriptors.length === 0 ? (
          <p className="mh-set-row-note">
            <T>None of its own. The composer offers the provider's usual options.</T>
          </p>
        ) : null}
        {draft.descriptors.map(renderDescriptor)}
        <div className="mh-set-agent-editor-add">
          {presets
            .filter(
              (preset) => !draft.descriptors.some((descriptor) => descriptor.id === preset.id),
            )
            .map((preset) => (
              <Button
                key={preset.id}
                type="button"
                size="xs"
                variant="outline"
                onClick={() => addDescriptor(descriptorFromPreset(preset))}
              >
                <PlusIcon className="size-3" />
                {preset.label}
              </Button>
            ))}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => addDescriptor(emptyEditorDescriptor())}
          >
            <PlusIcon className="size-3" />
            <T>Custom option</T>
          </Button>
        </div>
      </div>

      <section className="s2-b06-preview" aria-labelledby={domId("preview")}>
        <h5 id={domId("preview")}>
          <T>What the composer sends</T>
        </h5>
        <dl>
          {preview.map((row, index) => (
            <div key={index === 0 ? "model" : draft.descriptors[index - 1]?.key}>
              <dt>
                <code>{row.key}</code>
              </dt>
              <dd>
                {row.value === null ? (
                  <span>{gt`The provider's default unless one is chosen`}</span>
                ) : (
                  <code>{row.value}</code>
                )}
                {row.allowed.length > 0 ? (
                  <small>{gt`Allowed: ${{ values: row.allowed.join(", ") }}`}</small>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {failed ? (
        <p role="alert" className="s2-b06-message" data-tone="bad">
          <TriangleAlertIcon className="size-3.5" aria-hidden />
          <span>{gt`This model wasn't saved. Your entries are kept, so you can try again.`}</span>
        </p>
      ) : null}

      <div className="mh-set-agent-editor-end">
        <Button type="submit" size="sm" disabled={saving}>
          {isAdding
            ? gt({ context: "verb, adds a custom model" })`Add`
            : gt({ context: "verb" })`Save`}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
      </div>
    </form>
  );
}
