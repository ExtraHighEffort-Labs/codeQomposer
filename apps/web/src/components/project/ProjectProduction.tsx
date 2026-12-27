import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  AuthOrchestrationReadScope,
  type ProjectProductionIssue,
  type ProjectProductionItem,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  RefreshCwIcon,
  RocketIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { projectToolsEnvironment } from "~/state/projectTools";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import type { Project } from "~/types";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProjectAlerts } from "./ProjectAlerts";
import {
  issueMessage,
  matchesProductionRepository,
  productionLink,
} from "./ProjectProduction.logic";
import { ProjectProductionInvestigationButton } from "./ProjectProductionInvestigation";

export function ProjectProduction({ project }: { project: Project }) {
  const { environmentId, id: projectId } = project;
  const gt = useGT();
  const online = useConnectedEnvironmentIds().includes(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  if (!online || !canRead) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        {online
          ? gt`You need read access to see production activity.`
          : gt`Reconnect to the project machine to see production activity.`}
      </p>
    );
  }
  return (
    <div
      key={scopedProjectKey(scopeProjectRef(environmentId, projectId))}
      className="@container/production grid min-w-0 gap-5"
    >
      <ProductionFeed project={project} />
      <ProjectAlerts project={project} />
    </div>
  );
}

function ProductionFeed({ project }: { project: Project }) {
  const gt = useGT();
  const resolve = useMessages();
  const feed = useEnvironmentQuery(
    projectToolsEnvironment.feed({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    }),
  );
  const data = feed.error ? null : feed.data;
  const changed = data?.repository != null && !matchesProductionRepository(data, project);
  const repository = changed ? null : data?.repository;
  const issue = data?.runsIssue ?? data?.deploymentsIssue;
  return (
    <section className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">
            <T>Actions &amp; Deployments</T>
          </h2>
          {repository && (
            <p dir="ltr" className="text-xs wrap-anywhere text-muted-foreground">
              {repository}
            </p>
          )}
        </div>
        <Button variant="outline" size="compact" disabled={feed.isPending} onClick={feed.refresh}>
          <RefreshCwIcon aria-hidden />
          {feed.isPending ? gt`Refreshing…` : gt`Refresh`}
        </Button>
      </div>
      {data && repository ? (
        <>
          <div className="grid min-w-0 items-start gap-3 @min-[54rem]/production:grid-cols-2">
            <ActivityList
              project={project}
              repository={repository}
              kind="run"
              items={data.runs}
              issue={data.runsIssue}
            />
            <ActivityList
              project={project}
              repository={repository}
              kind="deployment"
              items={data.deployments}
              issue={data.deploymentsIssue}
            />
          </div>
          {(data.runs.some((item) => item.failed) ||
            data.deployments.some((item) => item.failed)) && (
            <p className="text-xs text-muted-foreground">
              <T>
                Investigating opens a new draft. Check logs and changes for sensitive information
                before sending.
              </T>
            </p>
          )}
        </>
      ) : (
        <p role="status" className="text-sm wrap-anywhere text-muted-foreground">
          {changed
            ? gt`The project or selected activity changed. Refresh and try again.`
            : (feed.error ?? (issue ? resolve(issueMessage[issue]) : gt`Loading GitHub activity…`))}
        </p>
      )}
    </section>
  );
}

function ActivityList({
  project,
  repository,
  kind,
  items,
  issue,
}: {
  project: Project;
  repository: string;
  kind: ProjectProductionItem["kind"];
  items: readonly ProjectProductionItem[];
  issue: ProjectProductionIssue | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const [expanded, setExpanded] = useState(false);
  const isRun = kind === "run";
  const Icon = isRun ? WorkflowIcon : RocketIcon;
  const failures = items.filter((item) => item.failed).length;
  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
      <h3 className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2 text-xs font-medium">
        <Icon className="size-3.5 text-muted-foreground" aria-hidden />
        {isRun ? gt`GitHub Actions` : gt`Deployments`}
        {failures > 0 && <span className="ml-auto text-destructive">{gt`${failures} failed`}</span>}
      </h3>
      {(issue || !items.length) && (
        <p role="status" className="px-3 py-4 text-xs text-muted-foreground">
          {issue
            ? resolve(issueMessage[issue])
            : isRun
              ? gt`No recent workflow runs.`
              : gt`No recent deployments.`}
        </p>
      )}
      {items.length > 0 && (
        <ul className="divide-y divide-border">
          {(expanded ? items : items.slice(0, 5)).map((item) => (
            <ActivityRow
              key={item.id}
              project={project}
              repository={repository}
              item={item}
              now={now}
            />
          ))}
        </ul>
      )}
      {items.length > 5 && (
        <div className="flex justify-center border-t border-border p-1">
          <Button
            variant="ghost"
            size="compact"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {isRun
              ? expanded
                ? gt`Show fewer runs`
                : gt`Show all ${items.length} runs`
              : expanded
                ? gt`Show fewer deployments`
                : gt`Show all ${items.length} deployments`}
          </Button>
        </div>
      )}
    </section>
  );
}

function ActivityRow({
  project,
  repository,
  item,
  now,
}: {
  project: Project;
  repository: string;
  item: ProjectProductionItem;
  now: number;
}) {
  const resolve = useMessages();
  const url = productionLink(project, repository, item);
  const success = item.status === "success";
  const Status = item.failed ? CircleXIcon : success ? CircleCheckIcon : CircleDashedIcon;
  const title = item.title || "#" + item.id;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2.5 text-xs">
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex min-w-0 items-center gap-1.5 font-medium">
          <Status
            aria-hidden
            className={
              item.failed
                ? "size-3.5 shrink-0 text-destructive"
                : success
                  ? "size-3.5 shrink-0 text-success-foreground"
                  : "size-3.5 shrink-0 text-muted-foreground"
            }
          />
          {url ? (
            <Tooltip>
              <TooltipTrigger
                render={<a href={url} target="_blank" rel="noopener noreferrer" />}
                className="flex min-w-0 items-center gap-1 rounded-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                <bdi dir="auto" className="truncate">
                  {title}
                </bdi>
                <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipPopup>
                <bdi>{title}</bdi>
                <div dir="ltr">{item.branch}</div>
                <code>{item.sha}</code>
                <div>{new Date(item.createdAt).toLocaleString()}</div>
              </TooltipPopup>
            </Tooltip>
          ) : (
            <bdi dir="auto" className="wrap-anywhere">
              {title}
            </bdi>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-5 text-2xs wrap-anywhere text-muted-foreground">
          <span className={item.failed ? "text-destructive" : undefined}>
            {item.status.replaceAll("_", " ")}
          </span>
          {item.environment && item.environment !== title && <bdi>{item.environment}</bdi>}
          {item.branch && (
            <bdi dir="ltr" className="max-w-32 truncate">
              {item.branch}
            </bdi>
          )}
          <code>{item.sha.slice(0, 7)}</code>
          <time dateTime={item.createdAt}>
            {formatRelativeTimeLabel(item.createdAt, resolve, now)}
          </time>
          {item.issue && <span>{resolve(issueMessage[item.issue])}</span>}
        </div>
      </div>
      {item.failed && (
        <ProjectProductionInvestigationButton
          project={project}
          repository={repository}
          target={{ kind: item.kind, id: item.id }}
          expectedSha={item.sha}
          description={title + " #" + item.id}
        />
      )}
    </li>
  );
}
