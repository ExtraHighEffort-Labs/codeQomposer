import {
  KNOWLEDGE_NOTE_PAGE_SIZE,
  type KnowledgeNote,
  type KnowledgeReceiptInfo,
  type KnowledgeState,
  type KnowledgeSelection,
  type RunId,
  type ScopedProjectRef,
  WS_METHODS,
} from "@t3tools/contracts";
import { knowledgeLinks } from "@t3tools/shared/knowledgeLinks";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

const ROLE_MEMORY_NOTE = /^cq-internal\/roles\/([^/.]+)\.memory\.md$/;

/** The role whose memory this note is, or undefined for any other note. */
export const memoryNoteRoleId = (noteId: string) => ROLE_MEMORY_NOTE.exec(noteId)?.[1];

/**
 * The latest save of each note that this chat has not announced yet, and the saves to remember.
 * The first list a chat loads is history, not news. An approved proposal counts once it is saved.
 */
export function announceKnowledgeSaves(
  receipts: readonly KnowledgeReceiptInfo[],
  announced: ReadonlySet<string> | null,
) {
  const saved = receipts.filter(({ status }) => status === "applied");
  const latest = new Map<string, KnowledgeReceiptInfo>();
  for (const receipt of announced ? saved : []) {
    if (announced?.has(receipt.id)) continue;
    const other = latest.get(receipt.noteId);
    if (!other || receipt.createdAt > other.createdAt) latest.set(receipt.noteId, receipt);
  }
  return {
    saves: [...latest.values()],
    announced: new Set([...(announced ?? []), ...saved.map(({ id }) => id)]),
  };
}

export function createKnowledgeAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const state = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:knowledge:state",
    tag: WS_METHODS.knowledgeSubscribe,
    idleTtlMs: 0,
  });
  const projectState = ({ environmentId, input }: Parameters<typeof state>[0]) =>
    state({ environmentId, input: { projectId: input.projectId } });
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial",
    key: ({ environmentId, input }: Parameters<typeof state>[0]) =>
      JSON.stringify([environmentId, input.projectId]),
  } as const;

  return {
    state,
    browse: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:knowledge:browse",
      tag: WS_METHODS.knowledgeBrowse,
      idleTtlMs: 0,
    }),
    importVault: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:knowledge:import",
      tag: WS_METHODS.knowledgeImport,
      scheduler,
      concurrency,
    }),
    lookup: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:knowledge:lookup",
      tag: WS_METHODS.knowledgeLookup,
      idleTtlMs: 0,
      refreshTrigger: projectState,
    }),
    read: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:knowledge:read",
      tag: WS_METHODS.knowledgeRead,
      idleTtlMs: 0,
      refreshTrigger: projectState,
    }),
    receipt: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:knowledge:receipt",
      tag: WS_METHODS.knowledgeReceipt,
      idleTtlMs: 0,
      refreshTrigger: ({ environmentId, input }) =>
        state({ environmentId, input: { projectId: input.projectId, threadId: input.threadId } }),
    }),
    write: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:knowledge:write",
      tag: WS_METHODS.knowledgeWrite,
      scheduler,
      concurrency,
    }),
    decide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:knowledge:decide",
      tag: WS_METHODS.knowledgeDecide,
      scheduler,
      concurrency,
    }),
  };
}

type ComposerKnowledge = ScopedProjectRef & { readonly selection: KnowledgeSelection };

export function scopedKnowledge(
  draft: ComposerKnowledge | undefined,
  project: ScopedProjectRef,
): KnowledgeSelection | undefined {
  if (draft?.environmentId !== project.environmentId || draft.projectId !== project.projectId) {
    return undefined;
  }
  const { include, exclude, explicitCount } = draft.selection;
  // Older drafts list automatic suggestions after the notes the user picked.
  return explicitCount === undefined
    ? draft.selection
    : { include: include.slice(0, explicitCount), exclude };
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
) {
  const available = new Map(notes.map((note) => [note.id, note]));
  const excluded = new Set(choices?.exclude);
  const attached = new Map<string, KnowledgeNote>();
  for (const id of choices?.include ?? []) {
    const note = available.get(id);
    if (note && !excluded.has(id)) attached.set(id, note);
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

/** Older pages are requested only when their replies mount. All rows on a page share one query. */
export function knowledgeReceiptPages(ids: ReadonlySet<RunId>) {
  const all = [...ids];
  const older = new Map<RunId, readonly RunId[]>();
  const size = 64;
  for (let end = all.length - size; end > 0; end -= size) {
    const page = all.slice(Math.max(0, end - size), end);
    for (const id of page) older.set(id, page);
  }
  return { latest: all.slice(-size), older };
}

export function knowledgeLinkNotes({ notes, moreLinkTargets }: KnowledgeState) {
  // A full page from an older host gives no guarantee that a name is unique.
  if (!moreLinkTargets && notes.length >= KNOWLEDGE_NOTE_PAGE_SIZE) return [];
  return moreLinkTargets?.length ? [...notes, ...moreLinkTargets] : notes;
}

export function sourceExcerpt(title: string, snippet: string) {
  const heading = /^#{1,6}[ \t]+([^\n\r]+)[\n\r]+/.exec(snippet);
  const text = heading?.[1]?.trim() === title ? snippet.slice(heading[0].length) : snippet;
  let offset = 0;
  let result = "";
  for (const link of knowledgeLinks(text)) {
    result += text.slice(offset, link.index) + link.label;
    offset = link.index + link.raw.length;
  }
  return (result + text.slice(offset)).trim();
}
