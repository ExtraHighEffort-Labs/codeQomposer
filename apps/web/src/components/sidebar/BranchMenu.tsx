import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, useGT, useMessages } from "gt-react";
import {
  CopyIcon,
  FolderGit2Icon,
  FolderIcon,
  GitBranchIcon,
  GitCompareArrowsIcon,
  SquareTerminalIcon,
} from "lucide-react";

import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import type { ThreadCheckout } from "../chat/threadCheckout";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** The conversation's own pull request, resolved by the caller from its linked or branch request. */
export interface BranchPullRequest {
  readonly number: number;
  readonly open: () => void;
}

/**
 * The branch and folder the agent works in, and what to do with them. The caller passes only the actions this
 * connection and environment allow; a missing one is left out of the menu.
 */
export function BranchMenu(props: {
  checkout: ThreadCheckout;
  /** Opens thread details, which hold the branch and worktree pickers. */
  onDetails?: (() => void) | undefined;
  pullRequest?: BranchPullRequest | null | undefined;
  onPullRequests?: (() => void) | undefined;
  onInspectChanges?: (() => void) | undefined;
  onOpenTerminal?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { checkout, pullRequest } = props;
  const { state, branch, worktree, path } = checkout;
  const copyBranchName = (name: string) => {
    void writeTextToClipboard(name, {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    }).then(
      (copied) => {
        if (copied) toastManager.add({ type: "success", title: gt`Branch name copied` });
      },
      (error: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Failed to copy branch name`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        });
      },
    );
  };
  const copyPath = (folder: string) => {
    void writeTextToClipboard(formatFilePathForClipboard(folder), {
      target: "workspace path",
      unavailableMessage: msg("Clipboard API is unavailable while copying workspace path."),
      failureMessage: msg("Failed to copy workspace path to the clipboard."),
    }).then(undefined, (error: unknown) => {
      toastManager.add({
        type: "error",
        title: gt`Failed to copy path`,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      });
    });
  };
  const text =
    state === "preparing"
      ? gt`New worktree`
      : state === "no-git"
        ? gt`No Git`
        : (branch ?? gt`Detached HEAD`);
  const place =
    state === "preparing" || state === "no-git"
      ? null
      : state === "missing"
        ? gt`Worktree removed`
        : worktree
          ? gt`Worktree`
          : gt`Main checkout`;
  const explanation =
    state === "preparing"
      ? gt`The agent gets its own worktree for this conversation. Its folder is not ready yet.`
      : state === "missing"
        ? gt`This conversation's worktree folder is gone.`
        : state === "no-git"
          ? gt`The agent works in the project folder, which has no Git repository.`
          : state === "detached"
            ? worktree
              ? gt`The agent works in a separate worktree that is not on a branch.`
              : gt`The agent works in the project folder, which is not on a branch.`
            : worktree
              ? gt`The agent works on ${{ branch: text }} in a separate worktree.`
              : gt`The agent works on ${{ branch: text }} in the project folder.`;
  const Icon = state === "no-git" ? FolderIcon : worktree ? FolderGit2Icon : GitBranchIcon;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  className="mh-context-item mh-context-branch cursor-pointer hover:bg-accent data-popup-open:bg-accent"
                  aria-label={
                    state !== "branch"
                      ? [text, place].filter(Boolean).join(", ")
                      : worktree
                        ? gt`Branch ${{ branch: text }} in its own worktree`
                        : gt`Branch ${{ branch: text }} in the main checkout`
                  }
                />
              }
            />
          }
        >
          <Icon aria-hidden="true" />
          <MiddleTruncate value={text} showTitle={false} variant="cap-aligned" />
          {place && (
            <span className="mh-context-tag" data-worktree={worktree || undefined}>
              {place}
            </span>
          )}
        </TooltipTrigger>
        <TooltipPopup side="bottom">
          {explanation}
          {path && <span className="block break-all font-mono">{path}</span>}
        </TooltipPopup>
      </Tooltip>
      <MenuPopup align="start">
        {path && (
          <>
            <MenuGroup>
              <MenuGroupLabel>
                <span className="block max-w-72 break-all font-mono">{path}</span>
              </MenuGroupLabel>
            </MenuGroup>
            <MenuSeparator />
          </>
        )}
        {props.onDetails && (
          <MenuItem onClick={props.onDetails}>
            <Icon aria-hidden />
            {gt`Branch and worktree details`}
          </MenuItem>
        )}
        {branch && (
          <MenuItem onClick={() => copyBranchName(branch)}>
            <CopyIcon aria-hidden />
            {gt`Copy branch name`}
          </MenuItem>
        )}
        {path && (
          <MenuItem onClick={() => copyPath(path)}>
            <CopyIcon aria-hidden />
            {gt`Copy full path`}
          </MenuItem>
        )}
        {props.onInspectChanges && (
          <MenuItem onClick={props.onInspectChanges}>
            <GitCompareArrowsIcon aria-hidden />
            {gt`Inspect changes`}
          </MenuItem>
        )}
        {pullRequest ? (
          <MenuItem onClick={pullRequest.open}>
            <PullRequestGlyph.pullRequest aria-hidden />
            {gt`Review pull request #${{ number: pullRequest.number }}`}
          </MenuItem>
        ) : props.onPullRequests ? (
          <MenuItem onClick={props.onPullRequests}>
            <PullRequestGlyph.pullRequest aria-hidden />
            {gt`Pull requests`}
          </MenuItem>
        ) : null}
        {props.onOpenTerminal && (
          <MenuItem onClick={props.onOpenTerminal}>
            <SquareTerminalIcon aria-hidden />
            {gt`Open terminal here`}
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}
