import { mSource } from "gt-react";
import { assert, describe, expect, it } from "vite-plus/test";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import {
  compileResolvedKeybindingsConfig,
  parseKeybindingShortcut,
} from "@t3tools/shared/keybindings";

import type { MessageResolver } from "../../i18n/messages";
import { resolveShortcutCommand } from "../../keybindings";

import {
  buildKeybindingRows,
  buildWhenVariableOptions,
  commandLabel,
  filterKeybindingRows,
  shortcutList,
  isShortcutDraft,
  keybindingConflictLabels,
  keybindingFromKeyboardEvent,
  keybindingSourceLabel,
  keyDraftLabel,
  parseWhenExpressionDraft,
  shortcutKeyLabels,
  shortcutToKeybindingInput,
  unknownWhenVariables,
  whenAstToExpression,
  whenSummary,
} from "./KeybindingsSettings.logic";

describe("KeybindingsSettings.logic", () => {
  it("finds a shortcut by the label its row shows", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "commandPalette.toggle", key: "mod+k" },
        { command: "chat.new", key: "mod+shift+o" },
      ]),
      "Linux x86_64",
    );
    expect(
      filterKeybindingRows(rows, "Ctrl+K", undefined, "Linux x86_64").map((row) => row.command),
    ).toEqual(["commandPalette.toggle"]);
    expect(
      filterKeybindingRows(rows, "ctrl+shift+o", undefined, "Linux x86_64").map(
        (row) => row.command,
      ),
    ).toEqual(["chat.new"]);
  });

  it("finds disabled and never-bound shortcuts by their Unassigned label", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "commandPalette.toggle", key: "mod+k", when: "false" },
        { command: "chat.new", key: "mod+shift+o" },
      ]),
      "Linux x86_64",
    );
    const unassigned = shortcutList(
      rows,
      ["commandPalette.toggle", "chat.new", "thread.nextTurn"],
      "all",
      "unassigned",
      () => false,
      undefined,
      "Linux x86_64",
    );
    expect(unassigned.rows.map((row) => row.command)).toEqual(["commandPalette.toggle"]);
    expect(unassigned.unbound).toEqual(["thread.nextTurn"]);
  });

  it("finds shortcuts with no condition by their Always label", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "commandPalette.toggle", key: "mod+k" },
        { command: "chat.new", key: "mod+shift+o", when: "terminalFocus" },
      ]),
      "Linux x86_64",
    );
    const always = filterKeybindingRows(rows, "always", undefined, "Linux x86_64");
    expect(always.map((row) => row.command)).toContain("commandPalette.toggle");
    expect(always.map((row) => row.command)).not.toContain("chat.new");
    expect(always.some((row) => row.isUnassigned)).toBe(false);
  });

  it("finds an accented label from an unaccented or decomposed query", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([{ command: "chat.new", key: "mod+shift+o" }]),
      "Linux x86_64",
    );
    const french = ((message) =>
      mSource(message) === "New conversation"
        ? "Créer une discussion"
        : mSource(message)) as MessageResolver;
    for (const query of ["creer", "Cre\u0301er"]) {
      expect(
        filterKeybindingRows(rows, query, french, "Linux x86_64").map((row) => row.command),
      ).toEqual(["chat.new"]);
    }
  });

  it("captures platform-specific mod shortcuts", () => {
    expect(
      keybindingFromKeyboardEvent(
        { key: "K", code: "KeyK", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        "MacIntel",
      ),
    ).toBe("mod+shift+k");
    expect(
      keybindingFromKeyboardEvent(
        { key: "K", code: "KeyK", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
        "Win32",
      ),
    ).toBe("mod+shift+k");
  });

  it("captures Insert like the other named keys", () => {
    expect(
      keybindingFromKeyboardEvent(
        {
          key: "Insert",
          code: "Insert",
          metaKey: false,
          ctrlKey: true,
          altKey: false,
          shiftKey: false,
        },
        "Linux x86_64",
        { layoutCharacter: true },
      ),
    ).toBe("mod+insert");
  });

  it("keeps recording after a modifier, a bare dead key or AltGr text input", () => {
    const released = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    const altGraph = { ...released, getModifierState: (key: string) => key === "AltGraph" };
    for (const { platform, ...pressed } of [
      { ...released, key: "Meta", code: "MetaLeft", metaKey: true, platform: "MacIntel" },
      { ...released, key: "Dead", code: "KeyE", platform: "MacIntel" },
      { ...altGraph, key: "Dead", code: "KeyE", ctrlKey: true, altKey: true, platform: "Win32" },
      { ...altGraph, key: "@", code: "KeyQ", ctrlKey: true, altKey: true, platform: "Win32" },
      { ...altGraph, key: "l", code: "KeyL", platform: "Linux" },
    ]) {
      expect(keybindingFromKeyboardEvent(pressed, platform)).toBeNull();
      expect(keybindingFromKeyboardEvent(pressed, platform, { layoutCharacter: true })).toBeNull();
    }
  });

  it.each([["@", "Digit2", "mod+shift+2"]])(
    "captures %s at %s by physical key",
    (key, code, expected) => {
      expect(
        keybindingFromKeyboardEvent(
          {
            key,
            code,
            metaKey: true,
            ctrlKey: false,
            altKey: false,
            shiftKey: true,
          },
          "MacIntel",
        ),
      ).toBe(expected);
    },
  );

  it("records layout punctuation while preserving physical Alt shortcuts; saved bindings still trigger", () => {
    for (const { key, code, metaKey = false, altKey = false, shiftKey, expected, defaultInput } of [
      { key: "#", code: "Backslash", shiftKey: false, expected: "#", defaultInput: "\\" },
      {
        key: "'",
        code: "Backslash",
        shiftKey: true,
        expected: "shift+'",
        defaultInput: "shift+\\",
      },
      {
        key: "¡",
        code: "Digit1",
        altKey: true,
        shiftKey: false,
        expected: "alt+1",
        defaultInput: "alt+1",
      },
      {
        key: "π",
        code: "KeyP",
        altKey: true,
        shiftKey: false,
        expected: "alt+p",
        defaultInput: "alt+p",
      },
      // Dvorak Option+L and AZERTY Option+A: not the US glyph at its US key.
      {
        key: "¬",
        code: "KeyP",
        altKey: true,
        shiftKey: false,
        expected: "alt+¬",
        defaultInput: "alt+¬",
      },
      {
        key: "æ",
        code: "KeyQ",
        altKey: true,
        shiftKey: false,
        expected: "alt+æ",
        defaultInput: "alt+æ",
      },
      // US Mac Option+E is a dead key; without a layout map only event.code names the letter.
      {
        key: "Dead",
        code: "KeyE",
        metaKey: true,
        altKey: true,
        shiftKey: false,
        expected: "mod+alt+e",
        defaultInput: "mod+alt+e",
      },
      // With Cmd held, Safari reports the dead key's spacing accent instead of "Dead".
      {
        key: "´",
        code: "KeyE",
        metaKey: true,
        altKey: true,
        shiftKey: false,
        expected: "mod+alt+e",
        defaultInput: "mod+alt+e",
      },
    ]) {
      const pressed = {
        key,
        code,
        metaKey,
        ctrlKey: false,
        altKey,
        shiftKey,
        // A macOS browser may report Option as AltGraph.
        getModifierState: (modifier: string) => altKey && modifier === "AltGraph",
      };
      expect(keybindingFromKeyboardEvent(pressed, "MacIntel")).toBe(defaultInput);
      const input = keybindingFromKeyboardEvent(pressed, "MacIntel", { layoutCharacter: true });
      expect(input).toBe(expected);
      assert(input);
      const shortcut = parseKeybindingShortcut(input);
      assert(shortcut);
      expect(
        resolveShortcutCommand(pressed, [{ command: "chat.new", shortcut }], {
          platform: "MacIntel",
        }),
      ).toBe("chat.new");
    }
  });

  it("serializes shortcuts and when expressions for upserts", () => {
    expect(
      shortcutToKeybindingInput({
        key: " ",
        modKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe("mod+alt+space");

    expect(
      whenAstToExpression({
        type: "and",
        left: { type: "identifier", name: "editorFocus" },
        right: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      }),
    ).toBe("editorFocus && !terminalFocus");

    expect(parseWhenExpressionDraft("editorFocus && (!terminalFocus || modelPickerOpen)")).toEqual({
      ok: true,
      value: {
        type: "and",
        left: { type: "identifier", name: "editorFocus" },
        right: {
          type: "or",
          left: {
            type: "not",
            node: { type: "identifier", name: "terminalFocus" },
          },
          right: { type: "identifier", name: "modelPickerOpen" },
        },
      },
    });
    for (const [expression, condition] of [
      ["previewOpen && !previewFocus", "previewOpen"],
      ["composerFocus && turnRunning && composerEmpty", "composerEmpty"],
    ] as const) {
      const draft = parseWhenExpressionDraft(expression);
      assert(draft.ok);
      expect(unknownWhenVariables(draft.value)).toEqual([]);
      expect(buildWhenVariableOptions()).toContain(condition);
    }
    expect(parseWhenExpressionDraft("editorFocus &&")).toEqual({
      ok: false,
      message: "Join condition names with !, &&, || and parentheses.",
    });

    expect(parseWhenExpressionDraft("!(terminalFocus || modelPickerOpen)")).toEqual({
      ok: true,
      value: {
        type: "not",
        node: {
          type: "or",
          left: { type: "identifier", name: "terminalFocus" },
          right: { type: "identifier", name: "modelPickerOpen" },
        },
      },
    });
  });

  it("reports conflicting shortcuts that share an active when context", () => {
    const config = [
      {
        command: "chat.new",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
      {
        command: "chat.newLocal",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
    ] as const satisfies ResolvedKeybindingsConfig;
    const rows = buildKeybindingRows(config);
    const chatNew = rows.find((row) => row.command === "chat.new");

    expect(chatNew?.conflicts).toEqual(["New conversation in this project"]);
    const disabledRows = buildKeybindingRows([
      config[0],
      { ...config[1], whenAst: { type: "identifier", name: "false" } },
    ]);
    expect(disabledRows.find((row) => row.when === "false")?.previewLabels).toEqual([]);
    expect(disabledRows.flatMap((row) => row.conflicts)).toEqual([]);

    expect(
      keybindingConflictLabels(rows, {
        rowId: chatNew?.id ?? "",
        key: "mod+n",
        when: "",
      }),
    ).toEqual(["New conversation in this project"]);
  });

  it.each([
    { key: "mod+shift+k", platform: "Win32", labels: ["Ctrl", "Shift", "K"] },
    { key: "mod+shift+k", platform: "MacIntel", labels: ["⇧", "⌘", "K"] },
    { key: "mod++", platform: "Win32", labels: ["Ctrl", "+"] },
  ])("labels each key of $key on $platform", ({ key, platform, labels }) => {
    expect(shortcutKeyLabels(parseKeybindingShortcut(key)!, platform)).toEqual(labels);
  });

  it("accepts only a complete shortcut as a draft", () => {
    expect(["", " ", "mod+", "mod+k", "ctrl+nope+k"].map(isShortcutDraft)).toEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
    expect(keyDraftLabel("", "Win32")).toBe("");
    expect(keyDraftLabel("mod+k", "Win32")).toBe("Ctrl+K");
    expect(keyDraftLabel("ctrl+nope+k", "Win32")).toBe("ctrl+nope+k");
  });

  it("says when a shortcut applies in words, and leaves involved conditions as expressions", () => {
    const summary = (expression: string) => {
      const draft = parseWhenExpressionDraft(expression);
      assert(draft.ok);
      return whenSummary(draft.value);
    };
    expect(summary("")).toBe("always");
    expect(summary("!terminalFocus")).toBe("outside the terminal");
    expect(summary("rightPanelOpen && !terminalFocus")).toBe(
      "right panel open, outside the terminal",
    );
    expect(summary("previewFocus || terminalFocus")).toBe("in the preview or in the terminal");
    expect(summary("terminalFocus && (previewOpen || isWeb)")).toBeNull();
    expect(summary("somethingUnknown")).toBeNull();
  });

  it("finds shortcuts by the keys and the words on screen", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "sidebar.toggle", key: "mod+b" },
        { command: "terminal.toggle", key: "mod+j", when: "!terminalFocus" },
      ]),
      "Win32",
    );
    const found = (query: string) =>
      filterKeybindingRows(rows, query, undefined, "Win32").map((row) => row.command);
    expect(found("ctrl+b")).toEqual(["sidebar.toggle"]);
    expect(found("b control")).toEqual(["sidebar.toggle"]);
    expect(found("outside the terminal")).toEqual(["terminal.toggle"]);
    expect(found("toggle sidebar")).toEqual(["sidebar.toggle"]);
  });

  it("filters the current scope before search, including cleared keys and commands with no binding", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "sidebar.toggle", key: "mod+b" },
        { command: "terminal.toggle", key: "ctrl+b" },
        { command: "preview.toggle", key: "mod+alt+q", when: "false" },
        { command: "thread.copyReference", key: "mod+b", when: "false" },
        { command: "workspace.focusNext", key: "f6" },
      ]),
      "Win32",
    );
    const list = (filter: "all" | "modified" | "conflicts" | "unassigned", query = "") =>
      shortcutList(
        rows,
        ["rightPanel.toggleMaximized", "preview.toggle"],
        filter,
        query,
        (row) => row.command === "workspace.focusNext",
        undefined,
        "Win32",
      );
    expect(list("conflicts").rows.map((row) => row.command)).toEqual([
      "sidebar.toggle",
      "terminal.toggle",
    ]);
    expect(list("conflicts", "terminal").rows.map((row) => row.command)).toEqual([
      "terminal.toggle",
    ]);
    expect(list("modified").rows.map((row) => row.command)).toEqual([
      "preview.toggle",
      "terminal.toggle",
      "thread.copyReference",
      "workspace.focusNext",
    ]);
    expect(list("unassigned").rows.map((row) => row.command)).toEqual([
      "preview.toggle",
      "thread.copyReference",
    ]);
    expect(list("unassigned").unbound).toEqual(["rightPanel.toggleMaximized"]);
    expect(list("all", "rightPanel").unbound).toEqual(["rightPanel.toggleMaximized"]);
    expect(list("modified").unbound).toEqual([]);
  });

  it("finds shortcuts by where they come from, as shown and as stored", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "sidebar.toggle", key: "mod+alt+s" },
        { command: "composer.cycleHost", key: "mod+alt+m" },
        { command: "terminal.toggle", key: "mod+j" },
      ]),
      "Win32",
    );
    const found = (query: string) =>
      filterKeybindingRows(rows, query, undefined, "Win32").map((row) => row.command);
    expect(rows.map((row) => [row.command, keybindingSourceLabel(row)])).toEqual([
      ["composer.cycleHost", "Added"],
      ["sidebar.toggle", "Changed"],
      ["terminal.toggle", null],
    ]);
    expect(found("changed")).toEqual(["sidebar.toggle"]);
    expect(found("added")).toEqual(["composer.cycleHost"]);
    expect(found("custom")).toEqual(["composer.cycleHost", "sidebar.toggle"]);
  });

  it("names what a command does in full", () => {
    expect(commandLabel("appearance.cycle")).toBe("Switch between system, light and dark");
    expect(commandLabel("thread.copyReference")).toBe(
      "Copy right panel link or conversation reference",
    );
  });
});
