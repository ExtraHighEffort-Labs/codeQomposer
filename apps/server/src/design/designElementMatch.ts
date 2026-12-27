import { defaultTreeAdapter, type DefaultTreeAdapterMap } from "parse5";

export type HtmlNode = DefaultTreeAdapterMap["node"];
export type HtmlElement = DefaultTreeAdapterMap["element"];
export type HtmlDocument = DefaultTreeAdapterMap["document"];

export const ID_ATTRIBUTE = "data-od-id";

export const attribute = (element: HtmlElement, name: string) =>
  element.attrs.find((entry) => entry.name === name)?.value;

const childrenOf = (node: HtmlNode): ReadonlyArray<HtmlNode> => [
  ...("content" in node ? [node.content] : []),
  ...("childNodes" in node ? node.childNodes : []),
];

export function* elementsOf(root: HtmlNode): Generator<HtmlElement> {
  const pending: Array<HtmlNode> = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (defaultTreeAdapter.isElementNode(node)) yield node;
    for (const child of childrenOf(node).toReversed()) pending.push(child);
  }
}

const wordsOf = (text: string) => text.replace(/\s+/g, " ").trim();

const groupInto = <K, V>(groups: Map<K, Array<V>>, key: K, value: V) => {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
};

/**
 * The element each one was on the page before: by id, then by what it holds, by its own text, and
 * last by its place. Where a choice would be a guess, the element has no match.
 */
export const matchElements = (previous: HtmlDocument, next: HtmlDocument) => {
  const before = [...elementsOf(previous)];
  const after = [...elementsOf(next)];
  const matches = new Map<HtmlNode, HtmlNode>([[next, previous]]);
  const taken = new Set<HtmlNode>();
  const pair = (element: HtmlElement, old: HtmlElement) => {
    if (matches.has(element) || taken.has(old)) return;
    matches.set(element, old);
    taken.add(old);
  };

  const byId = new Map(before.map((old) => [attribute(old, ID_ATTRIBUTE), old]));
  for (const element of after) {
    const id = attribute(element, ID_ATTRIBUTE);
    const old = id === undefined ? undefined : byId.get(id);
    if (old) pair(element, old);
  }

  // Numbered by content, so comparing whole subtrees stays linear on a deeply nested page.
  const numbers = new Map<string, number>();
  const shapes = new Map<HtmlNode, { readonly number: number; readonly size: number }>();
  for (const element of [...before.toReversed(), ...after.toReversed()]) {
    let size = 1;
    const parts: Array<string | number> = [];
    for (const child of childrenOf(element)) {
      const shape = shapes.get(child);
      if (shape) {
        parts.push(shape.number);
        size += shape.size;
      } else if (defaultTreeAdapter.isTextNode(child) && /\S/.test(child.value)) {
        parts.push(wordsOf(child.value));
      }
    }
    const attributes = element.attrs
      .filter(({ name }) => name !== ID_ATTRIBUTE)
      .map(({ name, value }) => [name, value]);
    const content = JSON.stringify([element.tagName, attributes, parts]);
    const number = numbers.get(content) ?? numbers.size;
    numbers.set(content, number);
    shapes.set(element, { number, size });
  }

  const free = (elements: ReadonlyArray<HtmlElement> = []) =>
    elements.filter((element) => !matches.has(element) && !taken.has(element));
  const pairAlike = <K>(
    keyOf: (element: HtmlElement) => K | undefined,
    pairAll: (element: HtmlElement, old: HtmlElement) => void,
  ) => {
    const olds = new Map<K, Array<HtmlElement>>();
    const news = new Map<K, Array<HtmlElement>>();
    for (const [elements, groups] of [
      [before, olds],
      [after, news],
    ] as const) {
      for (const element of free(elements)) {
        const key = keyOf(element);
        if (key !== undefined) groupInto(groups, key, element);
      }
    }
    const sizeOf = ([first]: ReadonlyArray<HtmlElement>) => shapes.get(first!)!.size;
    // The largest first: a card settles which of several equal links inside is which.
    for (const [key, group] of [...news].toSorted(([, a], [, b]) => sizeOf(b) - sizeOf(a))) {
      const elements = free(group);
      const candidates = free(olds.get(key));
      if (elements.length !== candidates.length) continue;
      elements.forEach((element, index) => pairAll(element, candidates[index]!));
    }
  };
  pairAlike(
    (element) => shapes.get(element)!.number,
    (element, old) => {
      const inside = [...elementsOf(old)];
      let index = 0;
      for (const part of elementsOf(element)) pair(part, inside[index++]!);
    },
  );
  pairAlike((element) => {
    const text = childrenOf(element)
      .filter(defaultTreeAdapter.isTextNode)
      .map(({ value }) => value)
      .join(" ");
    return /\S/.test(text) ? `${element.tagName} ${wordsOf(text)}` : undefined;
  }, pair);

  const byTag = (node: HtmlNode) => {
    const groups = new Map<string, Array<HtmlElement>>();
    for (const child of free(childrenOf(node).filter(defaultTreeAdapter.isElementNode)))
      groupInto(groups, child.tagName, child);
    return groups;
  };
  for (const parent of [next, ...after]) {
    const old = matches.get(parent);
    if (old === undefined) continue;
    const olds = byTag(old);
    for (const [tag, elements] of byTag(parent)) {
      const candidates = olds.get(tag);
      if (candidates?.length !== elements.length) continue;
      elements.forEach((element, index) => pair(element, candidates[index]!));
    }
  }
  return matches;
};
