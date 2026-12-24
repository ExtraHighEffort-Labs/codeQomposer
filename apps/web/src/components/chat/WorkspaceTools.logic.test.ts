import { expect, it } from "vite-plus/test";
import type { RightPanelSurface } from "../../rightPanelStore";
import { defaultTabsVisible, toolFor, workspaceTarget } from "./WorkspaceTools.logic";

it("returns to the chosen page until it closes, even when multiple pages are open", () => {
  const first: RightPanelSurface = { kind: "preview", id: "browser:first", resourceId: "first" };
  const second: RightPanelSurface = { kind: "preview", id: "browser:second", resourceId: "second" };
  const both = [first, second];
  expect(workspaceTarget(both, "preview", first.id)).toBe(first);
  expect(defaultTabsVisible(both, first)).toBe(true);
  expect(workspaceTarget([second], "preview", first.id)).toBe(second);
  expect(defaultTabsVisible([second], second)).toBe(false);
});

it("keeps the tab strip available for work items outside the four workspace tools", () => {
  const issue: RightPanelSurface = {
    id: "issue:38",
    kind: "issue",
    projectId: "pier",
    tracker: "github",
    scope: "harbor/inn",
    key: "38",
  };
  const review: RightPanelSurface = {
    id: "pull-request:42",
    kind: "pull-request",
    projectId: "pier",
    repository: "harbor/inn",
    number: 42,
  };
  const linked: RightPanelSurface = { id: "pull-requests", kind: "pull-requests" };
  for (const item of [issue, review, linked]) {
    expect(defaultTabsVisible([item], item)).toBe(true);
    expect(toolFor(item)).toBeNull();
  }
  expect(defaultTabsVisible([review, issue], review)).toBe(true);
});
