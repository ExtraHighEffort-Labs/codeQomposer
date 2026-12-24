import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type KeybindingCommand,
  type KeybindingRule,
  ProjectId,
  type ScopedProjectRef,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it, vi } from "vite-plus/test";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { createScopedSettingsWriter } from "./scopedSettings";
import { resolveSettingsScope, type SettingsScopeSearch } from "./settingsScope";
import { planProjectShortcutSave, resolveShortcutProject } from "./useShortcutScope.logic";

function environment(
  id: string,
  settings: Partial<ServerSettings> = {},
  options: { connected?: boolean; current?: boolean } = {},
) {
  return {
    environmentId: EnvironmentId.make(id),
    label: id,
    connection: {
      phase: options.connected === false ? ("offline" as const) : ("connected" as const),
    },
    serverConfig: {
      settings: { ...DEFAULT_SERVER_SETTINGS, ...settings },
      environment: {
        serverVersion: "0.0.0",
        capabilities: { projectShortcutOverrides: options.current !== false },
      },
    },
  };
}

const rule = (command: KeybindingCommand, key: string): KeybindingRule => ({ command, key });
const terminal = rule("terminal.toggle", "mod+alt+t");
const ownPreview = rule("preview.toggle", "mod+shift+p");
const ctrlAltJ = rule("preview.toggle", "mod+alt+j");

const server = EnvironmentId.make("Server");
const laptop = EnvironmentId.make("Laptop");
const offline = EnvironmentId.make("Offline");
const projectId = ProjectId.make("project");
const laptopProjectId = ProjectId.make("laptop-project");
const serverRef = { environmentId: server, projectId };
const laptopRef = { environmentId: laptop, projectId: laptopProjectId };

const serverMember = {
  id: projectId,
  environmentId: server,
  title: "Orchard & Bloom",
  workspaceRoot: "/repo",
  physicalProjectKey: `${server}:/repo`,
  environmentLabel: "Server",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const laptopMember = {
  ...serverMember,
  id: laptopProjectId,
  environmentId: laptop,
  physicalProjectKey: `${laptop}:/repo`,
  environmentLabel: "Laptop",
};
const group: SidebarProjectSnapshot = {
  ...serverMember,
  projectKey: "orchard",
  displayName: "Orchard & Bloom",
  memberProjects: [serverMember, laptopMember],
  memberProjectRefs: [serverRef, laptopRef],
  groupedProjectCount: 2,
  environmentPresence: "remote-only",
  allRemoteMembersAreDesktopLocal: false,
  allRemoteMembersAreWsl: false,
  remoteEnvironmentLabels: ["Server", "Laptop"],
  pinned: false,
  archived: false,
};
const scopeEnvironments = [server, laptop, offline].map((id) => ({ environmentId: id, label: id }));
const bothReachable = [
  { environmentId: server, projectId: null },
  { environmentId: laptop, projectId: null },
];

describe("resolveShortcutProject", () => {
  it.each<{
    name: string;
    search: SettingsScopeSearch;
    chat: ScopedProjectRef | null;
    target?: { environmentId: EnvironmentId; projectId: ProjectId };
    targets?: typeof bothReachable;
    expected: { members: readonly (typeof serverMember)[]; shown: typeof serverMember } | null;
  }>([
    {
      name: "a picked project takes every checkout and shows the one Settings shows",
      search: { project: group.projectKey },
      chat: null,
      target: laptopRef,
      expected: { members: [serverMember, laptopMember], shown: laptopMember },
    },
    {
      name: "a picked checkout is the only one, whatever chat is open",
      search: {
        project: group.projectKey,
        machine: server,
        checkout: serverMember.physicalProjectKey,
      },
      chat: laptopRef,
      expected: { members: [serverMember], shown: serverMember },
    },
    {
      name: "with no project picked, the chat's project takes every checkout",
      search: {},
      chat: laptopRef,
      expected: { members: [serverMember, laptopMember], shown: laptopMember },
    },
    {
      name: "a picked machine keeps the chat's project to its checkouts there",
      search: { machine: server },
      chat: laptopRef,
      expected: { members: [serverMember], shown: serverMember },
    },
    {
      name: "a chat whose checkout is out of reach shows one a save reaches",
      search: {},
      chat: laptopRef,
      targets: [{ environmentId: server, projectId: null }],
      expected: { members: [serverMember, laptopMember], shown: serverMember },
    },
    {
      name: "no project on a picked machine without the chat's project",
      search: { machine: offline },
      chat: laptopRef,
      expected: null,
    },
    { name: "no project without a chat", search: {}, chat: null, expected: null },
    {
      name: "no project for a chat in no known project",
      search: {},
      chat: { environmentId: laptop, projectId: ProjectId.make("removed") },
      expected: null,
    },
    {
      name: "no project for a selection that is gone",
      search: { project: "removed" },
      chat: laptopRef,
      expected: null,
    },
  ])("$name", ({ search, chat, target = null, targets = bothReachable, expected }) => {
    const scope = resolveSettingsScope(search, [group], scopeEnvironments);
    const project = resolveShortcutProject(scope, [group], chat, { target, targets });
    expect(project && { members: project.members, shown: project.shown }).toEqual(expected);
    if (project) expect(project.label).toBe("Orchard & Bloom");
  });
});

describe("planProjectShortcutSave", () => {
  it("changes one command on each checkout from its own copy and keeps the rest of each", () => {
    const secondProjectId = ProjectId.make("second-checkout");
    const environments = [
      environment("Server", {
        projectSettingsOverrides: {
          [projectId]: { defaultAutoPull: true, shortcutOverrides: [terminal, ownPreview] },
          [secondProjectId]: { shortcutOverrides: [ctrlAltJ] },
        },
      }),
      environment("Laptop", {
        projectSettingsOverrides: { [laptopProjectId]: { shortcutOverrides: [ownPreview] } },
      }),
    ];
    const save = (saved: KeybindingRule | null, undo = false) =>
      planProjectShortcutSave(
        [serverRef, { environmentId: server, projectId: secondProjectId }, laptopRef],
        environments,
        "preview.toggle",
        saved,
        undo
          ? [
              { environmentId: server, settings: environments[0]!.serverConfig.settings },
              { environmentId: laptop, settings: DEFAULT_SERVER_SETTINGS },
            ]
          : undefined,
      ).serverWrites.map((write) => [
        write.environmentId,
        applyServerSettingsPatch(write.previous, write.patch).projectSettingsOverrides,
      ]);

    expect(save(ctrlAltJ)).toEqual([
      [
        server,
        {
          [projectId]: { defaultAutoPull: true, shortcutOverrides: [terminal, ctrlAltJ] },
          [secondProjectId]: { shortcutOverrides: [ctrlAltJ] },
        },
      ],
      [laptop, { [laptopProjectId]: { shortcutOverrides: [ctrlAltJ] } }],
    ]);
    expect(save(null)).toEqual([
      [server, { [projectId]: { defaultAutoPull: true, shortcutOverrides: [terminal] } }],
      [laptop, {}],
    ]);
    expect(save(ownPreview, true)).toEqual([
      [
        server,
        {
          [projectId]: { defaultAutoPull: true, shortcutOverrides: [terminal, ownPreview] },
          [secondProjectId]: { shortcutOverrides: [ctrlAltJ] },
        },
      ],
      [laptop, {}],
    ]);
  });

  it("writes only to connected environments that keep project shortcuts", () => {
    const outdated = environment("Laptop", {}, { current: false });
    const disconnected = environment("Server", {}, { connected: false });
    const plan = (environments: ReturnType<typeof environment>[]) =>
      planProjectShortcutSave([serverRef, laptopRef], environments, "preview.toggle", ctrlAltJ);

    expect(plan([environment("Server"), outdated]).serverWrites).toMatchObject([
      { environmentId: server },
    ]);
    expect(plan([disconnected, outdated])).toMatchObject({
      serverWrites: [],
      unavailableReason:
        "Connect the selected checkouts, or update their environments, to save a project override.",
    });
  });

  it("saves and takes back over a copy that trails its saves and another client's", async () => {
    const copy: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: { [projectId]: { shortcutOverrides: [terminal] } },
    };
    // Another client's save the copy never hears about, like this client's own saves.
    let stored = applyServerSettingsPatch(copy, {
      projectSettingsOverrides: {
        [projectId]: { shortcutOverrides: [terminal], defaultAutoPull: true },
      },
      projectSettingsBase: { [projectId]: { shortcutOverrides: [terminal] } },
    });
    const persistServer = vi.fn(async ({ input }: { input: { patch: ServerSettingsPatch } }) => {
      stored = applyServerSettingsPatch(stored, input.patch);
      return { _tag: "Success" as const, value: stored };
    });
    const write = createScopedSettingsWriter(() => copy);
    const save = (saved: KeybindingRule | null) =>
      write(
        [environment("Server", copy)],
        (current) => planProjectShortcutSave([serverRef], current, "preview.toggle", saved),
        persistServer,
        vi.fn(),
      );

    await Promise.all([save(ctrlAltJ), save(null)]);

    expect(persistServer).toHaveBeenCalledTimes(2);
    expect(stored.projectSettingsOverrides[projectId]).toEqual({
      shortcutOverrides: [terminal],
      defaultAutoPull: true,
    });
  });
});
