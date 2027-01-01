import { ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  draftRuntimeModeDescriptions,
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
} from "./runtimeModeConfig";

describe("draftSupportedRuntimeModes", () => {
  const supervisedOnly = {
    instanceId: "fx",
    supportedRuntimeModes: ["approval-required"],
  } as const;
  const noAuto = {
    instanceId: "muse",
    supportedRuntimeModes: ["approval-required", "full-access"],
  } as const;
  const everyMode = { instanceId: "codex" };
  const providers = [supervisedOnly, noAuto, everyMode];

  it.each([
    { label: "one provider that supports it", selections: [supervisedOnly, noAuto] },
    { label: "a provider that reports no modes", selections: [supervisedOnly, everyMode] },
  ])("shows Full access when a multi-model draft includes $label", ({ selections }) => {
    const modes = draftSupportedRuntimeModes(
      supervisedOnly.supportedRuntimeModes,
      selections,
      providers,
    );
    expect(resolveCompatibleRuntimeMode("full-access", modes).mode).toBe("full-access");
  });

  it("falls back only when no selected provider can run the mode", () => {
    const modes = draftSupportedRuntimeModes(undefined, [supervisedOnly, noAuto], providers);
    expect(resolveCompatibleRuntimeMode("auto", modes).mode).toBe("approval-required");
    expect(resolveCompatibleRuntimeMode("auto", ["full-access"]).mode).toBe("approval-required");
  });
});

describe("draftRuntimeModeLimitsInstance", () => {
  const claude = { instanceId: "claude" };
  const codex = { instanceId: "codex" };

  it.each([
    { label: "no multi-model selection", selections: null, expected: "active" },
    { label: "models that share one provider", selections: [claude, claude], expected: "claude" },
    { label: "models on different providers", selections: [claude, codex], expected: undefined },
  ])("checks the limits of the provider every thread uses: $label", ({ selections, expected }) => {
    expect(draftRuntimeModeLimitsInstance("active", selections)).toBe(expected);
  });
});

it("describes a mode in the provider's words, and only for the provider that says so", () => {
  const harness = {
    instanceId: ProviderInstanceId.make("harness"),
    runtimeModeDescriptions: [
      { mode: "approval-required", description: "Commands run without asking." },
    ],
  } satisfies Pick<ServerProvider, "instanceId" | "runtimeModeDescriptions">;
  const codex = { instanceId: ProviderInstanceId.make("codex") };
  const describeModes = (selections: readonly (typeof codex)[] | null) =>
    resolveRuntimeModeOptions(
      ["approval-required", "full-access"],
      undefined,
      undefined,
      undefined,
      draftRuntimeModeDescriptions(harness.instanceId, selections, [codex, harness]),
    ).map(({ description }) => description);

  const shared = "Allow commands and edits without prompts.";
  expect(describeModes(null)).toEqual(["Commands run without asking.", shared]);
  expect(describeModes([codex])).toEqual(["Ask before commands and file changes.", shared]);
  expect(describeModes([codex, harness])[0]).toBe("Ask before commands and file changes.");
});
