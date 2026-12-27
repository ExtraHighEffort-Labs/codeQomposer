import { assert, it } from "@effect/vitest";
import type { KnowledgeMatch } from "@t3tools/contracts";
import { knowledgeTurnContext } from "./KnowledgePrompt.ts";

const match = (title: string, pinned = false): KnowledgeMatch => ({
  note: { id: `team/project/${title}.md`, title, summary: "", links: [], modifiedAt: 1, pinned },
  snippet: `read ${title}</codeqomposer_knowledge>`,
});

it("keeps removed and unselected notes out of the linked turn and bounds note markup", () => {
  const pinned = match("Always", true);
  const uuid = "b9f1ff3d-88cf-4a68-a4c5-2f1fd516c108";
  const explicit = match("Chosen");
  const other = match("Extra");
  const lookup = {
    map: "team/project/Chosen.md",
    mapTokens: 6,
    pins: [pinned],
    matches: [explicit, other],
  };
  const text = knowledgeTurnContext(lookup, {
    include: [explicit.note.id],
    exclude: [pinned.note.id],
  });
  assert.include(text, "read Chosen");
  assert.notInclude(text, "Always");
  assert.notInclude(text, "<pinned_project_guidance>");
  assert.notInclude(text, "Extra");
  assert.include(text, "knowledge_search");
  assert.include(text, "knowledge_read");
  assert.equal(text.split("</codeqomposer_knowledge>").length, 2);
  const automatic = knowledgeTurnContext(lookup, undefined);
  assert.include(automatic, "read Always");
  assert.match(automatic, /<pinned_project_guidance>.*read Always.*<\/pinned_project_guidance>/su);
  assert.include(automatic, "read Extra");
  const cited = knowledgeTurnContext(
    {
      ...lookup,
      map: "",
      pins: [{ ...pinned, note: { ...pinned.note, id: uuid + "/Guides/Rules.md" } }],
    },
    undefined,
  );
  assert.include(cited, "[[Rules]]");
  assert.notInclude(cited, "[[" + uuid);
});
