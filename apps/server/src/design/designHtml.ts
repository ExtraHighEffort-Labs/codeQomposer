import {
  DESIGN_FILE_MAX_CHARS,
  type DesignEditAction,
  DesignElementId,
  DesignError,
} from "@t3tools/contracts";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import {
  canMoveDesignElement,
  closesUp,
  isControlTag,
  isPressedTag,
} from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  defaultTreeAdapter,
  type DefaultTreeAdapterMap,
  html as htmlSpec,
  Parser,
  type Token,
  Tokenizer,
} from "parse5";

import {
  attribute,
  elementsOf,
  type HtmlDocument,
  type HtmlElement,
  type HtmlNode,
  ID_ATTRIBUTE,
  matchElements,
} from "./designElementMatch.ts";

const STORED_ID = /data-od-id="([A-Za-z0-9_-]{1,64})"/g;
const HTML_NAMESPACE = htmlSpec.NS.HTML;
const isDesignElementId = Schema.is(DesignElementId);
const isDesignError = Schema.is(DesignError);

// Repeated formatting tags can make a short page build millions of elements.
const MAX_ELEMENTS = 20_000;
// The parser compares each attribute with every earlier one on its tag.
const MAX_ATTRIBUTES = 256;

const REFUSED: Readonly<Record<string, string>> = {
  script: "Designs run without scripts. Remove <script>.",
  base: "Remove <base>. A design is one self-contained page.",
  // CSP does not stop preconnect and dns-prefetch.
  link: "Designs have no network. Remove <link> and use system fonts and inline styles.",
  // A nested page would escape the checks here.
  iframe: "A design can't embed another page. Remove <iframe>.",
  frame: "A design can't embed another page. Remove <frame>.",
  object: "A design can't embed another page. Remove <object>.",
  embed: "A design can't embed another page. Remove <embed>.",
};

const SELECT_CONTENT = new Set(["option", "optgroup", "hr"]);

const STAMPED = new Set(
  "a address article aside blockquote button caption dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr img input label legend li main menu nav ol p section select summary svg table tbody td textarea tfoot th thead tr ul".split(
    " ",
  ),
);
const VOID = new Set(["hr", "img", "input"]);
/** Their text is code or a value, never markup a person edits on the page. */
const RAW_TEXT = new Set(
  "iframe noembed noframes noscript plaintext script style textarea title xmp".split(" "),
);

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

const invalid = (detail: string) => new DesignError({ reason: "invalid", detail });

const tooManyAttributes = () =>
  new DesignError({
    reason: "too-large",
    detail: `An element holds at most ${MAX_ATTRIBUTES} attributes.`,
  });

const refusalOf = ({ tagName, attrs }: Token.TagToken, inSelect: boolean) => {
  const has = (name: string) => attrs.some((entry) => entry.name === name);
  if (Object.hasOwn(REFUSED, tagName)) return REFUSED[tagName];
  // CSP does not stop a refresh from leaving the page.
  if (tagName === "meta" && has("http-equiv")) {
    return "Remove <meta http-equiv>. The server sets the page's policy.";
  }
  // Pins and edits can't reach inside a shadow root.
  if (tagName === "template" && has("shadowrootmode")) {
    return "Designs can't use shadow roots. Put that markup straight on the page.";
  }
  // parse5 drops other tags here and browsers keep them, so the two could read the rest differently.
  if (inSelect && !SELECT_CONTENT.has(tagName)) {
    return `Remove <${tagName.slice(0, 40)}> from <select>. It holds only <option>, <optgroup> and <hr>.`;
  }
  return undefined;
};

class DesignTokenizer extends Tokenizer {
  protected override _createAttr(first: string) {
    const token = this.currentToken;
    if (token && "attrs" in token && token.attrs.length >= MAX_ATTRIBUTES) {
      throw tooManyAttributes();
    }
    super._createAttr(first);
  }
}

/** Checks tags as they are read, because the finished tree lacks the ones the parser dropped. */
class DesignParser extends Parser<DefaultTreeAdapterMap> {
  override tokenizer = new DesignTokenizer(this.options, this);

  override onStartTag(token: Token.TagToken) {
    const { openElements } = this;
    const inSelect =
      openElements.stackTop >= 0 && openElements.hasInSelectScope(htmlSpec.TAG_ID.SELECT);
    const refused = refusalOf(token, inSelect);
    if (refused !== undefined) throw invalid(refused);
    super.onStartTag(token);
  }
}

const parseHtml = Effect.fnUntraced(function* (html: string) {
  let count = 0;
  return yield* Effect.try({
    try: () =>
      DesignParser.parse<DefaultTreeAdapterMap>(html, {
        sourceCodeLocationInfo: true,
        treeAdapter: {
          ...defaultTreeAdapter,
          createElement: (...element) => {
            if (++count > MAX_ELEMENTS) {
              throw new DesignError({
                reason: "too-large",
                detail: "This page has too many elements. Make it simpler.",
              });
            }
            return defaultTreeAdapter.createElement(...element);
          },
          // Repeated <html> and <body> tags add their attributes to the first one.
          adoptAttributes: (element, attrs) => {
            if (element.attrs.length + attrs.length > MAX_ATTRIBUTES) throw tooManyAttributes();
            defaultTreeAdapter.adoptAttributes(element, attrs);
          },
        },
      }),
    catch: (cause) =>
      isDesignError(cause) ? cause : invalid("This page's HTML couldn't be read."),
  });
});

const childElements = (element: HtmlElement) =>
  element.childNodes.filter(defaultTreeAdapter.isElementNode);

const ownText = (element: HtmlElement) =>
  element.childNodes.filter(defaultTreeAdapter.isTextNode).filter((node) => /\S/.test(node.value));

function readableText(element: HtmlElement) {
  const pending: HtmlNode[] = [element];
  let text = "";
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (defaultTreeAdapter.isTextNode(node)) text += node.value;
    else if (defaultTreeAdapter.isElementNode(node)) {
      if (node.tagName === "br") text += " ";
      if (
        node.tagName !== "style" &&
        node.tagName !== "script" &&
        node.namespaceURI === HTML_NAMESPACE
      ) {
        pending.push(...node.childNodes.toReversed());
      }
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

/** The page's distinct headings, in order. */
export const designOutline = Effect.fn("designHtml.outline")(function* (html: string) {
  const headings = new Set<string>();
  for (const element of elementsOf(yield* parseHtml(html))) {
    if (element.namespaceURI !== HTML_NAMESPACE || !/^h[1-3]$/.test(element.tagName)) continue;
    const text = graphemePrefix(readableText(element), 80).trimEnd();
    if (text) headings.add(text);
    if (headings.size === 12) break;
  }
  return [...headings];
});

const pageName = Effect.fnUntraced(function* (html: string) {
  const document = yield* parseHtml(html);
  const elements = [...elementsOf(document)].filter((node) => node.namespaceURI === HTML_NAMESPACE);
  for (const tag of ["h1", "title", "h2", "p"]) {
    const candidate = elements.find((element) => element.tagName === tag);
    if (!candidate) continue;
    const name = readableText(candidate);
    if (name && !/^(?:page title|untitled|document)$/i.test(name)) {
      const short = name.length <= 60 ? name : graphemePrefix(name, 59).trimEnd() + "…";
      return { name: short, fromBodyText: tag === "p" };
    }
  }
  return { name: "Untitled design", fromBodyText: false };
});

export const designSnapshotName = Effect.fn("designHtml.snapshotName")(function* (html: string) {
  return (yield* pageName(html)).name;
});

/** Whether a version's name is only the page's first paragraph, which can hold sample or real data. */
export const isBodyTextName = Effect.fn("designHtml.isBodyTextName")(function* (
  html: string,
  name: string | undefined,
) {
  const page = yield* pageName(html);
  return page.fromBodyText && page.name === name;
});

const isStamped = (element: HtmlElement) => {
  if (element.tagName === "svg") {
    const parent = element.parentNode;
    return parent !== null && "namespaceURI" in parent && parent.namespaceURI === HTML_NAMESPACE;
  }
  return (
    element.namespaceURI === HTML_NAMESPACE &&
    (STAMPED.has(element.tagName) ||
      (!RAW_TEXT.has(element.tagName) && ownText(element).length > 0))
  );
};

interface Patch {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const applyPatches = (source: string, patches: ReadonlyArray<Patch>) => {
  const parts: Array<string> = [];
  let cursor = 0;
  for (const patch of patches.toSorted((left, right) => left.start - right.start)) {
    parts.push(source.slice(cursor, patch.start), patch.text);
    cursor = patch.end;
  }
  return parts.join("") + source.slice(cursor);
};

/** Undefined for elements the parser added itself, such as an omitted `<body>`. */
const startTagOf = (element: HtmlElement) =>
  element.sourceCodeLocation?.startTag ?? element.sourceCodeLocation ?? undefined;

const setAttribute = (
  html: string,
  element: HtmlElement,
  name: string,
  value: string,
): Patch | undefined => {
  const tag = startTagOf(element);
  if (tag === undefined) return undefined;
  const escaped = value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const existing = element.sourceCodeLocation?.attrs?.[name];
  if (existing) {
    return { start: existing.startOffset, end: existing.endOffset, text: `${name}="${escaped}"` };
  }
  // Read from the source: the parser renames some tags, such as `image` to `img`.
  let end = tag.startOffset + 1;
  while (end < html.length && !/[\s/>]/.test(html[end]!)) end += 1;
  return { start: end, end, text: ` ${name}="${escaped}"` };
};

/**
 * Checks a page and gives the elements a person can edit or move the ids that pins and edits point
 * at. Valid ids stay as they are; a repeated one is replaced after its first use. An element that
 * lost its id since `previous` gets it back, and no other element takes a lost id. On a page near the
 * size limit, the last elements go without.
 */
export const prepareDesignHtml = Effect.fn("designHtml.prepare")(function* (
  source: string,
  previous = "",
) {
  if (source.length > DESIGN_FILE_MAX_CHARS) return yield* tooLarge();
  const html = source.replace(/^\uFEFF/, "");
  if (html.trim() === "") return yield* invalid("index.html is empty. Write a whole page.");
  const document = yield* parseHtml(html);

  const elements = [...elementsOf(document)];
  const taken = new Set<string>();
  for (const element of elements) {
    const id = attribute(element, ID_ATTRIBUTE);
    if (id !== undefined) taken.add(id);
  }
  const lost = Array.from(previous.matchAll(STORED_ID), ([, id]) => id!).filter(
    (id) => !taken.has(id),
  );
  const matches =
    lost.length === 0
      ? undefined
      : yield* parseHtml(previous).pipe(
          Effect.map((before) => matchElements(before, document)),
          Effect.orElseSucceed(() => undefined),
        );
  for (const id of lost) taken.add(id);

  const patches: Array<Patch> = [];
  const returned: Array<Patch> = [];
  const added: Array<Patch> = [];
  if (!document.childNodes.some(defaultTreeAdapter.isDocumentTypeNode)) {
    patches.push({ start: 0, end: 0, text: "<!doctype html>\n" });
  }
  const used = new Set<string>();
  const counters = new Map<string, number>();
  // Misnested formatting makes the parser build several elements from one tag.
  const stampedTags = new Set<number>();
  let idLength = 0;
  for (const element of elements) {
    const start = startTagOf(element)?.startOffset;
    if (start === undefined || stampedTags.has(start)) continue;
    const id = attribute(element, ID_ATTRIBUTE);
    const old = id === undefined ? matches?.get(element) : undefined;
    const oldId =
      old && defaultTreeAdapter.isElementNode(old) ? attribute(old, ID_ATTRIBUTE) : undefined;
    if (id === undefined && oldId === undefined && !isStamped(element)) continue;
    stampedTags.add(start);
    const written = element.sourceCodeLocation?.attrs?.[ID_ATTRIBUTE];
    if (written) idLength += written.endOffset - written.startOffset + 1;
    if (id !== undefined && isDesignElementId(id) && !used.has(id)) {
      used.add(id);
      continue;
    }
    if (oldId !== undefined && isDesignElementId(oldId) && !used.has(oldId)) {
      used.add(oldId);
      const patch = setAttribute(html, element, ID_ATTRIBUTE, oldId);
      if (patch) returned.push(patch);
      continue;
    }
    const tag = element.tagName.replace(/[^A-Za-z0-9-]/g, "-").slice(0, 40);
    let number = counters.get(tag) ?? 0;
    do number += 1;
    while (taken.has(`${tag}-${number}`));
    counters.set(tag, number);
    const patch = setAttribute(html, element, ID_ATTRIBUTE, `${tag}-${number}`);
    if (patch) (id === undefined ? added : patches).push(patch);
  }
  let length = html.length;
  for (const { start, end, text } of patches) length += text.length - (end - start);
  if (length > DESIGN_FILE_MAX_CHARS) return yield* tooLarge();
  const pageLength = length - idLength;
  const addUpTo = (limit: number, more: ReadonlyArray<Patch>) => {
    for (const patch of more) {
      if (length + patch.text.length > limit) return;
      length += patch.text.length;
      patches.push(patch);
    }
  };
  addUpTo(DESIGN_FILE_MAX_CHARS, returned);
  // New ids take at most half of the room the page leaves, so later edits still fit.
  addUpTo((pageLength + DESIGN_FILE_MAX_CHARS) / 2, added);
  return applyPatches(html, patches);
});

/** A stored page with the ids it was saved without, the same ones each time until it is saved. */
export const readableDesignHtml = (html: string) =>
  prepareDesignHtml(html).pipe(Effect.orElseSucceed(() => html));

/**
 * The one place `oldText` occurs, or null. An agent may quote the page as it wrote it, so ids it
 * does not mention are looked past.
 */
export const locateDesignText = (content: string, oldText: string) => {
  const onlyOne = (text: string) => {
    const at = oldText === "" ? -1 : text.indexOf(oldText);
    return at !== -1 && text.indexOf(oldText, at + 1) === -1 ? at : null;
  };
  if (oldText === "" || content.includes(oldText)) {
    const start = onlyOne(content);
    return start === null ? null : { start, end: start + oldText.length };
  }
  const parts: Array<string> = [];
  const hidden: Array<{ readonly at: number; readonly length: number }> = [];
  let cursor = 0;
  let length = 0;
  for (const match of content.matchAll(/ data-od-id="([A-Za-z0-9_-]{1,64})"/g)) {
    if (oldText.includes(match[0].slice(1))) continue;
    const kept = content.slice(cursor, match.index);
    parts.push(kept);
    length += kept.length;
    hidden.push({ at: length, length: match[0].length });
    cursor = match.index + match[0].length;
  }
  const at = onlyOne(parts.join("") + content.slice(cursor));
  if (at === null) return null;
  let start = at;
  let end = at + oldText.length;
  for (const id of hidden) {
    if (id.at <= at) start += id.length;
    if (id.at < at + oldText.length) end += id.length;
  }
  return { start, end };
};

export const tooLarge = () =>
  new DesignError({
    reason: "too-large",
    detail: `A design file holds at most ${DESIGN_FILE_MAX_CHARS.toLocaleString("en-US")} characters.`,
  });

const findElement = Effect.fnUntraced(function* (html: string, designId: DesignElementId) {
  return yield* findIn(yield* parseHtml(html), designId);
});

const findIn = Effect.fnUntraced(function* (document: HtmlDocument, designId: DesignElementId) {
  for (const element of elementsOf(document)) {
    if (attribute(element, ID_ATTRIBUTE) === designId && startTagOf(element)) return element;
  }
  return yield* new DesignError({
    reason: "not-found",
    detail: "That element is no longer on the page.",
  });
});

const mixedText = () =>
  invalid("This text has other elements inside it. Ask the agent to change it.");

/** The page's own bridge offers editing under the same rule: one run of text in the element. */
export const setDesignText = Effect.fn("designHtml.setText")(function* (
  html: string,
  designId: DesignElementId,
  text: string,
) {
  const element = yield* findElement(html, designId);
  const [node, another] = ownText(element);
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  if (element.namespaceURI !== HTML_NAMESPACE || RAW_TEXT.has(element.tagName) || another) {
    return yield* mixedText();
  }
  if (node === undefined) {
    const location = element.sourceCodeLocation;
    if (childElements(element).length > 0 || !location?.startTag || !location.endTag) {
      return yield* mixedText();
    }
    const { startTag, endTag } = location;
    return applyPatches(html, [
      { start: startTag.endOffset, end: endTag.startOffset, text: escaped },
    ]);
  }
  const range = node.sourceCodeLocation;
  if (!range) return yield* mixedText();
  const source = html.slice(range.startOffset, range.endOffset);
  // Misplaced markup can sit inside the range of one text node.
  if (/<[A-Za-z]/.test(source)) return yield* mixedText();
  const start = range.startOffset + (source.length - source.trimStart().length);
  const end = range.endOffset - (source.length - source.trimEnd().length);
  return applyPatches(html, [{ start, end, text: escaped }]);
});

export const setDesignLink = Effect.fn("designHtml.setLink")(function* (
  html: string,
  designId: DesignElementId,
  href: string,
) {
  const element = yield* findElement(html, designId);
  if (element.tagName !== "a" || element.namespaceURI !== HTML_NAMESPACE) {
    return yield* invalid("That element isn't a link.");
  }
  // The URL parser drops the tabs and newlines a browser would, as in `java\nscript:`.
  const url = URL.parse(href, "https://design.invalid/");
  if (!url || !LINK_PROTOCOLS.has(url.protocol)) {
    return yield* invalid("Use a web address, a path, an email address or a phone number.");
  }
  const patch = setAttribute(html, element, "href", href.trim());
  return patch ? applyPatches(html, [patch]) : html;
});

const isBlank = (node: HtmlNode) => defaultTreeAdapter.isTextNode(node) && !/\S/.test(node.value);

const spaceBefore = (html: string, offset: number) =>
  /\s*$/.exec(html.slice(Math.max(0, offset - 1_000), offset))![0];

/** What a page holds, without the whitespace that lays out its file. */
const contentOf = (document: HtmlDocument) => {
  const parts: Array<string> = [];
  let text = "";
  const flush = () => {
    const words = text.replace(/\s+/g, " ").trim();
    if (words !== "") parts.push(JSON.stringify(words));
    text = "";
  };
  const pending: Array<HtmlNode | string> = [document];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (typeof node === "string") {
      flush();
      parts.push(node);
      continue;
    }
    if (defaultTreeAdapter.isTextNode(node)) {
      text += node.value;
      continue;
    }
    if (defaultTreeAdapter.isElementNode(node)) {
      flush();
      parts.push(`<${node.tagName} ${JSON.stringify(node.attrs)}>`);
      pending.push(`</${node.tagName}>`);
    }
    if ("content" in node) pending.push(node.content);
    if ("childNodes" in node) pending.push(...node.childNodes.toReversed());
  }
  flush();
  return parts.join("");
};

const cannotMove = () => invalid("That part can't go there.");

/**
 * Moves an element beside another one, or to the end of one that is empty, as part of the page's
 * structure. Nothing else on the page changes.
 */
export const moveDesignElement = Effect.fn("designHtml.move")(function* (
  html: string,
  { designId, place, targetId }: Omit<Extract<DesignEditAction, { _tag: "move" }>, "_tag">,
) {
  const document = yield* parseHtml(html);
  const element = yield* findIn(document, designId);
  const target = yield* findIn(document, targetId);
  if (target === element) return html;
  const parent = place === "inside" ? target : target.parentNode;
  if (parent === null || !defaultTreeAdapter.isElementNode(parent)) return yield* cannotMove();

  const siblings = parent.childNodes.filter((node) => !isBlank(node));
  const at = place === "inside" ? siblings.length : siblings.indexOf(target);
  const next = siblings[place === "after" ? at + 1 : at];
  const there = place === "before" ? siblings[at - 1] : place === "after" ? next : siblings.at(-1);
  if (there === element) return html;

  let inBody = false;
  let inPressed = false;
  for (
    let node: HtmlNode | null = parent;
    node !== null && defaultTreeAdapter.isElementNode(node);
    node = node.parentNode
  ) {
    if (node === element) return yield* cannotMove();
    inPressed ||= isPressedTag(node.tagName);
    inBody ||= node.tagName === "body";
  }
  const allowed =
    inBody &&
    parent.namespaceURI === HTML_NAMESPACE &&
    (element.namespaceURI === HTML_NAMESPACE || element.tagName === "svg") &&
    canMoveDesignElement({
      tag: element.tagName,
      parentTag: parent.tagName,
      sameParent: element.parentNode === parent,
      nextTag: next && defaultTreeAdapter.isElementNode(next) ? next.tagName : null,
      parentIsText: ownText(parent).length > 0 && childElements(parent).length === 0,
      inPressed,
      hasControl: [...elementsOf(element)].some(({ tagName }) => isControlTag(tagName)),
    });
  const from = element.sourceCodeLocation;
  const to = target.sourceCodeLocation;
  if (!allowed || !from || !to) return yield* cannotMove();

  const lead = spaceBefore(html, from.startOffset);
  const rest = html.slice(from.endOffset, from.endOffset + 1_000);
  const trail = /^\s*/.exec(rest)![0];
  const inWords = lead === "" ? html[from.startOffset - 1] !== ">" : /^[^\s<]/.test(rest);
  const closing = lead !== "" && closesUp(rest);
  // Its own line goes with it, or else the space that follows it. Words around it stay apart.
  const removed =
    inWords && !closing
      ? { start: from.startOffset, end: from.endOffset }
      : lead === ""
        ? { start: from.startOffset, end: from.endOffset + trail.length }
        : { start: from.startOffset - lead.length, end: from.endOffset };
  const closed = from.endTag || VOID.has(element.tagName) ? "" : `</${element.tagName}>`;
  const moved = html.slice(from.startOffset, from.endOffset) + closed;
  const space = spaceBefore(html, to.startOffset);
  const inserted =
    place === "before"
      ? { start: to.startOffset, text: moved + space }
      : place === "after"
        ? { start: to.endOffset, text: space + moved }
        : { start: to.endTag?.startOffset ?? to.endOffset, text: moved };
  if (inserted.start > removed.start && inserted.start < removed.end) return yield* cannotMove();
  const result = applyPatches(html, [
    { ...inserted, end: inserted.start },
    { ...removed, text: "" },
  ]);
  if (result.length > DESIGN_FILE_MAX_CHARS) return yield* tooLarge();

  const around = element.parentNode?.childNodes ?? [];
  const earlier = around[around.indexOf(element) - 1];
  if (closing && earlier && defaultTreeAdapter.isTextNode(earlier)) {
    earlier.value = earlier.value.trimEnd();
  }
  defaultTreeAdapter.detachNode(element);
  if (next) defaultTreeAdapter.insertBefore(parent, element, next);
  else defaultTreeAdapter.appendChild(parent, element);
  // Omitted end tags and misplaced markup can make a browser read the new source differently.
  return contentOf(yield* parseHtml(result)) === contentOf(document) ? result : yield* cannotMove();
});
