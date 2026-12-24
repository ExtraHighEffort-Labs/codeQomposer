import { describe, expect, it } from "vite-plus/test";

import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

const base = {
  canOperateThread: true,
  matchesDefault: true,
  shownInStrip: false,
  collapsed: false,
  measuredHiddenBlockCount: 0,
};

describe("resolveComposerControlsOwnership", () => {
  it("keeps read-only chat permissions out of the toolbar, overflow and shortcuts", () => {
    for (const measuredHiddenBlockCount of [0, 1]) {
      const result = resolveComposerControlsOwnership({
        ...base,
        matchesDefault: false,
        canOperateThread: false,
        measuredHiddenBlockCount,
      });
      expect(result).toMatchObject({
        accessDisplay: "hidden",
        showModeBlock: false,
        pickerOwnsModeShortcut: false,
        overflowShowsPermissions: false,
      });
    }
  });

  it("shows a labelled chip at the default too, and it owns composer.mode", () => {
    const result = resolveComposerControlsOwnership(base);
    expect(result).toMatchObject({
      accessDisplay: "label",
      showModeBlock: true,
      pickerOwnsModeShortcut: false,
    });
  });

  it.each([
    ["the strip already names the permissions", { shownInStrip: true }],
    ["the compacted row is at the default", { collapsed: true }],
  ])("hides the chip and lets the model picker answer composer.mode when %s", (_, input) => {
    const result = resolveComposerControlsOwnership({ ...base, ...input });
    expect(result).toMatchObject({
      accessDisplay: "hidden",
      showModeBlock: false,
      hiddenBlockIds: [],
      pickerOwnsModeShortcut: true,
    });
  });

  it("shows a labelled chip that owns composer.mode when the mode differs", () => {
    const result = resolveComposerControlsOwnership({ ...base, matchesDefault: false });
    expect(result).toMatchObject({
      accessDisplay: "label",
      showModeBlock: true,
      pickerOwnsModeShortcut: false,
    });
  });
});
