import { useAtomCommand } from "~/state/use-atom-command";
import type { EnvironmentId, PullRequestRef, PullRequestReviewVerdict } from "@t3tools/contracts";
import { CheckIcon, MessageSquareIcon, XCircleIcon } from "lucide-react";
import { msg, useGT, useMessages, plural, part, type Msg, getMessages } from "gt-react";
import { useEffect, useState, type ReactNode, type RefObject } from "react";

import {
  TextFieldDictationCover,
  TextFieldSpeechControls,
  useTextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";

import { isCommentSubmitShortcut } from "../diffs/commentSubmitShortcut";
import { getReviewPositionAnchor } from "./pullRequestDiff.logic";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { readableFailure } from "./pullRequestDetail.logic";
import {
  pullRequestReviewKey,
  usePendingReviewComments,
  usePullRequestReviewStore,
} from "./pullRequestReviewStore";
import {
  PullRequestMarkdownTextarea,
  type PullRequestCompletionScope,
} from "./PullRequestMarkdownTextarea";

import { ApprovalNote } from "./pullRequestPresentation";

const VERDICTS: ReadonlyArray<{
  readonly value: PullRequestReviewVerdict;
  readonly label: string | Msg;
  readonly sent: () => string | Msg;
  readonly icon: ReactNode;
}> = [
  {
    value: "comment",
    label: msg({ context: "review verdict" })`Comment`,
    sent: () => msg("Review submitted"),
    icon: <MessageSquareIcon className="size-3" />,
  },
  {
    value: "approve",
    label: msg({ context: "review verdict" })`Approve`,
    sent: () => msg("Review submitted"),
    icon: <CheckIcon className="size-3" />,
  },
  {
    value: "request-changes",
    label: msg("Request changes"),
    sent: () => msg("Changes requested"),
    icon: <XCircleIcon className="size-3" />,
  },
];

export function PullRequestReviewForm({
  environmentId,
  active,
  reference,
  headSha,
  completionScope,
  verdicts,
  approvalAdvisory,
  requestChangesSummaryRequired,
  textareaRef,
  pending,
  onPendingChange,
  onSubmitted,
  onRefused,
}: {
  environmentId: EnvironmentId;
  /** False while the form stays mounted but hidden; dictation is cancelled then. */
  active: boolean;
  reference: PullRequestRef;
  /** The head on screen, which the review is pinned to. */
  headSha: string | undefined;
  completionScope: PullRequestCompletionScope | null;
  verdicts: ReadonlyArray<PullRequestReviewVerdict>;
  approvalAdvisory: boolean;
  requestChangesSummaryRequired: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  pending: boolean;
  onPendingChange: (pending: boolean) => void;
  onSubmitted: () => void;
  onRefused: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [requestedVerdict, setRequestedVerdict] = useState<PullRequestReviewVerdict>("comment");
  const reviewKey = pullRequestReviewKey(reference, environmentId);
  const comments = usePendingReviewComments(reviewKey);
  const body = usePullRequestReviewStore((store) => store.summaries[reviewKey] ?? "");
  const summaryHead = usePullRequestReviewStore((store) => store.summaryHeads[reviewKey]);
  const stale =
    (body.trim().length > 0 && summaryHead !== headSha) ||
    comments.some((comment) => comment.headSha !== headSha);
  const removeComments = usePullRequestReviewStore((store) => store.removeComments);
  const setSummary = usePullRequestReviewStore((store) => store.setSummary);
  const speech = useTextFieldSpeech({
    environmentId,
    projectId: reference.projectId,
    ownerKey: JSON.stringify(["pr-review", environmentId, reviewKey]),
    text: body,
    textareaRef,
    onTextChange: (text) => setSummary(reviewKey, text, headSha),
    disabled: !active || pending,
  });
  const { cancel } = speech;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discards a recording when the hidden form can no longer be submitted
  useEffect(() => {
    if (!active) cancel();
  }, [active, cancel]);
  const clearSummary = usePullRequestReviewStore((store) => store.clearSummary);
  const submitReview = useAtomCommand(pullRequestEnvironment.submitReview, {
    reportFailure: false,
  });

  const offered = VERDICTS.filter((verdict) => verdicts.includes(verdict.value));
  const selectedVerdict =
    offered.find((verdict) => verdict.value === requestedVerdict) ?? offered[0];

  const submit = async (verdict: (typeof VERDICTS)[number], text: string) => {
    const store = usePullRequestReviewStore.getState();
    const submittedComments = store.drafts[reviewKey] ?? [];
    if (
      pending ||
      !headSha ||
      (store.summaries[reviewKey]?.trim() && store.summaryHeads[reviewKey] !== headSha) ||
      submittedComments.some((comment) => comment.headSha !== headSha) ||
      !canSubmit(verdict.value, text, submittedComments.length)
    )
      return;
    const submittedBody = text;
    onPendingChange(true);
    const result = await submitReview({
      environmentId,
      input: {
        ...reference,
        expectedHeadSha: headSha,
        verdict: verdict.value,
        body: submittedBody,
        comments: submittedComments.map(({ id: _id, headSha: _head, ...comment }) => comment),
      },
    });
    onPendingChange(false);
    const messages = await getMessages();
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: messages(msg("The review could not be submitted")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          messages(msg("Your draft is saved. Check the pull request before submitting again.")),
        ),
      });
      onRefused();
      return;
    }
    // Preserve comments and summary edits made during submission.
    removeComments(
      reviewKey,
      submittedComments.map((comment) => comment.id),
    );
    clearSummary(reviewKey, submittedBody, headSha);
    toastManager.add({ type: "success", title: messages(verdict.sent()) });
    onSubmitted();
  };

  // Forgejo requires a summary when requesting changes, even with inline comments.
  const canSubmit = (verdict: PullRequestReviewVerdict, summary: string, commentCount: number) =>
    verdict === "request-changes" && requestChangesSummaryRequired
      ? summary.trim().length > 0
      : verdict === "approve" || summary.trim().length > 0 || commentCount > 0;
  const placeholder =
    selectedVerdict === undefined || canSubmit(selectedVerdict.value, "", comments.length)
      ? gt`Summarize your review (optional)`
      : selectedVerdict.value === "request-changes" && requestChangesSummaryRequired
        ? gt`Summarize your review (required to request changes)`
        : gt`Summarize your review or add line comments`;

  return (
    <>
      <fieldset className="cq-pr-verdicts" disabled={pending}>
        <legend className="sr-only">{gt`Review verdict`}</legend>
        {offered.map((verdict) => (
          <label key={verdict.value} data-verdict={verdict.value}>
            <input
              type="radio"
              className="sr-only"
              name={reviewKey}
              checked={selectedVerdict?.value === verdict.value}
              onChange={() => setRequestedVerdict(verdict.value)}
            />
            {verdict.icon}
            <strong>{resolve(verdict.label)}</strong>
            <small>
              {verdict.value === "approve"
                ? gt`Ready to merge`
                : verdict.value === "comment"
                  ? gt`Share feedback`
                  : gt`Needs another pass`}
            </small>
          </label>
        ))}
      </fieldset>
      {stale || !headSha ? (
        <p role="alert">
          {stale
            ? gt`This draft belongs to an earlier commit. Review the new changes, then clear and replace the outdated summary or line comments.`
            : gt`Refresh to load the commit before submitting a review.`}
        </p>
      ) : null}
      {comments.length ? (
        <details className="cq-pr-drafts">
          <summary>
            {gt`${plural(
              { count: comments.length },
              {
                one: part`${{ count: comments.length }} pending comment`,
                other: part`${{ count: comments.length }} pending comments`,
              },
            )}`}
          </summary>
          <ul>
            {comments.map((comment) => (
              <li key={comment.id}>
                <code>
                  {comment.path}:{getReviewPositionAnchor(comment.position).line}
                </code>
                <p>{comment.body}</p>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <div className="cq-pr-summary-label">{gt`Review summary`}</div>
      <TextFieldDictationCover speech={speech}>
        <PullRequestMarkdownTextarea
          ref={textareaRef}
          completionScope={completionScope}
          rows={5}
          readOnly={speech.freezesEditor}
          value={body}
          placeholder={placeholder}
          aria-label={gt`Review summary`}
          onValueChange={(next) => setSummary(reviewKey, next, headSha)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) return;
            if (
              selectedVerdict !== undefined &&
              isCommentSubmitShortcut(event, body, pending || speech.preparing, true)
            ) {
              event.preventDefault();
              event.stopPropagation();
              speech.submitAfterDictation((text) => void submit(selectedVerdict, text));
            }
          }}
        />
      </TextFieldDictationCover>
      {approvalAdvisory && selectedVerdict?.value === "approve" ? (
        <p className="mt-2 text-muted-foreground text-xs">
          <ApprovalNote />
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <TextFieldSpeechControls speech={speech} disabled={pending} />
        <Button
          size="default"
          disabled={
            speech.preparing ||
            !headSha ||
            stale ||
            pending ||
            selectedVerdict === undefined ||
            (!canSubmit(selectedVerdict.value, body, comments.length) && !speech.blocksSubmission)
          }
          onClick={() => {
            if (selectedVerdict !== undefined)
              speech.submitAfterDictation((text) => void submit(selectedVerdict, text));
          }}
        >
          {pending ? gt`Submitting...` : gt`Submit review`}
        </Button>
      </div>
    </>
  );
}
