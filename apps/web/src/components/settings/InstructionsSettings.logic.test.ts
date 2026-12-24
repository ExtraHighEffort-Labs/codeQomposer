import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { AgentProfiles, previewAgentProfile, profileValues } from "./InstructionsSettings.logic";
import { planScopedSettingsClear, planScopedSettingsPatch } from "./scopedSettings";
import { resolveSettingsScope } from "./settingsScope";

const decodeProfiles = Schema.decodeUnknownSync(AgentProfiles);
const profile = {
  name: "Build",
  defaultRuntimeMode: "full-access",
  responseStreamingMode: "paragraph",
} as const;
const parent = {
  ...DEFAULT_SERVER_SETTINGS,
  defaultRuntimeMode: "approval-required",
  responseStreamingMode: "turn",
} as const;

it("keeps prompts and access grants out of saved profiles and rejects broader or locked changes under managed policy", () => {
  const settings = {
    ...parent,
    threadTitleInstructions: "private",
    enableAgentBrowserAccess: true,
  };
  expect(profileValues(settings)).toEqual({
    defaultRuntimeMode: "approval-required",
    responseStreamingMode: "turn",
  });
  const [decoded] = decodeProfiles([{ ...settings, ...profile }]);
  expect(decoded).toEqual(profile);
  expect(() => decodeProfiles([{ ...profile, defaultRuntimeMode: "unknown" }])).toThrow();
  for (const policy of [
    { organization: "Team", lockedSettings: ["responseStreamingMode"] },
    { organization: "Team", lockedSettings: ["defaultRuntimeMode"] },
    { organization: "Team", lockedSettings: [], limits: { maxRuntimeMode: "auto" as const } },
  ]) {
    expect(previewAgentProfile(profile, settings, policy).patch).toBeNull();
  }
});

it("applies only the previewed pair and restores each parent value independently without changing other overrides", () => {
  const environmentId = EnvironmentId.make("desk");
  const id = ProjectId.make("project");
  const settings = {
    ...parent,
    projectSettingsOverrides: { [id]: { threadTitleInstructions: "Keep short" } },
  };
  const environment = {
    environmentId,
    label: "Desk",
    connection: { phase: "connected" as const },
    serverConfig: { settings },
  };
  const groups = buildSidebarProjectSnapshots({
    projects: [
      {
        id,
        environmentId,
        title: "Project",
        workspaceRoot: "/workspace/project",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    settings: DEFAULT_CLIENT_SETTINGS,
    primaryEnvironmentId: environmentId,
    resolveEnvironmentLabel: () => "Desk",
  });
  const scope = resolveSettingsScope({ project: groups[0]!.projectKey }, groups, [environment]);
  const preview = previewAgentProfile(profile, settings, undefined);
  expect(preview.raises).toBe(true);
  expect(preview.patch).toEqual({
    defaultRuntimeMode: "full-access",
    responseStreamingMode: "paragraph",
  });
  const [apply] = planScopedSettingsPatch(scope, [environment], preview.patch!).serverWrites;
  const applied = applyServerSettingsPatch(settings, apply!.patch);
  expect(profileValues(applied)).toEqual(profileValues(parent));
  expect(
    previewAgentProfile(profile, resolveProjectSettings(applied, id).settings, undefined).matches,
  ).toBe(true);
  const [reset] = planScopedSettingsClear(
    scope,
    [{ ...environment, serverConfig: { settings: applied } }],
    ["defaultRuntimeMode"],
  ).serverWrites;
  const restored = applyServerSettingsPatch(applied, reset!.patch);
  expect(restored.projectSettingsOverrides[id]).toEqual({
    threadTitleInstructions: "Keep short",
    responseStreamingMode: "paragraph",
  });
  expect(resolveProjectSettings(restored, id).settings.defaultRuntimeMode).toBe(
    parent.defaultRuntimeMode,
  );
});
