import type { DesignSnapshot } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PenToolIcon } from "lucide-react";
import { use } from "react";

import { ChatCompletionActions } from "../completion/CompletionProvider";
import { ApproveButton, useApproveSummary, useCanApprove } from "../GitApprove";
import { Button } from "../ui/button";
import { DesignPreviewAction } from "./DesignPreviewAction";
import { DesignStudioContext, DesignTimelineContext } from "./designStudio";

/** What comes after a design is built. The changes stay the user's to review, commit and push. */
function NextSteps({
  snapshot,
  onBack,
  onReview = null,
  completed = false,
}: {
  readonly snapshot: DesignSnapshot;
  readonly onBack: (() => void) | null;
  readonly onReview?: (() => void) | null;
  /** This build is the chat's newest finished work, so a teammate can check it too. */
  readonly completed?: boolean;
}) {
  const gt = useGT();
  return (
    <>
      <DesignPreviewAction snapshot={snapshot} />
      {onBack ? (
        <Button size="xs" variant="outline" onClick={onBack}>
          <PenToolIcon aria-hidden="true" />
          {gt`Back to Design`}
        </Button>
      ) : null}
      {completed ? <ChatCompletionActions /> : <ApproveButton showReason onReview={onReview} />}
    </>
  );
}

/** Under the turn that built a design, once it finished. */
export function DesignBuiltCard({
  snapshot,
  completed,
}: {
  readonly snapshot: DesignSnapshot;
  readonly completed: boolean;
}) {
  const gt = useGT();
  const timeline = use(DesignTimelineContext);
  const canApprove = useCanApprove();
  if (timeline === null) return null;
  const { backToDesign, review } = timeline;
  const next = canApprove
    ? backToDesign
      ? gt`Check it, then commit it or keep designing.`
      : gt`Check it, then commit it.`
    : backToDesign
      ? gt`Check it, or keep designing.`
      : null;
  return (
    <div className="flex w-full max-w-lg flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm">
      <p className="min-w-0 flex-1 basis-48">
        <strong className="font-semibold">
          {gt`D${{ number: snapshot.number }} is built in your project.`}
        </strong>{" "}
        {next ? <span className="text-muted-foreground">{next}</span> : null}
      </p>
      <NextSteps
        snapshot={snapshot}
        onBack={backToDesign}
        onReview={review}
        completed={completed}
      />
    </div>
  );
}

/** Above the commit controls in Changes, while there is a built design or anything to approve. */
export function DesignBuiltBar() {
  const gt = useGT();
  const studio = use(DesignStudioContext);
  const summary = useApproveSummary();
  const built = studio?.state?.snapshots.find(({ id }) => id === studio.build?.snapshotId);
  if (!studio || !built || studio.mode === "design" || studio.build?.finished !== true) {
    return summary === null ? null : (
      <div className="flex flex-none flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-sm">
        <p className="min-w-0 flex-1 basis-40 text-muted-foreground">{summary}</p>
        <ApproveButton />
      </div>
    );
  }
  return (
    <div className="flex flex-none flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-sm">
      <p className="min-w-0 flex-1 basis-40 text-muted-foreground">
        {gt`Built from D${{ number: built.number }}`}
      </p>
      <NextSteps snapshot={built} onBack={studio.viewOnly === null ? studio.backToDesign : null} />
    </div>
  );
}
