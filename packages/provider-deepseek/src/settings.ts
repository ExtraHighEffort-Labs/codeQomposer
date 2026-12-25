import {
  CustomModelSetting,
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
  TrimmedString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Empty paths mean automatic: codeQomposer finds an installation or uses its own download. */
export const DeepSeekHarnessSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    allowApiKeyBilling: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({
        title: "Allow API key billing",
        description:
          "Lets DeepSeek Harness use a DeepSeek API key when there is one. API keys are charged for every request, separately from your DeepSeek account. Leave this off to use only your account.",
        providerSettingsForm: { control: "switch", clearWhenEmpty: "omit" },
      }),
    ),
    binaryPath: makeBinaryPathSetting("").pipe(
      Schema.annotateKey({
        title: "Adapter path",
        description:
          "Use your own copy of the deepseek-harness-acp adapter. Leave empty to let codeQomposer choose.",
        providerSettingsForm: { placeholder: "Automatic", clearWhenEmpty: "omit" },
      }),
    ),
    harnessPath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "DeepSeek Harness folder",
        description:
          "Use your own copy of the @deepseek-ai/dsh package folder. Leave empty to let codeQomposer choose.",
        providerSettingsForm: { placeholder: "Automatic", clearWhenEmpty: "omit" },
      }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "DSH_HOME path",
        description: "Folder that holds the DeepSeek sign-in, settings, and conversations.",
        providerSettingsForm: { placeholder: "~/.dsh", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["allowApiKeyBilling", "homePath", "harnessPath", "binaryPath"],
  },
);
export type DeepSeekHarnessSettings = typeof DeepSeekHarnessSettings.Type;
