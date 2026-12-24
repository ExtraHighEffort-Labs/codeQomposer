import { DEFAULT_SERVER_SETTINGS, ProjectId, type ServerSettings } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import { mcpServerSwitchPatch, skillRows, skillSwitchPatch } from "./toolDefaults.logic";

const projectId = ProjectId.make("project");
const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    linear: {
      enabled: true,
      transport: {
        type: "http",
        url: "https://mcp.linear.app/mcp",
        headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
      },
    },
  },
  disabledSkills: ["Grill-Me"],
};
const effective = (current: ServerSettings) => resolveProjectSettings(current, projectId).settings;

describe("tool defaults", () => {
  it("switches an environment's server without dropping its saved key", () => {
    const next = applyServerSettingsPatch(
      settings,
      mcpServerSwitchPatch(settings, null, "linear", false),
    );
    expect(next.mcpServers.linear).toEqual({ ...settings.mcpServers.linear, enabled: false });
  });

  it("switches an inherited server for one project and follows the environment again", () => {
    const off = applyServerSettingsPatch(
      settings,
      mcpServerSwitchPatch(settings, projectId, "linear", false),
    );
    expect(off.projectSettingsOverrides[projectId]?.mcpServers).toEqual({
      linear: { enabled: false },
    });
    expect(effective(off).mcpServers.linear?.enabled).toBe(false);
    expect(off.mcpServers.linear?.enabled).toBe(true);

    const on = applyServerSettingsPatch(off, mcpServerSwitchPatch(off, projectId, "linear", true));
    expect(on.projectSettingsOverrides[projectId]?.mcpServers).toBeUndefined();
    expect(effective(on).mcpServers.linear?.enabled).toBe(true);
  });

  it("switches back before the first switch has come back from the server", () => {
    const [server, skill] = [
      [
        mcpServerSwitchPatch(settings, projectId, "linear", false),
        mcpServerSwitchPatch(settings, projectId, "linear", true),
      ],
      [
        skillSwitchPatch(settings, projectId, "grill-me", true),
        skillSwitchPatch(settings, projectId, "grill-me", false),
      ],
    ].map((patches) => patches.reduce(applyServerSettingsPatch, settings));
    expect(effective(server!).mcpServers.linear?.enabled).toBe(true);
    expect(effective(skill!).disabledSkills).toEqual(["Grill-Me"]);
  });

  it("keeps a project's own server when it is switched off", () => {
    const transport = { type: "stdio" as const, command: "tracker-mcp", args: [], env: [] };
    const own: ServerSettings = {
      ...settings,
      projectSettingsOverrides: {
        [projectId]: { mcpServers: { tracker: { enabled: true, transport } } },
      },
    };
    const next = applyServerSettingsPatch(
      own,
      mcpServerSwitchPatch(own, projectId, "tracker", false),
    );
    expect(next.projectSettingsOverrides[projectId]?.mcpServers).toEqual({
      tracker: { enabled: false, transport },
    });
  });

  it("matches skill names whatever their case, for the environment and for a project", () => {
    expect(skillSwitchPatch(settings, null, "grill-me", true)).toEqual({ disabledSkills: [] });
    expect(skillSwitchPatch(settings, null, "prepare-pr", false)).toEqual({
      disabledSkills: ["Grill-Me", "prepare-pr"],
    });

    const shown = applyServerSettingsPatch(
      settings,
      skillSwitchPatch(settings, projectId, "grill-me", true),
    );
    expect(shown.projectSettingsOverrides[projectId]?.disabledSkills).toEqual({
      "grill-me": false,
    });
    expect(effective(shown).disabledSkills).toEqual([]);
    const hidden = applyServerSettingsPatch(
      shown,
      skillSwitchPatch(shown, projectId, "GRILL-ME", false),
    );
    expect(hidden.projectSettingsOverrides[projectId]?.disabledSkills).toBeUndefined();
  });

  it("lists a hidden skill no agent reports, so it can be shown again", () => {
    expect(skillRows([{ name: "prepare-pr" }], ["grill-me"])).toEqual([
      { name: "grill-me", enabled: false },
      { name: "prepare-pr", enabled: true },
    ]);
  });
});
