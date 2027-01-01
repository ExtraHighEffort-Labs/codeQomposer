import type { StudioPost } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, GitCommitHorizontalIcon, ReceiptTextIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { useFeatures } from "~/state/features";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { StudioReferences, type StudioSource } from "./StudioReferences";

/** Matches the fold's height in StudioTimeline.css. */
const FOLDED_REM = 7.5;
/** Unfolding must show more than the line its button takes. */
const WORTH_FOLDING_REM = FOLDED_REM + 2.5;

/** One role's message to another: who handed off to whom, and the notes that went along. */
export function StudioHandoffCard({
  post,
  source,
  avatar,
  sender,
  target,
  time,
  children,
}: {
  readonly post: StudioPost;
  readonly source: StudioSource;
  readonly avatar: ReactNode;
  readonly sender: ReactNode;
  readonly target: ReactNode;
  readonly time: ReactNode;
  /** The notes as Markdown. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const titleId = useId();
  const [open, setOpen] = useState(true);
  return (
    <article
      data-studio-handoff={post.autoApproved ? "auto" : "approved"}
      aria-labelledby={titleId}
      className="min-w-0 rounded-lg border bg-card text-card-foreground"
    >
      <header className="flex min-w-0 items-start gap-2.5 px-3 pt-2.5 text-sm">
        {avatar}
        <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          <h3
            id={titleId}
            className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 font-medium"
          >
            {sender}
            <span className="inline-flex items-center gap-1 font-normal text-muted-foreground">
              <span aria-hidden className="rtl:-scale-x-100">
                →
              </span>
              {gt({
                context: "between the role that sent work and the role that got it",
              })`handed off to`}
            </span>
            {target}
          </h3>
          {time}
          {post.autoApproved && (
            <Badge variant="chip" size="sm">
              {gt`Sent automatically`}
            </Badge>
          )}
        </div>
      </header>
      <details
        data-studio-handoff-notes=""
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary data-studio-toggle="" aria-describedby={titleId}>
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
          {gt`Handoff notes`}
        </summary>
        <div data-studio-message-body="" className="flex min-w-0 flex-col gap-2 px-3 pb-3">
          <FoldedNotes describedBy={titleId}>{children}</FoldedNotes>
          <StudioReferences source={source} noteIds={post.noteIds} />
          <HandoffProof post={post} source={source} />
        </div>
      </details>
    </article>
  );
}

function FoldedNotes({
  describedBy,
  children,
}: {
  readonly describedBy: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const id = useId();
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const folded = long && !expanded;
  const watch = (content: HTMLElement | null) => {
    if (!content) return;
    return observeResize(content, () => {
      const height = content.offsetHeight;
      // Closed notes have no height to judge.
      if (height === 0) return;
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setLong(height > WORTH_FOLDING_REM * rem);
    });
  };
  return (
    <div className="min-w-0">
      <div
        id={id}
        data-studio-fold={folded ? "folded" : "open"}
        // Tab and find in page scroll a clipped box to what they reach, so it opens instead.
        onScroll={(event) => {
          if (!folded || event.currentTarget.scrollTop === 0) return;
          event.currentTarget.scrollTop = 0;
          setExpanded(true);
        }}
      >
        <div ref={watch}>{children}</div>
      </div>
      {long && (
        <div className="mt-1 -ms-2">
          <Button
            data-studio-toggle=""
            size="xs"
            variant="ghost-muted"
            aria-expanded={expanded}
            aria-controls={id}
            aria-describedby={describedBy}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? gt`Show less` : gt`Show more`}
          </Button>
        </div>
      )}
    </div>
  );
}

/** What the work was handed off with. It opens in the sender's chat, when the room shares that. */
function HandoffProof({
  post: { commitSha, receiptId, receiptLeadId, sourceThreadId },
  source: { environmentId, onOpenThread },
}: {
  readonly post: StudioPost;
  readonly source: StudioSource;
}) {
  const gt = useGT();
  const { swarm } = useFeatures(environmentId);
  if (receiptId) {
    const lead = receiptLeadId ?? sourceThreadId;
    return (
      <div className="flex min-w-0">
        <Badge
          variant="chip-line"
          size="chip"
          {...(swarm &&
            lead !== undefined && {
              render: (
                <button
                  type="button"
                  aria-label={gt`Open verified Swarm task ${{ task: receiptId }}`}
                  onClick={() => onOpenThread(lead, "swarm")}
                />
              ),
            })}
        >
          <ReceiptTextIcon aria-hidden />
          <code dir="ltr">{receiptId}</code>
        </Badge>
      </div>
    );
  }
  if (!commitSha) return null;
  const commit = commitSha.slice(0, 10);
  return (
    <div className="flex min-w-0">
      <Badge
        variant="chip-line"
        size="chip"
        {...(sourceThreadId !== undefined && {
          render: (
            <button
              type="button"
              aria-label={gt`Open changes for commit ${{ commit }}`}
              onClick={() => onOpenThread(sourceThreadId, "diff")}
            />
          ),
        })}
      >
        <GitCommitHorizontalIcon aria-hidden />
        <code dir="ltr">{commit}</code>
      </Badge>
    </div>
  );
}
