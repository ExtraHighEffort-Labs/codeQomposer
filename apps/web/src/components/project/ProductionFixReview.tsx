import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { create } from "zustand";

import { ApproveButton, useApproveSummary } from "../GitApprove";
import { useTerminalActions } from "../terminal/TerminalCommand";
import { Button } from "../ui/button";

const useFixes = create<readonly { key: string; sha: string }[]>(() => []);
const fixKey = (ref: ScopedThreadRef, projectId: ProjectId) =>
  JSON.stringify([scopedThreadKey(ref), projectId]);

export function rememberProductionFix(ref: ScopedThreadRef, projectId: ProjectId, sha: string) {
  useFixes.setState((rows) => [...rows.slice(-31), { key: fixKey(ref, projectId), sha }], true);
}

export function ProductionFixReview({
  threadRef,
  projectId,
}: {
  threadRef: ScopedThreadRef;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const key = fixKey(threadRef, projectId);
  const sha = useFixes((rows) => rows.find((row) => row.key === key)?.sha);
  const review = useTerminalActions(threadRef)?.review;
  const summary = useApproveSummary();
  if (!sha || !summary) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-xs">
      <span className="me-auto">
        {gt`Production fix`} · <code>{sha.slice(0, 8)}</code>
      </span>
      {review && <Button size="xs" variant="outline" onClick={review}>{gt`Review changes`}</Button>}
      <ApproveButton onReview={review ?? null} />
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Dismiss fix review`}
        onClick={() => useFixes.setState((rows) => rows.filter((row) => row.key !== key), true)}
      >
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}
