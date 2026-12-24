import { expect, it } from "vite-plus/test";

import { resolvePostcardRowTag } from "./PostcardRow.logic";

it.each([
  ["approval", true, true, "interrupted", "approval"],
  ["input", true, true, "running", "input"],
  ["working", true, true, "running", "working"],
  ["ready", true, true, "completed", "unread"],
  ["ready", false, true, "interrupted", "draft"],
  ["ready", false, false, "interrupted", "stopped"],
  ["ready", false, false, "cancelled", "stopped"],
  ["ready", false, false, "failed", null],
  ["ready", false, false, "completed", null],
] as const)(
  "shows the most pressing tag: %s, unread %s, draft %s, run %s",
  (status, isUnread, hasUnsentDraft, run, tag) => {
    expect(
      resolvePostcardRowTag({ status, isUnread, hasUnsentDraft, latestRun: { status: run } }),
    ).toBe(tag);
  },
);
