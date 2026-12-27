/** One element whose text or link can be changed on the page. */
export interface DesignText {
  readonly designId: string;
  readonly tag: string;
  /** Null when other elements inside split the text. */
  readonly text: string | null;
  /** Null unless the element is a link. */
  readonly href: string | null;
}

/** What the user is typing for one element, beside what the page said when they started. */
export interface DesignTextDraft extends DesignText {
  readonly base: Pick<DesignText, "text" | "href">;
  /** The revision `base` was read at. Older pages say nothing about it. */
  readonly revision: number;
}

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const NOT_EDITABLE = "img, svg, input, textarea, title, style, script, noscript, template, iframe";

// The same rule as the page's bridge and the server's editor: one run of text in the element.
const editableText = (element: Element) => {
  if (element.namespaceURI !== HTML_NAMESPACE || element.matches(NOT_EDITABLE)) return null;
  const texts = [...element.childNodes].filter(
    (node) => node.nodeType === 3 && /\S/.test(node.nodeValue ?? ""),
  );
  if (texts.length === 1) return (texts[0]!.nodeValue ?? "").trim();
  return texts.length === 0 && element.children.length === 0 ? "" : null;
};

/** Line breaks inside a tag are only how the file is laid out, except where the page shows them. */
export const readableText = ({ tag, text }: Pick<DesignText, "tag" | "text">) =>
  text === null || tag === "pre" ? text : text.replace(/\s+/g, " ");

/** Every element an edit can name, in page order. A parsed document loads and runs nothing. */
export function readDesignTexts(html: string): readonly DesignText[] {
  const document = new DOMParser().parseFromString(html, "text/html");
  return [...document.querySelectorAll("[data-od-id]")].map((element) => ({
    designId: element.getAttribute("data-od-id") ?? "",
    tag: element.localName,
    text: readableText({ tag: element.localName, text: editableText(element) }),
    href: element.localName === "a" ? (element.getAttribute("href") ?? "") : null,
  }));
}

const FIELDS = ["text", "href"] as const;

export const isTouched = (draft: DesignTextDraft) =>
  FIELDS.some((field) => draft[field] !== draft.base[field]);

/** Whether the page changed something the user is also changing. */
export const isOvertaken = (draft: DesignTextDraft, page: DesignText) =>
  FIELDS.some((field) => draft[field] !== draft.base[field] && page[field] !== draft.base[field]);

/**
 * Follows the page wherever the user typed nothing, and keeps every typed value. Returns the same
 * draft when there is nothing to follow.
 */
export function followPage(draft: DesignTextDraft, page: DesignText): DesignTextDraft {
  const follow = (field: (typeof FIELDS)[number]) =>
    draft[field] === draft.base[field] || draft[field] === page[field];
  if (!FIELDS.some((field) => follow(field) && page[field] !== draft.base[field])) return draft;
  const text = follow("text") ? page.text : draft.text;
  const href = follow("href") ? page.href : draft.href;
  return {
    ...draft,
    text,
    href,
    base: {
      text: follow("text") ? page.text : draft.base.text,
      href: follow("href") ? page.href : draft.base.href,
    },
  };
}
