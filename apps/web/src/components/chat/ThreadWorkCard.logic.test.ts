import { ThreadId, type ThreadWork } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  artifactVersionTitle,
  composerFeedbackText,
  fencedCode,
  inlineCode,
  newestArtifactVersion,
  shownArtifactDecision,
  threadWorkReferenceText,
} from "./ThreadWorkCard.logic";

const thread = ThreadId.make("thread-a");
const work = (overrides: Partial<ThreadWork>): ThreadWork => ({
  kind: "artifact",
  artifactId: "pricing-page",
  version: 1,
  title: "Pricing page",
  body: "# Plans",
  format: "markdown",
  ...overrides,
});
const notice = (published: ThreadWork, sourceThreadId = thread) => ({
  sourceThreadId,
  item: { type: "system_notice", work: published },
});

describe("thread work references", () => {
  it("cites the exact version in a stable shape that survives backticks", () => {
    const reference = threadWorkReferenceText({
      version: 2,
      artifactId: "a`b",
      threadId: thread,
    });
    expect(reference).toBe('{"threadId":"thread-a","artifactId":"a`b","version":2}');
    expect(inlineCode(reference)).toBe(
      '``{"threadId":"thread-a","artifactId":"a`b","version":2}``',
    );
    expect(inlineCode("`edge`")).toBe("`` `edge` ``");
    expect(fencedCode("```js\nx\n```", "md")).toBe("````md\n```js\nx\n```\n````");
  });
});

describe("artifact versions", () => {
  it("finds the newest version and titles of this thread's artifact only", () => {
    const rows = [
      notice(work({ version: 1 })),
      notice(work({ version: 3, title: "Pricing page, annual" })),
      notice(work({ version: 9, artifactId: "other" })),
      notice(work({ version: 7, kind: "review" })),
      notice(work({ version: 8 }), ThreadId.make("thread-b")),
      { sourceThreadId: thread, item: { type: "proposed_plan", work: work({ version: 6 }) } },
    ];
    expect(newestArtifactVersion(rows, thread, "pricing-page")).toBe(3);
    expect(newestArtifactVersion(rows, thread, "missing")).toBe(0);
    expect(
      artifactVersionTitle(rows, { threadId: thread, artifactId: "pricing-page", version: 3 }),
    ).toBe("Pricing page, annual");
    expect(
      artifactVersionTitle(rows, { threadId: thread, artifactId: "pricing-page", version: 2 }),
    ).toBeNull();
  });

  it("shows a sent decision until the thread's record moves", () => {
    const sent = { decision: "accepted", replaced: undefined } as const;
    expect(shownArtifactDecision(undefined, null)).toBeUndefined();
    expect(shownArtifactDecision(undefined, sent)).toBe("accepted");
    expect(shownArtifactDecision("accepted", sent)).toBe("accepted");
    const reversed = { decision: "changes_requested", replaced: "accepted" } as const;
    expect(shownArtifactDecision("accepted", reversed)).toBe("changes_requested");
    expect(shownArtifactDecision("changes_requested", reversed)).toBe("changes_requested");
  });
});

describe("composer feedback", () => {
  const reference = '{"threadId":"thread-a","artifactId":"pricing-page","version":2}';
  const lead = `Changes for v2 \`${reference}\`:`;

  it("adds the reference on its own line below the draft, once", () => {
    expect(composerFeedbackText("", reference, lead)).toBe(`${lead}\n`);
    expect(composerFeedbackText("Also fix the header", reference, lead)).toBe(`\n\n${lead}\n`);
    expect(composerFeedbackText("Also fix the header\n", reference, lead)).toBe(`\n${lead}\n`);
    expect(composerFeedbackText("Notes\n\n", reference, lead)).toBe(`${lead}\n`);
    expect(composerFeedbackText(`${lead}\nMake it blue`, reference, lead)).toBeNull();
  });
});
