import type { KnowledgeNote } from "@t3tools/contracts";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import type { RootContent } from "hast";
import { createElement, Fragment, type ReactNode } from "react";

import { wordsHast } from "~/markdown/wordsHast";

type NoteLink = Pick<KnowledgeNote, "id" | "title">;

const normalize = (value: string) => value.trim().replace(/\.md$/i, "").toLowerCase();

function noteIndex(notes: readonly NoteLink[]) {
  const index = new Map<string, string | null>();
  for (const { id, title } of notes) {
    const path = id.slice(id.indexOf("/") + 1);
    for (const name of [id, path, path.slice(path.lastIndexOf("/") + 1), title]) {
      const key = normalize(name);
      if (!index.has(key)) index.set(key, id);
      else if (index.get(key) !== id) index.set(key, null);
    }
  }
  return index;
}

const prose = new Set([
  "p",
  "strong",
  "em",
  "del",
  "blockquote",
  "ul",
  "ol",
  "li",
  "pre",
  "code",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);

export function KnowledgeMarkdown({
  content,
  title,
  notes,
  onOpen,
}: {
  readonly content: string;
  readonly title?: string;
  readonly notes: readonly NoteLink[];
  readonly onOpen: (id: string) => void;
}) {
  const index = noteIndex(notes);
  const body = maskMarkdownFrontmatter(content);
  const first = /^\s*#\s+([^\n\r]+)(?:\r?\n|$)/.exec(body);
  const tree = wordsHast(first && first[1]?.trim() === title ? body.slice(first[0].length) : body, {
    math: false,
    breaks: false,
    escapeHtml: true,
    insights: false,
    extensions: {},
  });
  function links(text: string): ReactNode {
    const parts: ReactNode[] = [];
    let offset = 0;
    for (const match of text.matchAll(
      /\[\[([^[\]\r\n|#]+)(?:#[^[\]\r\n|]*)?(?:\|([^[\]\r\n]*))?\]\]/g,
    )) {
      const target = match[1]!.trim();
      const id = index.get(normalize(target));
      if (!id || target.split("/").some((part) => !part || part === "." || part === "..")) continue;
      parts.push(text.slice(offset, match.index));
      parts.push(
        <button
          key={match.index}
          type="button"
          className="cursor-pointer rounded-xs font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
          aria-description={id}
          onClick={() => onOpen(id)}
        >
          {match[2]?.trim() || target}
        </button>,
      );
      offset = match.index + match[0].length;
    }
    return offset ? [...parts, text.slice(offset)] : text;
  }
  // Vault Markdown cannot supply DOM attributes, media requests or app actions.
  function render(node: RootContent, allowLinks: boolean): ReactNode {
    if (node.type === "text") return allowLinks ? links(node.value) : node.value;
    if (node.type !== "element") return null;
    const tag = node.tagName;
    if (tag === "br" || tag === "hr") return createElement(tag);
    if (tag === "img") return String(node.properties.alt ?? "");
    if (tag === "input") return node.properties.checked ? "☑ " : "☐ ";
    const children = node.children.map((child) =>
      render(child, allowLinks && tag !== "pre" && tag !== "code" && tag !== "a"),
    );
    return createElement(prose.has(tag) ? tag : Fragment, null, ...children);
  }
  return (
    <div className="chat-markdown min-w-0 overflow-x-auto text-sm wrap-anywhere" dir="auto">
      {createElement(Fragment, null, ...tree.children.map((node) => render(node, true)))}
    </div>
  );
}
