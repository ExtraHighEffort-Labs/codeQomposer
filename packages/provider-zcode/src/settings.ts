import { makeBinaryPathSetting, makeProviderSettingsSchema } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const ZCodeSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    // Empty means automatic: codeQomposer finds an installation or uses its own download.
    binaryPath: makeBinaryPathSetting("").pipe(
      Schema.annotateKey({
        title: "Adapter path",
        description: "Use your own copy of zcode-acp.exe. Leave empty to let codeQomposer choose.",
        providerSettingsForm: { placeholder: "Automatic", clearWhenEmpty: "omit" },
      }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type ZCodeSettings = typeof ZCodeSettings.Type;
