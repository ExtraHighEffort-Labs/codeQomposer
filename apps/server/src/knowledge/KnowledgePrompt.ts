import {
  knowledgeCitation,
  type KnowledgeLookup,
  type KnowledgeMatch,
  type KnowledgeSelection,
} from "@t3tools/contracts";
import { KNOWLEDGE_ROUTING_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";

export function knowledgeTurnContext(
  lookup: KnowledgeLookup,
  selection: KnowledgeSelection | undefined,
) {
  const excluded = new Set(selection?.exclude);
  const included = selection && new Set(selection.include);
  const render = ({ note, snippet }: KnowledgeMatch) =>
    [`${knowledgeCitation(note.id)} ${note.title}`, snippet].join("\n");
  const pinned = lookup.pins.filter(({ note }) => !excluded.has(note.id));
  const matches = lookup.matches.filter(
    ({ note }) => !excluded.has(note.id) && (!included || included.has(note.id)),
  );
  const section = (tag: string, items: readonly string[]) => {
    const body = items.filter(Boolean).join("\n\n").replaceAll("<", "&lt;");
    return body ? [`<${tag}>`, body, `</${tag}>`] : [];
  };
  return [
    KNOWLEDGE_ROUTING_INSTRUCTIONS,
    "<codeqomposer_knowledge>",
    ...section("pinned_project_guidance", pinned.map(render)),
    ...section("note_index", [lookup.map]),
    ...section("reference_notes", matches.map(render)),
    "</codeqomposer_knowledge>",
  ].join("\n");
}
