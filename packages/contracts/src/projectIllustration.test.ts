import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { PostcardDrawing } from "./projectIllustration.ts";

describe("PostcardDrawing", () => {
  it("allows bounded filled silhouettes and rejects markup, external references and runaway geometry", () => {
    const valid = Schema.is(PostcardDrawing);
    const picture = (d: string, ink = "leaf", count = 3) => ({
      palette: "alpine",
      paths: Array.from({ length: count }, () => ({ d, ink })),
    });
    expect(valid(picture("M1.5 8q-2-3 2 1L10,14 9 8z"))).toBe(true);
    for (const bad of [
      "",
      "M0 0L",
      "M12Z",
      "M0 0L700 0Z",
      "M1 1L2 2<script>",
      'M1 1Z" onload="evil()',
      "M1 1H4 url(https://example.org)",
      "M1 3Q9 1Z",
      "M1 2 l1 0" + " 1 2".repeat(230),
    ])
      expect(valid(picture(bad))).toBe(false);
    expect(valid(picture("M0 0L1 2Z", "url(#p)"))).toBe(false);
    expect(valid(picture("M0 0L1 2Z", "brick", 50))).toBe(false);
    expect(valid(picture("M0 0L1 2Z", "brick", 1))).toBe(false);
  });
});
