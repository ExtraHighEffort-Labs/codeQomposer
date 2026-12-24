import { describe, expect, it } from "vite-plus/test";
import type { GuideActivity, GuideArtifact } from "./guide";
import {
  artifactDownloadFilename,
  computeLineDiff,
  countArtifactGroups,
  filterArtifactGroups,
  findPreviousVersion,
  findSourceActivity,
  groupArtifacts,
  isArtifactImage,
  isSafeDataMediaUrl,
  isSafePreviewHref,
  libraryKind,
  noteThumbnailLines,
  parseNoteBlocks,
  sanitizeCssForPreview,
  summarizeDiff,
} from "./GuideArtifacts.logic";

function makeArtifact(
  overrides: Partial<GuideArtifact> & Pick<GuideArtifact, "id" | "group" | "version" | "title">,
): GuideArtifact {
  return {
    kind: "preview",
    mime: "text/html",
    at: "2026-12-18T17:14:00.000Z",
    author: "Claude",
    runId: null,
    attachmentId: null,
    previewId: null,
    text: "<p>Hello</p>",
    bytes: 12,
    ...overrides,
  };
}

function makeActivity(
  overrides: Partial<GuideActivity> & Pick<GuideActivity, "id" | "kind" | "runId">,
): GuideActivity {
  return {
    at: "2026-12-18T17:10:00.000Z",
    title: "Activity",
    detail: "",
    status: "succeeded",
    server: null,
    tool: null,
    durationMs: null,
    request: null,
    result: null,
    permission: null,
    ...overrides,
  };
}

describe("GuideArtifacts.logic", () => {
  it("groups versions newest-first while preserving group order and counts", () => {
    const v1 = makeArtifact({
      id: "a1",
      group: "g-preview",
      version: 1,
      title: "Card",
      at: "2026-12-18T17:11:00.000Z",
    });
    const v2 = makeArtifact({
      id: "a2",
      group: "g-preview",
      version: 2,
      title: "Card updated",
      at: "2026-12-18T17:14:00.000Z",
    });
    const img = makeArtifact({
      id: "img1",
      group: "g-img",
      version: 1,
      title: "diagram.svg",
      kind: "image",
      mime: "image/svg+xml",
    });
    const note = makeArtifact({
      id: "n1",
      group: "g-note",
      version: 1,
      title: "Notes.md",
      kind: "note",
      mime: "text/markdown",
    });

    const groups = groupArtifacts([v1, img, v2, note]);
    expect(groups.map((g) => g.group)).toEqual(["g-preview", "g-img", "g-note"]);
    expect(groups[0]?.versions.map((v) => v.id)).toEqual(["a2", "a1"]);
    expect(groups[0]?.title).toBe("Card updated");
    expect(findPreviousVersion(groups[0]?.versions ?? [], v2)?.id).toBe("a1");
    expect(findPreviousVersion(groups[0]?.versions ?? [], v1)).toBeNull();
    expect(countArtifactGroups(groups)).toEqual({
      all: 3,
      website: 1,
      image: 1,
      document: 0,
      note: 1,
    });
    expect(filterArtifactGroups(groups, "image").map((g) => g.group)).toEqual(["g-img"]);
    const capture = { ...v2, previewId: "capture-2", mime: "image/png", text: null };
    expect([v2, capture, img, note, { ...note, attachmentId: "file" }].map(libraryKind)).toEqual([
      "website",
      "website",
      "image",
      "note",
      "document",
    ]);
    expect([v2, capture, img].map(isArtifactImage)).toEqual([false, true, true]);
  });

  it("blocks unsafe preview URLs and strips network CSS directives", () => {
    expect(isSafeDataMediaUrl("data:image/png;base64,AAAA", "img")).toBe(true);
    expect(isSafeDataMediaUrl("data:image/svg+xml,<svg/>", "img")).toBe(true);
    expect(isSafeDataMediaUrl("data:text/html,<script>alert(1)</script>", "img")).toBe(false);
    expect(isSafeDataMediaUrl("https://evil.example/tracker.png", "img")).toBe(false);
    expect(isSafeDataMediaUrl("data:audio/mpeg;base64,AAAA", "media")).toBe(true);
    expect(isSafeDataMediaUrl("https://evil.example/a.mp3", "media")).toBe(false);

    expect(isSafePreviewHref("#section")).toBe(true);
    expect(isSafePreviewHref("  ja\tvascript:alert(1)")).toBe(false);
    expect(isSafePreviewHref("vbscript:msgbox(1)")).toBe(false);
    expect(isSafePreviewHref("data:text/html,hi")).toBe(false);

    const sanitized = sanitizeCssForPreview(
      `@import url("https://cdn.example/a.css"); body { background: url(https://evil.example/bg.png); fill: url(#grad); src: url('data:font/woff2;base64,AA'); }`,
    );
    expect(sanitized).not.toContain("@import");
    expect(sanitized).not.toContain("evil.example");
    expect(sanitized).toContain("url(#grad)");
    expect(sanitized).toContain("data:font/woff2;base64,AA");
  });

  it("computes real line diffs and concise summaries without invented entries", () => {
    const diff = computeLineDiff("line 1\nold\nline 3", "line 1\nnew\nextra\nline 3");
    expect(diff.addedCount).toBe(2);
    expect(diff.removedCount).toBe(1);
    expect(diff.keptCount).toBe(2);
    expect(diff.truncated).toBe(false);

    const summary = summarizeDiff(diff);
    expect(summary.some((item) => item.kind === "remove" && item.text === "old")).toBe(true);
    expect(summary.some((item) => item.kind === "add" && item.text === "new")).toBe(true);
    expect(summary.some((item) => item.kind === "same" && item.text === "line 1")).toBe(true);
  });

  it("sanitizes download filenames and preserves extensions", () => {
    expect(
      artifactDownloadFilename(makeArtifact({ id: "1", group: "g", version: 1, title: "a/b:c*?" })),
    ).toBe("a-b-c--.html");
    expect(
      artifactDownloadFilename(
        makeArtifact({
          id: "2",
          group: "g",
          version: 1,
          title: "diagram.svg",
          kind: "image",
          mime: "image/svg+xml",
        }),
      ),
    ).toBe("diagram.svg");
    expect(
      artifactDownloadFilename(
        makeArtifact({
          id: "3",
          group: "g",
          version: 1,
          title: "   ",
          kind: "note",
          mime: "text/markdown",
        }),
      ),
    ).toBe("artifact.md");
  });

  it("matches source tool activities by runId and parses markdown notes safely", () => {
    const artifact = makeArtifact({ id: "1", group: "g", version: 1, title: "n", runId: "run-1" });
    const msg = makeActivity({ id: "m1", kind: "message", runId: "run-1" });
    const tool = makeActivity({ id: "t1", kind: "tool", runId: "run-1", tool: "read_file" });
    const other = makeActivity({ id: "t2", kind: "tool", runId: "run-2" });
    expect(findSourceActivity([msg, other, tool], artifact)?.id).toBe("t1");
    expect(findSourceActivity([msg], artifact)).toBeNull();
    expect(findSourceActivity([tool, { ...other, runId: tool.runId }], artifact)).toBeNull();
    expect(findSourceActivity([msg], { ...artifact, runId: null })).toBeNull();

    const blocks = parseNoteBlocks("# Title\n- [x] Done\n- [ ] Todo\n\n> Quoted\n\n```\ncode\n```");
    expect(blocks).toEqual([
      { key: "heading:0", type: "heading", level: 1, text: "Title" },
      {
        key: "list:1",
        type: "list",
        ordered: false,
        items: [
          { key: "item:1", text: "Done", checked: true },
          { key: "item:2", text: "Todo", checked: false },
        ],
      },
      { key: "quote:4", type: "quote", text: "Quoted" },
      { key: "code:6", type: "code", text: "code" },
    ]);
    expect(noteThumbnailLines("# Title\n- [x] Done\n\nLine 3")).toEqual([
      "Title",
      "Done",
      "Line 3",
    ]);
  });
});
