import type { SpeechCustomWords } from "@t3tools/contracts";

export const DICTIONARY_LIMIT = 100;
const TERM_LIMIT = 50;

export type DictionaryProblem =
  | { readonly kind: "too-long"; readonly term: string }
  | { readonly kind: "already-here"; readonly term: string }
  | { readonly kind: "full"; readonly count: number };

export const normalizeDictionaryTerm = (value: string) =>
  value.replace(/\s+/g, " ").trim().normalize("NFC");

const spellingsOf = (words: SpeechCustomWords) =>
  new Set(
    words.flatMap(({ term, aliases }) =>
      [term, ...aliases].map((spelling) => spelling.toLocaleLowerCase()),
    ),
  );

const typedTerms = (draft: string) =>
  draft.split(/[,\n]/).map(normalizeDictionaryTerm).filter(Boolean);

/** The terms in a comma-separated draft that the dictionary does not have yet. */
export function draftDictionaryTerms(words: SpeechCustomWords, draft: string): string[] {
  const seen = spellingsOf(words);
  return typedTerms(draft).filter((term) => {
    const key = term.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Why a draft cannot be added. Terms that are already here only matter when nothing is new. */
export function dictionaryTermProblem(
  words: SpeechCustomWords,
  draft: string,
): DictionaryProblem | null {
  const terms = draftDictionaryTerms(words, draft);
  const tooLong = terms.find((term) => term.length > TERM_LIMIT);
  if (tooLong !== undefined) return { kind: "too-long", term: tooLong };
  const [first] = typedTerms(draft);
  if (terms.length === 0 && first !== undefined) return { kind: "already-here", term: first };
  if (words.length + terms.length > DICTIONARY_LIMIT) return { kind: "full", count: words.length };
  return null;
}

export function dictionaryAliasProblem(
  words: SpeechCustomWords,
  draft: string,
): DictionaryProblem | null {
  const alias = normalizeDictionaryTerm(draft);
  if (alias.length > TERM_LIMIT) return { kind: "too-long", term: alias };
  return spellingsOf(words).has(alias.toLocaleLowerCase())
    ? { kind: "already-here", term: alias }
    : null;
}
