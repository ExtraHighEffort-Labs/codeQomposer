import {
  DEFAULT_SERVER_SETTINGS,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  ProjectId,
  type ProjectSettingsOverrides,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { createModelSelection } from "./model.ts";
import {
  clearProjectSettingsOverrides,
  hasProjectSettingsOverrides,
  projectEntriesPatch,
  projectWorkflowPatch,
  resolveNewThreadEnvMode,
  resolveProjectSettings,
  resolveSendEnvMode,
  resolveWorktreeCleanup,
} from "./projectSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const projectId = ProjectId.make("project-a");
const otherProjectId = ProjectId.make("project-b");

describe("resolveSendEnvMode", () => {
  // regression: #21404 non-git projects send from the current checkout, git repos keep their mode
  it.each(["worktree"] as const)("uses local for non-git projects requesting %s", (mode) => {
    expect(resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: false })).toBe("local");
  });

  it.each(["worktree"] as const)("preserves %s for git repositories", (mode) => {
    expect(resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: true })).toBe(mode);
    expect(
      resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: false, tracksGitRepositories: true }),
    ).toBe(mode);
  });
});

describe("resolveProjectSettings", () => {
  it("applies overrides per key and reports their source", () => {
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultAutoPull: true,
      sidebarAutoSettleAfterDays: 3,
      projectSettingsOverrides: {
        [projectId]: {
          defaultAutoPull: false,
          sidebarAutoSettleAfterDays: null,
          // Retired: saved with the entry, never applied.
          sidebarAutoSettleOnMerge: false,
        },
      },
    });
    const resolved = resolveProjectSettings(settings, projectId);
    expect(resolved.overrides.sidebarAutoSettleOnMerge).toBe(false);
    expect(resolved.settings.sidebarAutoSettleOnMerge).toBe(settings.sidebarAutoSettleOnMerge);
    expect(resolved.settings.defaultAutoPull).toBe(false);
    expect(resolved.settings.sidebarAutoSettleAfterDays).toBeNull();
    expect(resolved.settings.defaultThreadEnvMode).toBe(settings.defaultThreadEnvMode);
    expect(resolved.sources.defaultAutoPull).toBe("project");
    expect(resolved.sources.sidebarAutoSettleAfterDays).toBe("project");
    expect(resolved.sources.defaultThreadEnvMode).toBe("environment");
    expect(resolveProjectSettings(settings, otherProjectId).settings.defaultAutoPull).toBe(true);
  });

  it("sends handoffs automatically only where a person turned it on", () => {
    const resolve = (settings: ServerSettings, id = projectId) =>
      resolveProjectSettings(settings, id).settings.autoApproveRoleHandoffs;
    expect(resolve(DEFAULT_SERVER_SETTINGS)).toBe(false);

    const everywhere = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      autoApproveRoleHandoffs: true,
    });
    expect(resolve(everywhere)).toBe(true);
    const choose = (settings: ServerSettings, value: boolean) =>
      applyServerSettingsPatch(
        settings,
        projectEntriesPatch(settings, { [projectId]: { autoApproveRoleHandoffs: value } }, [
          "autoApproveRoleHandoffs",
        ]),
      );
    const off = choose(everywhere, false);
    expect(resolve(off)).toBe(false);
    expect(resolve(off, otherProjectId)).toBe(true);
    expect(resolve(choose(off, true))).toBe(true);
    const onlyHere = choose(DEFAULT_SERVER_SETTINGS, true);
    expect(resolve(onlyHere)).toBe(true);
    expect(resolve(onlyHere, otherProjectId)).toBe(false);
  });

  it("honours the aggregate's own fields only until the server has folded them", () => {
    const aggregateModel = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.5");
    const project = {
      defaultModelSelection: aggregateModel,
      defaultThreadEnvMode: "local" as const,
    };
    const unfolded = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: false },
      projectId,
      project,
    );
    expect(unfolded.settings.defaultModelSelection).toEqual(aggregateModel);
    expect(unfolded.settings.defaultThreadEnvMode).toBe("local");
    expect(unfolded.sources.defaultModelSelection).toBe("project");
    const overridden = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsFolded: false,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "worktree" } },
      },
      projectId,
      project,
    );
    expect(overridden.settings.defaultThreadEnvMode).toBe("worktree");
    const folded = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true },
      projectId,
      project,
    );
    expect(folded.settings.defaultModelSelection).toBeNull();
    expect(folded.sources.defaultModelSelection).toBe("environment");
  });

  it("keeps the environment default model when the override's provider is disabled", () => {
    const envSelection = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.6-mini");
    const disabledSelection = createModelSelection(ProviderInstanceId.make("claudeAgent"), "opus");
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      sourceControlWriterModelSelection: envSelection,
      reviewGuideModelSelection: envSelection,
      providerInstances: {
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: false,
        },
      },
      projectSettingsOverrides: {
        [projectId]: {
          defaultModelSelection: disabledSelection,
          sourceControlWriterModelSelection: disabledSelection,
          reviewGuideModelSelection: disabledSelection,
        },
      },
    });
    const resolved = resolveProjectSettings(settings, projectId);
    expect(resolved.settings.defaultModelSelection).toBeNull();
    expect(resolved.sources.defaultModelSelection).toBe("environment");
    expect(resolved.settings.sourceControlWriterModelSelection).toEqual(envSelection);
    expect(resolved.sources.sourceControlWriterModelSelection).toBe("environment");
    expect(resolved.settings.reviewGuideModelSelection).toEqual(envSelection);
    expect(resolved.sources.reviewGuideModelSelection).toBe("environment");
  });

  // regression: #17556 a hidden project default silently became the catalog's first model
  it.each([
    ["hidden", ["gpt-5.6-terra", "gpt-5.6-sol"], [], "gpt-6.1-sol", "environment"],
    ["visible", ["gpt-5.6-terra"], [], "gpt-5.6-sol", "project"],
  ] as const)(
    "resolves a %s project default model against the environment default",
    (_visibility, hiddenModels, customModels, expectedModel, expectedSource) => {
      const codex = ProviderInstanceId.make("codex");
      const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
        defaultModelSelection: createModelSelection(codex, "gpt-6.1-sol"),
        providerInstances: {
          [codex]: { driver: ProviderDriverKind.make("codex"), config: { customModels } },
        },
        providerModelPreferences: { [codex]: { hiddenModels, modelOrder: [] } },
        projectSettingsOverrides: {
          [projectId]: { defaultModelSelection: createModelSelection(codex, "gpt-5.6-sol") },
        },
      });
      const resolved = resolveProjectSettings(settings, projectId);
      expect(resolved.settings.defaultModelSelection?.model).toBe(expectedModel);
      expect(resolved.sources.defaultModelSelection).toBe(expectedSource);
      expect(resolved.overrides.defaultModelSelection?.model).toBe("gpt-5.6-sol");
    },
  );

  it("moves text generation off an instance the project turned off", () => {
    const codex = ProviderInstanceId.make("codex");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: createModelSelection(codex, "gpt-5"),
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [codex]: { enabled: false } } },
      },
    };
    expect(
      resolveProjectSettings(settings, projectId).settings.textGenerationModelSelection.instanceId,
    ).toBe(ProviderInstanceId.make("claudeAgent"));
    expect(
      resolveProjectSettings(settings, otherProjectId).settings.textGenerationModelSelection,
    ).toEqual(settings.textGenerationModelSelection);
  });
});

describe("resolveProjectSettings with a t3.json", () => {
  it("walks project override, environment value, file, then built-in for file-backed keys", () => {
    const file = { defaultThreadEnvMode: "worktree" as const };
    const fromOverride = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "local" } },
      },
      projectId,
      null,
      file,
    );
    expect(fromOverride.settings.defaultThreadEnvMode).toBe("local");
    expect(fromOverride.sources.defaultThreadEnvMode).toBe("project");

    const fromEnvironment = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: "local" },
      projectId,
      null,
      file,
    );
    expect(fromEnvironment.settings.defaultThreadEnvMode).toBe("local");
    expect(fromEnvironment.sources.defaultThreadEnvMode).toBe("environment");

    const fromFile = resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, file);
    expect(fromFile.settings.defaultThreadEnvMode).toBe("worktree");
    expect(fromFile.sources.defaultThreadEnvMode).toBe("t3.json");

    const builtIn = resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, null);
    expect(builtIn.settings.defaultThreadEnvMode).toBe("local");
    expect(builtIn.sources.defaultThreadEnvMode).toBe("environment");
    const nullOverride = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: null } as never },
      },
      projectId,
      null,
      file,
    );
    expect(nullOverride.settings.defaultThreadEnvMode).toBe("worktree");
    expect(nullOverride.sources.defaultThreadEnvMode).toBe("t3.json");
    expect(
      resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, {}).sources
        .defaultThreadEnvMode,
    ).toBe("environment");
  });
});

describe("resolveNewThreadEnvMode", () => {
  const worktreeEnvironment = resolveProjectSettings(
    { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: "worktree" },
    projectId,
    null,
    null,
  );
  const newProject = {
    projectSettings: worktreeEnvironment,
    workspaceRoot: "/data/projects/pinball-stats",
    newProjectsRoot: "/data/projects/",
    projectHasThreads: false,
  };

  it("starts a new project's first thread in its checkout", () => {
    expect(resolveNewThreadEnvMode(newProject)).toBe("local");
    expect(
      resolveNewThreadEnvMode({
        ...newProject,
        workspaceRoot: "C:\\Data\\Projects\\Pinball-Stats",
        newProjectsRoot: "c:/data/projects",
      }),
    ).toBe("local");
  });

  it("keeps the configured default once the project has a thread or is not a new project", () => {
    expect(resolveNewThreadEnvMode({ ...newProject, projectHasThreads: true })).toBe("worktree");
    expect(resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects" })).toBe(
      "worktree",
    );
    expect(
      resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects/a/nested" }),
    ).toBe("worktree");
    expect(resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects-old/a" })).toBe(
      "worktree",
    );
    expect(resolveNewThreadEnvMode({ ...newProject, newProjectsRoot: undefined })).toBe("worktree");
  });
});

describe("projectSettingsOverrides patches", () => {
  it("replaces a project's entry, removes it with null, and drops empty entries", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
        [otherProjectId]: { defaultAutoPull: false },
      },
    });
    expect(hasProjectSettingsOverrides(first)).toBe(true);
    const replaced = applyServerSettingsPatch(first, {
      projectSettingsOverrides: { [projectId]: { enableAgentBrowserAccess: false } },
    });
    expect(replaced.projectSettingsOverrides[projectId]).toEqual({
      enableAgentBrowserAccess: false,
    });
    expect(replaced.projectSettingsOverrides[otherProjectId]).toEqual({ defaultAutoPull: false });
    const emptied = applyServerSettingsPatch(replaced, {
      projectSettingsOverrides: { [projectId]: {} },
    });
    expect(emptied.projectSettingsOverrides[projectId]).toBeUndefined();
    const removed = applyServerSettingsPatch(replaced, {
      projectSettingsOverrides: { [projectId]: null },
    });
    expect(removed.projectSettingsOverrides).toEqual({
      [otherProjectId]: { defaultAutoPull: false },
    });
    expect(hasProjectSettingsOverrides(DEFAULT_SERVER_SETTINGS)).toBe(false);
  });

  it("derives the legacy per-key maps from the generic record", () => {
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
        [otherProjectId]: { defaultProjectScripts: [] },
      },
    });
    expect(settings.projectAutoPullOverrides).toEqual({ [projectId]: true });
    expect(settings.projectAgentBrowserAccessOverrides).toEqual({ [projectId]: false });
    expect(settings.projectScriptOverrides).toEqual({ [otherProjectId]: [] });
  });

  it("translates legacy per-key patches into the generic record", () => {
    const written = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectAutoPullOverrides: { [projectId]: true },
      projectAgentBrowserAccessOverrides: { [projectId]: false, [otherProjectId]: true },
    });
    expect(written.projectSettingsOverrides).toEqual({
      [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
      [otherProjectId]: { enableAgentBrowserAccess: true },
    });
    const cleared = applyServerSettingsPatch(written, {
      projectAgentBrowserAccessOverrides: { [projectId]: null, [otherProjectId]: null },
    });
    expect(cleared.projectSettingsOverrides).toEqual({ [projectId]: { defaultAutoPull: true } });
  });
});

describe("projectEntriesPatch", () => {
  const entry = { defaultAutoPull: true, workflow: { planDelivery: "everyTask" as const } };
  const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    projectSettingsOverrides: {
      [projectId]: entry,
      [ProjectId.make("project-c")]: { defaultAutoPull: false },
    },
  });

  it.each([
    [
      "an edited and a new entry",
      { [projectId]: { ...entry, defaultAutoPull: false }, [otherProjectId]: entry },
      { [projectId]: entry, [otherProjectId]: {} },
    ],
    [
      "a removed entry and one that was not there",
      { [projectId]: null, [otherProjectId]: null },
      { [projectId]: entry, [otherProjectId]: {} },
    ],
    ["no entries", {}, {}],
  ])("carries the entry each change was built from for %s", (_name, entries, base) => {
    expect(projectEntriesPatch(settings, entries)).toEqual({
      projectSettingsOverrides: entries,
      projectSettingsBase: base,
    });
  });

  // Both patches are built before either is applied.
  it.each(["before", "after"])(
    "a reset keeps a setting saved %s it from the same copy",
    (order) => {
      const reset = projectEntriesPatch(settings, {
        [projectId]: clearProjectSettingsOverrides(settings, projectId, ["defaultAutoPull"]),
        [otherProjectId]: clearProjectSettingsOverrides(settings, otherProjectId, [
          "defaultAutoPull",
        ]),
      });
      const save = projectEntriesPatch(settings, {
        [projectId]: { ...entry, branchNamePrefix: "kn/" },
        [otherProjectId]: { workflow: { allowExternalConnectors: false } },
      });
      const next = (order === "before" ? [save, reset] : [reset, save]).reduce(
        applyServerSettingsPatch,
        settings,
      );
      expect(next.projectSettingsOverrides[projectId]).toEqual({
        branchNamePrefix: "kn/",
        workflow: { planDelivery: "everyTask" },
      });
      expect(next.projectSettingsOverrides[otherProjectId]).toEqual({
        workflow: { allowExternalConnectors: false },
      });
    },
  );
});

// A client's copy can trail its own saves, or hold a reply another client has since replaced.
describe("the settings an edit names", () => {
  const withEntry = (entry: ProjectSettingsOverrides | undefined): ServerSettings => ({
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: entry === undefined ? {} : { [projectId]: entry },
  });
  const decodePatch = Schema.decodeUnknownSync(ServerSettingsPatch);
  const stored = { branchNamePrefix: "kn/", workflow: { planDelivery: "everyTask" as const } };

  it.each([
    { name: "already shows the value", copy: { ...stored, defaultAutoPull: true } },
    { name: "shows another value", copy: { ...stored, defaultAutoPull: false } },
    { name: "has no entry", copy: undefined },
  ])("are saved when the copy $name", ({ copy }) => {
    const patch = projectEntriesPatch(
      withEntry(copy),
      { [projectId]: { ...copy, defaultAutoPull: true } },
      ["defaultAutoPull"],
    );
    for (const entry of [stored, { ...stored, defaultAutoPull: false }]) {
      expect(
        applyServerSettingsPatch(withEntry(entry), patch).projectSettingsOverrides[projectId],
      ).toEqual({ ...stored, defaultAutoPull: true });
    }
  });

  it.each(PROJECT_SCOPED_SERVER_SETTING_KEYS)(
    "are cleared when the copy does not show one: %s",
    (key) => {
      const copy = withEntry(undefined);
      const patch = decodePatch(projectEntriesPatch(copy, { [projectId]: null }, [key]));
      const value = patch.projectSettingsBase?.[projectId]?.[key];
      expect(value).toBeDefined();
      expect(
        applyServerSettingsPatch(withEntry({ ...stored, [key]: value }), patch)
          .projectSettingsOverrides[projectId],
      ).toEqual(key === "branchNamePrefix" ? { workflow: stored.workflow } : stored);
    },
  );

  it("leave what the edit does not name as it is stored", () => {
    const copy = withEntry({ ...stored, defaultAutoPull: true });
    const patch = projectEntriesPatch(
      copy,
      { [projectId]: { ...stored, defaultAutoPull: false } },
      ["defaultAutoPull"],
    );
    const newer = { branchNamePrefix: "tk/", workflow: { allowExternalConnectors: false } };
    expect(
      applyServerSettingsPatch(withEntry(newer), patch).projectSettingsOverrides[projectId],
    ).toEqual({ ...newer, defaultAutoPull: false });
  });

  const planning = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
  const off = { allowExternalConnectors: false };
  it.each([
    {
      name: "a field the copy already shows",
      fields: { planDelivery: "oncePerContext" as const },
      copy: { planDelivery: "oncePerContext" as const },
      expected: { planDelivery: "oncePerContext", planning, ...off },
    },
    {
      name: "a cleared field the copy does not show",
      fields: { planning: undefined },
      copy: {},
      expected: { planDelivery: "everyTask", ...off },
    },
  ])("apply in a workflow to $name", ({ fields, copy, expected }) => {
    const patch = projectWorkflowPatch(withEntry({ workflow: copy }), projectId, fields, {
      planDelivery: "everyTask",
      planning,
    });
    const next = applyServerSettingsPatch(
      withEntry({ workflow: { planDelivery: "everyTask", planning, ...off } }),
      decodePatch(patch),
    );
    expect(next.projectSettingsOverrides[projectId]).toEqual({ workflow: expected });
  });
});

describe("resolveWorktreeCleanup", () => {
  it("inherits machine rules, disables one project and keeps custom rules isolated", () => {
    const machine = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: {
        worktreeAfterDays: 8,
        worktreeSettledAfterDays: 2,
        worktreeKeepWhen: "any-local-files",
        worktreeOnDelete: true,
        logsAfterDays: 3,
      },
    });
    const inherited = resolveWorktreeCleanup(machine, projectId);
    expect(inherited).toMatchObject({
      worktreeSettledAfterDays: 2,
      worktreeKeepWhen: "any-local-files",
    });
    const off = applyServerSettingsPatch(machine, {
      projectSettingsOverrides: {
        [projectId]: { worktreeCleanup: { mode: "off" } },
      },
    });
    expect(resolveWorktreeCleanup(off, projectId)).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnDelete: false,
      worktreeOnMerge: false,
      worktreeUnchanged: false,
      worktreeLimit: null,
      worktreeKeepWhen: "any-local-files",
    });
    expect(resolveWorktreeCleanup(off, otherProjectId)).toEqual(inherited);
    const custom = applyServerSettingsPatch(off, {
      projectSettingsOverrides: {
        [projectId]: {
          worktreeCleanup: {
            mode: "custom",
            rules: { ...inherited, worktreeAfterDays: 15, worktreeSettledAfterDays: 0 },
          },
        },
      },
    });
    expect(resolveWorktreeCleanup(custom, projectId).worktreeAfterDays).toBe(15);
    expect(resolveWorktreeCleanup(custom, projectId).worktreeSettledAfterDays).toBe(0);
    expect(resolveWorktreeCleanup(custom, otherProjectId)).toEqual(inherited);
    expect(custom.storageCleanup.logsAfterDays).toBe(3);
    const reset = applyServerSettingsPatch(custom, {
      projectSettingsOverrides: {
        [projectId]: clearProjectSettingsOverrides(custom, projectId, ["worktreeCleanup"]),
      },
    });
    expect(resolveWorktreeCleanup(reset, projectId)).toEqual(inherited);
  });
  it("completes partial machine custom rules and preserves them across edits", () => {
    const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: { worktreeAfterDays: 8, worktreeSettledAfterDays: 0, worktreeOnDelete: true },
    });
    const custom = applyServerSettingsPatch(initial, {
      worktreeCleanup: { mode: "custom", rules: { worktreeOnMerge: true } },
    });
    const edited = applyServerSettingsPatch(custom, {
      worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 15 } },
    });
    expect(resolveWorktreeCleanup(edited, null)).toEqual({
      worktreeAfterDays: 15,
      worktreeSettledAfterDays: 0,
      worktreeOnDelete: true,
      worktreeOnMerge: true,
      worktreeUnchanged: false,
      worktreeLimit: null,
      worktreeKeepWhen: "uncommitted-changes",
    });
    expect(
      resolveWorktreeCleanup(applyServerSettingsPatch(edited, { worktreeCleanup: null }), null)
        .worktreeAfterDays,
    ).toBe(8);
  });
});
