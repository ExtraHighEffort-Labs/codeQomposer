import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { GuideActivity, GuideArtifact, GuideDraft, GuideRecipient } from "./guide";
import {
  applyExcerptActivitySelection,
  extractExcerpt,
  formatDraftClock,
  formatRecipientOptionLabel,
  groupArtifacts,
  listExcerptActivities,
  partitionDrafts,
  resolveHandoffPackage,
  resolveSendBlocker,
} from "./GuideHandoff.logic";

function makeDraft(overrides: Partial<GuideDraft> = {}): GuideDraft {
  return {
    id: "d1",
    at: "2026-12-18T17:16:00.000Z",
    recipientId: "r1",
    instruction: "Review this change.",
    artifactId: null,
    activityId: null,
    excerpt: "",
    includeArtifact: false,
    includeExcerpt: false,
    sentThreadId: null,
    ...overrides,
  };
}

function makeArtifact(overrides: Partial<GuideArtifact> = {}): GuideArtifact {
  return {
    id: "a1",
    group: "preview-1",
    version: 1,
    title: "Release note",
    kind: "preview",
    mime: "text/html",
    at: "2026-12-18T17:11:00.000Z",
    author: "Claude",
    runId: null,
    attachmentId: null,
    previewId: "p1",
    text: null,
    bytes: 1024,
    ...overrides,
  };
}

function makeActivity(overrides: Partial<GuideActivity> = {}): GuideActivity {
  return {
    id: "act1",
    kind: "tool",
    at: "2026-12-18T17:10:00.000Z",
    title: "issue_read",
    detail: "Read issue",
    status: "succeeded",
    server: "GitHub",
    tool: "issue_read",
    durationMs: 280,
    request: null,
    result: "Departs at 9:40 PM from Pier 2.",
    permission: null,
    runId: null,
    ...overrides,
  };
}

describe("GuideHandoff.logic", () => {
  it("partitions drafts and sent records newest first without mutating input", () => {
    const input = [
      makeDraft({ id: "old-draft", at: "2026-12-18T16:00:00.000Z" }),
      makeDraft({
        id: "old-sent",
        at: "2026-12-18T16:05:00.000Z",
        sentThreadId: ThreadId.make("t-1"),
      }),
      makeDraft({ id: "new-draft", at: "2026-12-18T17:00:00.000Z" }),
      makeDraft({
        id: "new-sent",
        at: "2026-12-18T17:10:00.000Z",
        sentThreadId: ThreadId.make("t-2"),
      }),
    ];

    const result = partitionDrafts(input);

    expect(result.drafts.map((item) => item.id)).toEqual(["new-draft", "old-draft"]);
    expect(result.sent.map((item) => item.id)).toEqual(["new-sent", "old-sent"]);
    expect(input.map((item) => item.id)).toEqual([
      "old-draft",
      "old-sent",
      "new-draft",
      "new-sent",
    ]);
  });

  it("groups artifacts by logical group with versions sorted newest first", () => {
    const v1 = makeArtifact({ id: "a1", group: "doc", version: 1, title: "Summary" });
    const v3 = makeArtifact({ id: "a3", group: "doc", version: 3, title: "Summary" });
    const v2 = makeArtifact({ id: "a2", group: "doc", version: 2, title: "Summary" });
    const other = makeArtifact({ id: "b1", group: "img", version: 1, title: "Screenshot" });

    const groups = groupArtifacts([v2, other, v1, v3]);

    expect(groups.map((item) => item.group)).toEqual(["doc", "img"]);
    expect(groups[0]?.latest.id).toBe("a3");
    expect(groups[0]?.versions.map((item) => item.version)).toEqual([3, 2, 1]);
  });

  it("extracts readable text from JSON results and truncates without splitting surrogate pairs", () => {
    const jsonResult = JSON.stringify({
      title: "Last departure",
      body: "Leaves at 9:40 PM.\r\n\r\n\r\nAllow 8 minutes.",
      url: "https://example.com/issue/1",
    });
    expect(extractExcerpt(jsonResult)).toBe(
      "Last departure\nLeaves at 9:40 PM.\n\nAllow 8 minutes.",
    );

    const emojiText = "abcd😀efgh";
    expect(extractExcerpt(emojiText, 6)).toBe("abcd😀…");
    expect(extractExcerpt("   \r\n  ")).toBe("");
  });

  it("updates excerpt on activity change only when empty or matching prior default", () => {
    const prev = makeActivity({ id: "act1", result: "Original result" });
    const next = makeActivity({ id: "act2", result: "Replacement result" });

    const fromDefault = applyExcerptActivitySelection(
      makeDraft({ activityId: "act1", excerpt: "Original result", includeExcerpt: false }),
      next,
      prev,
    );
    expect(fromDefault.activityId).toBe("act2");
    expect(fromDefault.excerpt).toBe("Replacement result");
    expect(fromDefault.includeExcerpt).toBe(false);

    const fromCustom = applyExcerptActivitySelection(
      makeDraft({ activityId: "act1", excerpt: "User trimmed note", includeExcerpt: true }),
      next,
      prev,
    );
    expect(fromCustom.activityId).toBe("act2");
    expect(fromCustom.excerpt).toBe("User trimmed note");
    expect(fromCustom.includeExcerpt).toBe(true);

    const cleared = applyExcerptActivitySelection(fromCustom, null, next);
    expect(cleared.activityId).toBeNull();
    expect(cleared.excerpt).toBe("User trimmed note");
  });

  it("counts only checked, present attachments and flags missing references", () => {
    const artifact = makeArtifact({ id: "a1" });
    const activity = makeActivity({ id: "act1" });

    expect(
      resolveHandoffPackage(
        makeDraft({
          artifactId: "missing",
          activityId: "missing-act",
          includeArtifact: true,
          includeExcerpt: true,
          excerpt: "   ",
        }),
        [artifact],
        [activity],
      ),
    ).toEqual({
      selectedArtifact: null,
      artifactMissing: true,
      includeArtifactEffective: false,
      selectedActivity: null,
      activityMissing: true,
      includeExcerptEffective: false,
      attachmentCount: 0,
    });

    expect(
      resolveHandoffPackage(
        makeDraft({
          artifactId: "a1",
          activityId: "act1",
          includeArtifact: true,
          includeExcerpt: true,
          excerpt: "Kept excerpt",
        }),
        [artifact],
        [activity],
      ).attachmentCount,
    ).toBe(2);

    expect(
      listExcerptActivities([
        activity,
        makeActivity({ id: "setting", kind: "setting", result: "Updated rule" }),
        makeActivity({ id: "empty", kind: "tool", result: "   " }),
      ]).map((item) => item.id),
    ).toEqual(["act1"]);
  });

  it("formats recipient labels without duplicating models and reports send blockers accurately", () => {
    const distinct: GuideRecipient = {
      id: "r1",
      name: "Codex Main",
      model: { instanceId: ProviderInstanceId.make("codex-main"), model: "gpt-5" },
    };
    const embedded: GuideRecipient = {
      id: "r2",
      name: "Codex (gpt-5)",
      model: { instanceId: ProviderInstanceId.make("codex-main"), model: "gpt-5" },
    };

    expect(formatRecipientOptionLabel(distinct)).toBe("Codex Main · gpt-5");
    expect(formatRecipientOptionLabel(embedded)).toBe("Codex (gpt-5)");
    expect(formatDraftClock("not-a-date")).toBe("");
    expect(
      resolveSendBlocker({ busy: true, canSend: true, hasRecipient: true, instruction: "Go" }),
    ).toBe("busy");
    expect(
      resolveSendBlocker({ busy: false, canSend: false, hasRecipient: true, instruction: "Go" }),
    ).toBe("unavailable");
    expect(
      resolveSendBlocker({ busy: false, canSend: true, hasRecipient: false, instruction: "Go" }),
    ).toBe("no_recipient");
    expect(
      resolveSendBlocker({ busy: false, canSend: true, hasRecipient: true, instruction: "   " }),
    ).toBe("empty_instruction");
    expect(
      resolveSendBlocker({ busy: false, canSend: true, hasRecipient: true, instruction: "Check" }),
    ).toBeNull();
    expect(
      resolveSendBlocker({
        busy: false,
        canSend: true,
        hasRecipient: true,
        instruction: "Check",
        missingCheckedArtifact: true,
      }),
    ).toBe("missing_artifact");
  });
});
