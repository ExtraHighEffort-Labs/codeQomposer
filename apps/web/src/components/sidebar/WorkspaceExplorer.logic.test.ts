import { describe, it, expect } from "vite-plus/test";
import { stepWorkspaceHighlight, workspaceDestinationForLocation } from "./WorkspaceExplorer.logic";
describe("stepWorkspaceHighlight", () => {
  it.each([
    [-1, 3, 1, 0],
    [-1, 3, -1, 2],
    [2, 3, 1, 0],
    [0, 3, -1, 2],
    [5, 3, 1, 0],
    [0, 0, 1, -1],
  ] as const)("from %i of %i stepping %i lands on %i", (current, count, step, expected) => {
    expect(stepWorkspaceHighlight(current, count, step)).toBe(expected);
  });
});

describe("workspaceDestinationForLocation", () => {
  it.each([
    ["/settings/appearance", true, "settings"],
    ["/pull-requests", false, "pull"],
    ["/runs", false, "runs"],
    ["/tools", false, "tools"],
    ["/machines", false, "machines"],
    ["/automations", false, "automations"],
    ["/issues", false, "pull"],
    ["/env/thread", true, "chat"],
    ["/", false, "home"],
    ["/projects/abc", false, "home"],
    ["/usage", false, null],
  ] as const)("%s (conversation %s) is %s", (pathname, conversationOpen, id) => {
    expect(workspaceDestinationForLocation({ pathname, conversationOpen })).toBe(id);
  });
});
