import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  UsageBucket,
  UsageProviderKind,
  UsageSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { ConsoleAccount } from "./consoleView";
import { PROVIDER_PRESENTATION } from "./usageProviders";

const WAFFLE_COLUMNS = 25;
const WAFFLE_ROWS = 8;
export const WAFFLE_CELLS = WAFFLE_COLUMNS * WAFFLE_ROWS;
const CHARS_PER_TOKEN_ESTIMATE = 4;

export type ContextCategoryKind =
  | "conversation"
  | "files"
  | "tools"
  | "instructions"
  | "unattributed"
  | "reported"
  | "free";

export type ContextBreakdownState =
  | "estimated"
  | "exceeds_reported"
  | "stale_after_compaction"
  | "empty"
  | "no_report";

export interface ContextFileSummary {
  readonly key: string;
  readonly label: string;
  readonly operation: string;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly estTokens: number | null;
  readonly changeCount: number;
}

export type ContextToolKind = "command" | "file_search" | "web_search" | "dynamic_tool";

export interface ContextToolGroup {
  readonly kind: ContextToolKind;
  readonly count: number;
  readonly omittedCount: number;
  readonly estTokens: number | null;
}

export interface ContextToolDetail {
  readonly key: string;
  readonly kind: ContextToolKind;
  readonly summary: string;
  readonly status: string;
  readonly outputOmitted: boolean;
  readonly estTokens: number | null;
}

export interface WaffleSegment {
  readonly kind: ContextCategoryKind;
  readonly tokens: number;
  readonly cells: number;
  readonly estimated: boolean;
}

export interface WaffleCell {
  readonly id: string;
  readonly kind: ContextCategoryKind;
  readonly alt: boolean;
}

export interface ContextBreakdown {
  readonly reported: ContextWindowSnapshot | null;
  readonly allMessageCount: number;
  readonly messageCount: number;
  readonly userMessageCount: number;
  readonly assistantMessageCount: number;
  readonly systemMessageCount: number;
  readonly attachmentCount: number;
  readonly imageAttachmentCount: number;
  readonly fileItems: readonly ContextFileSummary[];
  readonly toolGroups: readonly ContextToolGroup[];
  readonly toolDetails: readonly ContextToolDetail[];
  readonly omittedToolOutputCount: number;
  readonly categories: {
    readonly conversationTokens: number;
    readonly filesTokens: number;
    readonly toolsTokens: number;
    readonly instructionsTokens: number;
    readonly hasInstructions: boolean;
    readonly estimatedTotalTokens: number;
  };
  readonly breakdownState: ContextBreakdownState;
  readonly unattributedTokens: number | null;
  readonly waffleSegments: readonly WaffleSegment[];
  readonly waffleCells: readonly WaffleCell[];
  readonly tokensPerSquare: number | null;
  readonly hasCompactionAfterItems: boolean;
}

const DRIVER_TO_USAGE_PROVIDER = new Map<string, UsageProviderKind>(
  Object.entries(PROVIDER_PRESENTATION).map(([usageKind, info]) => [
    info.driverKind,
    usageKind as UsageProviderKind,
  ]),
);

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const WINDOWS_PATH_PATTERN = /\b[A-Za-z]:\\(?:[^\s"'<>|:*?\\]+\\)*[^\s"'<>|:*?\\]*/g;
const POSIX_PATH_PATTERN = /(?:^|[\s"'(=])\/(?:[^\s/"'<>|]+(?:\/[^\s/"'<>|]*)*)/g;
const SECRET_TOKEN_PATTERN = /\b(?:sk|pk|rk|ghp|gho|ghu|xox[abp]|AIza)[-_A-Za-z0-9]{8,}\b/g;
const ENV_ASSIGN_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SAFE_VERB_PATTERN = /^[A-Za-z0-9._+-]{1,24}$/;

export function safeBasename(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "file";
  const parts = trimmed.split(/[\\/]+/).filter((part) => part.length > 0);
  const last = parts.at(-1) ?? trimmed;
  if (/^[A-Za-z]:$/.test(last)) return "file";
  return last;
}

export function sanitizeExportLabel(raw: string, fallback = ""): string {
  const cleaned = raw
    .replace(EMAIL_PATTERN, "")
    .replace(WINDOWS_PATH_PATTERN, "")
    .replace(SECRET_TOKEN_PATTERN, "")
    .replace(POSIX_PATH_PATTERN, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

export function extractCommandVerb(raw: string): string | null {
  const tokens = raw.trim().split(/\s+/);
  for (const token of tokens) {
    if (!token || ENV_ASSIGN_PATTERN.test(token)) continue;
    const unwrapped = token.replace(/^["'`(]+|["'`),;]+$/g, "");
    const base = safeBasename(unwrapped);
    if (SAFE_VERB_PATTERN.test(base) && !SECRET_TOKEN_PATTERN.test(base)) {
      return base;
    }
    return null;
  }
  return null;
}

function estimateTokensFromChars(chars: number): number {
  return chars <= 0 ? 0 : Math.ceil(chars / CHARS_PER_TOKEN_ESTIMATE);
}

function safeSerializedLength(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === "string") return value.length;
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}

function toEpochMs(value: DateTime.Utc | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return DateTime.toEpochMillis(value);
}

function allocateWaffleCells(
  weights: ReadonlyArray<{ readonly kind: ContextCategoryKind; readonly tokens: number }>,
  totalCells: number,
): Map<ContextCategoryKind, number> {
  const result = new Map<ContextCategoryKind, number>();
  const active = weights.filter((entry) => entry.tokens > 0);
  const sum = active.reduce((acc, entry) => acc + entry.tokens, 0);
  if (totalCells <= 0 || sum <= 0) return result;

  const provisional = active.map((entry) => {
    const exact = (entry.tokens / sum) * totalCells;
    const floor = Math.floor(exact);
    return { kind: entry.kind, floor, remainder: exact - floor };
  });

  let used = 0;
  for (const item of provisional) {
    result.set(item.kind, item.floor);
    used += item.floor;
  }

  let left = totalCells - used;
  const byRemainder = [...provisional].toSorted((a, b) => b.remainder - a.remainder);
  for (let index = 0; left > 0 && byRemainder.length > 0; index += 1) {
    const target = byRemainder[index % byRemainder.length]!;
    result.set(target.kind, (result.get(target.kind) ?? 0) + 1);
    left -= 1;
  }
  return result;
}

function buildColumnMajorWaffle(
  runs: ReadonlyArray<{
    readonly kind: ContextCategoryKind;
    readonly cells: number;
    readonly altBreaks?: readonly number[];
  }>,
): readonly WaffleCell[] {
  const logical: Array<Omit<WaffleCell, "id">> = [];
  for (const run of runs) {
    let toggle = false;
    let sinceBreak = 0;
    let breakIdx = 0;
    for (let i = 0; i < run.cells; i += 1) {
      if (
        run.altBreaks &&
        breakIdx < run.altBreaks.length &&
        sinceBreak >= run.altBreaks[breakIdx]!
      ) {
        toggle = !toggle;
        sinceBreak = 0;
        breakIdx += 1;
      }
      logical.push({ kind: run.kind, alt: toggle });
      sinceBreak += 1;
    }
  }
  while (logical.length < WAFFLE_CELLS) {
    logical.push({ kind: "free", alt: false });
  }
  const dom: WaffleCell[] = new Array<WaffleCell>(WAFFLE_CELLS);
  for (let row = 0; row < WAFFLE_ROWS; row += 1) {
    for (let col = 0; col < WAFFLE_COLUMNS; col += 1) {
      const cell = logical[col * WAFFLE_ROWS + row] ?? {
        kind: "free" as const,
        alt: false,
      };
      dom[row * WAFFLE_COLUMNS + col] = {
        id: `${row}-${col}`,
        kind: cell.kind,
        alt: cell.alt,
      };
    }
  }
  return dom;
}

function isItemInActiveProviderThread(
  item: OrchestrationV2TurnItem,
  activeProviderThreadId: string | null,
): boolean {
  return (
    activeProviderThreadId === null ||
    item.providerThreadId === null ||
    item.providerThreadId === activeProviderThreadId
  );
}

function itemTimestampMs(item: OrchestrationV2TurnItem): number | null {
  return toEpochMs(item.completedAt ?? item.startedAt ?? item.updatedAt);
}

function isImageAttachment(attachment: {
  readonly type: string;
  readonly mimeType: string;
}): boolean {
  return attachment.type === "image" || /^image\//i.test(attachment.mimeType);
}

export function deriveContextBreakdown(
  projection: OrchestrationV2ThreadProjection | null,
  reported: ContextWindowSnapshot | null,
): ContextBreakdown {
  const emptyToolGroups: readonly ContextToolGroup[] = [];
  if (!projection) {
    const maxTokens =
      reported?.maxTokens != null && reported.maxTokens > 0 ? reported.maxTokens : null;
    const usedCells =
      reported !== null && maxTokens !== null
        ? reported.usedTokens <= 0
          ? 0
          : Math.min(
              WAFFLE_CELLS,
              Math.max(1, Math.round((reported.usedTokens / maxTokens) * WAFFLE_CELLS)),
            )
        : 0;
    const freeCells = maxTokens !== null ? WAFFLE_CELLS - usedCells : 0;
    const waffleSegments: WaffleSegment[] =
      reported !== null && maxTokens !== null
        ? [
            ...(usedCells > 0
              ? [
                  {
                    kind: "reported" as const,
                    tokens: reported.usedTokens,
                    cells: usedCells,
                    estimated: false,
                  },
                ]
              : []),
            ...(freeCells > 0
              ? [
                  {
                    kind: "free" as const,
                    tokens:
                      reported.remainingTokens ?? Math.max(0, maxTokens - reported.usedTokens),
                    cells: freeCells,
                    estimated: false,
                  },
                ]
              : []),
          ]
        : [];
    return {
      reported,
      allMessageCount: 0,
      messageCount: 0,
      userMessageCount: 0,
      assistantMessageCount: 0,
      systemMessageCount: 0,
      attachmentCount: 0,
      imageAttachmentCount: 0,
      fileItems: [],
      toolGroups: emptyToolGroups,
      toolDetails: [],
      omittedToolOutputCount: 0,
      categories: {
        conversationTokens: 0,
        filesTokens: 0,
        toolsTokens: 0,
        instructionsTokens: 0,
        hasInstructions: false,
        estimatedTotalTokens: 0,
      },
      breakdownState: reported === null ? "no_report" : "empty",
      unattributedTokens: null,
      waffleSegments,
      waffleCells: buildColumnMajorWaffle(waffleSegments),
      tokensPerSquare: maxTokens !== null ? maxTokens / WAFFLE_CELLS : null,
      hasCompactionAfterItems: false,
    };
  }

  const activeProviderThreadId = projection.thread.activeProviderThreadId;
  const visibleItems = projection.visibleTurnItems.filter(({ item }) =>
    isItemInActiveProviderThread(item, activeProviderThreadId),
  );

  let latestCompactionAtMs: number | null = null;
  let latestCompactionSummaryChars = 0;
  for (const { item } of visibleItems) {
    if (item.type !== "compaction" || item.status !== "completed") continue;
    const atMs = itemTimestampMs(item);
    if (atMs !== null && (latestCompactionAtMs === null || atMs >= latestCompactionAtMs)) {
      latestCompactionAtMs = atMs;
      latestCompactionSummaryChars = item.summary?.length ?? 0;
    }
  }

  const activeMessages = projection.messages.filter((message) => {
    if (latestCompactionAtMs === null) return true;
    const atMs = toEpochMs(message.createdAt);
    return atMs !== null && atMs >= latestCompactionAtMs;
  });
  const hasCompactionAfterItems =
    latestCompactionAtMs !== null &&
    (activeMessages.length < projection.messages.length ||
      visibleItems.some(({ item }) => {
        if (item.type === "compaction") return false;
        const atMs = itemTimestampMs(item);
        return atMs !== null && atMs < latestCompactionAtMs;
      }));

  const seenMessageIds = new Set<string>();
  let conversationChars = 0;
  let instructionsChars = latestCompactionSummaryChars;
  let userMessageCount = 0;
  let assistantMessageCount = 0;
  let systemMessageCount = 0;
  let attachmentCount = 0;
  let imageAttachmentCount = 0;

  for (const message of activeMessages) {
    seenMessageIds.add(message.id);
    if (message.role === "system") {
      systemMessageCount += 1;
      instructionsChars += message.text.length;
    } else if (message.role === "user") {
      userMessageCount += 1;
      conversationChars += message.text.length;
    } else {
      assistantMessageCount += 1;
      conversationChars += message.text.length;
    }
    if (message.context?.planBasis) {
      instructionsChars += safeSerializedLength(message.context.planBasis);
    }
    if (message.context?.records?.length) {
      conversationChars += safeSerializedLength(message.context.records);
    }
    for (const attachment of message.attachments) {
      attachmentCount += 1;
      if (isImageAttachment(attachment)) imageAttachmentCount += 1;
    }
  }

  let filesChars = 0;
  let toolChars = 0;
  let omittedToolOutputCount = 0;

  const fileMap = new Map<
    string,
    {
      label: string;
      operations: Set<string>;
      additions: number | null;
      deletions: number | null;
      chars: number | null;
      changeCount: number;
    }
  >();

  const toolGroupMap = new Map<
    ContextToolKind,
    { count: number; omittedCount: number; chars: number; hasChars: boolean }
  >();
  const toolDetails: ContextToolDetail[] = [];

  const bumpTool = (kind: ContextToolKind, chars: number, hasChars: boolean, omitted: boolean) => {
    const existing = toolGroupMap.get(kind) ?? {
      count: 0,
      omittedCount: 0,
      chars: 0,
      hasChars: false,
    };
    existing.count += 1;
    if (omitted) existing.omittedCount += 1;
    if (hasChars) {
      existing.chars += chars;
      existing.hasChars = true;
    }
    toolGroupMap.set(kind, existing);
  };

  for (const { item } of visibleItems) {
    if (latestCompactionAtMs !== null && item.type !== "compaction") {
      const atMs = itemTimestampMs(item);
      if (atMs !== null && atMs < latestCompactionAtMs) continue;
    }

    if (item.type === "user_message" && !seenMessageIds.has(item.messageId)) {
      userMessageCount += 1;
      conversationChars += item.text.length;
      if (item.context?.planBasis) {
        instructionsChars += safeSerializedLength(item.context.planBasis);
      }
      if (item.context?.records?.length) {
        conversationChars += safeSerializedLength(item.context.records);
      }
      for (const attachment of item.attachments) {
        attachmentCount += 1;
        if (isImageAttachment(attachment)) imageAttachmentCount += 1;
      }
    } else if (item.type === "assistant_message" && !seenMessageIds.has(item.messageId)) {
      assistantMessageCount += 1;
      conversationChars += item.text.length;
      if (item.attachments) {
        for (const attachment of item.attachments) {
          attachmentCount += 1;
          if (isImageAttachment(attachment)) imageAttachmentCount += 1;
        }
      }
    } else if (item.type === "proposed_plan") {
      conversationChars += item.markdown.length;
    } else if (item.type === "reasoning") {
      conversationChars += item.text.length;
    } else if (item.type === "handoff" && item.summary) {
      instructionsChars += item.summary.length;
    } else if (item.type === "file_change") {
      const label = safeBasename(item.fileName);
      const diffChars =
        item.diffStr !== undefined
          ? item.diffStr.length
          : item.oldStr !== undefined || item.newStr !== undefined
            ? (item.oldStr?.length ?? 0) + (item.newStr?.length ?? 0)
            : null;
      if (diffChars !== null) filesChars += diffChars;

      const key = label.toLowerCase();
      const existing = fileMap.get(key) ?? {
        label,
        operations: new Set<string>(),
        additions: null,
        deletions: null,
        chars: null,
        changeCount: 0,
      };
      existing.changeCount += 1;
      if (item.changes && item.changes.length > 0) {
        for (const change of item.changes) existing.operations.add(change.operation);
      } else {
        existing.operations.add("edit");
      }
      if (item.additions !== undefined) {
        existing.additions = (existing.additions ?? 0) + item.additions;
      }
      if (item.deletions !== undefined) {
        existing.deletions = (existing.deletions ?? 0) + item.deletions;
      }
      if (diffChars !== null) {
        existing.chars = (existing.chars ?? 0) + diffChars;
      }
      fileMap.set(key, existing);
    } else if (item.type === "command_execution") {
      const omitted = item.outputOmitted === true;
      if (omitted) omittedToolOutputCount += 1;
      const chars = item.input.length + (item.output?.length ?? 0);
      const hasChars = item.output !== undefined || item.input.length > 0;
      toolChars += chars;
      bumpTool("command", chars, hasChars, omitted);
      toolDetails.push({
        key: item.id,
        kind: "command",
        summary: extractCommandVerb(item.input) ?? "command",
        status: item.status,
        outputOmitted: omitted,
        estTokens: hasChars ? estimateTokensFromChars(chars) : null,
      });
    } else if (item.type === "file_search") {
      const chars =
        (item.pattern?.length ?? 0) + (item.results ? safeSerializedLength(item.results) : 0);
      const hasChars = chars > 0;
      toolChars += chars;
      bumpTool("file_search", chars, hasChars, false);
      toolDetails.push({
        key: item.id,
        kind: "file_search",
        summary: "file_search",
        status: item.status,
        outputOmitted: false,
        estTokens: hasChars ? estimateTokensFromChars(chars) : null,
      });
    } else if (item.type === "web_search") {
      const chars =
        (item.patterns ? safeSerializedLength(item.patterns) : 0) +
        (item.results ? safeSerializedLength(item.results) : 0);
      const hasChars = chars > 0;
      toolChars += chars;
      bumpTool("web_search", chars, hasChars, false);
      toolDetails.push({
        key: item.id,
        kind: "web_search",
        summary: "web_search",
        status: item.status,
        outputOmitted: false,
        estTokens: hasChars ? estimateTokensFromChars(chars) : null,
      });
    } else if (item.type === "dynamic_tool") {
      const omitted = item.outputOmitted === true;
      if (omitted) omittedToolOutputCount += 1;
      const chars = safeSerializedLength(item.input) + safeSerializedLength(item.output);
      const hasChars = chars > 0;
      toolChars += chars;
      bumpTool("dynamic_tool", chars, hasChars, omitted);
      const safeName = item.toolName ? (extractCommandVerb(item.toolName) ?? "tool") : "tool";
      toolDetails.push({
        key: item.id,
        kind: "dynamic_tool",
        summary: safeName,
        status: item.status,
        outputOmitted: omitted,
        estTokens: hasChars ? estimateTokensFromChars(chars) : null,
      });
    }
  }

  const fileItems: ContextFileSummary[] = [...fileMap.entries()]
    .map(([key, entry]) => ({
      key,
      label: entry.label,
      operation: entry.operations.size === 1 ? [...entry.operations][0]! : "edit",
      additions: entry.additions,
      deletions: entry.deletions,
      estTokens: entry.chars !== null ? estimateTokensFromChars(entry.chars) : null,
      changeCount: entry.changeCount,
    }))
    .toSorted((a, b) => (b.estTokens ?? -1) - (a.estTokens ?? -1) || b.changeCount - a.changeCount);

  const toolOrder: readonly ContextToolKind[] = [
    "command",
    "file_search",
    "web_search",
    "dynamic_tool",
  ];
  const toolGroups: ContextToolGroup[] = toolOrder.flatMap((kind) => {
    const group = toolGroupMap.get(kind);
    if (!group) return [];
    return [
      {
        kind,
        count: group.count,
        omittedCount: group.omittedCount,
        estTokens: group.hasChars ? estimateTokensFromChars(group.chars) : null,
      },
    ];
  });

  const conversationTokens = estimateTokensFromChars(conversationChars);
  const filesTokens = estimateTokensFromChars(filesChars);
  const toolsTokens = estimateTokensFromChars(toolChars);
  const instructionsTokens = estimateTokensFromChars(instructionsChars);
  const estimatedTotalTokens = conversationTokens + filesTokens + toolsTokens + instructionsTokens;

  let breakdownState: ContextBreakdownState;
  let unattributedTokens: number | null = null;
  if (reported === null) {
    breakdownState = "no_report";
  } else if (reported.usedTokens <= 0) {
    breakdownState = "empty";
  } else if (estimatedTotalTokens <= 0) {
    breakdownState = hasCompactionAfterItems ? "stale_after_compaction" : "empty";
  } else if (estimatedTotalTokens > reported.usedTokens) {
    breakdownState = "exceeds_reported";
  } else {
    breakdownState = "estimated";
    unattributedTokens = reported.usedTokens - estimatedTotalTokens;
  }

  const maxTokens =
    reported?.maxTokens != null && reported.maxTokens > 0 ? reported.maxTokens : null;
  const waffleSegments: WaffleSegment[] = [];
  if (reported !== null && maxTokens !== null) {
    const usedCells =
      reported.usedTokens <= 0
        ? 0
        : Math.min(
            WAFFLE_CELLS,
            Math.max(1, Math.round((reported.usedTokens / maxTokens) * WAFFLE_CELLS)),
          );
    const freeCells = WAFFLE_CELLS - usedCells;
    const freeTokens =
      reported.remainingTokens ?? Math.max(0, Math.round(maxTokens - reported.usedTokens));

    if (breakdownState === "estimated" && usedCells > 0) {
      const candidates: ReadonlyArray<{
        readonly kind: ContextCategoryKind;
        readonly tokens: number;
        readonly estimated: boolean;
      }> = [
        { kind: "conversation", tokens: conversationTokens, estimated: true },
        { kind: "files", tokens: filesTokens, estimated: true },
        { kind: "tools", tokens: toolsTokens, estimated: true },
        { kind: "instructions", tokens: instructionsTokens, estimated: true },
        { kind: "unattributed", tokens: unattributedTokens ?? 0, estimated: false },
      ];
      const cellMap = allocateWaffleCells(candidates, usedCells);
      for (const candidate of candidates) {
        if (candidate.tokens <= 0) continue;
        waffleSegments.push({
          kind: candidate.kind,
          tokens: candidate.tokens,
          cells: cellMap.get(candidate.kind) ?? 0,
          estimated: candidate.estimated,
        });
      }
    } else if (usedCells > 0) {
      waffleSegments.push({
        kind: "reported",
        tokens: reported.usedTokens,
        cells: usedCells,
        estimated: false,
      });
    }
    if (freeCells > 0 || freeTokens > 0) {
      waffleSegments.push({
        kind: "free",
        tokens: freeTokens,
        cells: freeCells,
        estimated: false,
      });
    }
  }

  const fileAltBreaks =
    fileItems.length > 1
      ? fileItems
          .slice(0, -1)
          .map((item) =>
            Math.max(1, Math.round(((item.estTokens ?? 0) / Math.max(1, filesTokens)) * 12)),
          )
      : undefined;
  const toolAltBreaks =
    toolGroups.length > 1
      ? toolGroups
          .slice(0, -1)
          .map((group) =>
            Math.max(1, Math.round(((group.estTokens ?? 0) / Math.max(1, toolsTokens)) * 8)),
          )
      : undefined;

  const waffleCells = buildColumnMajorWaffle(
    waffleSegments.map((segment) => ({
      kind: segment.kind,
      cells: segment.cells,
      ...(segment.kind === "files" && fileAltBreaks ? { altBreaks: fileAltBreaks } : {}),
      ...(segment.kind === "tools" && toolAltBreaks ? { altBreaks: toolAltBreaks } : {}),
    })),
  );

  const visibleMessageCount = userMessageCount + assistantMessageCount + systemMessageCount;
  return {
    reported,
    allMessageCount: projection.messages.length || visibleMessageCount,
    messageCount: visibleMessageCount,
    userMessageCount,
    assistantMessageCount,
    systemMessageCount,
    attachmentCount,
    imageAttachmentCount,
    fileItems,
    toolGroups,
    toolDetails,
    omittedToolOutputCount,
    categories: {
      conversationTokens,
      filesTokens,
      toolsTokens,
      instructionsTokens,
      hasInstructions: instructionsChars > 0,
      estimatedTotalTokens,
    },
    breakdownState,
    unattributedTokens,
    waffleSegments,
    waffleCells,
    tokensPerSquare: maxTokens !== null ? maxTokens / WAFFLE_CELLS : null,
    hasCompactionAfterItems,
  };
}

export type CostAccountActivity =
  | { readonly kind: "active_chat"; readonly title: string | null }
  | { readonly kind: "records_today"; readonly count: number }
  | { readonly kind: "shared_profiles" }
  | { readonly kind: "not_reported" };

export interface TodayCostAccountRow {
  readonly account: ConsoleAccount;
  readonly usageProvider: UsageProviderKind | null;
  readonly isActive: boolean;
  readonly activity: CostAccountActivity;
  readonly reportedCostUsd: number | null;
  readonly modelPricedEstimateUsd: number | null;
  readonly unpricedRecords: number;
  readonly ambiguous: boolean;
}

export interface TodayCostUnattributedRow {
  readonly key: string;
  readonly provider: UsageProviderKind;
  readonly providerLabel: string;
  readonly reason: "multiple_profiles" | "unmatched_provider" | "multiple_sources";
  readonly providerReportedUsd: number | null;
  readonly modelPricedEstimateUsd: number | null;
  readonly unpricedRecords: number;
  readonly records: number;
}

export interface TodayCostBreakdown {
  readonly rows: readonly TodayCostAccountRow[];
  readonly unattributedRows: readonly TodayCostUnattributedRow[];
  readonly providerReportedUsd: number | null;
  readonly hasProviderReported: boolean;
  readonly modelPricedUsd: number | null;
  readonly hasModelPriced: boolean;
  readonly unpricedRecords: number;
  readonly unpricedTokens: number;
  readonly hasAmbiguousProvider: boolean;
  readonly singleReportingAccountName: string | null;
  readonly hasSummary: boolean;
}

function bucketTokenCount(bucket: UsageBucket): number {
  return (
    bucket.totals.uncachedInputTokens +
    bucket.totals.cachedInputTokens +
    bucket.totals.cacheCreationTokens +
    bucket.totals.outputTokens
  );
}

function isBucketFullyUnpriced(bucket: UsageBucket): boolean {
  return (
    bucket.costSource === "unpriced" ||
    (bucket.records > 0 && bucket.unpricedRecords >= bucket.records)
  );
}

function formatDayInZone(nowMs: number, timeZone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(nowMs));
  } catch {
    return null;
  }
}

function selectTodayBuckets(summary: UsageSummary, nowMs: number): readonly UsageBucket[] {
  if (summary.sinceDay === summary.untilDay) return summary.buckets;
  const today = formatDayInZone(nowMs, summary.timeZone);
  const targetDay =
    today !== null && today >= summary.sinceDay && today <= summary.untilDay
      ? today
      : summary.untilDay;
  return summary.buckets.filter((bucket) => bucket.day === targetDay);
}

function matchUnambiguousAccount(
  bucket: UsageBucket,
  accountsByProvider: ReadonlyMap<UsageProviderKind, readonly ConsoleAccount[]>,
  summary: UsageSummary,
): {
  readonly account: ConsoleAccount | null;
  readonly reason: "multiple_profiles" | "unmatched_provider" | "multiple_sources" | null;
} {
  const candidates = accountsByProvider.get(bucket.provider) ?? [];
  if (candidates.length === 0) return { account: null, reason: "unmatched_provider" };
  if (candidates.length > 1) return { account: null, reason: "multiple_profiles" };

  const only = candidates[0]!;
  const providerSources = summary.sources.filter(
    (source) => source.fingerprint.provider === bucket.provider && source.status !== "missing",
  );
  if (bucket.sourcePath !== undefined) {
    const runtimePaths = only.entry.snapshot.runtimePaths;
    if (
      runtimePaths &&
      (bucket.sourcePath === runtimePaths.homePath ||
        bucket.sourcePath === runtimePaths.shadowHomePath)
    ) {
      return { account: only, reason: null };
    }
    if (
      providerSources.length === 1 &&
      providerSources[0]!.fingerprint.resolvedHomePath === bucket.sourcePath
    ) {
      return { account: only, reason: null };
    }
    return { account: null, reason: "multiple_sources" };
  }
  if (providerSources.length > 1) {
    return { account: null, reason: "multiple_sources" };
  }
  return { account: only, reason: null };
}

export function deriveTodayCostBreakdown(input: {
  readonly accounts: readonly ConsoleAccount[];
  readonly summary: UsageSummary | null;
  readonly activeInstanceId: string | null;
  readonly activeTitle: string | null;
  readonly now: number;
}): TodayCostBreakdown {
  const accountsByProvider = new Map<UsageProviderKind, ConsoleAccount[]>();
  for (const account of input.accounts) {
    const provider = DRIVER_TO_USAGE_PROVIDER.get(account.entry.driverKind);
    if (!provider) continue;
    const list = accountsByProvider.get(provider) ?? [];
    list.push(account);
    accountsByProvider.set(provider, list);
  }

  const perAccount = new Map<
    string,
    {
      modelPricedUsd: number;
      hasModelPriced: boolean;
      unpricedRecords: number;
      records: number;
      ambiguous: boolean;
    }
  >();
  const ensureAccountStats = (instanceId: string) => {
    let stats = perAccount.get(instanceId);
    if (!stats) {
      stats = {
        modelPricedUsd: 0,
        hasModelPriced: false,
        unpricedRecords: 0,
        records: 0,
        ambiguous: false,
      };
      perAccount.set(instanceId, stats);
    }
    return stats;
  };

  const unattributedMap = new Map<
    string,
    {
      provider: UsageProviderKind;
      reason: "multiple_profiles" | "unmatched_provider" | "multiple_sources";
      providerReportedUsd: number;
      hasProviderReported: boolean;
      modelPricedUsd: number;
      hasModelPriced: boolean;
      unpricedRecords: number;
      records: number;
    }
  >();

  let providerReportedUsd = 0;
  let hasProviderReported = false;
  let modelPricedUsd = 0;
  let hasModelPriced = false;
  let unpricedRecords = 0;
  let unpricedTokens = 0;
  let hasAmbiguousProvider = false;

  if (input.summary) {
    const buckets = selectTodayBuckets(input.summary, input.now);
    for (const bucket of buckets) {
      const fullyUnpriced = isBucketFullyUnpriced(bucket);
      if (fullyUnpriced) {
        unpricedRecords += bucket.unpricedRecords > 0 ? bucket.unpricedRecords : bucket.records;
        unpricedTokens += bucket.unpricedTokens ?? bucketTokenCount(bucket);
      } else if (bucket.costSource === "providerReported") {
        providerReportedUsd += bucket.costUsd;
        hasProviderReported = true;
        if (bucket.unpricedRecords > 0) {
          unpricedRecords += bucket.unpricedRecords;
          unpricedTokens += bucket.unpricedTokens ?? 0;
        }
      } else {
        modelPricedUsd += bucket.costUsd;
        hasModelPriced = true;
        if (bucket.unpricedRecords > 0) {
          unpricedRecords += bucket.unpricedRecords;
          unpricedTokens += bucket.unpricedTokens ?? 0;
        }
      }

      const match = matchUnambiguousAccount(bucket, accountsByProvider, input.summary);
      if (match.account) {
        const stats = ensureAccountStats(match.account.entry.instanceId);
        stats.records += bucket.records;
        if (fullyUnpriced) {
          stats.unpricedRecords +=
            bucket.unpricedRecords > 0 ? bucket.unpricedRecords : bucket.records;
        } else if (bucket.costSource === "modelPriced") {
          stats.modelPricedUsd += bucket.costUsd;
          stats.hasModelPriced = true;
          stats.unpricedRecords += bucket.unpricedRecords;
        } else {
          stats.unpricedRecords += bucket.unpricedRecords;
        }
      } else if (match.reason) {
        hasAmbiguousProvider = true;
        if (match.reason === "multiple_profiles") {
          for (const candidate of accountsByProvider.get(bucket.provider) ?? []) {
            ensureAccountStats(candidate.entry.instanceId).ambiguous = true;
          }
        }
        const key = `${bucket.provider}:${match.reason}`;
        const existing = unattributedMap.get(key) ?? {
          provider: bucket.provider,
          reason: match.reason,
          providerReportedUsd: 0,
          hasProviderReported: false,
          modelPricedUsd: 0,
          hasModelPriced: false,
          unpricedRecords: 0,
          records: 0,
        };
        existing.records += bucket.records;
        if (fullyUnpriced) {
          existing.unpricedRecords +=
            bucket.unpricedRecords > 0 ? bucket.unpricedRecords : bucket.records;
        } else if (bucket.costSource === "providerReported") {
          existing.providerReportedUsd += bucket.costUsd;
          existing.hasProviderReported = true;
          existing.unpricedRecords += bucket.unpricedRecords;
        } else {
          existing.modelPricedUsd += bucket.costUsd;
          existing.hasModelPriced = true;
          existing.unpricedRecords += bucket.unpricedRecords;
        }
        unattributedMap.set(key, existing);
      }
    }
  } else {
    for (const account of input.accounts) {
      if (account.costUsd !== null) {
        providerReportedUsd += account.costUsd;
        hasProviderReported = true;
      }
    }
  }

  const rows: TodayCostAccountRow[] = input.accounts.map((account) => {
    const usageProvider = DRIVER_TO_USAGE_PROVIDER.get(account.entry.driverKind) ?? null;
    const isActive = account.entry.instanceId === input.activeInstanceId;
    const stats = perAccount.get(account.entry.instanceId);
    const ambiguous = stats?.ambiguous ?? false;
    const activity: CostAccountActivity = isActive
      ? { kind: "active_chat", title: input.activeTitle }
      : ambiguous
        ? { kind: "shared_profiles" }
        : stats && stats.records > 0
          ? { kind: "records_today", count: stats.records }
          : { kind: "not_reported" };
    return {
      account,
      usageProvider,
      isActive,
      activity,
      reportedCostUsd: account.costUsd,
      modelPricedEstimateUsd: stats?.hasModelPriced ? stats.modelPricedUsd : null,
      unpricedRecords: stats?.unpricedRecords ?? 0,
      ambiguous,
    };
  });

  const unattributedRows: TodayCostUnattributedRow[] = [...unattributedMap.entries()].map(
    ([key, entry]) => ({
      key,
      provider: entry.provider,
      providerLabel: PROVIDER_PRESENTATION[entry.provider].label,
      reason: entry.reason,
      providerReportedUsd: entry.hasProviderReported ? entry.providerReportedUsd : null,
      modelPricedEstimateUsd: entry.hasModelPriced ? entry.modelPricedUsd : null,
      unpricedRecords: entry.unpricedRecords,
      records: entry.records,
    }),
  );

  const reportingAccounts = rows.filter((row) => row.reportedCostUsd !== null);
  const hasUnattributedProviderReported = unattributedRows.some(
    (row) => row.providerReportedUsd !== null,
  );
  const singleReportingAccountName =
    reportingAccounts.length === 1 && !hasUnattributedProviderReported
      ? reportingAccounts[0]!.account.entry.displayName
      : null;

  return {
    rows,
    unattributedRows,
    providerReportedUsd: hasProviderReported ? providerReportedUsd : null,
    hasProviderReported,
    modelPricedUsd: hasModelPriced ? modelPricedUsd : null,
    hasModelPriced,
    unpricedRecords,
    unpricedTokens,
    hasAmbiguousProvider,
    singleReportingAccountName,
    hasSummary: input.summary !== null,
  };
}

export type CompactionBlockReason =
  | "no_thread"
  | "no_permission"
  | "settled"
  | "no_account"
  | "unsupported"
  | "no_messages"
  | "busy"
  | "pending_requests"
  | "compacting";

export interface CompactionAvailability {
  readonly allowed: boolean;
  readonly reason: CompactionBlockReason | null;
}

const BUSY_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export function deriveCompactionAvailability(input: {
  readonly hasThread: boolean;
  readonly canOperate: boolean;
  readonly settled: boolean;
  readonly hasAccount: boolean;
  readonly accountUsable: boolean;
  readonly providerSupportsCompact: boolean;
  readonly hasCompactableConversation: boolean;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly shellStatus: string | null;
}): CompactionAvailability {
  if (!input.hasThread || !input.projection) return { allowed: false, reason: "no_thread" };
  if (!input.canOperate) return { allowed: false, reason: "no_permission" };
  if (input.settled) return { allowed: false, reason: "settled" };
  if (!input.hasAccount || !input.accountUsable) return { allowed: false, reason: "no_account" };
  if (!input.providerSupportsCompact) return { allowed: false, reason: "unsupported" };
  if (
    input.projection.visibleTurnItems.some(
      ({ item }) => item.type === "compaction" && item.status === "running",
    )
  ) {
    return { allowed: false, reason: "compacting" };
  }
  if (input.projection.runtimeRequests.some((request) => request.status === "pending")) {
    return { allowed: false, reason: "pending_requests" };
  }
  if (
    (input.shellStatus !== null && BUSY_RUN_STATUSES.has(input.shellStatus)) ||
    input.projection.runs.some((run) => BUSY_RUN_STATUSES.has(run.status))
  ) {
    return { allowed: false, reason: "busy" };
  }
  if (!input.hasCompactableConversation) return { allowed: false, reason: "no_messages" };
  return { allowed: true, reason: null };
}

export interface SafeUsageExportPayload {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly context: {
    readonly reportedUsedTokens: number | null;
    readonly maxTokens: number | null;
    readonly remainingTokens: number | null;
    readonly usedPercent: number | null;
    readonly autoCompactThreshold: number | null;
    readonly updatedAt: string | null;
    readonly messageCount: number;
    readonly itemCounts: {
      readonly userMessages: number;
      readonly assistantMessages: number;
      readonly systemMessages: number;
      readonly fileChanges: number;
      readonly commandExecutions: number;
      readonly fileSearches: number;
      readonly webSearches: number;
      readonly dynamicTools: number;
      readonly omittedToolOutputs: number;
      readonly attachments: number;
      readonly imageAttachments: number;
    };
    readonly estimatedBreakdown: {
      readonly basis: "char_approx_4";
      readonly state: ContextBreakdownState;
      readonly conversationTokensEst: number;
      readonly filesTokensEst: number;
      readonly toolOutputTokensEst: number;
      readonly instructionsTokensEst: number;
      readonly unattributedTokens: number | null;
    };
  };
  readonly activeAccount: {
    readonly label: string;
    readonly driverKind: string;
    readonly billing: ConsoleAccount["billing"];
    readonly model: string | null;
  } | null;
  readonly costToday: {
    readonly asOf: string | null;
    readonly timeZone: string | null;
    readonly providerReportedUsd: number | null;
    readonly modelPricedEstimateUsd: number | null;
    readonly unpricedRecords: number;
    readonly unpricedTokens: number;
    readonly accounts: ReadonlyArray<{
      readonly label: string;
      readonly driverKind: string;
      readonly billing: ConsoleAccount["billing"];
      readonly providerReportedUsd: number | null;
      readonly modelPricedEstimateUsd: number | null;
      readonly unpricedRecords: number;
      readonly ambiguous: boolean;
    }>;
    readonly unattributedByProvider: ReadonlyArray<{
      readonly provider: UsageProviderKind;
      readonly reason: TodayCostUnattributedRow["reason"];
      readonly providerReportedUsd: number | null;
      readonly modelPricedEstimateUsd: number | null;
      readonly unpricedRecords: number;
    }>;
  };
}

export function buildSafeUsageExport(input: {
  readonly now: number;
  readonly summary: UsageSummary | null;
  readonly active: ConsoleAccount | null;
  readonly model: string | null;
  readonly breakdown: ContextBreakdown;
  readonly cost: TodayCostBreakdown;
  readonly accountFallback?: string;
}): SafeUsageExportPayload {
  const { breakdown, cost, active } = input;
  const fallback = input.accountFallback ?? "";
  const toolCount = (kind: ContextToolKind) =>
    breakdown.toolGroups.find((group) => group.kind === kind)?.count ?? 0;

  return {
    schemaVersion: 1,
    exportedAt: new Date(input.now).toISOString(),
    context: {
      reportedUsedTokens: breakdown.reported?.usedTokens ?? null,
      maxTokens: breakdown.reported?.maxTokens ?? null,
      remainingTokens: breakdown.reported?.remainingTokens ?? null,
      usedPercent:
        breakdown.reported?.usedPercentage !== null &&
        breakdown.reported?.usedPercentage !== undefined
          ? Math.round(breakdown.reported.usedPercentage * 10) / 10
          : null,
      autoCompactThreshold: breakdown.reported?.autoCompactThreshold ?? null,
      updatedAt: breakdown.reported?.updatedAt ?? null,
      messageCount: breakdown.messageCount,
      itemCounts: {
        userMessages: breakdown.userMessageCount,
        assistantMessages: breakdown.assistantMessageCount,
        systemMessages: breakdown.systemMessageCount,
        fileChanges: breakdown.fileItems.reduce((sum, item) => sum + item.changeCount, 0),
        commandExecutions: toolCount("command"),
        fileSearches: toolCount("file_search"),
        webSearches: toolCount("web_search"),
        dynamicTools: toolCount("dynamic_tool"),
        omittedToolOutputs: breakdown.omittedToolOutputCount,
        attachments: breakdown.attachmentCount,
        imageAttachments: breakdown.imageAttachmentCount,
      },
      estimatedBreakdown: {
        basis: "char_approx_4",
        state: breakdown.breakdownState,
        conversationTokensEst: breakdown.categories.conversationTokens,
        filesTokensEst: breakdown.categories.filesTokens,
        toolOutputTokensEst: breakdown.categories.toolsTokens,
        instructionsTokensEst: breakdown.categories.instructionsTokens,
        unattributedTokens: breakdown.unattributedTokens,
      },
    },
    activeAccount: active
      ? {
          label: sanitizeExportLabel(active.entry.displayName, fallback),
          driverKind: active.entry.driverKind,
          billing: active.billing,
          model: input.model ? sanitizeExportLabel(input.model, fallback) : null,
        }
      : null,
    costToday: {
      asOf: input.summary?.readAt ?? null,
      timeZone: input.summary?.timeZone ?? null,
      providerReportedUsd: cost.providerReportedUsd,
      modelPricedEstimateUsd: cost.modelPricedUsd,
      unpricedRecords: cost.unpricedRecords,
      unpricedTokens: cost.unpricedTokens,
      accounts: cost.rows.map((row) => ({
        label: sanitizeExportLabel(row.account.entry.displayName, fallback),
        driverKind: row.account.entry.driverKind,
        billing: row.account.billing,
        providerReportedUsd: row.reportedCostUsd,
        modelPricedEstimateUsd: row.modelPricedEstimateUsd,
        unpricedRecords: row.unpricedRecords,
        ambiguous: row.ambiguous,
      })),
      unattributedByProvider: cost.unattributedRows.map((row) => ({
        provider: row.provider,
        reason: row.reason,
        providerReportedUsd: row.providerReportedUsd,
        modelPricedEstimateUsd: row.modelPricedEstimateUsd,
        unpricedRecords: row.unpricedRecords,
      })),
    },
  };
}
