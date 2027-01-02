import {
  countOpenPullRequests,
  formatWorkspaceCount,
  resolveSourceControlLink,
  resolveWorkspaceLink,
} from "@t3tools/client-runtime/state/workspaceNavigation";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { n, part, plural, useGT } from "gt-react";
import { InboxIcon, WorkflowIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { cn } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { useFeatures } from "../../state/features";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { useCloseMobileSidebar } from "../ui/sidebar";
import { useNeedsYou } from "./useNeedsYou";
import { useSidebarDestinations } from "./useSidebarDestinations";
import { useWorkflowNavigation } from "./useWorkflowNavigation";

function WorkspaceLinkRow(props: {
  icon: ReactNode;
  label: string;
  badge: ReactNode;
  /** What the badge counts; the badge itself is hidden from screen readers. */
  description: string | undefined;
  current: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={props.current ? "page" : undefined}
      aria-description={props.description}
      className={cn(
        "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-start text-sm font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11 [&>svg]:size-4 [&>svg]:shrink-0",
        props.current && "bg-sidebar-row-active font-semibold text-sidebar-foreground",
      )}
      onClick={props.onClick}
    >
      {props.icon}
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.badge}
    </button>
  );
}

/** The views over every project, above the project list. The rest are in the command palette. */
export function WorkspaceLinks() {
  const gt = useGT();
  const navigate = useNavigate();
  const close = useCloseMobileSidebar();
  const destinations = useSidebarDestinations();
  const current = useLocation({
    select: ({ pathname, search }) => resolveWorkspaceLink({ pathname, view: search.view }),
  });
  const needsYou = useNeedsYou();
  const [hidden] = useHiddenNavigationEntries();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const sourceControl = resolveSourceControlLink({
    hidden,
    pullRequestsSupported,
    issuesSupported,
  });
  const openPullRequests = countOpenPullRequests(useQuietThreadShells());
  const showsPullRequestCount = sourceControl?.shows !== "issues" && openPullRequests > 0;
  const features = useFeatures();
  const showsWorkflows = features.workflows && !hidden.includes("workflows");
  const workflows = useWorkflowNavigation(showsWorkflows);
  return (
    <nav aria-label={gt`Navigation`} className="flex flex-col gap-0.5 px-2 pt-2">
      <WorkspaceLinkRow
        icon={<InboxIcon aria-hidden />}
        label={gt`Needs you`}
        description={needsYou.description}
        badge={
          needsYou.badge && (
            <b className="mh-count-you" aria-hidden>
              {needsYou.badge}
            </b>
          )
        }
        current={current === "needs-you"}
        onClick={() => {
          close();
          void navigate({ to: "/runs", search: { view: "needs-you" } });
        }}
      />
      {sourceControl && (
        <WorkspaceLinkRow
          icon={
            sourceControl.shows === "issues" ? (
              <IssueGlyph.issue aria-hidden />
            ) : (
              <PullRequestGlyph.pullRequest aria-hidden />
            )
          }
          label={
            sourceControl.shows === "both"
              ? gt`PRs & Issues`
              : sourceControl.shows === "issues"
                ? gt({ context: "sidebar link to the list of issues" })`Issues`
                : gt`Pull requests`
          }
          description={
            showsPullRequestCount
              ? gt`${plural(
                  { count: openPullRequests },
                  {
                    one: part`${n} open pull request in your chats`,
                    other: part`${n} open pull requests in your chats`,
                  },
                )}`
              : undefined
          }
          badge={
            showsPullRequestCount && (
              <Badge size="sm" variant="chip" aria-hidden>
                {formatWorkspaceCount(openPullRequests)}
              </Badge>
            )
          }
          current={current === "source-control"}
          onClick={
            sourceControl.opens === "pullRequests"
              ? destinations.openPullRequests
              : destinations.openIssues
          }
        />
      )}
      {showsWorkflows && (
        <WorkspaceLinkRow
          icon={<WorkflowIcon aria-hidden />}
          label={workflows.label}
          description={workflows.badge ? workflows.tooltip : undefined}
          badge={
            workflows.badge ? (
              <b className="mh-count-you" aria-hidden>
                {workflows.badge}
              </b>
            ) : null
          }
          current={current === "workflows"}
          onClick={workflows.open}
        />
      )}
    </nav>
  );
}
