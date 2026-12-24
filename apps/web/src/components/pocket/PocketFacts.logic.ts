import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  CHECKPOINT_DIFF_TRUNCATED_MARKER,
  type OrchestrationGetTurnDiffResult,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ThreadProjection,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import {
  pocketRolledBackRuns,
  pocketLocalRows,
  selectPocketChecks,
  selectPocketMessages,
} from "@t3tools/client-runtime/pocket-activity";

import { toEpochMs } from "../machines/HarborEvidence.logic";
import type { HarborFile } from "../machines/HarborTypes";
import { resolveDeckTargetRun, type DeckFileChangeItem } from "../machines/MachineWorkDeck.logic";
import { normalizeWorkspaceFilePath } from "../machines/MachineWorkspace.logic";
import { approvalBackground } from "../sidebar/InboxApproval.logic";
import type { PocketFacts, PocketFile, PocketLine } from "./PocketTypes";

const DEFAULT_CONTEXT_LINES = 2;
const DEFAULT_MAX_EXCERPT_LINES = 8;
const MAX_DIFF_FILES_TO_SCAN = 200;

export interface PocketDiffCheckpointTarget {
  readonly checkpointId: OrchestrationV2Checkpoint["id"];
  readonly runId: RunId;
  readonly fromTurnCount: number;
  readonly toTurnCount: number;
  readonly expectedCheckpoint: {
    readonly runId: RunId;
    readonly checkpointId: OrchestrationV2Checkpoint["id"];
  };
  readonly status: OrchestrationV2Checkpoint["status"];
}

interface ParsedDiffHunk {
  readonly lines: readonly PocketLine[];
  readonly firstChangedIndex: number | null;
}

export interface ParsedDiffFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly firstChangedLine: number | null;
  readonly hunks: readonly ParsedDiffHunk[];
}

function normalizePocketPath(
  rawPath: string | undefined | null,
  cwd: string,
  workspaceRoot: string,
): string | null {
  if (!rawPath) return null;
  return (
    normalizeWorkspaceFilePath(rawPath, cwd) ?? normalizeWorkspaceFilePath(rawPath, workspaceRoot)
  );
}

export function normalizePocketSelection(
  selected: HarborFile | null,
  cwd: string,
  workspaceRoot: string,
): HarborFile | null {
  if (selected === null) return null;
  const path = normalizePocketPath(selected.path, cwd, workspaceRoot);
  if (path === null) return null;
  const line =
    selected.line !== null && Number.isInteger(selected.line) && selected.line > 0
      ? selected.line
      : null;
  return { path, line };
}

function isPositiveLine(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function stripDiffPrefix(raw: string): string | null {
  let text = raw.trim();
  if (text.length === 0 || text === "/dev/null") return null;
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    try {
      text = JSON.parse(text) as string;
    } catch {
      text = text.slice(1, -1);
    }
  }
  text = text.replace(/\t.*$/, "");
  if (text.startsWith("a/") || text.startsWith("b/")) {
    text = text.slice(2);
  }
  return text.length > 0 ? text : null;
}

function parseGitDiffHeaderPath(line: string): string | null {
  const rest = line.slice("diff --git ".length).trim();
  const quotedPair = /^"((?:\\.|[^"\\])+)"\s+"((?:\\.|[^"\\])+)"$/.exec(rest);
  if (quotedPair) {
    return stripDiffPrefix(`"${quotedPair[2]}"`) ?? stripDiffPrefix(`"${quotedPair[1]}"`);
  }
  const match = /^(?:a\/)?(.+?)\s+(?:b\/)?(.+)$/.exec(rest);
  if (!match) return null;
  return stripDiffPrefix(match[2]!) ?? stripDiffPrefix(match[1]!);
}

export function parseUnifiedDiffFiles(
  rawDiff: string,
  cwd: string,
  workspaceRoot: string,
  fallbackPath?: string | null,
): ReadonlyMap<string, ParsedDiffFile> {
  const files = new Map<string, ParsedDiffFile>();
  if (rawDiff.length === 0) return files;

  const cleaned = rawDiff.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER)
    ? rawDiff.slice(0, -CHECKPOINT_DIFF_TRUNCATED_MARKER.length)
    : rawDiff;
  const rows = cleaned.replace(/\r\n/g, "\n").split("\n");

  let currentPath: string | null = fallbackPath
    ? normalizePocketPath(fallbackPath, cwd, workspaceRoot)
    : null;
  let oldHeaderPath: string | null = null;
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  let added = 0;
  let removed = 0;
  let firstChangedLine: number | null = null;
  let hunks: ParsedDiffHunk[] = [];
  let hunkLines: PocketLine[] = [];
  let hunkFirstChangedIndex: number | null = null;

  const commitHunk = () => {
    if (!inHunk) return;
    if (hunkLines.length > 0) {
      hunks.push({ lines: hunkLines, firstChangedIndex: hunkFirstChangedIndex });
    }
    inHunk = false;
    hunkLines = [];
    hunkFirstChangedIndex = null;
    oldRemaining = 0;
    newRemaining = 0;
  };

  const commitFile = () => {
    commitHunk();
    if (currentPath !== null && (hunks.length > 0 || added > 0 || removed > 0)) {
      files.set(currentPath, {
        path: currentPath,
        added,
        removed,
        firstChangedLine,
        hunks,
      });
    }
    currentPath = null;
    oldHeaderPath = null;
    added = 0;
    removed = 0;
    firstChangedLine = null;
    hunks = [];
  };

  for (const row of rows) {
    if (inHunk && (oldRemaining > 0 || newRemaining > 0)) {
      if (row.startsWith("\\ No newline at end of file")) {
        continue;
      }
      if (row.startsWith("+")) {
        const lineNo = newLine > 0 ? newLine : null;
        if (hunkFirstChangedIndex === null) hunkFirstChangedIndex = hunkLines.length;
        if (firstChangedLine === null && lineNo !== null) firstChangedLine = lineNo;
        hunkLines.push({ number: lineNo, kind: "add", text: row.slice(1) });
        added += 1;
        newLine += 1;
        if (newRemaining > 0) newRemaining -= 1;
        continue;
      }
      if (row.startsWith("-")) {
        const lineNo = oldLine > 0 ? oldLine : null;
        const actionable = newLine > 0 ? newLine : lineNo;
        if (hunkFirstChangedIndex === null) hunkFirstChangedIndex = hunkLines.length;
        if (firstChangedLine === null && actionable !== null) firstChangedLine = actionable;
        hunkLines.push({ number: lineNo, kind: "remove", text: row.slice(1) });
        removed += 1;
        oldLine += 1;
        if (oldRemaining > 0) oldRemaining -= 1;
        continue;
      }
      if (row.startsWith(" ") || row.length === 0) {
        const lineNo = newLine > 0 ? newLine : null;
        hunkLines.push({
          number: lineNo,
          kind: "context",
          text: row.startsWith(" ") ? row.slice(1) : "",
        });
        oldLine += 1;
        newLine += 1;
        if (oldRemaining > 0) oldRemaining -= 1;
        if (newRemaining > 0) newRemaining -= 1;
        continue;
      }
      // Truncated or malformed hunk body: fall through to header parsing.
      commitHunk();
    } else if (inHunk) {
      commitHunk();
    }

    if (row.startsWith("diff --git ")) {
      if (files.size >= MAX_DIFF_FILES_TO_SCAN) break;
      commitFile();
      const rawPath = parseGitDiffHeaderPath(row);
      currentPath = normalizePocketPath(rawPath, cwd, workspaceRoot);
      continue;
    }

    if (row.startsWith("--- ")) {
      const rawOld = stripDiffPrefix(row.slice(4));
      oldHeaderPath = normalizePocketPath(rawOld, cwd, workspaceRoot);
      continue;
    }

    if (row.startsWith("+++ ")) {
      const rawNew = stripDiffPrefix(row.slice(4));
      const newHeaderPath = normalizePocketPath(rawNew, cwd, workspaceRoot);
      const chosen = newHeaderPath ?? oldHeaderPath;
      if (chosen !== null) {
        if (currentPath !== null && currentPath !== chosen && hunks.length > 0) {
          commitFile();
        }
        currentPath = chosen;
      }
      continue;
    }

    const hunkHeader = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(row);
    if (hunkHeader) {
      commitHunk();
      oldLine = Number.parseInt(hunkHeader[1]!, 10);
      oldRemaining = hunkHeader[2] !== undefined ? Number.parseInt(hunkHeader[2], 10) : 1;
      newLine = Number.parseInt(hunkHeader[3]!, 10);
      newRemaining = hunkHeader[4] !== undefined ? Number.parseInt(hunkHeader[4], 10) : 1;
      inHunk = true;
    }
  }

  commitFile();
  return files;
}

export function extractPocketDiffExcerpt(
  fileDiff: ParsedDiffFile,
  targetLine: number | null,
  options?: { readonly contextLines?: number; readonly maxLines?: number },
): { readonly line: number | null; readonly lines: readonly PocketLine[] } {
  const contextLines = options?.contextLines ?? DEFAULT_CONTEXT_LINES;
  const maxLines = Math.max(1, options?.maxLines ?? DEFAULT_MAX_EXCERPT_LINES);
  if (fileDiff.hunks.length === 0) {
    return { line: fileDiff.firstChangedLine, lines: [] };
  }

  let selectedHunk: ParsedDiffHunk | null = null;
  let anchorIndex = 0;

  if (isPositiveLine(targetLine)) {
    let bestDistance = Number.POSITIVE_INFINITY;
    let bestIsChange = false;
    for (const hunk of fileDiff.hunks) {
      for (let index = 0; index < hunk.lines.length; index += 1) {
        const entry = hunk.lines[index]!;
        if (entry.number === null) continue;
        const distance = Math.abs(entry.number - targetLine);
        const isChange = entry.kind !== "context";
        if (distance < bestDistance || (distance === bestDistance && isChange && !bestIsChange)) {
          bestDistance = distance;
          bestIsChange = isChange;
          selectedHunk = hunk;
          anchorIndex = index;
        }
      }
    }
  }

  if (selectedHunk === null) {
    selectedHunk =
      fileDiff.hunks.find((hunk) => hunk.firstChangedIndex !== null) ?? fileDiff.hunks[0]!;
    anchorIndex = selectedHunk.firstChangedIndex ?? 0;
  }

  const total = selectedHunk.lines.length;
  let start = Math.max(0, anchorIndex - contextLines);
  let end = Math.min(total, anchorIndex + contextLines + 1);

  // Pull contiguous change lines following the anchor into the excerpt before padding extra context.
  while (end < total && end - start < maxLines && selectedHunk.lines[end]!.kind !== "context") {
    end += 1;
  }
  while (start > 0 && end - start < maxLines && selectedHunk.lines[start - 1]!.kind !== "context") {
    start -= 1;
  }
  if (end - start > maxLines) {
    start = Math.max(0, Math.min(anchorIndex - 1, total - maxLines));
    end = Math.min(total, start + maxLines);
  }

  const lines = selectedHunk.lines.slice(start, end);
  const resolvedLine = isPositiveLine(targetLine)
    ? targetLine
    : (fileDiff.firstChangedLine ??
      lines.find((entry) => isPositiveLine(entry.number))?.number ??
      null);
  return { line: resolvedLine, lines };
}

function snippetLines(
  oldStr: string | undefined,
  newStr: string | undefined,
): readonly PocketLine[] {
  const lines: PocketLine[] = [];
  if (oldStr) {
    for (const text of oldStr.replace(/\r\n/g, "\n").split("\n")) {
      if (lines.length >= DEFAULT_MAX_EXCERPT_LINES) break;
      lines.push({ number: null, kind: "remove", text });
    }
  }
  if (newStr) {
    for (const text of newStr.replace(/\r\n/g, "\n").split("\n")) {
      if (lines.length >= DEFAULT_MAX_EXCERPT_LINES) break;
      lines.push({ number: null, kind: "add", text });
    }
  }
  return lines;
}

export function selectPocketDecision(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "visibleTurnItems" | "runtimeRequests" | "providerSessions"
  >,
  threadId: ThreadId,
): PocketFacts["decision"] {
  const rolledBackRunIds = pocketRolledBackRuns(projection);
  const rows = pocketLocalRows(projection, threadId, rolledBackRunIds);
  const requestById = new Map(projection.runtimeRequests.map((request) => [request.id, request]));

  let best: {
    readonly command: string;
    readonly atMs: number | null;
    readonly approved: boolean;
    readonly once: boolean;
    readonly order: number;
  } | null = null;

  for (let index = 0; index < rows.length; index += 1) {
    const item = rows[index]!.item;
    if (item.type !== "approval_request" || item.requestKind !== "command") continue;
    const request = requestById.get(item.requestId);
    if (
      !request ||
      request.kind !== "command" ||
      request.status !== "resolved" ||
      request.decision === undefined
    ) {
      continue;
    }
    if (item.nodeId !== null && request.nodeId !== item.nodeId) continue;
    const background = approvalBackground(
      {
        visibleTurnItems: rows,
        runtimeRequests: projection.runtimeRequests,
        providerSessions: projection.providerSessions,
      },
      request.id,
    );
    const command = background.command?.replace(/\s+/g, " ").trim() ?? "";
    if (command.length === 0) continue;
    const approved =
      request.decision === "accept" ||
      request.decision === "acceptForSession" ||
      request.decision === "acceptAlways";
    const atMs = toEpochMs(request.resolvedAt ?? request.createdAt);
    if (
      best === null ||
      (atMs ?? Number.NEGATIVE_INFINITY) > (best.atMs ?? Number.NEGATIVE_INFINITY) ||
      ((atMs ?? Number.NEGATIVE_INFINITY) === (best.atMs ?? Number.NEGATIVE_INFINITY) &&
        index > best.order)
    ) {
      best = { command, atMs, approved, once: request.decision === "accept", order: index };
    }
  }

  return best === null
    ? null
    : { command: best.command, atMs: best.atMs, approved: best.approved, once: best.once };
}

function activeCheckpoints(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "checkpoints">,
  rolledBackRunIds: ReadonlySet<RunId>,
): readonly OrchestrationV2Checkpoint[] {
  return projection.checkpoints
    .filter(
      (checkpoint) =>
        checkpoint.appRunOrdinal !== null &&
        checkpoint.appRunOrdinal >= 1 &&
        checkpoint.runId !== null &&
        !rolledBackRunIds.has(checkpoint.runId),
    )
    .toSorted(
      (left, right) =>
        (left.appRunOrdinal ?? 0) - (right.appRunOrdinal ?? 0) ||
        left.ordinalWithinScope - right.ordinalWithinScope,
    );
}

function checkpointMayContainPath(
  checkpoint: OrchestrationV2Checkpoint,
  normalizedPath: string,
  cwd: string,
  workspaceRoot: string,
): boolean {
  if (
    checkpoint.files.some(
      (file) => normalizePocketPath(file.path, cwd, workspaceRoot) === normalizedPath,
    )
  ) {
    return true;
  }
  return (
    checkpoint.filesTotal !== undefined && checkpoint.filesTotal.count > checkpoint.files.length
  );
}

function isQueryableCheckpoint(
  checkpoint: OrchestrationV2Checkpoint,
  terminalRunIds: ReadonlySet<RunId>,
): checkpoint is OrchestrationV2Checkpoint & {
  readonly runId: RunId;
  readonly appRunOrdinal: number;
} {
  if (
    checkpoint.runId === null ||
    checkpoint.appRunOrdinal === null ||
    checkpoint.appRunOrdinal < 1
  ) {
    return false;
  }
  return checkpoint.status === "ready" || terminalRunIds.has(checkpoint.runId);
}

export function selectPocketDiffCheckpoint(input: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "checkpoints">;
  readonly thread: Pick<EnvironmentThreadShell, "latestRun">;
  readonly selectedPath: string | null;
  readonly cwd: string;
  readonly workspaceRoot: string;
}): PocketDiffCheckpointTarget | null {
  const rolledBackRunIds = pocketRolledBackRuns(input.projection);
  const terminalRunIds = new Set<RunId>();
  for (const run of input.projection.runs) {
    if (
      run.status === "completed" ||
      run.status === "failed" ||
      run.status === "cancelled" ||
      run.status === "interrupted"
    ) {
      terminalRunIds.add(run.id);
    }
  }
  const checkpoints = activeCheckpoints(input.projection, rolledBackRunIds).filter((checkpoint) =>
    isQueryableCheckpoint(checkpoint, terminalRunIds),
  );
  if (checkpoints.length === 0) return null;

  const targetRunId = resolveDeckTargetRun(input.thread, input.projection);
  const ordered = checkpoints.toSorted((left, right) => {
    const leftReady = left.status === "ready" ? 1 : 0;
    const rightReady = right.status === "ready" ? 1 : 0;
    if (leftReady !== rightReady) return rightReady - leftReady;
    const leftTarget = targetRunId !== null && left.runId === targetRunId ? 1 : 0;
    const rightTarget = targetRunId !== null && right.runId === targetRunId ? 1 : 0;
    if (leftTarget !== rightTarget) return rightTarget - leftTarget;
    return right.appRunOrdinal - left.appRunOrdinal;
  });

  const chosen =
    input.selectedPath !== null
      ? ordered.find((checkpoint) =>
          checkpointMayContainPath(checkpoint, input.selectedPath!, input.cwd, input.workspaceRoot),
        )
      : ordered.find(
          (checkpoint) =>
            checkpoint.files.length > 0 ||
            (checkpoint.filesTotal !== undefined && checkpoint.filesTotal.count > 0),
        );
  if (!chosen || chosen.runId === null || chosen.appRunOrdinal === null) return null;

  return {
    checkpointId: chosen.id,
    runId: chosen.runId,
    fromTurnCount: Math.max(0, chosen.appRunOrdinal - 1),
    toTurnCount: chosen.appRunOrdinal,
    expectedCheckpoint: { runId: chosen.runId, checkpointId: chosen.id },
    status: chosen.status,
  };
}

export function matchesPocketDiffResponse(
  response: OrchestrationGetTurnDiffResult | null | undefined,
  threadId: ThreadId,
  target: PocketDiffCheckpointTarget | null,
): response is OrchestrationGetTurnDiffResult {
  if (!response || target === null) return false;
  if (
    response.threadId !== threadId ||
    response.fromTurnCount !== target.fromTurnCount ||
    response.toTurnCount !== target.toTurnCount
  ) {
    return false;
  }
  return (
    response.expectedCheckpoint?.runId === target.expectedCheckpoint.runId &&
    response.expectedCheckpoint?.checkpointId === target.expectedCheckpoint.checkpointId
  );
}

function editPaths(
  item: Pick<DeckFileChangeItem, "changes" | "fileName">,
  cwd: string,
  workspaceRoot: string,
): readonly string[] {
  const paths: string[] = [];
  if (item.changes?.length) {
    for (const change of item.changes) {
      const normalized = normalizePocketPath(change.path, cwd, workspaceRoot);
      if (normalized !== null && !paths.includes(normalized)) paths.push(normalized);
    }
  }
  if (paths.length === 0) {
    const normalized = normalizePocketPath(item.fileName, cwd, workspaceRoot);
    if (normalized !== null) paths.push(normalized);
  }
  return paths;
}

export function derivePocketFacts(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly thread: Pick<EnvironmentThreadShell, "id" | "latestRun">;
  readonly selected: HarborFile | null;
  readonly cwd: string;
  readonly workspaceRoot: string;
  readonly checkpointDiff?: OrchestrationGetTurnDiffResult | null;
  readonly checkpointTarget?: PocketDiffCheckpointTarget | null;
  readonly streamedCommand?: { readonly itemId: TurnItemId; readonly text: string } | null;
  readonly loading?: boolean;
  readonly error?: string | null;
}): PocketFacts {
  const threadId = input.thread.id;
  const rolledBackRunIds = pocketRolledBackRuns(input.projection);
  const rows = pocketLocalRows(input.projection, threadId, rolledBackRunIds);
  const messages = selectPocketMessages(input.projection, threadId);
  const decision = selectPocketDecision(input.projection, threadId);
  const checks = selectPocketChecks({
    projection: input.projection,
    threadId,
    streamedCommand: input.streamedCommand ?? null,
    messages,
  });

  const normalizedSelected = normalizePocketSelection(
    input.selected,
    input.cwd,
    input.workspaceRoot,
  );

  const verifiedDiff = matchesPocketDiffResponse(
    input.checkpointDiff,
    threadId,
    input.checkpointTarget ?? null,
  )
    ? input.checkpointDiff
    : null;
  const diffTruncated =
    verifiedDiff !== null && verifiedDiff.diff.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER);
  const parsedCheckpointFiles =
    verifiedDiff !== null
      ? parseUnifiedDiffFiles(verifiedDiff.diff, input.cwd, input.workspaceRoot)
      : new Map<string, ParsedDiffFile>();

  const targetRunId = resolveDeckTargetRun(input.thread, input.projection);
  const checkpoints = activeCheckpoints(input.projection, rolledBackRunIds);
  const fileCheckpoint =
    (targetRunId !== null
      ? checkpoints.findLast(
          (checkpoint) => checkpoint.runId === targetRunId && checkpoint.files.length > 0,
        )
      : undefined) ??
    checkpoints.findLast((checkpoint) => checkpoint.files.length > 0) ??
    null;

  interface MutablePocketFile {
    readonly path: string;
    added: number | null;
    removed: number | null;
    line: number | null;
    active: boolean;
  }

  const byPath = new Map<string, MutablePocketFile>();
  const editsByPath = new Map<string, DeckFileChangeItem[]>();

  if (fileCheckpoint) {
    for (const file of fileCheckpoint.files) {
      const normalized = normalizePocketPath(file.path, input.cwd, input.workspaceRoot);
      if (normalized === null) continue;
      byPath.set(normalized, {
        path: normalized,
        added: file.additions,
        removed: file.deletions,
        line: parsedCheckpointFiles.get(normalized)?.firstChangedLine ?? null,
        active: false,
      });
    }
  }

  for (const row of rows) {
    const item = row.item;
    if (item.type !== "file_change" || item.toolNonExecutionKind) continue;
    if (item.status !== "running" && item.status !== "completed") continue;
    const paths = editPaths(item, input.cwd, input.workspaceRoot);
    const parsedItemDiff = item.diffStr
      ? parseUnifiedDiffFiles(
          item.diffStr,
          input.cwd,
          input.workspaceRoot,
          paths.length === 1 ? paths[0] : null,
        )
      : null;

    for (const path of paths) {
      const list = editsByPath.get(path) ?? [];
      list.push(item);
      editsByPath.set(path, list);

      const itemDiff = parsedItemDiff?.get(path) ?? parsedCheckpointFiles.get(path);
      const existing = byPath.get(path);
      if (existing) {
        existing.active = existing.active || item.status === "running";
        if (existing.line === null && itemDiff?.firstChangedLine != null) {
          existing.line = itemDiff.firstChangedLine;
        }
        if (existing.added === null && item.additions !== undefined)
          existing.added = item.additions;
        if (existing.removed === null && item.deletions !== undefined) {
          existing.removed = item.deletions;
        }
        continue;
      }

      const added =
        item.additions !== undefined
          ? item.additions
          : itemDiff !== undefined && (parsedItemDiff?.has(path) || !diffTruncated)
            ? itemDiff.added
            : null;
      const removed =
        item.deletions !== undefined
          ? item.deletions
          : itemDiff !== undefined && (parsedItemDiff?.has(path) || !diffTruncated)
            ? itemDiff.removed
            : null;
      byPath.set(path, {
        path,
        added,
        removed,
        line: itemDiff?.firstChangedLine ?? null,
        active: item.status === "running",
      });
    }
  }

  for (const [path, parsed] of parsedCheckpointFiles) {
    const existing = byPath.get(path);
    if (existing) {
      if (existing.line === null && parsed.firstChangedLine !== null) {
        existing.line = parsed.firstChangedLine;
      }
      if (!diffTruncated && existing.added === null) existing.added = parsed.added;
      if (!diffTruncated && existing.removed === null) existing.removed = parsed.removed;
      continue;
    }
    byPath.set(path, {
      path,
      added: diffTruncated ? null : parsed.added,
      removed: diffTruncated ? null : parsed.removed,
      line: parsed.firstChangedLine,
      active: false,
    });
  }

  const files: PocketFile[] = [...byPath.values()]
    .toSorted((left, right) => Number(right.active) - Number(left.active))
    .map(({ path, added, removed, line }) => ({ path, added, removed, line }));

  const chosenFile =
    normalizedSelected !== null
      ? normalizedSelected
      : files[0] !== undefined
        ? { path: files[0].path, line: files[0].line }
        : null;

  const chosenPath = chosenFile?.path ?? null;
  let resolvedLine: number | null = chosenFile?.line ?? null;
  let lines: readonly PocketLine[] = [];

  if (chosenPath !== null) {
    const checkpointFileDiff = parsedCheckpointFiles.get(chosenPath) ?? null;
    if (checkpointFileDiff !== null) {
      const excerpt = extractPocketDiffExcerpt(checkpointFileDiff, resolvedLine);
      resolvedLine = excerpt.line;
      lines = excerpt.lines;
    } else {
      const fallbackEdits = editsByPath.get(chosenPath) ?? [];
      for (let index = fallbackEdits.length - 1; index >= 0; index -= 1) {
        const edit = fallbackEdits[index]!;
        if (edit.diffStr) {
          const parsed = parseUnifiedDiffFiles(
            edit.diffStr,
            input.cwd,
            input.workspaceRoot,
            chosenPath,
          );
          const match = parsed.get(chosenPath);
          if (match) {
            const excerpt = extractPocketDiffExcerpt(match, resolvedLine);
            resolvedLine = excerpt.line;
            lines = excerpt.lines;
            break;
          }
        }
        if (edit.oldStr || edit.newStr) {
          const fallback = snippetLines(edit.oldStr, edit.newStr);
          if (fallback.length > 0) {
            lines = fallback;
            break;
          }
        }
      }
    }
    if (resolvedLine === null) {
      resolvedLine = byPath.get(chosenPath)?.line ?? null;
    }
  }

  return {
    messages,
    checks,
    decision,
    files,
    path: chosenPath,
    line: resolvedLine,
    lines,
    loading: input.loading ?? false,
    error: input.error ?? null,
  };
}
