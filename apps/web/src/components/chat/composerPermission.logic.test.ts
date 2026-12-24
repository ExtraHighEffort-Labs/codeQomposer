import {
  ProviderDriverKind,
  type ManagedPolicySummary,
  type RuntimeMode,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  describeDefaultRuntimeMode,
  explainRuntimeMode,
  providerModeNote,
  resolveRuntimeModeOrigin,
  type RuntimeModeDefaults,
} from "./composerPermission.logic";

const builtIn: RuntimeModeDefaults = {
  project: null,
  environment: "full-access",
  initial: "full-access",
};
const capped = (maxRuntimeMode: RuntimeMode): ManagedPolicySummary => ({
  organization: "Acme",
  lockedSettings: [],
  limits: { maxRuntimeMode },
});

describe("resolveRuntimeModeOrigin", () => {
  it.each([
    ["fresh draft, built-in", null, null, builtIn, "full-access", "default"],
    [
      "fresh draft, environment",
      null,
      null,
      { ...builtIn, environment: "auto" },
      "auto",
      "environment",
    ],
    [
      "fresh draft, project override wins over the environment",
      null,
      null,
      { project: "approval-required", environment: "auto", initial: "full-access" },
      "approval-required",
      "project",
    ],
    [
      "explicit draft choice wins over defaults",
      "auto-accept-edits",
      null,
      { ...builtIn, project: "auto" },
      "auto-accept-edits",
      "draft",
    ],
    [
      "saved thread keeps its recorded mode",
      null,
      "approval-required",
      { ...builtIn, project: "full-access" },
      "approval-required",
      "thread",
    ],
    [
      "a same-mode draft on a thread is the recorded mode",
      "auto",
      "auto",
      builtIn,
      "auto",
      "thread",
    ],
    [
      "a different choice on a thread waits for the next send",
      "full-access",
      "auto",
      builtIn,
      "full-access",
      "pending",
    ],
  ] as const)("%s", (_name, draftMode, threadMode, defaults, requested, source) => {
    const origin = resolveRuntimeModeOrigin({ draftMode, threadMode, defaults });
    expect({ requested: origin.requested, source: origin.source }).toEqual({ requested, source });
  });
});

describe("explainRuntimeMode", () => {
  it("runs the provider's narrowest mode when it lacks the requested one", () => {
    const origin = resolveRuntimeModeOrigin({
      draftMode: "auto",
      threadMode: null,
      defaults: builtIn,
    });
    const explanation = explainRuntimeMode({
      origin,
      supportedRuntimeModes: ["approval-required", "full-access"],
    });
    expect(explanation).toMatchObject({
      requested: "auto",
      effective: "approval-required",
      replaced: true,
      blocked: false,
    });
    expect(
      explanation.choices.filter((choice) => choice.unavailable === "provider").map((c) => c.mode),
    ).toEqual(["auto-accept-edits", "auto"]);
  });

  it("blocks a mode above the ceiling instead of lowering it, and marks modes above the cap", () => {
    const origin = resolveRuntimeModeOrigin({
      draftMode: null,
      threadMode: "full-access",
      defaults: builtIn,
    });
    const explanation = explainRuntimeMode({ origin, managedPolicy: capped("auto-accept-edits") });
    expect(explanation).toMatchObject({
      effective: "full-access",
      blocked: true,
      cap: { mode: "auto-accept-edits", organization: "Acme" },
      restore: null,
    });
    expect(explanation.choices.map((choice) => choice.unavailable)).toEqual([
      null,
      null,
      "cap",
      "cap",
    ]);
  });

  it("blocks by the requested mode even when the provider's substitute is under the ceiling", () => {
    const origin = resolveRuntimeModeOrigin({
      draftMode: null,
      threadMode: "auto",
      defaults: builtIn,
    });
    const explanation = explainRuntimeMode({
      origin,
      supportedRuntimeModes: ["approval-required", "full-access"],
      managedPolicy: capped("auto-accept-edits"),
    });
    expect(explanation).toMatchObject({ effective: "approval-required", blocked: true });
  });

  it("restores a draft to what it inherits and says when that allows more", () => {
    const origin = resolveRuntimeModeOrigin({
      draftMode: "approval-required",
      threadMode: null,
      defaults: { ...builtIn, project: "auto" },
    });
    expect(explainRuntimeMode({ origin }).restore).toEqual({
      mode: "auto",
      to: "inherited",
      source: "project",
      raises: true,
    });
  });

  it("restores a pending change to the conversation's recorded mode, never to defaults", () => {
    const origin = resolveRuntimeModeOrigin({
      draftMode: "auto",
      threadMode: "approval-required",
      defaults: builtIn,
    });
    expect(explainRuntimeMode({ origin }).restore).toEqual({
      mode: "approval-required",
      to: "recorded",
      source: "thread",
      raises: false,
    });
  });

  it("offers no restore onto a mode above the ceiling or for an untouched draft", () => {
    const chosen = resolveRuntimeModeOrigin({
      draftMode: "approval-required",
      threadMode: null,
      defaults: builtIn,
    });
    expect(
      explainRuntimeMode({ origin: chosen, managedPolicy: capped("auto") }).restore,
    ).toBeNull();
    const fresh = resolveRuntimeModeOrigin({
      draftMode: null,
      threadMode: null,
      defaults: builtIn,
    });
    expect(explainRuntimeMode({ origin: fresh }).restore).toBeNull();
  });
});

describe("providerModeNote", () => {
  it.each([
    ["claudeAgent", "full-access", true, "claude-full-access"],
    ["opencode", "auto", true, "no-auto-review"],
    ["grok", "auto-accept-edits", false, "grok-no-auto-accept-edits"],
    ["antigravity", "auto", false, "antigravity-no-auto"],
    ["muse", "auto", false, "supervised-and-full-access-only"],
    ["kiro", "approval-required", true, "kiro-supervised"],
    ["fx", "full-access", false, "fx-full-access-version"],
    ["acpRegistry", "auto", true, "acp-own-tools"],
    ["codex", "auto", true, null],
    ["codex", "auto", false, "not-offered"],
  ] as const)("%s %s offered=%s", (driver, mode, offered, note) => {
    expect(providerModeNote(ProviderDriverKind.make(driver), mode, offered)).toBe(note);
  });
});

describe("describeDefaultRuntimeMode", () => {
  it("resets a project override to the environment's mode and flags a raise", () => {
    expect(
      describeDefaultRuntimeMode({
        defaults: { project: "approval-required", environment: "auto", initial: "full-access" },
      }),
    ).toMatchObject({
      mode: "approval-required",
      source: "project",
      reset: { mode: "auto", source: "environment", raises: true },
    });
  });

  it("says when the default itself is above the ceiling", () => {
    expect(
      describeDefaultRuntimeMode({ defaults: builtIn, managedPolicy: capped("auto") }),
    ).toMatchObject({
      mode: "full-access",
      source: "default",
      aboveCap: true,
      reset: null,
    });
  });
});
