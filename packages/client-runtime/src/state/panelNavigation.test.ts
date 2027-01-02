import { expect, it } from "vite-plus/test";

import {
  nextPanelTabIndex,
  studioPaneExit,
  studioPaneOf,
  unopenedPanelTools,
  withStudioPane,
} from "./panelNavigation.ts";

it("closes the Studio panel without leaving the page under it", () => {
  const page = { __TSR_index: 4, other: "kept" };
  const open = withStudioPane(page, "designer-chat");
  expect(studioPaneOf(open)).toBe("designer-chat");
  expect(withStudioPane(open, null)).toEqual(page);

  // Back only from an entry that was added over the page.
  expect(studioPaneExit(open)).toBe("back");
  expect(studioPaneExit(page)).toBeNull();
  // A first entry has another site or nothing before it.
  expect(studioPaneExit({ ...open, __TSR_index: 0 })).toBe("replace");
  expect(studioPaneExit({ studioPane: "designer-chat" })).toBe("replace");
  for (const saved of [null, undefined, "designer-chat", { studioPane: 3 }, { studioPane: "" }]) {
    expect(studioPaneOf(saved)).toBeNull();
    expect(studioPaneExit(saved)).toBeNull();
  }
});

it("offers a tab for each tool without an open page, in one order", () => {
  const available = new Set(["files", "preview", "design", "diff"] as const);
  expect(unopenedPanelTools(available, [])).toEqual(["design", "preview", "diff", "files"]);
  // A saved version is a preview, a single file belongs to Files, and a terminal to no tool.
  expect(unopenedPanelTools(available, ["snapshot", "file", "terminal"])).toEqual([
    "design",
    "diff",
  ]);
});

it("moves along the tabs in reading direction and around their ends", () => {
  expect(nextPanelTabIndex("ArrowRight", 2, 3, false)).toBe(0);
  expect(nextPanelTabIndex("ArrowLeft", 0, 3, false)).toBe(2);
  expect(nextPanelTabIndex("ArrowLeft", 0, 3, true)).toBe(1);
  expect(nextPanelTabIndex("End", 0, 3, false)).toBe(2);
  expect(nextPanelTabIndex("Enter", 0, 3, false)).toBeNull();
  // Focus is on something else in the row, such as a name being edited.
  expect(nextPanelTabIndex("Home", -1, 3, false)).toBeNull();
});
