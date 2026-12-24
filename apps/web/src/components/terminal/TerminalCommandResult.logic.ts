import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import type { TerminalSpan } from "@t3tools/shared/terminalOutput";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";
import { extractTerminalLinks, type TerminalLinkMatch } from "@t3tools/terminal-ghostty/links";
import * as DateTime from "effect/DateTime";

export type CommandExecutionItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "command_execution" }
>;

export type CommandResultState = "running" | "stopped" | "failed" | "passed";

const LIVE_STATUSES: ReadonlySet<CommandExecutionItem["status"]> = new Set([
  "idle",
  "pending",
  "running",
  "waiting",
]);
// SIGINT's 130, and Windows' STATUS_CONTROL_C_EXIT read as signed and as unsigned.
const INTERRUPT_EXIT_CODES: ReadonlySet<number> = new Set([130, -1073741510, 3221225786]);

export function commandResultState(
  item: Pick<CommandExecutionItem, "status" | "exitCode" | "outputIndicatesFailure" | "output">,
): CommandResultState {
  if (LIVE_STATUSES.has(item.status)) return "running";
  if (item.status === "cancelled" || item.status === "interrupted") return "stopped";
  if (item.exitCode !== undefined && INTERRUPT_EXIT_CODES.has(item.exitCode)) return "stopped";
  if (item.status === "failed") return "failed";
  return commandIndicatesFailure(item) ? "failed" : "passed";
}

export function commandElapsedMs(
  item: Pick<CommandExecutionItem, "startedAt" | "completedAt">,
): number | null {
  if (item.startedAt === null || item.completedAt === null) return null;
  const elapsed = DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt);
  return elapsed >= 0 ? elapsed : null;
}

/** Normalized output closes its colours on every line, so each line renders on its own. */
export function outputLines(text: string): ReadonlyArray<string> {
  if (text.length === 0) return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

const BAD_LINE =
  /^\s*(?:[×✗✕✘]|FAIL(?:ED)?\b|--- FAIL\b|not ok\b|(?:[A-Z]\w*)?Error\b|ERROR\b|error\b|fatal:|E {3})/u;
const GOOD_LINE = /^\s*(?:[✓✔√]|PASS(?:ED)?\b|--- PASS\b|ok\b)/u;

export function busyPort(output: string): number | null {
  const match =
    /(?:\bport (\d{1,5}) is already in use\b|\bEADDRINUSE:\s*address already in use [\w.:[\]-]+:(\d{1,5})\b)/iu.exec(
      output,
    );
  if (!match) return null;
  const port = Number(match[1] ?? match[2]);
  return port > 0 && port <= 65535 ? port : null;
}

const MAX_DISMISSED_CARDS = 200;

export function dismissCommandCard(dismissed: readonly string[], card: string): readonly string[] {
  return [...restoreCommandCard(dismissed, card), card].slice(-MAX_DISMISSED_CARDS);
}

export function restoreCommandCard(dismissed: readonly string[], card: string): readonly string[] {
  return dismissed.filter((id) => id !== card);
}

export function outputLineTone(plain: string): "good" | "bad" | null {
  if (BAD_LINE.test(plain)) return "bad";
  return GOOD_LINE.test(plain) ? "good" : null;
}

export interface LinkedPiece extends TerminalSpan {
  /** Offset in the line's plain text, unique within the line. */
  readonly start: number;
}

export interface LinkedSegment {
  readonly start: number;
  readonly link: TerminalLinkMatch | null;
  readonly pieces: ReadonlyArray<LinkedPiece>;
}

/** A terminal looks files up, so it can try `host.name:443` or `/bin/node ran a.txt` as paths. */
function readsAsPath(plain: string, { kind, start, end }: TerminalLinkMatch): boolean {
  const text = plain.slice(start, end);
  if (kind === "url" || /["'`]/u.test(plain.charAt(start - 1))) return true;
  if (!/[/\\]/u.test(text)) {
    const position = /^(?:\(\d+(?:[,:] ?\d+)?\))?:(?!\d)/u;
    return plain.slice(0, start).trim() === "" && position.test(plain.slice(end));
  }
  return !text.includes(" ") || /[/\\]/u.test(text.slice(text.lastIndexOf(" ")));
}

/** A line's links in order. Overlapping matches are readings of one path, the likeliest first. */
export function outputLinks(plain: string): ReadonlyArray<TerminalLinkMatch> {
  const links: TerminalLinkMatch[] = [];
  for (const match of extractTerminalLinks(plain)) {
    if (!readsAsPath(plain, match)) continue;
    if (links.some((link) => match.start < link.end && link.start < match.end)) continue;
    links.push(match);
  }
  return links.sort((left, right) => left.start - right.start);
}

/** Splits styled spans at link bounds, so each link becomes one element over its styled pieces. */
export function linkedSegments(
  spans: ReadonlyArray<TerminalSpan>,
  links: ReadonlyArray<TerminalLinkMatch>,
): ReadonlyArray<LinkedSegment> {
  const segments: Array<{ start: number; link: TerminalLinkMatch | null; pieces: LinkedPiece[] }> =
    [];
  let offset = 0;
  let next = 0;
  for (const span of spans) {
    let start = 0;
    while (start < span.text.length) {
      const position = offset + start;
      while (next < links.length && links[next]!.end <= position) next += 1;
      const link = links[next];
      const inside = link !== undefined && link.start <= position;
      const bound = inside ? link.end : (link?.start ?? Number.POSITIVE_INFINITY);
      const end = Math.min(span.text.length, bound - offset);
      const piece = { start: position, text: span.text.slice(start, end), style: span.style };
      const owner = inside ? link : null;
      const last = segments.at(-1);
      if (last !== undefined && last.link === owner) last.pieces.push(piece);
      else segments.push({ start: position, link: owner, pieces: [piece] });
      start = end;
    }
    offset += span.text.length;
  }
  return segments;
}

export interface TestLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number | undefined;
}

export interface TestFailure {
  readonly name: string;
  readonly expected: string | null;
  readonly received: string | null;
  readonly message: string | null;
  readonly location: TestLocation | null;
}

export interface TestRunSummary {
  readonly passed: ReadonlyArray<string>;
  readonly failures: ReadonlyArray<TestFailure>;
  readonly passedCount: number | null;
  readonly failedCount: number | null;
}

const VALUE_MAX_CHARS = 200;
const MESSAGE_MAX_CHARS = 300;

function clip(text: string, max: number): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

const DURATION_SUFFIX = /\s+(?:\[\s*[\d.]+\s*m?s\s*\]|\(\s*[\d.]+\s*m?s\s*\)|[\d.]+\s*m?s)$/u;

/** Runners prefix describe blocks with ` > ` or ` › `; the design names the test alone. */
function testName(raw: string): string {
  const name = raw.replace(DURATION_SUFFIX, "").trim();
  const parts = name.split(/\s+[>›]\s+/u);
  return parts.at(-1)?.trim() || name;
}

const TOTALS_LINE = [
  // Vitest `Tests  1 failed | 2 passed (3)` and Jest `Tests:       1 failed, 2 passed, 3 total`.
  /^\s*Tests:?\s+(.*\b\d+\s+(?:passed|failed)\b.*)$/u,
  // Pytest `===== 1 failed, 2 passed in 0.12s =====`.
  /^\s*=+\s+(.*\b\d+\s+(?:passed|failed)\b.*)\s+in\s+[\d.]+\s*s\b.*=+\s*$/u,
  // Cargo `test result: FAILED. 2 passed; 1 failed; 0 ignored; ...`.
  /^\s*test result:\s+\w+\.\s+(.*)$/u,
];
const BUN_OR_MOCHA_TOTAL = /^\s*(\d+)\s+(pass|fail|passing|failing)\b(?:\s+\([^)]*\))?\s*$/u;

function readTotals(lines: ReadonlyArray<string>): {
  readonly passed: number | null;
  readonly failed: number | null;
} | null {
  let passed: number | null = null;
  let failed: number | null = null;
  const add = (current: number | null, value: string | undefined) =>
    value === undefined ? current : (current ?? 0) + Number(value);
  for (const line of lines) {
    const totals = TOTALS_LINE.map((pattern) => pattern.exec(line)?.[1]).find(Boolean);
    if (totals !== undefined) {
      passed = add(passed, /(\d+)\s+passed\b/u.exec(totals)?.[1]) ?? 0;
      failed = add(failed, /(\d+)\s+failed\b/u.exec(totals)?.[1]) ?? 0;
      continue;
    }
    const single = BUN_OR_MOCHA_TOTAL.exec(line);
    if (single === null) continue;
    if (single[2] === "pass" || single[2] === "passing") passed = add(passed, single[1]);
    else failed = add(failed, single[1]);
  }
  return passed === null && failed === null ? null : { passed, failed };
}

const FAILURE_HEADERS: ReadonlyArray<RegExp> = [
  // Vitest `FAIL  src/a.test.ts > suite > name`, and `FAIL  src/a.test.ts [ src/a.test.ts ]`
  // for a file that failed to load. Jest's bare `FAIL src/a.test.ts` is a file status.
  /^\s*FAIL\s+\S.*?\s+>\s+(.+?)\s*$/u,
  /^\s*FAIL\s+(\S.*?)\s+\[\s*.+?\s*\]\s*$/u,
  // Jest `● suite › name`; older Jest also heads console output `● Console`.
  /^\s*●\s+(?!Console\s*$)(.+?)\s*$/u,
  // Pytest `____ test_name ____`.
  /^_{3,}\s+(.+?)\s+_{3,}\s*$/u,
  // Go `--- FAIL: TestName (0.00s)`.
  /^\s*--- FAIL:\s+(\S+)/u,
  // Cargo `---- tests::name stdout ----`.
  /^---- (.+?) stdout ----\s*$/u,
];

const SECTION_END =
  /^\s*(?:⎯{3,}|={3,}|Test Files\s|Tests:?\s|Test Suites:|Snapshots:|test result:|failures:\s*$|(?:FAIL|PASS|ok)(?:\s+\S+\s+[\d.]+s)?\s*$|=== RUN\b|--- (?:FAIL|PASS):)/u;
const SECTION_MAX_LINES = 120;

function failureHeaderName(line: string): string | null {
  for (const pattern of FAILURE_HEADERS) {
    const name = pattern.exec(line)?.[1];
    if (name !== undefined) return testName(name);
  }
  return null;
}

const LABELED_EXPECTED = /^\s*Expected(?: value)?:\s+(.+?)\s*$/u;
const LABELED_RECEIVED = /^\s*Received(?: value)?:\s+(.+?)\s*$/u;
const DIFF_EXPECTED_HEADER = /^\s*- Expected\b/u;
const DIFF_RECEIVED_HEADER = /^\s*\+ Received\b/u;
// Chai `expected NaN to be +0 // Object.is equality`: the actual value comes first.
const CHAI_ASSERTION =
  /\bexpected (.+?) to (?:be|equal|deeply equal|strictly equal) (.+?)(?:\s+\/\/.*)?\s*$/u;
const GOT_WANT = /\bgot:?\s+(.+?),?\s+want(?:ed)?:?\s+(.+?)\s*$/iu;
const EXPECTED_GOT = /\bexpected:?\s+(.+?),\s+(?:but\s+)?(?:got|received|actual):?\s+(.+?)\s*$/iu;

function failureValues(section: ReadonlyArray<string>): {
  readonly expected: string | null;
  readonly received: string | null;
} {
  const labeledExpected = section.map((line) => LABELED_EXPECTED.exec(line)?.[1]).find(Boolean);
  const labeledReceived = section.map((line) => LABELED_RECEIVED.exec(line)?.[1]).find(Boolean);
  if (labeledExpected !== undefined && labeledReceived !== undefined) {
    return pair(labeledExpected, labeledReceived);
  }
  const diff = section.findIndex(
    (line, index) =>
      DIFF_EXPECTED_HEADER.test(line) && DIFF_RECEIVED_HEADER.test(section[index + 1] ?? ""),
  );
  if (diff !== -1) {
    const body: Array<string> = [];
    for (const line of section.slice(diff + 2)) {
      if (line.trim() === "") {
        if (body.length > 0) break;
        continue;
      }
      body.push(line);
    }
    const removed = body.length === 2 ? /^\s*- (.+)$/u.exec(body[0]!)?.[1] : undefined;
    const added = body.length === 2 ? /^\s*\+ (.+)$/u.exec(body[1]!)?.[1] : undefined;
    if (removed !== undefined && added !== undefined) return pair(removed, added);
  }
  for (const line of section) {
    const chai = CHAI_ASSERTION.exec(line);
    if (chai !== null) return pair(chai[2]!, chai[1]!);
    const gotWant = GOT_WANT.exec(line);
    if (gotWant !== null) return pair(gotWant[2]!, gotWant[1]!);
    const expectedGot = EXPECTED_GOT.exec(line);
    if (expectedGot !== null) return pair(expectedGot[1]!, expectedGot[2]!);
  }
  return { expected: null, received: null };
}

function pair(expected: string, received: string) {
  const clippedExpected = clip(expected, VALUE_MAX_CHARS);
  const clippedReceived = clip(received, VALUE_MAX_CHARS);
  return clippedExpected === null || clippedReceived === null
    ? { expected: null, received: null }
    : { expected: clippedExpected, received: clippedReceived };
}

// Stack frames, code frames, diff headers and value labels are shown elsewhere or not at all.
const NOT_A_MESSAGE =
  /^\s*(?:[-+] (?:Expected|Received)\b|Expected(?: value)?:|Received(?: value)?:|❯|at\s|>|\d+\s*\||\|\s|\^|note: run with|thread '.*' panicked at|def\s)/u;
const PYTEST_ERROR_LINE = /^E\s{3,}(.+)$/u;
const GO_LOCATION_PREFIX = /^\s*[\w.-]+\.go:\d+:\s*/u;

function failureMessage(section: ReadonlyArray<string>): string | null {
  const pytest = section.map((line) => PYTEST_ERROR_LINE.exec(line)?.[1]).find(Boolean);
  if (pytest !== undefined) return clip(pytest, MESSAGE_MAX_CHARS);
  for (const line of section) {
    if (line.trim() === "" || NOT_A_MESSAGE.test(line)) continue;
    return clip(line.replace(GO_LOCATION_PREFIX, ""), MESSAGE_MAX_CHARS);
  }
  return null;
}

const ERROR_MESSAGE_LINE = /^\s*(?:(?:[A-Z]\w*)?Error|error)\b:?\s+\S/u;
const IGNORED_LOCATION = /(?:^|[\\/])node_modules[\\/]|^node:|^internal[\\/]/u;
const BARE_LOCATION = /^\s*([\w.-]+\.\w+):(\d+)(?::(\d+))?:/u;

function failureLocation(section: ReadonlyArray<string>): TestLocation | null {
  for (const line of section) {
    for (const link of outputLinks(line)) {
      if (link.kind !== "path" || IGNORED_LOCATION.test(link.text)) continue;
      const position = splitFilePathPosition(link.text);
      if (position.line !== undefined) {
        return { path: position.path, line: position.line, column: position.column };
      }
    }
    // Go names the file alone: `add_test.go:9: expected 2, got 3`.
    const bare = BARE_LOCATION.exec(line);
    if (bare !== null) {
      return {
        path: bare[1]!,
        line: Number(bare[2]),
        column: bare[3] === undefined ? undefined : Number(bare[3]),
      };
    }
  }
  return null;
}

function failureDetails(section: ReadonlyArray<string>): Omit<TestFailure, "name"> {
  return {
    ...failureValues(section),
    message: failureMessage(section),
    location: failureLocation(section),
  };
}

/** Identifies a failure across Jest's repeated summary, and keys its card. */
export function failureKey(failure: TestFailure): string {
  const location = failure.location;
  return location === null
    ? failure.name
    : `${failure.name}\u0000${location.path}:${location.line}`;
}

function uniqueFailures(failures: ReadonlyArray<TestFailure>): ReadonlyArray<TestFailure> {
  const byKey = new Map<string, TestFailure>();
  for (const failure of failures) {
    const key = failureKey(failure);
    if (!byKey.has(key)) byKey.set(key, failure);
  }
  return [...byKey.values()];
}

function headerFailures(lines: ReadonlyArray<string>): ReadonlyArray<TestFailure> {
  const failures: Array<TestFailure> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const name = failureHeaderName(lines[index]!);
    if (name === null) continue;
    const section: Array<string> = [];
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor]!;
      if (
        section.length >= SECTION_MAX_LINES ||
        SECTION_END.test(line) ||
        failureHeaderName(line) !== null
      ) {
        break;
      }
      section.push(line);
    }
    failures.push({ name, ...failureDetails(section) });
  }
  return uniqueFailures(failures);
}

const INLINE_FAILURE = /^\s*(?:[×✗✕✘]|\(fail\))\s+(.+?)\s*$/u;
const INLINE_PASS = /^\s*(?:[✓✔√]|\(pass\))\s+(.+?)\s*$/u;
// Vitest lists passing files as `✓ src/a.test.ts (3 tests) 9ms`; only tests are named.
const FILE_RESULT = /\(\d+ tests?\b/u;

function inlineTestNames(lines: ReadonlyArray<string>, pattern: RegExp): ReadonlyArray<string> {
  const names = lines.flatMap((line) => {
    const match = pattern.exec(line)?.[1];
    return match === undefined || FILE_RESULT.test(match) ? [] : [testName(match)];
  });
  return [...new Set(names)];
}

function inlineFailures(lines: ReadonlyArray<string>): ReadonlyArray<TestFailure> {
  const names = inlineTestNames(lines, INLINE_FAILURE);
  if (names.length !== 1) {
    return names.map((name) => ({
      name,
      expected: null,
      received: null,
      message: null,
      location: null,
    }));
  }
  const message = lines.find((line) => ERROR_MESSAGE_LINE.test(line));
  return [
    {
      name: names[0]!,
      ...failureValues(lines),
      message: message === undefined ? null : clip(message, MESSAGE_MAX_CHARS),
      location: failureLocation(lines),
    },
  ];
}

/**
 * Reads what a test runner printed: totals, failing tests with their values and source,
 * and passing test names. Null unless the output holds a totals line or a failure header,
 * so a build's `✓ built in 1.2s` is never read as a test.
 */
export function testRunSummary(plainLines: ReadonlyArray<string>): TestRunSummary | null {
  const totals = readTotals(plainLines);
  const fromHeaders = headerFailures(plainLines);
  if (totals === null && fromHeaders.length === 0) return null;
  return {
    passed: inlineTestNames(plainLines, INLINE_PASS),
    failures: fromHeaders.length > 0 ? fromHeaders : inlineFailures(plainLines),
    passedCount: totals?.passed ?? null,
    failedCount: totals?.failed ?? null,
  };
}

/** The design abbreviates only output longer than this. */
const SUMMARY_MIN_LINES = 10;
export const SUMMARY_PASSED_ROWS = 6;
export const SUMMARY_FAILURES = 3;

/** The summary a settled result opens on, or null to show its full output. */
export function shownTestSummary(
  state: CommandResultState,
  lineCount: number,
  summary: TestRunSummary | null,
): TestRunSummary | null {
  if (summary === null || lineCount <= SUMMARY_MIN_LINES) return null;
  if (state === "failed") return summary.failures.length > 0 ? summary : null;
  if (state !== "passed" || summary.failures.length > 0 || (summary.failedCount ?? 0) > 0) {
    return null;
  }
  return summary.passed.length > 0 || (summary.passedCount ?? 0) > 0 ? summary : null;
}

/** Failing test count for the header, from totals first, then from parsed failures. */
export function failedTestCount(summary: TestRunSummary | null): number | null {
  if (summary === null) return null;
  const count = summary.failedCount ?? summary.failures.length;
  return count > 0 ? count : null;
}

export const CHAT_OUTPUT_MAX_CHARS = 8_000;
const OMITTED_MARKER = "[earlier output omitted]";

/** The tail an agent reads, cut at a line start, marked when earlier output is missing. */
export function outputExcerpt(
  plain: string,
  truncated: boolean,
  maxChars = CHAT_OUTPUT_MAX_CHARS,
): string {
  const text = plain.replace(/\s+$/u, "");
  if (text.length <= maxChars) return truncated && text ? `${OMITTED_MARKER}\n${text}` : text;
  const tail = text.slice(-maxChars);
  const lineStart = tail.indexOf("\n");
  return `${OMITTED_MARKER}\n${lineStart === -1 ? tail : tail.slice(lineStart + 1)}`;
}

function fenced(text: string): string {
  let longest = 0;
  for (const match of text.matchAll(/`+/gu)) longest = Math.max(longest, match[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}console\n${text}\n${fence}`;
}

export function commandChatText(command: string, excerpt: string): string {
  return fenced(excerpt ? `$ ${command}\n${excerpt}` : `$ ${command}`);
}

export function fixCommandPrompt(
  command: string,
  exitCode: number | undefined,
  excerpt: string,
): string {
  const outcome = exitCode === undefined ? "failed" : `failed with exit code ${exitCode}`;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- the agent reads this prompt, which stays English
  return `This command ${outcome}. Find the cause and fix it, then run the command again to confirm.\n\n${commandChatText(command, excerpt)}`;
}
