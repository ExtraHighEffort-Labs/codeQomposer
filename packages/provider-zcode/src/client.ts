import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { ZCodeSettings } from "./settings.ts";

const TILE =
  "M14 0H50A14 14 0 0 1 64 14V50A14 14 0 0 1 50 64H14A14 14 0 0 1 0 50V14A14 14 0 0 1 14 0Z";
const PROMPT = "M10 16H36V24L22.5 40H36V48H9V40L22.5 24H10ZM40 42H56V48H40Z";

export const zcodeClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("zcode"),
  label: "ZCode",
  settingsSchema: ZCodeSettings,
  managedRuntime: true,
  icon: {
    viewBox: "0 0 64 64",
    fill: { light: "#E11D48", dark: "#E11D48" },
    paths: [
      // The letter is a hole in the tile, so a monochrome icon still shows it.
      { d: `${TILE}${PROMPT}`, fillRule: "evenodd" },
      { d: PROMPT, fill: { light: "#FFFFFF", dark: "#FFFFFF" } },
    ],
  },
});
