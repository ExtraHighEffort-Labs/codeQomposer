import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId, PullRequestDetailView, PullRequestRef } from "@t3tools/contracts";
import { SquarePenIcon, Trash2Icon, XIcon } from "lucide-react";
import { T, useGT, plural, part, select } from "gt-react";
import { useRef, useState } from "react";

import { Button } from "../ui/button";
import { Dialog } from "@base-ui/react/dialog";
import { OpenPopupRegistration, PopupActionsProvider } from "../ui/open-popups";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { PullRequestCommentForm } from "./PullRequestCommentForm";
import { PullRequestReviewForm } from "./PullRequestReviewForm";
import {
  pullRequestReviewKey,
  usePendingReviewComments,
  usePullRequestReviewStore,
} from "./pullRequestReviewStore";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";

import { changeRequestTermKind } from "./changeRequestTerm";

export function PullRequestComposer({
  environmentId,
  reference,
  detail,
  shownHeadSha,
  actionPending,
  onCommentAction,
  onCommented,
  onReviewSubmitted,
  openReviewRequest,
  onReviewFiles,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  /** The head the reader was shown, which a background refresh of `detail` can run ahead of. */
  shownHeadSha: string | undefined;
  actionPending: boolean;
  onCommentAction: (
    body: string,
    action: "close" | "reopen",
  ) => Promise<{ readonly commentPosted: boolean }>;
  onCommented: () => void;
  onReviewSubmitted: () => void;
  onReviewFiles?: () => void;
  openReviewRequest?: number | undefined;
}) {
  const gt = useGT();
  const term = changeRequestTermKind(sourceControlClients.get(detail.provider).changeRequest);
  const [open, setOpen] = useState(false);
  // This dialog drives its own open state, so it closes itself for a command dialog opened over it.
  const [popupActions] = useState(() => ({ current: { close: () => setOpen(false) } }));
  const [reviewPending, setReviewPending] = useState(false);
  const [requestedMode, setRequestedMode] = useState<"comment" | "review">("review");
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const reviewRef = useRef<HTMLTextAreaElement>(null);
  const reviewKey = pullRequestReviewKey(reference, environmentId);
  const pendingComments = usePendingReviewComments(reviewKey);
  const clearComments = usePullRequestReviewStore((store) => store.clear);
  // Unsent summaries outlive the popover; select a boolean to avoid per-keystroke renders.
  const summaryStarted = usePullRequestReviewStore(
    (store) => (store.summaries[reviewKey] ?? "").trim().length > 0,
  );
  const reviewStarted = pendingComments.length > 0 || summaryStarted;
  const [answeredOpenRequest, setAnsweredOpenRequest] = useState(openReviewRequest);
  if (openReviewRequest !== answeredOpenRequest) {
    setAnsweredOpenRequest(openReviewRequest);
    setRequestedMode("review");
    setOpen(true);
  }

  const canComment = detail.capabilities.comment && detail.viewerPermissions.comment;
  const verdicts = detail.capabilities.review.verdicts.filter((verdict) =>
    detail.viewerPermissions.verdicts.includes(verdict),
  );
  if (!canComment && verdicts.length === 0) return null;

  const mode = canComment ? (verdicts.length === 0 ? "comment" : requestedMode) : "review";

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setRequestedMode(verdicts.length > 0 ? "review" : "comment");
        setOpen(next);
      }}
    >
      {open ? (
        <PopupActionsProvider value={popupActions}>
          <OpenPopupRegistration />
        </PopupActionsProvider>
      ) : null}
      <Dialog.Trigger
        render={<button className="cq-pr-review" type="button" />}
        aria-label={
          pendingComments.length > 0
            ? gt`${plural(
                { count: pendingComments.length },
                {
                  one: part`Review ${select(
                    { term },
                    {
                      mr: "merge request",
                      cr: "change request",
                      other: "pull request",
                    },
                  )}, ${{ count: pendingComments.length }} comment pending`,
                  other: part`Review ${select(
                    { term },
                    {
                      mr: "merge request",
                      cr: "change request",
                      other: "pull request",
                    },
                  )}, ${{ count: pendingComments.length }} comments pending`,
                },
              )}`
            : reviewStarted || verdicts.length > 0
              ? gt`Review ${select(
                  { term },
                  {
                    mr: "merge request",
                    cr: "change request",
                    other: "pull request",
                  },
                )}`
              : gt`Comment on ${select(
                  { term },
                  {
                    mr: "merge request",
                    cr: "change request",
                    other: "pull request",
                  },
                )}`
        }
      >
        <SquarePenIcon aria-hidden className="size-4" />
        <span>
          {verdicts.length ? gt`Review changes` : gt({ context: "noun, composer mode" })`Comment`}
        </span>
        {pendingComments.length > 0 ? (
          <span
            aria-hidden
            className="absolute -top-1 -right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-info px-1 text-3xs font-semibold tabular-nums text-white"
          >
            {pendingComments.length}
          </span>
        ) : null}
      </Dialog.Trigger>
      <Dialog.Portal keepMounted>
        <Dialog.Backdrop className="cq-pr-backdrop" />
        <Dialog.Viewport className="cq-pr-modal">
          <Dialog.Popup
            className="cq-pr-root cq-pr-compose"
            initialFocus={mode === "review" ? reviewRef : commentRef}
            aria-label={gt`${select(
              { term },
              {
                mr: "Merge request",
                cr: "Change request",
                other: "Pull request",
              },
            )} composer`}
          >
            <header>
              <div>
                <Dialog.Title>
                  {mode === "review"
                    ? gt`Submit review`
                    : gt({ context: "noun, composer mode" })`Comment`}
                </Dialog.Title>
                <Dialog.Description>
                  {detail.repository} #{detail.number}
                </Dialog.Description>
              </div>
              <Dialog.Close
                render={<Button size="icon-xs" variant="ghost" />}
                aria-label={gt`Close composer`}
              >
                <XIcon className="size-3.5" />
              </Dialog.Close>
            </header>
            <div className="cq-pr-form">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                {canComment && verdicts.length > 0 ? (
                  <ToggleGroup
                    aria-label={gt`Composer mode`}
                    variant="segmented"
                    value={[mode]}
                    onValueChange={(next) => {
                      const value = next[0];
                      if (value === "comment" || value === "review") setRequestedMode(value);
                    }}
                  >
                    <Toggle value="comment">
                      <T context="noun, composer mode">Comment</T>
                    </Toggle>
                    <Toggle value="review">
                      {pendingComments.length > 0
                        ? gt`Review (${{ count: pendingComments.length }})`
                        : gt({ context: "noun, composer mode" })`Review`}
                    </Toggle>
                  </ToggleGroup>
                ) : null}
                <div className="flex items-center gap-1">
                  {mode === "review" && pendingComments.length > 0 ? (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Discard pending line comments`}
                      title={gt`Discard pending line comments`}
                      disabled={reviewPending}
                      onClick={() => clearComments(reviewKey)}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  ) : null}
                  {onReviewFiles && detail.capabilities.diff ? (
                    <button
                      className="cq-pr-open-code"
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onReviewFiles();
                      }}
                    >
                      {gt`Review files`} →
                    </button>
                  ) : null}
                </div>
              </div>
              {/* Keep forms mounted to preserve drafts and submit guards across dismissal. */}
              {verdicts.length > 0 ? (
                <div hidden={mode !== "review"}>
                  <PullRequestReviewForm
                    key={shownHeadSha}
                    active={open && mode === "review"}
                    environmentId={environmentId}
                    reference={reference}
                    headSha={shownHeadSha}
                    onRefused={onReviewSubmitted}
                    completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
                    verdicts={verdicts}
                    approvalAdvisory={detail.viewerPermissions.approvalAdvisory === true}
                    requestChangesSummaryRequired={sourceControlClients
                      .get(detail.provider)
                      .reviewSummaryRequired("request-changes")}
                    textareaRef={reviewRef}
                    pending={reviewPending}
                    onPendingChange={setReviewPending}
                    onSubmitted={() => {
                      setOpen(false);
                      onReviewSubmitted();
                    }}
                  />
                </div>
              ) : null}
              {canComment ? (
                <div hidden={mode !== "comment"}>
                  <PullRequestCommentForm
                    active={open && mode === "comment"}
                    environmentId={environmentId}
                    reference={reference}
                    detail={detail}
                    actionPending={actionPending}
                    textareaRef={commentRef}
                    onCommentAction={onCommentAction}
                    onCommented={onCommented}
                    onClose={() => setOpen(false)}
                  />
                </div>
              ) : null}
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
