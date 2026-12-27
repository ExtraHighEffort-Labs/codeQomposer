import { useGT } from "gt-react";
import { ArrowLeft, ArrowRight, CheckCheck, Compass, Pin, X } from "lucide-react";
import { fileBasename } from "@t3tools/shared/path";
import { Tool } from "./ChangesShared";
import { reviewStop, type ReviewEntry, type StopKind } from "./changesReview.logic";
import { unshownReason } from "./ReviewGaps";
import type { ChangesReview } from "./useChangesReview";

const WAYPOINT_LIMIT = 12;

function guidance(gt: ReturnType<typeof useGT>, kind: StopKind, file: ReviewEntry) {
  const name = fileBasename(file.path);
  switch (kind) {
    case "empty":
      return {
        title: gt`What if nothing matches?`,
        body: gt`If the result count is zero, taking the remainder can produce NaN. Check that the empty case returns early.`,
        question: gt`Can we guard the empty case before taking the remainder and add a regression test?`,
      };
    case "keyboard":
      return {
        title: gt`Who owns the shortcut?`,
        body: gt`Check where this binding becomes active and whether closing the view restores keyboard focus.`,
        question: gt`Can we verify that keyboard focus returns to the previous view when this closes?`,
      };
    case "limit":
      return {
        title: gt`What gets included first?`,
        body: gt`This change limits the number of results. Check the ordering before the cutoff.`,
        question: gt`Could a better match fall outside this limit?`,
      };
    case "test":
      return {
        title: gt`Which edge cases are covered?`,
        body: gt`Compare the assertions with the changed behavior. Check both the success and failure paths.`,
        question: gt`Which failure case would make this test fail before the change?`,
      };
    case "removed":
      return {
        title: gt`What depended on this code?`,
        body: gt`Follow the callers of ${{ file: name }} and check how they handle the removal.`,
        question: gt`Have all callers been updated to handle this removal?`,
      };
    case "added":
      return {
        title: gt`How is this file used?`,
        body: gt`Check where ${{ file: name }} is loaded and how it handles missing inputs.`,
        question: gt`Where is this new code called, and how does it handle missing input?`,
      };
    case "edit":
      return {
        title: gt`What changes for callers?`,
        body: gt`Compare the old and new paths in ${{ file: name }}. Look for changes to inputs, return values and error handling.`,
        question: gt`Which existing behavior should stay the same here?`,
      };
  }
}
function pinQuestion(c: ChangesReview, file: ReviewEntry, question: string) {
  const stop = reviewStop(file);
  if (!stop) return;
  if (c.pins.begin({ fileKey: file.key, fileDiff: file.diff, range: stop.range, text: question })) {
    if (c.guide) c.jump(file.key, stop.range, true);
  } else if (c.pins.draft) c.jump(c.pins.draft.fileKey, c.pins.draft.selection);
}

export function inlineReviewSuggestion(c: ChangesReview, gt: ReturnType<typeof useGT>) {
  const file = c.active;
  if (!file || c.guide || c.progress.dismissed.includes(file.key)) return;
  const stop = reviewStop(file);
  if (!stop || stop.kind !== "empty") return;
  const tip = guidance(gt, stop.kind, file);
  return {
    fileKey: file.key,
    line: stop.range.start,
    title: gt`Empty results`,
    note: tip.body,
    onPin: () => pinQuestion(c, file, tip.question),
    onDismiss: () => {
      c.update({ dismissed: [...c.progress.dismissed, file.key] });
      c.notify(gt`Suggestion dismissed`, () => c.update({ dismissed: c.progress.dismissed }));
    },
  };
}

export function ChangesWalkthrough({ c }: { c: ChangesReview }) {
  const gt = useGT();
  const file = c.guide;
  if (!file) return null;
  const index = c.walkIndex;
  const stop = reviewStop(file);
  const text = stop ? guidance(gt, stop.kind, file) : null;
  const total = c.stops.length;
  const last = index === total - 1;
  const missing = unshownReason(gt, file);
  return (
    <aside className="cr-walk" aria-label={gt`Review walkthrough`}>
      <div className="cr-walk-top cr-row">
        <span className="cr-walk-place">
          <Compass size={15} />
          {gt`Walkthrough`}
          <b>{gt`${{ number: index + 1 }} of ${{ total }}`}</b>
        </span>
        {total <= WAYPOINT_LIMIT ? (
          <div className="cr-waypoints">
            {c.stops.map((s, j) => (
              <button
                type="button"
                key={s.key}
                aria-current={index === j ? "step" : undefined}
                className={index > j ? "passed" : ""}
                onClick={() => c.goGuide(j)}
                aria-label={gt`Stop ${{ number: j + 1 }} · ${{ file: s.path }}`}
              >
                <i className="cr-waypoint" />
              </button>
            ))}
          </div>
        ) : (
          <progress
            className="cr-walk-progress"
            value={index + 1}
            max={total}
            aria-label={gt`Walkthrough progress`}
          />
        )}
        <span className="cr-end" />
        <Tool
          className="cr-guide-pin"
          icon={Pin}
          label={gt`Pin this question`}
          disabled={!text}
          onClick={() => text && pinQuestion(c, file, text.question)}
        >
          <span>{gt`Pin question`}</span>
        </Tool>
        <Tool
          icon={ArrowLeft}
          onClick={() => c.goGuide(index - 1)}
          disabled={!index}
          label={gt`Previous stop`}
        />
        <button
          type="button"
          className="cr-btn cr-guide-next"
          onClick={() => c.goGuide(index + 1)}
          aria-label={last ? gt`End walkthrough` : gt`Next stop`}
        >
          {last ? gt`Finish` : gt`Next`}
          {last ? <CheckCheck size={14} /> : <ArrowRight size={14} />}
        </button>
        <Tool icon={X} onClick={() => c.goGuide(null)} label={gt`Close walkthrough`} />
      </div>
      <div className="cr-walk-content" aria-live="polite" aria-atomic="true">
        <div key={file.key}>
          <h3>{(missing ? null : text?.title) ?? fileBasename(file.path)}</h3>
          <p>
            {missing
              ? gt`${{ reason: missing }}. There is no full diff to read here, so check it another way before you mark it reviewed.`
              : (text?.body ??
                (file.pending || file.unavailable
                  ? gt`Loading changes...`
                  : gt`This file has no changed lines, for example because it was only renamed.`))}
          </p>
          {index === c.keyStops && index > 0 ? (
            <p className="cr-walk-rest">{gt`Those were the key files. The rest of the changes follow.`}</p>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
