import type { IssuesSearch } from "../issue/IssuesPage";
import type { PullRequestsSearch } from "../pullRequest/usePullRequestListView";

export interface SourceControlViews {
  readonly requests: PullRequestsSearch;
  readonly issues: IssuesSearch;
}

// Keep each selection in this visit's history. Project, host and query mean different things
// on the two routes, and a selected item must never become a saved list preference.
export function sourceControlViews(
  previous: SourceControlViews,
  requests: PullRequestsSearch | undefined,
  issues: IssuesSearch | undefined,
) {
  const current = requests ?? previous.requests;
  const involvement =
    current.involvement === "reviewing"
      ? previous.requests.involvement === "authored"
        ? "authored"
        : "all"
      : current.involvement;
  return {
    requests: { ...current, involvement } satisfies PullRequestsSearch,
    issues: issues ?? previous.issues,
    reviews: { ...current, involvement: "reviewing" } satisfies PullRequestsSearch,
  };
}
