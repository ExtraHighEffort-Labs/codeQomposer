import { describe, expect, it } from "vite-plus/test";

import {
  formatComposerContextReference,
  toComposerContextId,
} from "./composerContextReferences.ts";
import {
  deriveLocalBranchName,
  deriveLocalThreadTitle,
  LOCAL_THREAD_TITLE_MAX_LENGTH,
  threadDisplayTitle,
} from "./localNaming.ts";

describe("deriveLocalThreadTitle", () => {
  it("uses the first meaningful line with whitespace collapsed", () => {
    expect(deriveLocalThreadTitle("\n\n  Fix   the   login\ttimeout  \nmore detail")).toBe(
      "Fix the login timeout",
    );
  });

  it("skips blank lines and strips markdown markers", () => {
    expect(deriveLocalThreadTitle("```\n# Add search to the list\n- ignored")).toBe(
      "Add search to the list",
    );
  });

  it("cuts long input at a word boundary within the limit", () => {
    const title = deriveLocalThreadTitle(
      "Refactor the authentication middleware so that every route shares one token parser",
    );
    expect(title.endsWith("…")).toBe(true);
    expect(Array.from(title).length).toBeLessThanOrEqual(LOCAL_THREAD_TITLE_MAX_LENGTH);
    expect(title).toBe("Refactor the authentication middleware so that every route…");
  });

  it("does not split a surrogate pair when there is no space to cut at", () => {
    const title = deriveLocalThreadTitle(`a${"🙂".repeat(80)}`);
    expect(Array.from(title)).toHaveLength(LOCAL_THREAD_TITLE_MAX_LENGTH + 1);
    expect(title.endsWith("…")).toBe(true);
  });

  it("keeps unicode letters", () => {
    expect(deriveLocalThreadTitle("Perbaiki bug login di halaman café")).toBe(
      "Perbaiki bug login di halaman café",
    );
  });

  it("returns an empty string for empty or symbol-only input", () => {
    expect(deriveLocalThreadTitle("")).toBe("");
    expect(deriveLocalThreadTitle("   \n \t ")).toBe("");
    expect(deriveLocalThreadTitle("*** ---")).toBe("");
  });

  it("leaves out the syntax and hidden text around what the author wrote", () => {
    const log = formatComposerContextReference({
      kind: "file",
      contextId: toComposerContextId("server-log"),
      label: "server.log",
    });
    expect(
      deriveLocalThreadTitle(`Ultrathink:\nExplain ${log} with model:codex/gpt-6.1-sol, please`),
    ).toBe("Explain server.log with gpt-6.1-sol, please");
  });

  it.each([
    [
      "/draft-plan i need a website for my clay making business",
      "Website for my clay making business",
    ],
    ["/draft-plan Hey, can you please help me add dark mode?", "Add dark mode"],
    ["/draft-plan we'd like to let customers book online", "Let customers book online"],
    ["  /draft-plan\n\n## Rebuild the billing page\nKeep the old URLs", "Rebuild the billing page"],
    [
      "/draft-plan Remember the email, e.g. after logout. Then add a reset link.",
      "Remember the email, e.g. after logout",
    ],
    [
      "/draft-plan Move the nightly export job to a queue that retries failed chunks",
      "Move the nightly export job to a queue that…",
    ],
    ["/draft-plan we need this to load faster", "We need this to load faster"],
    ["/draft-plan iPhone layout for the order list", "iPhone layout for the order list"],
    ["/draft-plan", ""],
  ])("titles the planning request %j by its task", (message, title) => {
    expect(deriveLocalThreadTitle(message)).toBe(title);
  });

  it.each(["/draft-planner crashes on start", "Explain what /draft-plan does"])(
    "keeps %j, which only mentions the planning command",
    (message) => {
      expect(deriveLocalThreadTitle(message)).toBe(message);
    },
  );
});

describe("threadDisplayTitle", () => {
  it.each([
    {
      name: "a planning request cut inside a word",
      title: "/draft-plan i need a website for my clay making bu...",
      shown: "Website for my clay making…",
    },
    {
      name: "a cut request whose first sentence is whole",
      title: "/draft-plan Add dark mode. It should follow the sy...",
      shown: "Add dark mode",
    },
    {
      name: "a fork of a cut planning request",
      title: "/draft-plan i need a website for my clay making bu... fork",
      shown: "Website for my clay making… fork",
    },
    {
      name: "a single word longer than the cut",
      title: "/draft-plan https://example.com/a/very/long/path/t...",
      shown: "https://example.com/a/very/long/path/t…",
    },
    {
      name: "every word of a request that ends in its own dots",
      title: "/draft-plan add dark mode and...",
      shown: "Add dark mode and",
    },
    { name: "an ordinary title", title: "i need a website", shown: "i need a website" },
  ])("shows $name", ({ title, shown }) => {
    expect(threadDisplayTitle({ title })).toBe(shown);
  });

  it("shows a title the user chose exactly as written", () => {
    const title = "/draft-plan i need a website for my clay making bu...";
    expect(threadDisplayTitle({ title, titleRenamed: true })).toBe(title);
  });
});

describe("deriveLocalBranchName", () => {
  it("builds a slug under the configured prefix", () => {
    const branch = deriveLocalBranchName("Add search to the list", "t3");
    expect(branch).toMatch(/^t3\/add-search-to-the-list-[0-9a-f]{6}$/);
  });

  it("is deterministic for the same message", () => {
    expect(deriveLocalBranchName("Add search", "t3")).toBe(
      deriveLocalBranchName("Add search", "t3"),
    );
  });

  it("differs for messages that share a title but not a body", () => {
    expect(deriveLocalBranchName("Fix login\nfirst variant", "t3")).not.toBe(
      deriveLocalBranchName("Fix login\nsecond variant", "t3"),
    );
  });

  it("falls back to a task slug for non-latin input", () => {
    expect(deriveLocalBranchName("修复登录超时", "t3")).toMatch(/^t3\/task-[0-9a-f]{6}$/);
  });

  it("folds latin diacritics into the slug", () => {
    expect(deriveLocalBranchName("Café résumé", "")).toMatch(/^cafe-resume-[0-9a-f]{6}$/);
  });

  it("omits the prefix when it is empty and cuts long slugs cleanly", () => {
    const branch = deriveLocalBranchName(
      "Make the nightly export job resumable after every single failed upload chunk",
      "",
    );
    const [slug] = branch.split(/-(?=[0-9a-f]{6}$)/);
    expect(slug?.length ?? 0).toBeLessThanOrEqual(41);
    expect(branch).not.toContain("--");
    expect(branch).not.toMatch(/^[/-]/);
  });

  it("never produces an empty or unsafe ref segment for symbol-only input", () => {
    expect(deriveLocalBranchName("!!! ???", "t3")).toMatch(/^t3\/task-[0-9a-f]{6}$/);
  });
});
