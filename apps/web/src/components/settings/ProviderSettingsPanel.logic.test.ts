import {
  AuthProvidersManageScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import {
  buildProviderEnvironmentOptions,
  buildProviderInstanceOverridePatch,
  matchesProviderQuery,
  providerInstanceRows,
  providerListStanding,
  resolveRemoteOperateAccess,
  snapshotProviderList,
  splitProviderList,
  resolveSelectedProviderEnvironmentId,
} from "./ProviderSettingsPanel.logic";

describe("buildProviderInstanceOverridePatch", () => {
  const projectId = ProjectId.make("project-a");
  const instanceId = ProviderInstanceId.make("codex_work");

  it("writes the same choice to every checkout of the project", () => {
    const siblingId = ProjectId.make("project-a-worktree");
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [siblingId]: { newWorktreesStartFromOrigin: true },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId, siblingId], instanceId, false)
        .projectSettingsOverrides,
    ).toEqual({
      [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      [siblingId]: {
        newWorktreesStartFromOrigin: true,
        providerInstances: { [instanceId]: { enabled: false } },
      },
    });
  });

  it("resets the only override by clearing the whole project entry", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId], instanceId, undefined)
        .projectSettingsOverrides,
    ).toEqual({ [projectId]: null });
  });

  it("sends providerInstances: {} explicitly when clearing the last instance override leaves other keys", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: {
          newWorktreesStartFromOrigin: true,
          providerInstances: { [instanceId]: { enabled: true } },
        },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId], instanceId, undefined)
        .projectSettingsOverrides,
    ).toEqual({
      [projectId]: { newWorktreesStartFromOrigin: true, providerInstances: {} },
    });
  });

  // Another client has changed the instance since, and this copy does not show it yet.
  it.each([
    { name: "off", copy: { enabled: false }, stored: { enabled: true }, value: false },
    { name: "on", copy: undefined, stored: { enabled: false }, value: true },
    { name: "back to inherited", copy: undefined, stored: { enabled: false }, value: undefined },
  ])("switches $name and keeps everything else", ({ copy, stored, value }) => {
    const other = ProviderInstanceId.make("opencode");
    const withInstance = (instance: object | undefined, rest: object) => ({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [projectId]: {
          ...rest,
          providerInstances: instance === undefined ? {} : { [instanceId]: instance },
        },
      },
    });
    const patch = buildProviderInstanceOverridePatch(
      withInstance(copy, {}),
      [projectId],
      instanceId,
      value,
    );
    const newer = applyServerSettingsPatch(
      withInstance(stored, { defaultAutoPull: true, workflow: { allowExternalConnectors: false } }),
      {
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [other]: { enabled: false } } },
        },
        projectSettingsBase: { [projectId]: {} },
      },
    );
    expect(applyServerSettingsPatch(newer, patch).projectSettingsOverrides[projectId]).toEqual({
      defaultAutoPull: true,
      workflow: { allowExternalConnectors: false },
      providerInstances: {
        [other]: { enabled: false },
        ...(value === undefined ? {} : { [instanceId]: { enabled: value } }),
      },
    });
  });
});

describe("remote operate access", () => {
  it("does not treat the old orchestration grant as provider management", () => {
    expect(
      resolveRemoteOperateAccess({
        session: {
          authenticated: true,
          scopes: ["orchestration:operate"],
          auth: { serverUpdateScope: "environment:maintain" },
        },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
  });

  it("accepts the orchestration grant from a server that predates providers:manage", () => {
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: ["orchestration:operate"], auth: {} },
        isPending: false,
        hasError: false,
      }),
    ).toBe("granted");
  });
  it("derives access from the environment session's granted scopes", () => {
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: [AuthProvidersManageScope] },
        isPending: false,
        hasError: false,
      }),
    ).toBe("granted");
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: ["orchestration:read"] },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: false },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
  });
});

describe("providerInstanceRows", () => {
  const driver = ProviderDriverKind.make("opencode");
  const instanceId = ProviderInstanceId.make("opencode");
  const providers = [{ provider: driver, hasDefaultInstance: true }];

  it("allows removal of the first added account even when its id matches the driver", () => {
    const instances = { [instanceId]: { driver, enabled: true } };
    expect(providerInstanceRows(providers, instances)).toMatchObject([
      { instanceId, isBuiltIn: false },
    ]);
    expect(providerInstanceRows(providers, {})).toEqual([]);
  });

  it("lists an ACP agent that owns another driver's id once, under its actual driver", () => {
    const acp = ProviderDriverKind.make("acpRegistry");
    const instances = { [instanceId]: { driver: acp } };
    expect(providerInstanceRows(providers, instances)).toMatchObject([
      { instanceId, driver: acp, isBuiltIn: false },
    ]);
  });

  it.each(["codex", "claudeAgent"])("keeps only the original %s account built in", (name) => {
    const provider = ProviderDriverKind.make(name);
    const original = ProviderInstanceId.make(name);
    const added = ProviderInstanceId.make(name + "_work");
    const instances = {
      [added]: { driver: provider },
      [original]: { driver: provider, enabled: false },
    };
    expect(providerInstanceRows([{ provider, hasDefaultInstance: true }], instances)).toMatchObject(
      [
        { instanceId: original, isBuiltIn: true },
        { instanceId: added, isBuiltIn: false },
      ],
    );
  });
});

describe("splitProviderList", () => {
  const row = (instanceId: string, on: boolean) => ({
    instanceId: ProviderInstanceId.make(instanceId),
    on,
  });
  const ids = (rows: ReadonlyArray<{ readonly instanceId: ProviderInstanceId }>) =>
    rows.map((entry) => String(entry.instanceId));

  it("puts the providers that are off after the ones in use, each in their own order", () => {
    const rows = [row("codex", false), row("claude", true), row("grok", false), row("pi", true)];
    const { main, more } = splitProviderList(rows, snapshotProviderList("all", rows));
    expect(ids(main)).toEqual(["claude", "pi"]);
    expect(ids(more)).toEqual(["codex", "grok"]);
  });

  it("leaves a row in its place when it is switched while the list is open", () => {
    const list = snapshotProviderList("all", [row("codex", true), row("claude", false)]);
    const { main, more } = splitProviderList([row("codex", false), row("claude", true)], list);
    expect(ids(main)).toEqual(["codex"]);
    expect(ids(more)).toEqual(["claude"]);
  });

  it("lists a provider added since then with the ones in use", () => {
    const list = snapshotProviderList("all", [row("codex", true), row("claude", false)]);
    const rows = [row("codex", true), row("codex_work", false), row("claude", false)];
    const { main, more } = splitProviderList(rows, list);
    expect(ids(main)).toEqual(["codex", "codex_work"]);
    expect(ids(more)).toEqual(["claude"]);
  });

  it("keeps one list when every provider is off", () => {
    const rows = [row("codex", false), row("claude", false)];
    const { main, more } = splitProviderList(rows, snapshotProviderList("all", rows));
    expect(ids(main)).toEqual(["codex", "claude"]);
    expect(more).toEqual([]);
  });
});

describe("provider list search and filters", () => {
  const ready: ServerProvider = {
    instanceId: ProviderInstanceId.make("codex_work"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated", label: "ChatGPT Pro" },
    checkedAt: "2026-12-15T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };

  it("keeps one account's standing apart from another of the same driver", () => {
    const signedOut = { ...ready, auth: { status: "unauthenticated" as const } };
    expect(providerListStanding({ enabled: true, provider: ready })).toBe("ready");
    expect(providerListStanding({ enabled: true, provider: signedOut })).toBe("attention");
    expect(providerListStanding({ enabled: false, provider: ready })).toBeNull();
  });

  it("asks for attention when the CLI is missing or failing, not while it is unreported", () => {
    expect(providerListStanding({ enabled: true, provider: { ...ready, installed: false } })).toBe(
      "attention",
    );
    expect(providerListStanding({ enabled: true, provider: { ...ready, status: "error" } })).toBe(
      "attention",
    );
    expect(providerListStanding({ enabled: true, provider: undefined })).toBeNull();
  });

  it("matches every word across names, account and models", () => {
    const values = ["Work", "Codex", "ChatGPT Pro", "gpt-5.5 GPT-5.5"];
    expect(matchesProviderQuery("", values)).toBe(true);
    expect(matchesProviderQuery("  codex   pro ", values)).toBe(true);
    expect(matchesProviderQuery("GPT-5.5 work", values)).toBe(true);
    expect(matchesProviderQuery("claude", values)).toBe(false);
  });
});

describe("buildProviderEnvironmentOptions", () => {
  it("orders pinned environments ahead of the primary and unpinned environments", () => {
    const primary = EnvironmentId.make("env-primary");
    const alpha = EnvironmentId.make("env-alpha");
    const zeta = EnvironmentId.make("env-zeta");
    const beta = EnvironmentId.make("env-beta");

    const ordered = buildProviderEnvironmentOptions(
      [
        { environmentId: alpha, label: "Alpha" },
        { environmentId: primary, label: "Primary" },
        { environmentId: zeta, label: "Zeta", pinned: true },
        { environmentId: beta, label: "Beta", pinned: true },
      ],
      primary,
    );

    expect(ordered.map((env) => env.environmentId)).toEqual([beta, zeta, primary, alpha]);
    // Implicit selection ignores pin order so pinning does not silently switch the active server.
    expect(resolveSelectedProviderEnvironmentId(ordered, null, null)).toBe(alpha);
  });
});
