import type {
  KnowledgeLookup,
  KnowledgeNote,
  KnowledgeSelection,
  ScopedProjectRef,
} from "@t3tools/contracts";
import type { ComposerKnowledge } from "../../composerDraftStore";

export function scopedKnowledge(
  draft: ComposerKnowledge | undefined,
  project: ScopedProjectRef,
): KnowledgeSelection | undefined {
  return draft?.environmentId === project.environmentId && draft.projectId === project.projectId
    ? draft.selection
    : undefined;
}

export function changeKnowledge(
  current: KnowledgeSelection | undefined,
  id: string,
  attach: boolean,
): KnowledgeSelection {
  const include = current?.include.filter((other) => other !== id) ?? [];
  const exclude = current?.exclude.filter((other) => other !== id) ?? [];
  if (attach) include.push(id);
  else exclude.push(id);
  return { include, exclude };
}

export function composerNotes(
  notes: readonly KnowledgeNote[],
  choices: KnowledgeSelection | undefined,
  automatic: boolean,
  lookup: KnowledgeLookup | null,
) {
  const available = new Map(notes.map((note) => [note.id, note]));
  const excluded = new Set(choices?.exclude);
  const attached = new Map<string, KnowledgeNote>();
  function add(note: KnowledgeNote | undefined) {
    if (note && !excluded.has(note.id) && attached.size < 64) attached.set(note.id, note);
  }
  for (const id of choices?.include ?? []) add(available.get(id));
  if (automatic) {
    for (const note of notes) if (note.pinned) add(note);
    for (const match of lookup?.pins ?? []) add(match.note);
    for (const match of lookup?.matches ?? []) add(match.note);
  }
  return {
    attached: [...attached.values()],
    remaining: notes.filter((note) => !attached.has(note.id)),
    selection: { include: [...attached.keys()], exclude: [...excluded] },
  };
}

export function filterKnowledgeNotes(notes: readonly KnowledgeNote[], query: string) {
  const term = query.trim().normalize("NFC").toLowerCase();
  return term
    ? notes.filter((note) =>
        `${note.title} ${note.id}`.normalize("NFC").toLowerCase().includes(term),
      )
    : notes;
}
