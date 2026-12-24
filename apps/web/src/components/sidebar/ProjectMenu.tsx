import { useAtomValue } from "@effect/atom-react";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  FolderIcon,
  InboxIcon,
  LayersIcon,
  PanelTopIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";

import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { projectKeyToPath } from "../../sidebarProjectGrouping";
import { serverEnvironment } from "../../state/server";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import type { BranchPullRequest } from "./BranchMenu";
import { inbox, openConversationNavigator } from "./conversationNavigatorState";
import { ProjectSymbol } from "./ProjectSymbol";

interface ProjectMenuProps {
  project: EnvironmentProject;
  name: string;
  /** The conversation's branch and pull request, offered here where the bar hides the branch. */
  branch?: string | null | undefined;
  pullRequest?: BranchPullRequest | null | undefined;
  onNewThread: () => void;
  reviewTabs?: { open: boolean; toggle: () => void; close: () => void } | undefined;
}

/** The project in the top bar: switch projects, reach its pull requests and the conversation list. */
export function ProjectMenu(props: ProjectMenuProps) {
  return (
    <Menu>
      <MenuTrigger render={<button type="button" className="cq-split-project" />}>
        <FolderIcon aria-hidden />
        <span className="truncate">{props.name}</span>
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start" className="w-64">
        <ProjectMenuItems {...props} />
      </MenuPopup>
    </Menu>
  );
}

// Mounted only while the menu is open, so thread activity never re-renders the bar.
function ProjectMenuItems(props: ProjectMenuProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { project, pullRequest } = props;
  const pullRequestsAvailable =
    useAtomValue(serverEnvironment.configValueAtom(project.environmentId)) !== null;
  const projects = pickableProjectGroups(useSidebarProjectGroups());
  const current = projects.find((group) =>
    group.memberProjectRefs.some(
      (ref) => ref.environmentId === project.environmentId && ref.projectId === project.id,
    ),
  );
  return (
    <>
      {pullRequest ? (
        <>
          <MenuItem onClick={pullRequest.open}>
            <PullRequestGlyph.pullRequest aria-hidden />
            <span className="grid min-w-0">
              <span className="truncate">
                {gt`Review pull request #${{ number: pullRequest.number }}`}
              </span>
              {props.branch ? (
                <span className="truncate font-mono text-muted-foreground text-xs">
                  {props.branch}
                </span>
              ) : null}
            </span>
          </MenuItem>
          <MenuSeparator />
        </>
      ) : null}
      {projects.length > 0 ? (
        <>
          <MenuRadioGroup value={current?.projectKey ?? null} aria-label={gt`Projects`}>
            {projects.map((group) => (
              <MenuRadioItem
                key={group.projectKey}
                value={group.projectKey}
                closeOnClick
                onClick={() =>
                  void navigate({
                    to: "/projects/$projectKey",
                    params: { projectKey: projectKeyToPath(group.projectKey) },
                  })
                }
              >
                <span className="flex min-w-0 items-center gap-2">
                  <ProjectSymbol project={group} size={16} />
                  <span className="min-w-0 flex-1 truncate">{group.displayName}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
        </>
      ) : null}
      <MenuItem onClick={openConversationNavigator}>
        <LayersIcon aria-hidden />
        {gt`Conversations`}
      </MenuItem>
      <MenuItem onClick={() => inbox.open(null)}>
        <InboxIcon aria-hidden />
        {gt`Inbox`}
      </MenuItem>
      {pullRequestsAvailable ? (
        <MenuItem
          onClick={() =>
            void navigate({
              to: "/pull-requests",
              search: {
                ...readPullRequestListPreferences(),
                projectId: project.id,
                environmentId: project.environmentId,
              },
            })
          }
        >
          <PullRequestGlyph.pullRequest aria-hidden />
          {gt`Pull requests`}
        </MenuItem>
      ) : null}
      <MenuSeparator />
      <MenuItem onClick={props.onNewThread}>
        <SquarePenIcon aria-hidden />
        <span className="truncate">{gt`New thread in ${{ project: props.name }}`}</span>
      </MenuItem>
      {props.reviewTabs ? (
        <>
          <MenuSeparator />
          <MenuItem onClick={props.reviewTabs.toggle}>
            <PanelTopIcon aria-hidden />
            {props.reviewTabs.open ? gt`Hide panel tabs` : gt`Show panel tabs`}
          </MenuItem>
          <MenuItem onClick={props.reviewTabs.close}>
            <XIcon aria-hidden />
            {gt`Close panel`}
          </MenuItem>
        </>
      ) : null}
    </>
  );
}
