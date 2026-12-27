import {
  PREVIEW_FEEDBACK_HINT_KINDS,
  PREVIEW_FEEDBACK_HINT_MAX_ELEMENTS,
  PREVIEW_FEEDBACK_HINT_MAX_FIELDS,
  PREVIEW_FEEDBACK_HINT_STYLE_KEYS,
  PREVIEW_FEEDBACK_HINT_TAGS,
  type PreviewFeedbackElement,
  type PreviewFeedbackHints,
  type PreviewFeedbackRect,
} from "@t3tools/contracts";

export const EMPTY_PREVIEW_FEEDBACK_HINTS: PreviewFeedbackHints = { elements: [], fields: [] };

/**
 * Runs unchanged inside both kinds of Preview guest and changes nothing on the page. It reads
 * geometry and a few computed styles only: never text, values, attributes or markup. A desktop
 * guest runs it in the page's own world, so its answer goes through `sanitizePreviewFeedbackHints`.
 */
export const PREVIEW_FEEDBACK_HINTS_SCRIPT = `(() => {
  const width = innerWidth;
  const height = innerHeight;
  if (!(width > 0 && height > 0) || !document.documentElement) return null;
  const KINDS = [
    ["field", "input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]), textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=searchbox], [role=combobox]"],
    ["button", "button, summary, input[type=button], input[type=submit], input[type=reset], input[type=image], [role=button]"],
    ["link", "a[href], [role=link]"],
    ["heading", "h1, h2, h3, h4, h5, h6, [role=heading]"],
    ["label", "label"],
    ["image", "img, svg:not(svg svg), picture, canvas, video, [role=img]"],
  ];
  const STYLES = ${JSON.stringify(PREVIEW_FEEDBACK_HINT_STYLE_KEYS)};
  const selector = KINDS.map(([, each]) => each).join(", ");
  const kindOf = (element) => {
    for (const [kind, each] of KINDS) if (element.matches(each)) return kind;
    return null;
  };
  const rectOf = (element) => {
    const box = element.getBoundingClientRect();
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const right = Math.min(width, box.right);
    const bottom = Math.min(height, box.bottom);
    if (right - left < 2 || bottom - top < 2) return null;
    return [left / width, top / height, (right - left) / width, (bottom - top) / height];
  };
  const shown = (element) =>
    typeof element.checkVisibility !== "function" ||
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const elements = [];
  const fields = [];
  const nodes = document.querySelectorAll(selector);
  const limit = Math.min(nodes.length, 4000);
  for (let index = 0; index < limit; index += 1) {
    const element = nodes[index];
    const kind = kindOf(element);
    if (!kind) continue;
    // An editable region counts once, at its outermost element.
    if (kind === "field" && element.parentElement?.isContentEditable) continue;
    if (!shown(element)) continue;
    const rect = rectOf(element);
    if (!rect) continue;
    if (kind === "field" && fields.length < ${PREVIEW_FEEDBACK_HINT_MAX_FIELDS}) fields.push(rect);
    if (elements.length >= ${PREVIEW_FEEDBACK_HINT_MAX_ELEMENTS}) {
      if (fields.length >= ${PREVIEW_FEEDBACK_HINT_MAX_FIELDS}) break;
      continue;
    }
    const computed = getComputedStyle(element);
    const styles = {};
    for (const key of STYLES) styles[key] = computed.getPropertyValue(key);
    elements.push({ kind, tag: element.localName, rect, styles });
  }
  return { elements, fields };
})()`;

const KINDS: ReadonlySet<string> = new Set(PREVIEW_FEEDBACK_HINT_KINDS);
const TAGS: ReadonlySet<string> = new Set(PREVIEW_FEEDBACK_HINT_TAGS);

const COLOR =
  /^(?:rgba?\([\d.\s,/%]+\)|color\([a-z\d.\s,/%-]+\)|(?:ok)?(?:lab|lch)\([\d.\s,/%-]+\)|transparent)$/;
const LENGTH = /^\d{1,4}(?:\.\d{1,3})?px$/;
const STYLE_PATTERNS: Record<(typeof PREVIEW_FEEDBACK_HINT_STYLE_KEYS)[number], RegExp> = {
  color: COLOR,
  "background-color": COLOR,
  // Family names only: letters, digits, spaces, quotes, commas and dashes.
  "font-family": /^[\w\s,"'.-]{1,128}$/,
  "font-size": LENGTH,
  "font-weight": /^(?:[1-9]00|normal|bold|lighter|bolder)$/,
  "line-height": /^(?:normal|\d{1,4}(?:\.\d{1,3})?px)$/,
  "text-align": /^(?:left|right|center|justify|start|end|match-parent)$/,
  "border-radius": /^\d{1,4}(?:\.\d{1,3})?(?:px|%)(?: \d{1,4}(?:\.\d{1,3})?(?:px|%)){0,3}$/,
};

const round = (value: number) => Math.round(value * 10_000) / 10_000;

const fraction = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value)
    ? round(Math.min(1, Math.max(0, value)))
    : null;

export function sanitizeRect(raw: unknown): PreviewFeedbackRect | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const [x, y, width, height] = raw.map(fraction);
  if (x == null || y == null || width == null || height == null) return null;
  const rect = {
    x,
    y,
    width: round(Math.min(width, 1 - x)),
    height: round(Math.min(height, 1 - y)),
  };
  return rect.width > 0 && rect.height > 0 ? rect : null;
}

export function sanitizeStyles(raw: unknown): PreviewFeedbackElement["styles"] {
  if (typeof raw !== "object" || raw === null) return {};
  const styles: Record<string, string> = {};
  for (const key of PREVIEW_FEEDBACK_HINT_STYLE_KEYS) {
    const value: unknown = Reflect.get(raw, key);
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed.length <= 128 && STYLE_PATTERNS[key].test(trimmed)) styles[key] = trimmed;
  }
  return styles;
}

function sanitizeElement(raw: unknown): PreviewFeedbackElement | null {
  if (typeof raw !== "object" || raw === null) return null;
  const kind: unknown = Reflect.get(raw, "kind");
  const tag: unknown = Reflect.get(raw, "tag");
  if (typeof kind !== "string" || !KINDS.has(kind)) return null;
  const rect = sanitizeRect(Reflect.get(raw, "rect"));
  if (!rect) return null;
  return {
    kind: kind as PreviewFeedbackElement["kind"],
    tag: (typeof tag === "string" && TAGS.has(tag) ? tag : "div") as PreviewFeedbackElement["tag"],
    rect,
    styles: sanitizeStyles(Reflect.get(raw, "styles")),
  };
}

/** Whether two page URLs name the same document: equal once their fragments are dropped. */
export function isSameFeedbackPage(actual: string, expected: string): boolean {
  const page = URL.parse(actual);
  const target = URL.parse(expected);
  if (!page || !target) return actual === expected;
  page.hash = "";
  target.hash = "";
  return page.href === target.href;
}

/** Keeps only what the hint contract allows from a guest's answer; anything else is dropped. */
export function sanitizePreviewFeedbackHints(raw: unknown): PreviewFeedbackHints {
  if (typeof raw !== "object" || raw === null) return EMPTY_PREVIEW_FEEDBACK_HINTS;
  const elements: unknown = Reflect.get(raw, "elements");
  const fields: unknown = Reflect.get(raw, "fields");
  if (!Array.isArray(elements) || !Array.isArray(fields)) return EMPTY_PREVIEW_FEEDBACK_HINTS;
  return {
    elements: elements
      .slice(0, PREVIEW_FEEDBACK_HINT_MAX_ELEMENTS)
      .map(sanitizeElement)
      .filter((element) => element !== null),
    fields: fields
      .slice(0, PREVIEW_FEEDBACK_HINT_MAX_FIELDS)
      .map(sanitizeRect)
      .filter((rect) => rect !== null),
  };
}
