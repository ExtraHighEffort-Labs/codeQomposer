import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createSteerDrafts, readyForReview, specEdit, steerDraftKey } from "./TicketsPanel.logic";

describe("Steer drafts", () => {
  it("retains a task's unsent text and pending send across visits without crossing boards", () => {
    const drafts = createSteerDrafts();
    const key = (task = "T-1", lead = "lead", env = "local", run = "run") =>
      steerDraftKey(
        {
          threadRef: { environmentId: EnvironmentId.make(env), threadId: ThreadId.make(lead) },
          projectId: ProjectId.make("project"),
          board: { runId: RunId.make(run) },
        },
        task,
      );
    const text = "  Verify the receipt  ";
    drafts.edit(key(), text);
    drafts.edit(key("T-2"), "Check the totals");
    expect(drafts.store.getState().get(key())?.text).toBe(text);
    expect(drafts.store.getState().has(key("T-1", "other"))).toBe(false);
    expect(drafts.store.getState().has(key("T-1", "lead", "remote"))).toBe(false);
    expect(drafts.store.getState().has(key("T-1", "lead", "local", "next"))).toBe(false);

    const first = drafts.beginSend(key())!;
    expect(first.message).toBe(text.trim());
    expect(drafts.store.getState().get(key())?.sending).toBe(true);
    expect(drafts.beginSend(key())).toBeNull();
    first.finish(false);
    expect(drafts.store.getState().get(key())?.text).toBe(text);

    const retry = drafts.beginSend(key())!;
    drafts.edit(key(), "New message");
    retry.finish(true);
    expect(drafts.store.getState().get(key())?.text).toBe("New message");
    drafts.beginSend(key())!.finish(true);
    expect(drafts.store.getState().has(key())).toBe(false);
    expect(drafts.store.getState().get(key("T-2"))?.text).toBe("Check the totals");
  });
});

describe("Tickets review", () => {
  const verified = {
    status: "verified",
    specVersion: 2,
    evidence: "Tests passed",
    isolation: "shared",
    checklist: [{ text: "Verify the new flow", done: true }],
  } as const;

  it("requires current server verification across shared and isolated tickets", () => {
    const isolated = { ...verified, isolation: "worktree", worktree: "other" } as const;
    expect(readyForReview(2, [])).toBe(false);
    expect(readyForReview(2, [verified, isolated])).toBe(true);
    expect(readyForReview(3, [verified])).toBe(false);
    expect(readyForReview(2, [verified, { ...isolated, status: "blocked" }])).toBe(false);
    expect(readyForReview(2, [{ ...verified, evidence: "" }])).toBe(false);
    expect(readyForReview(2, [{ ...verified, checklist: [{ text: "Check", done: false }] }])).toBe(
      false,
    );
  });
});

describe("Living spec", () => {
  it("requires explicit reconciliation before an older draft can replace a remote edit", () => {
    const local = { version: 1, content: "Local edits" };
    const remote = { version: 2, content: "Changes from the lead" };
    expect(specEdit(local, remote)).toBeNull();
    expect(specEdit(remote, remote)).toBeNull();
    expect(specEdit({ ...local, version: 2 }, remote)).toEqual({
      content: local.content,
      expectedVersion: 2,
    });
  });
});
