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
    const designs = ["ui", "lead"].map((name, at) => ({
      id: "cq-internal/designs/" + name + "/design-" + at + ".md",
      title: "Design D2 · " + name,
      design: {
        threadId: ThreadId.make(name),
        snapshotId: "00000000-0000-4000-8000-00000000000" + at,
        number: 2,
        approved: false,
      },
    }));
    const [ui, lead] = designs as [(typeof designs)[0], (typeof designs)[0]];
    const inLead = (notes: typeof designs, own?: { id: string; number: number; name: string }[]) =>
      noteIndex(notes, ThreadId.make("lead"), own);
    const own = { id: lead.design.snapshotId, number: 2, name: "lead" };
    const copy = { id: ui.design.snapshotId, number: 3, name: "ui" };
    const other = { ...lead, title: "Design D3 · other", design: { ...lead.design, number: 3 } };
    // A number alone names a design only when the chat's own numbers leave one it can mean.
    expect(resolveNoteLink(inLead([lead], [own]), "Design D2")).toBe(lead.id);
    expect(resolveNoteLink(inLead([ui], [copy]), "Design D3")).toBe(ui.id);
    expect(resolveNoteLink(inLead([ui], [copy]), "Design D3 · ui")).toBe(ui.id);
    expect(resolveNoteLink(inLead([ui, other], [copy]), "Design D3")).toBeUndefined();
    expect(resolveNoteLink(inLead([other], [copy]), "Design D3")).toBeUndefined();
    expect(resolveNoteLink(inLead(designs, [own]), "Design D2")).toBeUndefined();
    expect(resolveNoteLink(inLead([ui]), "Design D2")).toBeUndefined();
    expect(resolveNoteLink(inLead(designs), "Design D2 · ui")).toBe(ui.id);
    expect(resolveNoteLink(inLead(designs), "design-0")).toBe(ui.id);
    expect(resolveNoteLink(inLead([{ ...ui, title: "Design D2" }]), "Design D2")).toBeUndefined();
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
