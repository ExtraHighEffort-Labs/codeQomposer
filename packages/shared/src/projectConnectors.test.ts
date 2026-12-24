import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type ProjectSettingsOverrides,
  ProviderInstanceId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createModelSelection } from "./model.ts";
import { projectConnectorsPatch, projectConnectorState } from "./projectConnectors.ts";
import { projectEntriesPatch } from "./projectSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const projectId = ProjectId.make("project-a");
const otherProjectId = ProjectId.make("project-b");
const withEntry = (entry: object) =>
  applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    projectSettingsOverrides: { [projectId]: entry },
  });

describe("projectConnectorState", () => {
  it.each([
    [{}, "unset"],
    [{ defaultAutoPull: true }, "unset"],
    [{ workflow: {} }, "unset"],
    [{ workflow: { planDelivery: "everyTask" } }, "unset"],
    [{ workflow: { allowExternalConnectors: false } }, "off"],
    [{ workflow: { allowExternalConnectors: true } }, "allowed"],
  ])("reads %o as %s", (entry, state) => {
    expect(projectConnectorState(withEntry(entry), projectId)).toBe(state);
  });
});

describe("projectConnectorsPatch", () => {
  it.each([
    [true, "allowed"],
    [false, "off"],
  ] as const)("records %s and keeps the project's other settings", (allow, state) => {
    const settings = withEntry({
      defaultAutoPull: true,
      workflow: { planDelivery: "everyTask", allowExternalConnectors: !allow },
    });
    const next = applyServerSettingsPatch(
      settings,
      projectConnectorsPatch(settings, [projectId], allow, !allow),
    );
    expect(projectConnectorState(next, projectId)).toBe(state);
    expect(next.projectSettingsOverrides[projectId]).toEqual({
      defaultAutoPull: true,
      workflow: { planDelivery: "everyTask", allowExternalConnectors: allow },
    });
  });

  it.each([true, false])("records %s for every project nobody chose for", (allow) => {
    const settings = withEntry({ defaultAutoPull: true, workflow: { planDelivery: "everyTask" } });
    const patch = projectConnectorsPatch(settings, [projectId, otherProjectId], allow, undefined);
    expect(applyServerSettingsPatch(settings, patch).projectSettingsOverrides).toEqual({
      [projectId]: {
        defaultAutoPull: true,
        workflow: { planDelivery: "everyTask", allowExternalConnectors: allow },
      },
      [otherProjectId]: { workflow: { allowExternalConnectors: allow } },
    });
  });
});

describe("two clients changing a project from one copy", () => {
  type Change = (copy: ServerSettings) => ServerSettingsPatch;
  const choose =
    (allowed: boolean, seen: boolean | undefined): Change =>
    (copy) =>
      projectConnectorsPatch(copy, [projectId], allowed, seen);
  const bulk = (allowed: boolean) => choose(allowed, undefined);
  const allowSeenUnset = choose(true, undefined);
  const turnOff = choose(false, true);
  const edit =
    (change: (entry: ProjectSettingsOverrides) => ProjectSettingsOverrides): Change =>
    (copy) =>
      projectEntriesPatch(copy, {
        [projectId]: change(copy.projectSettingsOverrides[projectId] ?? {}),
      });
  /** Both patches are built before either is applied. */
  const apply = (copy: ServerSettings, first: Change, second: Change) => {
    const patches = [first(copy), second(copy)];
    return patches.reduce(applyServerSettingsPatch, copy);
  };

  it.each([
    {
      name: "a stale bulk allow keeps a newer off",
      stale: bulk(true),
      newer: turnOff,
      state: "off",
      otherOrder: "off",
    },
    {
      name: "a stale bulk keep-off keeps a newer allow",
      stale: bulk(false),
      newer: allowSeenUnset,
      state: "allowed",
      otherOrder: "off",
    },
    {
      name: "a stale bulk allow keeps a newer bulk keep-off",
      stale: bulk(true),
      newer: bulk(false),
      state: "off",
      otherOrder: "allowed",
    },
    {
      name: "a single off applies over a newer allow",
      stale: turnOff,
      newer: allowSeenUnset,
      state: "off",
      otherOrder: "off",
    },
    {
      name: "a stale single allow keeps a newer off",
      stale: allowSeenUnset,
      newer: turnOff,
      state: "off",
      otherOrder: "off",
    },
  ] as const)("$name", ({ stale, newer, state, otherOrder }) => {
    for (const copy of [DEFAULT_SERVER_SETTINGS, withEntry({ defaultAutoPull: true })]) {
      expect(projectConnectorState(apply(copy, newer, stale), projectId)).toBe(state);
      expect(projectConnectorState(apply(copy, stale, newer), projectId)).toBe(otherOrder);
    }
  });

  it("a fresh allow after seeing off applies", () => {
    const keptOff = apply(DEFAULT_SERVER_SETTINGS, turnOff, allowSeenUnset);
    expect(projectConnectorState(keptOff, projectId)).toBe("off");
    const allowed = applyServerSettingsPatch(keptOff, choose(true, false)(keptOff));
    expect(projectConnectorState(allowed, projectId)).toBe("allowed");
  });

  it("a stale bulk allow still applies to the projects nobody chose for", () => {
    const bothProjects: Change = (copy) =>
      projectConnectorsPatch(copy, [projectId, otherProjectId], true, undefined);
    for (const [first, second] of [
      [turnOff, bothProjects],
      [bothProjects, turnOff],
    ] as const) {
      const settings = apply(DEFAULT_SERVER_SETTINGS, first, second);
      expect(projectConnectorState(settings, projectId)).toBe("off");
      expect(projectConnectorState(settings, otherProjectId)).toBe("allowed");
    }
  });

  const codex = ProviderInstanceId.make("codex");
  const reviewer = createModelSelection(codex, "gpt-5");
  const unrelated: readonly {
    readonly name: string;
    readonly change: Change;
    readonly saved: ProjectSettingsOverrides;
  }[] = [
    {
      name: "another setting",
      change: edit((entry) => ({ ...entry, defaultAutoPull: false })),
      saved: { defaultAutoPull: false },
    },
    {
      name: "another workflow setting",
      change: edit((entry) => ({
        ...entry,
        workflow: { ...entry.workflow, planDelivery: "oncePerContext", reviewer },
      })),
      saved: { workflow: { planDelivery: "oncePerContext", reviewer } },
    },
    {
      name: "a provider instance",
      change: edit((entry) => ({ ...entry, providerInstances: { [codex]: { enabled: false } } })),
      saved: { providerInstances: { [codex]: { enabled: false } } },
    },
  ];
  const choices = [
    { name: "allow from unset", stored: {}, choice: allowSeenUnset, allowed: true },
    { name: "off from unset", stored: {}, choice: turnOff, allowed: false },
    { name: "bulk allow", stored: {}, choice: bulk(true), allowed: true },
    { name: "bulk keep-off", stored: {}, choice: bulk(false), allowed: false },
    {
      name: "allow from off",
      stored: { allowExternalConnectors: false },
      choice: choose(true, false),
      allowed: true,
    },
    {
      name: "off from allowed",
      stored: { allowExternalConnectors: true },
      choice: turnOff,
      allowed: false,
    },
  ];

  it.each(
    choices.flatMap(({ name, ...choice }) =>
      unrelated.map((other) => ({ choiceName: name, ...choice, ...other })),
    ),
  )("$choiceName and $name both survive", ({ stored, choice, allowed, change, saved }) => {
    const copy = withEntry({
      defaultAutoPull: true,
      workflow: { planDelivery: "everyTask", ...stored },
    });
    for (const [first, second] of [
      [choice, change],
      [change, choice],
    ] as const) {
      expect(apply(copy, first, second).projectSettingsOverrides[projectId]).toEqual({
        defaultAutoPull: true,
        ...saved,
        workflow: {
          planDelivery: "everyTask",
          ...saved.workflow,
          allowExternalConnectors: allowed,
        },
      });
    }
  });
});
