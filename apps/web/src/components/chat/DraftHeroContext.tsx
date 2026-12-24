import { Link, useNavigate } from "@tanstack/react-router";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  FilesIcon,
  GitBranchIcon,
  GitForkIcon,
  GlobeIcon,
  ListTreeIcon,
  MonitorIcon,
} from "lucide-react";

import { useActivePreviewSessions } from "../../previewStateStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { projectKeyToPath } from "../../sidebarProjectGrouping";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import type { vcsEnvironment } from "../../state/vcs";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { draftPreviewSite } from "./DraftHeroSite.logic";

export interface DraftHeroContextProps {
  statusAtom: ReturnType<typeof vcsEnvironment.status> | null;
  branch: string | null;
  workspaceRoot: string | undefined;
  newWorktree: boolean;
  onDefaults: (() => void) | undefined;
  canPreview: boolean;
  threadRef: ScopedThreadRef | null;
  onPreview: () => void;
}

function DraftSite({
  project,
  threadRef,
  worktreePath,
  onPreview,
}: {
  project: ScopedProjectRef;
  threadRef: ScopedThreadRef;
  worktreePath: string | null;
  onPreview: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const threads = useQuietThreadShells();
  const sessions = useActivePreviewSessions();
  const site = draftPreviewSite(project, threadRef, worktreePath, threads, sessions);
  if (!site) return null;
  const own = site.ref.threadId === threadRef.threadId;
  const open = () => {
    if (own) return onPreview();
    useRightPanelStore.getState().openBrowser(site.ref, site.tabId);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(site.ref),
    }).catch(() => toastManager.add({ type: "error", title: gt`Could not open a thread` }));
  };
  return (
    <button
      type="button"
      data-draft-site=""
      onClick={open}
      aria-label={
        own
          ? gt`Toggle preview of ${{ host: site.host }}`
          : gt`Open ${{ host: site.host }} in its conversation`
      }
    >
      <GlobeIcon aria-hidden />
      {site.host}
      <ArrowUpRightIcon aria-hidden />
    </button>
  );
}

export function DraftHeroContext({
  statusAtom,
  branch,
  workspaceRoot,
  newWorktree,
  onDefaults,
  canPreview,
  threadRef,
  onPreview,
  project,
  projectKey,
  scratch,
  host,
  online,
  agentName,
  ready,
  worktreePath,
  groupName,
}: DraftHeroContextProps & {
  project: ScopedProjectRef | null;
  projectKey: string | null;
  scratch: boolean;
  host: string | null;
  online: boolean;
  agentName: string | null | undefined;
  ready: boolean | undefined;
  worktreePath: string | null;
  /** The thread group the conversation joins when sent. */
  groupName: string | null;
}) {
  const gt = useGT();
  const canRead = useEnvironmentScope(project?.environmentId ?? null, AuthOrchestrationReadScope);
  const canReadFiles = useEnvironmentScope(project?.environmentId ?? null, AuthFilesystemReadScope);
  const status = useEnvironmentQuery(online && canRead && !scratch ? statusAtom : null);
  const git = status.isSuccess && status.data?.isRepo ? status.data : null;
  const target = branch ?? git?.refName;
  const tree = git?.workingTree;
  const destination = newWorktree
    ? gt`New worktree`
    : worktreePath
      ? gt`Worktree`
      : gt`Main checkout`;
  const machine = host && (
    <>
      <MonitorIcon aria-hidden />
      <bdi>{host}</bdi>
      {!online && gt`Not connected`}
    </>
  );
  return (
    <div data-panorama-meta="" data-draft-facts="">
      {host && !scratch ? (
        <Popover>
          <PopoverTrigger render={<button type="button" data-draft-destination="" />}>
            {machine}
            <ChevronDownIcon aria-hidden />
          </PopoverTrigger>
          <PopoverPopup width="md" align="start">
            <PopoverTitle>{host}</PopoverTitle>
            <div data-draft-place="">
              {newWorktree ? (
                <span>{gt`Edits will go to a new worktree.`}</span>
              ) : (
                workspaceRoot && <span>{gt`Edits will go to ${{ path: workspaceRoot }}.`}</span>
              )}
              {target && (
                <span>
                  {gt`Branch`} · <bdi>{target}</bdi>
                </span>
              )}
              {agentName && (
                <span data-agent-ready={ready}>
                  {ready ? gt`${{ agent: agentName }} is ready` : agentName}
                </span>
              )}
              {projectKey && (
                <Link
                  to="/projects/$projectKey"
                  params={{ projectKey: projectKeyToPath(projectKey) }}
                  className="cq-draft-link"
                  data-action="project.overview"
                  data-focus-key="c01-overview"
                >
                  {gt`Project overview`} <ArrowUpRightIcon aria-hidden />
                </Link>
              )}
              {onDefaults && (
                <button type="button" className="cq-draft-link" onClick={onDefaults}>
                  {gt`Project defaults`}
                </button>
              )}
            </div>
          </PopoverPopup>
        </Popover>
      ) : (
        host && <span>{machine}</span>
      )}
      {groupName !== null && (
        <span>
          <ListTreeIcon aria-hidden />
          {gt`In group ${{ name: groupName }}`}
        </span>
      )}
      {!scratch && (target || newWorktree || worktreePath) && (
        <Tooltip>
          <TooltipTrigger render={<span />}>
            {newWorktree || worktreePath ? (
              <GitForkIcon aria-hidden />
            ) : (
              <GitBranchIcon aria-hidden />
            )}
            {newWorktree && destination}
            {target && <bdi>{target}</bdi>}
            {!target && !newWorktree && destination}
          </TooltipTrigger>
          <TooltipPopup>{target ? destination + " · " + target : destination}</TooltipPopup>
        </Tooltip>
      )}
      {tree &&
        !newWorktree &&
        (tree.files.length && canReadFiles ? (
          <Popover>
            <PopoverTrigger render={<button type="button" data-draft-changes="" />}>
              <FilesIcon aria-hidden />
              {gt`${plural(
                { count: tree.files.length },
                {
                  one: part`${n} changed file`,
                  other: part`${n} changed files`,
                },
              )}`}
              <span data-draft-delta="">
                <b>+{tree.insertions}</b> <em>−{tree.deletions}</em>
              </span>
            </PopoverTrigger>
            <PopoverPopup width="lg" padding="compact">
              <PopoverTitle>{gt`Local changes`}</PopoverTitle>
              <ul data-draft-files="">
                {tree.files.map((file) => (
                  <li key={file.path}>
                    <bdi>{file.path}</bdi>
                    {!file.uncounted && (
                      <span data-draft-delta="">
                        <b>+{file.insertions}</b> <em>−{file.deletions}</em>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </PopoverPopup>
          </Popover>
        ) : (
          <span>
            {git?.hasWorkingTreeChanges || tree.files.length
              ? gt`Local changes`
              : gt`No local changes`}
          </span>
        ))}
      {project && canPreview && canRead && online && threadRef && !scratch && !newWorktree && (
        <DraftSite
          project={project}
          threadRef={threadRef}
          worktreePath={worktreePath}
          onPreview={onPreview}
        />
      )}
      {(!host || scratch) && agentName && (
        <span data-agent-ready={ready}>
          {ready ? gt`${{ agent: agentName }} is ready` : agentName}
        </span>
      )}
    </div>
  );
}
