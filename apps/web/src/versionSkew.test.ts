import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const branding = vi.hoisted(() => ({ APP_VERSION: "0.0.34" }));
vi.mock("./branding", () => branding);
import { manualServerUpdateCommand, resolveVersionMismatch } from "./versionSkew";

const MISMATCH_HINT =
  "Version mismatch. Try syncing the client and server to the same codeQomposer version.";

describe("versionSkew", () => {
  it("updates only the proven install and safely quotes its paths", () => {
    // The `t3` npm package is upstream T3 Code; only the codeQomposer launcher has a command.
    expect(manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/node" })).toBe(
      null,
    );
    expect(manualServerUpdateCommand("0.0.45")).toBe(null);
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "t3",
        baseDir: "/home/u/.t3",
      }),
    ).toBe("'t3' update --base-dir '/home/u/.t3' 0.0.45");
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "/opt/maria's bin/t3",
        baseDir: "/data/t3 home",
      }),
    ).toBe("'/opt/maria'\\''s bin/t3' update --base-dir '/data/t3 home' 0.0.45");
  });
  beforeEach(() => {
    branding.APP_VERSION = "0.0.34";
  });

  it("returns a mismatch when the server is behind the client", () => {
    expect(resolveVersionMismatch("0.0.33")).toEqual({
      clientVersion: "0.0.34",
      serverVersion: "0.0.33",
      hint: MISMATCH_HINT,
    });
  });

  it("does not warn when the server is ahead of the client", () => {
    expect(resolveVersionMismatch("0.0.35")).toBeNull();
    expect(resolveVersionMismatch("9.9.9")).toBeNull();
  });

  it.each(["0.0.34-nightly.20260823.1124"])(
    "warns when nightly server %s is behind a nightly client on the same release",
    (serverVersion) => {
      branding.APP_VERSION = "0.0.34-nightly.20260824.1125";

      expect(resolveVersionMismatch(serverVersion)).toEqual({
        clientVersion: "0.0.34-nightly.20260824.1125",
        serverVersion,
        hint: MISMATCH_HINT,
      });
    },
  );
  it("treats a codeQomposer release as newer than every Preview build", () => {
    expect(resolveVersionMismatch("0.1.11-myharness-preview.29", "0.0.1-myharness-a")).toEqual({
      clientVersion: "0.0.1-myharness-a",
      serverVersion: "0.1.11-myharness-preview.29",
      hint: MISMATCH_HINT,
    });
    expect(resolveVersionMismatch("0.0.1-myharness-a", "0.1.11-myharness-preview.29")).toBeNull();
  });

  it("compares two codeQomposer builds in full because releases share a core", () => {
    expect(resolveVersionMismatch("0.0.1-myharness-a", "0.0.1-myharness-b")).toMatchObject({
      serverVersion: "0.0.1-myharness-a",
    });
    expect(resolveVersionMismatch("0.0.1-myharness-b", "0.0.1-myharness-a")).toBeNull();
    expect(resolveVersionMismatch("0.0.1-myharness-a", "0.0.1-myharness-a")).toBeNull();
    expect(
      resolveVersionMismatch("0.1.11-myharness-preview.28", "0.1.11-myharness-preview.29"),
    ).toMatchObject({ serverVersion: "0.1.11-myharness-preview.28" });
    expect(
      resolveVersionMismatch("0.1.11-myharness-preview.29", "0.1.11-myharness-preview.28"),
    ).toBeNull();
  });

  it("compares a codeQomposer release with an upstream server by the preview line's core", () => {
    expect(resolveVersionMismatch("0.1.5", "0.0.1-myharness-a")).toMatchObject({
      serverVersion: "0.1.5",
    });
    expect(resolveVersionMismatch("0.1.11", "0.0.1-myharness-a")).toBeNull();
    expect(resolveVersionMismatch("0.1.12", "0.0.1-myharness-a")).toBeNull();
  });
});
