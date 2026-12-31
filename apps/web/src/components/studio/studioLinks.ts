import type { StudioPost, ThreadId } from "@t3tools/contracts";
import { knowledgeLinks } from "@t3tools/shared/knowledgeLinks";
import { useGT } from "gt-react";
import { createContext } from "react";

interface PostDesign {
  readonly id: string;
  readonly number: number;
  readonly threadId: ThreadId;
}
export type PostDesigns = ReadonlyMap<string, PostDesign>;

export const StudioDesignsContext = createContext<PostDesigns>(new Map());

export function postDesigns(posts: readonly StudioPost[]): PostDesigns {
  return new Map(
    posts.flatMap(({ threadId, designs = [] }) =>
      designs.map(({ id, number }) => [id.toLowerCase(), { id, number, threadId }] as const),
    ),
  );
}

const DESIGN_HREF = "#studio-design=";

/** The design a link written by `useStudioText` points to. */
export function linkedDesign(href: string | null | undefined, designs: PostDesigns) {
  return href?.startsWith(DESIGN_HREF) ? designs.get(href.slice(DESIGN_HREF.length)) : undefined;
}

const DESIGN_NOTE = /(?:^|\/)design-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\.md)?$/i;
const DESIGN_NAME = /^design d(\d+)$/i;
const SPEC_NOTE = /(?:^|\/)spec-v(\d+)(?:\.md)?$/i;
// Fenced blocks, one still streaming included, then inline code.
const CODE = /(^[ \t]*(?:```|~~~)[\s\S]*?(?:^[ \t]*(?:```|~~~)[ \t]*$|$(?![\s\S]))|`[^`\n]*`)/m;

/** Rewrites `[[…]]` references outside code, so none shows a design's ID or a note's path. */
export function useStudioText(memoryPath?: string) {
  const gt = useGT();
  const memory = memoryPath?.replace(/\.md$/i, "").toLowerCase();

  function rewrite(
    text: string,
    designs: PostDesigns,
    write: (link: {
      readonly raw: string;
      readonly target: string;
      readonly label: string;
      readonly design: PostDesign | undefined;
    }) => string,
    /** The chat whose own numbers "Design D1" uses. Another chat has a different D1. */
    threadId?: ThreadId,
  ) {
    if (!text.includes("[[")) return text;
    return text
      .split(CODE)
      .map((part, position) => {
        if (position % 2 === 1) return part;
        let result = "";
        let offset = 0;
        for (const { index, raw, target, label: written } of knowledgeLinks(part)) {
          const note = target.replace(/\.md$/i, "").toLowerCase();
          if (memory && (note === memory || note === memory.split("/").at(-1))) {
            result += part.slice(offset, index) + gt`Role memory`;
            offset = index + raw.length;
            continue;
          }
          const id = DESIGN_NOTE.exec(target)?.[1]?.toLowerCase();
          const number = Number(DESIGN_NAME.exec(target)?.[1]);
          const design = id
            ? designs.get(id)
            : threadId && number
              ? [...designs.values()].find(
                  (entry) => entry.threadId === threadId && entry.number === number,
                )
              : undefined;
          const spec = SPEC_NOTE.exec(target)?.[1];
          const label =
            written !== target
              ? written
              : design
                ? gt`Design D${{ number: design.number }}`
                : id
                  ? gt`Saved design`
                  : spec
                    ? gt`Spec v${{ version: spec }}`
                    : written;
          result += part.slice(offset, index) + write({ raw, target, label, design });
          offset = index + raw.length;
        }
        return result + part.slice(offset);
      })
      .join("");
  }

  return {
    /** Every reference as its label alone, for previews. */
    plain: (text: string, designs: PostDesigns) => rewrite(text, designs, ({ label }) => label),
    /** Markdown whose designs are links. With `notes`, other references stay for the note index. */
    linked: (
      text: string,
      designs: PostDesigns,
      {
        threadId,
        notes,
        openDesigns,
      }: {
        readonly threadId?: ThreadId | undefined;
        readonly notes: boolean;
        readonly openDesigns: boolean;
      },
    ) =>
      rewrite(
        text,
        designs,
        ({ raw, target, label, design }) => {
          if (design) {
            return openDesigns ? `[${label}](${DESIGN_HREF}${design.id.toLowerCase()})` : label;
          }
          if (!notes) return label;
          // An unescaped bar would split a table cell.
          return label === target || raw.includes("|") ? raw : `[[${target}\\|${label}]]`;
        },
        threadId,
      ),
  };
}
