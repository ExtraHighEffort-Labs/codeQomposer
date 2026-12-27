import {
  type ModelCapabilities,
  ProviderDriverKind,
  type ProviderOptionDescriptor,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import { type CustomModelDefinition, createModelCapabilities } from "@t3tools/shared/model";
import { mSource, msg, type M, type Msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export interface EditorChoice {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly isDefault: boolean;
  readonly description?: string;
}

export interface EditorDescriptor {
  readonly key: string;
  readonly type: "select" | "boolean";
  readonly id: string;
  readonly label: string;
  readonly choices: ReadonlyArray<EditorChoice>;
  readonly currentBooleanValue?: boolean | undefined;
  readonly description?: string | undefined;
  readonly group?: string | undefined;
}

export interface CustomModelDraft {
  readonly slug: string;
  readonly name: string;
  readonly descriptors: ReadonlyArray<EditorDescriptor>;
}

/** `Label` is `string` once the labels are resolved; the table below holds `msg()` messages. */
export interface DescriptorPreset<Label = string> {
  readonly id: string;
  readonly label: Label;
  readonly type: "select" | "boolean";
  readonly choices?: ReadonlyArray<{ id: string; label: Label; isDefault?: boolean }>;
}

const EFFORT_CHOICES = [
  { id: "low", label: msg({ context: "reasoning level" })`Low` },
  { id: "medium", label: msg({ context: "reasoning level" })`Medium`, isDefault: true },
  { id: "high", label: msg({ context: "reasoning level" })`High` },
  { id: "xhigh", label: msg({ context: "reasoning level" })`Extra High` },
] as const;

export const DESCRIPTOR_PRESETS_BY_KIND: Partial<
  Record<ProviderDriverKind, ReadonlyArray<DescriptorPreset<string | Msg>>>
> = {
  [ProviderDriverKind.make("codex")]: [
    {
      id: "reasoningEffort",
      label: msg({ context: "model option name" })`Reasoning`,
      type: "select",
      choices: EFFORT_CHOICES,
    },
    {
      id: "serviceTier",
      label: msg({ context: "model option name" })`Speed`,
      type: "select",
      choices: [
        { id: "default", label: msg({ context: "speed tier" })`Standard`, isDefault: true },
        { id: "fast", label: msg({ context: "speed tier" })`Fast` },
      ],
    },
  ],
  [ProviderDriverKind.make("claudeAgent")]: [
    {
      id: "effort",
      label: msg({ context: "model option name" })`Reasoning`,
      type: "select",
      choices: [
        { id: "low", label: msg({ context: "reasoning level" })`Low` },
        { id: "medium", label: msg({ context: "reasoning level" })`Medium` },
        { id: "high", label: msg({ context: "reasoning level" })`High`, isDefault: true },
        { id: "xhigh", label: msg({ context: "reasoning level" })`Extra High` },
        { id: "max", label: msg({ context: "reasoning level" })`Max` },
      ],
    },
    { id: "fastMode", label: msg({ context: "model option name" })`Fast Mode`, type: "boolean" },
    { id: "thinking", label: msg({ context: "model option name" })`Thinking`, type: "boolean" },
  ],
  [ProviderDriverKind.make("cursor")]: [
    {
      id: "reasoning",
      label: msg({ context: "model option name" })`Reasoning`,
      type: "select",
      choices: EFFORT_CHOICES,
    },
    { id: "fastMode", label: msg({ context: "model option name" })`Fast Mode`, type: "boolean" },
    { id: "thinking", label: msg({ context: "model option name" })`Thinking`, type: "boolean" },
  ],
  [ProviderDriverKind.make("pi")]: [
    {
      id: "thinking",
      label: msg({ context: "model option name" })`Thinking`,
      type: "select",
      choices: [
        { id: "off", label: msg({ context: "reasoning level" })`Off` },
        { id: "minimal", label: msg({ context: "reasoning level" })`Minimal` },
        { id: "low", label: msg({ context: "reasoning level" })`Low` },
        { id: "medium", label: msg({ context: "reasoning level" })`Medium`, isDefault: true },
        { id: "high", label: msg({ context: "reasoning level" })`High` },
        { id: "xhigh", label: msg({ context: "reasoning level" })`Extra High` },
        { id: "max", label: msg({ context: "reasoning level" })`Max` },
      ],
    },
  ],
  [ProviderDriverKind.make("opencode")]: [
    {
      id: "variant",
      label: msg({ context: "model option name" })`Reasoning`,
      type: "select",
      choices: EFFORT_CHOICES,
    },
    {
      id: "agent",
      label: msg({ context: "model option name" })`Agent`,
      type: "select",
      choices: [
        { id: "build", label: msg({ context: "OpenCode agent name" })`Build`, isDefault: true },
        { id: "plan", label: msg({ context: "OpenCode agent name" })`Plan` },
      ],
    },
  ],
};

let nextKey = 0;
function newEditorKey(): string {
  nextKey += 1;
  return `k${nextKey}`;
}

/** A preset with its labels in the UI language, which is what the editor copies into a model. */
export function resolveDescriptorPreset(
  preset: DescriptorPreset<string | Msg>,
  resolve: M = mSource,
): DescriptorPreset {
  const { choices, ...rest } = preset;
  return {
    ...rest,
    label: resolve(preset.label),
    ...(choices
      ? { choices: choices.map((choice) => ({ ...choice, label: resolve(choice.label) })) }
      : {}),
  };
}

export function choiceFromPreset(choice: {
  id: string;
  label: string;
  isDefault?: boolean;
}): EditorChoice {
  return { key: newEditorKey(), id: choice.id, label: choice.label, isDefault: !!choice.isDefault };
}

export function descriptorFromPreset(preset: DescriptorPreset): EditorDescriptor {
  return {
    key: newEditorKey(),
    type: preset.type,
    id: preset.id,
    label: preset.label,
    choices: (preset.choices ?? []).map(choiceFromPreset),
  };
}

export function emptyEditorDescriptor(): EditorDescriptor {
  return { key: newEditorKey(), type: "select", id: "", label: "", choices: [] };
}

export function emptyEditorChoice(): EditorChoice {
  return { key: newEditorKey(), id: "", label: "", isDefault: false };
}

/** Custom entries lack runtime profiles for prompt-injected choices, so do not store them as ordinary
 * options. */
function descriptorToEditor(descriptor: ProviderOptionDescriptor): EditorDescriptor {
  const promptInjected = new Set(
    descriptor.type === "select" ? (descriptor.promptInjectedValues ?? []) : [],
  );
  const choices =
    descriptor.type === "select"
      ? descriptor.options.filter((option) => !promptInjected.has(option.id))
      : [];
  const defaultChoice =
    choices.find((option) => option.id === descriptor.currentValue) ??
    choices.find((option) => option.isDefault);
  return {
    key: newEditorKey(),
    type: descriptor.type,
    id: descriptor.id,
    label: descriptor.label,
    ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
    ...(descriptor.group !== undefined ? { group: descriptor.group } : {}),
    ...(descriptor.type === "boolean" && descriptor.currentValue !== undefined
      ? { currentBooleanValue: descriptor.currentValue }
      : {}),
    choices: choices.map((option) => ({
      key: newEditorKey(),
      id: option.id,
      label: option.label,
      ...(option.description !== undefined ? { description: option.description } : {}),
      isDefault: option === defaultChoice,
    })),
  };
}

export function draftFromDefinition(entry: CustomModelDefinition): CustomModelDraft {
  return {
    slug: entry.slug,
    name: entry.name === entry.slug ? "" : entry.name,
    descriptors: (entry.capabilities?.optionDescriptors ?? []).map(descriptorToEditor),
  };
}

/** Claude context choices require runtime suffix mappings that custom entries do not carry. */
export function descriptorsFromCapabilities(
  capabilities: ModelCapabilities | null | undefined,
  driverKind: ProviderDriverKind | null,
): EditorDescriptor[] {
  return (capabilities?.optionDescriptors ?? [])
    .filter((descriptor) => driverKind !== "claudeAgent" || descriptor.id !== "contextWindow")
    .map(descriptorToEditor);
}

export interface DraftProblem {
  /** The option it is about. */
  readonly descriptorKey: string;
  readonly field: "id" | "label" | "choices";
  /** The choice it is about, when one of them is. */
  readonly choiceKey?: string;
  readonly message: string;
}

/**
 * Effort values a custom model may offer, by option id: what this account's models report, or the
 * driver's preset when none report that option. Prompt-injected values have no runtime profile.
 */
export function acceptedReasoningValues(
  builtInModels: ReadonlyArray<Pick<ServerProviderModel, "capabilities">>,
  driverKind: ProviderDriverKind | null,
): ReadonlyMap<string, ReadonlySet<string>> {
  const accepted = new Map<string, Set<string>>();
  for (const model of builtInModels) {
    for (const descriptor of model.capabilities?.optionDescriptors ?? []) {
      if (descriptor.type !== "select" || !isReasoningControl(descriptor)) continue;
      const promptInjected = new Set(descriptor.promptInjectedValues ?? []);
      const values = accepted.get(descriptor.id) ?? new Set<string>();
      for (const option of descriptor.options) {
        if (!promptInjected.has(option.id)) values.add(option.id);
      }
      accepted.set(descriptor.id, values);
    }
  }
  const presets = driverKind ? (DESCRIPTOR_PRESETS_BY_KIND[driverKind] ?? []) : [];
  for (const preset of presets) {
    const choices = preset.choices ?? [];
    if (preset.type !== "select" || accepted.has(preset.id)) continue;
    if (!isReasoningControl({ id: preset.id, label: preset.id, type: "select", options: [] }))
      continue;
    accepted.set(preset.id, new Set(choices.map((choice) => choice.id)));
  }
  return accepted;
}

export interface DraftPreviewRow {
  readonly key: string;
  /** JSON of what is sent when nothing else is chosen; null leaves it to the provider. */
  readonly value: string | null;
  readonly allowed: ReadonlyArray<string>;
}

/** What the composer sends for this draft, keyed by the option ids the adapter reads. */
export function draftPreview(draft: CustomModelDraft): DraftPreviewRow[] {
  return [
    { key: "model", value: JSON.stringify(draft.slug.trim()), allowed: [] },
    ...draft.descriptors.map((descriptor): DraftPreviewRow => {
      if (descriptor.type === "boolean") {
        return {
          key: descriptor.id.trim(),
          value:
            descriptor.currentBooleanValue === undefined
              ? null
              : String(descriptor.currentBooleanValue),
          allowed: ["true", "false"],
        };
      }
      const fallback = descriptor.choices.find((choice) => choice.isDefault)?.id.trim();
      return {
        key: descriptor.id.trim(),
        value: fallback ? JSON.stringify(fallback) : null,
        allowed: descriptor.choices.map((choice) => choice.id.trim()).filter(Boolean),
      };
    }),
  ];
}

export function findDraftProblem(
  draft: CustomModelDraft,
  resolve: MessageResolver = mSource,
  accepted: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): DraftProblem | null {
  const seenIds = new Set<string>();
  for (const [index, descriptor] of draft.descriptors.entries()) {
    const position = index + 1;
    const problem = (
      field: DraftProblem["field"],
      message: string,
      choice?: EditorChoice,
    ): DraftProblem => ({
      descriptorKey: descriptor.key,
      field,
      message,
      ...(choice ? { choiceKey: choice.key } : {}),
    });
    const id = descriptor.id.trim();
    if (!id) return problem("id", resolve(msg`Option ${{ position }} needs an id.`));
    if (seenIds.has(id))
      return problem("id", resolve(msg`Option ${{ position }}: id "${{ id }}" is used twice.`));
    seenIds.add(id);
    if (!descriptor.label.trim())
      return problem("label", resolve(msg`Option ${{ position }} needs a label.`));
    if (descriptor.type !== "select") continue;
    if (descriptor.choices.length === 0)
      return problem("choices", resolve(msg`Option ${{ position }} needs at least one choice.`));
    const seenChoices = new Set<string>();
    for (const choice of descriptor.choices) {
      const choiceId = choice.id.trim();
      if (!choiceId)
        return problem(
          "choices",
          resolve(msg`Option ${{ position }} has a choice without a value.`),
          choice,
        );
      if (seenChoices.has(choiceId)) {
        return problem(
          "choices",
          resolve(msg`Option ${{ position }}: choice "${{ choiceId }}" is used twice.`),
          choice,
        );
      }
      seenChoices.add(choiceId);
    }
    const allowed = accepted.get(id);
    const rejected =
      allowed && allowed.size > 0
        ? descriptor.choices.find((choice) => !allowed.has(choice.id.trim()))
        : undefined;
    if (allowed && rejected) {
      return problem(
        "choices",
        resolve(
          msg`Option ${{ position }}: this provider doesn't accept "${{ choiceId: rejected.id.trim() }}". It accepts ${{ values: [...allowed].join(", ") }}.`,
        ),
        rejected,
      );
    }
  }
  return null;
}

export function definitionFromDraft(draft: CustomModelDraft): CustomModelDefinition {
  const descriptors: ProviderOptionDescriptor[] = draft.descriptors.map((descriptor) => {
    const id = descriptor.id.trim();
    const label = descriptor.label.trim();
    if (descriptor.type === "boolean") {
      return {
        id,
        label,
        type: "boolean",
        ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
        ...(descriptor.group !== undefined ? { group: descriptor.group } : {}),
        ...(descriptor.currentBooleanValue !== undefined
          ? { currentValue: descriptor.currentBooleanValue }
          : {}),
      };
    }
    const options = descriptor.choices.map((choice) => ({
      id: choice.id.trim(),
      label: choice.label.trim() || choice.id.trim(),
      ...(choice.description !== undefined ? { description: choice.description } : {}),
      ...(choice.isDefault ? { isDefault: true } : {}),
    }));
    const currentValue = options.find((option) => option.isDefault)?.id;
    return {
      id,
      label,
      type: "select",
      ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
      ...(descriptor.group !== undefined ? { group: descriptor.group } : {}),
      options,
      ...(currentValue ? { currentValue } : {}),
    };
  });
  const name = draft.name.trim();
  return {
    slug: draft.slug,
    name: name || draft.slug,
    capabilities:
      descriptors.length > 0 ? createModelCapabilities({ optionDescriptors: descriptors }) : null,
  };
}
