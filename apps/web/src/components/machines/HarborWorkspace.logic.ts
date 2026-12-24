import type { ProjectEntry } from "@t3tools/contracts";

import { normalizeWorkspaceFilePath } from "./MachineWorkspace.logic";
import type { HarborConnection, HarborEvidence, HarborFile } from "./HarborTypes";
import type { MachineTool } from "./types";

export type HarborWorkspaceTab = "files" | "preview" | "terminal";

export type SourceLanguage = "ts" | "js" | "json" | "css" | "html" | "hash" | "plain";

export type SourceLanguageLabelId =
  | "ts"
  | "tsx"
  | "js"
  | "jsx"
  | "json"
  | "jsonc"
  | "css"
  | "scss"
  | "less"
  | "html"
  | "xml"
  | "svg"
  | "python"
  | "shell"
  | "powershell"
  | "yaml"
  | "toml"
  | "ini"
  | "env"
  | "markdown"
  | "mdx"
  | "text";

export type SourceTokenKind = "plain" | "kw" | "str" | "tag" | "attr" | "num" | "cmt" | "type";

export interface SourceToken {
  readonly kind: SourceTokenKind;
  readonly text: string;
  readonly start: number;
}

export interface HighlightedCodeLine {
  readonly number: number;
  readonly text: string;
  readonly tokens: readonly SourceToken[];
}

export interface CodeWindow {
  readonly startLine: number;
  readonly totalLines: number;
  readonly lines: readonly HighlightedCodeLine[];
  readonly truncatedTop: boolean;
  readonly truncatedBottom: boolean;
}

export interface WorkingTreeStagingEntry {
  readonly path: string;
  readonly staged: boolean;
  readonly unstaged: boolean;
  readonly conflicted: boolean;
}

export interface AwaySummaryCounts {
  readonly messageCount: number;
  readonly hasCommand: boolean;
  readonly hasApproval: boolean;
  readonly hasAny: boolean;
}

const CODE_WINDOW_LIMIT = 400;
const BLOCK_COMMENT_PRESCAN_LIMIT = 20_000;

const JS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "readonly",
  "return",
  "satisfies",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
]);

const HASH_KEYWORDS = new Set([
  "and",
  "as",
  "async",
  "await",
  "class",
  "def",
  "do",
  "done",
  "elif",
  "else",
  "esac",
  "export",
  "false",
  "False",
  "fi",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "local",
  "None",
  "not",
  "or",
  "pass",
  "return",
  "then",
  "true",
  "True",
  "while",
  "with",
]);

const FILE_LANGUAGE_BY_EXT: Record<
  string,
  { readonly lang: SourceLanguage; readonly labelId: SourceLanguageLabelId }
> = {
  ts: { lang: "ts", labelId: "ts" },
  mts: { lang: "ts", labelId: "ts" },
  cts: { lang: "ts", labelId: "ts" },
  tsx: { lang: "ts", labelId: "tsx" },
  js: { lang: "js", labelId: "js" },
  mjs: { lang: "js", labelId: "js" },
  cjs: { lang: "js", labelId: "js" },
  jsx: { lang: "js", labelId: "jsx" },
  json: { lang: "json", labelId: "json" },
  jsonc: { lang: "ts", labelId: "jsonc" },
  css: { lang: "css", labelId: "css" },
  scss: { lang: "css", labelId: "scss" },
  less: { lang: "css", labelId: "less" },
  html: { lang: "html", labelId: "html" },
  htm: { lang: "html", labelId: "html" },
  xml: { lang: "html", labelId: "xml" },
  svg: { lang: "html", labelId: "svg" },
  py: { lang: "hash", labelId: "python" },
  sh: { lang: "hash", labelId: "shell" },
  bash: { lang: "hash", labelId: "shell" },
  zsh: { lang: "hash", labelId: "shell" },
  ps1: { lang: "hash", labelId: "powershell" },
  psm1: { lang: "hash", labelId: "powershell" },
  yaml: { lang: "hash", labelId: "yaml" },
  yml: { lang: "hash", labelId: "yaml" },
  toml: { lang: "hash", labelId: "toml" },
  ini: { lang: "hash", labelId: "ini" },
  env: { lang: "hash", labelId: "env" },
  md: { lang: "plain", labelId: "markdown" },
  mdx: { lang: "plain", labelId: "mdx" },
  txt: { lang: "plain", labelId: "text" },
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function resolveActiveWorkspaceTab(tool: MachineTool): HarborWorkspaceTab {
  if (tool === "preview") return "preview";
  if (tool === "terminal") return "terminal";
  return "files";
}

export function resolveSourceLanguage(path: string): {
  readonly lang: SourceLanguage;
  readonly labelId: SourceLanguageLabelId;
} {
  const fileName = path.replaceAll("\\", "/").split("/").pop() ?? "";
  const dot = fileName.lastIndexOf(".");
  if (dot >= 0 && dot < fileName.length - 1) {
    const ext = fileName.slice(dot + 1).toLowerCase();
    const mapped = FILE_LANGUAGE_BY_EXT[ext];
    if (mapped) return mapped;
  }
  return { lang: "plain", labelId: "text" };
}

function pushToken(
  tokens: SourceToken[],
  kind: SourceTokenKind,
  text: string,
  start: number,
): void {
  if (!text) return;
  const previous = tokens.at(-1);
  if (previous && previous.kind === kind) {
    tokens[tokens.length - 1] = { kind, text: previous.text + text, start: previous.start };
    return;
  }
  tokens.push({ kind, text, start });
}

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === "_" || ch === "$";
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isTagNameChar(ch: string): boolean {
  return isIdentPart(ch) || ch === "-" || ch === ":" || ch === ".";
}

function readQuotedString(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === "\\" && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return line.length;
}

function readBlockComment(
  line: string,
  start: number,
  endMarker: string,
): { readonly nextIndex: number; readonly closed: boolean } {
  const end = line.indexOf(endMarker, start);
  if (end === -1) return { nextIndex: line.length, closed: false };
  return { nextIndex: end + endMarker.length, closed: true };
}

function skipInlineBlockComment(line: string, inBlockComment: boolean, endMarker: string): boolean {
  let i = 0;
  let open = inBlockComment;
  while (i < line.length) {
    if (open) {
      const end = line.indexOf(endMarker, i);
      if (end === -1) return true;
      i = end + endMarker.length;
      open = false;
      continue;
    }
    if (endMarker === "*/") {
      if (line[i] === "/" && line[i + 1] === "/") return false;
      if (line[i] === "/" && line[i + 1] === "*") {
        i += 2;
        open = true;
        continue;
      }
      if (line[i] === '"' || line[i] === "'" || line[i] === "`") {
        i = readQuotedString(line, i, line[i]!);
        continue;
      }
    } else if (line.startsWith("<!--", i)) {
      i += 4;
      open = true;
      continue;
    }
    i += 1;
  }
  return open;
}

export function tokenizeSourceLine(
  line: string,
  lang: SourceLanguage,
  inBlockComment = false,
): { readonly tokens: readonly SourceToken[]; readonly inBlockComment: boolean } {
  if (lang === "plain") {
    return {
      tokens: line ? [{ kind: "plain", text: line, start: 0 }] : [],
      inBlockComment: false,
    };
  }

  const tokens: SourceToken[] = [];
  const blockEnd =
    lang === "html" ? "-->" : lang === "ts" || lang === "js" || lang === "css" ? "*/" : null;
  let i = 0;
  let openBlock = inBlockComment;

  while (i < line.length) {
    if (openBlock && blockEnd) {
      const res = readBlockComment(line, i, blockEnd);
      pushToken(tokens, "cmt", line.slice(i, res.nextIndex), i);
      i = res.nextIndex;
      openBlock = !res.closed;
      continue;
    }

    const ch = line[i]!;
    const next = line[i + 1] ?? "";

    if ((lang === "ts" || lang === "js" || lang === "css") && ch === "/" && next === "/") {
      pushToken(tokens, "cmt", line.slice(i), i);
      break;
    }
    if ((lang === "ts" || lang === "js" || lang === "css") && ch === "/" && next === "*") {
      const res = readBlockComment(line, i + 2, "*/");
      pushToken(tokens, "cmt", line.slice(i, res.nextIndex), i);
      i = res.nextIndex;
      openBlock = !res.closed;
      continue;
    }
    if (lang === "html" && line.startsWith("<!--", i)) {
      const res = readBlockComment(line, i + 4, "-->");
      pushToken(tokens, "cmt", line.slice(i, res.nextIndex), i);
      i = res.nextIndex;
      openBlock = !res.closed;
      continue;
    }
    if (lang === "hash" && ch === "#") {
      pushToken(tokens, "cmt", line.slice(i), i);
      break;
    }

    if (
      ch === '"' ||
      (lang !== "json" && ch === "'") ||
      ((lang === "ts" || lang === "js") && ch === "`")
    ) {
      const end = readQuotedString(line, i, ch);
      pushToken(tokens, "str", line.slice(i, end), i);
      i = end;
      continue;
    }

    if ((lang === "ts" || lang === "js" || lang === "html") && ch === "<") {
      const isClosing = next === "/";
      const nameStart = isClosing ? i + 2 : i + 1;
      const first = line[nameStart] ?? "";
      if (/[A-Za-z]/.test(first)) {
        let nameEnd = nameStart + 1;
        while (nameEnd < line.length && isTagNameChar(line[nameEnd]!)) {
          nameEnd += 1;
        }
        pushToken(tokens, "tag", line.slice(i, nameEnd), i);
        i = nameEnd;
        continue;
      }
    }

    if (lang === "css" && ch === "@" && /[A-Za-z-]/.test(next)) {
      let end = i + 2;
      while (end < line.length && /[A-Za-z0-9-]/.test(line[end]!)) end += 1;
      pushToken(tokens, "kw", line.slice(i, end), i);
      i = end;
      continue;
    }

    if (isDigit(ch)) {
      let end = i + 1;
      while (end < line.length && (isDigit(line[end]!) || line[end] === "." || line[end] === "_")) {
        end += 1;
      }
      if (lang === "css") {
        while (end < line.length && /[a-zA-Z%]/.test(line[end]!)) end += 1;
      }
      pushToken(tokens, "num", line.slice(i, end), i);
      i = end;
      continue;
    }

    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < line.length && isIdentPart(line[end]!)) end += 1;
      if (lang === "html" && line[end] === "-") {
        while (end < line.length && (isIdentPart(line[end]!) || line[end] === "-")) end += 1;
      }
      const word = line.slice(i, end);
      if (
        (lang === "ts" || lang === "js" || lang === "html") &&
        line[end] === "=" &&
        line[end + 1] !== "="
      ) {
        pushToken(tokens, "attr", word, i);
      } else if (
        ((lang === "ts" || lang === "js") && JS_KEYWORDS.has(word)) ||
        (lang === "hash" && HASH_KEYWORDS.has(word)) ||
        (lang === "json" && (word === "true" || word === "false" || word === "null"))
      ) {
        pushToken(tokens, "kw", word, i);
      } else if (
        (lang === "ts" || lang === "js") &&
        word.length > 1 &&
        word[0] === word[0]!.toUpperCase() &&
        /[a-z]/.test(word)
      ) {
        pushToken(tokens, "type", word, i);
      } else {
        pushToken(tokens, "plain", word, i);
      }
      i = end;
      continue;
    }

    pushToken(tokens, "plain", ch, i);
    i += 1;
  }

  return { tokens, inBlockComment: openBlock };
}

export function buildCodeWindow(
  contents: string,
  lang: SourceLanguage,
  selectedLine: number | null,
  maxLines = CODE_WINDOW_LIMIT,
): CodeWindow {
  const normalized = contents.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const rawLines = normalized.length === 0 ? [] : normalized.split("\n");
  if (rawLines.length > 1 && rawLines.at(-1) === "") {
    rawLines.pop();
  }
  const totalLines = rawLines.length;
  if (totalLines === 0) {
    return {
      startLine: 1,
      totalLines: 0,
      lines: [],
      truncatedTop: false,
      truncatedBottom: false,
    };
  }

  const limit = Math.max(1, maxLines);
  let startIndex = 0;
  let endIndex = totalLines;

  if (totalLines > limit) {
    const targetIndex =
      selectedLine !== null && selectedLine >= 1
        ? Math.min(totalLines - 1, Math.floor(selectedLine) - 1)
        : 0;
    const half = Math.floor(limit / 2);
    startIndex = Math.max(0, targetIndex - half);
    endIndex = Math.min(totalLines, startIndex + limit);
    if (endIndex - startIndex < limit) {
      startIndex = Math.max(0, endIndex - limit);
    }
  }

  let inBlockComment = false;
  const endMarker =
    lang === "html" ? "-->" : lang === "ts" || lang === "js" || lang === "css" ? "*/" : null;
  if (endMarker && startIndex > 0 && startIndex <= BLOCK_COMMENT_PRESCAN_LIMIT) {
    for (let idx = 0; idx < startIndex; idx += 1) {
      inBlockComment = skipInlineBlockComment(rawLines[idx] ?? "", inBlockComment, endMarker);
    }
  }

  const lines: HighlightedCodeLine[] = [];
  for (let idx = startIndex; idx < endIndex; idx += 1) {
    const text = rawLines[idx] ?? "";
    const tokenized = tokenizeSourceLine(text, lang, inBlockComment);
    inBlockComment = tokenized.inBlockComment;
    lines.push({
      number: idx + 1,
      text,
      tokens: tokenized.tokens,
    });
  }

  return {
    startLine: startIndex + 1,
    totalLines,
    lines,
    truncatedTop: startIndex > 0,
    truncatedBottom: endIndex < totalLines,
  };
}

export function resolveSelectedWorkspaceFile(
  file: HarborFile | null,
  fallbackFile: HarborFile | null,
  workspaceRoot: string,
): HarborFile | null {
  const candidate = file ?? fallbackFile;
  if (!candidate) return null;
  const safePath = normalizeWorkspaceFilePath(candidate.path, workspaceRoot);
  if (!safePath) return null;
  const line =
    candidate.line !== null && Number.isInteger(candidate.line) && candidate.line > 0
      ? candidate.line
      : null;
  return { path: safePath, line };
}

export function parentDirectories(path: string | null): readonly string[] {
  if (!path) return [];
  const parts = path.split("/");
  const parents: string[] = [];
  for (let index = 1; index < parts.length; index += 1) {
    parents.push(parts.slice(0, index).join("/"));
  }
  return parents;
}

export function buildVisibleTreeEntries(
  entries: readonly ProjectEntry[],
  isExpanded: (dirPath: string) => boolean,
): readonly ProjectEntry[] {
  const byParent = new Map<string, ProjectEntry[]>();
  for (const entry of entries) {
    const slash = entry.path.lastIndexOf("/");
    const parent = slash < 0 ? "" : entry.path.slice(0, slash);
    let bucket = byParent.get(parent);
    if (!bucket) {
      bucket = [];
      byParent.set(parent, bucket);
    }
    bucket.push(entry);
  }

  const ordered: ProjectEntry[] = [];
  const appendChildren = (parent: string) => {
    const children = byParent.get(parent);
    if (!children) return;
    const sorted = [...children].sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
      return collator.compare(left.path, right.path);
    });
    for (const child of sorted) {
      ordered.push(child);
      if (child.kind === "directory" && isExpanded(child.path)) {
        appendChildren(child.path);
      }
    }
  };
  appendChildren("");
  return ordered;
}

export function buildChangedStatusMap(
  files: ReadonlyArray<{ readonly path: string }>,
  staging?: ReadonlyArray<WorkingTreeStagingEntry>,
): ReadonlyMap<string, "M" | "!"> {
  const statuses = new Map<string, "M" | "!">();
  for (const file of files) {
    statuses.set(file.path.replaceAll("\\", "/"), "M");
  }
  for (const entry of staging ?? []) {
    const key = entry.path.replaceAll("\\", "/");
    if (entry.conflicted) {
      statuses.set(key, "!");
    } else if (entry.staged || entry.unstaged) {
      statuses.set(key, "M");
    }
  }
  return statuses;
}

export function formatBreadcrumbs(path: string): string {
  return path.replaceAll("\\", "/").split("/").filter(Boolean).join(" › ");
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRouteStatus(
  connection: HarborConnection,
  machineRoute: string,
  connected: boolean,
): string | null {
  if (!connected) return machineRoute || null;
  const name = connection.selected?.name ?? machineRoute;
  const latency = connection.activeLatencyMs ?? connection.selected?.latencyMs ?? null;
  if (latency !== null && Number.isFinite(latency)) {
    return name ? `${name} · ${Math.round(latency)} ms` : `${Math.round(latency)} ms`;
  }
  return name || null;
}

export function buildAwayCounts(evidence: HarborEvidence, sinceMs: number): AwaySummaryCounts {
  const messageCount = evidence.messages.length;
  const hasCommand = evidence.command?.atMs != null && evidence.command.atMs >= sinceMs;
  const hasApproval = evidence.approval !== null;
  return {
    messageCount,
    hasCommand,
    hasApproval,
    hasAny: messageCount > 0 || hasCommand || hasApproval,
  };
}

export function isSafePreviewDataUrl(src: string | null): string | null {
  if (!src) return null;
  const trimmed = src.trim();
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}
