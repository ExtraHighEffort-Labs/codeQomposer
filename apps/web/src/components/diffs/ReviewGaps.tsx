import { useGT } from "gt-react";
import { ChevronDown, Info } from "lucide-react";

import { FileMark } from "./ChangesShared";
import type { ReviewEntry } from "./changesReview.logic";
import type { ChangesReview, IncompleteList } from "./useChangesReview";

export function unshownReason(gt: ReturnType<typeof useGT>, file: ReviewEntry) {
  switch (file.unshown) {
    case "binary":
      return gt`Binary file`;
    case "large":
      return gt`Too large to show in full`;
    case "failed":
      return gt`Could not be loaded`;
    case "moved":
      return gt`Changed since this list was made`;
    case null:
      return null;
  }
}

function incompleteReason(gt: ReturnType<typeof useGT>, incomplete: IncompleteList) {
  if (incomplete === "untracked")
    return gt`New files that Git does not track yet are still being looked up, so this list may grow.`;
  if (incomplete === "cut")
    return gt`This comparison is over the size limit, so the list stops early. More files changed than are shown here.`;
  if (incomplete === "failed")
    return gt`The latest changes could not be loaded, so this list may be out of date. Refresh the diff to try again.`;
  return gt`The recorded patch leaves out ${{ count: incomplete.omitted }} changed files, so they are not in this list.`;
}

export function IncompleteNote({ c }: { readonly c: ChangesReview }) {
  const gt = useGT();
  const { incomplete } = c.options;
  return incomplete ? (
    <p className="cr-local mb-3" role="status">
      <Info size={14} />
      {incompleteReason(gt, incomplete)}
    </p>
  ) : null;
}

/** What a reader would sign off without having seen it. */
export function ReviewGaps({ c }: { readonly c: ChangesReview }) {
  const gt = useGT();
  const unshown = c.all.filter((file) => file.unshown !== null);
  const unopened = c.all.filter(
    (file) => !file.reviewed && file.unshown === null && file.pending,
  ).length;
  return (
    <>
      <IncompleteNote c={c} />
      {unopened > 0 ? (
        <p className="cr-local mb-3">
          <Info size={14} />
          {gt`Not opened yet: ${{ count: unopened }}. Mark all reviewed includes them.`}
        </p>
      ) : null}
      {unshown.length > 0 ? (
        <details className="cr-remain" open={unshown.length <= 4}>
          <summary>
            {gt`Files without a full diff here`} <small>{unshown.length}</small>
            <ChevronDown className="cr-end" size={15} />
          </summary>
          <p className="cr-gap-note">
            {gt`Marking these reviewed means you accept them without seeing the full diff.`}
          </p>
          {unshown.map((file) => (
            <button type="button" key={file.key} onClick={() => c.jump(file.key)}>
              <FileMark name={file.path} />
              <span dir="auto">{file.path}</span>
              <small className="cr-end">{unshownReason(gt, file)}</small>
            </button>
          ))}
        </details>
      ) : null}
    </>
  );
}
