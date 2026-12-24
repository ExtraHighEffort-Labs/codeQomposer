import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { sourceControlViews } from "./sourceControlViews.logic";

it("keeps deep links and filters separate when returning from a review through Issues", () => {
  const requests = {
    involvement: "authored",
    state: "closed",
    selectedEnvironmentId: EnvironmentId.make("first"),
    selectedProjectId: ProjectId.make("project"),
    selectedHost: "git.example",
    selectedUrl: "https://git.example/team/repo/pull/12#discussion_r123",
    repository: "team/repo",
    number: 12,
    q: "sync",
    labels: ["bug"],
    checks: "failing",
  } as const;
  const issues = {
    who: "assigned",
    status: "open",
    q: "layout",
    label: ["mobile"],
    tracker: "linear",
    scope: "TEAM",
    key: "TEAM-12",
    selectedEnvironmentId: EnvironmentId.make("second"),
    selectedProjectId: ProjectId.make("project"),
  } as const;
  const start = sourceControlViews(
    { requests: { involvement: "all", state: "open" }, issues },
    requests,
    undefined,
  );
  expect(start.reviews).toEqual({ ...requests, involvement: "reviewing" });
  const reviewed = sourceControlViews(start, { ...start.reviews, state: "open" }, undefined);
  expect(reviewed.issues).toEqual(issues);
  const changed = sourceControlViews(reviewed, undefined, { ...issues, q: "keyboard" });
  expect(changed.requests).toEqual({ ...requests, state: "open" });
  expect(changed.reviews).toEqual({ ...start.reviews, state: "open" });
  expect(changed.issues).toEqual({ ...issues, q: "keyboard" });
});
