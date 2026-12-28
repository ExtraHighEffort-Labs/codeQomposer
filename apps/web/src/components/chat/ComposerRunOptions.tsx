import { useAtomValue } from "@effect/atom-react";
import { hasKnowledgeMapping, type ScopedThreadRef, type TicketState } from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { useGT } from "gt-react";
import { CheckIcon, PauseIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { useFeatures } from "~/state/features";
import { serverEnvironment } from "~/state/server";
import type { Thread } from "~/types";
import { useTickets } from "../tickets/useTickets";
import { ProductionFixReview } from "../project/ProductionFixReview";

const KnowledgeReceipts = lazy(async () => ({
  default: (await import("../knowledge/KnowledgePanel")).KnowledgeReceipts,
}));
const SaveToKnowledge = lazy(async () => ({
  default: (await import("../knowledge/KnowledgePanel")).SaveToKnowledge,
}));

function KnowledgeUpdates({
  threadRef,
  thread,
  board,
}: {
  threadRef: ScopedThreadRef;
  thread: Thread;
  board: TicketState | null;
}) {
  const { projectId } = thread;
  const linked = useAtomValue(
    serverEnvironment.configValueAtom(threadRef.environmentId),
    (config) => !!config && hasKnowledgeMapping(config.settings, projectId),
  );
  if (!linked) return null;
  const merged = visibleThreadPullRequests(thread.pullRequests ?? []).some(
    (link) => link.snapshot?.state === "merged",
  );
  const source = merged ? "merged" : thread.settledAt ? "settled" : null;
  return (
    <Suspense fallback={null}>
      <KnowledgeReceipts threadRef={threadRef} projectId={projectId} />
      {source ? (
        <SaveToKnowledge
          threadRef={threadRef}
          projectId={projectId}
          source={source}
          board={board}
        />
      ) : null}
    </Suspense>
  );
}

export function ComposerRunUpdates({
  threadRef,
  thread,
  ticketLead,
}: {
  threadRef: ScopedThreadRef;
  thread: Thread;
  ticketLead: boolean;
}) {
  const { knowledge } = useFeatures(threadRef.environmentId);
  const { board } = useTickets(ticketLead ? { threadRef, projectId: thread.projectId } : null);
  return (
    <>
      {knowledge && <KnowledgeUpdates threadRef={threadRef} thread={thread} board={board} />}
      {thread.worktreePath && thread.latestRun?.status === "completed" && !thread.settledAt && (
        <ProductionFixReview threadRef={threadRef} projectId={thread.projectId} />
      )}
    </>
  );
}

export function TicketDispatchOption({
  autoDispatch,
  locked,
  onChange,
}: {
  autoDispatch: boolean;
  locked: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pb-1.5 text-xs">
      <button
        type="button"
        aria-label={gt`Auto-dispatch`}
        aria-pressed={autoDispatch}
        disabled={locked}
        onClick={() => onChange(!autoDispatch)}
        className="inline-flex min-h-6 shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/50 px-2 font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60 aria-pressed:border-primary/20 aria-pressed:bg-primary/10"
      >
        {autoDispatch ? (
          <CheckIcon aria-hidden="true" className="size-3.5" />
        ) : (
          <PauseIcon aria-hidden="true" className="size-3.5" />
        )}
        {autoDispatch ? gt`Auto-dispatch` : gt`Pause after spec`}
      </button>
      <span className="text-secondary-label">
        {autoDispatch
          ? gt`Subagents start as soon as the spec is ready.`
          : gt`Review the spec before subagents start.`}
      </span>
    </div>
  );
}
