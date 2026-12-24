import type { KeybindingCommand, KeybindingsConfig } from "@t3tools/contracts";
import {
  applyProjectShortcuts,
  compileResolvedKeybindingsConfig,
} from "@t3tools/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";

import {
  findShortcutRow,
  planShortcutRemove,
  shortcutDraftModel,
  shortcutResetPlan,
  shortcutSavePlan,
  shortcutUnassignPlan,
  type ShortcutContext,
} from "./KeybindingsEditor.logic";
import { buildKeybindingRows, type KeybindingRow } from "./KeybindingsSettings.logic";

const PLATFORM = "Win32";
const SHARED: KeybindingsConfig = [
  { command: "terminal.toggle", key: "mod+j" },
  { command: "preview.toggle", key: "mod+shift+j" },
  { command: "chat.new", key: "mod+n", when: "!terminalFocus" },
];

function context(
  projectRules: KeybindingsConfig = [],
  overrides: Partial<ShortcutContext> = {},
): ShortcutContext {
  const shared = compileResolvedKeybindingsConfig(SHARED);
  return {
    projectLabel: "Orchard & Bloom",
    projectKey: "orchard-desktop",
    projectSelected: true,
    projectRules,
    canWriteAll: true,
    canWriteProject: true,
    globalRows: buildKeybindingRows(shared, PLATFORM),
    projectRows: buildKeybindingRows(applyProjectShortcuts(shared, projectRules), PLATFORM),
    ...overrides,
  };
}

function rowOf(rows: ReadonlyArray<KeybindingRow>, command: KeybindingCommand): KeybindingRow {
  const row = rows.find((candidate) => candidate.command === command);
  if (!row) throw new Error(`No row for ${command}`);
  return row;
}

const draft = (key: string, when = "", scope: "project" | "all" | null = "project") => ({
  key,
  when,
  isWhenValid: true,
  scope,
  project: "orchard-desktop",
});

describe("KeybindingsEditor.logic", () => {
  it("refuses keys another command uses where the draft applies", () => {
    const shown = context();
    const preview = rowOf(shown.projectRows, "preview.toggle");

    const taken = shortcutDraftModel(shown, preview, "preview.toggle", draft("mod+j"), PLATFORM);
    expect(taken.clashes.map((row) => row.command)).toEqual(["terminal.toggle"]);
    expect(taken.canSave).toBe(false);

    const free = shortcutDraftModel(shown, preview, "preview.toggle", draft("mod+alt+j"), PLATFORM);
    expect(free.clashes).toEqual([]);
    expect(free.canSave).toBe(true);

    // Keys under another condition are no collision; keys that always apply meet every condition.
    const elsewhere = shortcutDraftModel(
      shown,
      preview,
      "preview.toggle",
      draft("mod+n", "terminalFocus"),
      PLATFORM,
    );
    expect(elsewhere.clashes).toEqual([]);
    const always = shortcutDraftModel(shown, preview, "preview.toggle", draft("mod+n"), PLATFORM);
    expect(always.clashes.map((row) => row.command)).toEqual(["chat.new"]);
  });

  it("never moves a project-only draft to another project or to every project", () => {
    const shown = context([], { projectKey: "orchard-work" });
    const preview = rowOf(shown.projectRows, "preview.toggle");

    const moved = shortcutDraftModel(
      shown,
      preview,
      "preview.toggle",
      draft("mod+alt+j"),
      PLATFORM,
    );
    expect(moved).toMatchObject({ scope: null, blocked: "scope", canSave: false });

    const closed = shortcutDraftModel(
      context([], { canWriteProject: false }),
      preview,
      "preview.toggle",
      draft("mod+alt+j"),
      PLATFORM,
    );
    expect(closed).toMatchObject({ scope: "project", blocked: "access", canSave: false });
  });

  it("saves a project's own rule, and takes it back with the rule it replaced", () => {
    const shown = context([{ command: "preview.toggle", key: "mod+alt+p" }]);
    const preview = rowOf(shown.projectRows, "preview.toggle");
    const target = { command: "preview.toggle", key: "mod+alt+j", when: "" } as const;

    expect(shortcutSavePlan(shown, preview, target, "project")).toEqual({
      steps: [
        {
          kind: "project",
          command: "preview.toggle",
          rule: { command: "preview.toggle", key: "mod+alt+j" },
        },
      ],
      undo: [
        {
          kind: "project",
          command: "preview.toggle",
          rule: { command: "preview.toggle", key: "mod+alt+p" },
        },
      ],
      result: target,
      restore: { command: "preview.toggle", key: "mod+alt+p", when: "" },
    });

    // From the project's list, every project takes the keys and the project's rule goes.
    expect(shortcutSavePlan(shown, preview, target, "all")).toEqual({
      steps: [
        {
          kind: "upsert",
          input: {
            command: "preview.toggle",
            key: "mod+alt+j",
            replace: { command: "preview.toggle", key: "mod+shift+j" },
          },
        },
        { kind: "project", command: "preview.toggle", rule: null },
      ],
      undo: [
        {
          kind: "project",
          command: "preview.toggle",
          rule: { command: "preview.toggle", key: "mod+alt+p" },
        },
        {
          kind: "upsert",
          input: {
            command: "preview.toggle",
            key: "mod+shift+j",
            replace: { command: "preview.toggle", key: "mod+alt+j" },
          },
        },
      ],
      result: target,
      restore: { command: "preview.toggle", key: "mod+alt+p", when: "" },
    });

    // From the shared list, the project's own rule is left alone.
    const sharedList = context([{ command: "preview.toggle", key: "mod+alt+p" }], {
      projectSelected: false,
    });
    expect(
      shortcutSavePlan(
        sharedList,
        rowOf(sharedList.globalRows, "preview.toggle"),
        target,
        "all",
      ).steps.map((step) => step.kind),
    ).toEqual(["upsert"]);
  });

  it("saves cleared keys as unassigned, and finds the row a draft turns into", () => {
    const shown = context([], { projectSelected: false });
    const terminal = rowOf(shown.globalRows, "terminal.toggle");
    const cleared = shortcutDraftModel(
      shown,
      terminal,
      "terminal.toggle",
      draft("", "", "all"),
      PLATFORM,
    );
    expect(cleared.target).toEqual({ command: "terminal.toggle", key: "mod+j", when: "false" });
    expect(cleared.canSave).toBe(true);
    expect(shortcutUnassignPlan(shown, terminal)?.steps).toEqual([
      {
        kind: "upsert",
        input: {
          command: "terminal.toggle",
          key: "mod+j",
          when: "false",
          replace: { command: "terminal.toggle", key: "mod+j" },
        },
      },
    ]);

    const chat = findShortcutRow(shown.globalRows, {
      command: "chat.new",
      key: "Mod+N",
      when: "(!terminalFocus)",
    });
    expect(chat?.command).toBe("chat.new");
  });

  it("resets a project's rule by dropping it, and a changed shortcut to its default keys", () => {
    const project = context([{ command: "preview.toggle", key: "mod+alt+p" }]);
    expect(shortcutResetPlan(project, rowOf(project.projectRows, "preview.toggle"))?.steps).toEqual(
      [{ kind: "project", command: "preview.toggle", rule: null }],
    );

    const changed = context([], { projectSelected: false });
    const moved = buildKeybindingRows(
      compileResolvedKeybindingsConfig([{ command: "terminal.toggle", key: "mod+alt+t" }]),
      PLATFORM,
    );
    const terminal = rowOf(moved, "terminal.toggle");
    expect(shortcutResetPlan({ ...changed, projectSelected: true }, terminal)).toBeNull();
    expect(shortcutResetPlan(changed, terminal)?.steps).toEqual([
      {
        kind: "upsert",
        input: {
          command: "terminal.toggle",
          key: "mod+j",
          replace: { command: "terminal.toggle", key: "mod+alt+t" },
        },
      },
    ]);
    expect(planShortcutRemove(terminal).undo).toEqual([
      { kind: "upsert", input: { command: "terminal.toggle", key: "mod+alt+t" } },
    ]);
    // A default shortcut is already at its default; there is nothing to reset.
    expect(shortcutResetPlan(changed, rowOf(changed.globalRows, "terminal.toggle"))).toBeNull();
  });
});
