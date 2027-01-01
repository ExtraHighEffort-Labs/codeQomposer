import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createModelSelection } from "./model.ts";
import { mergeProjectSettingsOverrides } from "./projectSettingsMerge.ts";

const projectId = ProjectId.make("project-a");
const otherProjectId = ProjectId.make("project-b");
const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const pi = ProviderInstanceId.make("pi");
const model = (slug: string) => createModelSelection(codex, slug);
const newLocal = (key: string) => ({ key, command: "chat.newLocal" });
const sidebar = (key: string) => ({ key, command: "sidebar.toggle" });

/** The merged entry of one project. Without a base, as older clients send it. */
function merge(stored: object | undefined, edited: object | null, base?: object) {
  return mergeProjectSettingsOverrides(
    stored === undefined ? {} : { [projectId]: stored },
    { [projectId]: edited },
    base === undefined ? {} : { [projectId]: base },
  )[projectId];
}

interface MergeCase {
  readonly name: string;
  readonly base: object;
  readonly edited: object | null;
  readonly stored: object | undefined;
  readonly expected: object;
}

describe("merging an entry against the one it was edited from", () => {
  it.each<MergeCase>([
    {
      name: "keeps a key another client changed",
      base: { defaultAutoPull: true, newWorktreesStartFromOrigin: false },
      edited: { defaultAutoPull: true, newWorktreesStartFromOrigin: true },
      stored: { defaultAutoPull: false, newWorktreesStartFromOrigin: false },
      expected: { defaultAutoPull: false, newWorktreesStartFromOrigin: true },
    },
    {
      name: "keeps a key another client added",
      base: {},
      edited: { defaultAutoPull: true },
      stored: { branchNamePrefix: "kn/" },
      expected: { branchNamePrefix: "kn/", defaultAutoPull: true },
    },
    {
      name: "leaves a key another client removed",
      base: { defaultAutoPull: true, branchNamePrefix: "kn/" },
      edited: { defaultAutoPull: true, branchNamePrefix: "tk/" },
      stored: { branchNamePrefix: "kn/" },
      expected: { branchNamePrefix: "tk/" },
    },
    {
      name: "lets the edit win when both changed a key",
      base: { branchNamePrefix: "kn/" },
      edited: { branchNamePrefix: "tk/" },
      stored: { branchNamePrefix: "other/" },
      expected: { branchNamePrefix: "tk/" },
    },
    {
      name: "removes a key the edit removed",
      base: { branchNamePrefix: "kn/", defaultAutoPull: true },
      edited: { defaultAutoPull: true },
      stored: { branchNamePrefix: "other/", defaultAutoPull: true },
      expected: { defaultAutoPull: true },
    },
    {
      name: "stores the first entry of a project",
      base: {},
      edited: { defaultAutoPull: true, workflow: { planDelivery: "everyTask" } },
      stored: undefined,
      expected: { defaultAutoPull: true, workflow: { planDelivery: "everyTask" } },
    },
    {
      name: "does not bring back an untouched entry that is gone",
      base: { defaultAutoPull: true, workflow: { planDelivery: "everyTask" } },
      edited: {
        defaultAutoPull: true,
        branchNamePrefix: "kn/",
        workflow: { planDelivery: "everyTask" },
      },
      stored: undefined,
      expected: { branchNamePrefix: "kn/" },
    },
    {
      name: "compares values, not references or key order",
      base: {
        speechProjectCustomWords: [{ term: "Effect", aliases: ["a fact"] }],
        defaultModelSelection: model("gpt-5"),
      },
      edited: {
        speechProjectCustomWords: [{ aliases: ["a fact"], term: "Effect" }],
        defaultModelSelection: model("gpt-5"),
      },
      stored: { speechProjectCustomWords: [], defaultModelSelection: model("gpt-5.5") },
      expected: { speechProjectCustomWords: [], defaultModelSelection: model("gpt-5.5") },
    },
    {
      name: "stores null as a value",
      base: { sidebarAutoSettleAfterDays: 3 },
      edited: { sidebarAutoSettleAfterDays: null },
      stored: { sidebarAutoSettleAfterDays: 3 },
      expected: { sidebarAutoSettleAfterDays: null },
    },
    {
      name: "keeps a newer value over an unchanged null",
      base: { sidebarAutoSettleAfterDays: null },
      edited: { sidebarAutoSettleAfterDays: null },
      stored: { sidebarAutoSettleAfterDays: 3 },
      expected: { sidebarAutoSettleAfterDays: 3 },
    },
    {
      name: "removes only what a removed entry held",
      base: { defaultAutoPull: true, workflow: { planDelivery: "everyTask" } },
      edited: null,
      stored: {
        defaultAutoPull: false,
        branchNamePrefix: "kn/",
        workflow: { planDelivery: "everyTask", planning: model("gpt-5") },
      },
      expected: { branchNamePrefix: "kn/", workflow: { planning: model("gpt-5") } },
    },
    {
      name: "removes nothing when there was no entry to remove",
      base: {},
      edited: null,
      stored: { defaultAutoPull: true, workflow: { allowExternalConnectors: false } },
      expected: { defaultAutoPull: true, workflow: { allowExternalConnectors: false } },
    },
    {
      name: "removes the whole entry when it did not change",
      base: {
        defaultAutoPull: true,
        workflow: { planning: model("gpt-5"), allowExternalConnectors: false },
        providerInstances: { [codex]: { enabled: false } },
        addedByNewerServer: 3,
      },
      edited: null,
      stored: {
        defaultAutoPull: true,
        workflow: { planning: model("gpt-5"), allowExternalConnectors: false },
        providerInstances: { [codex]: { enabled: false } },
        addedByNewerServer: 3,
      },
      expected: {},
    },
  ])("$name", ({ stored, edited, base, expected }) => {
    expect(merge(stored, edited, base)).toStrictEqual(expected);
  });

  it.each<MergeCase>([
    {
      name: "keeps the roles of two clients",
      base: { workflow: { planning: model("gpt-5") } },
      edited: { workflow: { planning: model("gpt-5"), implementation: model("gpt-6") } },
      stored: { workflow: { planning: model("gpt-5.5"), reviewer: model("gpt-6-luna") } },
      expected: {
        workflow: {
          planning: model("gpt-5.5"),
          implementation: model("gpt-6"),
          reviewer: model("gpt-6-luna"),
        },
      },
    },
    {
      name: "clears one role and keeps a newer one",
      base: { workflow: { planning: model("gpt-5"), reviewer: model("gpt-5") } },
      edited: { workflow: { reviewer: model("gpt-5") } },
      stored: { workflow: { planning: model("gpt-5"), reviewer: model("gpt-6") } },
      expected: { workflow: { reviewer: model("gpt-6") } },
    },
    {
      name: "clears only the roles an entry without a workflow was edited from",
      base: { workflow: { planning: model("gpt-5") } },
      edited: {},
      stored: { workflow: { planning: model("gpt-5"), reviewer: model("gpt-6") } },
      expected: { workflow: { reviewer: model("gpt-6") } },
    },
    {
      name: "drops a workflow left empty",
      base: { defaultAutoPull: true, workflow: { planning: model("gpt-5") } },
      edited: { defaultAutoPull: true, workflow: {} },
      stored: { defaultAutoPull: true, workflow: { planning: model("gpt-5") } },
      expected: { defaultAutoPull: true },
    },
    {
      name: "keeps a workflow the edit does not mention",
      base: { defaultAutoPull: true },
      edited: { defaultAutoPull: false },
      stored: {
        defaultAutoPull: true,
        workflow: { planDelivery: "everyTask", allowExternalConnectors: false },
      },
      expected: {
        defaultAutoPull: false,
        workflow: { planDelivery: "everyTask", allowExternalConnectors: false },
      },
    },
    {
      name: "applies one field of a workflow that is gone",
      base: { workflow: { planning: model("gpt-5") } },
      edited: { workflow: { planning: model("gpt-5"), planDelivery: "everyTask" } },
      stored: { defaultAutoPull: true },
      expected: { defaultAutoPull: true, workflow: { planDelivery: "everyTask" } },
    },
  ])("workflow: $name", ({ stored, edited, base, expected }) => {
    expect(merge(stored, edited, base)).toStrictEqual(expected);
  });

  it.each<MergeCase>([
    {
      name: "keeps the instances of two clients",
      base: { providerInstances: { [codex]: { enabled: true } } },
      edited: {
        providerInstances: { [codex]: { enabled: true }, [claude]: { enabled: false } },
      },
      stored: {
        providerInstances: { [codex]: { enabled: false }, [pi]: { enabled: false } },
      },
      expected: {
        providerInstances: {
          [codex]: { enabled: false },
          [pi]: { enabled: false },
          [claude]: { enabled: false },
        },
      },
    },
    {
      name: "clears one instance and keeps a newer one",
      base: {
        providerInstances: { [codex]: { enabled: false }, [claude]: { enabled: false } },
      },
      edited: { providerInstances: { [claude]: { enabled: false } } },
      stored: {
        providerInstances: {
          [codex]: { enabled: false },
          [claude]: { enabled: true },
          [pi]: { enabled: false },
        },
      },
      expected: {
        providerInstances: { [claude]: { enabled: true }, [pi]: { enabled: false } },
      },
    },
    {
      name: "clears an instance named like an inherited member",
      base: {
        providerInstances: {
          [codex]: { enabled: false },
          [ProviderInstanceId.make("constructor")]: { enabled: false },
        },
      },
      edited: { providerInstances: { [codex]: { enabled: false } } },
      stored: {
        providerInstances: {
          [codex]: { enabled: false },
          [ProviderInstanceId.make("constructor")]: { enabled: false },
        },
      },
      expected: { providerInstances: { [codex]: { enabled: false } } },
    },
    {
      name: "keeps the empty map an edit asks for",
      base: { providerInstances: { [codex]: { enabled: false } } },
      edited: { providerInstances: {} },
      stored: { providerInstances: { [codex]: { enabled: false } } },
      expected: { providerInstances: {} },
    },
    {
      name: "keeps a stored empty map through another edit",
      base: { defaultAutoPull: true, providerInstances: {} },
      edited: { defaultAutoPull: false, providerInstances: {} },
      stored: { defaultAutoPull: true, providerInstances: {} },
      expected: { defaultAutoPull: false, providerInstances: {} },
    },
    {
      name: "keeps newer instances over an empty map",
      base: {},
      edited: { providerInstances: {} },
      stored: { providerInstances: { [codex]: { enabled: false } } },
      expected: { providerInstances: { [codex]: { enabled: false } } },
    },
    {
      name: "removes the map when the edit leaves it out",
      base: { defaultAutoPull: true, providerInstances: { [codex]: { enabled: false } } },
      edited: { defaultAutoPull: true },
      stored: { defaultAutoPull: true, providerInstances: { [codex]: { enabled: false } } },
      expected: { defaultAutoPull: true },
    },
    {
      name: "keeps a map the edit was not made from",
      base: { defaultAutoPull: true },
      edited: { defaultAutoPull: false },
      stored: { defaultAutoPull: true, providerInstances: { [codex]: { enabled: false } } },
      expected: { defaultAutoPull: false, providerInstances: { [codex]: { enabled: false } } },
    },
  ])("provider instances: $name", ({ stored, edited, base, expected }) => {
    expect(merge(stored, edited, base)).toStrictEqual(expected);
  });

  it.each<MergeCase>([
    {
      name: "keeps a command another client changed",
      base: { shortcutOverrides: [newLocal("mod+n"), sidebar("mod+b")] },
      edited: { shortcutOverrides: [newLocal("mod+n"), sidebar("mod+shift+b")] },
      stored: { shortcutOverrides: [newLocal("mod+l"), sidebar("mod+b")] },
      expected: { shortcutOverrides: [newLocal("mod+l"), sidebar("mod+shift+b")] },
    },
    {
      name: "keeps a command another client or a newer build added",
      base: {},
      edited: { shortcutOverrides: [sidebar("mod+shift+b")] },
      stored: { shortcutOverrides: [newLocal("mod+l")] },
      expected: { shortcutOverrides: [newLocal("mod+l"), sidebar("mod+shift+b")] },
    },
    {
      name: "moves a changed command last, where it wins a key it shares",
      base: { shortcutOverrides: [newLocal("mod+n"), sidebar("mod+b")] },
      edited: { shortcutOverrides: [sidebar("mod+b"), newLocal("mod+b")] },
      stored: { shortcutOverrides: [newLocal("mod+n"), sidebar("mod+b")] },
      expected: { shortcutOverrides: [sidebar("mod+b"), newLocal("mod+b")] },
    },
    {
      name: "drops the list once the edit cleared its last command",
      base: { defaultAutoPull: true, shortcutOverrides: [newLocal("mod+n")] },
      edited: { defaultAutoPull: true },
      stored: { defaultAutoPull: true, shortcutOverrides: [newLocal("mod+n")] },
      expected: { defaultAutoPull: true },
    },
  ])("shortcuts: $name", ({ stored, edited, base, expected }) => {
    expect(merge(stored, edited, base)).toStrictEqual(expected);
  });

  it.each<MergeCase>([
    {
      name: "on both sides",
      base: { worktreeSubmodules: undefined },
      edited: { worktreeSubmodules: undefined },
      stored: { worktreeSubmodules: "recursive" },
      expected: { worktreeSubmodules: "recursive" },
    },
    {
      name: "in the edit only",
      base: {},
      edited: { worktreeSubmodules: undefined, workflow: { allowExternalConnectors: undefined } },
      stored: { worktreeSubmodules: "recursive", workflow: { allowExternalConnectors: false } },
      expected: { worktreeSubmodules: "recursive", workflow: { allowExternalConnectors: false } },
    },
    {
      name: "in the base only",
      base: { worktreeSubmodules: undefined, workflow: { planning: undefined } },
      edited: {},
      stored: { worktreeSubmodules: "recursive", workflow: { planning: model("gpt-5") } },
      expected: { worktreeSubmodules: "recursive", workflow: { planning: model("gpt-5") } },
    },
    {
      name: "for a value the edit cleared",
      base: {
        defaultAutoPull: true,
        worktreeSubmodules: "recursive",
        workflow: { planning: model("gpt-5") },
      },
      edited: {
        defaultAutoPull: true,
        worktreeSubmodules: undefined,
        workflow: { planning: undefined },
      },
      stored: {
        defaultAutoPull: true,
        worktreeSubmodules: "recursive",
        workflow: { planning: model("gpt-5") },
      },
      expected: { defaultAutoPull: true },
    },
  ])("reads an undefined field as absent $name", ({ stored, edited, base, expected }) => {
    expect(merge(stored, edited, base)).toStrictEqual(expected);
  });

  it.each<MergeCase>([
    {
      name: "keeps a stored one the edit does not mention",
      base: { defaultAutoPull: true },
      edited: { defaultAutoPull: false },
      stored: { defaultAutoPull: true, addedByNewerServer: 3 },
      expected: { defaultAutoPull: false, addedByNewerServer: 3 },
    },
    {
      name: "rejects a new one",
      base: {},
      edited: { defaultAutoPull: true, addedByNewerClient: "x" },
      stored: {},
      expected: { defaultAutoPull: true },
    },
    {
      name: "rejects a new value",
      base: { addedByNewerServer: 3 },
      edited: { addedByNewerServer: 4 },
      stored: { addedByNewerServer: 3 },
      expected: { addedByNewerServer: 3 },
    },
    {
      name: "removes one the edit left out",
      base: { defaultAutoPull: true, addedByNewerServer: 3 },
      edited: { defaultAutoPull: true },
      stored: { defaultAutoPull: true, addedByNewerServer: 3, addedLater: 1 },
      expected: { defaultAutoPull: true, addedLater: 1 },
    },
  ])("unknown keys: $name", ({ stored, edited, base, expected }) => {
    expect(merge(stored, edited, base)).toStrictEqual(expected);
  });

  it("merges or replaces each project on its own", () => {
    expect(
      mergeProjectSettingsOverrides(
        {
          [projectId]: { defaultAutoPull: true, branchNamePrefix: "kn/" },
          [otherProjectId]: { defaultAutoPull: true, branchNamePrefix: "kn/" },
          untouched: { defaultAutoPull: true },
        },
        {
          [projectId]: { defaultAutoPull: false },
          [otherProjectId]: { defaultAutoPull: false },
        },
        { [projectId]: { defaultAutoPull: true }, untouched: { defaultAutoPull: true } },
      ),
    ).toStrictEqual({
      [projectId]: { defaultAutoPull: false, branchNamePrefix: "kn/" },
      [otherProjectId]: { defaultAutoPull: false },
      untouched: { defaultAutoPull: true },
    });
  });
});

describe("the connector choice", () => {
  const choices = { unset: undefined, off: false, allowed: true } as const;
  type Choice = keyof typeof choices;
  const entry = (choice: Choice) => ({
    workflow: {
      planDelivery: "everyTask",
      ...(choice === "unset" ? {} : { allowExternalConnectors: choices[choice] }),
    },
  });
  const rows: readonly {
    readonly base: Choice;
    readonly edited: Choice;
    /** By what is stored when the edit arrives. */
    readonly result: Readonly<Record<Choice, Choice>>;
  }[] = [
    { base: "unset", edited: "unset", result: { unset: "unset", off: "off", allowed: "allowed" } },
    { base: "unset", edited: "off", result: { unset: "off", off: "off", allowed: "allowed" } },
    {
      base: "unset",
      edited: "allowed",
      result: { unset: "allowed", off: "off", allowed: "allowed" },
    },
    { base: "off", edited: "unset", result: { unset: "unset", off: "unset", allowed: "allowed" } },
    { base: "off", edited: "off", result: { unset: "unset", off: "off", allowed: "allowed" } },
    {
      base: "off",
      edited: "allowed",
      result: { unset: "unset", off: "allowed", allowed: "allowed" },
    },
    {
      base: "allowed",
      edited: "unset",
      result: { unset: "unset", off: "off", allowed: "unset" },
    },
    { base: "allowed", edited: "off", result: { unset: "off", off: "off", allowed: "off" } },
    {
      base: "allowed",
      edited: "allowed",
      result: { unset: "unset", off: "off", allowed: "allowed" },
    },
  ];

  it.each(
    rows.flatMap(({ base, edited, result }) =>
      (["unset", "off", "allowed"] as const).map((stored) => ({
        base,
        edited,
        stored,
        result: result[stored],
      })),
    ),
  )(
    "edited from $base to $edited over a stored $stored is $result",
    ({ base, edited, stored, result }) => {
      expect(merge(entry(stored), entry(edited), entry(base))).toStrictEqual(entry(result));
    },
  );
});

describe("an entry from an older client, sent without a base", () => {
  it.each([
    ["off", "on", { allowExternalConnectors: false }, { allowExternalConnectors: true }, false],
    ["off", "off", { allowExternalConnectors: false }, { allowExternalConnectors: false }, false],
    [
      "allowed",
      "off",
      { allowExternalConnectors: true },
      { allowExternalConnectors: false },
      false,
    ],
    ["allowed", "on", { allowExternalConnectors: true }, { allowExternalConnectors: true }, true],
    ["unset", "on", {}, { allowExternalConnectors: true }, true],
    ["unset", "off", {}, { allowExternalConnectors: false }, false],
    ["off", "unset", { allowExternalConnectors: false }, {}, false],
    ["allowed", "unset", { allowExternalConnectors: true }, {}, true],
    [
      "off",
      "undefined",
      { allowExternalConnectors: false },
      { allowExternalConnectors: undefined },
      false,
    ],
  ])(
    "over a project with connectors %s, an entry with them %s",
    (_stored, _edited, storedChoice, editedChoice, expected) => {
      expect(
        merge(
          { workflow: { planDelivery: "everyTask", reviewer: model("gpt-5"), ...storedChoice } },
          { workflow: { planDelivery: "oncePerContext", ...editedChoice } },
        ),
      ).toStrictEqual({
        workflow: { planDelivery: "oncePerContext", allowExternalConnectors: expected },
      });
    },
  );

  const workflow = {
    planning: model("gpt-5"),
    reviewer: model("gpt-6"),
    allowExternalConnectors: false,
  };
  const shortcutOverrides = [newLocal("mod+n")];

  it.each([
    [
      "keeps the whole workflow and the shortcuts when the entry has neither",
      { defaultAutoPull: true, branchNamePrefix: "kn/", workflow, shortcutOverrides },
      { defaultAutoPull: false },
      { defaultAutoPull: false, workflow, shortcutOverrides },
    ],
    [
      "keeps only the workflow and the shortcuts when the entry is removed",
      {
        defaultAutoPull: true,
        providerInstances: { [codex]: { enabled: false } },
        addedByNewerServer: 3,
        workflow,
        shortcutOverrides,
      },
      null,
      { workflow, shortcutOverrides },
    ],
    [
      "removes an entry that has no workflow",
      { defaultAutoPull: true, providerInstances: { [codex]: { enabled: false } } },
      null,
      {},
    ],
    ["stores the first entry of a project", undefined, { workflow }, { workflow }],
    [
      "cannot turn automatic handoffs on over an explicit off",
      { autoApproveRoleHandoffs: false },
      { autoApproveRoleHandoffs: true },
      { autoApproveRoleHandoffs: false },
    ],
    [
      "keeps automatic handoffs off when the entry does not mention them",
      { autoApproveRoleHandoffs: false },
      { defaultAutoPull: true },
      { defaultAutoPull: true, autoApproveRoleHandoffs: false },
    ],
    [
      "keeps automatic handoffs off when the entry is removed",
      { defaultAutoPull: true, autoApproveRoleHandoffs: false },
      null,
      { autoApproveRoleHandoffs: false },
    ],
    [
      "turns automatic handoffs off",
      { autoApproveRoleHandoffs: true },
      { autoApproveRoleHandoffs: false },
      { autoApproveRoleHandoffs: false },
    ],
  ])("%s", (_name, stored, edited, expected) => {
    expect(merge(stored, edited)).toStrictEqual(expected);
  });
});
