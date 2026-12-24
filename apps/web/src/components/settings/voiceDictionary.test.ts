import { describe, expect, it } from "vite-plus/test";

import {
  DICTIONARY_LIMIT,
  dictionaryAliasProblem,
  dictionaryTermProblem,
  draftDictionaryTerms,
} from "./voiceDictionary";

const words = [{ term: "O'Reilly", aliases: ["Oh Really"] }];

describe("dictionary drafts", () => {
  it("adds only the terms that are new, once each", () => {
    expect(draftDictionaryTerms(words, "Kubernetes,  kubernetes\no'reilly, Two   words")).toEqual([
      "Kubernetes",
      "Two words",
    ]);
  });

  it.each([
    ["", null],
    ["Kubernetes, O'Reilly", null],
    ["oh really", { kind: "already-here", term: "oh really" }],
    ["x".repeat(51), { kind: "too-long", term: "x".repeat(51) }],
  ])("explains why %j cannot be added", (draft, problem) => {
    expect(dictionaryTermProblem(words, draft)).toEqual(problem);
  });

  it("says when a dictionary is full", () => {
    const full = Array.from({ length: DICTIONARY_LIMIT }, (_, index) => ({
      term: `Term ${index}`,
      aliases: [],
    }));
    expect(dictionaryTermProblem(full, "One more")).toEqual({
      kind: "full",
      count: DICTIONARY_LIMIT,
    });
  });

  it("refuses an alias that another entry already uses", () => {
    expect(dictionaryAliasProblem(words, "OH REALLY")).toEqual({
      kind: "already-here",
      term: "OH REALLY",
    });
    expect(dictionaryAliasProblem(words, "O Riley")).toBeNull();
  });
});
