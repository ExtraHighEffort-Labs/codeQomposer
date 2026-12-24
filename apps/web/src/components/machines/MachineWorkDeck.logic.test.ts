import { describe, expect, it } from "vite-plus/test";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { KnownTerminalSession } from "@t3tools/client-runtime/state/terminal";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  CheckpointRef,
  EnvironmentId,
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";

import {
  type DeckCommandItem,
  type DeckFileChangeItem,
  formatTerminalTail,
  selectDeckChangedFiles,
  selectDeckCommandSource,
  selectDeckRequest,
  summarizeDraftExtras,
} from "./MachineWorkDeck.logic";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-1");
const RUN_1 = RunId.make("run-1");
const RUN_2 = RunId.make("run-2");
const UPDATED_AT = "2026-12-18T18:00:00.000Z" as unknown as DeckCommandItem["updatedAt"];

function fileEdit(
  overrides: Partial<DeckFileChangeItem> & Pick<DeckFileChangeItem, "fileName">,
): DeckFileChangeItem {
  return {
    id: TurnItemId.make(`edit-${overrides.fileName}`),
    threadId: THREAD_ID,
    runId: RUN_1,
    nodeId: NodeId.make("node-1"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: UPDATED_AT,
    type: "file_change",
    ...overrides,
  };
}

function commandItem(
  overrides: Partial<DeckCommandItem> & Pick<DeckCommandItem, "id" | "input">,
): DeckCommandItem {
  return {
    threadId: THREAD_ID,
    runId: RUN_1,
    nodeId: NodeId.make("node-1"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: UPDATED_AT,
    type: "command_execution",
    ...overrides,
  };
}

function terminalSession(input: {
  id: string;
  updatedAt: string;
  hasRunningSubprocess: boolean;
}): KnownTerminalSession {
  return {
    target: { environmentId: ENV_ID, threadId: THREAD_ID, terminalId: input.id },
    state: {
      summary: {
        threadId: THREAD_ID,
        terminalId: input.id,
        cwd: "/repo",
        worktreePath: null,
        status: "running",
        pid: 123,
        exitCode: null,
        exitSignal: null,
        hasRunningSubprocess: input.hasRunningSubprocess,
        label: input.id,
        updatedAt: input.updatedAt,
      },
      pid: 123,
      supportsConditionalWrites: false,
      output: {
        generation: 0,
        chunks: [],
        retainedBytes: 0,
        resetVersion: 0,
        nextOffset: 0,
        sequenceState: 0,
        textStartOffset: 0,
      },
      grid: null,
      status: "running",
      error: null,
      hasRunningSubprocess: input.hasRunningSubprocess,
      updatedAt: input.updatedAt,
      version: 1,
      lifecycleVersion: 1,
      attachGeneration: 0,
      sessionGeneration: null,
      lastSequence: null,
    },
  };
}

describe("MachineWorkDeck.logic", () => {
  it("merges active file edits with checkpoint diff counts and preserves remaining total", () => {
    const checkpoints: ThreadCheckpointSummary[] = [
      {
        runId: RUN_1,
        checkpointTurnCount: 1,
        checkpointRef: CheckpointRef.make("refs/t3/cp-1"),
        status: "ready",
        files: [
          { path: "src/booking/FerryCard.tsx", kind: "modified", additions: 18, deletions: 4 },
          { path: "src/data/ferries.ts", kind: "modified", additions: 6, deletions: 1 },
        ],
        filesTotal: { count: 4, additions: 33, deletions: 5 },
        assistantMessageId: null,
        completedAt: "2026-12-18T18:00:00.000Z",
      },
    ];
    const result = selectDeckChangedFiles({
      targetRunId: RUN_1,
      checkpointSummaries: checkpoints,
      activityEdits: [
        fileEdit({ fileName: "./src/booking/FerryCard.tsx", status: "running" }),
        fileEdit({ fileName: "src/booking/booking.css", additions: 9, deletions: 0 }),
      ],
      maxFiles: 3,
    });

    expect(result.activeFileName).toBe("FerryCard.tsx");
    expect(result.totalCount).toBe(5);
    expect(result.remainingCount).toBe(2);
    expect(result.files).toEqual([
      expect.objectContaining({
        fileName: "FerryCard.tsx",
        additions: 18,
        deletions: 4,
        hasDiffCounts: true,
        active: true,
      }),
      expect.objectContaining({
        fileName: "ferries.ts",
        additions: 6,
        deletions: 1,
        active: false,
      }),
      expect.objectContaining({
        fileName: "booking.css",
        additions: 9,
        deletions: 0,
        hasDiffCounts: true,
        active: false,
      }),
    ]);
  });

  it("ignores notification and workflow script messages when selecting the latest user request", () => {
    const messages = [
      {
        id: MessageId.make("m1"),
        threadId: THREAD_ID,
        runId: RUN_1,
        nodeId: null,
        role: "user",
        createdBy: "user",
        text: "Show the last ferry\n  on the booking page.",
        attachments: [],
        streaming: false,
        createdAt: UPDATED_AT,
        updatedAt: UPDATED_AT,
      },
      {
        id: MessageId.make("m2"),
        threadId: THREAD_ID,
        runId: RUN_2,
        nodeId: null,
        role: "user",
        createdBy: "user",
        workflowScript: true,
        text: "internal script body",
        attachments: [],
        streaming: false,
        createdAt: UPDATED_AT,
        updatedAt: UPDATED_AT,
      },
      {
        id: MessageId.make("m3"),
        threadId: THREAD_ID,
        runId: RUN_2,
        nodeId: null,
        role: "user",
        createdBy: "user",
        notification: { kind: "info", title: "Notice" },
        text: "notification body",
        attachments: [],
        streaming: false,
        createdAt: UPDATED_AT,
        updatedAt: UPDATED_AT,
      },
    ] as unknown as ThreadStructure["messages"];

    expect(selectDeckRequest({ messages }, RUN_2, undefined)).toBe(
      "Show the last ferry on the booking page.",
    );
  });

  it("prefers running command, then running terminal subprocess, then local command fallback", () => {
    const doneCmd = commandItem({
      id: TurnItemId.make("cmd-1"),
      input: "pnpm test",
      status: "completed",
      exitCode: 0,
    });
    const runningCmd = commandItem({
      id: TurnItemId.make("cmd-2"),
      input: "pnpm dev",
      status: "running",
    });
    const idleTerm = terminalSession({
      id: "term-1",
      updatedAt: "2026-12-18T18:01:00.000Z",
      hasRunningSubprocess: false,
    });
    const liveTerm = terminalSession({
      id: "term-2",
      updatedAt: "2026-12-18T18:02:00.000Z",
      hasRunningSubprocess: true,
    });

    expect(
      selectDeckCommandSource({
        activityCommands: [doneCmd, runningCmd],
        projection: null,
        terminalSessions: [liveTerm],
      }),
    ).toEqual({ kind: "command", item: runningCmd, tone: "running" });

    expect(
      selectDeckCommandSource({
        activityCommands: [doneCmd],
        projection: null,
        terminalSessions: [idleTerm, liveTerm],
      }),
    ).toEqual({ kind: "terminal", session: liveTerm, tone: "running" });

    const foreignOrNonExecProjection = {
      thread: { id: THREAD_ID } as unknown as ThreadStructure["thread"],
      visibleTurnItems: [
        {
          visibility: "local",
          sourceThreadId: THREAD_ID,
          item: doneCmd,
        },
        {
          visibility: "local",
          sourceThreadId: THREAD_ID,
          item: commandItem({
            id: TurnItemId.make("cmd-skip"),
            input: "internal",
            toolNonExecutionKind: "meta",
          }),
        },
        {
          visibility: "hidden",
          sourceThreadId: THREAD_ID,
          item: commandItem({ id: TurnItemId.make("cmd-hidden"), input: "hidden" }),
        },
      ],
    } as unknown as Pick<ThreadStructure, "thread" | "visibleTurnItems">;

    expect(
      selectDeckCommandSource({
        activityCommands: [],
        projection: foreignOrNonExecProjection,
        terminalSessions: [idleTerm],
      }),
    ).toEqual({ kind: "command", item: doneCmd, tone: "ok" });
  });

  it("keeps the bounded tail lines and trims trailing blank output", () => {
    const raw = Array.from({ length: 10 }, (_, index) => `line-${index + 1}`).join("\n") + "\n\n";
    expect(formatTerminalTail(raw, { maxLines: 3 })).toBe("line-8\nline-9\nline-10");
  });

  it("counts preserved draft attachments and context records separately from prompt text", () => {
    expect(
      summarizeDraftExtras({
        images: [{ id: "img-1" }],
        files: [{ id: "file-1" }],
        persistedAttachments: [{ id: "persisted-1" }],
        terminalContexts: [{ id: "term-ctx" }],
        previewAnnotations: [{ id: "ann-1" }],
        reviewComments: [],
        threadContexts: [{ contextId: "t-1" }],
        environmentContexts: [{ contextId: "e-1" }],
        replyTo: { contextId: "r-1" },
      }),
    ).toEqual({
      attachmentCount: 3,
      terminalContextCount: 1,
      annotationCount: 1,
      reviewCommentCount: 0,
      referenceCount: 2,
      hasReplyTo: true,
      totalExtras: 8,
    });
  });
});
