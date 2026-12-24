import type { useGT } from "gt-react";
import type { GuideActivity, GuideArtifact } from "./guide";

export type LibraryKind = "website" | "image" | "document" | "note";
export type GuideArtifactFilter = "all" | LibraryKind;

export function libraryKind(artifact: GuideArtifact): LibraryKind {
  if (artifact.kind === "preview") return "website";
  if (artifact.kind === "image") return "image";
  if (
    artifact.attachmentId ||
    (artifact.group.startsWith("work:") && artifact.mime === "text/markdown")
  )
    return "document";
  return "note";
}

// A saved website version is a capture. Only HTML previews have source code.
export function isArtifactImage(artifact: GuideArtifact): boolean {
  return artifact.kind === "image" || artifact.previewId !== null;
}

/** A saved Preview page has versions. Anything else an agent saves has revisions. */
export function savedName(
  artifact: Pick<GuideArtifact, "previewId" | "version">,
  gt: ReturnType<typeof useGT>,
): string {
  const { previewId, version } = artifact;
  return previewId === null ? gt`Revision ${{ version }}` : gt`Version ${{ version }}`;
}

export interface GuideArtifactGroup {
  readonly group: string;
  readonly title: string;
  readonly kind: LibraryKind;
  readonly latest: GuideArtifact;
  readonly versions: readonly GuideArtifact[];
}

export interface GuideDiffLine {
  readonly kind: "same" | "add" | "remove";
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
}

export interface GuideDiffResult {
  readonly lines: readonly GuideDiffLine[];
  readonly addedCount: number;
  readonly removedCount: number;
  readonly keptCount: number;
  readonly truncated: boolean;
}

export interface GuideDiffSummaryItem {
  readonly kind: "add" | "remove" | "same";
  readonly text: string;
}

export type GuideNoteBlock =
  | {
      readonly key: string;
      readonly type: "heading";
      readonly level: 1 | 2 | 3;
      readonly text: string;
    }
  | { readonly key: string; readonly type: "code"; readonly text: string }
  | { readonly key: string; readonly type: "quote"; readonly text: string }
  | {
      readonly key: string;
      readonly type: "list";
      readonly ordered: boolean;
      readonly items: readonly {
        readonly key: string;
        readonly text: string;
        readonly checked: boolean | null;
      }[];
    }
  | { readonly key: string; readonly type: "paragraph"; readonly text: string };

// Empty sandbox blocks scripts, forms, popups and top navigation; CSP blocks all network loads.
const GUIDE_HTML_PREVIEW_POLICY =
  "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const SAFE_IMG_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml)(?:[;,]|$)/i;
const SAFE_MEDIA_DATA_URL = /^data:(?:audio|video)\/[a-z0-9.+-]+(?:[;,]|$)/i;
const SAFE_FONT_DATA_URL =
  /^data:(?:font\/[a-z0-9.+-]+|application\/(?:font-[a-z0-9.+-]+|vnd\.ms-fontobject|x-font-[a-z0-9.+-]+))(?:[;,]|$)/i;
const UNSAFE_SCHEME = /^(?:javascript|vbscript|file|blob|data):/i;
const BLOCKED_PREVIEW_ELEMENTS =
  "script, base, link, meta[http-equiv], iframe, frame, frameset, object, embed, applet, portal";
const BLOCKED_PREVIEW_ATTRS = new Set([
  "target",
  "formtarget",
  "ping",
  "srcdoc",
  "action",
  "formaction",
  "background",
  "dynsrc",
  "lowsrc",
  "xlink:actuate",
  "srcset",
]);
const MAX_LCS_CELLS = 250_000;
const MAX_DIFF_SUMMARY_ITEMS = 4;

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "application/pdf": ".pdf",
  "text/html": ".html",
  "application/xhtml+xml": ".xhtml",
  "image/svg+xml": ".svg",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/x-icon": ".ico",
  "text/markdown": ".md",
  "text/plain": ".txt",
  "application/json": ".json",
  "text/csv": ".csv",
};

const MIME_SHORT_LABELS: Readonly<Record<string, string>> = {
  "application/pdf": "PDF",
  "text/html": "HTML",
  "application/xhtml+xml": "XHTML",
  "image/svg+xml": "SVG",
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "image/gif": "GIF",
  "image/avif": "AVIF",
  "image/bmp": "BMP",
  "image/x-icon": "ICO",
  "text/markdown": "Markdown",
  "text/plain": "Text",
  "application/json": "JSON",
  "text/csv": "CSV",
};

function stripControlAndWhitespace(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 32 && code !== 127) out += value[i];
  }
  return out;
}

export function normalizeMime(mime: string | null | undefined): string {
  if (!mime) return "";
  return mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function isSvgArtifact(artifact: GuideArtifact, blobMime?: string | null): boolean {
  const mime = normalizeMime(blobMime) || normalizeMime(artifact.mime);
  return mime === "image/svg+xml";
}

export function isSafeDataMediaUrl(value: string, kind: "img" | "media" | "font"): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  if (kind === "img") return SAFE_IMG_DATA_URL.test(trimmed);
  if (kind === "media") return SAFE_MEDIA_DATA_URL.test(trimmed);
  return SAFE_FONT_DATA_URL.test(trimmed);
}

export function isSafePreviewHref(value: string): boolean {
  const compact = stripControlAndWhitespace(value);
  if (compact.length === 0) return true;
  if (compact.startsWith("#")) return true;
  return !UNSAFE_SCHEME.test(compact);
}

export function sanitizeCssForPreview(css: string): string {
  const withoutImports = css.replace(/@import\b[^;]*(?:;|$)/gi, "");
  return withoutImports.replace(
    /url\(\s*(['"]?)(.*?)\1\s*\)/gi,
    (_match, quote: string, raw: string) => {
      const trimmed = raw.trim();
      if (trimmed.startsWith("#")) return `url(${quote}${trimmed}${quote})`;
      if (isSafeDataMediaUrl(trimmed, "img") || isSafeDataMediaUrl(trimmed, "font")) {
        return `url(${quote}${trimmed}${quote})`;
      }
      return "none";
    },
  );
}

function sanitizeElementAttributes(element: Element): void {
  const tag = element.tagName.toLowerCase();
  for (const attr of Array.from(element.attributes)) {
    const name = attr.name.toLowerCase();
    const value = attr.value;
    if (name.startsWith("on") || BLOCKED_PREVIEW_ATTRS.has(name)) {
      element.removeAttribute(attr.name);
      continue;
    }
    if (name === "style") {
      element.setAttribute(attr.name, sanitizeCssForPreview(value));
      continue;
    }
    if (name === "src" || name === "poster") {
      const allowed =
        name === "poster" || tag === "img" || tag === "image" || tag === "feimage"
          ? isSafeDataMediaUrl(value, "img")
          : tag === "audio" || tag === "video" || tag === "source" || tag === "track"
            ? isSafeDataMediaUrl(value, "media")
            : false;
      if (!allowed) element.removeAttribute(attr.name);
      continue;
    }
    if (name === "href" || name === "xlink:href") {
      if (tag === "use") {
        if (!value.trim().startsWith("#")) element.removeAttribute(attr.name);
      } else if (tag === "image" || tag === "feimage") {
        if (!isSafeDataMediaUrl(value, "img") && !value.trim().startsWith("#")) {
          element.removeAttribute(attr.name);
        }
      } else if (!isSafePreviewHref(value)) {
        element.removeAttribute(attr.name);
      }
    }
  }
}

function sanitizeHtmlPreviewDocument(page: Document): string {
  for (const element of page.querySelectorAll(BLOCKED_PREVIEW_ELEMENTS)) {
    element.remove();
  }
  for (const style of page.querySelectorAll("style")) {
    style.textContent = sanitizeCssForPreview(style.textContent ?? "");
  }
  for (const element of page.querySelectorAll("*")) {
    sanitizeElementAttributes(element);
  }
  const charset = page.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = GUIDE_HTML_PREVIEW_POLICY;
  const prefetch = page.createElement("meta");
  prefetch.httpEquiv = "x-dns-prefetch-control";
  prefetch.content = "off";
  const referrer = page.createElement("meta");
  referrer.name = "referrer";
  referrer.content = "no-referrer";
  const base = page.createElement("base");
  base.target = "_top";
  page.head.prepend(charset, policy, prefetch, referrer, base);
  return `<!doctype html>${page.documentElement.outerHTML}`;
}

export function buildSafeHtmlPreviewDocument(html: string): string {
  const page = new DOMParser().parseFromString(html, "text/html");
  return sanitizeHtmlPreviewDocument(page);
}

function parseTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function compareArtifactVersionsDesc(a: GuideArtifact, b: GuideArtifact): number {
  if (b.version !== a.version) return b.version - a.version;
  const timeDelta = parseTimestampMs(b.at) - parseTimestampMs(a.at);
  if (timeDelta !== 0) return timeDelta;
  return a.id.localeCompare(b.id);
}

export function groupArtifacts(artifacts: readonly GuideArtifact[]): readonly GuideArtifactGroup[] {
  const byGroup = new Map<string, GuideArtifact[]>();
  const order: string[] = [];
  for (const item of artifacts) {
    const existing = byGroup.get(item.group);
    if (existing) {
      existing.push(item);
    } else {
      byGroup.set(item.group, [item]);
      order.push(item.group);
    }
  }
  const groups: GuideArtifactGroup[] = [];
  for (const groupId of order) {
    const versions = (byGroup.get(groupId) ?? []).toSorted(compareArtifactVersionsDesc);
    const latest = versions[0];
    if (!latest) continue;
    groups.push({
      group: groupId,
      title: latest.title,
      kind: libraryKind(latest),
      latest,
      versions,
    });
  }
  return groups;
}

export function countArtifactGroups(groups: readonly GuideArtifactGroup[]) {
  const counts = { all: groups.length, website: 0, image: 0, document: 0, note: 0 };
  for (const group of groups) counts[group.kind] += 1;
  return counts;
}

export function filterArtifactGroups(
  groups: readonly GuideArtifactGroup[],
  filter: GuideArtifactFilter,
): readonly GuideArtifactGroup[] {
  if (filter === "all") return groups;
  return groups.filter((group) => group.kind === filter);
}

export function findPreviousVersion(
  versions: readonly GuideArtifact[],
  active: GuideArtifact,
): GuideArtifact | null {
  const index = versions.findIndex((item) => item.id === active.id);
  if (index === -1) return null;
  for (let i = index + 1; i < versions.length; i += 1) {
    const candidate = versions[i];
    if (candidate && candidate.id !== active.id) return candidate;
  }
  return null;
}

export function findSourceActivity(
  activities: readonly GuideActivity[],
  artifact: GuideArtifact,
): GuideActivity | null {
  if (!artifact.runId) return null;
  let match: GuideActivity | null = null;
  for (const activity of activities) {
    if (activity.runId !== artifact.runId || activity.kind !== "tool") continue;
    // A shared run cannot identify the source when more than one tool was used.
    if (match) return null;
    match = activity;
  }
  return match;
}

export function mimeShortLabel(mime: string | null | undefined): string | null {
  const normalized = normalizeMime(mime);
  return MIME_SHORT_LABELS[normalized] ?? null;
}

function mimeExtension(mime: string | null | undefined, kind: GuideArtifact["kind"]): string {
  const normalized = normalizeMime(mime);
  const mapped = MIME_EXTENSIONS[normalized];
  if (mapped) return mapped;
  if (kind === "preview") return ".html";
  if (kind === "image") return ".png";
  return ".txt";
}

export function artifactDownloadFilename(
  artifact: GuideArtifact,
  blobMime?: string | null,
): string {
  const cleaned = artifact.title
    .replaceAll(/[<>:"/\\|?*]/g, "-")
    .replaceAll(/[\u0000-\u001f\u007f]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  const base = cleaned.length > 0 ? cleaned : "artifact";
  if (/\.[a-z0-9]{1,8}$/i.test(base)) return base;
  return `${base}${mimeExtension(blobMime || artifact.mime, artifact.kind)}`;
}

export function formatShortTime(iso: string): string {
  const ms = parseTimestampMs(iso);
  if (!iso || ms === 0) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
}

export function authorProviderMark(author: string): "claude" | "codex" | "other" {
  const lower = author.toLowerCase();
  if (lower.includes("claude") || lower.includes("anthropic")) return "claude";
  if (lower.includes("codex") || lower.includes("openai")) return "codex";
  return "other";
}

function splitNormalizedLines(text: string): readonly string[] {
  if (text.length === 0) return [];
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
}

export function computeLineDiff(beforeText: string, afterText: string): GuideDiffResult {
  const a = splitNormalizedLines(beforeText);
  const b = splitNormalizedLines(afterText);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }

  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const lines: GuideDiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let keptCount = start + (a.length - endA);

  for (let i = 0; i < start; i += 1) {
    lines.push({ kind: "same", text: a[i] ?? "", oldLine: i + 1, newLine: i + 1 });
  }

  const midA = endA - start;
  const midB = endB - start;
  let truncated = false;

  if (midA === 0 && midB > 0) {
    for (let j = 0; j < midB; j += 1) {
      lines.push({ kind: "add", text: b[start + j] ?? "", oldLine: null, newLine: start + j + 1 });
      addedCount += 1;
    }
  } else if (midB === 0 && midA > 0) {
    for (let i = 0; i < midA; i += 1) {
      lines.push({
        kind: "remove",
        text: a[start + i] ?? "",
        oldLine: start + i + 1,
        newLine: null,
      });
      removedCount += 1;
    }
  } else if (midA * midB <= MAX_LCS_CELLS) {
    const stride = midB + 1;
    const dp = new Uint32Array((midA + 1) * stride);
    for (let i = midA - 1; i >= 0; i -= 1) {
      for (let j = midB - 1; j >= 0; j -= 1) {
        if (a[start + i] === b[start + j]) {
          dp[i * stride + j] = (dp[(i + 1) * stride + j + 1] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * stride + j] ?? 0;
          const right = dp[i * stride + j + 1] ?? 0;
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA && j < midB) {
      if (a[start + i] === b[start + j]) {
        lines.push({
          kind: "same",
          text: a[start + i] ?? "",
          oldLine: start + i + 1,
          newLine: start + j + 1,
        });
        keptCount += 1;
        i += 1;
        j += 1;
      } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + j + 1] ?? 0)) {
        lines.push({
          kind: "remove",
          text: a[start + i] ?? "",
          oldLine: start + i + 1,
          newLine: null,
        });
        removedCount += 1;
        i += 1;
      } else {
        lines.push({
          kind: "add",
          text: b[start + j] ?? "",
          oldLine: null,
          newLine: start + j + 1,
        });
        addedCount += 1;
        j += 1;
      }
    }
    while (i < midA) {
      lines.push({
        kind: "remove",
        text: a[start + i] ?? "",
        oldLine: start + i + 1,
        newLine: null,
      });
      removedCount += 1;
      i += 1;
    }
    while (j < midB) {
      lines.push({ kind: "add", text: b[start + j] ?? "", oldLine: null, newLine: start + j + 1 });
      addedCount += 1;
      j += 1;
    }
  } else {
    truncated = true;
    for (let i = 0; i < midA; i += 1) {
      lines.push({
        kind: "remove",
        text: a[start + i] ?? "",
        oldLine: start + i + 1,
        newLine: null,
      });
      removedCount += 1;
    }
    for (let j = 0; j < midB; j += 1) {
      lines.push({ kind: "add", text: b[start + j] ?? "", oldLine: null, newLine: start + j + 1 });
      addedCount += 1;
    }
  }

  for (let offset = 0; offset < a.length - endA; offset += 1) {
    lines.push({
      kind: "same",
      text: a[endA + offset] ?? "",
      oldLine: endA + offset + 1,
      newLine: endB + offset + 1,
    });
  }

  return { lines, addedCount, removedCount, keptCount, truncated };
}

function compactDiffText(text: string): string {
  const collapsed = text.replaceAll(/\s+/g, " ").trim();
  if (collapsed.length <= 52) return collapsed;
  return `${collapsed.slice(0, 51)}…`;
}

export function summarizeDiff(diff: GuideDiffResult): readonly GuideDiffSummaryItem[] {
  const items: GuideDiffSummaryItem[] = [];
  for (const line of diff.lines) {
    if (line.kind === "same") continue;
    const text = compactDiffText(line.text);
    if (text.length === 0) continue;
    items.push({ kind: line.kind, text });
    if (items.length >= MAX_DIFF_SUMMARY_ITEMS - (diff.keptCount > 0 ? 1 : 0)) break;
  }
  if (items.length < MAX_DIFF_SUMMARY_ITEMS) {
    for (const line of diff.lines) {
      if (line.kind !== "same") continue;
      const text = compactDiffText(line.text);
      if (text.length === 0) continue;
      items.push({ kind: "same", text });
      break;
    }
  }
  return items;
}

export function parseNoteBlocks(text: string): readonly GuideNoteBlock[] {
  const lines = splitNormalizedLines(text);
  const blocks: GuideNoteBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      i += 1;
      continue;
    }
    if (trimmed.startsWith("```")) {
      const startLine = i;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ key: `code:${startLine}`, type: "code", text: codeLines.join("\n") });
      continue;
    }
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const startLine = i;
      const level = Math.min(3, headingMatch[1]?.length ?? 1) as 1 | 2 | 3;
      blocks.push({
        key: `heading:${startLine}`,
        type: "heading",
        level,
        text: headingMatch[2] ?? "",
      });
      i += 1;
      continue;
    }
    if (trimmed.startsWith(">")) {
      const startLine = i;
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ key: `quote:${startLine}`, type: "quote", text: quoteLines.join("\n") });
      continue;
    }
    const orderedMatch = /^\d+\.\s+/.test(trimmed);
    const unorderedMatch = /^[-*]\s+/.test(trimmed);
    if (orderedMatch || unorderedMatch) {
      const startLine = i;
      const ordered = orderedMatch;
      const items: { key: string; text: string; checked: boolean | null }[] = [];
      while (i < lines.length) {
        const lineNo = i;
        const nextTrimmed = (lines[i] ?? "").trim();
        if (ordered) {
          const match = /^\d+\.\s+(.*)$/.exec(nextTrimmed);
          if (!match) break;
          items.push({ key: `item:${lineNo}`, text: match[1] ?? "", checked: null });
        } else {
          const checkMatch = /^[-*]\s+\[([ xX])\]\s+(.*)$/.exec(nextTrimmed);
          if (checkMatch) {
            items.push({
              key: `item:${lineNo}`,
              text: checkMatch[2] ?? "",
              checked: (checkMatch[1] ?? "").toLowerCase() === "x",
            });
          } else {
            const match = /^[-*]\s+(.*)$/.exec(nextTrimmed);
            if (!match) break;
            items.push({ key: `item:${lineNo}`, text: match[1] ?? "", checked: null });
          }
        }
        i += 1;
      }
      blocks.push({ key: `list:${startLine}`, type: "list", ordered, items });
      continue;
    }
    const startLine = i;
    const paragraphLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? "";
      const nextTrimmed = next.trim();
      if (
        nextTrimmed.length === 0 ||
        nextTrimmed.startsWith("```") ||
        /^(#{1,3})\s+/.test(nextTrimmed) ||
        nextTrimmed.startsWith(">") ||
        /^[-*]\s+/.test(nextTrimmed) ||
        /^\d+\.\s+/.test(nextTrimmed)
      ) {
        break;
      }
      paragraphLines.push(next);
      i += 1;
    }
    blocks.push({ key: `p:${startLine}`, type: "paragraph", text: paragraphLines.join("\n") });
  }

  return blocks;
}

export function noteThumbnailLines(text: string, maxLines = 4): readonly string[] {
  const result: string[] = [];
  for (const raw of splitNormalizedLines(text)) {
    const cleaned = raw
      .trim()
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*]\s+\[[ xX]\]\s+/, "")
      .replace(/^[-*]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/^>\s?/, "")
      .trim();
    if (cleaned.length === 0) continue;
    result.push(cleaned);
    if (result.length >= maxLines) break;
  }
  return result;
}
