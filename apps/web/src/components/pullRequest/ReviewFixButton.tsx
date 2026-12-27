import type { PullRequestReviewThread, PullRequestThreadComment } from "@t3tools/contracts";
import { T } from "gt-react";
import { HammerIcon } from "lucide-react";
import { createContext, use } from "react";

import { Button } from "../ui/button";
import { visibleBody } from "./pullRequestDetail.logic";

export type ReviewFixAction = (
  comment: PullRequestThreadComment & { readonly path?: string | null },
  thread?: PullRequestReviewThread,
) => void;

export const ReviewFixContext = createContext<{
  readonly fix: ReviewFixAction;
  readonly pending: boolean;
} | null>(null);

export function ReviewFixButton({
  comment,
  thread,
  disabled,
}: {
  comment: PullRequestThreadComment | undefined;
  thread?: PullRequestReviewThread | undefined;
  disabled?: boolean;
}) {
  const action = use(ReviewFixContext);
  if (!action || !comment || visibleBody(comment.body) === null) return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={disabled || action.pending}
      onClick={() => action.fix(comment, thread)}
    >
      <HammerIcon aria-hidden className="size-3" />
      <T>Fix with agent</T>
    </Button>
  );
}
