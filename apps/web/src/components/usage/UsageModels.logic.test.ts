import {
  IsoDateTime,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  type ProviderOptionDescriptor,
  type ServerProvider,
  type ServerProviderModel,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ConsoleAccount } from "./consoleView";
import {
  buildModelAlternatives,
  buildModelsMatrix,
  findCellForSelection,
  formatQuotaSummary,
  getAccountAvailability,
  getModelControls,
  stageCellSelection,
  updateSelectionOption,
} from "./UsageModels.logic";

const NOW = Date.parse("2026-12-18T21:33:00.000Z");

const claudeDriver = ProviderDriverKind.make("claudeAgent");
const codexDriver = ProviderDriverKind.make("codex");
const fxDriver = ProviderDriverKind.make("fx");
const acpDriver = ProviderDriverKind.make("acpRegistry");

const makeModel = (
  slug: string,
  name: string,
  overrides: Partial<ServerProviderModel> = {},
): ServerProviderModel => ({
  slug,
  name,
  isCustom: false,
  capabilities: null,
  ...overrides,
});

const effortDescriptor = (
  id: string,
  options: Array<{ id: string; label: string; isDefault?: boolean }>,
  extra: Partial<Extract<ProviderOptionDescriptor, { type: "select" }>> = {},
): ProviderOptionDescriptor => ({
  id,
  label: id === "reasoningEffort" ? "Reasoning effort" : "Effort",
  type: "select",
  options,
  ...extra,
});

const makeAccount = (input: {
  id: string;
  driver: ProviderDriverKind;
  name: string;
  models: ServerProviderModel[];
  plan?: string | null;
  billing?: "subscription" | "metered" | "unknown";
  enabled?: boolean;
  snapshotEnabled?: boolean;
  installed?: boolean;
  availability?: "available" | "unavailable";
  unavailableReason?: string;
  status?: ServerProvider["status"];
  authStatus?: ServerProvider["auth"]["status"];
  message?: string;
  subProviders?: ServerProvider["subProviders"];
  windows?: ServerProviderUsageWindow[];
  stale?: boolean;
  costUsd?: number | null;
}): ConsoleAccount => {
  const instanceId = ProviderInstanceId.make(input.id);
  const windows = input.windows ?? [];
  const primary = windows.find((window) => window.kind === "session") ?? windows[0] ?? null;
  const weekly = windows.find((window) => window.kind === "weekly") ?? null;
  const snapshot: ServerProvider = {
    instanceId,
    driver: input.driver,
    displayName: input.name,
    enabled: input.snapshotEnabled ?? input.enabled ?? true,
    installed: input.installed ?? true,
    version: null,
    status: input.status ?? "ready",
    auth: { status: input.authStatus ?? "authenticated" },
    checkedAt: IsoDateTime.make("2026-12-18T21:30:00.000Z"),
    ...(input.message ? { message: input.message } : {}),
    ...(input.availability ? { availability: input.availability } : {}),
    ...(input.unavailableReason ? { unavailableReason: input.unavailableReason } : {}),
    models: input.models,
    ...(input.subProviders ? { subProviders: input.subProviders } : {}),
    slashCommands: [],
    skills: [],
    ...(windows.length > 0
      ? {
          usageLimits: {
            checkedAt: IsoDateTime.make("2026-12-18T21:30:00.000Z"),
            windows,
          },
        }
      : {}),
  };
  const entry: ProviderInstanceEntry = {
    instanceId,
    driverKind: input.driver,
    displayName: input.name,
    enabled: input.enabled ?? true,
    installed: input.installed ?? true,
    status: input.status ?? "ready",
    isDefault: false,
    isAvailable: input.availability !== "unavailable",
    snapshot,
    models: input.models,
  };
  return {
    entry,
    plan: input.plan ?? null,
    billing: input.billing ?? "subscription",
    auth: input.authStatus ?? "authenticated",
    windows,
    primary,
    weekly,
    usedPercent: primary?.usedPercent ?? null,
    checkedAt: windows.length > 0 ? "2026-12-18T21:30:00.000Z" : null,
    stale: input.stale ?? false,
    costUsd: input.costUsd ?? null,
  };
};

describe("getAccountAvailability", () => {
  it("distinguishes project-level disable from global disable, sign-out, and missing install", () => {
    const projectOff = makeAccount({
      id: "c1",
      driver: claudeDriver,
      name: "Claude Work",
      models: [],
      enabled: false,
      snapshotEnabled: true,
    });
    expect(getAccountAvailability(projectOff)).toMatchObject({
      selectable: false,
      kind: "disabledProject",
      reasonShort: "Off in project",
    });

    const globalOff = makeAccount({
      id: "c2",
      driver: claudeDriver,
      name: "Claude Old",
      models: [],
      enabled: false,
      snapshotEnabled: false,
    });
    expect(getAccountAvailability(globalOff)).toMatchObject({
      selectable: false,
      kind: "disabled",
      reasonShort: "Account disabled",
    });

    const signedOut = makeAccount({
      id: "c3",
      driver: codexDriver,
      name: "Codex",
      models: [],
      authStatus: "unauthenticated",
    });
    expect(getAccountAvailability(signedOut)).toMatchObject({
      selectable: false,
      kind: "unauthenticated",
      reasonShort: "Sign in required",
    });

    const missing = makeAccount({
      id: "c4",
      driver: codexDriver,
      name: "Codex Local",
      models: [],
      installed: false,
    });
    expect(getAccountAvailability(missing)).toMatchObject({
      selectable: false,
      kind: "notInstalled",
    });
  });
});

describe("buildModelsMatrix", () => {
  it("highlights quota exhaustion, sub-provider blocks, and routes to the healthiest valid account", () => {
    const opus = makeModel("claude-opus-5-5", "Opus 5.5", {
      isDefault: true,
      capabilities: {
        optionDescriptors: [
          effortDescriptor(
            "effort",
            [
              { id: "low", label: "Low" },
              { id: "high", label: "High", isDefault: true },
              { id: "ultrathink", label: "Ultrathink" },
            ],
            { promptInjectedValues: ["ultrathink"] },
          ),
          {
            id: "contextWindow",
            label: "Context window",
            type: "select",
            options: [
              { id: "200k", label: "200k", isDefault: true },
              { id: "1m", label: "1M" },
            ],
          },
        ],
      },
    });
    const sonnet = makeModel("claude-sonnet-4-6", "Sonnet 4.6");
    const astra = makeModel("gpt-6-astra", "Astra 6.3");

    const claudeWork = makeAccount({
      id: "claude-work",
      driver: claudeDriver,
      name: "Claude Work",
      models: [opus, sonnet],
      windows: [
        {
          id: "five-hour",
          kind: "session",
          label: "5-hour limit",
          modelIds: ["claude-opus-5-5"],
          usedPercent: 100,
          resetsAt: IsoDateTime.make("2026-12-18T22:00:00.000Z"),
        },
      ],
    });
    const claudeBusy = makeAccount({
      id: "claude-busy",
      driver: claudeDriver,
      name: "Claude Busy",
      models: [opus, sonnet],
      windows: [{ id: "five-hour", kind: "session", label: "5-hour limit", usedPercent: 80 }],
    });
    const claudeMain = makeAccount({
      id: "claude-main",
      driver: claudeDriver,
      name: "Claude Main",
      models: [opus, sonnet],
      windows: [{ id: "five-hour", kind: "session", label: "5-hour limit", usedPercent: 32 }],
    });
    const codexMain = makeAccount({
      id: "codex-main",
      driver: codexDriver,
      name: "Codex Main",
      models: [astra],
    });
    const fxAccount = makeAccount({
      id: "fx-main",
      driver: fxDriver,
      name: "fx",
      models: [makeModel("fx-pro", "FX Pro", { subProvider: "Bedrock" })],
      subProviders: [{ name: "Bedrock", unavailableReason: "AWS profile expired" }],
    });

    const applied: ModelSelection = {
      instanceId: claudeWork.entry.instanceId,
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "high" }],
    };

    const matrix = buildModelsMatrix(
      {
        accounts: [claudeWork, claudeBusy, claudeMain, codexMain, fxAccount],
        active: claudeWork,
        selected: claudeWork,
        selection: applied,
        projection: null,
        now: NOW,
      },
      null,
      null,
    );

    const opusRow = matrix.rows.find((row) => row.key === "claude-opus-5-5")!;
    expect(opusRow.cells[0]?.status).toBe("unavailable");
    expect(opusRow.cells[0]?.disabledReasonShort).toContain("Limit");
    expect(opusRow.cells[2]?.status).toBe("route");
    expect(opusRow.cells[0]?.controls?.reasoningOptions.map((o) => o.id)).toEqual(["low", "high"]);
    expect(opusRow.cells[0]?.context?.compactLabel).toBe("200k context");

    // Sonnet is unaffected by the Opus-only window on the same account.
    const sonnetRow = matrix.rows.find((row) => row.key === "claude-sonnet-4-6")!;
    expect(sonnetRow.cells[0]?.selectable).toBe(true);
    expect(sonnetRow.cells[0]?.status).toBe("compatible");

    // fx sub-provider unavailableReason surfaces on the cell.
    const fxRow = matrix.rows.find((row) => row.key === "fx-pro")!;
    expect(fxRow.cells[4]?.status).toBe("unavailable");
    expect(fxRow.cells[4]?.disabledReasonShort).toBe("AWS profile expired");

    // Route chooses the account with more headroom (32% vs 80%).
    expect(matrix.route?.toAccount.entry.instanceId).toBe(claudeMain.entry.instanceId);
    expect(matrix.route?.fromIndex).toBe(0);
    expect(matrix.route?.toIndex).toBe(2);
  });

  it("keeps a staged change distinct from the applied selection and surfaces missing active models", () => {
    const opus = makeModel("claude-opus-5-5", "Opus 5.5", { isDefault: true });
    const sonnet = makeModel("claude-sonnet-4-6", "Sonnet 4.6");
    const claude = makeAccount({
      id: "claude",
      driver: claudeDriver,
      name: "Claude",
      models: [opus, sonnet],
      billing: "metered",
      costUsd: 2.5,
    });
    const applied: ModelSelection = {
      instanceId: claude.entry.instanceId,
      model: "claude-opus-5-5",
    };
    const staged: ModelSelection = {
      instanceId: claude.entry.instanceId,
      model: "claude-sonnet-4-6",
    };

    const matrix = buildModelsMatrix(
      {
        accounts: [claude],
        active: claude,
        selected: claude,
        selection: applied,
        projection: null,
        now: NOW,
      },
      staged,
      null,
    );

    const opusRow = matrix.rows.find((row) => row.key === "claude-opus-5-5")!;
    const sonnetRow = matrix.rows.find((row) => row.key === "claude-sonnet-4-6")!;
    expect(opusRow.cells[0]?.status).toBe("current");
    expect(sonnetRow.cells[0]?.status).toBe("staged");

    // Metered accounts have no shared plan window.
    const alts = buildModelAlternatives(matrix, applied, "claude-opus-5-5");
    expect(alts[0]?.sameAccount).toBe(true);
    expect(alts[0]?.sameWindow).toBe(false);

    // Missing active model stays in the matrix marked unavailable instead of disappearing.
    const missingApplied: ModelSelection = {
      instanceId: claude.entry.instanceId,
      model: "retired-model-slug",
    };
    const missingMatrix = buildModelsMatrix(
      {
        accounts: [claude],
        active: claude,
        selected: claude,
        selection: missingApplied,
        projection: null,
        now: NOW,
      },
      null,
      null,
    );
    const missingMatch = findCellForSelection(missingMatrix, missingApplied);
    expect(missingMatch?.cell.status).toBe("unavailable");
    expect(missingMatch?.cell.disabledReasonShort).toBe("Not listed");
  });

  it("reports unknown quota honestly instead of zero and formats metered spend", () => {
    const unknownAcct = makeAccount({
      id: "u1",
      driver: codexDriver,
      name: "Codex",
      models: [],
      billing: "unknown",
    });
    expect(formatQuotaSummary(unknownAcct, null, NOW)).toEqual({
      label: "Plan limit",
      value: "Usage not reported",
      tone: "dim",
    });

    const metered = makeAccount({
      id: "m1",
      driver: codexDriver,
      name: "API",
      models: [],
      billing: "metered",
      costUsd: 1.84,
    });
    expect(formatQuotaSummary(metered, null, NOW, { locale: "en-US" })).toEqual({
      label: "Reported today",
      value: "$1.84",
      tone: "default",
    });
  });
});

describe("staging and descriptor options", () => {
  it("supports custom reasoning descriptors, preserves unrelated options, and rejects prompt-injected levels", () => {
    const acpModel = makeModel("agent-x", "Agent X", {
      capabilities: {
        optionDescriptors: [
          {
            id: "thought_level",
            label: "Thought depth",
            type: "select",
            role: "reasoning",
            options: [
              { id: "brief", label: "Brief", isDefault: true },
              { id: "deep", label: "Deep" },
              { id: "ultra", label: "Ultra" },
            ],
            promptInjectedValues: ["ultra"],
          },
          {
            id: "contextWindow",
            label: "Context window",
            type: "select",
            options: [
              { id: "200k", label: "200k", isDefault: true },
              { id: "1m", label: "1M" },
            ],
          },
        ],
      },
    });
    const account = makeAccount({
      id: "acp-1",
      driver: acpDriver,
      name: "ACP Agent",
      models: [acpModel],
    });
    const base: ModelSelection = {
      instanceId: account.entry.instanceId,
      model: "agent-x",
      options: [{ id: "contextWindow", value: "1m" }],
    };

    const controls = getModelControls(account.entry, "agent-x", base);
    expect(controls.reasoningSelect?.id).toBe("thought_level");
    expect(controls.reasoningOptions.map((option) => option.id)).toEqual(["brief", "deep"]);
    expect(controls.currentContextLabel).toBe("1M");

    const updated = updateSelectionOption(account.entry, base, "thought_level", "deep");
    expect(updated.options).toEqual([
      { id: "contextWindow", value: "1m" },
      { id: "thought_level", value: "deep" },
    ]);

    const rejected = updateSelectionOption(account.entry, updated, "thought_level", "ultra");
    expect(rejected).toEqual(updated);

    // Switching to another model starts fresh without leaking options from the previous model.
    const switched = stageCellSelection(updated, base, account.entry, "other-model");
    expect(switched).toEqual({ instanceId: account.entry.instanceId, model: "other-model" });

    // Returning to the applied selection restores its options.
    const restored = stageCellSelection(switched, base, account.entry, "agent-x");
    expect(restored).toEqual(base);
  });
});
