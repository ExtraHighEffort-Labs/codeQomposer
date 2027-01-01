import {
  type CompletedPage,
  type FinishedWork,
  finishedWork,
} from "@t3tools/client-runtime/state/completion-review";
import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { createContext, type ReactNode, use } from "react";

import { useFeatures } from "~/state/features";
import { DesignTimelineContext } from "../design/designStudio";
import { PreviewTimelineContext } from "../preview/PreviewVersions";
import { useTickets } from "../tickets/useTickets";
import { CompletionActions } from "./CompletionActions";

interface Completion {
  readonly work: FinishedWork;
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  /** Null where this person can't write to the chat. */
  readonly requestChanges: ((text: string) => void) | null;
  readonly review: (() => void) | null;
}

/** The chat's newest finished work. Null while it runs, and where there is none. */
export const CompletionContext = createContext<Completion | null>(null);

/** Finds the chat's finished work once, for its timeline and its Preview. */
export function CompletionProvider({
  threadRef,
  projectId,
  runs,
  checkpoints,
  working,
  onRequestChanges,
  onReview,
  children,
}: Pick<Parameters<typeof finishedWork>[0], "runs" | "checkpoints"> & {
  readonly threadRef: ScopedThreadRef | null;
  readonly projectId: ProjectId | null;
  readonly working: boolean;
  /** Puts text in the chat's composer and brings it into view. */
  readonly onRequestChanges: ((text: string) => void) | null;
  /** Opens Changes. */
  readonly onReview: (() => void) | null;
  readonly children: ReactNode;
}) {
  const pages = use(PreviewTimelineContext)?.byRun ?? null;
  const designs = use(DesignTimelineContext)?.snapshots ?? [];
  const { swarm } = useFeatures(threadRef?.environmentId);
  const { board } = useTickets(
    swarm && threadRef && projectId && designs.length > 0 ? { threadRef, projectId } : null,
  );
  const work = working
    ? null
    : finishedWork({ runs, checkpoints, pages, designs, swarmRunId: board?.runId });
  return (
    <CompletionContext
      value={
        work && threadRef && projectId
          ? {
              work,
              threadRef,
              projectId,
              requestChanges: onRequestChanges,
              review: onReview,
            }
          : null
      }
    >
      {children}
    </CompletionContext>
  );
}

/** The actions for the chat's finished work. */
export function ChatCompletionActions({
  page = null,
}: {
  /** The page on screen, when the work saved none. */
  readonly page?: CompletedPage | null;
}) {
  const completion = use(CompletionContext);
  if (completion === null) return null;
  const { work, threadRef, projectId, requestChanges, review } = completion;
  return (
    <CompletionActions
      threadRef={threadRef}
      projectId={projectId}
      since={work.since}
      files={work.files}
      design={work.design}
      version={work.page ?? page}
      teamOnly={work.page === null && page === null && work.design === null}
      onRequestChanges={requestChanges}
      onReview={review}
    />
  );
}
