import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { linkedReviewThread, matchesReviewCheckout, reviewFixLink } from "./reviewFix.logic";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const project = { environmentId, projectId };
const reference = { projectId, host: "github.com", repository: "acme/app", number: 18 };
const detail = { ...reference, url: "https://github.com/acme/app/pull/18" };

it("routes only to an explicitly linked visible thread on the chosen project and environment", () => {
  const link = reviewFixLink(reference, detail)!;
  const thread = {
    ...project,
    id: ThreadId.make("linked"),
    updatedAt: "2026-12-01T00:00:00Z",
    archivedAt: null,
    pullRequests: [
      {
        ...link,
        url: detail.url,
        source: "manual" as const,
        linkedAt: "2026-11-01T00:00:00Z",
        snapshot: null,
        stack: null,
      },
    ],
  };
  const other = { ...thread, id: ThreadId.make("other"), updatedAt: "2026-12-02T00:00:00Z" };
  const unrelated = [
    { ...other, environmentId: EnvironmentId.make("elsewhere") },
    { ...other, projectId: ProjectId.make("clone") },
    { ...other, archivedAt: other.updatedAt },
    { ...other, lineage: { sideChat: true } },
    { ...other, pullRequests: [{ ...thread.pullRequests[0]!, host: "elsewhere.example" }] },
    { ...other, pullRequests: [{ ...thread.pullRequests[0]!, repository: "acme/other" }] },
    { ...other, pullRequests: [{ ...thread.pullRequests[0]!, number: 19 }] },
  ];
  expect(linkedReviewThread(unrelated, project, link)).toBeUndefined();
  expect(linkedReviewThread([...unrelated, thread], project, link)).toBe(thread.id);
  expect(
    reviewFixLink(reference, { ...detail, url: "https://github.com/acme/other/pull/18" }),
  ).toBeNull();
  expect(
    reviewFixLink(reference, { ...detail, url: "https://github.com/acme/app/pull/19" }),
  ).toBeNull();
});

it("requires a clean checkout on the reviewed branch and commit, including prepared fork aliases", () => {
  const status = {
    isRepo: true,
    refName: "feature",
    headSha: "abcd",
    hasWorkingTreeChanges: false,
  };
  expect(matchesReviewCheckout(status, "feature", "abcd")).toBe(true);
  expect(matchesReviewCheckout(status, "feature", "ef01")).toBe(false);
  expect(matchesReviewCheckout(status, "feature", undefined)).toBe(false);
  expect(matchesReviewCheckout(status, "main", "abcd")).toBe(false);
  expect(matchesReviewCheckout({ ...status, hasWorkingTreeChanges: true }, "feature", "abcd")).toBe(
    false,
  );
  expect(
    matchesReviewCheckout({ ...status, refName: "fork/feature" }, "fork/feature", "abcd"),
  ).toBe(true);
});
