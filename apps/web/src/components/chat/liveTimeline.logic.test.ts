import { MessageId, RuntimeRequestId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import { liveActivity, liveClock } from "./liveTimeline.logic";

function runWithTools() {
  const { base, runId, threadId, time, visibleTurnItems } = makeStreamingTimelineFixture();
  const tools: OrchestrationV2TurnItem[] = [
    {
      ...base("intro", runId, 6),
      type: "assistant_message",
      messageId: MessageId.make("intro"),
      text: "Checking the changes.",
      streaming: false,
    },
    { ...base("first", runId, 7), type: "file_change", fileName: "view.ts", additions: 4 },
    { ...base("repeat", runId, 8), type: "file_change", fileName: "view.ts", deletions: 2 },
    {
      ...base("example", runId, 9),
      type: "command_execution",
      input: "echo pnpm test",
      exitCode: 0,
    },
    {
      ...base("lint", runId, 10),
      type: "command_execution",
      input: 'pwsh.exe -Command "vp lint"',
      exitCode: 0,
    },
    { ...base("unknown", runId, 11), type: "command_execution", input: "npm run typecheck" },
    {
      ...base("failed", runId, 12),
      type: "command_execution",
      input: "/bin/bash -lc 'pnpm test'",
      exitCode: 1,
    },
    { ...base("file", runId, 13), type: "file_change", fileName: "view.test.ts" },
    {
      ...base("active", runId, 14),
      type: "command_execution",
      input: "vp test run view",
      status: "running",
      completedAt: null,
    },
  ];
  const rows = (
    expandedWorkGroupIds?: ReadonlySet<string>,
    toolCallVisibility: ToolCallVisibility = "showAll",
  ) =>
    deriveMessagesTimelineRows({
      toolCallVisibility,
      timelineEntries: deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          ...visibleTurnItems.slice(0, 4),
          ...tools.map((item, index) => ({
            item,
            position: index + 4,
            sourceItemId: item.id,
            sourceThreadId: threadId,
            visibility: "local" as const,
          })),
        ],
        optimisticMessages: [],
      }),
      latestRun: { runId, status: "running", startedAt: time(5), completedAt: null },
      isWorking: true,
      activeTurnStartedAt: time(5),
      turnDiffSummaries: [],
      supportsConversationRollback: false,
      ...(expandedWorkGroupIds ? { expandedWorkGroupIds } : {}),
    });
  return { runId, rows, tools, base };
}

describe("live activity", () => {
  it("keeps the opening response before the controls and the original tool group available", () => {
    const { rows, runId } = runWithTools();
    const source = rows();
    const view = liveActivity(source, runId, "activity", false)!;
    expect(view.rows.slice(-3).map((row) => row.kind)).toEqual(["message", "working", "work-live"]);
    expect(view.latest?.id).toBe("active");
    expect(view.rows.at(-1)).toBe(source.at(-1));
    expect(view.files).toBe(2);
    expect(view.checks).toBe(4);
    expect(view.passed).toBe(1);
  });

  it("shows every edit to a file, counts its path once and never duplicates expanded calls", () => {
    const { rows, runId } = runWithTools();
    const live = rows().find((row) => row.kind === "work-live")!;
    const expanded = rows(new Set([live.groupId]));
    const files = liveActivity(expanded, runId, "files", false)!;
    expect(files.files).toBe(2);
    expect([...files.logIds]).toEqual(["live-files:first", "live-files:repeat", "live-files:file"]);
    const checks = liveActivity(expanded, runId, "checks", false)!;
    expect([...checks.logIds]).toEqual([
      "live-checks:lint",
      "live-checks:unknown",
      "live-checks:failed",
      "live-checks:active",
    ]);
    expect(checks.passed).toBe(1);
    expect(checks.checks).toBe(4);
    expect(checks.rows.find((row) => row.id === "live-checks:failed")).toMatchObject({
      groupedEntries: [{ structuredPayload: { exitCode: 1 } }],
    });
  });

  it("keeps requests, messages and earlier turns in view when the activity is folded", () => {
    const { rows, runId, base, tools } = runWithTools();
    tools.push({
      ...base("answer", runId, 15),
      type: "user_input_request",
      questions: [],
      requestId: RuntimeRequestId.make("question"),
      questionAnswer: { requestId: "question", answers: { q: "Yes" }, attachmentsByQuestionId: {} },
    });
    const source = rows();
    const folded = liveActivity(source, runId, "activity", true)!;
    expect(folded.checks).toBe(4);
    expect(folded.logIds.size).toBe(0);
    expect(folded.rows.some((row) => row.id === "answer")).toBe(true);
    expect(folded.rows.filter((row) => row.kind === "message")).toEqual(
      source.filter((row) => row.kind === "message"),
    );
    expect(folded.rows[0]).toBe(source[0]);
    expect(
      liveActivity(
        source.filter((row) => row.kind !== "working"),
        runId,
        "checks",
        false,
      ),
    ).toBeNull();
  });

  it("keeps a failed check reachable behind the thinking disclosure and respects hidden tools", () => {
    const { rows, runId, tools } = runWithTools();
    tools.splice(tools.findIndex((item) => item.id === "failed") + 1);
    const source = rows(undefined, "hideSuccessful");
    expect(source.at(-1)?.kind).toBe("thinking");
    const visible = liveActivity(source, runId, "checks", false)!;
    expect([...visible.logIds]).toEqual(["live-checks:failed"]);
    expect(visible.files).toBe(0);
    expect(visible.passed).toBe(0);
    const hidden = liveActivity(rows(undefined, "hideAll"), runId, "checks", false)!;
    expect(hidden.checks).toBe(0);
    expect(hidden.logIds.size).toBe(0);
  });

  it("keeps the controls with the current command when a later user turn appears", () => {
    const { rows, runId, base, tools } = runWithTools();
    const { historyRunId } = makeStreamingTimelineFixture();
    tools.push({
      ...base("later", historyRunId, 15),
      type: "user_message",
      inputIntent: "queued_turn",
      text: "Next question",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("later"),
    });
    const view = liveActivity(rows(), runId, "activity", false)!;
    expect(view.checks).toBe(4);
    expect(view.rows.findIndex((row) => row.kind === "working")).toBeLessThan(
      view.rows.findIndex((row) => row.kind === "work-live"),
    );
    expect(view.rows.at(-1)).toMatchObject({ kind: "message", message: { text: "Next question" } });
  });
});

it("formats run and per-entry time from the same origin, tolerating clock skew", () => {
  const start = "2026-10-19T10:00:00Z";
  const ms = Date.parse(start);
  expect(liveClock(start, ms - 300)).toBe("0:00");
  expect(liveClock(start, ms + 78_900)).toBe("1:18");
  expect(liveClock(start, ms + 3_673_000)).toBe("1:01:13");
  expect(liveClock("unknown", ms)).toBeNull();
});
