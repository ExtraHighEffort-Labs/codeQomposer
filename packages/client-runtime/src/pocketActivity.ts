import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import * as DateTime from "effect/DateTime";

type CommandItem = Extract<OrchestrationV2ProjectedTurnItem["item"], { type: "command_execution" }>;
interface PocketMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly atMs: number | null;
}
interface PocketChecks {
  readonly passed: number;
  readonly total: number;
  readonly detail: string | null;
}
function toEpochMs(value: DateTime.Utc | string | null | undefined): number | null {
  if (value == null) return null;
  const ms = typeof value === "string" ? Date.parse(value) : DateTime.toEpochMillis(value);
  return Number.isFinite(ms) ? ms : null;
}

const MAX_CHECK_DETAIL_CHARS = 80;

const TEST_COMMAND_PATTERN =
  /\b(?:vitest|jest|pytest|mocha|ava|playwright|cypress|cargo\s+test|go\s+test|node\s+--test|pnpm\s+(?:run\s+)?test|npm\s+(?:run\s+)?test|yarn\s+test|bun\s+test|vp\s+(?:test|run\s+test))\b/i;
const TEST_TOOL_NAME_PATTERN = /\b(?:test|tests|check|checks|verify|spec|ci)\b/i;
const NEGATED_OR_CONDITIONAL_PREFIX =
  /(?:\b(?:not|never|if|when|unless|would|could|should|until|before|whether|expect(?:ed|s)?|assuming)\s+|n't\s+)$/i;

export function pocketRolledBackRuns(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): Set<RunId> {
  const ids = new Set<RunId>();
  for (const run of projection.runs) {
    if (run.status === "rolled_back") ids.add(run.id);
  }
  return ids;
}

export function pocketLocalRows(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "visibleTurnItems">,
  threadId: ThreadId,
  rolledBackRunIds: ReadonlySet<RunId>,
): readonly OrchestrationV2ProjectedTurnItem[] {
  return projection.visibleTurnItems
    .filter(
      (row) =>
        row.visibility === "local" &&
        row.sourceThreadId === threadId &&
        row.item.threadId === threadId &&
        (row.item.runId === null || !rolledBackRunIds.has(row.item.runId)),
    )
    .sort(
      (left, right) => left.position - right.position || left.item.ordinal - right.item.ordinal,
    );
}

function clipDetail(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= MAX_CHECK_DETAIL_CHARS) return compact;
  return `${compact.slice(0, MAX_CHECK_DETAIL_CHARS - 1).trimEnd()}…`;
}

function parseNonNegativeInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number.parseInt(raw, 10);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function selectPocketMessages(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages" | "visibleTurnItems">,
  threadId: ThreadId,
): readonly PocketMessage[] {
  const rolledBackRunIds = pocketRolledBackRuns(projection);
  const localMessageIds = new Set<string>();
  const excludedMessageIds = new Set<string>();
  const positionByMessageId = new Map<string, number>();

  for (const row of projection.visibleTurnItems) {
    const item = row.item;
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    const isLocalActive =
      row.visibility === "local" &&
      row.sourceThreadId === threadId &&
      item.threadId === threadId &&
      (item.runId === null || !rolledBackRunIds.has(item.runId));
    if (isLocalActive) {
      localMessageIds.add(item.messageId);
      const existingPosition = positionByMessageId.get(item.messageId);
      if (existingPosition === undefined || row.position < existingPosition) {
        positionByMessageId.set(item.messageId, row.position);
      }
    } else {
      excludedMessageIds.add(item.messageId);
    }
  }

  interface OrderedMessage {
    readonly id: string;
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly atMs: number | null;
    readonly position: number | null;
    readonly order: number;
  }

  const byId = new Map<string, OrderedMessage>();
  let order = 0;

  for (const message of projection.messages) {
    if (
      message.threadId !== threadId ||
      (message.role !== "user" && message.role !== "assistant") ||
      message.notification ||
      message.workflowScript ||
      message.idleCompaction
    ) {
      continue;
    }
    if (message.runId !== null && rolledBackRunIds.has(message.runId)) continue;
    if (excludedMessageIds.has(message.id) && !localMessageIds.has(message.id)) continue;
    const text = message.text.trim();
    if (text.length === 0) continue;
    byId.set(message.id, {
      id: message.id,
      role: message.role,
      text,
      atMs: toEpochMs(message.createdAt) ?? toEpochMs(message.updatedAt),
      position: positionByMessageId.get(message.id) ?? null,
      order: order++,
    });
  }

  for (const row of pocketLocalRows(projection, threadId, rolledBackRunIds)) {
    const item = row.item;
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    if (item.type === "user_message" && (item.workflowScript || item.idleCompaction)) continue;
    if (byId.has(item.messageId)) continue;
    const text = item.text.trim();
    if (text.length === 0) continue;
    byId.set(item.messageId, {
      id: item.messageId,
      role: item.type === "user_message" ? "user" : "assistant",
      text,
      atMs: toEpochMs(item.startedAt ?? item.updatedAt),
      position: row.position,
      order: order++,
    });
  }

  return [...byId.values()]
    .sort(
      (left, right) =>
        (left.atMs ?? Number.POSITIVE_INFINITY) - (right.atMs ?? Number.POSITIVE_INFINITY) ||
        (left.position ?? Number.POSITIVE_INFINITY) -
          (right.position ?? Number.POSITIVE_INFINITY) ||
        left.order - right.order,
    )
    .map(({ id, role, text, atMs }) => ({ id, role, text, atMs }));
}

function commandIndicatesFailure(item: CommandItem): boolean {
  return (
    item.status === "failed" ||
    item.outputIndicatesFailure === true ||
    (item.exitCode !== undefined && item.exitCode !== 0)
  );
}

const TESTS_SUMMARY_LINE_PATTERN =
  /^Tests(?:\s*:\s*|\s+)(?!Files\b)(?:\d+\s+(?:passed|failed|skipped|todo|errors?|pending|flaky|total)(?:\s*[|,]\s*|\s+))*\d+\s+(?:passed|failed|skipped|todo|errors?|pending|flaky|total)(?:\s*\(\d+\))?$/i;

function parseTestsSummaryLine(line: string): PocketChecks | null {
  if (!TESTS_SUMMARY_LINE_PATTERN.test(line)) return null;
  const passed = parseNonNegativeInt(/\b(\d+)\s+passed\b/i.exec(line)?.[1]) ?? 0;
  const failed = parseNonNegativeInt(/\b(\d+)\s+failed\b/i.exec(line)?.[1]) ?? 0;
  const skipped = parseNonNegativeInt(/\b(\d+)\s+skipped\b/i.exec(line)?.[1]) ?? 0;
  const todo = parseNonNegativeInt(/\b(\d+)\s+todo\b/i.exec(line)?.[1]) ?? 0;
  const errors = parseNonNegativeInt(/\b(\d+)\s+errors?\b/i.exec(line)?.[1]) ?? 0;
  const explicitTotal =
    parseNonNegativeInt(/\((\d+)\)/.exec(line)?.[1]) ??
    parseNonNegativeInt(/\b(\d+)\s+total\b/i.exec(line)?.[1]);
  const sumKnown = passed + failed + skipped + todo + errors;
  const total = explicitTotal ?? (sumKnown > 0 ? sumKnown : null);
  if (total === null || total <= 0 || passed > total || passed + failed > total) return null;
  if (explicitTotal === null && passed === 0 && failed === 0) return null;
  return { passed, total, detail: clipDetail(line) };
}

export function parseTestOutputChecks(
  rawOutput: string,
  options?: { readonly isTestCommand?: boolean },
): PocketChecks | null {
  if (rawOutput.length === 0) return null;
  const plain = terminalOutputPlainText(rawOutput).replace(/\r\n/g, "\n");
  const lines = plain.split("\n");

  // Scan bottom-up so the final runner summary wins over intermediate progress output.
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!.trim();
    if (line.length === 0) continue;

    if (/^Tests(?:\s*:|\s+)(?!Files\b)/i.test(line)) {
      const parsed = parseTestsSummaryLine(line);
      if (parsed !== null) return parsed;
    }

    const cargo =
      /test result:\s*(?:ok|FAILED)\.\s*(\d+)\s+passed;\s*(\d+)\s+failed;\s*(\d+)\s+ignored/i.exec(
        line,
      );
    if (cargo) {
      const passed = parseNonNegativeInt(cargo[1]) ?? 0;
      const failed = parseNonNegativeInt(cargo[2]) ?? 0;
      const ignored = parseNonNegativeInt(cargo[3]) ?? 0;
      const total = passed + failed;
      if (total > 0) {
        const parts = [`${passed} passed`];
        if (failed > 0) parts.push(`${failed} failed`);
        if (ignored > 0) parts.push(`${ignored} ignored`);
        return { passed, total, detail: clipDetail(parts.join(", ")) };
      }
    }

    const pytest =
      /^(?:=+\s*)?((?:\d+\s+(?:passed|failed|errors?|skipped|xfailed|xpassed|warnings?|deselected)(?:,\s*)?)+)\s+in\s+\d+(?:\.\d+)?s(?:\s*=+)?$/i.exec(
        line,
      );
    if (pytest) {
      const summary = pytest[1]!;
      const passed = parseNonNegativeInt(/\b(\d+)\s+passed\b/i.exec(summary)?.[1]) ?? 0;
      const failed = parseNonNegativeInt(/\b(\d+)\s+failed\b/i.exec(summary)?.[1]) ?? 0;
      const errors = parseNonNegativeInt(/\b(\d+)\s+errors?\b/i.exec(summary)?.[1]) ?? 0;
      const skipped = parseNonNegativeInt(/\b(\d+)\s+skipped\b/i.exec(summary)?.[1]) ?? 0;
      const xfailed = parseNonNegativeInt(/\b(\d+)\s+xfailed\b/i.exec(summary)?.[1]) ?? 0;
      const xpassed = parseNonNegativeInt(/\b(\d+)\s+xpassed\b/i.exec(summary)?.[1]) ?? 0;
      const total = passed + failed + errors + skipped + xfailed + xpassed;
      if (total > 0) {
        return { passed, total, detail: clipDetail(summary) };
      }
    }
  }

  let nodeTotal: number | null = null;
  let nodePass: number | null = null;
  let nodeFail: number | null = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const totalMatch = /^[#ℹ]\s+tests\s+(\d+)$/i.exec(line);
    if (totalMatch) {
      nodeTotal = parseNonNegativeInt(totalMatch[1]);
      nodePass = null;
      nodeFail = null;
      continue;
    }
    const passMatch = /^[#ℹ]\s+pass\s+(\d+)$/i.exec(line);
    if (passMatch) nodePass = parseNonNegativeInt(passMatch[1]);
    const failMatch = /^[#ℹ]\s+fail\s+(\d+)$/i.exec(line);
    if (failMatch) nodeFail = parseNonNegativeInt(failMatch[1]);
  }
  if (nodeTotal !== null && nodeTotal > 0 && nodePass !== null && nodePass <= nodeTotal) {
    const detail =
      nodeFail !== null && nodeFail > 0
        ? `${nodePass} passed, ${nodeFail} failed`
        : `${nodePass} passed`;
    return { passed: nodePass, total: nodeTotal, detail };
  }

  if (options?.isTestCommand) {
    let mochaPassed: number | null = null;
    let mochaFailed = 0;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]!.trim();
      const failMatch = /^(\d+)\s+failing$/i.exec(line);
      if (failMatch && mochaPassed === null) {
        mochaFailed = parseNonNegativeInt(failMatch[1]) ?? 0;
        continue;
      }
      const passMatch = /^(\d+)\s+passing\s+\(/i.exec(line);
      if (passMatch) {
        mochaPassed = parseNonNegativeInt(passMatch[1]);
        break;
      }
    }
    if (mochaPassed !== null && mochaPassed + mochaFailed > 0) {
      const total = mochaPassed + mochaFailed;
      const detail =
        mochaFailed > 0 ? `${mochaPassed} passed, ${mochaFailed} failed` : `${mochaPassed} passed`;
      return { passed: mochaPassed, total, detail };
    }
  }

  return null;
}

function parseDynamicToolChecks(toolName: string | null, output: unknown): PocketChecks | null {
  if (output === null || output === undefined) return null;
  if (typeof output === "string") {
    return parseTestOutputChecks(output, {
      isTestCommand: toolName !== null && TEST_TOOL_NAME_PATTERN.test(toolName),
    });
  }
  if (typeof output === "object" && !Array.isArray(output)) {
    const record = output as Record<string, unknown>;
    if (
      typeof record.passed === "number" &&
      Number.isInteger(record.passed) &&
      record.passed >= 0
    ) {
      const total =
        typeof record.total === "number" && Number.isInteger(record.total) && record.total > 0
          ? record.total
          : typeof record.failed === "number" &&
              Number.isInteger(record.failed) &&
              record.failed >= 0 &&
              record.passed + record.failed > 0
            ? record.passed + record.failed
            : null;
      if (total !== null && record.passed <= total) {
        const failed =
          typeof record.failed === "number" && Number.isInteger(record.failed) && record.failed > 0
            ? record.failed
            : 0;
        const detail =
          typeof record.detail === "string" && record.detail.trim().length > 0
            ? clipDetail(record.detail)
            : failed > 0
              ? `${record.passed} passed, ${failed} failed`
              : `${record.passed} passed`;
        return { passed: record.passed, total, detail };
      }
    }
    if (typeof record.output === "string") {
      return parseTestOutputChecks(record.output, {
        isTestCommand: toolName !== null && TEST_TOOL_NAME_PATTERN.test(toolName),
      });
    }
  }
  return null;
}

const RATIO_PREFIX_PATTERN = /\d+\s*(?:\/|of)\s*$/i;

export function parseAssistantChecksReport(text: string): PocketChecks | null {
  if (text.trim().length === 0) return null;
  const runnerSummary = parseTestOutputChecks(text);
  if (runnerSummary !== null) return runnerSummary;
  const normalized = text.replace(/\s+/g, " ").trim();
  const patterns: ReadonlyArray<{
    readonly regex: RegExp;
    readonly singleCount?: boolean;
    readonly extract: (match: RegExpExecArray) => { passed: number; total: number } | null;
  }> = [
    {
      regex:
        /(\d+)\s*(?:\/|of)\s*(\d+)\s+(?:[\w-]+\s+){0,2}(?:tests?|checks?|specs?|assertions?)\s+passed\b/gi,
      extract: (match) => {
        const passed = parseNonNegativeInt(match[1]);
        const total = parseNonNegativeInt(match[2]);
        return passed !== null && total !== null && total > 0 && passed <= total
          ? { passed, total }
          : null;
      },
    },
    {
      regex:
        /\b(?:passed|passing)\s+(\d+)\s*(?:\/|of)\s*(\d+)\s+(?:[\w-]+\s+){0,2}(?:tests?|checks?|specs?|assertions?)\b/gi,
      extract: (match) => {
        const passed = parseNonNegativeInt(match[1]);
        const total = parseNonNegativeInt(match[2]);
        return passed !== null && total !== null && total > 0 && passed <= total
          ? { passed, total }
          : null;
      },
    },
    {
      regex:
        /(\d+)\s+(?:(?!of\b)[\w-]+\s+){0,2}(?:tests?|checks?|specs?|assertions?)\s+passed\b(?:\s*(?:,|and|\|)\s*(\d+)\s+failed\b)?/gi,
      singleCount: true,
      extract: (match) => {
        const passed = parseNonNegativeInt(match[1]);
        const failed = parseNonNegativeInt(match[2]) ?? 0;
        if (passed === null || passed + failed <= 0) return null;
        return { passed, total: passed + failed };
      },
    },
    {
      regex:
        /\b(?:passed|passing)\s+(\d+)\s+(?:(?!of\b)[\w-]+\s+){0,2}(?:tests?|checks?|specs?|assertions?)\b(?:\s*(?:,|and|\|)\s*(\d+)\s+failed\b)?/gi,
      singleCount: true,
      extract: (match) => {
        const passed = parseNonNegativeInt(match[1]);
        const failed = parseNonNegativeInt(match[2]) ?? 0;
        if (passed === null || passed + failed <= 0) return null;
        return { passed, total: passed + failed };
      },
    },
  ];

  for (const { regex, singleCount, extract } of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(normalized)) !== null) {
      const prefix = normalized.slice(Math.max(0, match.index - 24), match.index);
      if (NEGATED_OR_CONDITIONAL_PREFIX.test(prefix)) continue;
      if (singleCount && RATIO_PREFIX_PATTERN.test(prefix)) continue;
      const counts = extract(match);
      if (counts !== null) {
        return {
          passed: counts.passed,
          total: counts.total,
          detail: clipDetail(match[0]),
        };
      }
    }
  }
  return null;
}

export function selectPocketChecks(input: {
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "messages" | "visibleTurnItems"
  >;
  readonly threadId: ThreadId;
  readonly streamedCommand?: { readonly itemId: TurnItemId; readonly text: string } | null;
  readonly messages?: readonly PocketMessage[];
}): PocketChecks | null {
  const rolledBackRunIds = pocketRolledBackRuns(input.projection);
  const rows = pocketLocalRows(input.projection, input.threadId, rolledBackRunIds);

  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const item = rows[index]!.item;
    if (item.toolNonExecutionKind) continue;
    if (item.type === "command_execution") {
      if (item.status === "pending" || item.status === "waiting" || item.status === "running") {
        continue;
      }
      const isTestCommand = TEST_COMMAND_PATTERN.test(item.input);
      const streamed =
        input.streamedCommand !== null &&
        input.streamedCommand !== undefined &&
        input.streamedCommand.itemId === item.id
          ? input.streamedCommand.text
          : "";
      const output = streamed.length > 0 ? streamed : (commandItemOutput(item) ?? "");
      const parsed = parseTestOutputChecks(output, { isTestCommand });
      const failed = commandIndicatesFailure(item);
      if (parsed !== null) {
        // Avoid showing all-passed counts from a command that exited non-zero.
        if (failed && parsed.passed === parsed.total) return null;
        return parsed;
      }
      if (isTestCommand && failed) {
        // Stop before older passing results when the latest test command failed without counts.
        return null;
      }
      continue;
    }
    if (item.type === "dynamic_tool" && !item.outputOmitted) {
      const parsed = parseDynamicToolChecks(item.toolName, item.output);
      if (parsed !== null) return parsed;
    }
  }

  const messages = input.messages ?? selectPocketMessages(input.projection, input.threadId);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "assistant") continue;
    const parsed = parseAssistantChecksReport(message.text);
    if (parsed !== null) return parsed;
  }

  return null;
}
