import { describe, expect, it } from "vite-plus/test";

import { serverMatchesBuild } from "./serverProduct.ts";

describe("serverMatchesBuild", () => {
  it("goes by the product a server names, never its version", () => {
    const unnamed = { serverVersion: "0.1.0" };
    const named = { serverVersion: "0.1.0", product: "codeqomposer" };
    expect(serverMatchesBuild(unnamed, true)).toBe(false);
    expect(serverMatchesBuild(named, true)).toBe(true);
    expect(serverMatchesBuild(unnamed, false)).toBe(true);
    expect(serverMatchesBuild(named, false)).toBe(false);
  });
});
