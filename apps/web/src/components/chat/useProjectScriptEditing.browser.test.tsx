import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  type ProjectScript,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const updateSettings = vi.hoisted(() => vi.fn());
const capabilities = vi.hoisted(() => ({ projectSettingsOverrides: true }));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => [],
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: () => Atom.make({ keybindings: [], environment: { capabilities } }),
      updateSettings: "updateSettings",
    } as unknown as typeof actual.serverEnvironment,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: string) =>
    command === "updateSettings" ? updateSettings : vi.fn()) as never,
}));

import { useProjectScriptEditing } from "./useProjectScriptEditing";

const environmentId = EnvironmentId.make("remote");
const projectId = ProjectId.make("project");
const script = (id: string): ProjectScript => ({
  id,
  name: id,
  command: `vp ${id}`,
  icon: "lint",
  runOnWorktreeCreate: false,
});
const stored = { defaultAutoPull: true, defaultProjectScripts: [script("lint"), script("test")] };

type Editing = ReturnType<typeof useProjectScriptEditing>;
function Probe(props: { onResult: (editing: Editing) => void }) {
  props.onResult(
    useProjectScriptEditing({
      environmentId,
      project: { id: projectId, environmentId, workspaceRoot: "/repo" } as never,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        ...DEFAULT_CLIENT_SETTINGS,
        projectSettingsOverrides: { [projectId]: stored },
      },
    }),
  );
  return null;
}

it.each([
  {
    server: "names the entry it edited",
    supported: true,
    patch: {
      projectSettingsOverrides: {
        [projectId]: { ...stored, defaultProjectScripts: [script("test")] },
      },
      projectSettingsBase: { [projectId]: stored },
    },
  },
  {
    server: "sends scripts alone to a server without project entries",
    supported: false,
    patch: { projectScriptOverrides: { [projectId]: [script("test")] } },
  },
])("$server", async ({ supported, patch }) => {
  capabilities.projectSettingsOverrides = supported;
  updateSettings.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  let editing: Editing | undefined;
  await using _view = await render(<Probe onResult={(next) => (editing = next)} />);
  await act(async () => {
    await editing!.deleteProjectScript("lint");
  });
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ environmentId, input: { patch } });
});
