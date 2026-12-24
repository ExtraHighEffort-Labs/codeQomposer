import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";

import { buildKeybindingRows } from "./KeybindingsSettings.logic";
import {
  groupSettingsResults,
  orderSettingsResults,
  resolveShortcutResult,
  shortcutResultCommand,
} from "./SettingsResults.logic";
import { keybindingSearchAnchorId, type SettingsSearchItem } from "./settingsSearch";

const result = (id: string, to: SettingsSearchItem["to"]): SettingsSearchItem => ({
  id,
  title: id,
  to,
});

describe("SettingsResults.logic", () => {
  it("groups legacy and current results by page and keeps their original positions", () => {
    const results = [
      result("browser-default-zoom", "/settings/browser"),
      result("theme", "/settings/appearance"),
      result("agent-browser-access", "/settings/browser"),
      result("workspace-layout", "/settings/projects"),
      result("default-model", "/settings/threads"),
    ];

    expect(
      groupSettingsResults(results).map((group) => [
        group.to,
        group.entries.map(({ item, index }) => [item.id, index]),
      ]),
    ).toEqual([
      [
        "/settings/browser",
        [
          ["browser-default-zoom", 0],
          ["agent-browser-access", 2],
        ],
      ],
      ["/settings/appearance", [["theme", 1]]],
      ["/settings/projects", [["workspace-layout", 3]]],
      ["/settings/threads", [["default-model", 4]]],
    ]);
    expect(orderSettingsResults(results).map((item) => item.id)).toEqual([
      "browser-default-zoom",
      "agent-browser-access",
      "theme",
      "workspace-layout",
      "default-model",
    ]);
  });

  it("shows a project's own shortcut, and the shared one where the project keeps it", () => {
    const shared = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "preview.toggle", key: "mod+shift+j" },
        { command: "preview.refresh", key: "mod+r", when: "previewFocus" },
      ]),
    );
    const project = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "preview.toggle", key: "mod+shift+p" },
        { command: "preview.refresh", key: "mod+r", when: "previewFocus" },
      ]),
    );

    expect(
      shortcutResultCommand(
        result(keybindingSearchAnchorId("preview.toggle"), "/settings/keybindings"),
      ),
    ).toBe("preview.toggle");
    expect(shortcutResultCommand(result("keybindings", "/settings/keybindings"))).toBeNull();
    expect(resolveShortcutResult("preview.toggle", shared, null)).toMatchObject({
      row: { key: "mod+shift+j" },
      projectOwned: false,
    });
    expect(resolveShortcutResult("preview.toggle", shared, project)).toMatchObject({
      row: { key: "mod+shift+p" },
      projectOwned: true,
    });
    expect(resolveShortcutResult("preview.refresh", shared, project)).toMatchObject({
      row: { key: "mod+r" },
      projectOwned: false,
    });
  });
});
