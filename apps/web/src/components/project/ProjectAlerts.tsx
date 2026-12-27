import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import type { Project } from "~/types";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { alertDefinition, approvedAlert } from "./ProjectAlerts.logic";
import { ProjectAlertsSetup } from "./ProjectAlertsSetup";
import { ProjectProductionInvestigationButton } from "./ProjectProductionInvestigation";

export function ProjectAlerts({ project }: { project: Project }) {
  const { environmentId } = project;
  const gt = useGT();
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);
  const denial = managedCapabilityDenial(
    useManagedPolicy(environmentId),
    "webhookTasks",
    useMessages(),
  );
  const definition = alertDefinition(project);
  return (
    <section className="grid min-w-0 gap-2 text-xs">
      <h2 className="text-sm font-semibold">
        <T>Monitoring alerts</T>
      </h2>
      {!enabled || !definition ? (
        <p className="text-muted-foreground">
          {denial ??
            (definition
              ? gt`Turn on Workflows in Settings → Advanced → Labs on this machine to receive alerts.`
              : gt`This project ID cannot be used for a webhook.`)}
        </p>
      ) : (
        <AlertInbox project={project} {...definition} denial={denial} />
      )}
    </section>
  );
}

function AlertInbox({
  project,
  workflow,
  source,
  denial,
}: {
  project: Project;
  workflow: string;
  source: string;
  denial: string | undefined;
}) {
  const { environmentId } = project;
  const gt = useGT();
  const messages = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const [expanded, setExpanded] = useState(false);
  const settings = useEnvironmentSettings(environmentId);
  const servers = Object.entries(resolveProjectSettings(settings, project.id).settings.mcpServers)
    .filter(([, config]) => config.enabled)
    .map(([name]) => name)
    .toSorted();
  const [selected, setSelected] = useState("");
  const monitor = servers.includes(selected) ? selected : "";

  if (!live.data || live.error) {
    return <p role="status">{live.error ?? gt`Loading alerts…`}</p>;
  }
  const registered = live.data.workflows.some((entry) => entry.name === workflow);
  const rows = live.data.runs.flatMap((run) => {
    if (run.workflow !== workflow || run.version !== 1) return [];
    const alert = run.status === "completed" ? approvedAlert(run.result) : null;
    if (!alert && run.status !== "waiting") return [];
    return [{ run, alert }];
  });

  return (
    <>
      <p className="leading-relaxed text-muted-foreground">
        {gt`Review incoming alerts in Needs you. After approval, investigate here to open an editable draft. Nothing is sent or deployed automatically.`}
      </p>
      {denial ?? (
        <details
          className="min-w-0 rounded-lg border px-3 py-2"
          onToggle={(event) => setExpanded(event.currentTarget.open)}
        >
          <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
            {registered ? gt`Webhook settings` : gt`Connect a webhook`}
          </summary>
          {expanded && (
            <div className="mt-2 leading-relaxed wrap-anywhere text-muted-foreground">
              <ProjectAlertsSetup
                project={project}
                workflow={workflow}
                source={source}
                registered={registered}
              />
            </div>
          )}
        </details>
      )}
      {(registered || rows.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {servers.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span>{gt`Monitoring MCP`}</span>
              <div className="max-w-full">
                <Select value={monitor} onValueChange={(value) => setSelected(value ?? "")}>
                  <SelectTrigger
                    size="compact"
                    aria-label={gt`Monitoring MCP server for investigation drafts`}
                  >
                    <SelectValue>{monitor || gt`No server`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="">{gt`No server`}</SelectItem>
                    {servers.map((name) => (
                      <SelectItem key={name} value={name}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>
          ) : (
            <p className="text-muted-foreground">
              {gt`Enable a monitoring MCP server for this project to include a log lookup in the draft.`}
            </p>
          )}
          <Link
            to="/workflows"
            search={{ env: environmentId, view: "queue" }}
            className="underline underline-offset-2"
          >
            {gt`Needs you`}
          </Link>
        </div>
      )}
      {registered && !rows.length && (
        <p className="text-muted-foreground">{gt`No recent alerts awaiting review or investigation.`}</p>
      )}
      {rows.length > 0 && (
        <ul className="max-h-72 min-w-0 divide-y overflow-auto rounded-lg border">
          {rows.map(({ run, alert }) => (
            <li key={run.runId} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <div className="min-w-0 flex-1 basis-48">
                <Link
                  to="/workflows"
                  search={{ env: environmentId, run: run.runId }}
                  className="font-medium wrap-anywhere underline-offset-2 hover:underline"
                >
                  <bdi>{run.title}</bdi>
                </Link>
                <div className="mt-1 flex flex-wrap gap-x-2 wrap-anywhere text-muted-foreground">
                  <span>{alert ? gt`Approved` : gt`Needs you`}</span>
                  {alert?.alertId && <code>{alert.alertId}</code>}
                  {alert?.branch && <bdi dir="ltr">{alert.branch}</bdi>}
                  <time dateTime={run.startedAt}>
                    {formatRelativeTimeLabel(run.startedAt, messages, now)}
                  </time>
                </div>
              </div>
              {alert ? (
                <ProjectProductionInvestigationButton
                  key={monitor}
                  project={project}
                  target={{
                    kind: "alert",
                    sha: alert.sha,
                    ...(alert.environment && { environment: alert.environment }),
                    ...(alert.branch && { branch: alert.branch }),
                  }}
                  alert={{
                    title: gt`Production alert`,
                    ...(alert.alertId && { alertId: alert.alertId }),
                    ...(monitor && { monitoringServer: monitor }),
                  }}
                  description={run.title}
                />
              ) : (
                <Link
                  to="/workflows"
                  search={{ env: environmentId, run: run.runId }}
                  className="underline underline-offset-2"
                >
                  {gt`Review alert`}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
