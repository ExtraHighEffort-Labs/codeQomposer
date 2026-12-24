import { describe, expect, it } from "vite-plus/test";

import { sanitizeThreadTitle } from "./textGenerationUtils.ts";

describe("sanitizeThreadTitle", () => {
  it.each([{ raw: '"Fix login redirect"', expected: "Fix login redirect" }])(
    "unwraps only a quote pair around the whole title: $raw",
    ({ raw, expected }) => {
      expect(sanitizeThreadTitle(raw)).toBe(expected);
    },
  );

  it.each([
    { raw: '"/draft-plan i need a login page"', expected: "Login page" },
    { raw: "Fix the /draft-plan title", expected: "Fix the /draft-plan title" },
  ])("keeps a leading planning command out of the title: $raw", ({ raw, expected }) => {
    expect(sanitizeThreadTitle(raw)).toBe(expected);
  });

  it("does not split a flag at the truncation point", () => {
    const prefix = "a".repeat(115);
    expect(sanitizeThreadTitle(`${prefix}🇺🇸 and more words`)).toBe(`${prefix}...`);
  });
});
