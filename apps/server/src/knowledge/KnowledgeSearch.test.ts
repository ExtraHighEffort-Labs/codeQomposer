import { expect, it } from "@effect/vitest";

import * as Search from "./KnowledgeSearch.ts";

const note = (title: string, content: string, path = title + ".md") => {
  const { header, body } = Search.splitFrontmatter(content);
  const index = Search.indexNote({
    title,
    path,
    summary: "",
    links: [],
    header,
    text: content,
    body,
  });
  return { title, text: content, index };
};
const filler = (words: string, length: number) =>
  (words + ".\n\n").repeat(Math.ceil(length / (words.length + 3)));
const find = (notes: readonly Search.Searchable[], query: string, limit = 600) =>
  Search.searchNotes(notes, query).map((hit) => ({
    title: notes[hit.note]!.title,
    ...Search.excerptNote(notes[hit.note]!, hit, limit),
  }));

it("splits a whole note at real headings and keeps every character at its own offset", () => {
  const content =
    "\uFEFF---\r\ntitle: Guide\r\n---\r\nIntro\r\n# Guide\r\n```sh\r\n# not a heading\r\n```\r\n" +
    "## Deploy ##\r\n" +
    filler("Ship the release 😀", 5000) +
    "### Rollback\r\nRestore.\r\n# Appendix\r\nEnd";
  const { header, body } = Search.splitFrontmatter(content);
  expect(header).toBe("title: Guide\r\n");
  const chunks = [...Search.chunkNote(content, body)];
  expect(chunks.map(({ start, end }) => content.slice(start, end)).join("")).toBe(
    content.slice(body),
  );
  expect(Math.max(...chunks.map((chunk) => chunk.end - chunk.body))).toBeLessThanOrEqual(1600);
  expect([...new Set(chunks.map(({ path }) => path.join(" > ")))]).toEqual([
    "",
    "Guide",
    "Guide > Deploy",
    "Guide > Deploy > Rollback",
    "Appendix",
  ]);
});

it.each([
  ["cached caching caches", "cache", true],
  ["policies", "policy", true],
  ["retried retrying retries", "retry", true],
  ["planned planning plans", "plan", true],
  ["added adding", "add", true],
  ["uses used using", "use", true],
  ["types typed typing", "type", true],
  ["agrees agreed agreeing", "agree", true],
  ["dies died dying", "die", true],
  ["needed needing", "need", true],
  ["tries tried trying", "try", true],
  ["idled idling", "idle", true],
  ["going", "go", true],
  ["string", "str", false],
  ["notes", "not", false],
  ["status", "stat", false],
  ["CQ-267", "CQ-268", false],
])("matches %s with %s: %s", (forms, query, matches) => {
  for (const form of forms.split(" ")) {
    const [whole] = Search.termsOf(form).keys();
    const [wanted] = Search.termsOf(query).keys();
    expect(whole === wanted).toBe(matches);
  }
});

it("finds the right section far into a long note and prefers exact identifiers", () => {
  const long = note(
    "Findings",
    "# Findings\n\n" +
      filler("The nightly report lists ordinary progress", 40_000) +
      "## Backlog\n\n### CQ-266 · One chat per role\n\nDrop the cadence setting.\n\n" +
      "### CQ-267 · Working memory\n\nKeep lasting decisions in a note at src/roles/RoleMemory.ts.\n\n" +
      "### CQ-268 · Retrieval\n\nRank sections of long notes.\n",
  );
  const other = note("Tickets", "CQ is the prefix and 267 tickets are open.");
  const notes = [other, long];
  for (const query of ["CQ-267", "roles/RoleMemory.ts", "keeping a lasting decision"]) {
    const [first] = find(notes, query);
    expect(first?.title).toBe("Findings");
    expect(first?.snippet).toBe(
      "Backlog > CQ-267 · Working memory\n" +
        "Keep lasting decisions in a note at src/roles/RoleMemory.ts.",
    );
  }
  expect(find(notes, "checkoutFlow")).toEqual([]);
});

it.each([
  ["a repeated heading", "## Update\n\nzebra\n\n## Update\n\nbilling cycles\n", "Update\nzebra"],
  [
    "a repeated heading under one parent",
    "# Log\n\n### Notes\n\nzebra\n\n### Notes\n\nbilling cycles\n",
    "Log > Notes\nzebra",
  ],
  ["text before the first heading", "zebra\n\n# Billing\n\nbilling cycles\n", "zebra"],
  [
    "a subsection",
    "## Update\n\nzebra\n\n### Detail\n\nstripes\n\n## Update\n\nbilling cycles\n",
    "Update\nzebra\n\n### Detail\n\nstripes",
  ],
])("ends an excerpt where its own section ends: %s", (_, content, snippet) => {
  expect(find([note("Guide", content)], "zebra")[0]?.snippet).toBe(snippet);
});

it.each([
  ["Korean words with particles", "서버를 재시작한다.", "서버", "서비스를 멈춘다."],
  ["Japanese long vowels", "サーバーを再起動する。", "サーバー", "スーパーへ行く。"],
  ["Japanese in decomposed form", "バグを直す。".normalize("NFD"), "バグ", "ハクを直す。"],
])("finds %s", (_, content, query, unrelated) => {
  const notes = [note("Match", content), note("Other", unrelated)];
  const [first] = Search.searchNotes(notes, query);
  expect(first?.note).toBe(0);
  const other = Search.searchNotes([notes[1]!], query, true);
  expect(other.filter(({ relevant }) => relevant)).toEqual([]);
});

it("keeps excerpts within the limit, on whole characters, around the matching text", () => {
  const emoji = note("Emoji", "😀".repeat(900) + " harvest " + "😀".repeat(900));
  const two = note(
    "Orchard",
    "# Orchard\n\n## Spring\n\nPrune the apricot trees.\n\n## Rules\n\n" +
      filler("Unrelated bylaws", 4000) +
      "## Autumn\n\nStore the apricot jam.\n",
  );
  for (const limit of [128, 600, 1600]) {
    for (const source of [emoji, two]) {
      const query = source === emoji ? "harvest" : "apricot";
      const [found] = find([source], query, limit);
      expect(found?.snippet.length).toBeLessThanOrEqual(limit);
      expect(found?.snippet.isWellFormed()).toBe(true);
      expect(found?.snippet).toContain(query);
    }
  }
  expect(find([two], "apricot", 1600)[0]?.snippet).toBe(
    "Spring\nPrune the apricot trees.\n…\nAutumn\nStore the apricot jam.",
  );
  expect(find([two], "orchard", 20)[0]?.snippet).toBe(two.text.slice(0, 20));
});

it("suggests a note unasked only when it covers what the prompt is about", () => {
  const notes = [
    note("Checkout", "# Checkout\n\nReturns use the original discount.\n"),
    note("Release", "# Release\n\nRun the tests again and fix what they find, then continue.\n"),
    ...Array.from({ length: 40 }, (_, i) => note("Log " + i, "Reviewed the daily report.")),
  ];
  const suggested = (query: string) =>
    Search.searchNotes(notes, query, true)
      .filter(({ relevant }) => relevant)
      .map((hit) => notes[hit.note]!.title);
  expect(suggested("continue")).toEqual([]);
  expect(suggested("ok, please fix it and run that again")).toEqual([]);
  expect(suggested("Paint the bicycle, sand the table and find a lamp for the hallway")).toEqual(
    [],
  );
  expect(suggested("Change the checkout button so the label is shorter on phones")).toEqual([
    "Checkout",
  ]);
  expect(suggested("discounts on returned items")).toEqual(["Checkout"]);
});
