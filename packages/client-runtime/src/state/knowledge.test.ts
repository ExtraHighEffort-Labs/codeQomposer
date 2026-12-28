import { EnvironmentId, ProjectId, RunId, type KnowledgeNote } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  changeKnowledge,
  composerNotes,
  scopedKnowledge,
  knowledgeReceiptPages,
  sourceExcerpt,
} from "./knowledge.ts";

function note(title: string, pinned = false): KnowledgeNote {
  return { id: `vault/${title}.md`, title, pinned, modifiedAt: 1, links: [], summary: "" };
}

describe("knowledge in composer drafts", () => {
  const rules = note("Rules", true);
  const auth = note("Auth");
  const other = note("Other");
  const notes = [rules, auth, other];
  const project = { projectId: ProjectId.make("a"), environmentId: EnvironmentId.make("here") };

  it("attaches only the notes the user picked and keeps their removals", () => {
    const untouched = composerNotes(notes, undefined);
    expect(untouched.attached).toEqual([]);
    expect(untouched.remaining).toEqual(notes);
    expect(untouched.selection).toEqual({ include: [], exclude: [] });

    const picked = changeKnowledge(changeKnowledge(undefined, other.id, true), rules.id, true);
    expect(composerNotes(notes, picked)).toEqual({
      attached: [other, rules],
      remaining: [auth],
      selection: { include: [other.id, rules.id], exclude: [] },
    });

    const removed = changeKnowledge(picked, rules.id, false);
    expect(composerNotes(notes, removed)).toEqual({
      attached: [other],
      remaining: [rules, auth],
      selection: { include: [other.id], exclude: [rules.id] },
    });
    expect(changeKnowledge(removed, rules.id, true)).toEqual(picked);
  });

  it("drops the suggestions an older draft saved after the user's own picks", () => {
    const draft = {
      ...project,
      selection: { include: [other.id, rules.id, auth.id], explicitCount: 1, exclude: [] },
    };
    const choices = scopedKnowledge(draft, project);
    expect(choices).toEqual({ include: [other.id], exclude: [] });
    expect(changeKnowledge(choices, auth.id, true)).toEqual({
      include: [other.id, auth.id],
      exclude: [],
    });
    expect(
      scopedKnowledge(
        { ...project, selection: { include: [auth.id], explicitCount: 0, exclude: [rules.id] } },
        project,
      ),
    ).toEqual({ include: [], exclude: [rules.id] });
  });

  it("never reuses draft selections after moving to another project or host", () => {
    const draft = { ...project, selection: { include: [rules.id], exclude: [other.id] } };
    expect(scopedKnowledge(draft, project)).toBe(draft.selection);
    expect(scopedKnowledge(draft, { ...project, projectId: ProjectId.make("b") })).toBeUndefined();
    expect(
      scopedKnowledge(draft, { ...project, environmentId: EnvironmentId.make("there") }),
    ).toBeUndefined();
  });
});

it("loads older Sources in shared pages without dropping or duplicating a run", () => {
  const ids = Array.from({ length: 135 }, (_, i) => RunId.make("run-" + i));
  const { latest, older } = knowledgeReceiptPages(new Set(ids));
  expect(latest).toEqual(ids.slice(71));
  expect(older.get(ids[70]!)).toBe(older.get(ids[7]!));
  expect(older.get(ids[70]!)).toEqual(ids.slice(7, 71));
  expect(older.get(ids[0]!)).toEqual(ids.slice(0, 7));
  expect(older.has(ids[71]!)).toBe(false);
  expect(sourceExcerpt("Setup", "# Setup\n\nSee [[Auth/Rules|the login guide]].")).toBe(
    "See the login guide.",
  );
});
