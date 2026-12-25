import { ProviderDriverKind, type ProviderInstallState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { describeRuntime, runtimeSnapshot } from "./ProviderSetupSection.logic";

const idle: ProviderInstallState = {
  driver: ProviderDriverKind.make("antigravity"),
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};

const base = {
  installation: idle,
  providerInstalled: false,
  providerVersion: null,
  canInstall: true,
  binaryPath: undefined,
  managedRuntime: true,
};

describe("describeRuntime", () => {
  it.each([
    ["before the first snapshot", { installation: null }, "unknown", ["install"]],
    ["when nothing is installed", {}, "none", ["install"]],
    [
      "for codeQomposer's own download",
      { installation: { ...idle, installedVersion: "1.2.0", canRemove: true } },
      "managed",
      ["repair", "remove"],
    ],
    [
      "when a newer download exists",
      { installation: { ...idle, installedVersion: "1.2.0", version: "1.3.0", canRemove: true } },
      "managed",
      ["update", "remove"],
    ],
    [
      "after a failed download",
      { installation: { ...idle, phase: "failed" as const } },
      "none",
      ["retry"],
    ],
    [
      "while downloading",
      { installation: { ...idle, phase: "downloading" as const, operationId: "op" } },
      "none",
      [],
    ],
  ])("offers actions %s", (_name, patch, source, actions) => {
    const view = describeRuntime({ ...base, ...patch });
    expect(view.source).toBe(source);
    expect(view.actions.map((action) => action.id)).toEqual(actions);
    expect(view.actions.every((action) => action.unavailable === null)).toBe(true);
  });

  it("keeps removal unavailable for a runtime codeQomposer did not install", () => {
    const view = describeRuntime({
      ...base,
      providerInstalled: true,
      providerVersion: "2.0.0",
      canInstall: false,
      binaryPath: " /opt/antigravity ",
    });
    expect(view).toMatchObject({ source: "separate", version: "2.0.0", path: "/opt/antigravity" });
    expect(view.actions).toEqual([{ id: "remove", unavailable: "separate" }]);
  });

  it("leaves a local copy that is used as it is alone", () => {
    const local = { ...idle, source: "local" as const, installedVersion: "1.2.0" };
    const view = describeRuntime({ ...base, providerInstalled: true, installation: local });
    expect(view.source).toBe("separate");
    expect(view.actions).toEqual([{ id: "remove", unavailable: "separate" }]);
  });

  it("still removes codeQomposer's own download while a binary path runs", () => {
    const view = describeRuntime({
      ...base,
      canInstall: false,
      installation: { ...idle, installedVersion: "1.2.0", canRemove: true },
      binaryPath: "/opt/antigravity",
    });
    expect(view.source).toBe("separate");
    expect(view.actions).toEqual([{ id: "remove", unavailable: null }]);
  });

  it.each([
    ["installs what is missing", idle, false, ["install"]],
    [
      "updates what it downloaded",
      { ...idle, installedVersion: "1.2.0", version: "1.3.0", canRemove: true },
      true,
      ["update", "remove"],
    ],
    [
      "reinstalls what it downloaded",
      { ...idle, installedVersion: "1.2.0", version: "1.2.0", canRemove: true },
      true,
      ["repair", "remove"],
    ],
  ])("%s around a custom path when the server allows it", (_name, installation, runs, actions) => {
    const view = describeRuntime({
      ...base,
      installation,
      providerInstalled: runs,
      providerVersion: runs ? "1.2.0" : null,
      binaryPath: "/opt/adapter/cli.js",
    });
    expect(view.actions).toEqual(actions.map((id) => ({ id, unavailable: null })));
  });

  it("runs a vendor installer only while its CLI is missing", () => {
    const vendor = { ...base, managedRuntime: false };
    const actions = (patch: Partial<Parameters<typeof describeRuntime>[0]>) =>
      describeRuntime({ ...vendor, ...patch }).actions.map((action) => action.id);
    expect(actions({})).toEqual(["install"]);
    expect(actions({ installation: { ...idle, phase: "failed" } })).toEqual(["retry"]);
    expect(actions({ providerInstalled: true, providerVersion: "2.0.0" })).toEqual([]);
    expect(
      actions({ installation: { ...idle, phase: "succeeded", installedVersion: "2.0.0" } }),
    ).toEqual([]);
  });

  it("says why an install cannot run here", () => {
    const view = describeRuntime({ ...base, canInstall: false });
    expect(view.actions).toEqual([{ id: "install", unavailable: "cannot-install" }]);
  });

  it("changes the confirmation snapshot whenever the runtime changes", () => {
    const view = describeRuntime(base);
    const asked = runtimeSnapshot(idle, view);
    const moved = { ...idle, phase: "downloading" as const };
    expect(runtimeSnapshot(idle, describeRuntime(base))).toBe(asked);
    expect(runtimeSnapshot(moved, describeRuntime({ ...base, installation: moved }))).not.toBe(
      asked,
    );
  });
});
