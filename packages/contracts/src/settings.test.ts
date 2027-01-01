import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { WS_METHODS } from "./rpc.ts";
import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ALL_FEATURES,
  ClientServerSettingsPatch,
  ClientSettingsSchema,
  ClaudeSettings,
  DEFAULT_SERVER_SETTINGS,
  FEATURE_KEYS,
  FOCUSED_FEATURES,
  visibleFeatures,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveReportedProviderEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
// Authorization reads the decoded patch.
const isServerSettingsPatch = Schema.is(Schema.toType(ServerSettingsPatch));
// The patch as decoded by servers that replace project entries whole.
const decodeOlderServerSettingsPatch = Schema.decodeUnknownSync(
  ServerSettingsPatch.mapFields(Struct.omit(["projectSettingsBase"])),
);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeSavedSettings = Schema.encodeUnknownSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

it("saves a preset alone and restores omitted machine limits without changing patch semantics", () => {
  const patch = { headroom: { preset: "custom" } };
  expect(decodeServerSettingsPatch(patch)).toEqual(patch);
  expect(encodeSavedSettings(patch).headroom).toEqual(patch.headroom);
  expect(decodeServerSettings(patch).headroom).toEqual({
    ...DEFAULT_SERVER_SETTINGS.headroom,
    preset: "custom",
  });
  // Limits saved before the start size and the off switch existed keep their values.
  const older = { headroom: { ...patch.headroom, memoryMiB: 8192, reservedMiB: 6144 } };
  expect(decodeServerSettings(older).headroom).toMatchObject({
    ...older.headroom,
    enabled: true,
    heavyStartMiB: 1536,
  });
  expect(() => decodeServerSettingsPatch({ headroom: { maxAgents: 0 } })).toThrow();
});

describe("feature settings", () => {
  it("shows every feature without a choice and keeps the choices made", () => {
    expect(decodeServerSettings({}).features).toEqual(ALL_FEATURES);
    expect(decodeServerSettings({ features: { swarm: false } }).features).toEqual({
      ...ALL_FEATURES,
      swarm: false,
    });
    expect(decodeServerSettings({ features: FOCUSED_FEATURES }).features).toEqual(FOCUSED_FEATURES);
    expect(FEATURE_KEYS.toSorted()).toEqual(Object.keys(FOCUSED_FEATURES).toSorted());
  });

  it("hides Studio Room while Agent Team is off and restores it with Agent Team", () => {
    const hidden = { ...ALL_FEATURES, roles: false };
    expect(visibleFeatures(hidden)).toEqual({ ...hidden, studioRoom: false });
    expect(visibleFeatures({ ...hidden, roles: true })).toEqual(ALL_FEATURES);
    const patch = { features: { studioRoom: true } };
    expect(decodeServerSettingsPatch(patch)).toEqual(patch);
  });

  it("patches only the features sent, and only with permission to change settings", () => {
    const patch = decodeServerSettingsPatch({ features: { swarm: false } });
    expect(patch).toEqual({ features: { swarm: false } });
    expect(clientRpcRequiredScopes(WS_METHODS.serverUpdateSettings, { patch })).toEqual([
      "settings:write",
    ]);
    expect(requiredScopesForServerSettingsPatch(patch)).toEqual(["settings:write"]);
    expect(() => decodeServerSettingsPatch({ features: { swarm: "off" } })).toThrow();
  });
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeLimit: null,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ClientSettings interface density", () => {
  it("stays compact for settings without a saved preference and accepts only known densities", () => {
    expect(decodeClientSettings({}).interfaceDensity).toBe("compact");
    expect(decodeClientSettings({ interfaceDensity: "comfortable" }).interfaceDensity).toBe(
      "comfortable",
    );
    expect(() => decodeClientSettings({ interfaceDensity: "spacious" })).toThrow();
  });
});

describe("finished site previews", () => {
  it("open on their own beside the chat for settings saved before the preferences existed", () => {
    expect(decodeServerSettings({}).openPreviewWhenSiteReady).toBe(true);
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).toContain("openPreviewWhenSiteReady");
    expect(decodeClientSettings({}).browserPreviewPosition).toBe("beside");
    expect(() => decodeClientSettings({ browserPreviewPosition: "floating" })).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings default permission mode", () => {
  it("is Auto until chosen, and keeps a saved environment or project choice", () => {
    expect(decodeServerSettings({}).defaultRuntimeMode).toBe("auto");
    const projectId = ProjectId.make("project-1");
    for (const mode of ["approval-required", "auto-accept-edits", "full-access"] as const) {
      const saved = decodeServerSettings({
        defaultRuntimeMode: mode,
        projectSettingsOverrides: { [projectId]: { defaultRuntimeMode: mode } },
      });
      expect(saved.defaultRuntimeMode).toBe(mode);
      expect(saved.projectSettingsOverrides[projectId]?.defaultRuntimeMode).toBe(mode);
    }
  });
});

describe("ServerSettings project overrides across versions", () => {
  it("keeps automatic role handoffs off for older settings and round-trips each choice", () => {
    const older = decodeServerSettings({ projectSettingsOverrides: { "project-a": {} } });
    expect(older.autoApproveRoleHandoffs).toBe(false);
    expect(older.projectSettingsOverrides[ProjectId.make("project-a")]).toEqual({});
    const saved = {
      autoApproveRoleHandoffs: true,
      projectSettingsOverrides: { "project-a": { autoApproveRoleHandoffs: false } },
    };
    expect(encodeServerSettings(decodeServerSettings(saved))).toMatchObject(saved);
    const patch = decodeClientServerSettingsPatch(saved);
    expect(encodeServerSettingsPatch(patch)).toEqual(saved);
    expect(requiredScopesForServerSettingsPatch(patch)).toEqual(["settings:write"]);
  });

  it("keeps a saved merge settling choice without offering it per project", () => {
    const saved = {
      sidebarAutoSettleOnMerge: false,
      projectSettingsOverrides: { "project-a": { sidebarAutoSettleOnMerge: true } },
    };
    expect(encodeServerSettings(decodeServerSettings(saved))).toMatchObject(saved);
    expect(encodeServerSettingsPatch(decodeServerSettingsPatch(saved))).toEqual(saved);
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).not.toContain("sidebarAutoSettleOnMerge");
  });

  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });

  it("drops a project shortcut this build cannot read, where a patch refuses it", () => {
    const projectId = ProjectId.make("project-a");
    const shortcut = { key: "mod+j", command: "chat.new" };
    for (const unreadable of [
      { key: "mod+r", command: "script.build.run" },
      { key: "mod+k", command: "addedByNewerBuild" },
    ]) {
      const input = {
        projectSettingsOverrides: { [projectId]: { shortcutOverrides: [shortcut, unreadable] } },
      };
      expect(decodeServerSettings(input).projectSettingsOverrides[projectId]).toEqual({
        shortcutOverrides: [shortcut],
      });
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
    expect(
      decodeServerSettings({
        projectSettingsOverrides: {
          [projectId]: { defaultAutoPull: true, shortcutOverrides: "mod+j" },
        },
      }).projectSettingsOverrides[projectId],
    ).toEqual({ defaultAutoPull: true });
    const tooMany = {
      [projectId]: { shortcutOverrides: Array.from({ length: 257 }, () => shortcut) },
    };
    expect(() => decodeServerSettingsPatch({ projectSettingsOverrides: tooMany })).toThrow();
  });

  describe("with the entry an edit was built from", () => {
    const patch = {
      projectSettingsOverrides: { "project-a": null, "project-b": { defaultAutoPull: true } },
      projectSettingsBase: {
        "project-a": {
          workflow: { planDelivery: "everyTask", allowExternalConnectors: false },
          providerInstances: { codex_work: { enabled: false } },
          addedByNewerServer: { mode: "kept" },
        },
        "project-b": {},
      },
    };

    it("sends it whole, with keys only a newer server knows", () => {
      const decoded = decodeServerSettingsPatch(patch);
      expect(encodeServerSettingsPatch(decoded)).toEqual(patch);
      expect(decodeClientServerSettingsPatch(patch)).toEqual(decoded);
      expect(isServerSettingsPatch(decoded)).toBe(true);
    });

    it("needs no more than permission to change settings", () => {
      for (const sent of [patch, { projectSettingsBase: patch.projectSettingsBase }]) {
        expect(requiredScopesForServerSettingsPatch(decodeServerSettingsPatch(sent))).toEqual([
          "settings:write",
        ]);
      }
    });

    it("is ignored by a server that replaces entries whole", () => {
      expect(decodeOlderServerSettingsPatch(patch)).toEqual({
        projectSettingsOverrides: patch.projectSettingsOverrides,
      });
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("keeps a legacy Grok an older server still runs selectable", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(false);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(false);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);
