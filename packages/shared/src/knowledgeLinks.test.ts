import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  knowledgeLinks,
  knowledgeLinkTargets,
  noteIndex,
  resolveNoteLink,
} from "./knowledgeLinks.ts";

describe("knowledgeLinks", () => {
  it("resolves IDs, paths, filenames and titles, and refuses shared or relative names", () => {
    const index = noteIndex([
      { id: "docs/Auth/Rules.md", title: "Login rules" },
      { id: "docs/Other/Rules.md", title: "Other rules" },
      { id: "docs/Setup.md", title: "Setup" },
    ]);
    for (const target of ["docs/Auth/Rules.md", "auth/rules", "Login Rules"]) {
      expect(resolveNoteLink(index, target)).toBe("docs/Auth/Rules.md");
    }
    expect(resolveNoteLink(index, "Setup.md")).toBe("docs/Setup.md");
    const specs = ["one", "two"].map((name) => ({
      id: "cq-internal/swarm/" + name + "/spec-v2.md",
      title: "Spec v2 — launch",
      swarmThreadId: ThreadId.make(name),
      swarmSpecVersion: 2,
    }));
    expect(resolveNoteLink(noteIndex(specs), "Spec v2")).toBeUndefined();
    const scoped = noteIndex(specs, ThreadId.make("two"));
    expect(resolveNoteLink(scoped, "Spec v2")).toBe(specs[1]!.id);
    expect(resolveNoteLink(scoped, "swarm/one/spec-v2")).toBe(specs[0]!.id);
    for (const target of ["Rules", "../Setup", "/Setup", "Unknown"]) {
      expect(resolveNoteLink(index, target)).toBeUndefined();
    }
  });

  it("reads aliases and headings but leaves URLs alone", () => {
    const text =
      "See [[Auth/Rules.md#Policy|the policy]], https://example.org/[[Setup]] [[https://example.org]] [[ ]] [[Setup]]";
    expect([...knowledgeLinks(text)]).toEqual([
      {
        index: 4,
        raw: "[[Auth/Rules.md#Policy|the policy]]",
        target: "Auth/Rules.md",
        label: "the policy",
      },
      { index: text.lastIndexOf("[[Setup]]"), raw: "[[Setup]]", target: "Setup", label: "Setup" },
    ]);
  });

  it("lists each prose target once and skips code and links", () => {
    const markdown = [
      "# Uses [[Auth Rules]]",
      "- [[Setup]] and **[[setup.md|again]]**",
      "`[[Inline]]` [see [[Linked]]](https://example.org/a)",
      "```md\n[[Fenced]]\n```",
      "~~~\n[[Tilde]]\n~~~",
      "\n    [[Indented]]\n",
      "Finally [[Zones]].",
    ].join("\n");
    expect(knowledgeLinkTargets(markdown)).toEqual(["Auth Rules", "Setup", "Zones"]);
  });
});
