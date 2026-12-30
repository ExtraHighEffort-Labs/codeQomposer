import { assert, it } from "@effect/vitest";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import {
  knowledgeQuery,
  makeKnowledgeDelivery,
  ROLE_MEMORY_INSTRUCTIONS,
  ROLE_MEMORY_NEARLY_FULL,
} from "./KnowledgeDelivery.ts";
import * as Search from "./KnowledgeSearch.ts";

const note = (title: string, modifiedAt = 1) => ({
  note: {
    id: "project/" + title + ".md",
    title,
    summary: "",
    links: [],
    modifiedAt,
    pinned: false,
  },
  snippet: "guidance for " + title,
});

it("replays Knowledge only on a changed note, topic, session or compaction after successful delivery", () => {
  const prepare = makeKnowledgeDelivery();
  const rules = note("Rules");
  const checkout = note("Checkout");
  const shipping = note("Shipping");
  const input = {
    projectId: "project",
    threadId: "lead",
    providerThreadId: "provider",
    lookup: { map: "project notes", mapTokens: 4, pins: [rules], matches: [checkout] },
  };
  const initial = prepare(input);
  assert.include(initial.context(null), "guidance for Checkout");
  assert.include(prepare(input).context(null), "guidance for Rules");
  initial.accepted(null);
  const bound = prepare(input);
  assert.equal(bound.context("native"), "");
  bound.accepted("native");
  const shifted = { ...input, lookup: { ...input.lookup, matches: [shipping, checkout] } };
  const delta = prepare(shifted);
  assert.include(delta.context("native"), "guidance for Shipping");
  assert.notInclude(delta.context("native"), "guidance for Checkout");
  assert.notInclude(delta.context("native"), "project notes");
  delta.accepted("native");
  assert.equal(prepare(shifted).context("native"), "");
  const edited = prepare({ ...shifted, lookup: { ...shifted.lookup, pins: [note("Rules", 2)] } });
  assert.include(edited.context("native"), "guidance for Rules");
  assert.notInclude(edited.context("native"), "guidance for Shipping");
  const suggestions = prepare({
    ...input,
    selection: { include: [rules.note.id, checkout.note.id], exclude: [], explicitCount: 0 },
  });
  assert.equal(suggestions.context("native"), "");
  const explicit = prepare({
    ...input,
    selection: { include: [checkout.note.id], exclude: [rules.note.id] },
  });
  assert.include(explicit.context("native"), "guidance for Checkout");
  assert.notInclude(explicit.context("native"), "guidance for Rules");
  assert.include(prepare(input).context("different"), "guidance for Rules");
  assert.include(prepare({ ...input, threadId: "worker" }).context("native"), "guidance for Rules");
  const compacted = { ...input, compaction: "summary-1" };
  const resumed = prepare(compacted);
  assert.include(resumed.context("native"), "guidance for Checkout");
  resumed.accepted("native");
  assert.equal(prepare(compacted).context("native"), "");
  assert.include(prepare({ ...compacted, fresh: true }).context("native"), "guidance for Checkout");
  assert.include(
    knowledgeQuery("continue", { title: "Checkout", scope: ["src/cart"], task: "Change button" }),
    "src/cart",
  );
});

it("delivers the expanded pinned excerpt even after sending a suggestion of the same revision", () => {
  const prepare = makeKnowledgeDelivery();
  const suggestion = { ...note("Orchard"), revision: "orchard-1" };
  const pin = {
    ...suggestion,
    note: { ...suggestion.note, pinned: true },
    snippet: suggestion.snippet + "\nAdditional guidance from the pinned note.",
  };
  const input = {
    projectId: "project",
    threadId: "lead",
    providerThreadId: "provider",
    lookup: { map: "project notes", mapTokens: 4, pins: [], matches: [suggestion] },
  };
  prepare(input).accepted("native");
  const pinned = { ...input, lookup: { ...input.lookup, pins: [pin], matches: [] } };
  const expanded = prepare(pinned);
  assert.include(expanded.context("native"), pin.snippet);
  assert.notInclude(expanded.context("native"), "project notes");
  const receipt = expanded.accepted("native");
  assert.deepEqual(
    receipt.notes.map(({ via, snippet }) => [via, snippet]),
    [["pinned", pin.snippet]],
  );
  assert.equal(prepare(pinned).context("native"), "");
  prepare(input).accepted("native");
  assert.equal(prepare(pinned).context("native"), "");
});

it("sends another section of a delivered note but keeps a map whose notes are unchanged", () => {
  const prepare = makeKnowledgeDelivery();
  const guide = { ...note("Guide"), revision: "guide-1" };
  const passage = (text: string, from: number) => ({
    ...guide,
    snippet: text,
    passages: [{ from, to: from + text.length, text }],
  });
  const input = {
    projectId: "project",
    threadId: "lead",
    providerThreadId: "provider",
    lookup: {
      map: "guide first",
      mapKey: "notes-1",
      mapTokens: 4,
      pins: [],
      matches: [passage("Deploy steps", 40)],
    },
  };
  const send = (change: Partial<typeof input.lookup>, compaction?: string) => {
    const turn = prepare({ ...input, compaction, lookup: { ...input.lookup, ...change } });
    const text = turn.context("native");
    turn.accepted("native");
    return text;
  };
  assert.include(send({}), "guide first");
  assert.equal(send({ map: "guide last" }), "");
  const rollback = { matches: [passage("Rollback steps", 900)] };
  const next = send({ ...rollback, map: "guide last" });
  assert.include(next, "Rollback steps");
  assert.notInclude(next, "guide last");
  assert.equal(send(rollback), "");
  assert.equal(send({}), "");
  assert.include(send({ mapKey: "notes-2", map: "a new note" }), "a new note");
  assert.include(send({ mapKey: "notes-2", map: "guide last" }, "summary-1"), "guide last");
});

it("sends a passage of a delivered note once, wherever it sits in the note", () => {
  const filler = (words: string, count: number) => (words + ".\n\n").repeat(count);
  const text =
    "## Alpha\n\n" +
    filler("The alpha line covers intake", 50) +
    "## Beta\n\n" +
    filler("The beta line covers returns", 50) +
    "## Yard\n\nzebrafish tanks\n\n" +
    filler("Ordinary yard notes", 55) +
    "walrus pool\n";
  const source = {
    title: "Guide",
    text,
    index: Search.indexNote({
      title: "Guide",
      path: "Guide.md",
      summary: "",
      links: [],
      header: "",
      text,
      body: 0,
    }),
  };
  const prepare = makeKnowledgeDelivery();
  const guide = { ...note("Guide").note };
  const turn = (query: string, limit: number, runs: readonly { status: "rolled_back" }[] = []) => {
    const [hit] = Search.searchNotes([source], query);
    const match = { note: guide, revision: "guide-1", ...Search.excerptNote(source, hit!, limit) };
    const plan = prepare({
      projectId: "project",
      threadId: "lead",
      providerThreadId: "provider",
      lookup: { map: "", mapTokens: 0, pins: [], matches: [match] },
      runs,
    });
    const sent = plan.context("native");
    const { notes } = plan.accepted("native");
    assert.equal(notes.length, sent ? 1 : 0);
    if (sent) assert.include(sent, notes[0]!.snippet!);
    return sent;
  };
  assert.notInclude(turn("alpha", 1600), "beta line");
  const second = turn("alpha alpha beta", 1600);
  assert.include(second, "beta line");
  assert.notInclude(second, "alpha line");
  assert.equal(turn("alpha alpha beta", 1600), "");

  const early = turn("zebrafish", 600);
  assert.include(early, "zebrafish tanks");
  assert.notInclude(early, "walrus pool");
  assert.include(turn("walrus", 600), "walrus pool");
  assert.equal(turn("walrus", 600), "");
  assert.equal(turn("zebrafish", 600), "");
  assert.include(turn("walrus", 600, [{ status: "rolled_back" }]), "walrus pool");
});

it("receipts only what was sent and resends notes without the map when the scope changes", () => {
  const prepare = makeKnowledgeDelivery();
  const rules = { ...note("Rules"), revision: "rules-1" };
  const checkout = {
    ...note("Checkout"),
    snippet: "---\ntitle: Checkout\n---\n" + "c".repeat(300),
    revision: "checkout-1",
  };
  const shipping = { ...note("Shipping"), revision: "shipping-1" };
  const input = {
    projectId: "project",
    threadId: "lead",
    providerThreadId: "provider",
    lookup: { map: "project notes", mapTokens: 4, pins: [rules], matches: [checkout, shipping] },
    scopeKey: { specVersion: 1, roleId: "reviewer" },
  };
  const first = prepare({ ...input, selection: { include: [checkout.note.id], exclude: [] } });
  const sent = first.context("native");
  assert.include(sent, "guidance for Shipping");
  assert.deepEqual(first.accepted("native"), {
    notes: [
      {
        noteId: rules.note.id,
        title: "Rules",
        revision: "rules-1",
        citation: "[[Rules]]",
        via: "pinned",
        snippet: "guidance for Rules",
      },
      {
        noteId: checkout.note.id,
        title: "Checkout",
        revision: "checkout-1",
        citation: "[[Checkout]]",
        via: "explicit",
        snippet: "c".repeat(240),
      },
      {
        noteId: shipping.note.id,
        title: "Shipping",
        revision: "shipping-1",
        citation: "[[Shipping]]",
        via: "auto",
        snippet: "guidance for Shipping",
      },
    ],
    mapTokens: 4,
    deliveredTokens: estimateTextTokens(sent),
    roleId: "reviewer",
  });

  const touched = { ...rules, note: { ...rules.note, modifiedAt: 2 } };
  const repeat = prepare({ ...input, lookup: { ...input.lookup, pins: [touched] } });
  assert.equal(repeat.context("native"), "");
  assert.deepEqual(repeat.accepted("native"), {
    notes: [],
    mapTokens: 0,
    deliveredTokens: 0,
    roleId: "reviewer",
  });

  for (const scopeKey of [
    { specVersion: 2, roleId: "reviewer" },
    { specVersion: 2, specArtifactVersion: 3, roleId: "reviewer" },
    { specVersion: 2, specArtifactVersion: 3, roleId: "implementer" },
  ]) {
    const scoped = prepare({ ...input, scopeKey });
    const text = scoped.context("native");
    assert.include(text, "guidance for Rules");
    assert.notInclude(text, "project notes");
    const receipt = scoped.accepted("native");
    assert.equal(receipt.notes.length, 3);
    assert.equal(receipt.mapTokens, 0);
    assert.equal(receipt.deliveredTokens, estimateTextTokens(text));
    assert.equal(prepare({ ...input, scopeKey }).context("native"), "");
  }

  const worker = prepare({ ...input, threadId: "worker", specNotes: [shipping] });
  assert.notInclude(worker.context("worker-native"), shipping.snippet);
  assert.deepEqual(
    worker
      .accepted("worker-native")
      .notes.filter((n) => n.noteId === shipping.note.id)
      .map((n) => n.via),
    ["explicit"],
  );

  const older = prepare({
    ...input,
    threadId: "older-client",
    selection: { include: [rules.note.id, checkout.note.id], exclude: [], explicitCount: 0 },
  });
  assert.notInclude(older.context("native"), "guidance for Shipping");
  assert.deepEqual(
    older.accepted("native").notes.map(({ via }) => via),
    ["pinned", "auto"],
  );
});

it("asks a role to save its memory once per session, again when nearly full or after compaction", () => {
  const prepare = makeKnowledgeDelivery();
  const rules = { ...note("Rules"), revision: "rules-1" };
  const input = {
    projectId: "project",
    threadId: "role",
    providerThreadId: "provider",
    lookup: { map: "project notes", mapTokens: 4, pins: [rules], matches: [] },
    scopeKey: { roleId: "implementer", roleRevision: 1 },
    memory: { usedTokens: 10, maxTokens: 100 },
  };
  const send = (change: Partial<Parameters<typeof prepare>[0]>) => {
    const turn = prepare({ ...input, ...change });
    const text = turn.context("native");
    turn.accepted("native");
    return text;
  };
  assert.notInclude(send({ threadId: "ordinary", memory: undefined }), ROLE_MEMORY_INSTRUCTIONS);

  const first = send({});
  assert.include(first, ROLE_MEMORY_INSTRUCTIONS);
  assert.notInclude(first, ROLE_MEMORY_NEARLY_FULL);
  assert.equal(send({}), "");
  // A turn that can't write, such as a plan, neither asks nor forgets that the role was told.
  assert.equal(send({ memory: undefined }), "");
  assert.equal(send({ memory: { usedTokens: 60, maxTokens: null } }), "");

  const full = { memory: { usedTokens: 70, maxTokens: 100 } };
  const warned = send(full);
  assert.include(warned, ROLE_MEMORY_NEARLY_FULL);
  assert.notInclude(warned, "guidance for Rules");
  assert.equal(send(full), "");

  const compacted = send({ compaction: "summary-1" });
  assert.include(compacted, ROLE_MEMORY_INSTRUCTIONS);
  assert.include(compacted, "guidance for Rules");
  assert.equal(send({ compaction: "summary-1" }), "");

  const edited = { compaction: "summary-1", scopeKey: { roleId: "implementer", roleRevision: 2 } };
  assert.include(send(edited), "guidance for Rules");
  assert.equal(send(edited), "");
});
