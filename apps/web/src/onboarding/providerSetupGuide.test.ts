import {
  type ExecutionEnvironmentPlatform,
  ProviderDriverKind,
  type ProviderInstallState,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  billingText,
  installSummary,
  providerSetupGuide,
  withHostSupport,
} from "./providerSetupGuide";
import { welcomeAgentState } from "./welcomePage.logic";

const agent = (driver: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: false,
  installed: false,
  version: null,
  status: "disabled",
  auth: { status: "unknown" },
  checkedAt: "2026-12-24T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});

describe("withHostSupport", () => {
  const state = (driver: string, platform: ExecutionEnvironmentPlatform | undefined) =>
    welcomeAgentState(withHostSupport(agent(driver), platform), undefined);

  it("says why ZCode can't run here before the server ever checked it", () => {
    expect(state("zcode", { os: "windows", arch: "x64" })).toBe("disabled");
    for (const platform of [
      { os: "windows", arch: "arm64" },
      { os: "darwin", arch: "arm64" },
      { os: "linux", arch: "x64" },
    ] as const) {
      expect(state("zcode", platform)).toBe("attention");
      expect(withHostSupport(agent("zcode"), platform).unavailableReason).toContain("Windows");
      expect(state("deepseekHarness", platform)).toBe("disabled");
    }
    // Nothing is ruled out before the server says what it runs on.
    expect(state("zcode", undefined)).toBe("disabled");
    expect(state("zcode", { os: "unknown", arch: "other" })).toBe("disabled");
  });
});

it("names the download before it starts, in the server's words when it has some", () => {
  const guide = providerSetupGuide("deepseekHarness")!;
  const idle: ProviderInstallState = {
    driver: ProviderDriverKind.make("deepseekHarness"),
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
  };
  expect(installSummary(guide, null)).toContain("900 MB");
  expect(installSummary(guide, idle)).toContain("900 MB");
  expect(installSummary(guide, { ...idle, message: "Installs the adapter." })).toBe(
    "Installs the adapter.",
  );
  // The end of the last run is not what the next one does.
  expect(installSummary(guide, { ...idle, phase: "cancelled", message: "Cancelled." })).toContain(
    "900 MB",
  );
});

it("says a key is charged when the settings allow one or it is in use", () => {
  const deepSeek = providerSetupGuide("deepseekHarness")!;
  const { account, apiKey } = deepSeek.billing;
  expect(billingText(deepSeek, undefined, undefined)).toBe(account);
  expect(billingText(deepSeek, { allowApiKeyBilling: true }, undefined)).toBe(apiKey?.allowed);
  expect(billingText(deepSeek, {}, { status: "authenticated", type: "apiKey" })).toBe(
    apiKey?.inUse,
  );
  // A key that was only found is not in use.
  expect(billingText(deepSeek, {}, { status: "unauthenticated", type: "apiKey" })).toBe(account);
  const zcode = providerSetupGuide("zcode")!;
  expect(billingText(zcode, { allowApiKeyBilling: true }, undefined)).toBe(zcode.billing.account);
});
