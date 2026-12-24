import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { resolveInterfaceFontSize } from "./appearanceFonts";

describe("resolveInterfaceFontSize", () => {
  it.each([
    { name: "a saved default follows Compact", settings: {}, finePointer: true, size: 14 },
    { name: "touch keeps full size", settings: {}, finePointer: false, size: 16 },
    {
      name: "Comfortable keeps full size",
      settings: { interfaceDensity: "comfortable" },
      finePointer: true,
      size: 16,
    },
    {
      name: "a size picked before the marker existed stays",
      settings: { fontSizeInterface: 18 },
      finePointer: true,
      size: 18,
    },
    {
      name: "16 stays once it was picked",
      settings: { fontSizeInterface: 16, fontSizeInterfaceChosen: true },
      finePointer: true,
      size: 16,
    },
  ] as const)("$name", ({ settings, finePointer, size }) => {
    expect(resolveInterfaceFontSize({ ...DEFAULT_CLIENT_SETTINGS, ...settings }, finePointer)).toBe(
      size,
    );
  });
});
