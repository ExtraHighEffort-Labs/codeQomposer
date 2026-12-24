import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { checkpointFileTotals } from "@t3tools/client-runtime/state/thread-checkpoints";
import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import type { EnvironmentId, OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { threadDisplayTitle } from "@t3tools/shared/localNaming";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  ChevronRightIcon,
  FileCode2Icon,
  FolderIcon,
  GaugeIcon,
  MessageSquareIcon,
} from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { useDiffPanelStore } from "../../diffPanelStore";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import { useServerConfigs, useThreadCheckpointSummaries } from "../../state/entities";
import { useEnvironmentIdentities, useEnvironmentProviders } from "../../state/environments";
import { RelativeTime } from "../RelativeTime";
import { ThreadPullRequestsMiniList } from "../ThreadStatusIndicators";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ThreadDetailsIssueRows } from "../chat/ThreadDetailsIssueRows";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { openUsageDialog } from "../usage/usageDialogState";
import { ProjectSymbol } from "./ProjectSymbol";

export function ConversationFacts({
  thread,
  project,
  environmentId,
  subtitle,
  icon,
  children,
}: {
  thread: OrchestrationV2ThreadShell;
  project: EnvironmentProject | null;
  environmentId: EnvironmentId;
  subtitle: string;
  icon: ReactNode;
  children?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const agent = deriveProviderInstanceEntries(providers).find(
    (entry) => entry.instanceId === thread.modelSelection.instanceId,
  );
  const model = agent?.models.find(
    (entry) =>
      entry.slug === thread.modelSelection.model ||
      entry.aliases?.includes(thread.modelSelection.model),
  );
  const scratch = useServerConfigs().get(environmentId)?.scratchWorkspaceRoot;
  const workspace =
    project && isScratchProject(project, scratch)
      ? gt`No project`
      : thread.worktreePath
        ? gt`Worktree`
        : gt({ context: "checkout in the main repo" })`Local`;
  const path = thread.worktreePath ?? project?.workspaceRoot;
  const update = thread.latestVisibleMessage?.text.trim();
  return (
    <>
      <header>
        {icon}
        <div>
          <DialogTitle>{threadDisplayTitle(thread) || gt`Untitled thread`}</DialogTitle>
          <DialogDescription>{subtitle}</DialogDescription>
        </div>
      </header>
      <dl>
        <dt>{gt`Agent`}</dt>
        <dd className="flex min-w-0 items-center gap-2">
          {agent && (
            <ProviderInstanceIcon
              driverKind={agent.driverKind}
              displayName={agent.displayName}
              accentColor={agent.accentColor}
              acpRegistryAgentId={agent.acpRegistryAgentId}
              acpRegistryIconUrl={agent.acpRegistryIconUrl}
              iconClassName="size-4"
            />
          )}
          <span>
            {agent?.displayName ?? thread.providerInstanceId} ·{" "}
            {model ? getDisplayModelName(model) : thread.modelSelection.model}
          </span>
        </dd>
        <dt>{gt`Workspace`}</dt>
        <dd>{[workspace, thread.branch].filter(Boolean).join(" · ")}</dd>
        {path && (
          <>
            <dt>{gt`Location`}</dt>
            <dd>{path}</dd>
          </>
        )}
        <dt>{gt`Access`}</dt>
        <dd>{m(runtimeModeConfig[thread.runtimeMode].label)}</dd>
        {children}
      </dl>
      {update && (
        <div className="cq-conversation-excerpt">
          <small>{gt`Last update`}</small>
          <p>{update.length > 206 ? update.slice(0, 205) + "…" : update}</p>
        </div>
      )}
    </>
  );
}

export function ConversationDetails({
  thread,
  project,
  onClose,
  onOpen,
}: {
  thread: EnvironmentThreadShell;
  project: EnvironmentProject | null;
  onClose: () => void;
  onOpen: () => void;
}) {
  const gt = useGT();
  const { environmentId, projectId } = thread;
  const ref = scopeThreadRef(environmentId, thread.id);
  const environment = useEnvironmentIdentities().find(
    (entry) => entry.environmentId === environmentId,
  );
  const config = useServerConfigs().get(environmentId);
  const settings = config && resolveProjectSettings(config.settings, projectId, project).settings;
  const links = visibleThreadPullRequests(thread.pullRequests);
  const fallback =
    thread.branchPullRequest ??
    (thread.pullRequests.length === 0 ? thread.linkedPullRequest : null);
  const issues = thread.issues ?? [];
  const openLink = useOpenPrLink(ref);
  const checkpoint = useThreadCheckpointSummaries(ref).findLast(
    (summary) => summary.status === "ready" && checkpointFileTotals(summary).count > 0,
  );
  const open = () => {
    onClose();
    onOpen();
  };
  const openPullRequest = (event: MouseEvent<HTMLAnchorElement>, url: string) => {
    if (openLink(event, url)) open();
  };
  const openChanges = (path?: string) => {
    if (!checkpoint) return;
    useDiffPanelStore.getState().selectTurn(ref, checkpoint.runId, path);
    useRightPanelStore.getState().open(ref, "diff");
    open();
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup bottomStickOnMobile={false} className="max-w-[25.625rem]">
        <div className="cq-conversation-details">
          <ConversationFacts
            thread={thread.source}
            project={project}
            environmentId={environmentId}
            subtitle={[project?.title, environment?.label ?? environmentId]
              .filter(Boolean)
              .join(" · ")}
            icon={
              project ? (
                <ProjectSymbol project={project} size={28} />
              ) : (
                <MessageSquareIcon size={20} aria-hidden />
              )
            }
          >
            {(links.length > 0 || fallback || issues.length > 0) && (
              <>
                <dt>{gt`Linked work`}</dt>
                <dd className="grid min-w-0 gap-1">
                  {links.length > 0 ? (
                    <ThreadPullRequestsMiniList
                      environmentId={environmentId}
                      projectId={projectId}
                      pullRequests={links}
                      onOpenPullRequest={openPullRequest}
                    />
                  ) : fallback ? (
                    <a
                      href={fallback.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(event) => openPullRequest(event, fallback.url)}
                      className="flex min-w-0 items-center gap-1.5 hover:underline"
                    >
                      <PullRequestGlyph.pullRequest aria-hidden size={15} />
                      {fallback.repository}#{fallback.number}
                    </a>
                  ) : null}
                  {issues.length > 0 && (
                    <ThreadDetailsIssueRows links={issues} threadRef={ref} onOpen={open} />
                  )}
                </dd>
              </>
            )}
            {settings && (
              <>
                <dt>{gt`Auto-settle`}</dt>
                <dd>
                  {thread.autoSettleDisabledAt
                    ? gt`Never for this thread`
                    : settings.sidebarAutoSettleAfterDays !== null ||
                        settings.sidebarAutoSettleOnMerge
                      ? gt`Follows project defaults`
                      : gt`Off`}
                </dd>
              </>
            )}
          </ConversationFacts>
          {checkpoint && (
            <section className="cq-inspector-changes">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <h3 className="flex-1">
                  {gt`Changed files`} · {checkpointFileTotals(checkpoint).count}
                </h3>
                <RelativeTime timestamp={checkpoint.completedAt} />
              </div>
              {checkpoint.files.slice(0, 5).map((file) => (
                <button key={file.path} type="button" onClick={() => openChanges(file.path)}>
                  <FileCode2Icon aria-hidden size={16} />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span>{file.path}</span>
                    <DiffStatLabel
                      className="text-xs"
                      layout="inline"
                      additions={file.additions}
                      deletions={file.deletions}
                    />
                  </span>
                  <ChevronRightIcon aria-hidden size={14} />
                </button>
              ))}
            </section>
          )}
          <div className="flex flex-wrap gap-1">
            {checkpoint && (
              <Button variant="ghost-muted" size="sm" onClick={() => openChanges()}>
                <FileCode2Icon aria-hidden />
                {gt`Changes`}
              </Button>
            )}
            {project && (
              <Button
                variant="ghost-muted"
                size="sm"
                onClick={() => {
                  useRightPanelStore.getState().open(ref, "files");
                  open();
                }}
              >
                <FolderIcon aria-hidden />
                {gt`Files`}
              </Button>
            )}
            <Button
              variant="ghost-muted"
              size="sm"
              onClick={() => {
                onClose();
                openUsageDialog({
                  startWithSummary: true,
                  environmentId,
                  scope: { kind: "thread", threadId: thread.id },
                  title: thread.title,
                });
              }}
            >
              <GaugeIcon aria-hidden />
              {gt`Usage and timing`}
            </Button>
          </div>
          <button type="button" onClick={open}>
            {gt`Open conversation`}
            <ArrowRightIcon size={15} aria-hidden />
          </button>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
