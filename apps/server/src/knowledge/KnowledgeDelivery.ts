import {
  knowledgeCitation,
  type KnowledgeCitationRecord,
  type KnowledgeLookup,
  type KnowledgeMatch,
  type KnowledgeSelection,
  type KnowledgeTurnReceipt,
  type OrchestrationV2Run,
  type TicketPlan,
} from "@t3tools/contracts";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import * as Hash from "effect/Hash";
import { knowledgeTurnContext } from "./KnowledgePrompt.ts";
import { type Passage, PASSAGE_BREAK } from "./KnowledgeSearch.ts";

// Compaction can start without another model turn, so this standing rule must arrive before it.
export const ROLE_MEMORY_INSTRUCTIONS =
  "This role keeps lasting project memory in Knowledge, and this conversation can be compacted after any turn. Before you end a turn that settles a lasting decision, constraint or correction, save it: knowledge_propose_edit on the existing topic, or knowledge_capture for a new one. Skip routine progress and anything already saved. If a save is refused or awaits approval, continue without retrying.";
export const ROLE_MEMORY_NEARLY_FULL =
  "This conversation is nearly full and will be compacted soon. During this turn, also save any earlier lasting decisions that are not in Knowledge yet.";
const NEARLY_FULL_RATIO = 0.7;

/** Server-only fields that decide what a session still needs. Clients never receive them. */
export interface KnowledgeContext extends KnowledgeLookup {
  /** Changes with the notes a map offers, not with the prompt that ordered it. */
  readonly mapKey?: string;
  readonly matches: readonly PassageMatch[];
}
/** `passages` are the parts of the note in the snippet, so another part of it is still new. */
interface PassageMatch extends KnowledgeMatch {
  readonly passages?: readonly Passage[];
}
type Span = Pick<Passage, "from" | "to">;
interface DeliveredNote {
  readonly revision: string;
  readonly pinnedLength: number;
  /** The parts of the note already sent, in order and without overlap. */
  readonly sent: readonly Span[];
}

interface Delivered {
  nativeId: string | null;
  compaction: string | undefined;
  rolledBack: number;
  scope: string;
  index: number;
  revisions: Map<string, DeliveredNote>;
  /** 0 not told, 1 told the standing rule, 2 also told the conversation is nearly full. */
  memory: number;
}

interface ScopeKey {
  specVersion?: number | undefined;
  specArtifactVersion?: number | undefined;
  roleId?: string | undefined;
  roleRevision?: number | undefined;
}

const fingerprint = ({ note, revision }: KnowledgeMatch) => revision ?? String(note.modifiedAt);

function mergeSpans(spans: readonly Span[]) {
  const merged: Span[] = [];
  for (const { from, to } of spans.toSorted((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (!last || from > last.to) merged.push({ from, to });
    else if (to > last.to) merged[merged.length - 1] = { from: last.from, to };
  }
  return merged;
}

// A match without a revision cannot be cited, because the receipt must name the exact text sent.
export function citeKnowledge(
  { note, revision, snippet }: KnowledgeMatch,
  via: KnowledgeCitationRecord["via"],
): readonly KnowledgeCitationRecord[] {
  if (revision === undefined) return [];
  const preview = snippet
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, "")
    .trim()
    .slice(0, 240);
  return [
    {
      noteId: note.id,
      title: note.title,
      revision,
      citation: knowledgeCitation(note.id),
      via,
      ...(preview ? { snippet: preview } : {}),
    },
  ];
}

export function knowledgeQuery(
  message: string,
  task?: Pick<TicketPlan, "scope" | "title" | "task">,
) {
  const text = message.trim();
  if (!task) return text.slice(0, 4096);
  return [
    task.scope?.join(" ").slice(0, 512),
    task.title,
    text.slice(0, 2048),
    task.task.slice(0, 1024),
  ]
    .filter(Boolean)
    .join("\n");
}

export function explicitKnowledgeNotes(selection: KnowledgeSelection | undefined) {
  if (!selection) return [];
  return selection.include
    .slice(0, selection.explicitCount)
    .filter((id) => !selection.exclude.includes(id));
}

// A steer adds the user's attachments to an existing turn, without repeating its index or suggestions.
export function knowledgeSteerContext(lookup: KnowledgeLookup, include: readonly string[]) {
  const selected = new Set(include);
  const attached = ({ note }: KnowledgeMatch) => selected.has(note.id);
  const pins = lookup.pins.filter(attached);
  const matches = lookup.matches.filter(attached);
  if (!pins.length && !matches.length) return undefined;
  const text = knowledgeTurnContext({ map: "", mapTokens: 0, pins, matches }, undefined);
  return {
    text,
    receipt: {
      notes: [...pins, ...matches].flatMap((match) => citeKnowledge(match, "explicit")),
      mapTokens: 0,
      deliveredTokens: estimateTextTokens(text),
    },
  };
}

// Only fingerprints survive a turn. Session eviction can cause a safe replay, never a lost note.
export function makeKnowledgeDelivery() {
  const sessions = new Map<string, Delivered>();
  return function prepare(input: {
    projectId: string;
    threadId: string;
    providerThreadId: string;
    lookup: KnowledgeContext;
    specNotes?: readonly KnowledgeMatch[] | undefined;
    selection?: KnowledgeSelection | undefined;
    compaction?: string | undefined;
    runs?: readonly Pick<OrchestrationV2Run, "status">[];
    fresh?: boolean | undefined;
    scopeKey?: ScopeKey | undefined;
    /** Set when this turn's role keeps its own memory and may write it. */
    memory?: { usedTokens?: number | undefined; maxTokens?: number | null | undefined } | undefined;
  }) {
    const { lookup, selection, compaction } = input;
    const { specVersion, specArtifactVersion, roleId, roleRevision } = input.scopeKey ?? {};
    const scope = JSON.stringify([
      specVersion ?? null,
      specArtifactVersion ?? null,
      roleId ?? null,
      roleRevision ?? null,
    ]);
    const { usedTokens = 0, maxTokens } = input.memory ?? {};
    const nearlyFull = !!maxTokens && usedTokens / maxTokens >= NEARLY_FULL_RATIO;
    const memoryLevel = input.memory === undefined ? 0 : nearlyFull ? 2 : 1;
    const key = JSON.stringify([input.projectId, input.threadId, input.providerThreadId]);
    const previous = sessions.get(key);
    // Turn-start projections retain every rolled-back run, even when the native ID survives a rewind.
    const rolledBack =
      input.runs?.reduce((n, run) => n + Number(run.status === "rolled_back"), 0) ?? 0;
    const index = Hash.string(lookup.mapKey ?? lookup.map);
    const excluded = new Set(selection?.exclude);
    // Only an older client lists automatic notes itself, so only its list limits the matches.
    const included =
      selection?.explicitCount !== undefined && selection.explicitCount < selection.include.length
        ? new Set(selection.include)
        : undefined;
    const explicit = new Set(explicitKnowledgeNotes(selection));
    const visible = ({ note }: KnowledgeMatch) => !excluded.has(note.id);
    const specNotes = (input.specNotes ?? []).filter(visible);
    const cited = new Set(specNotes.map(({ note }) => note.id));
    const pins = lookup.pins.filter(visible);
    const matches = lookup.matches.filter(
      (match) =>
        visible(match) && !cited.has(match.note.id) && (!included || included.has(match.note.id)),
    );
    const pinned = new Set<PassageMatch>(pins);
    const session = (nativeId: string | null) =>
      !input.fresh &&
      previous &&
      previous.rolledBack === rolledBack &&
      previous.compaction === compaction &&
      (!previous.nativeId || previous.nativeId === nativeId)
        ? previous
        : undefined;
    // The context and its receipt come from the same plan, so a receipt never lists an unsent note.
    const plan = (nativeId: string | null) => {
      const current = session(nativeId);
      const known = current?.scope === scope ? current.revisions : undefined;
      const told = current?.scope === scope ? current.memory : 0;
      const unsent = (match: PassageMatch): readonly PassageMatch[] => {
        const prior = known?.get(match.note.id);
        if (prior?.revision !== fingerprint(match) || explicit.has(match.note.id)) return [match];
        if (pinned.has(match)) return prior.pinnedLength < match.snippet.length ? [match] : [];
        const { passages = [] } = match;
        const fresh = passages.filter(
          ({ from, to }) => !prior.sent.some((span) => span.from <= from && to <= span.to),
        );
        if (!fresh.length) return [];
        return [{ ...match, snippet: fresh.map(({ text }) => text).join(PASSAGE_BREAK) }];
      };
      const map = current?.index === index ? "" : lookup.map;
      const delta = {
        ...lookup,
        map,
        pins: pins.flatMap(unsent),
        matches: matches.flatMap(unsent),
      };
      const unchanged = current && !map && !delta.pins.length && !delta.matches.length;
      const text = [
        unchanged ? "" : knowledgeTurnContext(delta, undefined),
        memoryLevel > told ? ROLE_MEMORY_INSTRUCTIONS : "",
        memoryLevel > told && nearlyFull ? ROLE_MEMORY_NEARLY_FULL : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      return { known, delta, text, memory: Math.max(memoryLevel, told) };
    };
    return {
      context: (nativeId: string | null) => plan(nativeId).text,
      /** Pass the native ID that the sent context was built for. */
      accepted(nativeId: string | null): Omit<KnowledgeTurnReceipt, "runId"> {
        const { known, delta, text, memory } = plan(nativeId);
        const revisions = new Map(known);
        const all: readonly PassageMatch[] = [...pins, ...matches, ...specNotes];
        for (const match of all) {
          const revision = fingerprint(match);
          const saved = revisions.get(match.note.id);
          const prior = saved?.revision === revision ? saved : undefined;
          // Suggestions may start mid-note. Only delivered pins cover a prefix of known length.
          const covered = prior?.pinnedLength ?? 0;
          const pinnedLength = pinned.has(match)
            ? Math.max(covered, match.snippet.length)
            : covered;
          revisions.delete(match.note.id);
          revisions.set(match.note.id, {
            revision,
            pinnedLength,
            sent: mergeSpans([
              ...(prior?.sent ?? []),
              { from: 0, to: pinnedLength },
              ...(match.passages ?? []),
            ]),
          });
          if (revisions.size > 128) revisions.delete(revisions.keys().next().value!);
        }
        sessions.delete(key);
        sessions.set(key, { nativeId, compaction, rolledBack, scope, index, revisions, memory });
        if (sessions.size > 256) sessions.delete(sessions.keys().next().value!);
        return {
          notes: [
            ...delta.pins.flatMap((match) => citeKnowledge(match, "pinned")),
            ...specNotes.flatMap((match) => citeKnowledge(match, "explicit")),
            ...delta.matches.flatMap((match) =>
              citeKnowledge(match, explicit.has(match.note.id) ? "explicit" : "auto"),
            ),
          ],
          mapTokens: delta.map ? lookup.mapTokens : 0,
          deliveredTokens:
            estimateTextTokens(text) +
            specNotes.reduce((total, item) => total + estimateTextTokens(item.snippet), 0),
          ...(roleId === undefined ? {} : { roleId }),
        };
      },
    };
  };
}
