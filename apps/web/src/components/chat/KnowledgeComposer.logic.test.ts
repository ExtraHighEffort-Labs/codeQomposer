import { EnvironmentId, ProjectId, type KnowledgeNote } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { changeKnowledge, composerNotes, scopedKnowledge } from "./KnowledgeComposer.logic";

function note(title: string, pinned = false): KnowledgeNote {
  return { id: `vault/${title}.md`, title, pinned, modifiedAt: 1, links: [], summary: "" };
}

describe("knowledge in composer drafts", () => {
  const rules = note("Rules", true);
  const auth = note("Auth");
  const other = note("Other");
  const notes = [rules, auth, other];
  const lookup = {
    map: "",
    mapTokens: 0,
    pins: [{ note: rules, snippet: "private" }],
    matches: [{ note: auth, snippet: "private" }],
  };

  it("supersedes suggestions without restoring removed notes or losing explicit choices", () => {
    const initial = composerNotes(notes, undefined, true, lookup);
    expect(initial.selection).toEqual({ include: [rules.id, auth.id], exclude: [] });
    const removed = changeKnowledge(undefined, rules.id, false);
    const allRemoved = changeKnowledge(removed, auth.id, false);
    expect(composerNotes(notes, allRemoved, true, lookup).selection).toEqual({
      include: [],
      exclude: [rules.id, auth.id],
    });
    const manual = changeKnowledge(removed, other.id, true);
    expect(composerNotes(notes, manual, true, null).selection).toEqual({
      include: [other.id],
      exclude: [rules.id],
    });
    const restored = changeKnowledge(manual, rules.id, true);
    expect(composerNotes(notes, restored, true, lookup).selection).toEqual({
      include: [other.id, rules.id, auth.id],
      exclude: [],
    });
    expect(composerNotes(notes, undefined, false, lookup).attached).toEqual([]);
  });

  it("never reuses draft selections after moving to another project or host", () => {
    const project = { projectId: ProjectId.make("a"), environmentId: EnvironmentId.make("here") };
    const draft = { ...project, selection: { include: [rules.id], exclude: [other.id] } };
    expect(scopedKnowledge(draft, project)).toBe(draft.selection);
    expect(scopedKnowledge(draft, { ...project, projectId: ProjectId.make("b") })).toBeUndefined();
    expect(
      scopedKnowledge(draft, { ...project, environmentId: EnvironmentId.make("there") }),
    ).toBeUndefined();
  });
});
