import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { randomUUID } from "~/lib/utils";
import { projectToolsEnvironment } from "~/state/projectTools";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import type { Project } from "~/types";

import { Button } from "../ui/button";

export function ProjectAlertsSetup({
  project,
  workflow,
  source,
  registered,
}: {
  project: Project;
  workflow: string;
  source: string;
  registered: boolean;
}) {
  const gt = useGT();
  const { environmentId, id: projectId } = project;
  const canAdd = useAtomValue(
    serverEnvironment.saveWorkflowDefinition.permissionAtom(environmentId),
  );
  const canCopy = useAtomValue(projectToolsEnvironment.alertHook.permissionAtom(environmentId));
  const definitions = useEnvironmentQuery(
    canAdd ? serverEnvironment.workflowDefinition({ environmentId, input: {} }) : null,
  );
  const save = useAtomCommand(serverEnvironment.saveWorkflowDefinition, { reportFailure: false });
  const reveal = useAtomCommand(projectToolsEnvironment.alertHook, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Leaving setup must cancel a pending clipboard request.
  useEffect(() => () => pending.current?.abort(), []);

  if (!canAdd || !canCopy) {
    return <p>{gt`Terminal and orchestration access are required to connect a webhook.`}</p>;
  }
  if (!definitions.data || definitions.error) {
    return <p role="status">{definitions.error ?? gt`Reading workflow definitions…`}</p>;
  }
  const { files, single, problem } = definitions.data;
  const file = files.find(
    (entry) =>
      entry.workflows.some((tag) => tag.startsWith(workflow + "@")) ||
      (entry.name.startsWith(workflow + "-") &&
        /^[a-f0-9-]{36}\.ts$/.test(entry.name.slice(workflow.length + 1))),
  );
  const matches = file?.source.replaceAll("\r\n", "\n") === source.replaceAll("\r\n", "\n");
  const ready =
    matches &&
    registered &&
    file?.problems.length === 0 &&
    file.workflows.includes(workflow + "@1");
  const canCreate = !single && !file && !registered && !problem;

  async function create() {
    if (!canCreate || busy) return;
    setBusy(true);
    setMessage("");
    const result = await save({
      environmentId,
      input: { name: workflow + "-" + randomUUID() + ".ts", source, createOnly: true },
    });
    setBusy(false);
    if (result._tag === "Failure" || !result.value.changed || result.value.problems.length > 0) {
      setMessage(
        gt`Could not activate this webhook. Check the workflow definitions for conflicts.`,
      );
    } else {
      setMessage(gt`Workflow created. Copy the secret path to connect your monitor.`);
    }
    definitions.refresh();
  }

  async function copy() {
    if (!ready || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage("");
    const copyPath = async () => {
      const result = await reveal(
        { environmentId, input: { projectId } },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (
        result._tag === "Failure" ||
        !result.value.path ||
        !readEnvironmentScope(environmentId, AuthTerminalOperateScope, "current") ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope, "current")
      ) {
        setMessage(gt`The webhook is unavailable. Check your permissions and workflow settings.`);
        return;
      }
      await writeTextToClipboard(result.value.path);
      setMessage(gt`Secret path copied. Add it to your server’s HTTPS address.`);
    };
    await copyPath()
      .catch(() => {
        setMessage(gt`Could not copy the secret path. Check clipboard access and try again.`);
      })
      .finally(() => {
        pending.current = null;
        setBusy(false);
      });
  }

  return (
    <div className="space-y-2">
      <p>
        {gt`Send a JSON POST to your server’s HTTPS address with the secret path appended. Keep the path private. The workflow stores requests, so omit secrets and raw logs.`}
      </p>
      <code className="block rounded-md bg-muted/60 p-2 wrap-anywhere" dir="ltr">
        {'{"sha":"a12bcde","environment":"production","branch":"main","alertId":"evt-32"}'}
      </code>
      <p>
        {gt`Only the 7–40 digit commit SHA is required. You can also send deployment.sha or deployment_sha. Use the same Webhook-Id header on retries.`}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {ready ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => void copy()}
          >
            {gt`Copy secret path`}
          </Button>
        ) : canCreate ? (
          <Button type="button" size="xs" disabled={busy} onClick={() => void create()}>
            {gt`Create alert workflow`}
          </Button>
        ) : (
          <p>
            {single && !file
              ? gt`This machine only allows a single workflow file.`
              : file && !matches
                ? gt`This definition differs from the template. Review it before connecting your monitor.`
                : gt`Check the workflow definitions before connecting this webhook.`}
          </p>
        )}
        <Link
          to="/workflows"
          search={{ env: environmentId, definitions: true, file: file?.name }}
          className="text-foreground underline underline-offset-2"
        >
          {file ? gt`Manage or remove workflow` : gt`View definitions`}
        </Link>
      </div>
      <p role="status">{message}</p>
    </div>
  );
}
