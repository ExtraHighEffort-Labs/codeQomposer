import { describe, expect, it } from "vite-plus/test";

import { resolveWebLocaleSelection } from "./locales";

describe("resolveWebLocaleSelection", () => {
  it.each([
    ["system", ["zh-TW", "en-GB"], "en", undefined],
    ["de", ["en-US"], "en", undefined],
  ] as const)("%s with browser languages %j", (language, browserLocales, catalog, formatting) => {
    expect(resolveWebLocaleSelection(language, browserLocales)).toEqual({
      catalogLocale: catalog,
      formattingLocale: formatting,
    });
  });

  it("stays in English when the desktop OS uses another language", () => {
    expect(resolveWebLocaleSelection("system", ["en-US", "fr"], ["fr-FR", "fr"])).toEqual({
      catalogLocale: "en",
      formattingLocale: undefined,
    });
  });
});
