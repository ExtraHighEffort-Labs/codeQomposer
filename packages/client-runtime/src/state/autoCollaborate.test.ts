import {
  DEFAULT_SERVER_SETTINGS,
  type ExecutionEnvironmentCapabilities,
  ProjectId,
  type ServerConfig,
  type ServerSettings,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import { autoCollaboratePatch, resolveAutoCollaborate } from "./autoCollaborate.ts";

const projectId = ProjectId.make("project");
const otherId = ProjectId.make("other");

const resolve = (
  settings: ServerSettings,
  {
    capabilities = { agentRoles: true, studioCollaboration: true },
    rolesEnabled = true,
    lockedSettings,
  }: {
    capabilities?: Partial<ExecutionEnvironmentCapabilities>;
    rolesEnabled?: boolean;
    lockedSettings?: string[];
  } = {},
) =>
  resolveAutoCollaborate(
    {
      environment: { capabilities } as ServerConfig["environment"],
      settings,
      ...(lockedSettings && { managedPolicy: { organization: "Acme", lockedSettings } }),
    },
    rolesEnabled,
    projectId,
  );

describe("auto-collaborate", () => {
  it("changes one project alone, then follows the machine again", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
    };
    expect(resolve(settings)).toMatchObject({ on: false, overridden: false });

    const on = applyServerSettingsPatch(settings, autoCollaboratePatch(settings, projectId, true));
    expect(on.autoApproveRoleHandoffs).toBe(false);
    expect(on.projectSettingsOverrides).toEqual({
      [projectId]: { defaultAutoPull: true, autoApproveRoleHandoffs: true },
    });
    expect(resolve(on)).toMatchObject({ on: true, overridden: true, machineDefault: false });

    const inherited = applyServerSettingsPatch(on, autoCollaboratePatch(on, projectId, null));
    expect(inherited.projectSettingsOverrides[projectId]).toEqual({ defaultAutoPull: true });
    expect(resolve(inherited)).toMatchObject({ on: false, overridden: false });
  });

  it("keeps a project asking first when the machine default is on", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      autoApproveRoleHandoffs: true,
      projectSettingsOverrides: { [otherId]: { autoApproveRoleHandoffs: false } },
    };
    const off = applyServerSettingsPatch(
      settings,
      autoCollaboratePatch(settings, projectId, false),
    );
    expect(resolve(off)).toMatchObject({ on: false, overridden: true, machineDefault: true });
    expect(off.projectSettingsOverrides[otherId]).toEqual({ autoApproveRoleHandoffs: false });
  });

  it("turns off again before the first save has come back", () => {
    const settings = DEFAULT_SERVER_SETTINGS;
    const saved = [true, false].reduce(
      (current, value) =>
        applyServerSettingsPatch(current, autoCollaboratePatch(settings, projectId, value)),
      settings,
    );
    expect(resolve(saved)).toMatchObject({ on: false, overridden: true });
  });

  it("is offered only where the server supports it, and can always be turned off", () => {
    const on: ServerSettings = { ...DEFAULT_SERVER_SETTINGS, autoApproveRoleHandoffs: true };
    expect(resolve(on, { capabilities: { agentRoles: true, studioRoom: true } })).toBeNull();
    expect(resolve(DEFAULT_SERVER_SETTINGS, { rolesEnabled: false })).toBeNull();
    expect(resolve(on, { rolesEnabled: false })).toMatchObject({ on: true });
    expect(resolve(on, { lockedSettings: ["autoApproveRoleHandoffs"] })).toMatchObject({
      managedBy: "Acme",
    });
  });
});
