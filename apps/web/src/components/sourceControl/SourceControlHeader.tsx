import { Link, useLocation, useMatch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, ListChecksIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import {
  useEnvironments,
  useIssuesSupported,
  usePullRequestsSupported,
} from "~/state/environments";
import { isElectron } from "~/env";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { SidebarInset } from "../ui/sidebar";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { sourceControlViews, type SourceControlViews } from "./sourceControlViews.logic";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sourceControlViews?: SourceControlViews;
  }
}

export function SourceControlReturn({ compact = false }: { compact?: boolean }) {
  const back = useNavigateToMainApp();
  const gt = useGT();
  return (
    <Button
      variant="ghost"
      size={compact ? "icon-sm" : "sm"}
      aria-label={gt`Back to conversation`}
      title={gt`Back to conversation`}
      onClick={() => void back()}
    >
      <ArrowLeftIcon aria-hidden />
      {compact ? null : <T>Back to conversation</T>}
    </Button>
  );
}

const switchClass =
  "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-(--selected) aria-[current=page]:text-(--ink) pointer-coarse:min-h-11 [&>svg]:size-4";

export function SourceControlHeader() {
  const gt = useGT();
  const requestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const requests = useMatch({
    from: "/_chat/pull-requests",
    shouldThrow: false,
    select: (match) => match.search,
  });
  const issues = useMatch({
    from: "/_chat/issues",
    shouldThrow: false,
    select: (match) => match.search,
  });
  const last = useLocation({ select: (location) => location.state.sourceControlViews });
  const [initial] = useState(() => ({
    requests: readPullRequestListPreferences(),
    issues: readIssueListPreferences(),
  }));
  const views = sourceControlViews(last ?? initial, requests, issues);
  const reviewing = requests?.involvement === "reviewing";
  const state = {
    sourceControlViews: { requests: views.requests, issues: views.issues },
  };
  return (
    <div className="mb-3 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-(family-name:--pr-serif) text-2xl leading-tight font-semibold tracking-tight">
          <T>Source Control</T>
        </h1>
        <div className="flex flex-wrap items-center gap-1">
          <SourceControlReturn />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Source Control settings`}
            title={gt`Source Control settings`}
            render={<Link to="/settings/source-control" />}
          >
            <SettingsIcon aria-hidden />
          </Button>
        </div>
      </div>
      {requestsSupported || issuesSupported ? (
        <nav aria-label={gt`Source Control`} className="flex flex-wrap items-center gap-1">
          {requestsSupported && (
            <Link
              className={switchClass}
              to="/pull-requests"
              search={views.requests}
              state={state}
              aria-current={requests && !reviewing ? "page" : undefined}
            >
              <PullRequestGlyph.pullRequest aria-hidden />
              <T>Pull requests</T>
            </Link>
          )}
          {issuesSupported && (
            <Link
              className={switchClass}
              to="/issues"
              search={views.issues}
              state={state}
              aria-current={issues ? "page" : undefined}
            >
              <IssueGlyph.issue aria-hidden />
              <T>Issues</T>
            </Link>
          )}
          {requestsSupported && (
            <Link
              className={switchClass}
              to="/pull-requests"
              search={views.reviews}
              state={state}
              aria-current={reviewing ? "page" : undefined}
            >
              <ListChecksIcon aria-hidden />
              <T>Reviews</T>
            </Link>
          )}
        </nav>
      ) : null}
    </div>
  );
}

export function SourceControlUnavailable({ issues = false }: { issues?: boolean }) {
  const gt = useGT();
  const { isReady, environments } = useEnvironments();
  const connected = environments.some((environment) => environment.serverConfig !== null);
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} />
      <div className="cq-pr-root @container scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="expanded" className="cq-pr-list">
          <SourceControlHeader />
          <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-12 text-center">
            <PullRequestGlyph.pullRequest aria-hidden className="size-6 text-muted-foreground" />
            <h2 className="text-base font-semibold">
              {issues ? gt`Issues unavailable` : gt`Connect a machine to see pull requests`}
            </h2>
            <p role="status" className="text-sm text-muted-foreground">
              {!isReady
                ? gt`Checking connections…`
                : connected
                  ? gt`Connect a machine that supports issues, or update its codeQomposer server.`
                  : gt`Once connected, sign in to a Git host in Source Control settings and add a project.`}
            </p>
            <Button variant="outline" size="sm" render={<Link to="/settings/connections" />}>
              <T>Open Connections</T>
            </Button>
          </div>
        </WorkspacePageContainer>
      </div>
    </SidebarInset>
  );
}
