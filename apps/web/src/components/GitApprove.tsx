import {
  sourceControlClients,
  UNKNOWN_SOURCE_CONTROL_CLIENT,
} from "@t3tools/client-runtime/source-control-clients";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  CloudUploadIcon,
  FileDiffIcon,
  GitBranchPlusIcon,
  GitCommitIcon,
} from "lucide-react";
import { createContext, type ReactElement, type Ref, use, useState } from "react";

import type { ApproveActions, ApproveOption, ApproveStep } from "./gitApprove.logic";
import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";
import { openOnHostLabel } from "./pullRequest/pullRequestLinkContextMenu";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { PortalContainerContext, usePortalContainer } from "./ui/portal-container";
import { Spinner } from "./ui/spinner";
import { toastManager } from "./ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

interface GitApprove extends ApproveActions {
  /** What Git is doing in this folder right now. */
  readonly progress: string | null;
  readonly run: (step: ApproveStep) => void;
}

export const GitApproveContext = createContext<GitApprove | null>(null);

export function useCanApprove() {
  return use(GitApproveContext) !== null;
}

/** What approving would do, while there is something to approve or it is under way. */
export function useApproveSummary() {
  const approve = use(GitApproveContext);
  return approve && (approve.main.step !== null || approve.progress !== null)
    ? approve.main.hint
    : null;
}

function OptionIcon({ option }: { readonly option: ApproveOption }) {
  const { step } = option;
  if (step?.kind === "view" && step.target === "browser") return <ArrowUpRightIcon aria-hidden />;
  if (step?.kind === "commit" && step.action === "commit") return <GitCommitIcon aria-hidden />;
  if (
    step?.kind === "publish" ||
    (step?.kind === "run" && step.action === "push") ||
    (step?.kind === "commit" && step.action === "commit_push")
  ) {
    return <CloudUploadIcon aria-hidden />;
  }
  return <PullRequestGlyph.pullRequest aria-hidden="true" />;
}

/**
 * The one way on from a finished change: what it says and does follows the branch it is on. The
 * menu beside it holds the other ways, and only shows when there are any.
 */
export function ApproveButton({
  render,
  moreRender,
  onStart,
  onReview = null,
  showReason = false,
}: {
  readonly render?: ReactElement;
  readonly moreRender?: ReactElement;
  /** Closes whatever would cover the dialogs. */
  readonly onStart?: () => void;
  /** Offers to look at the changes instead, where they are not on screen already. */
  readonly onReview?: (() => void) | null;
  /** Prints why it is unavailable, where there is room for the words. */
  readonly showReason?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const approve = use(GitApproveContext);
  const outerContainer = usePortalContainer();
  // A modal dialog makes the page behind it inert, popups portaled there included.
  const [dialog, setDialog] = useState<HTMLElement | undefined>();
  const attach: Ref<HTMLSpanElement> = (node) => {
    if (node) setDialog(node.closest<HTMLElement>("dialog") ?? undefined);
  };
  if (approve === null) return null;
  const { main, newBranch, view, progress, run } = approve;
  const start = (option: ApproveOption) => {
    if (option.step === null) {
      toastManager.add({ type: "info", title: option.label, description: option.hint });
      return;
    }
    onStart?.();
    run(option.step);
  };
  const others = [newBranch, view].filter((option) => option !== null);
  const pr = main.step?.kind === "view" ? main.step : view?.step;
  if (pr?.kind === "view") {
    const label = openOnHostLabel(
      sourceControlClients.findByChangeRequestUrl(pr.url) ?? UNKNOWN_SOURCE_CONTROL_CLIENT,
      messages,
    );
    others.push({ label, hint: label, step: { ...pr, target: "browser" } });
  }
  const unavailable = main.step === null;
  return (
    <PortalContainerContext value={dialog ?? outerContainer}>
      <span ref={attach} className="inline-flex min-w-0 max-w-full items-center gap-1">
        <Tooltip>
          <TooltipTrigger
            render={render ?? <Button size="xs" />}
            aria-label={progress ?? main.label}
            aria-disabled={unavailable || undefined}
            aria-description={main.hint}
            aria-busy={progress !== null || undefined}
            onClick={(event) => {
              // The second half of a double click on what this button replaced.
              if (event.detail > 1) return;
              start(main);
            }}
          >
            {progress === null ? <OptionIcon option={main} /> : <Spinner size="sm" aria-hidden />}
            <span className="truncate">{progress ?? main.label}</span>
          </TooltipTrigger>
          <TooltipPopup>{main.hint}</TooltipPopup>
        </Tooltip>
        {others.length > 0 || onReview ? (
          <Menu>
            <MenuTrigger
              render={moreRender ?? <Button size="icon-xs" variant="outline" />}
              aria-label={gt`More ways to finish`}
            >
              <ChevronDownIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              {others.map((option) => (
                <MenuItem
                  key={option.label}
                  disabled={option.step === null}
                  onClick={() => start(option)}
                >
                  {option === newBranch ? (
                    <GitBranchPlusIcon aria-hidden />
                  ) : (
                    <OptionIcon option={option} />
                  )}
                  <MenuItemLabel>{option.label}</MenuItemLabel>
                </MenuItem>
              ))}
              {others.length > 0 && onReview ? <MenuSeparator /> : null}
              {onReview ? (
                <MenuItem
                  onClick={() => {
                    onStart?.();
                    onReview();
                  }}
                >
                  <FileDiffIcon aria-hidden />
                  <MenuItemLabel>{gt`Review the changes first`}</MenuItemLabel>
                </MenuItem>
              ) : null}
              {newBranch?.step === null ? (
                <p className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">
                  {newBranch.hint}
                </p>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null}
        {showReason && unavailable && progress === null ? (
          <span className="min-w-0 text-xs text-muted-foreground">{main.hint}</span>
        ) : null}
      </span>
    </PortalContainerContext>
  );
}
