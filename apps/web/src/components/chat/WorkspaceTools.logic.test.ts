import { expect, it } from "vite-plus/test";
import type { RightPanelSurface } from "../../rightPanelStore";
import {
  defaultTabsVisible,
  toolFor,
  workspaceTabs,
  workspaceTarget,
  type WorkspaceTool,
} from "./WorkspaceTools.logic";

it("returns to the chosen page until it closes, even when multiple pages are open", () => {
  const first: RightPanelSurface = { kind: "preview", id: "browser:first", resourceId: "first" };
  const second: RightPanelSurface = { kind: "preview", id: "browser:second", resourceId: "second" };
  const both = [first, second];
  expect(workspaceTarget(both, "preview", first.id)).toBe(first);
  expect(defaultTabsVisible(both, first)).toBe(true);
  expect(workspaceTarget([second], "preview", first.id)).toBe(second);
  expect(defaultTabsVisible([second], second)).toBe(false);
});

it("keeps the tab strip available for work items outside the workspace tools", () => {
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

it("keeps the features in use and the tool being visited within four tabs", () => {
  const everyday: WorkspaceTool[] = ["preview", "files", "terminal", "diff"];
  const tabs = (tools: WorkspaceTool[], visited: WorkspaceTool | null = null) =>
    workspaceTabs(new Set([...tools, ...everyday]), visited);
  expect(tabs([])).toEqual(["preview", "files", "diff"]);
  expect(tabs(["knowledge"])).toEqual(["knowledge", "files", "diff"]);
  const features: WorkspaceTool[] = ["design", "spec", "tickets", "knowledge", "role"];
  expect(tabs(features)).toEqual(["tickets", "knowledge", "role"]);
  expect(tabs(features, "terminal")).toEqual(["tickets", "knowledge", "role", "terminal"]);
  expect(tabs(features, "role")).toEqual(["tickets", "knowledge", "role"]);
});
