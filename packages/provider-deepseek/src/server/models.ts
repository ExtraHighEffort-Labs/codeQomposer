import {
  type ModelCapabilities,
  type ProviderOptionDescriptor,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  buildBooleanOptionDescriptor,
  buildSelectOptionDescriptor,
  providerModelsFromSettings,
} from "@t3tools/provider-core/server/snapshotProbe";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { DeepSeekHarnessSettings } from "../settings.ts";
import { PERMISSION_CHOICES, PERMISSIONS_OPTION_ID } from "./permissions.ts";

/** New threads select this slug. It stands for the model Harness starts with. */
export const DEFAULT_MODEL_SLUG = "default";
export const MODEL_OPTION_ID = "model";
export const MODE_OPTION_ID = "mode";
export const DEFAULT_MODE = "default";
export const FLASH_MODEL = "deepseek-flash";
export const PRO_MODEL = "deepseek-v4-pro";
const REASONING_OPTION_ID = "thought_level";
const TEAMWORK_OPTION_ID = "teamwork";

interface Choice {
  readonly value: string;
  readonly name: string;
}

export interface DeepSeekCatalog {
  readonly defaultModel: string;
  readonly models: ReadonlyArray<Choice>;
  readonly reasoning: {
    readonly current: string | undefined;
    readonly levels: ReadonlyArray<Choice>;
  };
  readonly teamwork: boolean;
}

/** What Harness offers before a session has said so itself. */
export const BUILT_IN_CATALOG: DeepSeekCatalog = {
  defaultModel: FLASH_MODEL,
  models: [
    { value: FLASH_MODEL, name: "DeepSeek V4.1 Flash" },
    { value: PRO_MODEL, name: "DeepSeek V4 Pro" },
  ],
  reasoning: {
    current: "high",
    levels: [
      { value: "off", name: "Off" },
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
      { value: "max", name: "Max" },
    ],
  },
  teamwork: true,
};

const SessionSetup = Schema.Struct({
  configOptions: Schema.Array(
    Schema.Struct({
      configId: Schema.String,
      type: Schema.String,
      currentValue: Schema.optionalKey(Schema.Unknown),
      options: Schema.optionalKey(
        Schema.Array(Schema.Struct({ value: Schema.String, name: Schema.String })),
      ),
    }),
  ),
});
const decodeSessionSetup = Schema.decodeUnknownOption(SessionSetup);

/** Reads the answer to `session/new`, or undefined when it lists no model. */
export function catalogFromSession(answer: unknown): DeepSeekCatalog | undefined {
  const setup = Option.getOrUndefined(decodeSessionSetup(answer));
  const select = (id: string) => {
    const option = setup?.configOptions.find((entry) => entry.configId === id);
    const choices = (option?.options ?? []).flatMap(({ value, name }) =>
      value.trim() ? [{ value: value.trim(), name: name.trim() || value.trim() }] : [],
    );
    const current = typeof option?.currentValue === "string" ? option.currentValue : undefined;
    return { choices, current };
  };
  const models = select(MODEL_OPTION_ID);
  const defaultModel = models.current ?? models.choices[0]?.value;
  if (defaultModel === undefined || models.choices.length === 0) return undefined;
  const reasoning = select(REASONING_OPTION_ID);
  return {
    defaultModel,
    models: models.choices,
    reasoning: { current: reasoning.current, levels: reasoning.choices },
    teamwork:
      setup?.configOptions.some((option) => option.configId === TEAMWORK_OPTION_ID) === true,
  };
}

function optionDescriptors(catalog: DeepSeekCatalog): ReadonlyArray<ProviderOptionDescriptor> {
  const { reasoning } = catalog;
  return [
    ...(reasoning.levels.length < 2
      ? []
      : [
          {
            ...buildSelectOptionDescriptor({
              id: REASONING_OPTION_ID,
              label: "Reasoning",
              options: reasoning.levels.map((level) => ({
                value: level.value,
                label: level.name,
                isDefault: level.value === reasoning.current,
              })),
            }),
            role: "reasoning" as const,
          },
        ]),
    buildSelectOptionDescriptor({
      id: PERMISSIONS_OPTION_ID,
      label: "Harness permissions",
      description: "Can only narrow the access mode of the conversation.",
      options: PERMISSION_CHOICES,
    }),
    ...(catalog.teamwork
      ? [
          buildBooleanOptionDescriptor({
            id: TEAMWORK_OPTION_ID,
            label: "Agent teamwork",
            description:
              "Harness agents share a task board and work in the same folder. This can use more tokens.",
            currentValue: false,
          }),
        ]
      : []),
  ];
}

/**
 * The picker's list. `discovered` are the ids that open conversations reported, since Harness
 * only looks for further models once one runs.
 */
export function deepSeekModels(
  settings: Pick<DeepSeekHarnessSettings, "customModels">,
  catalog: DeepSeekCatalog,
  discovered: ReadonlyArray<Choice> = [],
): ReadonlyArray<ServerProviderModel> {
  const capabilities: ModelCapabilities = createModelCapabilities({
    optionDescriptors: optionDescriptors(catalog),
  });
  const known = new Set(catalog.models.map((model) => model.value));
  const choices = [...catalog.models, ...discovered.filter((model) => !known.has(model.value))];
  const listed = choices.map(({ value, name }): ServerProviderModel =>
    value === catalog.defaultModel
      ? {
          slug: DEFAULT_MODEL_SLUG,
          name,
          aliases: [value],
          isCustom: false,
          isDefault: true,
          capabilities,
        }
      : { slug: value, name, isCustom: false, capabilities },
  );
  return providerModelsFromSettings(
    listed.some((model) => model.slug === DEFAULT_MODEL_SLUG)
      ? listed
      : [
          {
            slug: DEFAULT_MODEL_SLUG,
            name: "DeepSeek default",
            isCustom: false,
            isDefault: true,
            capabilities,
          },
          ...listed,
        ],
    settings.customModels,
    capabilities,
  );
}

/** Harness replaces a picture with a placeholder for a model that reads text only. */
export const isTextOnlyModel = (model: string) => model === PRO_MODEL;
