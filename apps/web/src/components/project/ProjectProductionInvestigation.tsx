import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProject } from "~/state/entities";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { projectToolsEnvironment } from "~/state/projectTools";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import type { Project } from "~/types";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { rememberProductionFix } from "./ProductionFixReview";
import {
  type InvestigationSelection,
  investigationDraft,
  issueMessage,
  matchesInvestigation,
  productionKey,
} from "./ProjectProduction.logic";

type InvestigationProps = InvestigationSelection & {
  project: Project;
  label?: string;
  description?: string;
};

export function ProjectProductionInvestigationButton(props: InvestigationProps) {
  const { project, target, repository, expectedSha, alert } = props;
  const { environmentId, id: projectId } = project;
  const online = useConnectedEnvironmentIds().includes(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const gt = useGT();
  if (!online || !canRead || !canOperate) {
    return (
      <span className="text-xs text-muted-foreground">
        {online
          ? gt`Read and operate access required to investigate.`
          : gt`Project machine offline`}
      </span>
    );
  }
  return (
    <InvestigationAction
      key={JSON.stringify([
        environmentId,
        projectId,
        project.workspaceRoot,
        project.repositoryIdentity?.canonicalKey,
        productionKey(project),
        repository,
        target,
        expectedSha,
        alert,
      ])}
      {...props}
    />
  );
}

function InvestigationAction(props: InvestigationProps) {
  const { project, target, alert, label, description } = props;
  const gt = useGT();
  const resolve = useMessages();
  const newThread = useNewThreadHandler();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<"investigate" | "fix" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving the project must cancel pending navigation
  useEffect(() => () => active.current?.abort(), []);

  async function investigate(intent: "investigate" | "fix") {
    if (active.current) return;
    const { environmentId, id: projectId } = project;
    const ref = scopeProjectRef(environmentId, projectId);
    const permitted = () =>
      readEnvironmentScope(environmentId, AuthOrchestrationReadScope, "current") &&
      readEnvironmentScope(environmentId, AuthOrchestrationOperateScope, "current");
    const noAccess = gt`Check your access on the project machine and try again.`;
    if (!permitted()) return setError(noAccess);

    const controller = new AbortController();
    active.current = controller;
    setError(null);
    setPending(intent);
    const openDraft = async () => {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectToolsEnvironment.investigate({ environmentId, input: { projectId, target } }),
        { signal: controller.signal, refresh: true, reportFailure: false },
      );
      if (controller.signal.aborted) return;
      if (!permitted()) return setError(noAccess);
      if (result._tag === "Failure") {
        return setError(gt`Could not load evidence. Check the project connection and try again.`);
      }
      const evidence = result.value;
      const current = readProject(ref);
      if (
        !current ||
        current.environmentId !== environmentId ||
        current.id !== projectId ||
        current.archivedAt != null ||
        current.workspaceRoot !== project.workspaceRoot ||
        current.repositoryIdentity?.canonicalKey !== project.repositoryIdentity?.canonicalKey ||
        productionKey(current) !== productionKey(project) ||
        evidence.projectId !== projectId
      ) {
        return setError(gt`The project or selected activity changed. Refresh and try again.`);
      }
      if (!matchesInvestigation(evidence, props)) {
        return setError(
          evidence.issue
            ? resolve(issueMessage[evidence.issue])
            : gt`The project or selected activity changed. Refresh and try again.`,
        );
      }
      const fix = intent === "fix";
      if (fix && (!evidence.sha || !evidence.repository || evidence.issue)) {
        return setError(
          gt`A fix needs a matching GitHub repository and commit. You can still investigate.`,
        );
      }
      const draft = await newThread(ref, {
        fresh: true,
        ...(fix
          ? { envMode: "worktree", startFromOrigin: true, branch: null, worktreePath: null }
          : {}),
        prompt: investigationDraft(evidence, target, alert, intent),
      });
      if (!draft?.promptSeeded) setError(gt`Could not add evidence to the new draft.`);
      else if (fix && evidence.sha)
        rememberProductionFix(
          scopeThreadRef(environmentId, draft.threadId),
          projectId,
          evidence.sha,
        );
    };
    await openDraft()
      .catch(() => {
        if (!controller.signal.aborted)
          setError(gt`Could not open the investigation draft. Try again.`);
      })
      .finally(() => {
        active.current = null;
        if (!controller.signal.aborted) setPending(null);
      });
  }

  const action =
    label ?? (target.kind === "alert" ? gt`Investigate alert` : gt`Investigate failure`);
  return (
    <div className="flex min-w-0 max-w-full flex-col items-start gap-1">
      <Button
        type="button"
        size="xs-multiline"
        variant="outline"
        aria-busy={pending === "investigate"}
        aria-disabled={!!pending}
        aria-description={gt`Open an editable draft. Review the evidence before sending.`}
        onClick={() => void investigate("investigate")}
      >
        <SearchIcon aria-hidden />
        {pending === "investigate" ? gt`Gathering evidence…` : action}
        {description && <span className="sr-only">{description}</span>}
      </Button>
      {productionKey(project) && (
        <Button
          type="button"
          size="xs-multiline"
          variant="ghost-muted"
          aria-busy={pending === "fix"}
          aria-disabled={!!pending}
          aria-description={gt`Open a fix draft in a new worktree. Review changes before creating a PR.`}
          onClick={() => void investigate("fix")}
        >
          <PullRequestGlyph.pullRequest aria-hidden />
          {pending === "fix" ? gt`Gathering evidence…` : gt`Prepare fix`}
          {description && <span className="sr-only">{description}</span>}
        </Button>
      )}
      {error && (
        <p role="alert" className="max-w-64 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
