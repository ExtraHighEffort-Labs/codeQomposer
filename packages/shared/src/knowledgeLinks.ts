import type { DesignSnapshot, KnowledgeNote } from "@t3tools/contracts";
import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { maskMarkdownFrontmatter } from "./markdownFrontmatter.ts";

interface KnowledgeLink {
  readonly index: number;
  readonly raw: string;
  readonly target: string;
  readonly label: string;
}

// The URL branch comes first, so a wikilink inside a URL is consumed with it.
const URL_OR_LINK =
  /[a-z][a-z0-9+.-]{0,31}:\/\/\S*|\[\[([^[\]\r\n|#]+)(?:#[^[\]\r\n|]*)?(?:\|([^[\]\r\n]*))?\]\]/gi;

const normalize = (value: string) => value.trim().replace(/\.md$/i, "").toLowerCase();

/**
 * Maps every name a wikilink can use to its note ID, or to null when two notes share the name.
 * Each chat numbers its designs itself, and renumbers one copied from a teammate. "Design D2" alone
 * is therefore a name only when `designs`, the chat's own list, is known and one design fits.
 */
export function noteIndex(
  notes: readonly Pick<
    KnowledgeNote,
    "id" | "title" | "swarmThreadId" | "swarmSpecVersion" | "design"
  >[],
  threadId?: KnowledgeNote["swarmThreadId"],
  designs?: readonly Pick<DesignSnapshot, "id" | "number" | "name">[],
): Map<string, string | null> {
  const index = new Map<string, string | null>();
  const add = (name: string, id: string | null) => {
    const key = normalize(name);
    if (!index.has(key)) index.set(key, id);
    else if (index.get(key) !== id) index.set(key, null);
  };
  for (const { id, title, swarmThreadId, swarmSpecVersion, design } of notes) {
    const path = id.slice(id.indexOf("/") + 1);
    const names = [id, path];
    // Other Swarms can have the same Spec vN. Only qualified paths may link to theirs.
    if (!threadId || !swarmThreadId || swarmThreadId === threadId) {
      names.push(path.slice(path.lastIndexOf("/") + 1));
      // An unnamed design's title is only its number.
      if (!design || title !== "Design D" + design.number) names.push(title);
      if (swarmSpecVersion !== undefined) names.push("Spec v" + swarmSpecVersion);
    }
    if (design && designs) names.push("Design D" + design.number);
    for (const name of names) add(name, id);
  }
  for (const { id, number, name } of designs ?? []) {
    // Without a note, the number still belongs to this chat's design, so it can't mean another.
    const noteId = notes.find(({ design }) => design?.snapshotId === id)?.id ?? null;
    add("Design D" + number, noteId);
    if (name !== undefined) add(`Design D${number} · ${name}`, noteId);
  }
  return index;
}

export function resolveNoteLink(
  index: ReadonlyMap<string, string | null>,
  target: string,
): string | undefined {
  if (target.split("/").some((part) => !part || part === "." || part === "..")) return undefined;
  return index.get(normalize(target)) ?? undefined;
}

/** Finds `[[target#heading|label]]` in plain text. The caller must leave out code. */
export function* knowledgeLinks(text: string): Generator<KnowledgeLink, void> {
  for (const match of text.matchAll(URL_OR_LINK)) {
    const target = match[1]?.trim();
    if (!target || target.includes("://")) continue;
    yield { index: match.index, raw: match[0], target, label: match[2]?.trim() || target };
  }
}

/** The distinct wikilink targets in Markdown prose, in order. Code, HTML and links are skipped. */
export function knowledgeLinkTargets(markdown: string): string[] {
  if (!markdown.includes("[[")) return [];
  const targets = new Map<string, string>();
  const pending: Nodes[] = [];
  try {
    pending.push(
      unified().use(remarkParse).use(remarkGfm).parse(maskMarkdownFrontmatter(markdown)),
    );
  } catch (error) {
    // Deeply nested Markdown can overflow the parser.
    if (!(error instanceof RangeError)) throw error;
  }
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === "text") {
      for (const { target } of knowledgeLinks(node.value)) {
        const key = normalize(target);
        if (!targets.has(key)) targets.set(key, target);
      }
    } else if ("children" in node && node.type !== "link" && node.type !== "linkReference") {
      for (let index = node.children.length - 1; index >= 0; index--) {
        pending.push(node.children[index]!);
      }
    }
  }
  return [...targets.values()];
}
