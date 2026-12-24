import type { FileDiffMetadata } from "@pierre/diffs";

export function hunkRange(hunk: FileDiffMetadata["hunks"][number]) {
  return `@@ −${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount} @@`;
}

export const CHANGES_HEADER_HEIGHT = 44;

// Pierre estimates unmounted rows and never remeasures folds. Keep geometry shared with the shadow styles.
export const CHANGES_ITEM_METRICS = {
  diffHeaderHeight: CHANGES_HEADER_HEIGHT,
  lineHeight: 22,
  hunkSeparatorHeight: 28,
  spacing: 0,
  paddingTop: 0,
  paddingBottom: 8,
};

export const CHANGES_LAYOUT = { paddingTop: 0, paddingBottom: 8, gap: 8 };
