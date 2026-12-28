import { describe, expect, it } from "vite-plus/test";

import { isSwarmNote, swarmKnowledgeDraft } from "./swarmKnowledge.ts";

const labels = { decisions: "Decisions", acceptance: "Acceptance", results: "Results" };

describe("Swarm knowledge", () => {
  it("treats only the built-in vault's swarm folder as server-written", () => {
    expect(isSwarmNote({ id: "cq-internal/swarm/thread/spec-v2.md" })).toBe(true);
    expect(isSwarmNote({ id: "cq-internal/swarm.md" })).toBe(false);
    expect(isSwarmNote({ id: "docs/swarm/plan.md" })).toBe(false);
  });

  it("drafts decisions and verified results without copying the spec or repeating a point", () => {
    const content = [
      "# Passkey approach",
      "",
      "Let people sign in",
      "without a password.",
      "",
      "## Contracts",
      "- Store credentials per device.",
      "### Recovery",
      "1. Keep email codes as the fallback.",
      "```ts",
      "- const secret = true;",
      "```",
      "| Field | Type |",
      "",
      "## Acceptance criteria",
      "- [ ] Sign-in works offline.",
      "- [x] Store credentials per device!",
      "",
      "## Non-goals",
      "- Native apps",
      "",
      "## Tasks",
      "- Edit src/login.ts",
    ].join("\r\n");
    const draft = swarmKnowledgeDraft(
      { content },
      [
        {
          title: "Add passkeys",
          summary: "## Done\n\n- Added the prompt.\n- Sign-in works offline.",
        },
        { title: "Update docs" },
      ],
      labels,
    );
    expect(draft).toEqual({
      title: "Passkey approach",
      body: [
        "Let people sign in without a password.",
        "## Decisions\n\n- Store credentials per device.\n- Keep email codes as the fallback.",
        "## Acceptance\n\n- Sign-in works offline.",
        "## Results\n\n- **Add passkeys**: Added the prompt.\n- **Update docs**",
      ].join("\n\n"),
    });
  });

  it("limits a spec made only of decisions to its first points", () => {
    const content =
      "# Decisions\n\n" + Array.from({ length: 40 }, (_, i) => `- Choice ${i + 1}`).join("\n");
    const draft = swarmKnowledgeDraft({ content }, [], labels);
    expect(draft.title).toBeUndefined();
    expect(draft.body).toContain("- Choice 8");
    expect(draft.body).not.toContain("- Choice 9");
  });
});
