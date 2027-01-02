import type { ThreadPullRequestLink } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  countOpenPullRequests,
  resolveSourceControlLink,
  resolveWorkspaceTab,
} from "./workspaceNavigation.ts";

describe("resolveWorkspaceTab", () => {
  it.each([
    ["/", "", undefined, "home"],
    ["/draft/first", "home", undefined, "home"],
    ["/runs", "", "history", "chats"],
    ["/runs/", "", undefined, "chats"],
    ["/runs", "", "needs-you", "needs-you"],
    // A chat, a role's chat, a new chat and the Studio keep the whole screen.
    ["/local/thread", "", undefined, null],
    ["/draft/first", "", undefined, null],
    ["/projects/lantern", "", undefined, null],
    ["/settings/general", "home", undefined, null],
  ])("%s#%s, view %s: %s", (pathname, hash, view, tab) => {
    expect(resolveWorkspaceTab({ pathname, hash, view })).toBe(tab);
  });
});

it("opens the one list that is both shown and supported", () => {
  const supported = { pullRequestsSupported: true, issuesSupported: true };
  expect(resolveSourceControlLink({ hidden: [], ...supported })).toEqual({
    shows: "both",
    opens: "pullRequests",
  });
  expect(
    resolveSourceControlLink({ hidden: [], ...supported, pullRequestsSupported: false }),
  ).toEqual({ shows: "both", opens: "issues" });
  expect(resolveSourceControlLink({ hidden: ["pullRequests"], ...supported })).toEqual({
    shows: "issues",
    opens: "issues",
  });
  expect(resolveSourceControlLink({ hidden: ["pullRequests", "issues"], ...supported })).toBeNull();
});

it("counts an open pull request once however many chats link it", () => {
  const link = (number: number, state: "open" | "merged") =>
    ({
      host: "github.com",
      repository: "lantern/library",
      number,
      url: `https://github.com/lantern/library/pull/${number}`,
      source: "manual",
      snapshot: { state },
    }) as ThreadPullRequestLink;
  expect(
    countOpenPullRequests([
      { archivedAt: null, pullRequests: [link(1, "open"), link(2, "merged")] },
      { archivedAt: null, pullRequests: [link(1, "open"), link(3, "open")] },
      { archivedAt: "2026-12-01T00:00:00.000Z", pullRequests: [link(4, "open")] },
    ]),
  ).toBe(2);
});
