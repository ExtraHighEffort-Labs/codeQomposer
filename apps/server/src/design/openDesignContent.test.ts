import { describe, expect, it } from "vite-plus/test";

import inventory from "../../../../third_party/open-design/inventory.json" with { type: "json" };
import { openDesignText } from "./openDesignContent.ts";

describe("openDesignText", () => {
  it("returns every embedded file without its licence change notice", () => {
    const paths = inventory.files.filter((file) => file.embed).map((file) => file.path);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      const text = openDesignText(path as Parameters<typeof openDesignText>[0]);
      expect(text.trim(), path).not.toBe("");
      expect(text, path).not.toContain("Modified by codeQomposer");
    }
  });
});
