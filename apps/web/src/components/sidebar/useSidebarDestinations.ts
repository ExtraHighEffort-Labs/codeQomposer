import { useLocation, useNavigate } from "@tanstack/react-router";

import { readIssueListPreferences } from "../issue/issueListPreferences";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { openIssueReport } from "../issueReport/issueReportState";
import { useSidebar } from "../ui/sidebar";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";

/** The pages the sidebar's foot and its rail lead to. Leaving closes the sidebar drawer. */
export function useSidebarDestinations() {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebar();
  const isOnUtilityPage = useLocation({
    select: (location) => location.pathname !== "/runs" && isSidebarUtilityPage(location.pathname),
  });
  const leaving = (open: () => unknown) => () => {
    if (isMobile) setOpenMobile(false);
    void open();
  };
  return {
    isOnUtilityPage,
    goBack: leaving(() => navigateToMainApp()),
    openSettings: leaving(() => navigate({ to: "/settings/general" })),
    reportIssue: leaving(openIssueReport),
    openUsage: leaving(() => navigate({ to: "/usage" })),
    openPullRequests: leaving(() =>
      navigate({ to: "/pull-requests", search: readPullRequestListPreferences() }),
    ),
    openIssues: leaving(() => navigate({ to: "/issues", search: readIssueListPreferences() })),
  };
}
