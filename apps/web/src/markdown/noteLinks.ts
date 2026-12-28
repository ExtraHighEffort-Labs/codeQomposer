import { knowledgeLinks } from "@t3tools/shared/knowledgeLinks";
import type { Element, ElementContent, Root, Text } from "hast";

// A summary renders as a button, which cannot hold another one.
const LITERAL_TAGS = new Set(["a", "code", "pre", "summary", "svg"]);

/**
 * Splits `[[note]]` links in prose into `button` elements that keep the source as their text. The
 * sanitizer drops authored buttons, so only this makes one. Whether a note exists is left to render,
 * which keeps the parse independent of the vault.
 */
export function addNoteLinks(tree: Root, source: string) {
  if (!source.includes("[[")) return;
  let last: { element: Element; raw: string } | undefined;

  const split = (text: Text): ElementContent[] => {
    const parts: ElementContent[] = [];
    let offset = 0;
    for (const { index, raw, target, label } of knowledgeLinks(text.value)) {
      if (index > offset) parts.push({ type: "text", value: text.value.slice(offset, index) });
      const element: Element = {
        type: "element",
        tagName: "button",
        properties: { dataNoteTarget: target, dataNoteLabel: label },
        children: [{ type: "text", value: raw }],
      };
      // Code whose closing backtick has not streamed in yet still reads as prose.
      if (text.value.slice(0, index).includes("`")) element.properties.dataNoteUnsettled = true;
      parts.push(element);
      last = { element, raw };
      offset = index + raw.length;
    }
    if (offset === 0) return [text];
    if (offset < text.value.length) parts.push({ type: "text", value: text.value.slice(offset) });
    return parts;
  };

  const visit = (parent: Root | Element) => {
    parent.children = (parent.children as ElementContent[]).flatMap((child) => {
      if (child.type === "text") return split(child);
      if (child.type === "element" && !LITERAL_TAGS.has(child.tagName)) visit(child);
      return [child];
    });
  };
  visit(tree);

  // The next characters could still make `[[a]]` into `[[a]](url)`.
  if (last && source.endsWith(last.raw)) last.element.properties.dataNoteUnsettled = true;
}
