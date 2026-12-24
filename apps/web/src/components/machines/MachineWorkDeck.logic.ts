import type {
  EnvironmentThreadShell,
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { KnownTerminalSession } from "@t3tools/client-runtime/state/terminal";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import type { RunId } from "@t3tools/contracts";
import { appendTerminalOutput, EMPTY_TERMINAL_OUTPUT } from "@t3tools/shared/terminalOutput";

export type DeckCommandItem = Extract<ThreadStructureTurnItem, { type: "command_execution" }>;
export type DeckFileChangeItem = Extract<ThreadStructureTurnItem, { type: "file_change" }>;

export interface DeckChangedFile {
  readonly path: string;
  readonly fileName: string;
  readonly additions: number;
  readonly deletions: number;
  readonly hasDiffCounts: boolean;
  readonly active: boolean;
  readonly kind: string;
}

export interface DeckChangedFilesSummary {
  readonly files: ReadonlyArray<DeckChangedFile>;
  readonly totalCount: number;
  readonly remainingCount: number;
  readonly activeFileName: string | null;
}

export type DeckCommandTone = "running" | "ok" | "error" | "stopped" | "idle";

export type DeckCommandSource =
  | {
      readonly kind: "command";
      readonly item: DeckCommandItem;
      readonly tone: DeckCommandTone;
    }
  | {
      readonly kind: "terminal";
      readonly session: KnownTerminalSession;
      readonly tone: DeckCommandTone;
    };

export interface DeckDraftExtrasSummary {
  readonly attachmentCount: number;
  readonly terminalContextCount: number;
  readonly annotationCount: number;
  readonly reviewCommentCount: number;
  readonly referenceCount: number;
  readonly hasReplyTo: boolean;
  readonly totalExtras: number;
}

export interface DeckDraftExtrasInput {
  readonly images: ReadonlyArray<unknown>;
  readonly files: ReadonlyArray<unknown>;
  readonly persistedAttachments: ReadonlyArray<unknown>;
  readonly terminalContexts: ReadonlyArray<unknown>;
  readonly previewAnnotations: ReadonlyArray<unknown>;
  readonly reviewComments: ReadonlyArray<unknown>;
  readonly threadContexts: ReadonlyArray<unknown>;
  readonly environmentContexts: ReadonlyArray<unknown>;
  readonly replyTo: unknown | null;
}

export type DeckActivityState =
  | { readonly kind: "offline" }
  | { readonly kind: "approval" }
  | { readonly kind: "question" }
  | { readonly kind: "editing"; readonly fileName: string }
  | { readonly kind: "running_command"; readonly command: string }
  | { readonly kind: "working" }
  | { readonly kind: "preparing" }
  | { readonly kind: "queued" }
  | { readonly kind: "failed" }
  | { readonly kind: "stopped" }
  | { readonly kind: "done" }
  | { readonly kind: "idle" };

function baseFileName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function normalizePathKey(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}

function compactText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function resolveDeckTargetRun(
  thread: Pick<EnvironmentThreadShell, "latestRun">,
  projection: Pick<ThreadStructure, "runs"> | null,
): RunId | null {
  if (!projection) return thread.latestRun?.runId ?? null;
  const latestId = thread.latestRun?.runId ?? null;
  if (latestId !== null) {
    const matched = projection.runs.find((run) => run.id === latestId);
    if (matched && matched.status !== "rolled_back") return matched.id;
  }
  const lastActive = projection.runs.findLast((run) => run.status !== "rolled_back");
  return lastActive?.id ?? latestId;
}

export function selectDeckRequest(
  projection: Pick<ThreadStructure, "messages"> | null,
  targetRunId: RunId | null,
  activityBrief: string | undefined,
): string | null {
  if (activityBrief) {
    const trimmed = compactText(activityBrief);
    if (trimmed.length > 0) return trimmed;
  }
  if (!projection) return null;
  const isUserPrompt = (message: ThreadStructure["messages"][number]) =>
    message.role === "user" &&
    message.createdBy === "user" &&
    !message.notification &&
    !message.workflowScript &&
    message.text.trim().length > 0;
  if (targetRunId !== null) {
    const forRun = projection.messages.findLast(
      (message) => message.runId === targetRunId && isUserPrompt(message),
    );
    if (forRun) return compactText(forRun.text);
  }
  const latest = projection.messages.findLast(isUserPrompt);
  return latest ? compactText(latest.text) : null;
}

export function selectDeckChangedFiles(input: {
  readonly activityEdits: ReadonlyArray<DeckFileChangeItem>;
  readonly checkpointSummaries: ReadonlyArray<ThreadCheckpointSummary>;
  readonly targetRunId: RunId | null;
  readonly maxFiles?: number;
}): DeckChangedFilesSummary {
  const maxFiles = input.maxFiles ?? 3;
  const checkpoint =
    (input.targetRunId !== null
      ? input.checkpointSummaries.findLast(
          (summary) => summary.runId === input.targetRunId && summary.files.length > 0,
        )
      : undefined) ??
    input.checkpointSummaries.findLast((summary) => summary.files.length > 0) ??
    null;

  const byPath = new Map<string, DeckChangedFile>();

  if (checkpoint) {
    for (const file of checkpoint.files) {
      const key = normalizePathKey(file.path);
      byPath.set(key, {
        path: file.path,
        fileName: baseFileName(file.path),
        additions: file.additions,
        deletions: file.deletions,
        hasDiffCounts: true,
        active: false,
        kind: file.kind,
      });
    }
  }

  let activeFileName: string | null = null;
  for (const edit of input.activityEdits) {
    const active = edit.status === "running";
    const entries = edit.changes?.length
      ? edit.changes.map((change) => ({
          path: change.path,
          kind: change.operation,
          additions: undefined as number | undefined,
          deletions: undefined as number | undefined,
        }))
      : [
          {
            path: edit.fileName,
            kind: "modified",
            additions: edit.additions,
            deletions: edit.deletions,
          },
        ];

    for (const entry of entries) {
      const key = normalizePathKey(entry.path);
      const existing = byPath.get(key);
      const hasCounts =
        entry.additions !== undefined ||
        entry.deletions !== undefined ||
        existing?.hasDiffCounts === true;
      const merged: DeckChangedFile = {
        path: existing?.path ?? entry.path,
        fileName: baseFileName(existing?.path ?? entry.path),
        additions: entry.additions ?? existing?.additions ?? 0,
        deletions: entry.deletions ?? existing?.deletions ?? 0,
        hasDiffCounts: hasCounts,
        active: active || existing?.active === true,
        kind: existing?.kind ?? entry.kind,
      };
      byPath.set(key, merged);
      if (active) activeFileName = merged.fileName;
    }
  }

  const ordered = [...byPath.values()].toSorted((left, right) => {
    if (left.active === right.active) return 0;
    return left.active ? -1 : 1;
  });

  const extraFromCheckpoint =
    checkpoint?.filesTotal && checkpoint.filesTotal.count > checkpoint.files.length
      ? checkpoint.filesTotal.count - checkpoint.files.length
      : 0;
  const totalCount = ordered.length + extraFromCheckpoint;
  const files = ordered.slice(0, maxFiles);
  return {
    files,
    totalCount,
    remainingCount: Math.max(0, totalCount - files.length),
    activeFileName,
  };
}

function deriveCommandTone(
  status: string,
  exitCode: number | undefined,
  outputIndicatesFailure?: boolean,
): DeckCommandTone {
  if (status === "running" || status === "pending") return "running";
  if (status === "cancelled" || status === "interrupted") return "stopped";
  if (status === "failed" || outputIndicatesFailure === true) return "error";
  if (exitCode !== undefined && exitCode !== 0) return "error";
  if (status === "completed") return "ok";
  return "idle";
}

function terminalTone(session: KnownTerminalSession): DeckCommandTone {
  if (session.state.hasRunningSubprocess) return "running";
  if (session.state.status === "error") return "error";
  if (session.state.status === "running") return "ok";
  if (session.state.summary?.exitCode !== null && session.state.summary?.exitCode !== undefined) {
    return session.state.summary.exitCode === 0 ? "ok" : "error";
  }
  return "idle";
}

function latestTerminalSession(
  sessions: ReadonlyArray<KnownTerminalSession>,
  runningOnly: boolean,
): KnownTerminalSession | null {
  let best: KnownTerminalSession | null = null;
  for (const session of sessions) {
    if (runningOnly && !session.state.hasRunningSubprocess) continue;
    if (!best || (session.state.updatedAt ?? "").localeCompare(best.state.updatedAt ?? "") >= 0) {
      best = session;
    }
  }
  return best;
}

export function selectDeckCommandSource(input: {
  readonly activityCommands: ReadonlyArray<DeckCommandItem>;
  readonly projection: Pick<ThreadStructure, "thread" | "visibleTurnItems"> | null;
  readonly terminalSessions: ReadonlyArray<KnownTerminalSession> | null;
}): DeckCommandSource | null {
  const runningCommand = input.activityCommands.findLast(
    (item) => item.status === "running" || item.status === "pending",
  );
  if (runningCommand) {
    return { kind: "command", item: runningCommand, tone: "running" };
  }

  const sessions = input.terminalSessions ?? [];
  const runningTerminal = latestTerminalSession(sessions, true);
  if (runningTerminal) {
    return { kind: "terminal", session: runningTerminal, tone: "running" };
  }

  const latestRunCommand = input.activityCommands.at(-1);
  if (latestRunCommand) {
    return {
      kind: "command",
      item: latestRunCommand,
      tone: deriveCommandTone(
        latestRunCommand.status,
        latestRunCommand.exitCode,
        latestRunCommand.outputIndicatesFailure,
      ),
    };
  }

  if (input.projection) {
    const threadId = input.projection.thread.id;
    let fallbackCommand: DeckCommandItem | null = null;
    for (let index = input.projection.visibleTurnItems.length - 1; index >= 0; index -= 1) {
      const entry = input.projection.visibleTurnItems[index]!;
      if (
        entry.visibility !== "local" ||
        entry.sourceThreadId !== threadId ||
        entry.item.threadId !== threadId ||
        entry.item.type !== "command_execution" ||
        entry.item.toolNonExecutionKind
      ) {
        continue;
      }
      fallbackCommand = entry.item;
      break;
    }
    if (fallbackCommand) {
      return {
        kind: "command",
        item: fallbackCommand,
        tone: deriveCommandTone(
          fallbackCommand.status,
          fallbackCommand.exitCode,
          fallbackCommand.outputIndicatesFailure,
        ),
      };
    }
  }

  const fallbackTerminal = latestTerminalSession(sessions, false);
  if (fallbackTerminal) {
    return {
      kind: "terminal",
      session: fallbackTerminal,
      tone: terminalTone(fallbackTerminal),
    };
  }

  return null;
}

export function formatTerminalTail(
  rawText: string,
  options?: {
    readonly maxLines?: number;
    readonly maxChars?: number;
    readonly normalize?: boolean;
  },
): string {
  if (rawText.length === 0) return "";
  const maxLines = options?.maxLines ?? 14;
  const maxChars = options?.maxChars ?? 6_000;
  let bounded = rawText.length > maxChars ? rawText.slice(-maxChars) : rawText;
  if (rawText.length > maxChars) {
    const firstNewline = bounded.indexOf("\n");
    if (firstNewline >= 0 && firstNewline < bounded.length - 1) {
      bounded = bounded.slice(firstNewline + 1);
    }
  }
  const normalized = options?.normalize
    ? appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, bounded).text
    : bounded;
  const lines = normalized.replace(/\r\n/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1]!.trim().length === 0) {
    lines.pop();
  }
  if (lines.length === 0) return "";
  return lines.slice(-maxLines).join("\n");
}

export function summarizeDraftExtras(draft: DeckDraftExtrasInput): DeckDraftExtrasSummary {
  const attachmentCount =
    draft.images.length + draft.files.length + draft.persistedAttachments.length;
  const terminalContextCount = draft.terminalContexts.length;
  const annotationCount = draft.previewAnnotations.length;
  const reviewCommentCount = draft.reviewComments.length;
  const referenceCount = draft.threadContexts.length + draft.environmentContexts.length;
  const hasReplyTo = draft.replyTo !== null;
  return {
    attachmentCount,
    terminalContextCount,
    annotationCount,
    reviewCommentCount,
    referenceCount,
    hasReplyTo,
    totalExtras:
      attachmentCount +
      terminalContextCount +
      annotationCount +
      reviewCommentCount +
      referenceCount +
      (hasReplyTo ? 1 : 0),
  };
}

export function resolveDeckActivityState(input: {
  readonly connected: boolean;
  readonly thread: Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "latestRun"
  >;
  readonly activeFileName: string | null;
  readonly commandSource: DeckCommandSource | null;
}): DeckActivityState {
  if (!input.connected) return { kind: "offline" };
  if (input.thread.hasPendingApprovals) return { kind: "approval" };
  if (input.thread.hasPendingUserInput) return { kind: "question" };
  if (input.activeFileName) return { kind: "editing", fileName: input.activeFileName };
  if (input.commandSource?.tone === "running") {
    const command =
      input.commandSource.kind === "command"
        ? compactText(input.commandSource.item.input)
        : input.commandSource.session.state.summary?.label ||
          input.commandSource.session.target.terminalId;
    return { kind: "running_command", command };
  }
  const status = input.thread.latestRun?.status;
  if (status === "running" || status === "starting") return { kind: "working" };
  if (status === "preparing") return { kind: "preparing" };
  if (status === "queued") return { kind: "queued" };
  if (status === "failed") return { kind: "failed" };
  if (status === "interrupted" || status === "cancelled") return { kind: "stopped" };
  if (status === "completed") return { kind: "done" };
  return { kind: "idle" };
}
