import { textPageEnd } from "../mcp/resultPages.ts";

/** A passage of a note. `start` includes its heading line and `body` is where the text begins. */
interface Chunk {
  readonly start: number;
  readonly body: number;
  readonly end: number;
  /** The level of the heading above this text, or 0 before the first heading. */
  readonly level: number;
  readonly path: readonly string[];
}

/** Term hashes and their counts, for the note's own fields first and then for each chunk. */
export interface NoteIndex {
  readonly chunks: readonly Chunk[];
  readonly terms: Uint32Array;
  readonly counts: Uint8Array;
  readonly ends: Uint32Array;
  readonly lengths: Uint32Array;
}

export interface Searchable {
  readonly title: string;
  readonly text: string;
  readonly index: NoteIndex;
}

export interface Hit {
  readonly note: number;
  readonly score: number;
  /** False when too little of the query matched to suggest the note unasked. */
  readonly relevant: boolean;
  /** The best matching chunks, strongest first. Empty when only the note's fields matched. */
  readonly chunks: readonly number[];
  readonly weights: ReadonlyMap<number, number>;
}

const HEADER_LIMIT = 16_384;
const CHUNK_MINIMUM = 600;
const CHUNK_LIMIT = 1600;
const QUERY_LIMIT = 8000;
const QUERY_WORDS = 256;
const WORD_LIMIT = 256;

/** Reads optional YAML only near the start, so a stray rule cannot make a long note metadata. */
export function splitFrontmatter(content: string) {
  const start = content.startsWith("\uFEFF") ? 1 : 0;
  const match = /^---\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*\r?$/m.exec(
    content.slice(start, start + HEADER_LIMIT),
  );
  if (match?.index !== 0) return { header: "", body: start };
  return { header: match[1]!, body: start + match[0].length };
}

function* headings(text: string, from: number) {
  let fence = "";
  for (let at = from; at < text.length;) {
    const next = text.indexOf("\n", at);
    const end = next === -1 ? text.length : next + 1;
    const line = text.slice(at, end).trimEnd();
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = "";
    } else if (marker && !(marker[1]!.startsWith("`") && marker[2]!.includes("`"))) {
      fence = marker[1]!;
    } else {
      const heading = /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(line);
      const title = heading?.[2]!.replace(/(?:^|(?<![ \t])[ \t]+)#+$/, "").trim();
      if (title) yield { start: at, end, level: heading![1]!.length, title };
    }
    at = end;
  }
}

export function firstTitle(text: string, from: number) {
  for (const { level, title } of headings(text, from)) if (level === 1) return title;
  return undefined;
}

function lastBreak(text: string, from: number, to: number) {
  const window = text.slice(from, to);
  const paragraph = Math.max(window.lastIndexOf("\n\n") + 2, window.lastIndexOf("\n\r\n") + 3);
  if (paragraph > 2) return from + paragraph;
  const line = window.lastIndexOf("\n") + 1;
  if (line) return from + line;
  const space = window.lastIndexOf(" ") + 1;
  return space ? from + space : undefined;
}

function* splitSection(text: string, section: Chunk): Generator<Chunk> {
  const { end, level, path } = section;
  let { start, body } = section;
  if (!text.slice(start, end).trim()) return;
  while (end - body > CHUNK_LIMIT) {
    const cut =
      lastBreak(text, body + CHUNK_MINIMUM, body + CHUNK_LIMIT) ??
      textPageEnd(text, body, CHUNK_LIMIT);
    yield { start, body, end: cut, level, path };
    start = body = cut;
  }
  yield { start, body, end, level, path };
}

export function* chunkNote(text: string, from = 0): Generator<Chunk> {
  let open: { readonly level: number; readonly title: string }[] = [];
  let start = from;
  let body = from;
  const section = (end: number) => ({
    start,
    body,
    end,
    level: open.at(-1)?.level ?? 0,
    path: open.map(({ title }) => title),
  });
  for (const heading of headings(text, from)) {
    yield* splitSection(text, section(heading.start));
    open = [...open.filter(({ level }) => level < heading.level), heading];
    start = heading.start;
    body = heading.end;
  }
  yield* splitSection(text, section(text.length));
}

/** Folds plurals, -ing and -ed. The results only need to agree with each other, not be words. */
function stem(word: string) {
  if (word.length < 3 || !/^[a-z]+$/.test(word)) return word;
  let root = word;
  if (root.length === 3) return root.replace(/[^aeiou]y$/, (end) => end[0] + "i");
  if (/(?:sse|xe|che|she)s$/.test(root)) root = root.slice(0, -2);
  else if (/[^aeiou]ies$/.test(root) && root.length > 4) root = root.slice(0, -2);
  else if (/[^sui]s$/.test(root)) root = root.slice(0, -1);
  if (/(?:agree|free|antee|decree)d$/.test(root)) root = root.slice(0, -1);
  const suffix = /^(.*[aeiouy].*)(?:ing|(?<!e)ed)$/.exec(root)?.[1];
  if (suffix?.length === 2) {
    // die and dying, use and used, but go and going.
    if (/[^aeiou]y/.test(suffix)) root = suffix[0] + "ie";
    else root = /[aeiou][^aeiou]|[^aeiou][iu]/.test(suffix) ? suffix + "e" : suffix;
  } else if (suffix && suffix.length > 2) {
    if (suffix.length > 3 && /([^aeiouylsz])\1$/.test(suffix)) root = suffix.slice(0, -1);
    else if (/^(?:[^aeiou][aeiouy][^aeiouwxy]|eas|edg|idl|urg)$/.test(suffix)) root = suffix + "e";
    else root = suffix;
  }
  if (root.length > 4 && root.endsWith("e")) root = root.slice(0, -1);
  return root.replace(/(?<=[^aeiou])y$/, "i");
}

const WORD = /[\p{L}\p{M}\p{N}_]+(?:[-./\\][\p{L}\p{M}\p{N}_]+)*/gu;
const ASCII_WORD = /\w+(?:[-./\\]\w+)*/g;
// Scripts written without spaces, so a run of them is matched by its character pairs.
const UNSPACED =
  /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]+/gu;
// A Japanese voicing mark can be a separate character, but it belongs to the kana before it.
const UNSPACED_CHARACTER = /.[\u3099\u309A\uFF9E\uFF9F]?/gsu;
const HANGUL = /^[가-힣]+$/;
const PLAIN = /^(?:[a-z]+|[A-Z]+|[A-Z][a-z]+)$/;
const isAscii = (text: string) => !/[^\0-\x7f]/.test(text);

function* words(text: string) {
  for (const match of text.matchAll(isAscii(text) ? ASCII_WORD : WORD)) {
    const [word] = match;
    if (word.length > WORD_LIMIT && isAscii(word)) continue;
    let from = 0;
    if (!isAscii(word)) {
      for (const run of word.matchAll(UNSPACED)) {
        if (run.index > from) yield { word: word.slice(from, run.index), at: match.index + from };
        const characters = run[0].match(UNSPACED_CHARACTER) ?? [];
        let at = match.index + run.index;
        for (let i = 0; i < Math.max(1, characters.length - 1); i++) {
          yield { word: characters.slice(i, i + 2).join(""), at };
          at += characters[i]!.length;
        }
        from = run.index + run[0].length;
      }
    }
    if (from < word.length) yield { word: from ? word.slice(from) : word, at: match.index + from };
  }
}

// Paths, ticket numbers and code names point at something particular, unlike prose.
const isExact = (word: string) =>
  word.length > 3 && !/^\d+$/.test(word) && /[\d/._]|[a-z][A-Z]/.test(word);
const isPart = (term: string) => term.length > 1 || !isAscii(term);

/** Each form of a word that can match, with how much of the word that form stands for. */
export function termsOf(word: string): ReadonlyMap<string, number> {
  const terms = new Map<string, number>();
  if (PLAIN.test(word)) {
    if (word.length > 1) terms.set(stem(word.toLowerCase()), 1);
    return terms;
  }
  const cased = (isAscii(word) ? word : word.normalize("NFKC")).replaceAll("\\", "/");
  const add = (term: string, share: number) => {
    const key = term.toLowerCase();
    if (isPart(key) && (terms.get(key) ?? 0) < share) terms.set(key, share);
  };
  add(cased, 1);
  // A file is still the same file when it is named by a shorter path or without its extension.
  const segments = cased.split("/");
  segments.forEach((segment, i) => {
    const share = i === segments.length - 1 ? 0.8 : 0.4;
    add(segment, share);
    const extension = segment.lastIndexOf(".");
    if (extension > 0) add(segment.slice(0, extension), share);
  });
  const parts = cased.match(
    /\p{Lu}+(?=\p{Lu}\p{Ll})|\p{Lu}?[\p{Ll}\p{M}]+|\p{Lu}+|\p{N}+|\p{Lo}+/gu,
  );
  for (const part of parts ?? []) {
    add(stem(part.toLowerCase()), 0.4);
    // Korean attaches particles and endings, so the start of a word can be the word itself.
    if (HANGUL.test(part))
      for (let end = 2; end < Math.min(part.length, 9); end++) add(part.slice(0, end), 0.4);
  }
  return terms;
}

function hash(term: string) {
  let value = 0x811c9dc5;
  for (let i = 0; i < term.length; i++) {
    value = Math.imul(value ^ term.charCodeAt(i), 0x01000193);
  }
  return (value ^ (value >>> 15)) >>> 0;
}

/** Yields the length of each part it indexes, so a caller can pause inside a very long note. */
export function* indexing(note: {
  readonly title: string;
  readonly path: string;
  readonly summary: string;
  readonly links: readonly string[];
  readonly header: string;
  readonly text: string;
  readonly body: number;
}): Generator<number, NoteIndex> {
  const chunks: Chunk[] = [];
  const terms: number[] = [];
  const counts: number[] = [];
  const ends: number[] = [];
  const lengths: number[] = [];
  const known = new Map<string, readonly number[]>();
  let current = new Map<number, number>();
  let length = 0;
  const read = (text: string, weight: number) => {
    for (const { word } of words(text)) {
      let hashes = known.get(word);
      if (!hashes) {
        hashes = [...termsOf(word).keys()].map(hash);
        known.set(word, hashes);
      }
      for (const term of hashes) current.set(term, (current.get(term) ?? 0) + weight);
      length++;
    }
  };
  const close = () => {
    for (const [term, count] of current) {
      terms.push(term);
      counts.push(Math.min(255, count));
    }
    ends.push(terms.length);
    lengths.push(length);
    current = new Map();
    length = 0;
  };
  read(note.title, 4);
  read(note.path, 3);
  read(note.path.replace(/\.md$/i, ""), 1);
  read(note.summary, 2);
  read(note.links.join(" "), 2);
  read(note.header, 1);
  close();
  for (const chunk of chunkNote(note.text, note.body)) {
    const { start, body, end, path } = chunk;
    chunks.push(chunk);
    // The title already counts for the whole note, so it must not favor a random later section.
    const headings = path[0] === note.title ? path.slice(1) : path;
    const own = body > start ? path.length - 1 : -1;
    for (const heading of headings) read(heading, path[own] === heading ? 3 : 1);
    read(note.text.slice(body, end), 1);
    close();
    yield end - start;
  }
  return {
    chunks,
    terms: Uint32Array.from(terms),
    counts: Uint8Array.from(counts),
    ends: Uint32Array.from(ends),
    lengths: Uint32Array.from(lengths),
  };
}

export function indexNote(note: Parameters<typeof indexing>[0]): NoteIndex {
  const steps = indexing(note);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

const wordSet = (text: string) => new Set(text.split(" ").map(stem));
const stopWords = wordSet("the and are can for how this with what from our that you please check");
// Alone, these say nothing about which note a prompt needs. An explicit search still honors them.
const promptWords = wordSet(
  "an as at be by in is it of on or to we i me my your us its he she they them their a " +
    "do does did done doing go going got get getting have has had was were been will would should " +
    "could may might must not no yes ok okay thanks thank hi hello hey let lets just now then next " +
    "again also so but if else when where which who why there here these those than too very more " +
    "most some any all each other another same such only and/or etc into out up down over about after before " +
    "continue ahead keep proceed start stop make making add fix run try use using want need like " +
    "look see show tell give take put help work working thing things something anything everything " +
    "sure good great nice right well first last new old commit push",
);

const K1 = 1.2;
const B = 0.75;
const FIELD_BOOST = 2;

function readQuery(query: string, automatic: boolean) {
  const groups: { readonly exact: boolean; readonly terms: ReadonlyMap<string, number> }[] = [];
  const seen = new Set<string>();
  const read = (filter: boolean) => {
    for (const { word } of words(query.slice(0, QUERY_LIMIT))) {
      const key = word.toLowerCase().replaceAll("\\", "/");
      if (seen.has(key)) continue;
      seen.add(key);
      const root = stem(key);
      if (filter && (stopWords.has(root) || (automatic && promptWords.has(root)))) continue;
      const terms = termsOf(word);
      if (terms.size) groups.push({ exact: isExact(word), terms });
      if (groups.length === QUERY_WORDS) return;
    }
  };
  read(true);
  if (!groups.length && !automatic) {
    seen.clear();
    read(false);
  }
  return groups;
}

export function searchNotes(
  notes: readonly Searchable[],
  query: string,
  automatic = false,
): readonly Hit[] {
  const groups = readQuery(query, automatic);
  if (!groups.length || !notes.length) return [];
  const slots = new Map<number, number>();
  const shares: { readonly group: number; readonly share: number }[][] = [];
  groups.forEach(({ terms }, group) => {
    for (const [term, share] of terms) {
      const key = hash(term);
      const slot = slots.get(key) ?? shares.length;
      slots.set(key, slot);
      (shares[slot] ??= []).push({ group, share });
    }
  });
  // Almost every posting is some other word, so reject those without a map lookup.
  const filter = new Uint8Array(65_536);
  for (const key of slots.keys()) filter[key & 0xffff] = 1;

  const frequency = new Uint32Array(shares.length);
  let documents = 0;
  let fieldWords = 0;
  let bodyWords = 0;
  for (const { index } of notes) {
    documents += index.ends.length;
    fieldWords += index.lengths[0]!;
    for (let i = 1; i < index.lengths.length; i++) bodyWords += index.lengths[i]!;
    for (const term of index.terms) {
      if (!filter[term & 0xffff]) continue;
      const slot = slots.get(term);
      if (slot !== undefined) frequency[slot]!++;
    }
  }
  const fieldAverage = Math.max(1, fieldWords / notes.length);
  const bodyAverage = Math.max(1, bodyWords / Math.max(1, documents - notes.length));
  const rarity = (count: number) => Math.log(1 + (documents - count + 0.5) / (count + 0.5));
  const rarities = Array.from(frequency, rarity);
  const slotWeights = shares.map((uses, slot) => {
    const strongest = Math.max(
      ...uses.map(({ group, share }) => (share === 1 && groups[group]!.exact ? 2 : share)),
    );
    return strongest * rarities[slot]!;
  });
  const weights = new Map([...slots].map(([key, slot]) => [key, slotWeights[slot]!]));
  const rareField = Math.max(2, documents * 0.02);
  const rareExact = Math.max(5, documents * 0.1);
  const possible = new Float64Array(groups.length);
  shares.forEach((uses, slot) => {
    for (const { group, share } of uses) if (share === 1) possible[group] = rarities[slot]!;
  });
  const total = possible.reduce((sum, value) => sum + value, 0);
  const phrase = query.trim().toLowerCase().replace(/\s+/g, " ");
  const isPhrase = phrase.length <= 120 && phrase.includes(" ");

  const covered = new Float64Array(groups.length);
  const hits: Hit[] = [];
  notes.forEach(({ index, title, text }, note) => {
    const { terms, counts, ends, lengths, chunks } = index;
    const scores: { chunk: number; score: number }[] = [];
    let fields = 0;
    let specific = false;
    let from = 0;
    for (let part = 0; part < ends.length; part++) {
      const average = part ? bodyAverage : fieldAverage;
      const norm = K1 * (1 - B + (B * lengths[part]!) / average);
      let score = 0;
      for (let i = from; i < ends[part]!; i++) {
        const term = terms[i]!;
        if (!filter[term & 0xffff]) continue;
        const slot = slots.get(term);
        if (slot === undefined) continue;
        const count = counts[i]!;
        score += (slotWeights[slot]! * count * (K1 + 1)) / (count + norm);
        for (const { group, share } of shares[slot]!) {
          const limit = groups[group]!.exact ? rareExact : part ? 0 : rareField;
          if (share >= 0.8 && frequency[slot]! <= limit) specific = true;
        }
      }
      from = ends[part]!;
      if (!part) fields = score * FIELD_BOOST;
      else if (score) scores.push({ chunk: part - 1, score });
    }
    if (!fields && !scores.length) return;
    scores.sort((a, b) => b.score - a.score || a.chunk - b.chunk);
    const best = scores[0]?.score ?? 0;
    const rest = scores.slice(1).reduce((sum, { score }) => sum + score, 0);
    let score = fields + best + 0.1 * Math.min(rest, 3 * best);
    if (isPhrase) {
      const { start, end } = chunks[scores[0]?.chunk ?? 0] ?? { start: 0, end: 0 };
      const near = title + "\n" + text.slice(start, end);
      if (near.toLowerCase().replace(/\s+/g, " ").includes(phrase)) score *= 1.3;
    }
    // Words scattered across a long note say little, so only its best section counts.
    covered.fill(0);
    for (const part of best ? [0, scores[0]!.chunk + 1] : [0]) {
      for (let i = part ? ends[part - 1]! : 0; i < ends[part]!; i++) {
        const slot = filter[terms[i]! & 0xffff] ? slots.get(terms[i]!) : undefined;
        if (slot === undefined) continue;
        for (const { group, share } of shares[slot]!) {
          const value = share * Math.min(rarities[slot]!, possible[group]!);
          covered[group] = Math.max(covered[group]!, value);
        }
      }
    }
    const matched = covered.reduce((sum, value) => sum + value, 0);
    hits.push({
      note,
      score,
      relevant: specific || matched >= 0.3 * total,
      chunks: scores
        .slice(0, 4)
        .filter((entry) => entry.score >= 0.6 * best)
        .map(({ chunk }) => chunk),
      weights,
    });
  });
  hits.sort((a, b) => b.score - a.score || a.note - b.note);
  const floor = 0.3 * (hits.find((hit) => hit.relevant)?.score ?? 0);
  return hits.map((hit) => (hit.relevant && hit.score < floor ? { ...hit, relevant: false } : hit));
}

function headingLine({ path }: Chunk, title: string, limit: number) {
  const parts = path[0] === title ? path.slice(1) : [...path];
  while (parts.length > 1 && parts.join(" > ").length > limit) parts.shift();
  const line = parts.join(" > ");
  return line.length > limit ? line.slice(0, textPageEnd(line, 0, limit - 1)) + "…" : line;
}

/** A stretch of the note as an agent receives it. */
export interface Passage {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}
export const PASSAGE_BREAK = "\n…\n";

function passage(note: Searchable, hit: Hit, chunk: number, limit: number): Passage {
  const { text, title, index } = note;
  const { start, body, end, level } = index.chunks[chunk]!;
  const heading = headingLine(index.chunks[chunk]!, title, Math.min(160, Math.floor(limit / 3)));
  const room = limit - (heading ? heading.length + 1 : 0);
  // Continue into the rest of this section and its subsections, never into the next topic.
  let sectionEnd = end;
  for (const next of index.chunks.slice(chunk + 1)) {
    const leaves = next.body > next.start && (!level || next.level <= level);
    if (leaves || sectionEnd - body > room) break;
    sectionEnd = next.end;
  }
  const top = body + (/^\s*(?:\n|$)|/.exec(text.slice(body, sectionEnd))?.[0].length ?? 0);
  let from = top;
  let needed = from;
  if (sectionEnd - from > room) {
    const matches: { at: number; end: number; weight: number }[] = [];
    for (const { word, at } of words(text.slice(from, end))) {
      let weight = 0;
      for (const term of termsOf(word).keys()) {
        weight = Math.max(weight, hit.weights.get(hash(term)) ?? 0);
      }
      if (weight) matches.push({ at: from + at, end: from + at + word.length, weight });
    }
    let best = 0;
    let sum = 0;
    let first = 0;
    let target = from;
    matches.forEach((match, i) => {
      sum += match.weight;
      while (first < i && match.end - matches[first]!.at > room * 0.5)
        sum -= matches[first++]!.weight;
      if (sum <= best) return;
      best = sum;
      target = matches[first]!.at;
      needed = match.end;
    });
    if (needed - from > room * 0.9) {
      const earliest = Math.max(from, target - Math.floor(room * 0.4));
      from = lastBreak(text, earliest, target) ?? target;
    }
  }
  const full = textPageEnd(text, from, room);
  const to =
    full >= sectionEnd
      ? sectionEnd
      : (lastBreak(text, Math.max(needed, from + Math.floor(room * 0.6)), full) ?? full);
  const content = text.slice(from, to).trimEnd();
  // The heading and any blank lines count as sent, so neighboring passages leave no gap.
  return {
    from: from === top ? start : from,
    to,
    text: [heading, content].filter(Boolean).join("\n"),
  };
}

export const opening = (text: string, limit: number) => text.slice(0, textPageEnd(text, 0, limit));

export function excerptOpening(text: string, limit: number) {
  const snippet = opening(text, limit);
  return { snippet, passages: [{ from: 0, to: snippet.length, text: snippet }] };
}

/** The best matching section, and a second one when the first leaves room for it. */
export function excerptNote(note: Searchable, hit: Hit, limit: number) {
  const [chunk, ...others] = hit.chunks;
  if (chunk === undefined) return excerptOpening(note.text, limit);
  const used = (part: Passage) => (index: number) => {
    const { start, end } = note.index.chunks[index]!;
    return end <= part.from || start >= part.to;
  };
  const first = passage(note, hit, chunk, limit);
  const alone = { snippet: first.text, passages: [first] };
  if (!others.some(used(first))) return alone;
  const short = limit < 1000 ? first : passage(note, hit, chunk, Math.floor(limit * 0.6));
  const other = others.find(used(short));
  const room = limit - short.text.length - PASSAGE_BREAK.length;
  if (other === undefined || room < 200) return alone;
  const second = passage(note, hit, other, room);
  return { snippet: short.text + PASSAGE_BREAK + second.text, passages: [short, second] };
}
