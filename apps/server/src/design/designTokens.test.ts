import { describe, expect, it } from "@effect/vitest";
import { DesignStarterId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { loadDesignStarter } from "./designStarters.ts";
import { readDesignTokens, setDesignTokens } from "./designTokens.ts";

const CSS = `/* :root { --no: 1px; } */
:root {
  --accent: #2f6feb; /* brand; main */
  --icon: url("data:image/svg+xml;utf8,<svg/>}");
  --radius: 8px;
  --font-display: Georgia, serif;
  --font-size: 16px;
  --motion: 150ms;
  --turn: 45deg;
}
.card { --radius: 2px; }
@media (prefers-color-scheme: dark) { :root { --accent: #000; } }
`;

describe("design tokens", () => {
  it("reads the root values and says what kind each is", () => {
    expect(readDesignTokens(CSS).map(({ name, value, kind }) => [name, value, kind])).toEqual([
      ["--accent", "#2f6feb", "color"],
      ["--icon", 'url("data:image/svg+xml;utf8,<svg/>}")', "other"],
      ["--radius", "8px", "length"],
      ["--font-display", "Georgia, serif", "font"],
      ["--font-size", "16px", "length"],
      ["--motion", "150ms", "other"],
      ["--turn", "45deg", "other"],
    ]);
  });

  it("says which tokens the page uses, also through another variable", () => {
    const css = `:root {
  --accent: #2f6feb;
  --accent-hover: color-mix(in oklab, var(--accent), black 8%);
  --radius: 8px;
  --radius-sm: 4px;
  --gap: 16px;
  --font: "Inter", sans-serif;
  --spare: var(--gap);
}`;
    const page = `<style>
:root { --radius: 10px; --corner: var(--radius-sm); }
.card--wide:hover { background: var(--accent-hover); border-radius: var(--radius); }
.chip { border-radius: var(--corner, 2px); }
</style><p style="--own: 1px; font-family: var( --font )">One</p>`;
    expect(readDesignTokens(css, page).flatMap(({ name, used }) => (used ? [name] : []))).toEqual([
      "--accent",
      "--accent-hover",
      "--radius-sm",
      "--font",
    ]);
  });

  it.effect("every size a starter offers changes the page it comes with", () =>
    Effect.gen(function* () {
      for (const starter of DesignStarterId.literals) {
        const files = yield* loadDesignStarter(starter);
        const unused = readDesignTokens(files["tokens.css"], files["index.html"]).flatMap(
          ({ name, used }) =>
            /^--(?:text|space|section|radius|container)-/.test(name) && !used ? [name] : [],
        );
        expect(unused, starter).toEqual([]);
      }
    }),
  );

  it("changes only the named root values", () => {
    expect(
      setDesignTokens(CSS, [
        { name: "--radius", value: "0px" },
        { name: "--accent", value: "oklch(60% 0.2 30)" },
      ]),
    ).toBe(CSS.replace("#2f6feb", "oklch(60% 0.2 30)").replace("--radius: 8px", "--radius: 0px"));
  });

  it("refuses a missing token and a value that would swallow what follows", () => {
    expect(setDesignTokens(CSS, [{ name: "--missing", value: "1px" }])).toBeNull();
    for (const value of ["url(", '"', "1px /*", "1px\\", " "]) {
      expect(setDesignTokens(CSS, [{ name: "--accent", value }]), value).toBeNull();
    }
  });
});
