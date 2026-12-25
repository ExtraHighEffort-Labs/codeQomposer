import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { DeepSeekHarnessSettings } from "./settings.ts";

const teal = { light: "#0E9F8A", dark: "#58E8CE" };

export const deepSeekHarnessClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("deepseekHarness"),
  label: "DeepSeek Harness",
  modelFamilies: ["DeepSeek "],
  settingsSchema: DeepSeekHarnessSettings,
  managedRuntime: true,
  icon: {
    viewBox: "0 0 80 80",
    fill: { light: "#0B1425", dark: "#F0F6FF" },
    paths: [
      {
        d: "M7 18.5L15 18.5C16.79 18.5 17.9 19.47 19.97 22.87C22.05 26.27 24.06 31.3 27.03 35.96C30.01 40.62 34.98 45.49 42 45.5L70 45.5A5.5 5.5 0 0 0 70 34.5L42 34.5C39.7 34.5 38.44 33.38 36.3 30.04C34.16 26.69 32.17 21.73 29.36 17.13C26.54 12.53 21.87 7.51 15 7.5L7 7.5A5.5 5.5 0 0 0 7 18.5Z",
        fill: teal,
      },
      {
        d: "M7 72.5L15 72.5C19.92 72.49 24.15 70.09 26.97 67.17C29.79 64.25 31.65 60.88 33.33 57.75C35.01 54.62 36.51 51.7 37.94 49.75A5.5 5.5 0 0 0 29.06 43.25C26.82 46.31 25.21 49.6 23.64 52.55C22.06 55.49 20.5 58.04 19.06 59.53C17.63 61.01 16.74 61.5 15 61.5L7 61.5A5.5 5.5 0 0 0 7 72.5Z",
        fill: teal,
      },
      {
        d: "M46.11 21.89L64.22 40L46.11 58.11A5.5 5.5 0 0 0 53.89 65.89L75.89 43.89A5.5 5.5 0 0 0 75.89 36.11L53.89 14.11A5.5 5.5 0 0 0 46.11 21.89Z",
      },
    ],
  },
});
