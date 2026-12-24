import { createFileRoute } from "@tanstack/react-router";

import { IssuesPage } from "../components/issue/IssuesPage";
import { issuesSearchFromUrl } from "../components/issue/issuesSearch.logic";
import { SourceControlUnavailable } from "../components/sourceControl/SourceControlHeader";
import { useIssuesSupported } from "../state/environments";

export const Route = createFileRoute("/_chat/issues")({
  validateSearch: issuesSearchFromUrl,
  component: IssuesRoute,
});

function IssuesRoute() {
  return useIssuesSupported() ? <IssuesPage /> : <SourceControlUnavailable issues />;
}
