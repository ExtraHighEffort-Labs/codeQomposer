import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { subscribeLocalStorageKey } from "~/hooks/useLocalStorage";
import { resolveStorage } from "~/lib/storage";
import type { ReviewEntry } from "./changesReview.logic";

const ReviewMark = Schema.Struct({
  /** The patch that was read; null when the file was marked without its diff on screen. */
  version: Schema.NullOr(Schema.Number),
  /** The server's content fingerprint, where it sent one. */
  print: Schema.optionalKey(Schema.String),
  patch: Schema.optionalKey(Schema.String),
  read: Schema.optionalKey(Schema.Number),
  whitespaceHidden: Schema.optionalKey(Schema.Boolean),
});
export type ReviewMark = typeof ReviewMark.Type;
export type ReviewMarks = Readonly<Record<string, ReviewMark>>;

type MarkedFile = Pick<
  ReviewEntry,
  "key" | "version" | "pending" | "unavailable" | "print" | "patch" | "read" | "whitespaceHidden"
>;

const isShown = (file: MarkedFile) => !file.pending && !file.unavailable;

export function reviewMark(file: MarkedFile): ReviewMark {
  return {
    version: isShown(file) ? file.version : null,
    ...(file.print === undefined ? {} : { print: file.print }),
    ...(file.patch === undefined ? {} : { patch: file.patch }),
    ...(file.read === undefined ? {} : { read: file.read }),
    ...(file.whitespaceHidden ? { whitespaceHidden: true } : {}),
  };
}

/** Whether the file is known to hold what was reviewed. In doubt it is not reviewed. */
export function isReviewed(mark: ReviewMark | undefined, file: MarkedFile) {
  if (mark === undefined) return false;
  const shown = isShown(file);
  // The fingerprint covers whitespace the reader was not shown; only the full patch can vouch.
  if (mark.whitespaceHidden && !file.whitespaceHidden) {
    return shown && mark.version === file.version;
  }
  if (mark.print !== undefined && mark.print === file.print) return true;
  if (shown && mark.version !== null) return mark.version === file.version;
  if (mark.print !== undefined && file.print !== undefined) return false;
  if (mark.patch !== undefined && mark.patch === file.patch) return true;
  // Some files get no fingerprint, so an unread one stays reviewed only until the list is read again.
  return mark.read !== undefined && mark.read === file.read;
}

export function withoutMark(marks: ReviewMarks, key: string): ReviewMarks {
  const { [key]: _removed, ...others } = marks;
  return others;
}

/**
 * Drops marks whose file changed or left the comparison. A mark that can't be settled yet stays,
 * uncounted: its patch is still loading, or it was made with the other whitespace setting. Hiding
 * whitespace also leaves files out of the list.
 */
export function reconcileReviewMarks(
  marks: ReviewMarks,
  files: readonly MarkedFile[],
  whitespaceHidden = false,
) {
  const listed = new Map(files.map((file) => [file.key, file]));
  const keeps = (key: string, mark: ReviewMark) => {
    const file = listed.get(key);
    if (file === undefined) return whitespaceHidden;
    return (
      isReviewed(mark, file) ||
      Boolean(mark.whitespaceHidden) !== Boolean(file.whitespaceHidden) ||
      (!isShown(file) &&
        file.patch === undefined &&
        (mark.version !== null || mark.patch !== undefined))
    );
  };
  const entries = Object.entries(marks);
  const current = entries.filter(([key, mark]) => keeps(key, mark));
  return current.length === entries.length ? marks : Object.fromEntries(current);
}

const Review = Schema.Struct({
  marks: Schema.Record(Schema.String, ReviewMark),
  finished: Schema.Boolean,
  savedAt: Schema.Number,
});
type Review = typeof Review.Type;
const Reviews = Schema.Struct({ reviews: Schema.Record(Schema.String, Review) });
type Reviews = typeof Reviews.Type;
const decodeReviews = Schema.decodeUnknownOption(Reviews);

const NO_REVIEW: Omit<Review, "savedAt"> = { marks: {}, finished: false };
const COMPARISON_LIMIT = 60;
const MARK_LIMIT = 4_000;

/** Keeps the newest comparisons, the one just saved whatever its size. */
export function boundReviews(reviews: Reviews["reviews"]): Reviews["reviews"] {
  let marks = 0;
  return Object.fromEntries(
    Object.entries(reviews)
      .toSorted(([, a], [, b]) => b.savedAt - a.savedAt)
      .filter(([, review], index) => {
        marks += Object.keys(review.marks).length;
        return index === 0 || (index < COMPARISON_LIMIT && marks <= MARK_LIMIT);
      }),
  );
}

const STORAGE_KEY = "codeqomposer.changes.reviews.v2";

const useReviewStore = create<Reviews>()(
  persist((): Reviews => ({ reviews: {} }), {
    name: STORAGE_KEY,
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
    merge: (persisted, current) => Option.getOrElse(decodeReviews(persisted), () => current),
  }),
);

if (typeof window !== "undefined") {
  const unsubscribe = subscribeLocalStorageKey(STORAGE_KEY, () => {
    void useReviewStore.persist?.rehydrate();
  });
  import.meta.hot?.dispose(unsubscribe);
}

export function useSavedReview(name: string) {
  return useReviewStore((store) => store.reviews[name]) ?? NO_REVIEW;
}

export function saveReview(name: string, marks?: ReviewMarks, finished?: boolean) {
  const { [name]: saved = NO_REVIEW, ...others } = useReviewStore.getState().reviews;
  const next = { marks: marks ?? saved.marks, finished: finished ?? saved.finished };
  if (next.marks === saved.marks && next.finished === saved.finished) return;
  const empty = !next.finished && Object.keys(next.marks).length === 0;
  useReviewStore.setState({
    reviews: empty ? others : boundReviews({ ...others, [name]: { ...next, savedAt: Date.now() } }),
  });
}

export function forgetReviews(prefix: string) {
  useReviewStore.setState(({ reviews }) => ({
    reviews: Object.fromEntries(
      Object.entries(reviews).filter(([name]) => !name.startsWith(prefix)),
    ),
  }));
}
