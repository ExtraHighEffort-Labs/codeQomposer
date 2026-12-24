import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { GuideArtifact, GuideDraft } from "./guide";
import {
  restoredArtifacts,
  sameSource,
  selectedArtifact,
  withDraft,
  type Shelf,
} from "./guideShelf.logic";

const shelf: Shelf = {
  environmentId: EnvironmentId.make("machine-a"),
  threadId: ThreadId.make("source"),
  drafts: [],
  restores: [],
};

describe("local handoff history", () => {
  it("keeps an accepted send even when another editor saves an older draft", () => {
    const draft: GuideDraft = {
      id: "draft",
      at: "2026-12-18T17:00:00Z",
      recipientId: "recipient",
      instruction: "Read the note",
      artifactId: "note",
      activityId: null,
      excerpt: "",
      includeArtifact: true,
      includeExcerpt: false,
      sentThreadId: null,
    };
    const sent = withDraft(withDraft(shelf, draft), {
      ...draft,
      sentThreadId: ThreadId.make("destination"),
    });
    expect(withDraft(sent, { ...draft, instruction: "stale" }).drafts).toEqual(sent.drafts);
    expect(sameSource(sent, { ...shelf, environmentId: EnvironmentId.make("machine-b") })).toBe(
      false,
    );
    expect(sameSource(sent, { ...shelf, threadId: ThreadId.make("sibling") })).toBe(false);
  });

  it("keeps the exact source and separate version numbers when a new result arrives after a restore", () => {
    const original: GuideArtifact = {
      id: "first",
      group: "booking",
      version: 1,
      title: "Receipt",
      kind: "note",
      mime: "text/plain",
      at: "2026-12-18T17:00:00.000Z",
      author: "agent",
      runId: "run1",
      attachmentId: null,
      previewId: null,
      text: "old",
      bytes: 3,
    };
    const latest = {
      ...original,
      id: "next",
      version: 2,
      text: "new",
      at: "2026-12-18T17:20:00.000Z",
    };
    const restore = {
      id: "copy",
      source: original.id,
      at: "2026-12-18T12:12:00-05:00",
      version: 2,
    };
    const history = restoredArtifacts([latest, original], [restore]);
    expect(history.map(({ id, version, text }) => [id, version, text])).toEqual([
      ["next", 3, "new"],
      ["copy", 2, "old"],
      ["first", 1, "old"],
    ]);
    expect(history[1]?.originalId).toBe("first");
    expect(selectedArtifact(history, undefined)?.id).toBe("next");
    expect(selectedArtifact(history, "copy")?.originalId).toBe("first");
    expect(selectedArtifact([latest], "copy")).toBeNull();
    expect(restoredArtifacts([latest], [restore])).toEqual([latest]);
  });
});
