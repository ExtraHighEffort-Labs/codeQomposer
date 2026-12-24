// oxlint-disable effecttsgo/node-builtin-import -- synchronous fixture reads in unit test.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  plannedTaskPrompt,
  plannedTaskReferencePrompt,
  plannedTaskRestorePrompt,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { classifyShellCommand, measureDiscovery } from "./DiscoveryMeter.ts";

const fixtures = NodePath.resolve(import.meta.dirname, "../../testkit/fixtures");
const recorded = (path: string) =>
  NodeFS.readFileSync(NodePath.join(fixtures, path), "utf8").split("\n");

// The line format the product's native provider event log writes (EventNdjsonLogger).
const nativeLine = (protocol: string, event: unknown) =>
  `[2026-12-05T00:00:00.000Z] NTIVE: ${JSON.stringify({
    provider: protocol === "codex.app-server" ? "codex" : "claudeAgent",
    protocol,
    kind: "protocol",
    providerSessionId: "session",
    event,
  })}`;
// What the logger writes in place of a record over its size limit: the payload's identifying
// fields survive, its arrays and other content do not.
const summarisedLine = (protocol: string, payload: Record<string, unknown>) =>
  nativeLine(protocol, {
    truncated: true,
    direction: "incoming",
    stage: "decoded",
    payload: { truncated: true, ...payload },
  });
// A line that cannot be decoded at all.
const unreadableLine = `[2026-12-05T00:00:00.000Z] NTIVE: {"provider":"codex","event":{"dir`;

const taskText = plannedTaskPrompt({
  revision: 2,
  plan: "I inspected src/notes.js.\n\n### Task: filter\nFilter notes.",
  taskId: "filter",
  instructions: "Add filterNotes.",
});

const claude = (direction: "incoming" | "outgoing", payload: unknown) =>
  nativeLine("claude-agent-sdk.query", { direction, stage: "decoded", payload });
// The session's working directory: the workspace root.
const init = (cwd = "/repo") => claude("incoming", { type: "system", subtype: "init", cwd });
const offer = (text: string) =>
  claude("outgoing", {
    type: "prompt.offer",
    message: { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null },
  });
const usage = (input: number, read: number, write: number) => ({
  input_tokens: input,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  output_tokens: 1,
});
const assistant = (id: string, counts: unknown, blocks: unknown[], parent: string | null = null) =>
  claude("incoming", {
    type: "assistant",
    parent_tool_use_id: parent,
    message: { id, model: "claude-sonnet-5-5", role: "assistant", content: blocks, usage: counts },
  });
const use = (id: string, name: string, input: Record<string, unknown> = {}) => ({
  type: "tool_use",
  id,
  name,
  input,
});
// An edit tool call, by default on a file inside the workspace.
const edit = (id: string, name = "Edit", path = "/repo/src/a.ts") =>
  use(id, name, { file_path: path });
const say = (text: string) => ({ type: "text", text });
// The SDK's user message carrying a tool's result, as recorded in tool_call_denied_write.
const toolResult = (id: string, isError = false, content = "ok", parent: string | null = null) =>
  claude("incoming", {
    type: "user",
    parent_tool_use_id: parent,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content }],
    },
  });
const declined = (id: string) => toolResult(id, true, "User declined tool execution.");
const result = (counts: unknown, deniedIds: ReadonlyArray<string> = []) =>
  claude("incoming", {
    type: "result",
    subtype: "success",
    usage: counts,
    permission_denials: deniedIds.map((id) => ({ tool_use_id: id })),
  });

const codex = (direction: "incoming" | "outgoing", payload: unknown) =>
  nativeLine("codex.app-server", { direction, stage: "decoded", payload });
const turnStart = (text: string, turnId: string, id = 7, cwd: string | null = "/repo") => [
  codex("outgoing", {
    id,
    method: "turn/start",
    params: { threadId: "t", ...(cwd === null ? {} : { cwd }), input: [{ type: "text", text }] },
  }),
  codex("incoming", { method: "turn/started", params: { threadId: "t", turn: { id: turnId } } }),
];
const item = (turnId: string, value: Record<string, unknown>) =>
  codex("incoming", { method: "item/started", params: { threadId: "t", turnId, item: value } });
const done = (turnId: string, value: Record<string, unknown>) =>
  codex("incoming", { method: "item/completed", params: { threadId: "t", turnId, item: value } });
// A file change of one file, by default inside the workspace.
const change = (id: string, status: string, path = "/repo/src/a.ts") => ({
  type: "fileChange",
  id,
  status,
  changes: [{ path, kind: { type: "update", move_path: null }, diff: "" }],
});
const usageUpdate = (turnId: string, tokenUsage: unknown) =>
  codex("incoming", {
    method: "thread/tokenUsage/updated",
    params: { threadId: "t", turnId, tokenUsage },
  });
const tokens = (turnId: string, last: number, total: number, cached: number) =>
  usageUpdate(turnId, {
    last: { inputTokens: last, cachedInputTokens: 0 },
    total: { inputTokens: total, cachedInputTokens: cached },
  });
const summarisedTokens = (turnId: string) =>
  summarisedLine("codex.app-server", {
    method: "thread/tokenUsage/updated",
    params: { truncated: true, threadId: "t", turnId },
  });
const approval = (requestId: number, turnId: string, itemId: string, kind = "fileChange") =>
  codex("incoming", {
    id: requestId,
    method: `item/${kind}/requestApproval`,
    params: { threadId: "t", turnId, itemId },
  });
const decision = (requestId: number, value: string) =>
  codex("outgoing", { id: requestId, result: { decision: value } });
const completed = (turnId: string) =>
  codex("incoming", {
    method: "turn/completed",
    params: { threadId: "t", turn: { id: turnId, status: "completed" } },
  });

// CONTROL (complete stream). Per response, input + cache read + cache write:
// m1 3+0+1000=1003, m2 2+1000+50=1052, m3 2+1050+40=1092, m4 2+1090+30=1122, m5 2+1120+20=1142.
// They add up to the result's 11+4260+1140=5411. The Edit in m4 succeeds. The failed git diff
// still counts: discovery counts calls whatever their outcome.
const claudeTurn = [
  init(),
  offer(taskText),
  assistant("m1", usage(3, 0, 1000), [use("a", "Read", { file_path: "/repo/src/notes.js" })]),
  assistant("m1", usage(3, 0, 1000), [use("b", "Grep", { pattern: "listNotes" })]),
  toolResult("a"),
  toolResult("b"),
  assistant("m2", usage(2, 1000, 50), [
    use("c", "Bash", { command: "ls src && cat package.json" }),
  ]),
  toolResult("c"),
  assistant("m3", usage(2, 1050, 40), [use("d", "Bash", { command: "git diff --stat" })]),
  toolResult("d", true, "Exit code 128"),
  assistant("m4", usage(2, 1090, 30), [edit("e", "Edit", "/repo/src/notes.js")]),
  toolResult("e"),
  assistant("m5", usage(2, 1120, 20), [use("f", "Read", { file_path: "/repo/src/notes.js" })]),
  toolResult("f"),
  result(usage(11, 4260, 1140)),
];

describe("measureDiscovery: Claude", () => {
  it("CONTROL: counts discovery and input up to the response that makes the first edit", () => {
    const report = measureDiscovery(claudeTurn);
    expect(report.provider).toBe("claude");
    expect(report.turns).toHaveLength(1);
    expect(report.turns[0]).toMatchObject({
      plannedTask: { taskId: "filter", revision: 2, form: "full" },
      deliveredTextChars: taskText.length,
      completed: true,
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [],
      discoveryBeforeFirstEdit: { read: 1, search: 1, list: 0, shellRead: 2, total: 4 },
      unclassifiedShellBeforeFirstEdit: 0,
      // m1..m4: 1003 + 1052 + 1092 + 1122
      inputBeforeFirstEdit: { total: 4269, uncached: 9, cacheRead: 3140, cacheWrite: 1120 },
      totalInput: { total: 5411, uncached: 11, cacheRead: 4260, cacheWrite: 1140 },
      shareOfInputBeforeFirstEdit: 4269 / 5411,
      flags: [],
      missingReasons: [],
    });
    expect(report.turns[0]!.outsideWorkspaceEdits).toEqual([]);
  });

  it("keeps a restore steer inside the task's turn and splits the next task", () => {
    const next = plannedTaskReferencePrompt({
      revision: 2,
      taskId: "tags",
      instructions: "Count tags.",
      deliveredWithTaskId: "filter",
    });
    const restore = plannedTaskRestorePrompt({ revision: 2, taskId: "tags", fullPrompt: taskText });
    const report = measureDiscovery([
      ...claudeTurn,
      offer(next),
      assistant("n1", usage(1, 10, 0), [use("g", "Glob", { pattern: "src/*" })]),
      toolResult("g"),
      offer(restore),
      assistant("n2", usage(1, 11, 0), [use("h", "Write", { file_path: "src/tags.js" })]),
      toolResult("h"),
      result(usage(2, 21, 0)),
    ]);
    expect(report.turns).toHaveLength(2);
    expect(report.turns[1]).toMatchObject({
      plannedTask: { taskId: "tags", revision: 2, form: "reference" },
      deliveredTextChars: next.length,
      discoveryBeforeFirstEdit: { list: 1, total: 1 },
      inputBeforeFirstEdit: { total: 23 },
      totalInput: { total: 23 },
    });
    expect(report.turns[1]!.flags).toContain("plan_restore_sent");
  });

  it("leaves a provider-initiated wake after the result out of the task's turn", () => {
    const turn = measureDiscovery([
      ...claudeTurn,
      assistant("w1", usage(1, 0, 0), [use("z", "Read")]),
      result(usage(1, 0, 0)),
    ]).turns[0]!;
    expect(turn.totalInput).toMatchObject({ total: 5411 });
    expect(turn.flags).toContain("later_activity_ignored");
    expect(turn.missingReasons).toEqual([]);
  });

  it("reports MISSING, never zero, without a first edit", () => {
    const report = measureDiscovery([
      init(),
      offer("Look around."),
      assistant("m1", usage(1, 0, 10), [use("a", "Read")]),
      result(usage(1, 0, 10)),
    ]);
    expect(report.turns[0]).toMatchObject({
      plannedTask: null,
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [],
      discoveryBeforeFirstEdit: "MISSING",
      unclassifiedShellBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      totalInput: { total: 11 },
      missingReasons: ["no_first_edit"],
    });
  });

  it("denied only: a denied Write is no first edit, and the attempt is listed", () => {
    // m1 3+0+100=103, m2 1+100+3=104; result 4+100+103=207.
    const turn = measureDiscovery([
      init(),
      offer("Write it."),
      assistant("m1", usage(3, 0, 100), [edit("a", "Write", "a.txt")]),
      declined("a"),
      assistant("m2", usage(1, 100, 3), [say("write permission denied")]),
      result(usage(4, 100, 103), ["a"]),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "denied" }],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 207 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["no_first_edit"],
    });
  });

  it("denied, more reads, then a successful edit: the window runs to the successful edit", () => {
    // m1 3+0+100=103 (Write, denied), m2 1+100+10=111 (Read), m3 1+110+20=131 (Grep),
    // m4 1+130+30=161 (Edit, succeeds), m5 1+160+5=166. Result 7+500+165=672 = the five.
    const turn = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(3, 0, 100), [edit("a", "Write", "a.txt")]),
      declined("a"),
      assistant("m2", usage(1, 100, 10), [use("b", "Read", { file_path: "a.txt" })]),
      toolResult("b"),
      assistant("m3", usage(1, 110, 20), [use("c", "Grep", { pattern: "a" })]),
      toolResult("c"),
      assistant("m4", usage(1, 130, 30), [edit("d", "Edit", "a.txt")]),
      toolResult("d"),
      assistant("m5", usage(1, 160, 5), [say("Edited.")]),
      result(usage(7, 500, 165), ["a"]),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "denied" }],
      discoveryBeforeFirstEdit: { read: 1, search: 1, list: 0, shellRead: 0, total: 2 },
      // m1..m4: 103 + 111 + 131 + 161
      inputBeforeFirstEdit: { total: 506, uncached: 6, cacheRead: 340, cacheWrite: 160 },
      totalInput: { total: 672, uncached: 7, cacheRead: 500, cacheWrite: 165 },
      shareOfInputBeforeFirstEdit: 506 / 672,
      missingReasons: [],
    });
  });

  it("a failed edit is listed and does not end the window", () => {
    const turn = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [edit("a")]),
      toolResult("a", true, "<tool_use_error>String to replace not found</tool_use_error>"),
      assistant("m2", usage(1, 0, 0), [use("b", "Read")]),
      toolResult("b"),
      assistant("m3", usage(1, 0, 0), [edit("c")]),
      toolResult("c"),
      assistant("m4", usage(1, 0, 0), [say("Done.")]),
      result(usage(4, 0, 0)),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "Edit", outcome: "failed" }],
      discoveryBeforeFirstEdit: { read: 1, total: 1 },
      inputBeforeFirstEdit: { total: 3 },
      totalInput: { total: 4 },
      shareOfInputBeforeFirstEdit: 3 / 4,
      missingReasons: [],
    });
  });

  it("an edit without a recorded result leaves the window MISSING", () => {
    const later = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 10), [edit("a")]),
      assistant("m2", usage(1, 10, 1), [use("b", "Read")]),
      toolResult("b"),
      assistant("m3", usage(1, 11, 1), [edit("c")]),
      toolResult("c"),
      result(usage(3, 21, 12)),
    ]).turns[0]!;
    expect(later).toMatchObject({
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "Edit", outcome: "unknown" }],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 36 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    });

    const only = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 10), [edit("a")]),
      result(usage(1, 0, 10)),
    ]).turns[0]!;
    expect(only).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [{ tool: "Edit", outcome: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit", "no_first_edit"],
    });
  });

  it("a shell heredoc edit counts only when its result confirms success", () => {
    const heredoc = "cat > src/a.ts <<'EOF'\nok\nEOF";
    const failed = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [use("a", "Bash", { command: heredoc })]),
      toolResult("a", true, "Exit code 1"),
      result(usage(1, 0, 0)),
    ]).turns[0]!;
    expect(failed).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [{ tool: "shell heredoc write", outcome: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit", "no_first_edit"],
    });

    const succeeded = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [use("a", "Bash", { command: heredoc })]),
      toolResult("a"),
      result(usage(1, 0, 0)),
    ]).turns[0]!;
    expect(succeeded).toMatchObject({
      firstEdit: { tool: "shell heredoc write" },
      inputBeforeFirstEdit: { total: 1 },
      missingReasons: [],
    });
  });

  it("a shell write before the first edit leaves the window MISSING and is listed", () => {
    const turn = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [use("a", "Bash", { command: "echo x > notes.tmp" })]),
      toolResult("a"),
      assistant("m2", usage(1, 0, 0), [edit("b", "Write")]),
      toolResult("b"),
      result(usage(2, 0, 0)),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "Write" },
      shellWritesBeforeFirstEdit: [{ command: "echo x > notes.tmp", outcome: "succeeded" }],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 2 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["shell_write_before_first_edit"],
    });

    // A denied shell write never ran, so it does not make the window ambiguous.
    const denied = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [use("a", "Bash", { command: "echo x > notes.tmp" })]),
      declined("a"),
      assistant("m2", usage(1, 0, 0), [edit("b", "Write")]),
      toolResult("b"),
      assistant("m3", usage(1, 0, 0), [say("Done.")]),
      result(usage(3, 0, 0), ["a"]),
    ]).turns[0]!;
    expect(denied).toMatchObject({
      firstEdit: { tool: "Write" },
      shellWritesBeforeFirstEdit: [{ command: "echo x > notes.tmp", outcome: "denied" }],
      inputBeforeFirstEdit: { total: 2 },
      totalInput: { total: 3 },
      shareOfInputBeforeFirstEdit: 2 / 3,
      missingReasons: [],
    });

    // A failed or unconfirmed shell write blocks too (the accepted rule).
    const write = (tail: ReadonlyArray<string>) =>
      measureDiscovery([
        init(),
        offer("Edit it."),
        assistant("m1", usage(1, 0, 0), [use("a", "Bash", { command: "echo x > notes.tmp" })]),
        ...tail,
        assistant("m2", usage(1, 0, 0), [edit("b", "Write")]),
        toolResult("b"),
        result(usage(2, 0, 0)),
      ]).turns[0]!;
    for (const [tail, outcome] of [
      [[toolResult("a", true, "Exit code 1")], "failed"],
      [[], "unknown"],
    ] as const) {
      expect(write(tail)).toMatchObject({
        firstEdit: { tool: "Write" },
        shellWritesBeforeFirstEdit: [{ command: "echo x > notes.tmp", outcome }],
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["shell_write_before_first_edit"],
      });
    }
  });

  it("reports MISSING when a response's usage is incomplete or does not reconcile", () => {
    const partial = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", { input_tokens: 1, output_tokens: 1 }, [edit("a")]),
      toolResult("a"),
      result(usage(1, 0, 0)),
    ]).turns[0]!;
    expect(partial.inputBeforeFirstEdit).toBe("MISSING");
    expect(partial.shareOfInputBeforeFirstEdit).toBe("MISSING");
    expect(partial.missingReasons).toContain("response_usage_missing");

    const unequal = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 5, 0), [edit("a")]),
      toolResult("a"),
      result(usage(1, 500, 0)),
    ]).turns[0]!;
    expect(unequal.totalInput).toMatchObject({ total: 501 });
    expect(unequal.inputBeforeFirstEdit).toBe("MISSING");
    expect(unequal.shareOfInputBeforeFirstEdit).toBe("MISSING");
    expect(unequal.missingReasons).toContain("responses_do_not_reconcile_with_turn_total");

    const unfinished = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 5, 0), [edit("a")]),
      toolResult("a"),
    ]).turns[0]!;
    expect(unfinished.totalInput).toBe("MISSING");
    expect(unfinished.inputBeforeFirstEdit).toBe("MISSING");
    expect(unfinished.missingReasons).toContain("turn_not_completed");

    // One message id with two different usages.
    const inconsistent = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [use("a", "Read")]),
      assistant("m1", usage(2, 0, 0), [edit("b")]),
      toolResult("a"),
      toolResult("b"),
      result(usage(2, 0, 0)),
    ]).turns[0]!;
    expect(inconsistent).toMatchObject({
      firstEdit: { tool: "Edit" },
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 2 },
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(inconsistent.missingReasons).toContain("inconsistent_response_usage");
  });

  it("a response without usage before the edit makes that window MISSING; the result total stands", () => {
    // The result's usage is the provider's own total for the whole turn, on the same fields.
    const turn = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", { output_tokens: 1 }, [use("a", "Read")]),
      toolResult("a"),
      assistant("m2", usage(1, 10, 0), [edit("b")]),
      toolResult("b"),
      result(usage(2, 20, 0)),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: { read: 1, total: 1 },
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 22 },
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(turn.missingReasons).toContain("response_usage_missing");

    // After the edit, a readable response without usage leaves the window's input standing; the
    // share is MISSING because the responses cannot be reconciled with the result.
    const after = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 10, 0), [edit("a")]),
      toolResult("a"),
      assistant("m2", { output_tokens: 1 }, [say("Done.")]),
      result(usage(2, 20, 0)),
    ]).turns[0]!;
    expect(after).toMatchObject({
      firstEdit: { tool: "Edit" },
      inputBeforeFirstEdit: { total: 11 },
      totalInput: { total: 22 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["response_usage_missing", "responses_not_reconciled"],
    });
  });

  it("treats a summarised record that could hide a tool call or an outcome as unknown", () => {
    const summarised = summarisedLine("claude-agent-sdk.query", {
      type: "assistant",
      message: { truncated: true, id: "big" },
    });
    const turn = measureDiscovery([
      init(),
      offer("Edit it."),
      summarised,
      assistant("m1", usage(1, 5, 0), [edit("a")]),
      toolResult("a"),
      result(usage(1, 5, 0)),
    ]).turns[0]!;
    expect(turn.discoveryBeforeFirstEdit).toBe("MISSING");
    expect(turn.inputBeforeFirstEdit).toBe("MISSING");
    expect(turn.missingReasons).toContain("unreadable_record_before_first_edit");

    // A summarised tool_result loses the edit's outcome.
    const lostOutcome = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [edit("a")]),
      summarisedLine("claude-agent-sdk.query", { type: "user", message: { truncated: true } }),
      assistant("m2", usage(1, 0, 0), [edit("b")]),
      toolResult("b"),
      result(usage(2, 0, 0)),
    ]).turns[0]!;
    expect(lostOutcome).toMatchObject({
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "Edit", outcome: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    });
  });

  it("truncation after the edit: both values stand, the share does not", () => {
    // A summarised response after the edit cannot be checked against the result, so the
    // numerator and denominator are not shown to share one basis.
    const afterEdit = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 5, 0), [edit("a")]),
      toolResult("a"),
      summarisedLine("claude-agent-sdk.query", {
        type: "assistant",
        message: { truncated: true, id: "big" },
      }),
      result(usage(2, 50, 0)),
    ]).turns[0]!;
    expect(afterEdit).toMatchObject({
      firstEdit: { tool: "Edit" },
      inputBeforeFirstEdit: { total: 6 },
      totalInput: { total: 52 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["responses_not_reconciled"],
    });
  });

  it("M7: a summarised result leaves the turn not completed; discovery stays exact, the input values MISSING", () => {
    for (const summary of [
      { type: "result", subtype: "success" },
      { type: "result", subtype: "error_during_execution", is_error: true },
    ]) {
      const turn = measureDiscovery([
        init(),
        offer("Edit it."),
        assistant("m1", usage(1, 5, 0), [use("r", "Read")]),
        toolResult("r"),
        assistant("m2", usage(1, 5, 0), [edit("a")]),
        toolResult("a"),
        summarisedLine("claude-agent-sdk.query", summary),
      ]).turns[0]!;
      expect(turn).toMatchObject({
        completed: false,
        firstEdit: { tool: "Edit" },
        discoveryBeforeFirstEdit: { read: 1, total: 1 },
        inputBeforeFirstEdit: "MISSING",
        totalInput: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["result_unreadable", "turn_not_completed"],
      });
    }
  });

  it("M1: an edit wholly outside the workspace is listed and does not end the window", () => {
    // m1 3+0+100=103 (Write, succeeds), m2 1+100+10=111 (Read), m3 1+110+20=131 (Grep),
    // m4 1+130+30=161 (Edit of /repo/src/a.ts), m5 1+160+5=166. Result 7+500+165=672.
    const turn = (path: string) =>
      measureDiscovery([
        init(),
        offer("Edit it."),
        assistant("m1", usage(3, 0, 100), [edit("a", "Write", path)]),
        toolResult("a"),
        assistant("m2", usage(1, 100, 10), [use("b", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("b"),
        assistant("m3", usage(1, 110, 20), [use("c", "Grep", { pattern: "a" })]),
        toolResult("c"),
        assistant("m4", usage(1, 130, 30), [edit("d")]),
        toolResult("d"),
        assistant("m5", usage(1, 160, 5), [say("Edited.")]),
        result(usage(7, 500, 165)),
      ]).turns[0]!;
    // A scratch file, a home file, a sibling directory sharing the prefix, and .. out of it.
    for (const path of [
      "/tmp/scratch/notes.md",
      "/home/user/.claude/projects/-repo/memory/notes.md",
      "/repo-other/a.ts",
      "/repo/src/../../etc/a.ts",
    ]) {
      expect(turn(path)).toMatchObject({
        firstEdit: { tool: "Edit" },
        attemptedEditsBeforeFirstEdit: [],
        outsideWorkspaceEdits: [{ tool: "Write", paths: [path], outcome: "succeeded" }],
        discoveryBeforeFirstEdit: { read: 1, search: 1, total: 2 },
        inputBeforeFirstEdit: { total: 506 },
        totalInput: { total: 672 },
        shareOfInputBeforeFirstEdit: 506 / 672,
        missingReasons: [],
      });
    }
    // Inside, by a relative path or with dot segments: the Write is the first edit, 103 of 672.
    for (const path of ["notes.md", "/repo/./src/../notes.md"]) {
      expect(turn(path)).toMatchObject({
        firstEdit: { tool: "Write" },
        outsideWorkspaceEdits: [],
        discoveryBeforeFirstEdit: { total: 0 },
        inputBeforeFirstEdit: { total: 103 },
        shareOfInputBeforeFirstEdit: 103 / 672,
        missingReasons: [],
      });
    }
  });

  it("M1: Windows paths compare case-insensitively after normalising separators", () => {
    const turn = (path: string) =>
      measureDiscovery([
        init("C:\\Dev\\Proj"),
        offer("Edit it."),
        assistant("m1", usage(1, 0, 0), [edit("a", "Write", path)]),
        toolResult("a"),
        assistant("m2", usage(1, 0, 0), [edit("b", "Edit", "C:\\Dev\\Proj\\src\\b.ts")]),
        toolResult("b"),
        result(usage(2, 0, 0)),
      ]).turns[0]!;
    expect(turn("c:/dev/proj/src/./a.ts")).toMatchObject({
      firstEdit: { tool: "Write" },
      inputBeforeFirstEdit: { total: 1 },
      shareOfInputBeforeFirstEdit: 1 / 2,
      missingReasons: [],
    });
    expect(turn("C:\\Dev\\Proj2\\a.ts")).toMatchObject({
      firstEdit: { tool: "Edit" },
      outsideWorkspaceEdits: [{ tool: "Write", paths: ["C:\\Dev\\Proj2\\a.ts"] }],
      inputBeforeFirstEdit: { total: 2 },
      missingReasons: [],
    });
    // A POSIX-style path under a drive-letter workspace cannot be placed offline.
    expect(turn("/c/Dev/Proj/a.ts")).toMatchObject({
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "succeeded", target: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_target_unknown"],
    });
  });

  it("M1: an unknown workspace or edit target leaves the window MISSING", () => {
    const turn = (first: ReadonlyArray<string>, input: Record<string, unknown>) =>
      measureDiscovery([
        ...first,
        offer("Edit it."),
        assistant("m1", usage(1, 0, 0), [use("a", "Write", input)]),
        toolResult("a"),
        assistant("m2", usage(1, 0, 0), [edit("b")]),
        toolResult("b"),
        result(usage(2, 0, 0)),
      ]).turns[0]!;
    // No system init, so no workspace. (R6 C8: the log begins at the session's start, query.open;
    // a log whose first record is the prompt may begin inside a run.)
    const open = claude("outgoing", { type: "query.open", options: {} });
    expect(turn([open], { file_path: "/repo/a.ts" })).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [
        { tool: "Write", outcome: "succeeded", target: "unknown" },
        { tool: "Edit", outcome: "succeeded", target: "unknown" },
      ],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 2 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["no_first_edit", "workspace_unknown"],
    });
    for (const input of [{}, { file_path: "~/notes.md" }]) {
      expect(turn([init()], input)).toMatchObject({
        firstEdit: { tool: "Edit" },
        attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "succeeded", target: "unknown" }],
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["edit_target_unknown"],
      });
    }
    // R6 C12: an edit tool's path is literal, so $HOME/notes.md names a folder $HOME in the
    // workspace (no shell expands it): the Write is the first edit, 1 of 2.
    expect(turn([init()], { file_path: "$HOME/notes.md" })).toMatchObject({
      firstEdit: { tool: "Write" },
      attemptedEditsBeforeFirstEdit: [],
      inputBeforeFirstEdit: { total: 1 },
      shareOfInputBeforeFirstEdit: 1 / 2,
      missingReasons: [],
    });
  });

  it("M2: a shell edit counts only as one command or an && chain run in the foreground", () => {
    const turn = (input: Record<string, unknown>, content = "ok") =>
      measureDiscovery([
        init(),
        offer("Edit it."),
        assistant("m1", usage(1, 0, 0), [use("a", "Bash", input)]),
        toolResult("a", false, content),
        assistant("m2", usage(1, 0, 0), [use("b", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("b"),
        assistant("m3", usage(1, 0, 0), [edit("c")]),
        toolResult("c"),
        result(usage(3, 0, 0)),
      ]).turns[0]!;
    const unknown = {
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "shell heredoc write", outcome: "unknown" }],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 3 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    };
    // The write failed, but the echo on the next line exits 0.
    expect(
      turn(
        { command: "cat > src/new/a.ts <<'EOF'\nexport const a = 1;\nEOF\necho \"Created\"" },
        "/bin/bash: line 1: src/new/a.ts: No such file or directory\nCreated",
      ),
    ).toMatchObject(unknown);
    for (const command of [
      "cat > src/a.ts <<'EOF' || true\nok\nEOF",
      "cat > src/a.ts <<'EOF'; ls\nok\nEOF",
      "cat > src/a.ts <<'EOF' &\nok\nEOF",
    ]) {
      expect(turn({ command })).toMatchObject(unknown);
    }
    // In the background its result only reports the launch.
    expect(
      turn(
        { command: "cat > src/a.ts <<'EOF'\nok\nEOF", run_in_background: true },
        "Command running in background with ID: bk1.",
      ),
    ).toMatchObject(unknown);
    // CONTROL: an && chain, and a heredoc body whose lines hold separators (data, not commands).
    for (const command of [
      "cd src && cat > a.ts <<'EOF'\nok\nEOF",
      "cat > src/a.ts <<'EOF'\na; b | c & d\nEOF",
    ]) {
      expect(turn({ command })).toMatchObject({
        firstEdit: { tool: "shell heredoc write" },
        discoveryBeforeFirstEdit: { total: 0 },
        inputBeforeFirstEdit: { total: 1 },
        totalInput: { total: 3 },
        shareOfInputBeforeFirstEdit: 1 / 3,
        missingReasons: [],
      });
    }
  });

  it("M3: an unclassified shell command before the first edit leaves the window MISSING", () => {
    const turn = (command: string, answer = toolResult("a"), denied: string[] = []) =>
      measureDiscovery([
        init(),
        offer("Edit it."),
        assistant("m1", usage(1, 0, 0), [use("a", "Bash", { command })]),
        answer,
        assistant("m2", usage(1, 0, 0), [use("b", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("b"),
        assistant("m3", usage(1, 0, 0), [edit("c")]),
        toolResult("c"),
        result(usage(3, 0, 0), denied),
      ]).turns[0]!;
    for (const command of [
      "perl -pi -e 's/oldName/newName/g' src/a.ts",
      "node -e \"require('fs').writeFileSync('src/a.ts','export {}')\"",
      "python3 - <<'EOF'\nfrom pathlib import Path\nPath('src/a.ts').write_text('x')\nEOF",
      "patch -p1 <<'EOF'\n--- a/src/a.ts\n+++ b/src/a.ts\nEOF",
      "npx prettier --write src",
      "node --test",
    ]) {
      expect(turn(command)).toMatchObject({
        firstEdit: { tool: "Edit" },
        discoveryBeforeFirstEdit: "MISSING",
        // Still counted, and other tools still listed.
        unclassifiedShellBeforeFirstEdit: 1,
        otherToolsBeforeFirstEdit: {},
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 3 },
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["unclassified_shell_before_first_edit"],
      });
    }
    // xargs and find -exec take the class of the command they run; sort -uo writes in place.
    for (const command of [
      "grep -rl 'oldName' src | xargs sed -i 's/oldName/newName/g'",
      "find src -name '*.ts' -exec sed -i 's/oldName/newName/g' {} +",
      "sort -uo src/words.txt src/words.txt",
    ]) {
      expect(turn(command)).toMatchObject({
        shellWritesBeforeFirstEdit: [{ command }],
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        missingReasons: ["shell_write_before_first_edit"],
      });
    }
    // A denied command never ran: the window stays exact, 3 of 3.
    expect(turn("node --test", declined("a"), ["a"])).toMatchObject({
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: { read: 1, total: 1 },
      unclassifiedShellBeforeFirstEdit: 1,
      inputBeforeFirstEdit: { total: 3 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
  });

  it("M4: subagent activity before the first edit leaves the window MISSING", () => {
    // The subagent edits src/a.ts; then the main agent reads and edits src/b.ts. Main responses
    // m1, m2, m3 add up to the result.
    const turn = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [use("t1", "Agent", { prompt: "Rename oldName" })]),
      assistant("s1", usage(1, 0, 0), [edit("se")], "t1"),
      toolResult("se", false, "The file /repo/src/a.ts has been updated successfully.", "t1"),
      toolResult("t1"),
      assistant("m2", usage(1, 0, 0), [use("r1", "Read", { file_path: "/repo/src/a.ts" })]),
      toolResult("r1"),
      assistant("m3", usage(1, 0, 0), [edit("e1", "Edit", "/repo/src/b.ts")]),
      toolResult("e1"),
      result(usage(3, 0, 0)),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 3 },
      shareOfInputBeforeFirstEdit: "MISSING",
      flags: ["subagent_activity"],
      missingReasons: ["subagent_activity_before_first_edit"],
    });

    // A Task call alone: the delegated agent's records may not be in the log.
    const task = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [use("t1", "Task", { prompt: "Look around" })]),
      toolResult("t1"),
      assistant("m2", usage(1, 0, 0), [edit("e1")]),
      toolResult("e1"),
      result(usage(2, 0, 0)),
    ]).turns[0]!;
    expect(task.inputBeforeFirstEdit).toBe("MISSING");
    expect(task.missingReasons).toEqual(["subagent_activity_before_first_edit"]);

    // CONTROL: a subagent after the first edit does not touch the window, 1 of 2.
    const after = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [edit("e1")]),
      toolResult("e1"),
      assistant("m2", usage(1, 0, 0), [use("t1", "Task", { prompt: "Review" })]),
      toolResult("t1"),
      result(usage(2, 0, 0)),
    ]).turns[0]!;
    expect(after).toMatchObject({
      firstEdit: { tool: "Edit" },
      inputBeforeFirstEdit: { total: 1 },
      shareOfInputBeforeFirstEdit: 1 / 2,
      flags: ["subagent_activity"],
      missingReasons: [],
    });
  });

  it("M8: a declined call is denied from its tool_result when the result line is missing", () => {
    const turn = measureDiscovery([
      init(),
      offer("Write it."),
      assistant("m1", usage(1, 0, 0), [edit("a", "Write")]),
      declined("a"),
    ]).turns[0]!;
    expect(turn.attemptedEditsBeforeFirstEdit).toEqual([{ tool: "Write", outcome: "denied" }]);

    // tool_result_meta marks a call that did not execute.
    const meta = measureDiscovery([
      init(),
      offer("Write it."),
      assistant("m1", usage(1, 0, 0), [edit("a", "Write")]),
      claude("incoming", {
        type: "user",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "a", is_error: true, content: "No." }],
        },
        tool_result_meta: [{ id: "a", non_execution_kind: "permission-rule" }],
      }),
    ]).turns[0]!;
    expect(meta.attemptedEditsBeforeFirstEdit).toEqual([{ tool: "Write", outcome: "denied" }]);
  });

  // One tool call, a Read of src/a.ts and the Edit, one response each: the result is 3.
  const callReadEdit = (name: string, input: Record<string, unknown>, answer = "ok") =>
    measureDiscovery([
      init(),
      offer("Rename oldName to newName."),
      assistant("m1", usage(1, 0, 0), [use("a", name, input)]),
      toolResult("a", false, answer),
      assistant("m2", usage(1, 0, 0), [use("b", "Read", { file_path: "/repo/src/a.ts" })]),
      toolResult("b"),
      assistant("m3", usage(1, 0, 0), [edit("c")]),
      toolResult("c"),
      result(usage(3, 0, 0)),
    ]).turns[0]!;
  const windowMissing = {
    firstEdit: { tool: "Edit" },
    discoveryBeforeFirstEdit: "MISSING",
    inputBeforeFirstEdit: "MISSING",
    totalInput: { total: 3 },
    shareOfInputBeforeFirstEdit: "MISSING",
  };

  it("R3-2: a shell wrapper whose quote closes early does not hide a later write", () => {
    // bash runs the wrapped cat, then sed -i: a shell write before the first edit.
    for (const command of [
      "bash -c 'cat src/a.ts' && sed -i 's/oldName/newName/g' 'src/b.ts'",
      'bash -c "cat package.json" && sed -i "s/1.0.0/1.0.1/" "package.json"',
      "bash -lc 'ls src' ; rm -rf 'dist'",
      // CONTROL: the same command without the wrapper.
      "cat src/a.ts && sed -i 's/oldName/newName/g' 'src/b.ts'",
    ]) {
      expect(callReadEdit("Bash", { command })).toMatchObject({
        ...windowMissing,
        shellWritesBeforeFirstEdit: [{ command }],
        missingReasons: ["shell_write_before_first_edit"],
      });
    }
    // A wrapper followed by more is not unwrapped: the wrapper itself is unclassified.
    expect(
      callReadEdit("Bash", { command: "bash -c 'cat src/a.ts' && cat 'src/b.ts'" }),
    ).toMatchObject({
      ...windowMissing,
      unclassifiedShellBeforeFirstEdit: 1,
      missingReasons: ["unclassified_shell_before_first_edit"],
    });
    // CONTROL: a wrapper whose one quoted word is the whole script is unwrapped: 3 of 3.
    expect(
      callReadEdit("Bash", { command: "bash -lc 'cat src/a.ts && cat src/b.ts'" }),
    ).toMatchObject({
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: { read: 1, shellRead: 1, total: 2 },
      inputBeforeFirstEdit: { total: 3 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
  });

  it("R3-2: a Monitor command runs in a background shell, like Bash with run_in_background", () => {
    // As recorded in claude_background_monitor_wake: the result only reports the launch.
    const started = "Monitor started (task b1x, expires in 30s unless the source ends first).";
    const monitor = (command: string) =>
      callReadEdit("Monitor", { description: "Watch", command, timeout_ms: 30000 }, started);
    const sed = "sed -i 's/oldName/newName/g' src/b.ts && echo RENAMED";
    expect(monitor(sed)).toMatchObject({
      ...windowMissing,
      shellWritesBeforeFirstEdit: [{ command: sed, outcome: "unknown" }],
      missingReasons: ["shell_write_before_first_edit"],
    });
    expect(monitor("npm run build -- --watch")).toMatchObject({
      ...windowMissing,
      unclassifiedShellBeforeFirstEdit: 1,
      missingReasons: ["unclassified_shell_before_first_edit"],
    });
    // A heredoc edit in the background: its outcome is unknown.
    expect(monitor("cat > src/a.ts <<'EOF'\nok\nEOF")).toMatchObject({
      ...windowMissing,
      attemptedEditsBeforeFirstEdit: [{ tool: "shell heredoc write", outcome: "unknown" }],
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    });
    // CONTROL: a read-only watch is a shell read, and the window stays exact: 3 of 3.
    expect(monitor("tail -f logs/build.log")).toMatchObject({
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: { read: 1, shellRead: 1, total: 2 },
      otherToolsBeforeFirstEdit: {},
      inputBeforeFirstEdit: { total: 3 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
  });

  it("R3-2, R4 S3: the product's delegation tools are tools the meter does not model", () => {
    // The agent they start or wait on runs in its own thread, whose records are in another log.
    // R4: any MCP tool that is not allowlisted as read-only is unknown, and still listed.
    for (const [name, input] of [
      ["mcp__t3-code__t3_thread_launch", { title: "Fix", message: "Rewrite src/a.ts." }],
      ["mcp__t3-code__delegate_task", { task: "Rewrite src/a.ts." }],
      ["mcp__t3-code__t3_thread_send", { threadId: "child", message: "Also src/b.ts." }],
      ["mcp__t3-code__t3_thread_wait", { threadId: "child" }],
      ["mcp__t3-code__create_threads", { threads: [{ title: "Fix", message: "Fix a.ts." }] }],
      ["mcp__t3-code__run_scheduled_task_now", { taskId: "nightly" }],
    ] as const) {
      expect(callReadEdit(name, input)).toMatchObject({
        ...windowMissing,
        unclassifiedShellBeforeFirstEdit: "MISSING",
        otherToolsBeforeFirstEdit: { [name]: 1 },
        flags: [],
        missingReasons: ["unknown_tool_before_first_edit"],
      });
    }
    // R6 C11: reading a thread is no longer allowlisted (the product marks t3_thread_read
    // Readonly false: reading a child's final result marks it delivered), so it is unknown too.
    expect(callReadEdit("mcp__t3-code__t3_thread_read", { threadId: "child" })).toMatchObject({
      ...windowMissing,
      otherToolsBeforeFirstEdit: { "mcp__t3-code__t3_thread_read": 1 },
      flags: [],
      missingReasons: ["unknown_tool_before_first_edit"],
    });
    // CONTROL: a tool the meter models starts no agent: 3 of 3.
    expect(callReadEdit("TodoWrite", { todos: [] })).toMatchObject({
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: { read: 1, total: 1 },
      otherToolsBeforeFirstEdit: { TodoWrite: 1 },
      inputBeforeFirstEdit: { total: 3 },
      shareOfInputBeforeFirstEdit: 1,
      flags: [],
      missingReasons: [],
    });
  });

  it("R3-3, R4 S3: every action of the queue and pending-request tools is unknown", () => {
    // R4: the round-3 action lists are gone. Any action, read-only ones included, is a tool the
    // meter does not model, so the window is MISSING; denied, it never ran.
    for (const [name, input] of [
      ["mcp__t3-code__t3_thread_send_attachments", { threadId: "child", attachmentIds: ["a1"] }],
      [
        "mcp__t3-code__t3_queue",
        { action: "promote_to_steer", threadId: "child", queuedRunId: "q", targetRunId: "r" },
      ],
      [
        "mcp__t3-code__t3_pending_request",
        { action: "respond", threadId: "child", requestId: "q1", answers: { scope: "a.ts" } },
      ],
      ["mcp__t3-code__t3_queue", { threadId: "child" }],
      ["mcp__t3-code__t3_pending_request", {}],
      ["mcp__t3-code__t3_queue", { action: "list", threadId: "child" }],
      ["mcp__t3-code__t3_pending_request", { action: "read", threadId: "child" }],
    ] as const) {
      expect(callReadEdit(name, input)).toMatchObject({
        ...windowMissing,
        otherToolsBeforeFirstEdit: { [name]: 1 },
        flags: [],
        missingReasons: ["unknown_tool_before_first_edit"],
      });
    }
  });

  // R4 S1: a turn after a possible wake is not measured at all.
  const boundaryUnknown = {
    completed: false,
    firstEdit: null,
    attemptedEditsBeforeFirstEdit: [],
    outsideWorkspaceEdits: [],
    discoveryBeforeFirstEdit: "MISSING",
    unclassifiedShellBeforeFirstEdit: "MISSING",
    shellWritesBeforeFirstEdit: [],
    otherToolsBeforeFirstEdit: "MISSING",
    inputBeforeFirstEdit: "MISSING",
    totalInput: "MISSING",
    shareOfInputBeforeFirstEdit: "MISSING",
    missingReasons: ["turn_boundary_unknown"],
  };

  it("R3-3, R4 S1/S2: after a possible wake or a subagent, later turns are not measured exactly", () => {
    // Turn 0 calls a tool (m1: 1). Then the next tasks: n1 read, n2 edit, n3 (2 of 3); p1 edit,
    // p2 (1 of 2).
    const later = (call: ReadonlyArray<string>, wake: ReadonlyArray<string> = []) =>
      measureDiscovery([
        init(),
        offer("Delegate the b.ts rewrite."),
        ...call,
        result(usage(1, 0, 0)),
        ...wake,
        offer("Meanwhile, fix src/a.ts."),
        assistant("n1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("r"),
        assistant("n2", usage(1, 0, 0), [edit("e")]),
        toolResult("e"),
        assistant("n3", usage(1, 0, 0), [say("Fixed.")]),
        result(usage(3, 0, 0)),
        offer("Then src/c.ts."),
        assistant("p1", usage(1, 0, 0), [edit("f", "Edit", "/repo/src/c.ts")]),
        toolResult("f"),
        assistant("p2", usage(1, 0, 0), [say("Fixed.")]),
        result(usage(2, 0, 0)),
      ]).turns;
    const call = (name: string, input: Record<string, unknown>) => [
      assistant("m1", usage(1, 0, 0), [use("d", name, input)]),
      toolResult("d", false, '{"status":"running"}'),
    ];
    // R4 S1: any MCP call may wake the provider, read-only ones included, so every later turn's
    // boundary is unknown: nothing in it is measured.
    const woken = [
      later(call("mcp__t3-code__delegate_task", { task: "Rewrite src/b.ts." })),
      later(
        call("mcp__t3-code__t3_queue", {
          action: "promote_to_steer",
          threadId: "child",
          queuedRunId: "q",
          targetRunId: "r",
        }),
      ),
      later(call("mcp__t3-code__t3_thread_read", { threadId: "child" })),
      // A call in a wake after turn 0's result: the wake is not counted, its call is.
      later(call("Read", { file_path: "/repo/src/b.ts" }), [
        init(),
        assistant("w1", usage(1, 0, 0), [
          use("w", "mcp__t3-code__t3_thread_launch", { title: "Fix", message: "Fix b.ts." }),
        ]),
        result(usage(1, 0, 0)),
      ]),
    ];
    for (const turns of woken) {
      expect(turns).toHaveLength(3);
      for (const index of [1, 2]) expect(turns[index]).toMatchObject(boundaryUnknown);
    }
    // R4 S2: a foreground Agent call can outlive its call (claude_subagent_resume_after_restart:
    // its result returns before the subagent's records, and the agent is resumed in the next
    // turn), so every later window is MISSING; the result totals stand.
    const agent = later(call("Agent", { description: "Rewrite", prompt: "Rewrite src/b.ts." }));
    for (const [index, total] of [
      [1, 3],
      [2, 2],
    ] as const) {
      expect(agent[index]).toMatchObject({
        completed: true,
        firstEdit: { tool: "Edit" },
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total },
        shareOfInputBeforeFirstEdit: "MISSING",
        flags: ["subagent_activity"],
        missingReasons: ["subagent_activity_before_first_edit"],
      });
    }
    // CONTROL: a foreground Read in turn 0 wakes and delegates nothing: 2 of 3, then 1 of 2.
    const read = later(call("Read", { file_path: "/repo/src/b.ts" }));
    expect(read[1]).toMatchObject({
      discoveryBeforeFirstEdit: { read: 1, total: 1 },
      inputBeforeFirstEdit: { total: 2 },
      shareOfInputBeforeFirstEdit: 2 / 3,
      flags: [],
      missingReasons: [],
    });
    expect(read[2]).toMatchObject({ shareOfInputBeforeFirstEdit: 1 / 2, missingReasons: [] });
  });

  // A background grep (s1: 11) and its launch report. A steer can be answered in a run of its own
  // after the first, interrupted one, as recorded in message_steering: an error result without
  // usage, then the steer's run.
  const backgroundGrep = [
    assistant("s1", usage(1, 0, 10), [
      use("g", "Bash", { command: "grep -rln oldName src", run_in_background: true }),
    ]),
    claude("incoming", {
      type: "system",
      subtype: "task_started",
      task_id: "b1",
      tool_use_id: "g",
    }),
    toolResult("g", false, "Command running in background with ID: b1."),
  ];
  const interrupted = [
    offer("Actually, only report the file names."),
    claude("incoming", {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      usage: usage(0, 0, 0),
      permission_denials: [],
    }),
    init(),
  ];
  // The background task's wake: no prompt, and its own run reads and edits.
  const wake = [
    claude("incoming", { type: "system", subtype: "task_notification", task_id: "b1" }),
    init(),
    assistant("w1", usage(1, 0, 100), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
    toolResult("r"),
    assistant("w2", usage(1, 100, 10), [edit("e")]),
    toolResult("e"),
    result(usage(2, 100, 110)),
  ];

  it("R3-3: a steered turn ends at its last result, so a later background wake is not counted", () => {
    const task = (steer: ReadonlyArray<string>, own: ReadonlyArray<string>, total: number) => [
      init(),
      offer("Find where oldName is used in src."),
      ...steer,
      ...backgroundGrep,
      ...own,
      result(usage(total, 0, 0)),
    ];
    // No edit in the task turn (s1 + s2 = 22): as unsteered, with the wake left out.
    const text = [assistant("s2", usage(1, 10, 0), [say("The search is running.")])];
    const noEdit = {
      completed: true,
      firstEdit: null,
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 22 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["no_first_edit"],
    };
    expect(measureDiscovery([...task([], text, 22), ...wake]).turns[0]).toMatchObject({
      ...noEdit,
      flags: ["later_activity_ignored"],
    });
    expect(measureDiscovery([...task(interrupted, text, 22), ...wake]).turns[0]).toMatchObject({
      ...noEdit,
      flags: ["later_activity_ignored", "steered"],
    });

    // The task turn's own edit (s2: 11), then s3 (11), then a wake: 22 of 33, as unsteered.
    const own = [
      assistant("s2", usage(1, 10, 0), [edit("t")]),
      toolResult("t"),
      assistant("s3", usage(1, 10, 0), [say("Renamed it.")]),
    ];
    for (const steer of [[], interrupted]) {
      expect(measureDiscovery([...task(steer, own, 33), ...wake]).turns[0]).toMatchObject({
        completed: true,
        firstEdit: { tool: "Edit" },
        discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
        inputBeforeFirstEdit: { total: 22 },
        totalInput: { total: 33 },
        shareOfInputBeforeFirstEdit: 22 / 33,
        missingReasons: [],
      });
    }
  });

  it("R3-3: a run after a result that may be the steer's or a wake leaves the turn's end unknown", () => {
    // The steer is answered in the first run (one result for both prompts). The run after the
    // result may be the background task's wake, or a Monitor's or ScheduleWakeup's (which come
    // without a task_notification): which it is cannot be told.
    const folded = (start: ReadonlyArray<string>, after: ReadonlyArray<string>) =>
      measureDiscovery([
        init(),
        offer("Find where oldName is used in src."),
        ...start,
        offer("Actually, only report the file names."),
        assistant("s2", usage(1, 10, 0), [say("The search is running.")]),
        result(usage(2, 10, 10)),
        ...after,
      ]).turns[0]!;
    const unknownEnd = {
      completed: false,
      firstEdit: null,
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      flags: ["later_activity_ignored", "steered"],
      missingReasons: ["no_first_edit", "turn_end_unknown", "turn_not_completed"],
    };
    expect(folded(backgroundGrep, wake)).toMatchObject(unknownEnd);
    const monitor = use("m", "Monitor", {
      description: "Watch",
      command: "tail -f logs/build.log",
    });
    const watch = [assistant("s1", usage(1, 0, 10), [monitor]), toolResult("m")];
    expect(folded(watch, wake.slice(1))).toMatchObject(unknownEnd);
    // R4 S3: ScheduleWakeup is also a tool the meter does not model.
    const schedule = use("m", "ScheduleWakeup", { delaySeconds: 60, prompt: "Check the build." });
    const scheduled = [assistant("s1", usage(1, 0, 10), [schedule]), toolResult("m")];
    expect(folded(scheduled, wake.slice(1))).toMatchObject({
      ...unknownEnd,
      otherToolsBeforeFirstEdit: { ScheduleWakeup: 1 },
      missingReasons: [
        "no_first_edit",
        "turn_end_unknown",
        "turn_not_completed",
        "unknown_tool_before_first_edit",
      ],
    });
  });

  it("R3-3: a summarised record in a steer's or restore's run after the result leaves it not completed", () => {
    // The first run (m1 1 + m2 2 + m3 3 = 6) ends with a success result. The steer's or
    // restore's own run starts with a record over the log's size limit, or one that cannot be
    // read, and has no result: the log ends, or the query restarts for the next task.
    const firstRun = [
      assistant("m1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
      toolResult("r"),
      assistant("m2", usage(2, 0, 0), [edit("e")]),
      toolResult("e"),
      assistant("m3", usage(3, 0, 0), [say("Done.")]),
    ];
    const restore = plannedTaskRestorePrompt({
      revision: 2,
      taskId: "filter",
      fullPrompt: taskText,
    });
    const notCompleted = {
      completed: false,
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: { read: 1, total: 1 },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["turn_not_completed"],
    };
    for (const record of [
      summarisedLine("claude-agent-sdk.query", {
        type: "assistant",
        message: { truncated: true, id: "m4" },
      }),
      unreadableLine,
      // CONTROL: the same run, readable.
      assistant("m4", usage(4, 0, 0), [edit("w", "Write", "/repo/docs/a.md")]),
    ]) {
      // R6 C9: a line that cannot be read may itself be a user-side record (a steer or a plan
      // restore), so the turn it falls in is not measured at all.
      const expected = record === unreadableLine ? boundaryUnknown : notCompleted;
      const restored = measureDiscovery([
        init(),
        offer("Edit it."),
        ...firstRun,
        result(usage(6, 0, 0)),
        offer(restore),
        record,
        claude("outgoing", { type: "query.open", options: {} }),
        offer("Next task."),
      ]).turns[0]!;
      expect(restored).toMatchObject({ ...expected, flags: ["plan_restore_sent"] });
      const steered = measureDiscovery([
        init(),
        offer("Edit it."),
        ...firstRun.slice(0, 4),
        offer("Also update the docs."),
        ...firstRun.slice(4),
        result(usage(6, 0, 0)),
        record,
      ]).turns[0]!;
      expect(steered).toMatchObject({ ...expected, flags: ["steered"] });
    }
  });
});

describe("measureDiscovery: Codex", () => {
  const pwsh = `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command "Get-Content -Raw src\\\\notes.js; rg --files src"`;
  // CONTROL (complete stream). Per response, the growth of the thread total, equal to last:
  // 100, 150 (250-100), 200 (450-250), 210 (660-450). Cached growth: 0, 90, 140, 190. The
  // fileChange is the third response's and succeeds. (R4 S4: the same total again mid-turn is no
  // longer a repeat. R6 C11: c3 is a web search, read-only, no longer t3_thread_read.)
  const lines = [
    ...turnStart(taskText, "u1"),
    item("u1", { type: "commandExecution", id: "c1", command: "/bin/bash -lc 'rg -n list src'" }),
    tokens("u1", 100, 100, 0),
    item("u1", { type: "commandExecution", id: "c2", command: pwsh }),
    item("u1", { type: "webSearch", id: "c3", query: "listNotes" }),
    tokens("u1", 150, 250, 90),
    item("u1", change("c4", "inProgress")),
    done("u1", change("c4", "completed")),
    tokens("u1", 200, 450, 230),
    item("u1", { type: "agentMessage", id: "c5" }),
    tokens("u1", 210, 660, 420),
    completed("u1"),
  ];

  it("CONTROL: uses the usage update that follows a tool call as that response's usage", () => {
    const report = measureDiscovery(lines);
    expect(report.provider).toBe("codex");
    expect(report.turns[0]).toMatchObject({
      plannedTask: { taskId: "filter", revision: 2, form: "full" },
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [],
      outsideWorkspaceEdits: [],
      discoveryBeforeFirstEdit: { shellRead: 2, total: 2 },
      otherToolsBeforeFirstEdit: { webSearch: 1 },
      // 100 + 150 + 200; cached 0 + 90 + 140
      inputBeforeFirstEdit: {
        total: 450,
        uncached: 220,
        cacheRead: 230,
        cacheWrite: "protocol_default",
      },
      totalInput: { total: 660, uncached: 240, cacheRead: 420, cacheWrite: "protocol_default" },
      shareOfInputBeforeFirstEdit: 450 / 660,
      missingReasons: [],
    });
  });

  it("ignores a usage update that arrives after the turn completed, as the ledger does", () => {
    const turn = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      done("u1", change("c1", "completed")),
      tokens("u1", 100, 100, 0),
      completed("u1"),
      tokens("u1", 40, 140, 0),
    ]).turns[0]!;
    expect(turn.totalInput).toMatchObject({ total: 100 });
  });

  it("reports MISSING when the thread total does not grow by the response's own usage", () => {
    const turn = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      tokens("u1", 100, 100, 0),
      done("u1", change("c1", "completed")),
      tokens("u1", 100, 900, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(turn.inputBeforeFirstEdit).toBe("MISSING");
    expect(turn.totalInput).toBe("MISSING");
    expect(turn.missingReasons).toContain("usage_total_mismatch");
  });

  it("reports MISSING when no usage follows the first edit", () => {
    const turn = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      tokens("u1", 100, 100, 0),
      done("u1", change("c1", "completed")),
      completed("u1"),
    ]).turns[0]!;
    expect(turn.inputBeforeFirstEdit).toBe("MISSING");
    expect(turn.totalInput).toBe("MISSING");
    expect(turn.missingReasons).toContain("response_usage_missing");
  });

  it("denied only: a declined file change is no first edit, and the attempt is listed", () => {
    const turn = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", change("c1", "inProgress")),
      approval(0, "u1", "c1"),
      decision(0, "decline"),
      done("u1", change("c1", "declined")),
      tokens("u1", 100, 100, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [{ tool: "fileChange", outcome: "denied" }],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 100 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["no_first_edit"],
    });

    // A declined approval is a denial even when no completion was recorded.
    const unanswered = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", change("c1", "inProgress")),
      approval(0, "u1", "c1"),
      decision(0, "cancel"),
      tokens("u1", 100, 100, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(unanswered.attemptedEditsBeforeFirstEdit).toEqual([
      { tool: "fileChange", outcome: "denied" },
    ]);
    expect(unanswered.missingReasons).toEqual(["no_first_edit"]);
  });

  it("denied, more reads, then a successful edit: the window runs to the successful edit", () => {
    // Responses 100, 120 (220-100), 130 (350-220), 140 (490-350); cached 0, 50, 100, 110.
    const turn = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", change("c1", "inProgress")),
      approval(0, "u1", "c1"),
      decision(0, "decline"),
      done("u1", change("c1", "declined")),
      tokens("u1", 100, 100, 0),
      item("u1", { type: "commandExecution", id: "c2", command: "cat src/a.ts" }),
      done("u1", { type: "commandExecution", id: "c2", status: "completed", exitCode: 0 }),
      tokens("u1", 120, 220, 50),
      item("u1", change("c3", "inProgress")),
      done("u1", change("c3", "completed")),
      tokens("u1", 130, 350, 150),
      item("u1", { type: "agentMessage", id: "c4" }),
      tokens("u1", 140, 490, 260),
      completed("u1"),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [{ tool: "fileChange", outcome: "denied" }],
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 350, uncached: 200, cacheRead: 150 },
      totalInput: { total: 490, uncached: 230, cacheRead: 260 },
      shareOfInputBeforeFirstEdit: 350 / 490,
      missingReasons: [],
    });
  });

  it("a failed file change is listed and does not end the window", () => {
    const turn = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      done("u1", change("c1", "failed")),
      tokens("u1", 100, 100, 0),
      done("u1", change("c2", "completed")),
      tokens("u1", 50, 150, 0),
      item("u1", { type: "agentMessage", id: "c3" }),
      tokens("u1", 50, 200, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [{ tool: "fileChange", outcome: "failed" }],
      inputBeforeFirstEdit: { total: 150 },
      totalInput: { total: 200 },
      shareOfInputBeforeFirstEdit: 150 / 200,
      missingReasons: [],
    });
  });

  it("an edit without a recorded outcome leaves the window MISSING", () => {
    const turn = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", change("c1", "inProgress")),
      tokens("u1", 100, 100, 0),
      done("u1", change("c2", "completed")),
      tokens("u1", 50, 150, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [{ tool: "fileChange", outcome: "unknown" }],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 150 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    });

    // A summarised completion loses the outcome with it.
    const lost = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", change("c1", "inProgress")),
      summarisedLine("codex.app-server", {
        method: "item/completed",
        params: { truncated: true, threadId: "t", turnId: "u1" },
      }),
      tokens("u1", 100, 100, 0),
      done("u1", change("c2", "completed")),
      tokens("u1", 50, 150, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(lost).toMatchObject({
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [{ tool: "fileChange", outcome: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    });
  });

  it("ends discovery at apply_patch run through the shell only when its exit confirms it", () => {
    const command =
      "bash -lc \"apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** End Patch\nEOF\"";
    const confirmed = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", { type: "commandExecution", id: "c1", command }),
      done("u1", { type: "commandExecution", id: "c1", command, status: "completed", exitCode: 0 }),
      tokens("u1", 100, 100, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(confirmed.firstEdit).toEqual({ tool: "apply_patch" });
    expect(confirmed.inputBeforeFirstEdit).toMatchObject({ total: 100 });

    const failed = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", { type: "commandExecution", id: "c1", command }),
      done("u1", { type: "commandExecution", id: "c1", command, status: "failed", exitCode: 1 }),
      tokens("u1", 100, 100, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(failed).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [{ tool: "apply_patch", outcome: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit", "no_first_edit"],
    });
  });

  it("a shell write before the first edit leaves the window MISSING and is listed", () => {
    const write = (tail: ReadonlyArray<string>) =>
      measureDiscovery([
        ...turnStart("Edit it.", "u1"),
        item("u1", { type: "commandExecution", id: "c1", command: "printf x > a.txt" }),
        ...tail,
        tokens("u1", 100, 100, 0),
        done("u1", change("c2", "completed")),
        tokens("u1", 50, 150, 0),
        completed("u1"),
      ]).turns[0]!;
    const shape = (status: string, exitCode: number) => ({
      type: "commandExecution",
      id: "c1",
      command: "printf x > a.txt",
      status,
      exitCode,
    });
    // Succeeded, failed, or with no completion at all (the accepted rule: only a denial is safe).
    for (const [tail, outcome] of [
      [[done("u1", shape("completed", 0))], "succeeded"],
      [[done("u1", shape("failed", 1))], "failed"],
      [[], "unknown"],
    ] as const) {
      expect(write(tail)).toMatchObject({
        firstEdit: { tool: "fileChange" },
        shellWritesBeforeFirstEdit: [{ command: "printf x > a.txt", outcome }],
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 150 },
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["shell_write_before_first_edit"],
      });
    }
  });

  // The frames of a recorded Codex run with a missing response, with the turn's
  // workspace and the file change's path added; the control is the same stream with the missing
  // update present and one more response after the edit.
  const directorRepro = (firstUpdate: unknown, tail: ReadonlyArray<string> = []) => [
    ...turnStart("Test sample accounting", "u1"),
    done("u1", { type: "commandExecution", id: "read", command: "cat a.ts", status: "completed" }),
    usageUpdate("u1", firstUpdate),
    done("u1", change("edit", "completed")),
    usageUpdate("u1", {
      last: { inputTokens: 50, cachedInputTokens: 8 },
      total: { inputTokens: 250, cachedInputTokens: 75 },
    }),
    ...tail,
    completed("u1"),
  ];

  it("Director repro: a missing update makes the next growth unknown, never last.inputTokens", () => {
    const turn = measureDiscovery(directorRepro({ last: {}, total: {} })).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(turn.missingReasons).toEqual(
      expect.arrayContaining(["response_usage_missing", "usage_after_gap"]),
    );
  });

  it("CONTROL: the Director's stream with the missing update present", () => {
    // Responses 200 (total = last on the thread's first update), 50 (250-200), 30 (280-250).
    // Cached 67, 8 (75-67), 20 (95-75). Before the edit: 200 + 50 = 250, cached 75.
    const turn = measureDiscovery(
      directorRepro(
        {
          last: { inputTokens: 200, cachedInputTokens: 67 },
          total: { inputTokens: 200, cachedInputTokens: 67 },
        },
        [
          item("u1", { type: "agentMessage", id: "say" }),
          usageUpdate("u1", {
            last: { inputTokens: 30, cachedInputTokens: 20 },
            total: { inputTokens: 280, cachedInputTokens: 95 },
          }),
        ],
      ),
    ).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 250, uncached: 175, cacheRead: 75 },
      totalInput: { total: 280, uncached: 185, cacheRead: 95 },
      shareOfInputBeforeFirstEdit: 250 / 280,
      missingReasons: [],
    });
  });

  it("truncation: a summarised usage update is MISSING, and so is the next growth", () => {
    const before = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      done("u1", { type: "commandExecution", id: "c1", command: "cat a.ts", status: "completed" }),
      summarisedTokens("u1"),
      done("u1", change("c2", "completed")),
      tokens("u1", 50, 250, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(before).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(before.missingReasons).toEqual(
      expect.arrayContaining(["usage_unreadable", "usage_after_gap"]),
    );

    // After the editing response's usage, only the turn total is lost.
    const after = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      done("u1", change("c1", "completed")),
      tokens("u1", 100, 100, 0),
      item("u1", { type: "agentMessage", id: "c2" }),
      summarisedTokens("u1"),
      completed("u1"),
    ]).turns[0]!;
    expect(after).toMatchObject({
      inputBeforeFirstEdit: { total: 100 },
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["turn_total_usage_missing", "usage_unreadable"],
    });

    // A record that cannot be read at all could have been a usage update.
    const unreadable = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      done("u1", change("c1", "completed")),
      tokens("u1", 100, 100, 0),
      unreadableLine,
      completed("u1"),
    ]).turns[0]!;
    expect(unreadable.inputBeforeFirstEdit).toMatchObject({ total: 100 });
    expect(unreadable.totalInput).toBe("MISSING");
    expect(unreadable.shareOfInputBeforeFirstEdit).toBe("MISSING");
  });

  it("a thread's first update proves its baseline only when its total equals its last", () => {
    // The log starts mid-thread: 1000 was used before, so this response's growth is unknown.
    const midThread = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      done("u1", change("c1", "completed")),
      tokens("u1", 100, 1000, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(midThread.inputBeforeFirstEdit).toBe("MISSING");
    expect(midThread.totalInput).toBe("MISSING");
    expect(midThread.missingReasons).toContain("usage_after_gap");

    // A forked thread first reports its inherited total with a last of 0: a baseline, no response.
    const forked = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      tokens("u1", 0, 1000, 0),
      done("u1", change("c1", "completed")),
      tokens("u1", 100, 1100, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(forked).toMatchObject({
      inputBeforeFirstEdit: { total: 100 },
      totalInput: { total: 100 },
      missingReasons: [],
    });
  });

  // Responses 100, 120 (220-100), 130 (350-220), 140 (490-350): the first item, a read, the
  // workspace file change c3, then a message.
  const firstThen = (first: Record<string, unknown>, reply: Record<string, unknown> = first) => [
    ...turnStart("Edit it.", "u1"),
    item("u1", first),
    done("u1", reply),
    tokens("u1", 100, 100, 0),
    item("u1", { type: "commandExecution", id: "c2", command: "cat src/a.ts" }),
    tokens("u1", 120, 220, 0),
    done("u1", change("c3", "completed")),
    tokens("u1", 130, 350, 0),
    item("u1", { type: "agentMessage", id: "c4" }),
    tokens("u1", 140, 490, 0),
    completed("u1"),
  ];
  const command = (text: string, cwd?: string) => ({
    type: "commandExecution",
    id: "c1",
    command: text,
    ...(cwd === undefined ? {} : { cwd }),
  });
  const ran = (value: Record<string, unknown>) => ({ ...value, status: "completed", exitCode: 0 });

  it("M1: a file change wholly outside the workspace is listed and does not end the window", () => {
    const outside = change("c1", "completed", "/tmp/scratch/notes.md");
    expect(measureDiscovery(firstThen(outside)).turns[0]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [],
      outsideWorkspaceEdits: [
        { tool: "fileChange", paths: ["/tmp/scratch/notes.md"], outcome: "succeeded" },
      ],
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 350 },
      totalInput: { total: 490 },
      shareOfInputBeforeFirstEdit: 350 / 490,
      missingReasons: [],
    });

    // A command's own cwd is not the workspace: a heredoc into it, or an apply_patch after cd
    // out of the workspace, is a shell write.
    for (const first of [
      command("cat > notes.md <<'EOF'\nx\nEOF", "/tmp/scratch"),
      command("cat > /tmp/scratch/notes.md <<'EOF'\nx\nEOF", "/tmp/scratch"),
      command(
        "cd /tmp && apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: scratch.txt\n+x\n*** End Patch\nEOF",
      ),
    ]) {
      expect(measureDiscovery(firstThen(first, ran(first))).turns[0]).toMatchObject({
        firstEdit: { tool: "fileChange" },
        shellWritesBeforeFirstEdit: [{ command: first.command, outcome: "succeeded" }],
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 490 },
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["shell_write_before_first_edit"],
      });
    }

    // CONTROL: the same heredoc run in a workspace directory is the first edit, 100 of 490.
    const inside = command("cat > notes.md <<'EOF'\nx\nEOF", "/repo/src");
    expect(measureDiscovery(firstThen(inside, ran(inside))).turns[0]).toMatchObject({
      firstEdit: { tool: "shell heredoc write" },
      discoveryBeforeFirstEdit: { total: 0 },
      inputBeforeFirstEdit: { total: 100 },
      shareOfInputBeforeFirstEdit: 100 / 490,
      missingReasons: [],
    });
  });

  it("M1: the workspace is the turn's cwd, or the thread cwd the server reported for it", () => {
    const thread = (cwd: string) => [
      codex("outgoing", { id: 3, method: "thread/start", params: { cwd: "<workspace>" } }),
      codex("incoming", { id: 3, result: { thread: { id: "t", cwd }, cwd } }),
    ];
    const turn = (
      first: ReadonlyArray<string>,
      cwd: string | null,
      edit: Record<string, unknown> = change("c1", "completed"),
    ) =>
      measureDiscovery([
        ...first,
        ...turnStart("Edit it.", "u1", 7, cwd),
        done("u1", edit),
        tokens("u1", 100, 100, 0),
        completed("u1"),
      ]).turns[0]!;
    // The recorded fixtures send a placeholder cwd; the server's answer gives the path.
    expect(turn(thread("/repo"), "<workspace>")).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: { total: 100 },
      missingReasons: [],
    });
    expect(turn(thread("/elsewhere"), "<workspace>")).toMatchObject({
      firstEdit: null,
      outsideWorkspaceEdits: [{ tool: "fileChange", paths: ["/repo/src/a.ts"] }],
      missingReasons: ["no_first_edit"],
    });
    // A placeholder the server never answered, or no cwd at all: the workspace is unknown.
    for (const [first, cwd] of [
      [[], "<workspace>"],
      [[], null],
      [thread("/repo"), "<other>"],
    ] as const) {
      expect(turn(first, cwd)).toMatchObject({
        firstEdit: null,
        attemptedEditsBeforeFirstEdit: [
          { tool: "fileChange", outcome: "succeeded", target: "unknown" },
        ],
        inputBeforeFirstEdit: "MISSING",
        missingReasons: ["no_first_edit", "workspace_unknown"],
      });
    }
    // A file change without its paths has an unknown target.
    expect(turn([], "/repo", { type: "fileChange", id: "c1", status: "completed" })).toMatchObject({
      firstEdit: null,
      missingReasons: ["edit_target_unknown", "no_first_edit"],
    });
  });

  it("M2: a shell edit followed by another command is not confirmed by the exit status", () => {
    const first = command("/bin/bash -lc \"cat > src/a.ts <<'EOF'\nok\nEOF\necho done\"");
    expect(measureDiscovery(firstThen(first, ran(first))).turns[0]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [{ tool: "shell heredoc write", outcome: "unknown" }],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    });
    // Without its exit code a completed command does not confirm the edit either.
    const exitless = command("cat > src/a.ts <<'EOF'\nok\nEOF");
    expect(
      measureDiscovery(firstThen(exitless, { ...exitless, status: "completed" })).turns[0],
    ).toMatchObject({
      attemptedEditsBeforeFirstEdit: [{ tool: "shell heredoc write", outcome: "unknown" }],
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    });
  });

  it("M3: an interpreter write or sort -uo before the file change leaves the window MISSING", () => {
    for (const text of [
      "/bin/bash -lc \"python3 - <<'PY'\nfrom pathlib import Path\nPath('src/a.ts').write_text('x')\nPY\"",
      "/bin/bash -lc \"perl -pi -e 's/a/b/' src/a.ts\"",
      "pwsh -Command \"[IO.File]::WriteAllText('src/a.ts','x')\"",
    ]) {
      const first = command(text);
      expect(measureDiscovery(firstThen(first, ran(first))).turns[0]).toMatchObject({
        firstEdit: { tool: "fileChange" },
        discoveryBeforeFirstEdit: "MISSING",
        unclassifiedShellBeforeFirstEdit: 1,
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 490 },
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["unclassified_shell_before_first_edit"],
      });
    }
    const sort = command("/bin/bash -lc 'sort -uo src/words.txt src/words.txt'");
    expect(measureDiscovery(firstThen(sort, ran(sort))).turns[0]).toMatchObject({
      shellWritesBeforeFirstEdit: [{ command: sort.command, outcome: "succeeded" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["shell_write_before_first_edit"],
    });
  });

  it("M4: a subagent before the main agent's first edit leaves the window MISSING", () => {
    const child = (method: string, params: Record<string, unknown>) =>
      codex("incoming", { method, params: { threadId: "child", ...params } });
    const childWrite = [
      child("turn/started", { turn: { id: "k1" } }),
      child("item/completed", {
        turnId: "k1",
        item: {
          type: "commandExecution",
          id: "w",
          command: "printf x > src/a.ts",
          status: "completed",
          exitCode: 0,
        },
      }),
    ];
    const turn = (spawn: ReadonlyArray<string>) =>
      measureDiscovery([
        ...turnStart("Edit it.", "u1"),
        ...spawn,
        tokens("u1", 100, 100, 0),
        ...childWrite,
        done("u1", change("c2", "completed")),
        tokens("u1", 130, 230, 0),
        completed("u1"),
      ]).turns[0]!;
    // The spawn call and the child thread's records (P25), or the child's records alone.
    for (const spawn of [
      [
        done("u1", {
          type: "collabAgentToolCall",
          id: "s1",
          tool: "spawnAgent",
          status: "completed",
          receiverThreadIds: ["child"],
        }),
      ],
      [],
    ]) {
      expect(turn(spawn)).toMatchObject({
        firstEdit: { tool: "fileChange" },
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 230 },
        shareOfInputBeforeFirstEdit: "MISSING",
        flags: ["subagent_activity"],
        missingReasons: ["subagent_activity_before_first_edit"],
      });
    }
  });

  it("M5: approval answers count only within one app-server session; the item's status wins", () => {
    const firstTurn = [
      ...turnStart("Edit it.", "u1"),
      item("u1", change("f1", "inProgress")),
      approval(0, "u1", "f1"),
      decision(0, "accept"),
      done("u1", change("f1", "completed")),
      tokens("u1", 100, 100, 0),
      completed("u1"),
    ];
    // After a restart request ids start again at 0. The later request is unreadable, or summarised
    // without its item: its decline must not reach the first session's file change (P24).
    for (const later of [
      [codex("outgoing", { id: 0, method: "initialize", params: {} }), unreadableLine],
      [
        summarisedLine("codex.app-server", {
          id: 0,
          method: "item/commandExecution/requestApproval",
          params: { truncated: true, threadId: "t", turnId: "u2" },
        }),
      ],
    ]) {
      const report = measureDiscovery([
        ...firstTurn,
        ...turnStart("Write the big file.", "u2", 3),
        ...later,
        decision(0, "decline"),
        completed("u2"),
      ]);
      expect(report.turns[0]).toMatchObject({
        firstEdit: { tool: "fileChange" },
        attemptedEditsBeforeFirstEdit: [],
        inputBeforeFirstEdit: { total: 100 },
        totalInput: { total: 100 },
        missingReasons: [],
      });
    }

    // A decline, then the item reports completed: contradictory, so unknown (P29).
    const contradicted = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", change("f1", "inProgress")),
      approval(0, "u1", "f1"),
      decision(0, "decline"),
      done("u1", change("f1", "completed")),
      tokens("u1", 100, 100, 0),
      done("u1", change("f2", "completed")),
      tokens("u1", 50, 150, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(contradicted).toMatchObject({
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [{ tool: "fileChange", outcome: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_outcome_unknown_before_first_edit"],
    });

    // A declined network approval on a command that then failed: a failed write, which blocks (P21).
    const text = '/bin/bash -lc "cp templates/a.ts src/a.ts && npm install left-pad"';
    const failed = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", { type: "commandExecution", id: "c1", command: text }),
      approval(0, "u1", "c1", "commandExecution"),
      decision(0, "decline"),
      done("u1", {
        type: "commandExecution",
        id: "c1",
        command: text,
        status: "failed",
        exitCode: 1,
      }),
      tokens("u1", 100, 100, 0),
      done("u1", change("f2", "completed")),
      tokens("u1", 50, 150, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(failed).toMatchObject({
      firstEdit: { tool: "fileChange" },
      shellWritesBeforeFirstEdit: [{ command: text, outcome: "failed" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["shell_write_before_first_edit"],
    });
  });

  it("M6: model output after the last usage update, with none after it, leaves the total MISSING", () => {
    // Responses 100 (the read) and 50 (150-100, the file change).
    const turn = (tail: ReadonlyArray<string>, after: ReadonlyArray<string> = []) =>
      measureDiscovery([
        ...turnStart("Edit it.", "u1"),
        item("u1", { type: "commandExecution", id: "c1", command: "cat a.ts" }),
        tokens("u1", 100, 100, 0),
        done("u1", change("c2", "completed")),
        tokens("u1", 50, 150, 0),
        ...tail,
        completed("u1"),
        ...after,
      ]).turns[0]!;
    const message = item("u1", { type: "agentMessage", id: "m" });
    for (const tail of [
      [message],
      [item("u1", { type: "commandExecution", id: "c3", command: "cat b.ts" }), message],
      [item("u1", { type: "reasoning", id: "r" })],
    ]) {
      expect(turn(tail)).toMatchObject({
        firstEdit: { tool: "fileChange" },
        inputBeforeFirstEdit: { total: 150 },
        totalInput: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["response_usage_missing", "turn_total_usage_missing"],
      });
    }
    // An update after turn/completed is not counted, as in the ledger.
    expect(turn([message], [tokens("u1", 30, 180, 0)]).totalInput).toBe("MISSING");
    // CONTROL (complete stream): the update follows the message, 150 of 180.
    expect(turn([message, tokens("u1", 30, 180, 0)])).toMatchObject({
      inputBeforeFirstEdit: { total: 150 },
      totalInput: { total: 180 },
      shareOfInputBeforeFirstEdit: 150 / 180,
      missingReasons: [],
    });
  });

  it("R3-2, R4 S3: the product's delegation tools are items the meter does not model", () => {
    // The agent they start or wait on runs in its own thread, whose records are in another log.
    // R4: an MCP call that is not allowlisted as read-only is unknown, and still listed.
    const call = (server: string, tool: string) => ({
      type: "mcpToolCall",
      id: "d1",
      server,
      tool,
      status: "completed",
      arguments: {},
    });
    for (const [server, tool] of [
      ["t3-code", "t3_thread_launch"],
      ["t3-code", "t3_thread_send"],
      ["t3-code-direct", "t3_thread_wait"],
      ["t3-code-direct", "delegate_task"],
      ["t3-code", "create_threads"],
      ["t3-code", "run_scheduled_task_now"],
      // R6 C11: no longer allowlisted.
      ["t3-code", "t3_thread_read"],
    ] as const) {
      expect(measureDiscovery(firstThen(call(server, tool))).turns[0]).toMatchObject({
        firstEdit: { tool: "fileChange" },
        discoveryBeforeFirstEdit: "MISSING",
        otherToolsBeforeFirstEdit: { [`mcp:${server}/${tool}`]: 1 },
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 490 },
        shareOfInputBeforeFirstEdit: "MISSING",
        flags: [],
        missingReasons: ["unknown_tool_before_first_edit"],
      });
    }
    // CONTROL: a web search starts no agent: 350 of 490.
    const search = { type: "webSearch", id: "d1", query: "oldName" };
    expect(measureDiscovery(firstThen(search)).turns[0]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      otherToolsBeforeFirstEdit: { webSearch: 1 },
      inputBeforeFirstEdit: { total: 350 },
      shareOfInputBeforeFirstEdit: 350 / 490,
      flags: [],
      missingReasons: [],
    });
  });

  it("R3-2: a wrapper's script is its one word, quoted pieces joined, so no write hides in it", () => {
    // Codex joins quoted pieces ("..."'$X...'"...", as in command_output_streaming). This script
    // writes src/b.ts through a redirect.
    const mixed = command(
      "/bin/bash -lc \"sed -n '1,5p' src/a.ts; echo \"'$X > src/b.ts; cat '\"'src/c.ts'\"",
    );
    expect(measureDiscovery(firstThen(mixed, ran(mixed))).turns[0]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      shellWritesBeforeFirstEdit: [{ command: mixed.command, outcome: "unknown" }],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 490 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["shell_write_before_first_edit"],
    });
  });

  // A product MCP call, as Codex records it.
  const mcp = (server: string, tool: string, args: unknown) => ({
    type: "mcpToolCall",
    id: "d1",
    server,
    tool,
    status: "completed",
    arguments: args,
  });

  it("R3-3, R4 S3: every action of the queue and pending-request tools is unknown", () => {
    for (const [tool, args] of [
      ["t3_thread_send_attachments", { threadId: "child", attachmentIds: ["a1"] }],
      [
        "t3_queue",
        { action: "promote_to_steer", threadId: "child", queuedRunId: "q", targetRunId: "r" },
      ],
      [
        "t3_pending_request",
        { action: "respond", threadId: "child", requestId: "q1", answers: {} },
      ],
      ["t3_queue", null],
      ["t3_queue", { action: "list", threadId: "child" }],
      ["t3_pending_request", { action: "read", threadId: "child" }],
    ] as const) {
      expect(measureDiscovery(firstThen(mcp("t3-code", tool, args))).turns[0]).toMatchObject({
        firstEdit: { tool: "fileChange" },
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 490 },
        shareOfInputBeforeFirstEdit: "MISSING",
        flags: [],
        missingReasons: ["unknown_tool_before_first_edit"],
      });
    }
  });

  it("R3-3: an agent delegated in an earlier turn may still be running in every later turn", () => {
    // Turn u1 calls a tool (100). Turn u2 reads (120), edits (130) and answers (140): 250 of 390.
    const later = (call: Record<string, unknown>) =>
      measureDiscovery([
        ...turnStart("Delegate the b.ts rewrite.", "u1"),
        item("u1", call),
        done("u1", call),
        tokens("u1", 100, 100, 0),
        completed("u1"),
        ...turnStart("Meanwhile, fix src/a.ts.", "u2", 8),
        item("u2", { type: "commandExecution", id: "c2", command: "cat src/a.ts" }),
        tokens("u2", 120, 220, 0),
        done("u2", change("c3", "completed")),
        tokens("u2", 130, 350, 0),
        item("u2", { type: "agentMessage", id: "c4" }),
        tokens("u2", 140, 490, 0),
        completed("u2"),
      ]).turns[1];
    for (const call of [
      mcp("t3-code-direct", "delegate_task", { task: "Rewrite src/b.ts." }),
      mcp("t3-code", "t3_thread_launch", { title: "Fix", message: "Rewrite src/b.ts." }),
      // R6 C11: no longer allowlisted.
      mcp("t3-code", "t3_thread_read", { threadId: "child" }),
    ]) {
      expect(later(call)).toMatchObject({
        firstEdit: { tool: "fileChange" },
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 390 },
        shareOfInputBeforeFirstEdit: "MISSING",
        flags: ["subagent_activity"],
        missingReasons: ["subagent_activity_before_first_edit"],
      });
    }
    // CONTROL: a finished read in turn u1 delegates nothing.
    const finished = {
      type: "commandExecution",
      id: "d1",
      command: "cat package.json",
      status: "completed",
      exitCode: 0,
    };
    expect(later(finished)).toMatchObject({
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 250 },
      shareOfInputBeforeFirstEdit: 250 / 390,
      flags: [],
      missingReasons: [],
    });
  });
});

describe("classifyShellCommand", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["cat package.json && cat tsconfig.json", "read"],
    ["cd /repo && rg -n 'a|b > c' src | head -20", "read"],
    ["git -C /repo diff --stat; git status --short", "read"],
    ["grep -r foo src 2>/dev/null", "read"],
    ["Get-ChildItem src | Select-Object -First 3", "read"],
    ["sed -n '1,40p' src/a.ts", "read"],
    ["sort -u src/words.txt", "read"],
    ["find src -name '*.ts' -exec grep -l foo {} +", "read"],
    ["git ls-files | xargs grep -n foo", "read"],
    ["echo done", "neutral"],
    ["node --test", "unclassified"],
    ["cat $(git ls-files)", "unclassified"],
    ["rg --pre ./run.sh foo", "unclassified"],
    ["python3 -c \"open('a','w').write('x')\"", "unclassified"],
    ["perl -pi -e 's/a/b/' src/a.ts", "unclassified"],
    ["patch -p1 <<'EOF'\n--- a\nEOF", "unclassified"],
    ["find src -exec node {} \\;", "unclassified"],
    ["ls | xargs -n 1 node", "unclassified"],
    ["find . -name '*.ts' -exec rm {} +", "write"],
    ["find src -name '*.ts' -execdir sed -i s/a/b/ {} \\;", "write"],
    ["grep -rl old src | xargs sed -i s/old/new/g", "write"],
    ["find . -name '*.ts' -delete", "write"],
    ["find . -fprint out.txt", "write"],
    ["sort -o out.txt in.txt", "write"],
    ["sort -uo src/words.txt src/words.txt", "write"],
    ["printf x > a.txt", "write"],
    ["git diff > /tmp/patch.diff", "write"],
    ["sed -i s/a/b/ src/a.ts", "write"],
    ["mkdir -p test", "write"],
    ["Set-Content -Path a.txt -Value x", "write"],
    ["git checkout -- src/a.ts", "write"],
    ["cat > src/a.ts <<'EOF'\nconst x = 1 > 0;\nrm -rf nothing\nEOF", "edit"],
    ['cd "/repo/pkg" && mkdir -p test && cat >> test/a.mjs <<EOF\nok\nEOF', "edit"],
    ["cat > /repo/src/a.ts <<EOF\nok\nEOF", "edit"],
    ["cat > /tmp/notes <<EOF\nok\nEOF", "write"],
    ["cat > ../outside.ts <<EOF\nok\nEOF", "write"],
    ["cat > src/../../etc/a <<EOF\nok\nEOF", "write"],
    ["cat > ~/a.ts <<EOF\nok\nEOF", "write"],
    ["cd /tmp && cat > a.ts <<EOF\nok\nEOF", "write"],
    [
      "cd /repo/src && apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: a.ts\n*** End Patch\nEOF",
      "edit",
    ],
    [
      "cd /tmp && apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: x.txt\n*** End Patch\nEOF",
      "write",
    ],
    ["apply_patch <<'EOF'\n*** Begin Patch\n*** End Patch\nEOF", "write"],
    ["cat <<EOF\nonly printed\nEOF", "neutral"],
    ["cat > a.ts <<EOF\nnever closed", "unclassified"],
    // R3-2: a wrapper is unwrapped only when its script is the one word that ends the command
    // (quoted pieces joined); with anything after it, the wrapper stays and is unclassified.
    ["bash -c 'cat src/a.ts' && sed -i 's/oldName/newName/g' 'src/b.ts'", "write"],
    ['bash -c "cat package.json" && sed -i "s/1.0.0/1.0.1/" "package.json"', "write"],
    ["bash -lc 'ls src' ; rm -rf 'dist'", "write"],
    ["sh -c 'cat a' && cp a 'b'", "write"],
    ["bash -c 'ls src' && git commit -am 'wip'", "write"],
    ['sh -c "cat package.json" > "package.bak.json"', "write"],
    ["bash -c 'cat src/a.ts' && cat 'src/b.ts'", "unclassified"],
    ["bash -c 'cat src/a.ts", "unclassified"],
    ["/bin/bash -lc \"sed -n '1,5p' src/a.ts; echo \"'$X > src/b.ts; cat '\"'src/c.ts'\"", "write"],
    ["/bin/bash -lc \"rg -n '\"'^export$'\"' src\"", "read"],
    ["/bin/bash -lc 'cat a.ts && sed -i '\"'\"'s/a/b/'\"'\"' b.ts'", "write"],
    ["/bin/bash -lc 'cat package.json && cat tsconfig.json'", "read"],
    ["/bin/bash -lc pwd", "neutral"],
  ];
  it.each(cases)("%j is %s", (command, expected) => {
    expect(classifyShellCommand(command, "/repo")).toBe(expected);
  });

  it("resolves a relative target against the command's own directory, not as the workspace", () => {
    const heredoc = "cat > notes.md <<EOF\nok\nEOF";
    expect(classifyShellCommand(heredoc, "/repo", "/repo/pkg")).toBe("edit");
    expect(classifyShellCommand(heredoc, "/repo", "/tmp/scratch")).toBe("write");
    expect(classifyShellCommand(heredoc)).toBe("write");
  });
});

// R3 fix round 4 (R4-decisions.md S1-S7): the meter shows an exact value only for shapes it
// positively models; anything else is MISSING with a reason.
describe("R4: allowlists", () => {
  const system = (subtype: string, extra: Record<string, unknown> = {}) =>
    claude("incoming", { type: "system", subtype, ...extra });
  const lifecycle = (state: string) =>
    claude("incoming", { type: "command_lifecycle", command_uuid: "uB", state });
  const originResult = (counts: unknown, origin: unknown) =>
    claude("incoming", {
      type: "result",
      subtype: "success",
      usage: counts,
      permission_denials: [],
      ...(origin === undefined ? {} : { origin }),
    });
  // A tool call with any input, readable or not, and its successful result.
  const called = (name: string, input: unknown) => [
    assistant("m1", usage(1, 0, 0), [{ type: "tool_use", id: "x", name, input }]),
    toolResult("x"),
  ];
  // The next task: n1 reads, n2 edits, n3 answers; its result is 3, so 2 of 3 when exact.
  const nextTask = [
    offer("Then fix src/a.ts."),
    assistant("n1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
    toolResult("r"),
    assistant("n2", usage(1, 0, 0), [edit("e")]),
    toolResult("e"),
    assistant("n3", usage(1, 0, 0), [say("Fixed.")]),
    result(usage(3, 0, 0)),
  ];
  const exactNext = {
    completed: true,
    firstEdit: { tool: "Edit" },
    discoveryBeforeFirstEdit: { read: 1, search: 0, list: 0, shellRead: 0, total: 1 },
    inputBeforeFirstEdit: { total: 2 },
    totalInput: { total: 3 },
    shareOfInputBeforeFirstEdit: 2 / 3,
    flags: [],
    missingReasons: [],
  };
  const boundaryUnknown = {
    completed: false,
    firstEdit: null,
    attemptedEditsBeforeFirstEdit: [],
    outsideWorkspaceEdits: [],
    discoveryBeforeFirstEdit: "MISSING",
    unclassifiedShellBeforeFirstEdit: "MISSING",
    shellWritesBeforeFirstEdit: [],
    otherToolsBeforeFirstEdit: "MISSING",
    inputBeforeFirstEdit: "MISSING",
    totalInput: "MISSING",
    shareOfInputBeforeFirstEdit: "MISSING",
    missingReasons: ["turn_boundary_unknown"],
  };
  // Turn 0 with the given records before its result, records between the turns, then the next task.
  const afterTurn0 = (records: ReadonlyArray<string>, between: ReadonlyArray<string> = []) =>
    measureDiscovery([
      init(),
      offer("Start the work."),
      ...records,
      result(usage(1, 0, 0)),
      ...between,
      ...nextTask,
    ]).turns;

  it("S1: a call that is not wake-safe, or one in the background, leaves every later turn MISSING", () => {
    const calls: ReadonlyArray<readonly [string, unknown]> = [
      ["CronCreate", { cron: "*/5 * * * *", prompt: "Re-run the build.", recurring: true }],
      ["ScheduleWakeup", { delaySeconds: 60, prompt: "Check the build." }],
      ["Monitor", { description: "Watch", command: "tail -f logs/build.log" }],
      ["PowerShell", { command: "Get-Content src/a.ts" }],
      ["SendMessage", { to: "a1", message: "Go on." }],
      ["TaskStop", { task_id: "b1" }],
      ["ToolSearch", { query: "select:WebSearch" }],
      ["mcp__t3-code__t3_thread_read", { threadId: "child" }],
      ["mcp__github__get_issue", { number: 1 }],
      ["BrandNewTool", {}],
      ["Bash", { command: "grep -rn oldName src", run_in_background: true }],
      ["Agent", { prompt: "Look around.", run_in_background: true }],
      // A background flag, or an input, the meter cannot read.
      ["Read", { file_path: "/repo/src/b.ts", run_in_background: "yes" }],
      ["Read", "/repo/src/b.ts"],
    ];
    for (const [name, input] of calls) {
      const turns = afterTurn0(called(name, input));
      expect(turns).toHaveLength(2);
      expect(turns[1]).toMatchObject(boundaryUnknown);
    }
    // CONTROL: wake-safe tools in the foreground leave the next turn exact.
    const safe = afterTurn0([
      assistant("m1", usage(1, 0, 0), [
        use("a", "Read", { file_path: "/repo/src/b.ts" }),
        use("b", "Glob", { pattern: "src/*" }),
        use("c", "Grep", { pattern: "oldName" }),
        use("d", "LS", { path: "/repo" }),
        use("f", "NotebookRead", { notebook_path: "/repo/a.ipynb" }),
        use("g", "TodoWrite", { todos: [] }),
        use("h", "WebFetch", { url: "https://example.com", prompt: "Summarise." }),
        use("i", "WebSearch", { query: "oldName" }),
        use("j", "ExitPlanMode", { plan: "Rename it." }),
        use("k", "AskUserQuestion", { questions: [] }),
        use("l", "Bash", { command: "ls src", run_in_background: false }),
        use("n", "Edit", { file_path: "/repo/src/b.ts" }),
        use("o", "Write", { file_path: "/repo/src/c.ts" }),
        use("p", "MultiEdit", { file_path: "/repo/src/d.ts", edits: [] }),
        use("q", "NotebookEdit", { notebook_path: "/repo/a.ipynb" }),
      ]),
    ]);
    expect(safe[1]).toMatchObject(exactNext);
  });

  it("S1: wake evidence anywhere in the log leaves every later turn MISSING", () => {
    const wakeRun = [assistant("w1", usage(1, 0, 0), [say("Woken.")])];
    const cases: ReadonlyArray<readonly [ReadonlyArray<string>, ReadonlyArray<string>]> = [
      [[system("task_started", { task_id: "b1" })], []],
      [[system("task_notification", { task_id: "b1" })], []],
      [[system("task_progress", { task_id: "b1" })], []],
      [[system("background_tasks_changed")], []],
      [[system("compact_boundary")], []],
      [[system("brand_new_subtype")], []],
      [[system("hook_started", { hook_event: "PostToolUse" })], []],
      [[], [system("task_notification", { task_id: "b1" })]],
      [[lifecycle("queued")], []],
      [[lifecycle("paused")], []],
      [[claude("incoming", { type: "session.forked", sessionId: "s2" })], []],
      [[claude("incoming", { type: "subagent.found", toolUseId: "x" })], []],
      [[claude("incoming", { type: "brand_new_record" })], []],
      [[claude("outgoing", { type: "session.fork" })], []],
      [[claude("outgoing", { type: "query.stop_task", taskId: "b1" })], []],
      // A result that is not the user's prompt's: a run after turn 0's result.
      [[], [...wakeRun, originResult(usage(1, 0, 0), { kind: "task-notification" })]],
      [[], [...wakeRun, originResult(usage(1, 0, 0), { kind: "peer", name: "reviewer" })]],
      // A record that may be an assistant record or a tool call.
      [[unreadableLine], []],
      [
        [
          summarisedLine("claude-agent-sdk.query", {
            type: "assistant",
            message: { truncated: true, id: "h1" },
          }),
        ],
        [],
      ],
    ];
    for (const [records, between] of cases) {
      expect(afterTurn0(records, between)[1]).toMatchObject(boundaryUnknown);
    }
    // CONTROL: records the meter models as harmless leave the next turn exact.
    const harmless = afterTurn0(
      [
        system("hook_started", { hook_event: "SessionStart" }),
        system("hook_response", { hook_event: "SessionStart" }),
        system("status", { status: "requesting" }),
        system("thinking_tokens"),
        system("commands_changed"),
        claude("incoming", { type: "rate_limit_event", rate_limit_info: { status: "allowed" } }),
        claude("incoming", {
          type: "stream_event",
          parent_tool_use_id: null,
          event: { type: "message_start" },
        }),
        lifecycle("started"),
        claude("incoming", { type: "permission.request", toolName: "Read", input: {} }),
        claude("outgoing", { type: "permission.response" }),
        claude("outgoing", { type: "query.set_model", model: "claude-sonnet-5-5" }),
        claude("outgoing", { type: "query.set_permission_mode", mode: "plan" }),
        claude("outgoing", { type: "query.interrupt" }),
        assistant("m1", usage(1, 0, 0), [say("Working.")]),
      ],
      [lifecycle("completed")],
    );
    expect(harmless[1]).toMatchObject(exactNext);
    // CONTROL: the user's prompt's result with its origin given.
    const human = measureDiscovery([
      init(),
      offer("Start the work."),
      assistant("m1", usage(1, 0, 0), [say("Working.")]),
      originResult(usage(1, 0, 0), { kind: "human" }),
      ...nextTask,
    ]).turns;
    expect(human[1]).toMatchObject(exactNext);
  });

  it("S1: wake evidence after a turn's prompt and before its run leaves that turn MISSING", () => {
    // The log starts in a resumed session whose background task finishes after the first prompt:
    // the first run after it (w1 read, w2 edit, w3; result 3) may be the wake's, not the prompt's.
    const resumed = (evidence: ReadonlyArray<string>) =>
      measureDiscovery([
        init(),
        offer("Rename oldName to newName in src/a.ts."),
        ...evidence,
        init(),
        assistant("w1", usage(1, 0, 0), [use("wr", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("wr"),
        assistant("w2", usage(1, 0, 0), [edit("we")]),
        toolResult("we"),
        assistant("w3", usage(1, 0, 0), [say("Done.")]),
        result(usage(3, 0, 0)),
      ]).turns[0]!;
    for (const evidence of [
      [system("task_notification", { task_id: "b1", status: "completed" })],
      [system("task_updated", { task_id: "b1" })],
    ]) {
      expect(resumed(evidence)).toMatchObject(boundaryUnknown);
    }
    // CONTROL: the prompt's own queued record before its run: the turn is measured, 2 of 3.
    expect(resumed([lifecycle("queued")])).toMatchObject({
      ...exactNext,
      discoveryBeforeFirstEdit: { read: 1, total: 1 },
    });
  });

  it("S1: a background wake before a queued prompt's own run: that turn is not measured", () => {
    // Round-3 repros w01 (lifecycle records, wake result with an origin), w02 (no lifecycle
    // records) and w03 (no origin either). Turn 0 starts a background search (a1 3, a2 1; result
    // 4). The wake's run (w1 read, w2 edit of src/a.ts, w3; result 3) comes before the queued
    // prompt's own run (m1 grep, m2 read, m3 edit of src/b.ts, m4; result 4).
    const log = (echo: boolean, origin: boolean) =>
      measureDiscovery([
        init(),
        offer("Search for oldName in the background."),
        assistant("a1", usage(3, 0, 0), [
          use("x1", "Bash", { command: "grep -rn oldName src", run_in_background: true }),
        ]),
        system("task_started", { task_id: "bt1", tool_use_id: "x1" }),
        toolResult("x1", false, "Command running in background with ID: bt1."),
        assistant("a2", usage(1, 0, 0), [say("Started.")]),
        result(usage(4, 0, 0)),
        system("task_notification", { task_id: "bt1", status: "completed" }),
        offer("Rename oldName to newName in src/b.ts."),
        ...(echo ? [lifecycle("queued")] : []),
        init(),
        assistant("w1", usage(1, 0, 0), [use("wr", "Read", { file_path: "/repo/src/a.test.ts" })]),
        toolResult("wr"),
        assistant("w2", usage(1, 0, 0), [edit("we", "Edit", "/repo/src/a.ts")]),
        toolResult("we"),
        assistant("w3", usage(1, 0, 0), [say("Fixed src/a.ts.")]),
        originResult(usage(3, 0, 0), origin ? { kind: "task-notification" } : undefined),
        ...(echo ? [lifecycle("started")] : []),
        init(),
        assistant("m1", usage(1, 0, 0), [use("g1", "Grep", { pattern: "oldName" })]),
        toolResult("g1"),
        assistant("m2", usage(1, 0, 0), [use("r1", "Read", { file_path: "/repo/src/b.ts" })]),
        toolResult("r1"),
        assistant("m3", usage(1, 0, 0), [edit("e1", "Edit", "/repo/src/b.ts")]),
        toolResult("e1"),
        assistant("m4", usage(1, 0, 0), [say("Renamed.")]),
        result(usage(4, 0, 0)),
        ...(echo ? [lifecycle("completed")] : []),
      ]).turns;
    for (const [echo, origin] of [
      [true, true],
      [false, true],
      [false, false],
    ] as const) {
      const turns = log(echo, origin);
      expect(turns).toHaveLength(2);
      // Turn 0 keeps the within-turn rules: no edit, its own result's total.
      expect(turns[0]).toMatchObject({
        completed: true,
        firstEdit: null,
        totalInput: { total: 4 },
        missingReasons: ["no_first_edit"],
      });
      expect(turns[1]).toMatchObject(boundaryUnknown);
    }
  });

  it("S1: a merged steer, then a run after its result when a CronCreate call could wake Claude", () => {
    // Round-3 repros s01 (the later run's result has a scheduled-trigger origin) and s02 (none).
    // One result (3) can answer both prompts; the run after it may be the cron job's.
    const turn = (origin: boolean) =>
      measureDiscovery([
        init(),
        offer("Check the build and fix src/a.ts."),
        assistant("s1", usage(1, 0, 0), [
          use("c0", "CronCreate", { cron: "*/5 * * * *", prompt: "Re-run the build." }),
        ]),
        toolResult("c0", false, "Scheduled job cron-1."),
        offer("Also keep the public API unchanged."),
        assistant("s2", usage(1, 0, 0), [use("sr", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("sr"),
        assistant("s3", usage(1, 0, 0), [say("Nothing to fix yet.")]),
        result(usage(3, 0, 0)),
        init(),
        assistant("c1", usage(1, 0, 0), [use("cr", "Read", { file_path: "/repo/src/b.ts" })]),
        toolResult("cr"),
        assistant("c2", usage(1, 0, 0), [edit("ce")]),
        toolResult("ce"),
        assistant("c3", usage(1, 0, 0), [say("Fixed after the scheduled build.")]),
        originResult(
          usage(3, 0, 0),
          origin ? { kind: "task-notification", subkind: "scheduled-trigger" } : undefined,
        ),
      ]).turns[0]!;
    for (const origin of [true, false]) {
      expect(turn(origin)).toMatchObject({
        completed: false,
        firstEdit: null,
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
        flags: ["later_activity_ignored", "steered"],
        missingReasons: [
          "no_first_edit",
          "turn_end_unknown",
          "turn_not_completed",
          "unknown_tool_before_first_edit",
        ],
      });
    }
  });

  it("S1: after a steered turn's result, a record that is not a run does not end the turn", () => {
    // r3-positive-controls-non-run-record-ends-steered-turn: one result (22) answers both
    // prompts; then the prompt's lifecycle record, which is no run, then the next task.
    const turns = measureDiscovery([
      init(),
      offer("Find where oldName is used in src."),
      assistant("s1", usage(1, 0, 10), [
        use("g", "Bash", { command: "grep -rln oldName src", run_in_background: true }),
      ]),
      toolResult("g", false, "Command running in background with ID: b1."),
      offer("Actually, only report the file names."),
      assistant("s2", usage(1, 10, 0), [say("The search is running.")]),
      result(usage(2, 10, 10)),
      lifecycle("completed"),
      ...nextTask,
    ]).turns;
    expect(turns[0]).toMatchObject({
      completed: true,
      firstEdit: null,
      totalInput: { total: 22 },
      flags: ["steered"],
      missingReasons: ["no_first_edit"],
    });
    expect(turns[1]).toMatchObject(boundaryUnknown);
  });

  it("S2: a subagent's records in an earlier turn leave every later window MISSING", () => {
    // A subagent's record with no Agent call in view (its call is in an earlier log).
    const turns = afterTurn0([assistant("s1", usage(1, 0, 0), [say("Sub.")], "t9")]);
    expect(turns[1]).toMatchObject({
      ...exactNext,
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      flags: ["subagent_activity"],
      missingReasons: ["subagent_activity_before_first_edit"],
    });
  });

  // One call (m1), a read (m2) and the edit (m3), one response each: the result is 3.
  const readEdit = (
    name: string,
    input: unknown,
    answer = toolResult("a"),
    denied: string[] = [],
  ) =>
    measureDiscovery([
      init(),
      offer("Rename oldName to newName."),
      assistant("m1", usage(1, 0, 0), [{ type: "tool_use", id: "a", name, input }]),
      answer,
      assistant("m2", usage(1, 0, 0), [use("b", "Read", { file_path: "/repo/src/a.ts" })]),
      toolResult("b"),
      assistant("m3", usage(1, 0, 0), [edit("c")]),
      toolResult("c"),
      result(usage(3, 0, 0), denied),
    ]).turns[0]!;

  it("S3: a Claude tool the meter does not model before the first edit leaves the window MISSING", () => {
    for (const name of [
      "BrandNewTool",
      "mcp__github__create_issue",
      "ToolSearch",
      "CronCreate",
      // R6 C11: no longer allowlisted.
      "mcp__t3-code__t3_thread_read",
    ]) {
      expect(readEdit(name, {})).toMatchObject({
        firstEdit: { tool: "Edit" },
        discoveryBeforeFirstEdit: "MISSING",
        unclassifiedShellBeforeFirstEdit: "MISSING",
        otherToolsBeforeFirstEdit: { [name]: 1 },
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 3 },
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["unknown_tool_before_first_edit"],
      });
    }
    // A denied call never ran: 3 of 3.
    expect(readEdit("BrandNewTool", {}, declined("a"), ["a"])).toMatchObject({
      discoveryBeforeFirstEdit: { read: 1, total: 1 },
      otherToolsBeforeFirstEdit: { BrandNewTool: 1 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
    // CONTROL: the tools the meter models: 3 of 3. (The MCP read-only allowlist is empty.)
    for (const name of ["TodoWrite", "WebFetch", "WebSearch", "ExitPlanMode", "AskUserQuestion"]) {
      expect(readEdit(name, {})).toMatchObject({
        firstEdit: { tool: "Edit" },
        discoveryBeforeFirstEdit: { read: 1, total: 1 },
        otherToolsBeforeFirstEdit: { [name]: 1 },
        inputBeforeFirstEdit: { total: 3 },
        shareOfInputBeforeFirstEdit: 1,
        missingReasons: [],
      });
    }
  });

  it("S6: Claude keeps the Bash directory between calls, so an earlier cd leaves relative targets unknown", () => {
    // Round-3 repro d01: m1 changes directory, m2 writes NOTES.md by a relative path, m3 reads,
    // m4 edits src/a.ts; the result is 4.
    const heredoc = "cat > NOTES.md <<'EOF'\n# notes\nEOF";
    const turn = (first: string) =>
      measureDiscovery([
        init(),
        offer("Rename oldName; note it in NOTES.md."),
        assistant("m1", usage(1, 0, 0), [use("b1", "Bash", { command: first })]),
        toolResult("b1", false, "NOTES.md"),
        assistant("m2", usage(1, 0, 0), [use("b2", "Bash", { command: heredoc })]),
        toolResult("b2", false, ""),
        assistant("m3", usage(1, 0, 0), [use("r1", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("r1"),
        assistant("m4", usage(1, 0, 0), [edit("e1")]),
        toolResult("e1"),
        result(usage(4, 0, 0)),
      ]).turns[0]!;
    for (const first of ["cd /shared-lib && ls", "ls; cd /shared-lib", "pushd /shared-lib"]) {
      expect(turn(first)).toMatchObject({
        firstEdit: { tool: "Edit" },
        shellWritesBeforeFirstEdit: [{ command: heredoc, outcome: "succeeded" }],
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 4 },
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["edit_target_unknown", "shell_write_before_first_edit"],
      });
    }
    // CONTROL: no directory change before it: the heredoc at m2 is the first edit, 2 of 4.
    expect(turn("ls")).toMatchObject({
      firstEdit: { tool: "shell heredoc write" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 2 },
      totalInput: { total: 4 },
      shareOfInputBeforeFirstEdit: 2 / 4,
      missingReasons: [],
    });
  });

  it("S6: a cd earlier in the same response, or before a file tool's relative path, leaves its target unknown", () => {
    const heredoc = "cat > NOTES.md <<'EOF'\n# notes\nEOF";
    // One response makes both shell calls, which run in order; m2 edits; the result is 2.
    const same = (first: string) =>
      measureDiscovery([
        init(),
        offer("Write the notes."),
        assistant("m1", usage(1, 0, 0), [
          use("b1", "Bash", { command: first }),
          use("b2", "Bash", { command: heredoc }),
        ]),
        toolResult("b1", false, ""),
        toolResult("b2", false, ""),
        assistant("m2", usage(1, 0, 0), [edit("e")]),
        toolResult("e"),
        result(usage(2, 0, 0)),
      ]).turns[0]!;
    expect(same("cd /shared-lib")).toMatchObject({
      firstEdit: { tool: "Edit" },
      shellWritesBeforeFirstEdit: [{ command: heredoc, outcome: "succeeded" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_target_unknown", "shell_write_before_first_edit"],
    });
    // CONTROL: no directory change: the heredoc at m1 is the first edit, 1 of 2.
    expect(same("ls")).toMatchObject({
      firstEdit: { tool: "shell heredoc write" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 1 },
      shareOfInputBeforeFirstEdit: 1 / 2,
      missingReasons: [],
    });
    // Claude resolves a file tool's relative path against the shell's directory too.
    const relative = (first: string) =>
      measureDiscovery([
        init(),
        offer("Edit it."),
        assistant("m1", usage(1, 0, 0), [use("b", "Bash", { command: first })]),
        toolResult("b", false, ""),
        assistant("m2", usage(1, 0, 0), [edit("e", "Edit", "src/a.ts")]),
        toolResult("e"),
        result(usage(2, 0, 0)),
      ]).turns[0]!;
    expect(relative("cd /shared-lib")).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [{ tool: "Edit", outcome: "succeeded", target: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 2 },
      missingReasons: ["edit_target_unknown", "no_first_edit"],
    });
    // CONTROL: no directory change: src/a.ts is in the workspace, 2 of 2.
    expect(relative("ls")).toMatchObject({
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 2 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
  });

  it("S6: added working directories leave relative shell targets unknown", () => {
    const heredoc = "cat > NOTES.md <<'EOF'\n# notes\nEOF";
    const turn = (opening: ReadonlyArray<string>) =>
      measureDiscovery([
        ...opening,
        init(),
        offer("Write the notes."),
        assistant("m1", usage(1, 0, 0), [use("b", "Bash", { command: heredoc })]),
        toolResult("b", false, ""),
        assistant("m2", usage(1, 0, 0), [edit("e")]),
        toolResult("e"),
        result(usage(2, 0, 0)),
      ]).turns.at(-1)!;
    const open = (options: unknown) => claude("outgoing", { type: "query.open", options });
    for (const opening of [
      [open({ additionalDirectories: ["/shared-lib"] })],
      [open({ additionalDirectories: "/shared-lib" })],
      [open({ hasExtraArgs: true })],
      [open({}), init(), offer("/add-dir /shared-lib"), result(usage(0, 0, 0))],
    ]) {
      expect(turn(opening)).toMatchObject({
        firstEdit: { tool: "Edit" },
        shellWritesBeforeFirstEdit: [{ command: heredoc }],
        inputBeforeFirstEdit: "MISSING",
        missingReasons: ["edit_target_unknown", "shell_write_before_first_edit"],
      });
    }
    // CONTROL: none added: the heredoc is the first edit, 1 of 2.
    expect(turn([open({ additionalDirectories: [], hasExtraArgs: false })])).toMatchObject({
      firstEdit: { tool: "shell heredoc write" },
      inputBeforeFirstEdit: { total: 1 },
      shareOfInputBeforeFirstEdit: 1 / 2,
      missingReasons: [],
    });
  });

  it("S6: a path with ~ in any component is not established", () => {
    // Round-3 repros p01 (an 8.3 short name in a target) and p02 (in the root); p03 is the control.
    // m1 writes, m2 reads, m3 edits src/a.ts; the result is 3.
    const turn = (root: string, written: string, edited: string) =>
      measureDiscovery([
        init(root),
        offer("Rename oldName to newName in src/a.ts."),
        assistant("m1", usage(1, 0, 0), [edit("w1", "Write", written)]),
        toolResult("w1"),
        assistant("m2", usage(1, 0, 0), [use("r1", "Read", { file_path: edited })]),
        toolResult("r1"),
        assistant("m3", usage(1, 0, 0), [edit("e1", "Edit", edited)]),
        toolResult("e1"),
        result(usage(3, 0, 0)),
      ]).turns[0]!;
    const long = "C:\\Users\\runneradmin\\work\\repo";
    const short = "C:\\Users\\RUNNER~1\\work\\repo";
    expect(turn(long, `${short}\\src\\a.ts`, `${long}\\src\\a.ts`)).toMatchObject({
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "succeeded", target: "unknown" }],
      outsideWorkspaceEdits: [],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_target_unknown"],
    });
    expect(turn(short, `${long}\\src\\a.ts`, `${short}\\src\\a.ts`)).toMatchObject({
      firstEdit: null,
      outsideWorkspaceEdits: [],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["no_first_edit", "workspace_unknown"],
    });
    // CONTROL (p03): no ~: the Write is outside, the Edit is the first edit, 3 of 3.
    expect(
      turn("C:\\work\\repo", "C:\\work\\repo2\\a.ts", "C:\\work\\repo\\src\\a.ts"),
    ).toMatchObject({
      firstEdit: { tool: "Edit" },
      outsideWorkspaceEdits: [{ tool: "Write", paths: ["C:\\work\\repo2\\a.ts"] }],
      inputBeforeFirstEdit: { total: 3 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
  });

  const s5: ReadonlyArray<readonly [string, string]> = [
    // Constructs the tokenizer does not model exactly as bash does: the whole command.
    ["ls src # don't", "unclassified"],
    ["cat $'src/a.ts'", "unclassified"],
    ['cat $"src/a.ts"', "unclassified"],
    ["cat <<-EOF\n\tok\n\tEOF", "unclassified"],
    ["echo 'x <<EOF' && rm -rf dist\nEOF", "unclassified"],
    ["cat src/a.ts <<< 'x'", "unclassified"],
    ["{ cat src/a.ts; }", "unclassified"],
    ["cat src/{a,b}.ts", "unclassified"],
    ["eval cat src/a.ts", "unclassified"],
    ["function f { cat src/a.ts; }", "unclassified"],
    ["(cat src/a.ts)", "unclassified"],
    ["cat <(ls src)", "unclassified"],
    ["echo $(rm -rf dist) > out.txt", "unclassified"],
    ['cat "src/a\\\nb.ts"', "unclassified"],
    ["cat > a.ts <<EOF \\\nok\nEOF", "unclassified"],
    ['pwsh -Command "Get-Content src/a.ts # note"', "unclassified"],
    // Readers that write or run programs.
    ["git grep -O foo", "unclassified"],
    ["git grep --open-files-in-pager=vim foo", "unclassified"],
    ["rg --pre-glob '*.gz' foo", "unclassified"],
    ["rg --pre=zcat foo", "unclassified"],
    ["file -C -m magic.txt", "write"],
    ["file --compile", "write"],
    ["sed -n 1p -e 'w out.txt' src/a.ts", "unclassified"],
    ["sed -n '1p;w out.txt' src/a.ts", "unclassified"],
    ["diff --output=out.txt src/a.ts src/b.ts", "write"],
    ["diff src/a.ts src/b.ts --output out.txt", "write"],
    ["find . -fprintf out.txt '%p'", "write"],
    ["find . -fls out.txt", "write"],
    ["sort --output=out.txt in.txt", "write"],
    ["tree -o out.txt", "write"],
    ["uniq in.txt out.txt", "write"],
    // Only /dev/null is exempt from redirects.
    ["cat src/a.ts > nul", "write"],
    ["cat src/a.ts > NUL", "write"],
    ["cat src/a.ts > $null", "write"],
    ["grep -r foo src 2>/dev/null", "read"],
    // Escapes as bash has them (\x is x), and none in PowerShell, where ; then separates.
    ["find src -name '*.ts' -exec grep -l foo {} \\+", "read"],
    ["cat sr\\c/a.ts", "read"],
    ["cat src/a.ts \\\n  src/b.ts", "read"],
    ['pwsh -Command "Get-Content src\\a.ts\\;Remove-Item src\\b.ts"', "write"],
  ];
  it.each(s5)("S5: %j is %s", (command, expected) => {
    expect(classifyShellCommand(command, "/repo")).toBe(expected);
  });

  const s6: ReadonlyArray<readonly [string, string]> = [
    // A relative target is placed after plain cd <literal path> steps joined by && only.
    ["cd src && cat > a.ts <<EOF\nok\nEOF", "edit"],
    ["cd 'src' && cat > a.ts <<EOF\nok\nEOF", "edit"],
    ["builtin cd src && cat > a.ts <<EOF\nok\nEOF", "write"],
    ["command cd src && cat > a.ts <<EOF\nok\nEOF", "write"],
    ["\\cd src && cat > a.ts <<EOF\nok\nEOF", "write"],
    ["CDPATH=/tmp cd src && cat > a.ts <<EOF\nok\nEOF", "write"],
    ["cd - && cat > a.ts <<EOF\nok\nEOF", "write"],
    ["cd && cat > a.ts <<EOF\nok\nEOF", "write"],
    ["cd src extra && cat > a.ts <<EOF\nok\nEOF", "write"],
    ["pushd src && cat > a.ts <<EOF\nok\nEOF", "write"],
    ["cd src; cat > a.ts <<EOF\nok\nEOF", "write"],
    ["cd src || cat > a.ts <<EOF\nok\nEOF", "write"],
    // An absolute target does not depend on the directory.
    ["builtin cd /tmp && cat > /repo/src/a.ts <<EOF\nok\nEOF", "edit"],
    // ~ in any component, as in an 8.3 short name, is not established.
    ["cat > /repo/src/~a.ts <<EOF\nok\nEOF", "write"],
    ["cat > /repo/PROGRA~1/a.ts <<EOF\nok\nEOF", "write"],
  ];
  it.each(s6)("S6: %j is %s", (command, expected) => {
    expect(classifyShellCommand(command, "/repo")).toBe(expected);
  });

  it("S7: Claude edit forms: NotebookEdit's notebook_path and MultiEdit", () => {
    // m1 reads, m2 makes the call, m3 answers; the result is 3.
    const turn = (call: unknown) =>
      measureDiscovery([
        init(),
        offer("Edit it."),
        assistant("m1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("r"),
        assistant("m2", usage(1, 0, 0), [call]),
        toolResult("x"),
        assistant("m3", usage(1, 0, 0), [say("Done.")]),
        result(usage(3, 0, 0)),
      ]).turns[0]!;
    expect(turn(use("x", "NotebookEdit", { notebook_path: "/repo/nb/a.ipynb" }))).toMatchObject({
      firstEdit: { tool: "NotebookEdit" },
      inputBeforeFirstEdit: { total: 2 },
      shareOfInputBeforeFirstEdit: 2 / 3,
      missingReasons: [],
    });
    expect(turn(use("x", "MultiEdit", { file_path: "/repo/src/a.ts", edits: [] }))).toMatchObject({
      firstEdit: { tool: "MultiEdit" },
      inputBeforeFirstEdit: { total: 2 },
      missingReasons: [],
    });
    expect(turn(use("x", "NotebookEdit", { notebook_path: "/tmp/a.ipynb" }))).toMatchObject({
      firstEdit: null,
      outsideWorkspaceEdits: [
        { tool: "NotebookEdit", paths: ["/tmp/a.ipynb"], outcome: "succeeded" },
      ],
      missingReasons: ["no_first_edit"],
    });
    // A NotebookEdit naming only file_path: its target is not read from that field.
    expect(turn(use("x", "NotebookEdit", { file_path: "/repo/nb/a.ipynb" }))).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [
        { tool: "NotebookEdit", outcome: "succeeded", target: "unknown" },
      ],
      missingReasons: ["edit_target_unknown", "no_first_edit"],
    });
  });

  it("S7: Claude permission_denials alone marks a call denied (M8: other refusals are failures)", () => {
    // m1 runs rm (refused with a text that is not a known decline text), m2 edits; result 2.
    const turn = (denied: string[]) =>
      measureDiscovery([
        init(),
        offer("Clean up and edit."),
        assistant("m1", usage(1, 0, 0), [use("a", "Bash", { command: "rm -rf dist" })]),
        toolResult("a", true, "Permission to use Bash with command rm -rf dist has been denied."),
        assistant("m2", usage(1, 0, 0), [edit("e")]),
        toolResult("e"),
        result(usage(2, 0, 0), denied),
      ]).turns[0]!;
    expect(turn(["a"])).toMatchObject({
      firstEdit: { tool: "Edit" },
      shellWritesBeforeFirstEdit: [{ command: "rm -rf dist", outcome: "denied" }],
      inputBeforeFirstEdit: { total: 2 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
    expect(turn([])).toMatchObject({
      shellWritesBeforeFirstEdit: [{ command: "rm -rf dist", outcome: "failed" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["shell_write_before_first_edit"],
    });
  });

  it("S7: a decode_failed record is unreadable (kept, though Codex writes these to its _global log)", () => {
    const failed = (protocol: string) =>
      nativeLine(protocol, {
        direction: "incoming",
        stage: "decode_failed",
        payload: { operation: "decode" },
      });
    // In the run (m0 reads, m1 edits; result 2), so the turn keeps its within-turn rules.
    const claudeReport = measureDiscovery([
      init(),
      offer("Edit it."),
      assistant("m0", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
      toolResult("r"),
      failed("claude-agent-sdk.query"),
      assistant("m1", usage(1, 0, 0), [edit("e")]),
      toolResult("e"),
      result(usage(2, 0, 0)),
    ]);
    expect(claudeReport.unreadableRecords).toBe(1);
    expect(claudeReport.turns[0]).toMatchObject({
      completed: true,
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 2 },
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(claudeReport.turns[0]!.missingReasons).toContain("unreadable_record_before_first_edit");
    const codexReport = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      failed("codex.app-server"),
      done("u1", change("c1", "completed")),
      tokens("u1", 100, 100, 0),
      completed("u1"),
    ]);
    expect(codexReport.unreadableRecords).toBe(1);
    expect(codexReport.turns[0]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
    });
  });

  it("S7: a shell edit without a workspace reports workspace_unknown", () => {
    const heredoc = "cat > /repo/src/a.ts <<EOF\nok\nEOF";
    // The session's start (query.open) and no system init. (R6 C8: a log whose first record is
    // the prompt may begin inside a run.)
    const claudeTurn = measureDiscovery([
      claude("outgoing", { type: "query.open", options: {} }),
      offer("Write it."),
      assistant("m1", usage(1, 0, 0), [use("b", "Bash", { command: heredoc })]),
      toolResult("b", false, ""),
      result(usage(1, 0, 0)),
    ]).turns[0]!;
    const codexTurn = measureDiscovery([
      ...turnStart("Write it.", "u1", 7, null),
      done("u1", {
        type: "commandExecution",
        id: "c1",
        command: heredoc,
        status: "completed",
        exitCode: 0,
      }),
      tokens("u1", 100, 100, 0),
      completed("u1"),
    ]).turns[0]!;
    for (const turn of [claudeTurn, codexTurn]) {
      expect(turn).toMatchObject({
        firstEdit: null,
        shellWritesBeforeFirstEdit: [{ command: heredoc, outcome: "succeeded" }],
        missingReasons: ["no_first_edit", "shell_write_before_first_edit", "workspace_unknown"],
      });
    }
  });

  // Codex: turn u1 (its given items, then a message: 100), records between the turns, then turn
  // u2: a read (120), the file change (130), a message (140): 250 of 390 when exact.
  const codexLater = (u1: ReadonlyArray<string>, between: ReadonlyArray<string> = []) =>
    measureDiscovery([
      ...turnStart("Start the work.", "u1"),
      ...u1,
      item("u1", { type: "agentMessage", id: "a1" }),
      tokens("u1", 100, 100, 0),
      completed("u1"),
      ...between,
      ...turnStart("Fix src/a.ts.", "u2", 8),
      done("u2", {
        type: "commandExecution",
        id: "c2",
        command: "cat src/a.ts",
        status: "completed",
        exitCode: 0,
      }),
      tokens("u2", 120, 220, 0),
      done("u2", change("c3", "completed")),
      tokens("u2", 130, 350, 0),
      item("u2", { type: "agentMessage", id: "c4" }),
      tokens("u2", 140, 490, 0),
      completed("u2"),
    ]).turns[1]!;
  const exactU2 = {
    completed: true,
    firstEdit: { tool: "fileChange" },
    discoveryBeforeFirstEdit: { read: 0, search: 0, list: 0, shellRead: 1, total: 1 },
    inputBeforeFirstEdit: { total: 250 },
    totalInput: { total: 390 },
    shareOfInputBeforeFirstEdit: 250 / 390,
    flags: [],
    missingReasons: [],
  };
  const windowMissingU2 = {
    completed: true,
    firstEdit: { tool: "fileChange" },
    discoveryBeforeFirstEdit: "MISSING",
    inputBeforeFirstEdit: "MISSING",
    totalInput: { total: 390 },
    shareOfInputBeforeFirstEdit: "MISSING",
  };
  const mcpCall = (server: string, tool: string) => ({
    type: "mcpToolCall",
    id: "d1",
    server,
    tool,
    status: "completed",
    arguments: {},
  });

  it("S2: a Codex subagent, an unknown tool or a hole in an earlier turn leaves later windows MISSING", () => {
    // Round-3 repro N01: the native subagent is spawned in u1 and nothing shows when it stops.
    const subagent: ReadonlyArray<ReadonlyArray<string>> = [
      [
        done("u1", {
          type: "subAgentActivity",
          id: "s0",
          kind: "started",
          agentThreadId: "child-1",
          agentPath: "/root/helper",
        }),
      ],
      [
        done("u1", {
          type: "collabAgentToolCall",
          id: "s1",
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: "t",
          receiverThreadIds: ["child-1"],
        }),
      ],
      [done("u1", mcpCall("github", "create_issue"))],
      [done("u1", mcpCall("t3-code-direct", "delegate_task"))],
      // R6 C11: no longer allowlisted.
      [done("u1", mcpCall("t3-code", "t3_thread_read"))],
      [
        done("u1", {
          type: "dynamicToolCall",
          id: "d2",
          tool: "browser_open",
          status: "completed",
        }),
      ],
    ];
    for (const u1 of subagent) {
      expect(codexLater(u1)).toMatchObject({
        ...windowMissingU2,
        flags: ["subagent_activity"],
        missingReasons: ["subagent_activity_before_first_edit"],
      });
    }
    // A summarised record that may have been such a call.
    expect(
      codexLater([
        summarisedLine("codex.app-server", {
          method: "item/started",
          params: { truncated: true, threadId: "t", turnId: "u1" },
        }),
      ]),
    ).toMatchObject({
      ...windowMissingU2,
      flags: [],
      missingReasons: ["subagent_activity_before_first_edit"],
    });
    // CONTROL: a finished command, a web search and a plan: 250 of 390.
    expect(
      codexLater([
        done("u1", {
          type: "commandExecution",
          id: "c0",
          command: "cat package.json",
          source: "unifiedExecStartup",
          processId: "42",
          status: "completed",
          exitCode: 0,
        }),
        done("u1", { type: "webSearch", id: "w0", query: "oldName" }),
        done("u1", { type: "plan", id: "p0", text: "Fix it." }),
      ]),
    ).toMatchObject(exactU2);
  });

  it("S2: a Codex command or terminal that outlives its item leaves later windows MISSING", () => {
    const background: ReadonlyArray<readonly [ReadonlyArray<string>, ReadonlyArray<string>]> = [
      // A command that never completes (turn_interrupt_mid_tool).
      [
        [
          item("u1", {
            type: "commandExecution",
            id: "b0",
            command: "npm run dev",
            source: "unifiedExecStartup",
            processId: "7",
          }),
        ],
        [],
      ],
      // Input written to a running session.
      [
        [
          done("u1", {
            type: "commandExecution",
            id: "b1",
            command: "q",
            source: "unifiedExecInteraction",
            processId: "7",
            status: "completed",
            exitCode: 0,
          }),
        ],
        [],
      ],
      [
        [
          codex("incoming", {
            method: "item/commandExecution/terminalInteraction",
            params: { threadId: "t", turnId: "u1", itemId: "b0", processId: "7", stdin: "q" },
          }),
        ],
        [],
      ],
      // The client asks to stop the thread's background terminals.
      [
        [],
        [
          codex("outgoing", {
            id: 30,
            method: "thread/backgroundTerminals/terminate",
            params: { threadId: "t", processId: "7" },
          }),
        ],
      ],
    ];
    for (const [u1, between] of background) {
      expect(codexLater(u1, between)).toMatchObject({
        ...windowMissingU2,
        flags: ["background_activity"],
        missingReasons: ["background_activity_before_first_edit"],
      });
    }
  });

  // Responses 100 (the first item), 120 (a read), 130 (file change c3), 140 (a message).
  const codexFirst = (first: Record<string, unknown>) =>
    measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", first),
      done("u1", first),
      tokens("u1", 100, 100, 0),
      done("u1", {
        type: "commandExecution",
        id: "c2",
        command: "cat src/a.ts",
        status: "completed",
        exitCode: 0,
      }),
      tokens("u1", 120, 220, 0),
      done("u1", change("c3", "completed")),
      tokens("u1", 130, 350, 0),
      item("u1", { type: "agentMessage", id: "c4" }),
      tokens("u1", 140, 490, 0),
      completed("u1"),
    ]).turns[0]!;

  it("S3: a Codex item the meter does not model before the first edit leaves the window MISSING", () => {
    for (const [first, name] of [
      [{ type: "imageView", id: "c1", path: "/repo/a.png" }, "imageView"],
      [{ type: "hookPrompt", id: "c1" }, "hookPrompt"],
      [{ type: "brandNewItem", id: "c1" }, "brandNewItem"],
      [
        { type: "dynamicToolCall", id: "c1", tool: "browser_open", status: "completed" },
        "dynamic:browser_open",
      ],
      [mcpCall("github", "create_issue"), "mcp:github/create_issue"],
    ] as const) {
      expect(codexFirst(first)).toMatchObject({
        firstEdit: { tool: "fileChange" },
        discoveryBeforeFirstEdit: "MISSING",
        otherToolsBeforeFirstEdit: { [name]: 1 },
        inputBeforeFirstEdit: "MISSING",
        totalInput: { total: 490 },
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["unknown_tool_before_first_edit"],
      });
    }
    // CONTROL: a web search (web_search fixture), a plan and reasoning: 350 of 490.
    for (const first of [
      { type: "webSearch", id: "c1", query: "oldName" },
      { type: "plan", id: "c1", text: "Rename it." },
      { type: "reasoning", id: "c1", summary: [] },
    ]) {
      expect(codexFirst(first)).toMatchObject({
        firstEdit: { tool: "fileChange" },
        discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
        inputBeforeFirstEdit: { total: 350 },
        shareOfInputBeforeFirstEdit: 350 / 490,
        missingReasons: [],
      });
    }
  });

  it("S4: a history change, an unmodelled method or a falling total: later responses are MISSING", () => {
    const baselineLost = {
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["turn_total_usage_missing", "usage_baseline_unknown"],
    };
    const out = (method: string, params: Record<string, unknown> = { threadId: "t" }) =>
      codex("outgoing", { id: 30, method, params });
    const inbound = (method: string) => codex("incoming", { method, params: { threadId: "t" } });
    for (const between of [
      [out("thread/revert", { threadId: "t", beforeTurnId: "u1" })],
      [inbound("thread/reverted")],
      [out("thread/rollback", { threadId: "t", numTurns: 1 })],
      [out("thread/compact/start")],
      [inbound("thread/compacted")],
      [out("thread/inject_items", { threadId: "t", items: [] })],
      [inbound("brand/newNotification")],
      [out("brand/newRequest")],
    ]) {
      expect(codexLater([], between)).toMatchObject(baselineLost);
    }
    // A compaction item in u1.
    expect(codexLater([done("u1", { type: "contextCompaction", id: "k1" })])).toMatchObject(
      baselineLost,
    );
    // CONTROL: methods the meter models as harmless: 250 of 390.
    expect(
      codexLater(
        [],
        [
          codex("incoming", { method: "account/updated", params: {} }),
          codex("incoming", {
            method: "thread/name/updated",
            params: { threadId: "t", name: "x" },
          }),
          out("thread/read"),
          out("thread/turns/list"),
          codex("outgoing", { id: 31, method: "config/read", params: {} }),
        ],
      ),
    ).toMatchObject(exactU2);

    // A total that falls: the thread's baseline is unknown from there on.
    const fallen = measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", { type: "commandExecution", id: "c1", command: "cat a.ts" }),
      tokens("u1", 100, 100, 0),
      done("u1", change("c2", "completed")),
      tokens("u1", 50, 80, 0),
      item("u1", { type: "agentMessage", id: "m" }),
      tokens("u1", 30, 110, 0),
      completed("u1"),
    ]).turns[0]!;
    expect(fallen).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(fallen.missingReasons).toContain("usage_baseline_unknown");
  });

  it("S4: a revert, then the prompt sent again (round-3 repro v1): the retry's usage is MISSING", () => {
    // a1 answers (100). b1 runs a command (120: 220) and is interrupted. With the revert, the
    // thread total goes back to 100 and the retry c1's first response (120) brings it to 220
    // again, which round 3 skipped as a repeat. Without it (v1c), c1 is 120, 130, 140.
    const retry = (revert: boolean) =>
      measureDiscovery([
        ...turnStart("Respond with exactly: ready", "a1"),
        item("a1", { type: "agentMessage", id: "ma" }),
        tokens("a1", 100, 100, 0),
        completed("a1"),
        ...turnStart("Fix the parser bug.", "b1", 8),
        item("b1", { type: "commandExecution", id: "cb", command: "rg -n parse src" }),
        tokens("b1", 120, 220, 0),
        codex("incoming", {
          method: "turn/completed",
          params: { threadId: "t", turn: { id: "b1", status: "interrupted" } },
        }),
        done("b1", {
          type: "commandExecution",
          id: "cb",
          command: "rg -n parse src",
          status: "failed",
          exitCode: 130,
        }),
        ...(revert
          ? [
              codex("outgoing", {
                id: 9,
                method: "thread/revert",
                params: { threadId: "t", beforeTurnId: "b1" },
              }),
              codex("incoming", { method: "thread/reverted", params: { threadId: "t" } }),
            ]
          : []),
        ...turnStart("Fix the parser bug.", "c1", 10),
        done("c1", {
          type: "commandExecution",
          id: "cc",
          command: "rg -n parse src",
          status: "completed",
          exitCode: 0,
        }),
        tokens("c1", 120, revert ? 220 : 340, 0),
        done("c1", change("ec", "completed", "/repo/src/parse.ts")),
        tokens("c1", 130, revert ? 350 : 470, 0),
        item("c1", { type: "agentMessage", id: "mc" }),
        tokens("c1", 140, revert ? 490 : 610, 0),
        completed("c1"),
      ]).turns[2]!;
    expect(retry(true)).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(retry(true).missingReasons).toContain("usage_baseline_unknown");
    expect(retry(false)).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: { total: 250 },
      totalInput: { total: 390 },
      shareOfInputBeforeFirstEdit: 250 / 390,
      missingReasons: [],
    });
  });

  it("S4: the same total again is a repeat only in the turn-start replay shape", () => {
    // thread_fork_native_prior_turn: right after a turn starts and the prompt is echoed, before
    // any model output, the thread's last update comes again (its total and last both equal).
    const replay = (u2Start: ReadonlyArray<string>, u2Middle: ReadonlyArray<string> = []) =>
      measureDiscovery([
        ...turnStart("Start the work.", "u1"),
        item("u1", { type: "agentMessage", id: "a1" }),
        tokens("u1", 100, 100, 0),
        completed("u1"),
        ...turnStart("Fix src/a.ts.", "u2", 8),
        done("u2", { type: "userMessage", id: "um", content: [] }),
        ...u2Start,
        done("u2", {
          type: "commandExecution",
          id: "c2",
          command: "cat src/a.ts",
          status: "completed",
          exitCode: 0,
        }),
        tokens("u2", 120, 220, 0),
        ...u2Middle,
        done("u2", change("c3", "completed")),
        tokens("u2", 130, 350, 0),
        item("u2", { type: "agentMessage", id: "c4" }),
        tokens("u2", 140, 490, 0),
        completed("u2"),
      ]).turns[1]!;
    expect(replay([tokens("u2", 100, 100, 0)])).toMatchObject(exactU2);
    // In the middle of a turn, or with another last: a response that cannot be read.
    for (const turn of [
      replay([], [tokens("u2", 120, 220, 0)]),
      replay([tokens("u2", 60, 100, 0)]),
    ]) {
      expect(turn).toMatchObject({
        inputBeforeFirstEdit: "MISSING",
        totalInput: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
      });
      expect(turn.missingReasons).toContain("usage_total_mismatch");
    }
  });

  it("S7: Codex edit targets: apply_patch file lines, move_path and every target inside", () => {
    const patch = (...files: string[]) => ({
      type: "dynamicToolCall",
      id: "c1",
      tool: "apply_patch",
      status: "completed",
      input: [
        "*** Begin Patch",
        ...files.map((file) => `*** Update File: ${file}`),
        "*** End Patch",
      ].join("\n"),
    });
    const changes = (...paths: ReadonlyArray<readonly [string, string | null]>) => ({
      type: "fileChange",
      id: "c1",
      status: "completed",
      changes: paths.map(([path, to]) => ({
        path,
        kind: { type: "update", move_path: to },
        diff: "",
      })),
    });
    // Every target inside: c1 is the first edit, 100 of 490.
    for (const first of [
      patch("/repo/src/a.ts", "/repo/src/b.ts"),
      changes(["/repo/src/a.ts", "/repo/src/b.ts"]),
      changes(["/repo/src/a.ts", null], ["/repo/src/b.ts", null]),
    ]) {
      expect(codexFirst(first)).toMatchObject({
        firstEdit: { tool: first.type === "fileChange" ? "fileChange" : "apply_patch" },
        inputBeforeFirstEdit: { total: 100 },
        shareOfInputBeforeFirstEdit: 100 / 490,
        missingReasons: [],
      });
    }
    // Every target outside: listed; c3 is the first edit, 350 of 490.
    expect(codexFirst(patch("/tmp/a.ts", "/tmp/b.ts"))).toMatchObject({
      firstEdit: { tool: "fileChange" },
      outsideWorkspaceEdits: [{ tool: "apply_patch", paths: ["/tmp/a.ts", "/tmp/b.ts"] }],
      inputBeforeFirstEdit: { total: 350 },
      missingReasons: [],
    });
    // Some inside and some outside, a move out of the workspace, or a move into it: unknown.
    for (const first of [
      patch("/repo/src/a.ts", "/tmp/a.ts"),
      changes(["/repo/src/a.ts", null], ["/tmp/b.ts", null]),
      changes(["/repo/src/a.ts", "/tmp/a.ts"]),
      changes(["/tmp/a.ts", "/repo/src/a.ts"]),
    ]) {
      expect(codexFirst(first)).toMatchObject({
        firstEdit: { tool: "fileChange" },
        attemptedEditsBeforeFirstEdit: [{ outcome: "succeeded", target: "unknown" }],
        outsideWorkspaceEdits: [],
        inputBeforeFirstEdit: "MISSING",
        missingReasons: ["edit_target_unknown"],
      });
    }
  });

  it("S7: Codex plan output and a collab call on their own", () => {
    // M6: a plan item after the last update, with none after it, is a response without usage.
    const planned = (tail: ReadonlyArray<string>) =>
      measureDiscovery([
        ...turnStart("Edit it.", "u1"),
        item("u1", { type: "commandExecution", id: "c1", command: "cat a.ts" }),
        tokens("u1", 100, 100, 0),
        done("u1", change("c2", "completed")),
        tokens("u1", 50, 150, 0),
        item("u1", { type: "plan", id: "p" }),
        ...tail,
        completed("u1"),
      ]).turns[0]!;
    expect(planned([])).toMatchObject({
      inputBeforeFirstEdit: { total: 150 },
      totalInput: "MISSING",
      missingReasons: ["response_usage_missing", "turn_total_usage_missing"],
    });
    expect(planned([tokens("u1", 30, 180, 0)])).toMatchObject({
      totalInput: { total: 180 },
      shareOfInputBeforeFirstEdit: 150 / 180,
      missingReasons: [],
    });
    // M4: a collab call alone, with no child thread's records in the log.
    expect(
      codexFirst({ type: "collabAgentToolCall", id: "c1", tool: "wait", status: "completed" }),
    ).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      flags: ["subagent_activity"],
      missingReasons: ["subagent_activity_before_first_edit"],
    });
  });

  it("S7 M5: an answer in a new app-server session never reaches an earlier session's request", () => {
    // Session 1's turn u1 asks to approve f1 and its process stops: no answer, no final status.
    // Session 2 (initialize) reuses request id 0 for a request the log cannot read, and declines.
    const session = (restart: boolean) =>
      measureDiscovery([
        ...turnStart("Edit it.", "u1"),
        item("u1", change("f1", "inProgress")),
        approval(0, "u1", "f1"),
        tokens("u1", 100, 100, 0),
        ...(restart
          ? [
              codex("outgoing", { id: 0, method: "initialize", params: {} }),
              ...turnStart("Write the big file.", "u2", 3),
              unreadableLine,
            ]
          : []),
        decision(0, "decline"),
      ]).turns[0]!;
    expect(session(true).attemptedEditsBeforeFirstEdit).toEqual([
      { tool: "fileChange", outcome: "unknown" },
    ]);
    // CONTROL: in the same session the decline answers f1's request.
    expect(session(false).attemptedEditsBeforeFirstEdit).toEqual([
      { tool: "fileChange", outcome: "denied" },
    ]);
  });
});

// R3 meter fix round 5: a turn Codex starts itself, and a PowerShell here-string's closing line.
describe("R4 round 5: server-started turns and here-string closers", () => {
  // A turn/started with no turn/start waiting for it: a turn Codex starts itself, as a /goal
  // continuation does (CodexAdapter's goalHolds), on the client's own thread.
  const turnStarted = (turnId: string) =>
    codex("incoming", { method: "turn/started", params: { threadId: "t", turn: { id: turnId } } });
  const message = (id: string) => ({ type: "agentMessage", id, text: "Done." });
  const read = (id: string) => ({
    type: "commandExecution",
    id,
    command: "cat src/a.ts",
    status: "completed",
    exitCode: 0,
  });
  // Probe G03's shape: u1 (a message: 100); the server's turn g1 (its given items, then a message:
  // 100); then u2: a read (120), the file change (130), a message (140): 250 of 390 when exact.
  const afterServerTurn = (g1: ReadonlyArray<string>) =>
    measureDiscovery([
      ...turnStart("Finish the parser refactor.", "u1"),
      item("u1", message("m1")),
      tokens("u1", 100, 100, 0),
      completed("u1"),
      turnStarted("g1"),
      ...g1,
      item("g1", message("mg")),
      tokens("g1", 100, 200, 0),
      completed("g1"),
      ...turnStart("Now fix src/a.ts.", "u2", 8),
      done("u2", read("c2")),
      tokens("u2", 120, 320, 0),
      done("u2", change("c3", "completed")),
      tokens("u2", 130, 450, 0),
      item("u2", message("c4")),
      tokens("u2", 140, 590, 0),
      completed("u2"),
    ]).turns;
  const exactU2 = {
    completed: true,
    deliveredTextChars: "Now fix src/a.ts.".length,
    firstEdit: { tool: "fileChange" },
    discoveryBeforeFirstEdit: { read: 0, search: 0, list: 0, shellRead: 1, total: 1 },
    inputBeforeFirstEdit: { total: 250 },
    totalInput: { total: 390 },
    shareOfInputBeforeFirstEdit: 250 / 390,
    flags: [],
    missingReasons: [],
  };
  const windowMissingU2 = {
    completed: true,
    deliveredTextChars: "Now fix src/a.ts.".length,
    firstEdit: { tool: "fileChange" },
    discoveryBeforeFirstEdit: "MISSING",
    inputBeforeFirstEdit: "MISSING",
    totalInput: { total: 390 },
    shareOfInputBeforeFirstEdit: "MISSING",
  };

  it("a turn the server starts itself is not reported, and its items count toward later turns", () => {
    // Probes G01 and G03: g1 spawns a native subagent and does not wait for it; or calls an MCP
    // tool that is not allowlisted.
    const agents: ReadonlyArray<ReadonlyArray<string>> = [
      [
        done("g1", {
          type: "subAgentActivity",
          id: "s0",
          kind: "started",
          agentThreadId: "child-1",
          agentPath: "/root/helper",
        }),
        done("g1", {
          type: "collabAgentToolCall",
          id: "s1",
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: "t",
          receiverThreadIds: ["child-1"],
        }),
      ],
      [
        done("g1", {
          type: "mcpToolCall",
          id: "d1",
          server: "github",
          tool: "create_issue",
          status: "completed",
          arguments: {},
        }),
      ],
    ];
    for (const g1 of agents) {
      const turns = afterServerTurn(g1);
      expect(turns).toHaveLength(2);
      expect(turns[1]).toMatchObject({
        ...windowMissingU2,
        flags: ["subagent_activity"],
        missingReasons: ["subagent_activity_before_first_edit"],
      });
    }
    // Probe G02: g1 starts a dev server whose item never completes; or writes to a running session.
    const background: ReadonlyArray<ReadonlyArray<string>> = [
      [
        item("g1", {
          type: "commandExecution",
          id: "b0",
          command: "npm run dev",
          source: "unifiedExecStartup",
          processId: "4242",
          status: "inProgress",
        }),
      ],
      [
        done("g1", {
          type: "commandExecution",
          id: "b1",
          command: "q",
          source: "unifiedExecInteraction",
          processId: "4242",
          status: "completed",
          exitCode: 0,
        }),
      ],
    ];
    for (const g1 of background) {
      expect(afterServerTurn(g1)[1]).toMatchObject({
        ...windowMissingU2,
        flags: ["background_activity"],
        missingReasons: ["background_activity_before_first_edit"],
      });
    }
    // A summarised item start in g1 may have been such a call (possible, so unflagged).
    expect(
      afterServerTurn([
        summarisedLine("codex.app-server", {
          method: "item/started",
          params: { truncated: true, threadId: "t", turnId: "g1" },
        }),
      ])[1],
    ).toMatchObject({
      ...windowMissingU2,
      flags: [],
      missingReasons: ["subagent_activity_before_first_edit"],
    });
    // A compaction in g1: the thread's usage baseline is unknown from there on (S4).
    expect(afterServerTurn([done("g1", { type: "contextCompaction", id: "k0" })])[1]).toMatchObject(
      {
        firstEdit: { tool: "fileChange" },
        discoveryBeforeFirstEdit: { total: 1 },
        inputBeforeFirstEdit: "MISSING",
        totalInput: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["turn_total_usage_missing", "usage_baseline_unknown"],
      },
    );
    // CONTROL (probe G06): g1 reads and searches the web. g1 is not reported; u2 is 250 of 390.
    const control = afterServerTurn([
      done("g1", read("c0")),
      done("g1", { type: "webSearch", id: "w0", query: "parser" }),
    ]);
    expect(control).toHaveLength(2);
    expect(control[1]).toMatchObject(exactU2);
  });

  // The client's turn/start for u2 (request 8) waits for its answer when a turn/started arrives,
  // which is taken for it. That turn reads (120), edits (130) and answers (140): 250 of 390.
  const raced = (reply: ReadonlyArray<string>) =>
    measureDiscovery([
      ...turnStart("Finish the parser refactor.", "u1"),
      item("u1", message("m1")),
      tokens("u1", 100, 100, 0),
      completed("u1"),
      codex("outgoing", {
        id: 8,
        method: "turn/start",
        params: {
          threadId: "t",
          cwd: "/repo",
          input: [{ type: "text", text: "Now fix src/a.ts." }],
        },
      }),
      turnStarted("g1"),
      done("g1", read("c2")),
      tokens("g1", 120, 220, 0),
      done("g1", change("c3", "completed")),
      tokens("g1", 130, 350, 0),
      item("g1", message("c4")),
      tokens("g1", 140, 490, 0),
      ...reply,
      completed("g1"),
    ]).turns;
  const answer = (value: Record<string, unknown>) => [codex("incoming", { id: 8, ...value })];

  it("a turn/started taken for a waiting turn/start is unknown when the answer names another turn", () => {
    // The answer names u2, or is an error: the turn taken was not the client's (a goal turn
    // Codex started in between), so which turn the client's message started is not known.
    for (const reply of [
      answer({ result: { turn: { id: "u2", status: "inProgress", items: [] } } }),
      answer({ error: { code: -32600, message: "A turn is already running." } }),
    ]) {
      const turns = raced(reply);
      expect(turns).toHaveLength(2);
      expect(turns[1]).toMatchObject({
        completed: false,
        firstEdit: null,
        discoveryBeforeFirstEdit: "MISSING",
        inputBeforeFirstEdit: "MISSING",
        totalInput: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["turn_boundary_unknown"],
      });
    }
    // CONTROL: the answer names the turn taken, or (as in the Director's repro and the turnStart
    // helper here) there is no answer: the turn is the client's, 250 of 390.
    for (const reply of [answer({ result: { turn: { id: "g1", status: "inProgress" } } }), []]) {
      expect(raced(reply)[1]).toMatchObject(exactU2);
    }
  });

  it("a turn/start answered with an error starts no turn, so a later turn/started is not its own", () => {
    // The client's turn/start (request 8) is refused; then Codex starts goal turn g1 itself.
    const turns = (refused: boolean) =>
      measureDiscovery([
        ...turnStart("Finish the parser refactor.", "u1"),
        item("u1", message("m1")),
        tokens("u1", 100, 100, 0),
        completed("u1"),
        codex("outgoing", {
          id: 8,
          method: "turn/start",
          params: {
            threadId: "t",
            cwd: "/repo",
            input: [{ type: "text", text: "Now fix src/a.ts." }],
          },
        }),
        ...(refused
          ? answer({ error: { code: -32600, message: "A turn is already running." } })
          : []),
        turnStarted("g1"),
        done("g1", read("c2")),
        tokens("g1", 120, 220, 0),
        done("g1", change("c3", "completed")),
        tokens("g1", 130, 350, 0),
        completed("g1"),
      ]).turns;
    // Refused: g1 is the server's turn, not reported; only u1 is.
    expect(turns(true)).toHaveLength(1);
    // CONTROL: with no answer, g1 is taken for the waiting turn/start (the shape the recorded
    // fixtures never show; see BASIS).
    expect(turns(false)).toHaveLength(2);
  });

  // PowerShell ends a here-string at the first line that starts with its closing '@ or "@; the
  // rest of that line is code. Probes P01-P05, and verifier 2's V3 and V4.
  const hereStrings: ReadonlyArray<readonly [string, string]> = [
    // P01-P03: the closing line goes on with a pipe, a redirect or another statement.
    [
      `pwsh -Command "echo @'\nexport const a = 2;\n'@ | Set-Content -Path src\\a.ts"`,
      "unclassified",
    ],
    [`pwsh -Command "echo @'\nexport const a = 2;\n'@ > src\\a.ts"`, "unclassified"],
    [`pwsh -Command "echo @'\nnotes\n'@; Remove-Item src\\b.ts"`, "unclassified"],
    // V3: a double-quoted here-string.
    [`pwsh -Command 'echo @"\nexport const a = 2;\n"@ | Set-Content src\\a.ts'`, "unclassified"],
    // A read before the opener, and a closing line with only blanks after the delimiter.
    [`pwsh -Command "Get-ChildItem src; echo @'\nx\n'@ | Out-File src\\a.ts"`, "unclassified"],
    [`pwsh -Command "Get-Content src\\a.ts; echo @'\nx\n'@ "`, "unclassified"],
    // P05: no command before the opener.
    [`pwsh -Command "@'\nexport const a = 2;\n'@ | Set-Content -Path src\\a.ts"`, "unclassified"],
    // CONTROL (P04, V4): a closing line that is exactly the delimiter ends the body, and the
    // command is what is around it.
    [`pwsh -Command "Set-Content -Path src\\a.ts -Value @'\nexport const a = 2;\n'@"`, "write"],
    [`pwsh -Command "echo @'\nx\n'@\nSet-Content -Path src\\a.ts -Value y"`, "write"],
    [`pwsh -Command "Select-String -Path src\\a.ts -Pattern @'\nfoo\n'@"`, "read"],
    // A body line with the delimiter later in it is still data.
    [`pwsh -Command "Select-String -Path src\\a.ts -Pattern @'\nx '@ y\n'@"`, "read"],
  ];
  it.each(hereStrings)("here-string: %j is %s", (command, expected) => {
    expect(classifyShellCommand(command, "/repo")).toBe(expected);
  });

  it("a here-string whose closing line goes on is unclassified, on Codex and in Claude's PowerShell", () => {
    const p01 = "echo @'\nexport const a = 2;\n'@ | Set-Content -Path src\\a.ts";
    const p04 = "Set-Content -Path src\\a.ts -Value @'\nexport const a = 2;\n'@";
    const pattern = "Select-String -Path src\\a.ts -Pattern @'\nfoo\n'@";
    // Codex reports the script inside pwsh -Command, as probes P01-P05 do. c1 runs it (100),
    // the file change follows (50): 150 of 150 when exact.
    const wrap = (script: string) =>
      `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command "${script.replaceAll("\\", "\\\\")}"`;
    const codexTurn = (script: string) =>
      measureDiscovery([
        ...turnStart("Write it.", "u1", 7, "C:\\repo"),
        done("u1", {
          type: "commandExecution",
          id: "c1",
          command: wrap(script),
          cwd: "C:\\repo",
          status: "completed",
          exitCode: 0,
        }),
        tokens("u1", 100, 100, 0),
        done("u1", change("c2", "completed", "C:\\repo\\src\\a.ts")),
        tokens("u1", 50, 150, 0),
        completed("u1"),
      ]).turns[0]!;
    // Claude's PowerShell tool runs the script as written. m1 runs it, m2 edits, m3 answers: 2 of 3.
    const claudeTurn = (script: string) =>
      measureDiscovery([
        init(),
        offer("Write it."),
        assistant("m1", usage(1, 0, 0), [use("p", "PowerShell", { command: script })]),
        toolResult("p"),
        assistant("m2", usage(1, 0, 0), [edit("e")]),
        toolResult("e"),
        assistant("m3", usage(1, 0, 0), [say("Done.")]),
        result(usage(3, 0, 0)),
      ]).turns[0]!;
    for (const turn of [codexTurn(p01), claudeTurn(p01)]) {
      expect(turn).toMatchObject({
        discoveryBeforeFirstEdit: "MISSING",
        unclassifiedShellBeforeFirstEdit: 1,
        shellWritesBeforeFirstEdit: [],
        inputBeforeFirstEdit: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
        missingReasons: ["unclassified_shell_before_first_edit"],
      });
    }
    // CONTROL (P04): the closing line is the delimiter alone; Set-Content is a shell write.
    expect(codexTurn(p04)).toMatchObject({
      shellWritesBeforeFirstEdit: [{ command: wrap(p04), outcome: "succeeded" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["shell_write_before_first_edit"],
    });
    expect(claudeTurn(p04)).toMatchObject({
      shellWritesBeforeFirstEdit: [{ command: p04, outcome: "succeeded" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["shell_write_before_first_edit"],
    });
    // CONTROL: a read whose here-string closes alone on its line stays exact.
    expect(codexTurn(pattern)).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 150 },
      totalInput: { total: 150 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
    expect(claudeTurn(pattern)).toMatchObject({
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 2 },
      totalInput: { total: 3 },
      shareOfInputBeforeFirstEdit: 2 / 3,
      missingReasons: [],
    });
  });
});

// R3 closure (fix round 6, R6-closure-decisions.md): C1-C11 each turn a false exact value into
// MISSING with a reason; C12 is a yield fix. The last tests pin rules no test pinned before.
describe("R3 closure: C1-C12 and the rules they pin", () => {
  const boundaryUnknown = {
    completed: false,
    firstEdit: null,
    discoveryBeforeFirstEdit: "MISSING",
    inputBeforeFirstEdit: "MISSING",
    totalInput: "MISSING",
    shareOfInputBeforeFirstEdit: "MISSING",
    missingReasons: ["turn_boundary_unknown"],
  };
  const lifecycle = (state: string) =>
    claude("incoming", { type: "command_lifecycle", command_uuid: "uP", state });
  const originResult = (counts: unknown, origin: unknown) =>
    claude("incoming", {
      type: "result",
      subtype: "success",
      usage: counts,
      permission_denials: [],
      ...(origin === undefined ? {} : { origin }),
    });
  const bash = (command: string) => use("a", "Bash", { command });
  // Claude: m1 makes the call, answered by the given records; m2 reads src/a.ts; m3 edits it. One
  // response each, and the result is 3: 3 of 3 when exact.
  const claudeCall = (call: unknown, answer: ReadonlyArray<string>) =>
    measureDiscovery([
      init(),
      offer("Rename oldName to newName."),
      assistant("m1", usage(1, 0, 0), [call]),
      ...answer,
      assistant("m2", usage(1, 0, 0), [use("b", "Read", { file_path: "/repo/src/a.ts" })]),
      toolResult("b"),
      assistant("m3", usage(1, 0, 0), [edit("c")]),
      toolResult("c"),
      result(usage(3, 0, 0)),
    ]).turns[0]!;
  const exact3 = {
    completed: true,
    firstEdit: { tool: "Edit" },
    inputBeforeFirstEdit: { total: 3 },
    totalInput: { total: 3 },
    shareOfInputBeforeFirstEdit: 1,
    missingReasons: [],
  };
  // The window MISSING for one reason; the turn total, 3, stands.
  const claudeMissing = (reason: string) => ({
    completed: true,
    firstEdit: { tool: "Edit" },
    discoveryBeforeFirstEdit: "MISSING",
    inputBeforeFirstEdit: "MISSING",
    totalInput: { total: 3 },
    shareOfInputBeforeFirstEdit: "MISSING",
    missingReasons: [reason],
  });
  const read = (id: string) => ({
    type: "commandExecution",
    id,
    command: "cat src/a.ts",
    status: "completed",
    exitCode: 0,
  });
  const ran = (id: string, command: string) => ({
    type: "commandExecution",
    id,
    command,
    status: "completed",
    exitCode: 0,
  });
  // Codex: the first item (100), a read (120), the file change c3 (130), a message (140): 350 of
  // 490 when exact.
  const codexFirst = (first: Record<string, unknown>) =>
    measureDiscovery([
      ...turnStart("Edit it.", "u1"),
      item("u1", first),
      done("u1", first),
      tokens("u1", 100, 100, 0),
      done("u1", read("c2")),
      tokens("u1", 120, 220, 0),
      done("u1", change("c3", "completed")),
      tokens("u1", 130, 350, 0),
      item("u1", { type: "agentMessage", id: "c4" }),
      tokens("u1", 140, 490, 0),
      completed("u1"),
    ]).turns[0]!;
  const codexExact = {
    completed: true,
    firstEdit: { tool: "fileChange" },
    discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
    inputBeforeFirstEdit: { total: 350 },
    totalInput: { total: 490 },
    shareOfInputBeforeFirstEdit: 350 / 490,
    missingReasons: [],
  };
  const codexMissing = (reason: string) => ({
    completed: true,
    firstEdit: { tool: "fileChange" },
    discoveryBeforeFirstEdit: "MISSING",
    inputBeforeFirstEdit: "MISSING",
    totalInput: { total: 490 },
    shareOfInputBeforeFirstEdit: "MISSING",
    missingReasons: [reason],
  });
  // Codex reports a PowerShell script inside pwsh -Command "…", as probes H06 and H07 do.
  const pwsh = (script: string) =>
    `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command "${script}"`;

  const c1: ReadonlyArray<readonly [string, string]> = [
    // An unquoted delimiter: bash runs $( … ) and backticks in the body (probes h1-h4, H01-H03).
    [
      "cat <<EOF\nRelease notes (legacy module removed: $(rm -f src/legacy.ts))\nEOF",
      "unclassified",
    ],
    ["cat <<EOF\n## Release notes\nRun `npm run build` before tagging.\nEOF", "unclassified"],
    ["grep -c TODO <<EOF\n$(git checkout -- src/a.ts)\nTODO: tidy\nEOF", "unclassified"],
    ['bash -c "cat <<EOF\nlegacy removed: $(rm -f src/legacy.ts)\nEOF"', "unclassified"],
    ['/bin/bash -lc "cat <<EOF\nrun \\`rm -f src/b.ts\\` again\nEOF"', "unclassified"],
    // The shell that runs a bash wrapper substitutes $( … ) and backticks in its double quotes
    // first, a quoted inner delimiter or inner single quotes notwithstanding (verifier variant).
    ["bash -lc \"cat <<'EOF'\n$(rm -f src/legacy.ts)\nEOF\"", "unclassified"],
    ["bash -c \"echo '$(rm -f src/legacy.ts)'\"", "unclassified"],
    // An expandable here-string runs $( … ) and $var.method() in its body; ` escapes (h5, H06).
    ["pwsh -Command 'echo @\"\nLegacy removed: $(Remove-Item src/legacy.ts)\n\"@'", "unclassified"],
    ["pwsh -Command 'echo @\"\nItem: $file.Delete()\n\"@'", "unclassified"],
    ["pwsh -Command 'echo @\"\nTab:`tdone\n\"@'", "unclassified"],
    [pwsh('echo @\\"\nRemoved: $(Remove-Item src\\\\b.ts)\n\\"@'), "unclassified"],
    // CONTROL (c1, c2, H04, H07): a quoted delimiter and a literal here-string keep their bodies
    // as data; a pwsh wrapper's double quotes are no POSIX shell's.
    ["cat <<'EOF'\nRelease notes (legacy module removed: $(rm -f src/legacy.ts))\nEOF", "neutral"],
    ['cat <<"EOF"\nRun `npm run build` before tagging.\nEOF', "neutral"],
    ["/bin/bash -lc \"cat <<'EOF'\nrun \\`rm -f src/b.ts\\` again\nEOF\"", "neutral"],
    [pwsh("echo @'\nRemoved: $(Remove-Item src\\\\b.ts)\n'@"), "neutral"],
  ];
  it.each(c1)("C1: %j is %s", (command, expected) => {
    expect(classifyShellCommand(command, "/repo")).toBe(expected);
  });

  it('C1: command substitution in an unquoted heredoc or an @"…"@ body leaves the window MISSING', () => {
    // Probes h1 (Bash) and h5 (PowerShell); c1 and c2 are their controls.
    const h1 = "cat <<EOF\nRelease notes (legacy module removed: $(rm -f src/legacy.ts))\nEOF";
    const h5 = 'echo @"\nLegacy removed: $(Remove-Item src/legacy.ts)\n"@';
    for (const call of [bash(h1), use("a", "PowerShell", { command: h5 })]) {
      expect(claudeCall(call, [toolResult("a")])).toMatchObject({
        ...claudeMissing("unclassified_shell_before_first_edit"),
        unclassifiedShellBeforeFirstEdit: 1,
      });
    }
    const c1Bash = h1.replace("<<EOF", "<<'EOF'");
    const c2Pwsh = h5.replace('@"', "@'").replace('"@', "'@");
    for (const call of [bash(c1Bash), use("a", "PowerShell", { command: c2Pwsh })]) {
      expect(claudeCall(call, [toolResult("a")])).toMatchObject({
        ...exact3,
        discoveryBeforeFirstEdit: { read: 1, total: 1 },
      });
    }
    // Probes H01 and H06 (Codex); H07 is the control.
    for (const command of [
      '/bin/bash -lc "cat <<EOF\nrun \\`rm -f src/b.ts\\` again\nEOF"',
      pwsh('echo @\\"\nRemoved: $(Remove-Item src\\\\b.ts)\n\\"@'),
    ]) {
      expect(codexFirst(ran("c1", command))).toMatchObject(
        codexMissing("unclassified_shell_before_first_edit"),
      );
    }
    expect(
      codexFirst(ran("c1", pwsh("echo @'\nRemoved: $(Remove-Item src\\\\b.ts)\n'@"))),
    ).toMatchObject(codexExact);
  });

  const c2: ReadonlyArray<readonly [string, string]> = [
    // getopt_long and git accept a long option's prefix (probes t3-t5 and A01).
    ["sort --o=src/order.txt src/order.txt", "write"],
    ["sort --out=src/a.ts src/a.ts", "write"],
    ["sort --outp=src/order.txt src/order.txt", "write"],
    ["tree --outp out.txt", "write"],
    ["diff --outp=out.txt src/a.ts src/b.ts", "write"],
    ["git diff --out=x.patch", "write"],
    ["sed --in=.bak s/a/b/ src/a.ts", "write"],
    ["file --comp -m src/x.magic", "write"],
    ["git grep --open=touch -l TODO", "unclassified"],
    ["git grep --open-files=vim TODO", "unclassified"],
    ["rg --pre-g '*.gz' foo", "unclassified"],
    ["rg --pr=zcat foo", "unclassified"],
    // sort --compress-program runs a program of its choosing.
    ["sort --compress-program=gzip src/a.ts", "unclassified"],
    ["sort --comp=gzip src/a.ts", "unclassified"],
    // CONTROL: long options that are no prefix of one that writes or runs a program.
    ["git log --oneline -5", "read"],
    ["git grep --or -e a -e b", "read"],
    ["rg --pretty foo src", "read"],
    ["sort --unique src/words.txt", "read"],
  ];
  it.each(c2)("C2: %j is %s", (command, expected) => {
    expect(classifyShellCommand(command, "/repo")).toBe(expected);
  });

  it("C2: an abbreviated writing option on a reader leaves the window MISSING", () => {
    const t3 = "sort --o=src/order.txt src/order.txt";
    expect(claudeCall(bash(t3), [toolResult("a")])).toMatchObject({
      ...claudeMissing("shell_write_before_first_edit"),
      shellWritesBeforeFirstEdit: [{ command: t3, outcome: "succeeded" }],
    });
    expect(codexFirst(ran("c1", '/bin/bash -lc "sort --out=src/a.ts src/a.ts"'))).toMatchObject(
      codexMissing("shell_write_before_first_edit"),
    );
  });

  const c3: ReadonlyArray<readonly [string, string]> = [
    // >&word with a word that is not a descriptor number or - writes to that file (probe t1), as
    // do &>word and >|word.
    ["grep -rn TODO src >&1.log", "write"],
    ["grep -rn TODO src >&2x", "write"],
    ["grep -rn TODO src >& out.txt", "write"],
    ["grep -rn TODO src &>out.txt", "write"],
    ["grep -rn TODO src >| out.txt", "write"],
    // An escaped \<< is no heredoc: the lines after it run (probe t2).
    ["echo \\<<EOF\nrm -f src/legacy.ts\nEOF", "unclassified"],
    // exit, return and logout (PowerShell: exit, return, throw) may stop the script before a
    // later command runs (probe E01).
    ["exit 0 && cat > src/a.ts <<'EOF'\nx\nEOF", "unclassified"],
    ["ls src && return 0", "unclassified"],
    ["logout", "unclassified"],
    ['pwsh -Command "Get-Content src/a.ts; exit 1; Remove-Item src/b.ts"', "unclassified"],
    ["pwsh -Command \"throw 'stop'; Remove-Item src/b.ts\"", "unclassified"],
    // CONTROL: a descriptor duplicated or closed, and exit as an argument.
    ["grep -rn TODO src 2>&1", "read"],
    ["grep -rn TODO src >&2", "read"],
    ["grep -rn TODO src 2>&-", "read"],
    ["grep -rn exit src", "read"],
  ];
  it.each(c3)("C3: %j is %s", (command, expected) => {
    expect(classifyShellCommand(command, "/repo")).toBe(expected);
  });

  it("C3: a >&word write, an escaped heredoc marker or an exit before the edit: MISSING", () => {
    const t1 = "grep -rn TODO src >&1.log";
    expect(claudeCall(bash(t1), [toolResult("a")])).toMatchObject({
      ...claudeMissing("shell_write_before_first_edit"),
      shellWritesBeforeFirstEdit: [{ command: t1, outcome: "succeeded" }],
    });
    expect(
      claudeCall(bash("echo \\<<EOF\nrm -f src/legacy.ts\nEOF"), [toolResult("a")]),
    ).toMatchObject(claudeMissing("unclassified_shell_before_first_edit"));
    // Probe E01: the heredoc never runs, so it is no confirmed first edit.
    expect(
      codexFirst(ran("c1", "/bin/bash -lc \"exit 0 && cat > src/a.ts <<'EOF'\nx\nEOF\"")),
    ).toMatchObject(codexMissing("unclassified_shell_before_first_edit"));
  });

  it("C4: the cross-call directory tracker reads tokens, and a sourced script may change directory", () => {
    // Probe s6d: m1 runs the given command, m2 writes ../CHANGELOG.md (outside /repo when the
    // directory is the workspace), m3 edits src/a.ts; the result is 3.
    const relativeAfter = (first: unknown) =>
      measureDiscovery([
        init(),
        offer("Note it in the changelog."),
        assistant("m1", usage(1, 0, 0), [first]),
        toolResult("a", false, ""),
        assistant("m2", usage(1, 0, 0), [edit("w", "Write", "../CHANGELOG.md")]),
        toolResult("w"),
        assistant("m3", usage(1, 0, 0), [edit("e")]),
        toolResult("e"),
        result(usage(3, 0, 0)),
      ]).turns[0]!;
    for (const first of [
      bash("c''d src && ls"),
      bash("c\\d src && ls"),
      bash('c"d" src'),
      bash("source scripts/dev-env.sh && pwd"),
      bash(". scripts/dev-env.sh"),
      bash("builtin . scripts/dev-env.sh"),
      bash("eval 'cd src'"),
      bash("{ cd src; }"),
      use("a", "PowerShell", { command: "Set-Location src" }),
      use("a", "Monitor", { description: "Watch", command: "cd src && tail -f build.log" }),
      use("a", "Bash", {}),
    ]) {
      const turn = relativeAfter(first);
      expect(turn).toMatchObject({
        firstEdit: { tool: "Edit" },
        attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "succeeded", target: "unknown" }],
        outsideWorkspaceEdits: [],
        inputBeforeFirstEdit: "MISSING",
      });
      expect(turn.missingReasons).toContain("edit_target_unknown");
    }
    // CONTROL: no directory change, and cd only inside a quoted word: the Write is outside, 3 of 3.
    for (const command of ["ls src", 'echo "run cd src first"']) {
      expect(relativeAfter(bash(command))).toMatchObject({
        firstEdit: { tool: "Edit" },
        attemptedEditsBeforeFirstEdit: [],
        outsideWorkspaceEdits: [{ tool: "Write", paths: ["../CHANGELOG.md"] }],
        inputBeforeFirstEdit: { total: 3 },
        shareOfInputBeforeFirstEdit: 1,
        missingReasons: [],
      });
    }
    // Probe s6e: the script is sourced in an earlier turn.
    const turns = measureDiscovery([
      init(),
      offer("Set up the environment."),
      assistant("m1", usage(1, 0, 0), [bash("source scripts/dev-env.sh && pwd")]),
      toolResult("a", false, "/repo/packages/app"),
      result(usage(1, 0, 0)),
      offer("Note it in the changelog."),
      assistant("n1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
      toolResult("r"),
      assistant("n2", usage(1, 0, 0), [edit("w", "Write", "../CHANGELOG.md")]),
      toolResult("w"),
      assistant("n3", usage(1, 0, 0), [edit("e")]),
      toolResult("e"),
      result(usage(3, 0, 0)),
    ]).turns;
    expect(turns[1]).toMatchObject({
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "succeeded", target: "unknown" }],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_target_unknown"],
    });
  });

  it("C5: an MCP tool is judged by the MCP allowlist before its name", () => {
    // Probes M01 (failed) and M03 (completed): an MCP server's tool named apply_patch; and a
    // dynamic tool from an MCP server (one with a namespace) of that name.
    for (const [first, name] of [
      [
        { type: "mcpToolCall", id: "c1", server: "editor", tool: "apply_patch", status: "failed" },
        "mcp:editor/apply_patch",
      ],
      [
        {
          type: "mcpToolCall",
          id: "c1",
          server: "editor",
          tool: "apply_patch",
          status: "completed",
        },
        "mcp:editor/apply_patch",
      ],
      [
        {
          type: "dynamicToolCall",
          id: "c1",
          namespace: "editor",
          tool: "apply_patch",
          status: "completed",
        },
        "dynamic:editor/apply_patch",
      ],
    ] as const) {
      expect(codexFirst({ ...first, arguments: {} })).toMatchObject({
        ...codexMissing("unknown_tool_before_first_edit"),
        attemptedEditsBeforeFirstEdit: [],
        otherToolsBeforeFirstEdit: { [name]: 1 },
      });
    }
    // Claude: a tool merely named Edit or Read on an MCP server.
    for (const name of ["mcp__editor__Edit", "mcp__editor__Read"]) {
      expect(
        claudeCall(use("a", name, { file_path: "/repo/src/a.ts" }), [toolResult("a")]),
      ).toMatchObject({
        ...claudeMissing("unknown_tool_before_first_edit"),
        otherToolsBeforeFirstEdit: { [name]: 1 },
      });
    }
  });

  it("C6: an unanswered turn/start is never paired with a later app-server session's answer", () => {
    // Probes T01-T03: session 1 sends turn/start 6 (task A), answered and run only in T03. Session
    // 2 (after initialize in T02; in T01 the log shows none) resumes the thread and sends turn/start
    // 6 for task B, whose turn reads (100), edits (120) and answers (130).
    const taskA = "Task A: rename oldName.";
    const taskB = "Task B: keep a re-export named oldName.";
    const turnStart6 = (text: string) =>
      codex("outgoing", {
        id: 6,
        method: "turn/start",
        params: { threadId: "t", cwd: "/repo", input: [{ type: "text", text }] },
      });
    const thread = (method: string) => [
      codex("outgoing", { id: 3, method, params: { threadId: "t", cwd: "/repo" } }),
      codex("incoming", { id: 3, result: { thread: { id: "t", cwd: "/repo" }, cwd: "/repo" } }),
    ];
    const answered = (turnId: string) => [
      codex("incoming", {
        id: 6,
        result: { turn: { id: turnId, status: "inProgress", items: [] } },
      }),
      codex("incoming", {
        method: "turn/started",
        params: { threadId: "t", turn: { id: turnId } },
      }),
    ];
    const log = (session1Answered: boolean, initialize: boolean) => {
      const base = session1Answered ? 170 : 0;
      return measureDiscovery([
        ...thread("thread/start"),
        turnStart6(taskA),
        ...(session1Answered
          ? [
              ...answered("uA"),
              done("uA", read("a1")),
              tokens("uA", 80, 80, 0),
              item("uA", { type: "agentMessage", id: "mA" }),
              tokens("uA", 90, 170, 0),
              completed("uA"),
            ]
          : []),
        ...(initialize ? [codex("outgoing", { id: 1, method: "initialize", params: {} })] : []),
        ...thread("thread/resume"),
        turnStart6(taskB),
        ...answered("uB"),
        done("uB", read("b1")),
        tokens("uB", 100, base + 100, 0),
        done("uB", change("fB", "completed")),
        tokens("uB", 120, base + 220, 0),
        item("uB", { type: "agentMessage", id: "mB" }),
        tokens("uB", 130, base + 350, 0),
        completed("uB"),
      ]).turns;
    };
    const taskBExact = {
      deliveredTextChars: taskB.length,
      completed: true,
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: { total: 220 },
      totalInput: { total: 350 },
      shareOfInputBeforeFirstEdit: 220 / 350,
      missingReasons: [],
    };
    // T02: initialize resets every pending request, so the answer is task B's.
    const t02 = log(false, true);
    expect(t02).toHaveLength(1);
    expect(t02[0]).toMatchObject(taskBExact);
    // T01: no initialize in view, and request id 6 is pending twice: which turn/start the answer
    // is for is not established.
    const t01 = log(false, false);
    expect(t01).toHaveLength(1);
    expect(t01[0]).toMatchObject({ ...boundaryUnknown, deliveredTextChars: taskB.length });
    // CONTROL (T03): session 1's turn/start was answered and ran.
    const t03 = log(true, false);
    expect(t03).toHaveLength(2);
    expect(t03[0]).toMatchObject({
      deliveredTextChars: taskA.length,
      firstEdit: null,
      totalInput: { total: 170 },
    });
    expect(t03[1]).toMatchObject(taskBExact);
  });

  it("C7: in a log that begins mid-thread, the unseen turn's items count toward thread-wide rules", () => {
    // Probes cx30-cx34: turn t0's turn/start is not in the log; its items, then turn u1: a read
    // (200), the file change (50), a message (70): 250 of 320 when exact.
    const midThread = (t0: ReadonlyArray<string>) =>
      measureDiscovery([
        item("t0", { type: "agentMessage", id: "m0" }),
        ...t0,
        tokens("t0", 4000, 9000, 0),
        completed("t0"),
        ...turnStart("Rename oldName to newName in src/a.ts.", "u1"),
        done("u1", read("c1")),
        tokens("u1", 200, 9200, 0),
        done("u1", change("c2", "completed")),
        tokens("u1", 50, 9250, 0),
        item("u1", { type: "agentMessage", id: "c3" }),
        tokens("u1", 70, 9320, 0),
        completed("u1"),
      ]).turns;
    const windowMissing = {
      completed: true,
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 320 },
      shareOfInputBeforeFirstEdit: "MISSING",
    };
    expect(midThread([done("t0", { type: "contextCompaction", id: "k0" })])[0]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["turn_total_usage_missing", "usage_baseline_unknown"],
    });
    for (const t0 of [
      done("t0", {
        type: "collabAgentToolCall",
        id: "s1",
        tool: "spawnAgent",
        status: "completed",
        senderThreadId: "t",
        receiverThreadIds: ["child"],
      }),
      done("t0", {
        type: "mcpToolCall",
        id: "d1",
        server: "filesystem",
        tool: "write_file",
        status: "completed",
        arguments: { path: "/repo/src/a.ts" },
      }),
    ]) {
      expect(midThread([t0])[0]).toMatchObject({
        ...windowMissing,
        flags: ["subagent_activity"],
        missingReasons: ["subagent_activity_before_first_edit"],
      });
    }
    expect(
      midThread([
        done("t0", {
          type: "commandExecution",
          id: "x1",
          command: "q",
          source: "unifiedExecInteraction",
          processId: "7",
          status: "completed",
          exitCode: 0,
        }),
      ])[0],
    ).toMatchObject({
      ...windowMissing,
      flags: ["background_activity"],
      missingReasons: ["background_activity_before_first_edit"],
    });
    // CONTROL (cx30): t0 only answers; t0 is not reported, and u1 is 250 of 320.
    const control = midThread([]);
    expect(control).toHaveLength(1);
    expect(control[0]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: { total: 250 },
      totalInput: { total: 320 },
      shareOfInputBeforeFirstEdit: 250 / 320,
      missingReasons: [],
    });
  });

  it("C8: a log that begins inside a run: the first prompt's turn is turn_boundary_unknown", () => {
    // Probes cl09f and cl09i: prompt P's run began before the log; the first prompt it shows is the
    // steer S. P's run goes on (m2 edits, m3) and ends with its result (2); then S's own run (m4: 1).
    const steered = (head: ReadonlyArray<string>) =>
      measureDiscovery([
        ...head,
        offer("Actually, also keep a re-export named oldName."),
        lifecycle("queued"),
        init(),
        assistant("m2", usage(1, 0, 0), [edit("e")]),
        toolResult("e"),
        assistant("m3", usage(1, 0, 0), [say("Renamed.")]),
        result(usage(2, 0, 0)),
        lifecycle("completed"),
        lifecycle("started"),
        init(),
        assistant("m4", usage(1, 0, 0), [say("Kept a re-export.")]),
        result(usage(1, 0, 0)),
        lifecycle("completed"),
      ]).turns;
    for (const head of [
      // Probe cl09c: the log's first record is the steer's prompt.offer itself.
      [],
      [lifecycle("started")],
      [
        assistant("m1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("r"),
      ],
      [toolResult("r")],
      [
        claude("incoming", {
          type: "permission.request",
          toolName: "Edit",
          input: {},
          options: { toolUseID: "e" },
        }),
      ],
    ]) {
      expect(steered(head)[0]).toMatchObject(boundaryUnknown);
    }
    // CONTROL: the log begins at the session's start (query.open, init) with P's own prompt.
    const fresh = measureDiscovery([
      claude("outgoing", { type: "query.open", options: {} }),
      init(),
      offer("Rename oldName to newName in src/a.ts."),
      assistant("m2", usage(1, 0, 0), [edit("e")]),
      toolResult("e"),
      assistant("m3", usage(1, 0, 0), [say("Renamed.")]),
      result(usage(2, 0, 0)),
    ]).turns;
    expect(fresh[0]).toMatchObject({
      completed: true,
      firstEdit: { tool: "Edit" },
      inputBeforeFirstEdit: { total: 1 },
      totalInput: { total: 2 },
      shareOfInputBeforeFirstEdit: 1 / 2,
      missingReasons: [],
    });
  });

  it("C9: a user-side record that cannot be read may be a prompt, steer or plan restore", () => {
    // Probe cl12: the task turn (m1 reads, m2 edits, m3: 3) ends with its result; then a prompt
    // over the log's size limit (a 77263-character plan restore, summarised) and a run (m4: 1).
    const summarisedOffer = nativeLine("claude-agent-sdk.query", {
      truncated: true,
      direction: "outgoing",
      stage: "decoded",
      payload: {
        truncated: true,
        type: "prompt.offer",
        message: {
          truncated: true,
          message: { truncated: true, role: "user", content: { omittedCharacters: 77263 } },
        },
      },
    });
    const after = (record: string) =>
      measureDiscovery([
        init(),
        offer(taskText),
        assistant("m1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("r"),
        assistant("m2", usage(1, 0, 0), [edit("e")]),
        toolResult("e"),
        assistant("m3", usage(1, 0, 0), [say("Done.")]),
        result(usage(3, 0, 0)),
        record,
        init(),
        assistant("m4", usage(1, 0, 0), [say("Restored.")]),
        result(usage(1, 0, 0)),
      ]).turns;
    for (const record of [summarisedOffer, unreadableLine]) {
      const turns = after(record);
      for (const turn of turns) expect(turn).toMatchObject(boundaryUnknown);
    }
    expect(after(summarisedOffer)).toHaveLength(2);
    // CONTROL: a readable new prompt: the task turn is 2 of 3, and the next turn is measured.
    const control = after(offer("Next: summarise the change."));
    expect(control[0]).toMatchObject({
      completed: true,
      firstEdit: { tool: "Edit" },
      inputBeforeFirstEdit: { total: 2 },
      totalInput: { total: 3 },
      shareOfInputBeforeFirstEdit: 2 / 3,
      missingReasons: [],
    });
    expect(control[1]).toMatchObject({
      completed: true,
      firstEdit: null,
      totalInput: { total: 1 },
      missingReasons: ["no_first_edit"],
    });
  });

  it("C10: a call stopped after it began, or moved to the background, has an unknown outcome", () => {
    const heredoc = "cat > src/a.ts <<'EOF' && vp test\nexport const retries = 3;\nEOF";
    const rejected =
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
    const answer = (content: string, isError: boolean, extra: Record<string, unknown> = {}) =>
      claude("incoming", {
        type: "user",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "a", is_error: isError, content }],
        },
        ...extra,
      });
    const meta = (kind: string) => ({ tool_result_meta: [{ id: "a", non_execution_kind: kind }] });
    const interrupted = { tool_use_result: { stdout: "", stderr: "", interrupted: true } };
    const unknownEdit = {
      ...claudeMissing("edit_outcome_unknown_before_first_edit"),
      attemptedEditsBeforeFirstEdit: [{ tool: "shell heredoc write", outcome: "unknown" }],
    };
    // Probes m5 (user-rejected with no permission request: the shape a Stop gives a running Bash)
    // and m5c (interrupted), a cancelled call, and an interrupted one without a kind.
    for (const record of [
      answer(rejected, true, meta("user-rejected")),
      answer("[Request interrupted by user for tool use]", true, {
        ...interrupted,
        ...meta("interrupted"),
      }),
      answer("Cancelled.", true, meta("cancelled")),
      answer("[Request interrupted by user for tool use]", true, interrupted),
    ]) {
      expect(claudeCall(bash(heredoc), [record])).toMatchObject(unknownEdit);
    }
    // Probe m5b: a stopped unclassified command is not denied either.
    expect(
      claudeCall(bash("npm run codegen"), [answer(rejected, true, meta("user-rejected"))]),
    ).toMatchObject({
      ...claudeMissing("unclassified_shell_before_first_edit"),
      unclassifiedShellBeforeFirstEdit: 1,
    });
    // Probe m6: a foreground heredoc write moved to the background reports only its launch.
    const moved = answer(
      "Command running in background with ID: bm6. Output is being written to: /tmp/bm6.output",
      false,
      { tool_use_result: { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "bm6" } },
    );
    expect(
      claudeCall(bash("pnpm install && cat > src/a.ts <<'EOF'\nexport const newName = 1;\nEOF"), [
        moved,
      ]),
    ).toMatchObject(unknownEdit);
    // CONTROL: refused before it ran: a permission rule (tool_call_denied_write), or the user's
    // rejection of a permission request the product denied: 3 of 3.
    const deniedEdit = {
      ...exact3,
      attemptedEditsBeforeFirstEdit: [{ tool: "shell heredoc write", outcome: "denied" }],
    };
    expect(
      claudeCall(bash(heredoc), [
        answer("User declined tool execution.", true, meta("permission-rule")),
      ]),
    ).toMatchObject(deniedEdit);
    expect(
      claudeCall(bash(heredoc), [
        claude("incoming", {
          type: "permission.request",
          toolName: "Bash",
          input: { command: heredoc },
          options: { toolUseID: "a" },
        }),
        claude("outgoing", {
          type: "permission.response",
          result: { behavior: "deny", message: "User declined tool execution.", toolUseID: "a" },
        }),
        answer(rejected, true, meta("user-rejected")),
      ]),
    ).toMatchObject(deniedEdit);
  });

  it("C11: the MCP read-only allowlist is empty: t3_thread_read is a tool the meter does not model", () => {
    for (const name of ["mcp__t3-code__t3_thread_read", "mcp__t3-code-direct__t3_thread_read"]) {
      expect(claudeCall(use("a", name, { threadId: "child" }), [toolResult("a")])).toMatchObject({
        ...claudeMissing("unknown_tool_before_first_edit"),
        otherToolsBeforeFirstEdit: { [name]: 1 },
      });
    }
    for (const server of ["t3-code", "t3-code-direct"]) {
      expect(
        codexFirst({
          type: "mcpToolCall",
          id: "c1",
          server,
          tool: "t3_thread_read",
          status: "completed",
          arguments: { threadId: "child" },
        }),
      ).toMatchObject({
        ...codexMissing("unknown_tool_before_first_edit"),
        otherToolsBeforeFirstEdit: { [`mcp:${server}/t3_thread_read`]: 1 },
      });
    }
  });

  it("C12: an edit tool's path is literal, so $ and % in it are ordinary characters", () => {
    // Probe pc5-d1's shape: m1 writes the file (it succeeds), m2 answers; the result is 2.
    const route = "/repo/src/routes/_chat.$environmentId.$threadId.tsx";
    const write = (path: string) =>
      measureDiscovery([
        init(),
        offer("Add the route."),
        assistant("m1", usage(1, 0, 0), [edit("w", "Write", path)]),
        toolResult("w"),
        assistant("m2", usage(1, 0, 0), [say("Added.")]),
        result(usage(2, 0, 0)),
      ]).turns[0]!;
    for (const path of [route, "/repo/docs/100%.md", "src/routes/$threadId.tsx"]) {
      expect(write(path)).toMatchObject({
        firstEdit: { tool: "Write" },
        inputBeforeFirstEdit: { total: 1 },
        totalInput: { total: 2 },
        shareOfInputBeforeFirstEdit: 1 / 2,
        missingReasons: [],
      });
    }
    // Probe pc5-d2's shape: the file change is the first edit, 100 of 490.
    expect(codexFirst(change("c1", "completed", route))).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: { total: 100 },
      totalInput: { total: 490 },
      shareOfInputBeforeFirstEdit: 100 / 490,
      missingReasons: [],
    });
    // CONTROL: ~ stays unknown in an edit tool's path (S6); a shell target keeps the variable rule.
    expect(write("/repo/src/~a.ts")).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "succeeded", target: "unknown" }],
      missingReasons: ["edit_target_unknown", "no_first_edit"],
    });
    expect(classifyShellCommand("cat > src/routes/$threadId.tsx <<'EOF'\nok\nEOF", "/repo")).toBe(
      "write",
    );
  });

  // Rules no test pinned before (r4-completeness-*, r5-completeness-*).
  it("S1(b): a counted result whose origin is given and not human: the turn is not measured", () => {
    // Probe S1-counted-result-task-notification: a resumed session, the prompt, then a run (w1
    // reads, w2 edits, w3) whose result (3) has the given origin; no other wake evidence.
    const resumed = (origin: unknown) =>
      measureDiscovery([
        init(),
        offer("Rename oldName to newName in src/a.ts."),
        init(),
        assistant("w1", usage(1, 0, 0), [use("wr", "Read", { file_path: "/repo/src/a.ts" })]),
        toolResult("wr"),
        assistant("w2", usage(1, 0, 0), [edit("we")]),
        toolResult("we"),
        assistant("w3", usage(1, 0, 0), [say("Done.")]),
        originResult(usage(3, 0, 0), origin),
      ]).turns[0]!;
    for (const origin of [{ kind: "task-notification" }, { kind: "peer", name: "reviewer" }]) {
      expect(resumed(origin)).toMatchObject(boundaryUnknown);
    }
    // CONTROL: no origin, null, or a human one: 2 of 3.
    for (const origin of [undefined, null, { kind: "human" }]) {
      expect(resumed(origin)).toMatchObject({
        completed: true,
        firstEdit: { tool: "Edit" },
        inputBeforeFirstEdit: { total: 2 },
        totalInput: { total: 3 },
        shareOfInputBeforeFirstEdit: 2 / 3,
        missingReasons: [],
      });
    }
  });

  it("a FAILED unclassified command or unknown tool before the first edit leaves the window MISSING", () => {
    // Probes M3-claude-failed-unclassified and S3-claude-failed-unknown-tool.
    expect(
      claudeCall(bash("npx prettier --write src && npm test"), [
        toolResult("a", true, "Exit code 1"),
      ]),
    ).toMatchObject({
      ...claudeMissing("unclassified_shell_before_first_edit"),
      unclassifiedShellBeforeFirstEdit: 1,
    });
    expect(
      claudeCall(use("a", "mcp__filesystem__write_file", { path: "/repo/src/a.ts" }), [
        toolResult("a", true, "Error: EBUSY after a partial write"),
      ]),
    ).toMatchObject({
      ...claudeMissing("unknown_tool_before_first_edit"),
      otherToolsBeforeFirstEdit: { mcp__filesystem__write_file: 1 },
    });
    expect(
      codexFirst({
        type: "commandExecution",
        id: "c1",
        command: "npx prettier --write src",
        status: "failed",
        exitCode: 1,
      }),
    ).toMatchObject(codexMissing("unclassified_shell_before_first_edit"));
  });

  it("S4: after a falling total, a LATER turn's usage is MISSING too (no re-anchoring)", () => {
    // Probe S4-codex-falling-total-then-next-turn: u1's totals go 100, 80, 110; u2 reads (120: 230),
    // edits (130: 360) and answers (140: 500).
    const turns = measureDiscovery([
      ...turnStart("Start the work.", "u1"),
      item("u1", { type: "agentMessage", id: "a1" }),
      tokens("u1", 100, 100, 0),
      item("u1", { type: "agentMessage", id: "a2" }),
      tokens("u1", 50, 80, 0),
      item("u1", { type: "agentMessage", id: "a3" }),
      tokens("u1", 30, 110, 0),
      completed("u1"),
      ...turnStart("Fix src/a.ts.", "u2", 8),
      done("u2", read("c2")),
      tokens("u2", 120, 230, 0),
      done("u2", change("c3", "completed")),
      tokens("u2", 130, 360, 0),
      item("u2", { type: "agentMessage", id: "c4" }),
      tokens("u2", 140, 500, 0),
      completed("u2"),
    ]).turns;
    expect(turns[1]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: { shellRead: 1, total: 1 },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["turn_total_usage_missing", "usage_baseline_unknown"],
    });
  });

  it("S4: each condition of the turn-start replay shape", () => {
    // u1 (a message: 100); u2: the given records, the update with the same total as the one before,
    // then a read (120), the file change (130), a message (140).
    const shape = (before: ReadonlyArray<string>, equal: string, base: number) =>
      measureDiscovery([
        ...turnStart("Start the work.", "u1"),
        item("u1", { type: "agentMessage", id: "a1" }),
        tokens("u1", 100, 100, 0),
        completed("u1"),
        ...turnStart("Fix src/a.ts.", "u2", 8),
        done("u2", { type: "userMessage", id: "um", content: [] }),
        ...before,
        equal,
        done("u2", read("c2")),
        tokens("u2", 120, base + 120, 0),
        done("u2", change("c3", "completed")),
        tokens("u2", 130, base + 250, 0),
        item("u2", { type: "agentMessage", id: "c4" }),
        tokens("u2", 140, base + 390, 0),
        completed("u2"),
      ]).turns[1]!;
    const update = (last: number, lastCached: number, total: number, cached: number) =>
      usageUpdate("u2", {
        last: { inputTokens: last, cachedInputTokens: lastCached },
        total: { inputTokens: total, cachedInputTokens: cached },
      });
    // CONTROL: the shape itself (thread_fork_native_prior_turn): 250 of 390.
    expect(shape([], update(100, 0, 100, 0), 100)).toMatchObject({
      inputBeforeFirstEdit: { total: 250 },
      totalInput: { total: 390 },
      shareOfInputBeforeFirstEdit: 250 / 390,
      missingReasons: [],
    });
    // Each differs from it in one condition only (a tool item also leaves output pending).
    for (const turn of [
      // A response of the turn already counted (reasoning r0: 50), with nothing pending after it.
      shape(
        [item("u2", { type: "reasoning", id: "r0" }), update(50, 0, 150, 0)],
        update(50, 0, 150, 0),
        150,
      ),
      // Model output whose update has not come yet.
      shape([item("u2", { type: "reasoning", id: "r0" })], update(100, 0, 100, 0), 100),
      // A tool item.
      shape([done("u2", { type: "webSearch", id: "w0", query: "x" })], update(100, 0, 100, 0), 100),
      // Another last, another last cached count, another total cached count.
      shape([], update(60, 0, 100, 0), 100),
      shape([], update(100, 5, 100, 0), 100),
      shape([], update(100, 0, 100, 7), 100),
    ]) {
      expect(turn).toMatchObject({
        inputBeforeFirstEdit: "MISSING",
        totalInput: "MISSING",
        shareOfInputBeforeFirstEdit: "MISSING",
      });
      expect(turn.missingReasons).toContain("usage_total_mismatch");
    }
  });

  it("S4 and S2: an unreadable record loses every thread's baseline and may hide a delegation", () => {
    const turns = measureDiscovery([
      ...turnStart("Start the work.", "u1"),
      item("u1", { type: "agentMessage", id: "a1" }),
      tokens("u1", 100, 100, 0),
      completed("u1"),
      unreadableLine,
      ...turnStart("Fix src/a.ts.", "u2", 8),
      done("u2", read("c2")),
      tokens("u2", 120, 220, 0),
      done("u2", change("c3", "completed")),
      tokens("u2", 130, 350, 0),
      item("u2", { type: "agentMessage", id: "c4" }),
      tokens("u2", 140, 490, 0),
      completed("u2"),
    ]).turns;
    expect(turns[1]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
      flags: [],
      missingReasons: [
        "subagent_activity_before_first_edit",
        "turn_total_usage_missing",
        "usage_baseline_unknown",
      ],
    });
  });

  it("S2: a foreground Task, or another thread's records, in an earlier turn carries into later windows", () => {
    // Claude: turn 0 calls Task in the foreground (wake-safe, so the next turn's total stands).
    const claudeTurns = measureDiscovery([
      init(),
      offer("Survey src."),
      assistant("m1", usage(1, 0, 0), [
        use("t", "Task", { description: "Survey", prompt: "Survey src." }),
      ]),
      toolResult("t"),
      result(usage(1, 0, 0)),
      offer("Then fix src/a.ts."),
      assistant("n1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
      toolResult("r"),
      assistant("n2", usage(1, 0, 0), [edit("e")]),
      toolResult("e"),
      assistant("n3", usage(1, 0, 0), [say("Fixed.")]),
      result(usage(3, 0, 0)),
    ]).turns;
    expect(claudeTurns[1]).toMatchObject({
      completed: true,
      firstEdit: { tool: "Edit" },
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 3 },
      shareOfInputBeforeFirstEdit: "MISSING",
      flags: ["subagent_activity"],
      missingReasons: ["subagent_activity_before_first_edit"],
    });
    // Codex: during u1, a child thread's records, with no collab item in view.
    const codexTurns = measureDiscovery([
      ...turnStart("Start the work.", "u1"),
      codex("incoming", {
        method: "item/completed",
        params: { threadId: "child", turnId: "x1", item: change("cf", "completed") },
      }),
      item("u1", { type: "agentMessage", id: "a1" }),
      tokens("u1", 100, 100, 0),
      completed("u1"),
      ...turnStart("Fix src/a.ts.", "u2", 8),
      done("u2", read("c2")),
      tokens("u2", 120, 220, 0),
      done("u2", change("c3", "completed")),
      tokens("u2", 130, 350, 0),
      item("u2", { type: "agentMessage", id: "c4" }),
      tokens("u2", 140, 490, 0),
      completed("u2"),
    ]).turns;
    expect(codexTurns[1]).toMatchObject({
      completed: true,
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 390 },
      shareOfInputBeforeFirstEdit: "MISSING",
      flags: ["subagent_activity"],
      missingReasons: ["subagent_activity_before_first_edit"],
    });
  });

  const pinned: ReadonlyArray<readonly [string, string]> = [
    // S5: a backtick, and $( … ) or a backtick inside double quotes.
    ["echo `rm -rf dist`", "unclassified"],
    ["cat `git ls-files`", "unclassified"],
    ['echo "$(rm -rf dist)"', "unclassified"],
    ['echo "`rm -rf dist`"', "unclassified"],
    // S5: a backslash-newline in a script with a heredoc (probe S5-claude-heredoc-continuation).
    ["cat <<EOF \\\n> a.ts\nEOF\nrm -rf dist", "unclassified"],
    // Round 5: a here-string's closing line that goes on ENDS the here-string; kept open, the body
    // would run to the second here-string's closer and the command would look neutral (pr1).
    [
      `pwsh -Command "echo @'\nexport const a = 2;\n'@ | Set-Content -Path src\\a.ts\nSelect-String -Path src\\a.ts -Pattern @'\nexport\n'@"`,
      "unclassified",
    ],
  ];
  it.each(pinned)("pinned: %j is %s", (command, expected) => {
    expect(classifyShellCommand(command, "/repo")).toBe(expected);
  });

  it("round 5: a command still running when a server-started turn begins carries into later turns", () => {
    // Probe pr2: u1 starts npm run dev, whose item completes only during Codex's own turn g1.
    const turns = measureDiscovery([
      ...turnStart("Start the dev server.", "u1"),
      item("u1", {
        type: "commandExecution",
        id: "b0",
        command: "npm run dev",
        status: "inProgress",
      }),
      tokens("u1", 100, 100, 0),
      completed("u1"),
      codex("incoming", { method: "turn/started", params: { threadId: "t", turn: { id: "g1" } } }),
      done("u1", {
        type: "commandExecution",
        id: "b0",
        command: "npm run dev",
        status: "completed",
        exitCode: 0,
      }),
      item("g1", { type: "agentMessage", id: "mg" }),
      tokens("g1", 100, 200, 0),
      completed("g1"),
      ...turnStart("Now fix src/a.ts.", "u2", 8),
      done("u2", read("c2")),
      tokens("u2", 120, 320, 0),
      done("u2", change("c3", "completed")),
      tokens("u2", 130, 450, 0),
      item("u2", { type: "agentMessage", id: "c4" }),
      tokens("u2", 140, 590, 0),
      completed("u2"),
    ]).turns;
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 390 },
      shareOfInputBeforeFirstEdit: "MISSING",
      flags: ["background_activity"],
      missingReasons: ["background_activity_before_first_edit"],
    });
  });

  it("round 5: initialize clears the turn/starts it leaves unanswered, so a reused id pairs anew", () => {
    // Probe pr3: session 1's turn/start 8 is taken by turn/started g1 and never answered; after
    // initialize, session 2's turn/start 8 is answered with u5.
    const start8 = (text: string) =>
      codex("outgoing", {
        id: 8,
        method: "turn/start",
        params: { threadId: "t", cwd: "/repo", input: [{ type: "text", text }] },
      });
    const turns = measureDiscovery([
      start8("Fix src/a.ts."),
      codex("incoming", { method: "turn/started", params: { threadId: "t", turn: { id: "g1" } } }),
      done("g1", read("c1")),
      tokens("g1", 100, 100, 0),
      done("g1", change("c2", "completed")),
      tokens("g1", 50, 150, 0),
      completed("g1"),
      codex("outgoing", { id: 1, method: "initialize", params: {} }),
      start8("Now fix src/b.ts."),
      codex("incoming", { id: 8, result: { turn: { id: "u5", status: "inProgress", items: [] } } }),
      codex("incoming", { method: "turn/started", params: { threadId: "t", turn: { id: "u5" } } }),
      done("u5", read("c5")),
      tokens("u5", 120, 270, 0),
      done("u5", change("c6", "completed", "/repo/src/b.ts")),
      tokens("u5", 130, 400, 0),
      completed("u5"),
    ]).turns;
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: { total: 150 },
      totalInput: { total: 150 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
    expect(turns[1]).toMatchObject({
      deliveredTextChars: "Now fix src/b.ts.".length,
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: { total: 250 },
      totalInput: { total: 250 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
    // The log lost session 2's turn/start: its answer still never reaches session 1's request.
    const lost = measureDiscovery([
      start8("Fix src/a.ts."),
      codex("incoming", { method: "turn/started", params: { threadId: "t", turn: { id: "g1" } } }),
      done("g1", read("c1")),
      tokens("g1", 100, 100, 0),
      done("g1", change("c2", "completed")),
      tokens("g1", 50, 150, 0),
      completed("g1"),
      codex("outgoing", { id: 1, method: "initialize", params: {} }),
      codex("incoming", { id: 8, result: { turn: { id: "u5", status: "inProgress", items: [] } } }),
      codex("incoming", { method: "turn/started", params: { threadId: "t", turn: { id: "u5" } } }),
      completed("u5"),
    ]).turns;
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({
      inputBeforeFirstEdit: { total: 150 },
      totalInput: { total: 150 },
      shareOfInputBeforeFirstEdit: 1,
      missingReasons: [],
    });
  });

  it("accepted: a path inside the workspace only when case is ignored is not established", () => {
    const turn = measureDiscovery([
      init("/repo"),
      offer("Edit it."),
      assistant("m1", usage(1, 0, 0), [edit("w", "Write", "/Repo/src/a.ts")]),
      toolResult("w"),
      assistant("m2", usage(1, 0, 0), [edit("e")]),
      toolResult("e"),
      result(usage(2, 0, 0)),
    ]).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "Edit" },
      attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "succeeded", target: "unknown" }],
      outsideWorkspaceEdits: [],
      inputBeforeFirstEdit: "MISSING",
      missingReasons: ["edit_target_unknown"],
    });
  });
});

// REPLAY: provider frames recorded for the replay tests. Expected values are the frames' own numbers.
describe("measureDiscovery on recorded transcripts (REPLAY)", () => {
  it("Claude: the denied Write is an attempt, not the first edit", () => {
    const turn = measureDiscovery(recorded("tool_call_denied_write/claude_transcript.ndjson"))
      .turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: null,
      attemptedEditsBeforeFirstEdit: [{ tool: "Write", outcome: "denied" }],
      outsideWorkspaceEdits: [],
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 4 + 35908 + 7549 },
      shareOfInputBeforeFirstEdit: "MISSING",
      missingReasons: ["no_first_edit"],
    });
  });

  it("Claude: a successful shell redirect is a shell write, not an edit", () => {
    const turn = measureDiscovery(
      recorded("tool_call_restricted_granular/claude_transcript.ndjson"),
    ).turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: null,
      shellWritesBeforeFirstEdit: [
        {
          command: "printf 'codex app-server approval fixture' > .codex-probe-write-action.txt",
          outcome: "succeeded",
        },
      ],
      inputBeforeFirstEdit: "MISSING",
      totalInput: { total: 4 + 21299 + 2576 },
      missingReasons: ["no_first_edit", "shell_write_before_first_edit"],
    });
  });

  it("Codex: the completed file change is the first edit and its usage update follows it", () => {
    // Its turn/start cwd is the fixture's placeholder; the thread/start answer names the path.
    const turn = measureDiscovery(recorded("tool_call_restricted_granular/codex_transcript.ndjson"))
      .turns[0]!;
    expect(turn).toMatchObject({
      firstEdit: { tool: "fileChange" },
      attemptedEditsBeforeFirstEdit: [],
      outsideWorkspaceEdits: [],
      inputBeforeFirstEdit: { total: 21328, cacheWrite: "protocol_default" },
      totalInput: { total: 21328 + 21479 },
      shareOfInputBeforeFirstEdit: 21328 / (21328 + 21479),
      missingReasons: [],
    });
  });

  it("Codex: a redirect write is listed and leaves the boundary MISSING", () => {
    const turn = measureDiscovery(recorded("tool_call_workspace_never/codex_transcript.ndjson"))
      .turns[0]!;
    expect(turn.firstEdit).toBeNull();
    expect(turn.shellWritesBeforeFirstEdit).toHaveLength(1);
    expect(turn.inputBeforeFirstEdit).toBe("MISSING");
    expect(turn.totalInput).not.toBe("MISSING");
    // The turn has no edit, so no_first_edit alone would make it MISSING; the write is named too.
    expect(turn.missingReasons).toContain("shell_write_before_first_edit");
  });

  it("Claude: a subagent's edit is not the task's first edit", () => {
    // The second turn's only Read and Edit happen inside a subagent. R4 S1: turn 0's
    // task_started record (and turn 1's SendMessage) may wake the provider, so turn 1's
    // boundary is unknown and nothing in it is measured.
    const turn = measureDiscovery(
      recorded("claude_subagent_resume_after_restart/claude_transcript.ndjson"),
    ).turns[1]!;
    expect(turn.flags).toContain("subagent_activity");
    expect(turn.firstEdit).toBeNull();
    expect(turn.discoveryBeforeFirstEdit).toBe("MISSING");
    expect(turn.completed).toBe(false);
    expect(turn.totalInput).toBe("MISSING");
    expect(turn.missingReasons).toEqual(["turn_boundary_unknown"]);
  });

  it("Claude: a Monitor command is a background shell command, here an unclassified one", () => {
    // The Monitor runs "sleep 8 && echo MONITOR_DONE"; the turn has no edit.
    const turn = measureDiscovery(
      recorded("claude_background_monitor_wake/claude_transcript.ndjson"),
    ).turns[0]!;
    expect(turn.firstEdit).toBeNull();
    expect(turn.missingReasons).toEqual(["no_first_edit", "unclassified_shell_before_first_edit"]);
  });

  it("Claude: a steer answered in its own run after the interrupted first run is in the turn", () => {
    // Nothing in the log could have woken Claude, so the run after the error result is the
    // steer's: the turn total is both results, 0 and 3 + 2347 + 9455.
    const turns = measureDiscovery(recorded("message_steering/claude_transcript.ndjson")).turns;
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      completed: true,
      firstEdit: null,
      totalInput: { total: 3 + 2347 + 9455 },
      flags: ["steered"],
      missingReasons: ["no_first_edit"],
    });
  });
});

// IE-3 O6 prototype: record shapes that the IE-3 pilot's native logs (Claude CLI 2.1.334, Codex CLI
// 0.172.0) carry around the measured turn and that the meter now models as benign, each proven
// necessary on those logs. Minimal synthetic shapes only; the pilot logs stay outside the repo.
describe("IE-3 pilot log shapes", () => {
  const uiInvalidate = claude("incoming", {
    type: "system",
    subtype: "ui_invalidate",
    event: "ui.render",
  });
  const titleChanged = claude("incoming", {
    type: "system",
    subtype: "session_title_changed",
    title: "Synthetic title",
  });
  const lifecycle = (state: string) =>
    claude("incoming", { type: "command_lifecycle", command_uuid: "uP", state });
  // n1 reads, n2 edits, n3 answers; the result is 3, so 2 of 3 when exact.
  const claudeRun = [
    assistant("n1", usage(1, 0, 0), [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
    toolResult("r"),
    assistant("n2", usage(1, 0, 0), [edit("e")]),
    toolResult("e"),
    assistant("n3", usage(1, 0, 0), [say("Done.")]),
    result(usage(3, 0, 0)),
  ];
  // As the pilot's log: query.open, the given records, the prompt, its lifecycle, init, the run.
  const claudePilot = (records: ReadonlyArray<string>, run: ReadonlyArray<string> = claudeRun) =>
    measureDiscovery([
      claude("outgoing", { type: "query.open", options: {} }),
      ...records,
      offer(taskText),
      lifecycle("queued"),
      lifecycle("started"),
      init(),
      ...run,
      lifecycle("completed"),
    ]).turns[0]!;
  const exactClaude = {
    completed: true,
    firstEdit: { tool: "Edit" },
    discoveryBeforeFirstEdit: { read: 1, search: 0, list: 0, shellRead: 0, total: 1 },
    inputBeforeFirstEdit: { total: 2 },
    totalInput: { total: 3 },
    shareOfInputBeforeFirstEdit: 2 / 3,
    flags: [],
    missingReasons: [],
  };

  it("Claude: ui_invalidate and session_title_changed no longer force MISSING", () => {
    for (const records of [[uiInvalidate], [titleChanged], [uiInvalidate, titleChanged]]) {
      expect(claudePilot(records)).toMatchObject(exactClaude);
    }
    // Mid-session too: between two turns they leave the next turn exact.
    const turns = measureDiscovery([
      init(),
      offer("Start the work."),
      assistant("m1", usage(1, 0, 0), [say("Working.")]),
      result(usage(1, 0, 0)),
      uiInvalidate,
      titleChanged,
      offer("Then fix src/a.ts."),
      ...claudeRun,
    ]).turns;
    expect(turns[1]).toMatchObject(exactClaude);
  });

  it("Claude NEGATIVE: beside those shapes, incomplete usage or another subtype is still MISSING", () => {
    const shapes = [uiInvalidate, titleChanged];
    // A response without usage in the window.
    const noUsage = claudePilot(shapes, [
      assistant("n1", { output_tokens: 1 }, [use("r", "Read", { file_path: "/repo/src/a.ts" })]),
      ...claudeRun.slice(1),
    ]);
    expect(noUsage.inputBeforeFirstEdit).toBe("MISSING");
    expect(noUsage.shareOfInputBeforeFirstEdit).toBe("MISSING");
    expect(noUsage.missingReasons).toContain("response_usage_missing");
    // A response summarised over the log's size limit in the window.
    const summarised = claudePilot(shapes, [
      ...claudeRun.slice(0, 2),
      summarisedLine("claude-agent-sdk.query", {
        type: "assistant",
        message: { truncated: true, id: "h1" },
      }),
      ...claudeRun.slice(2),
    ]);
    expect(summarised).toMatchObject({
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(summarised.missingReasons).toContain("unreadable_record_before_first_edit");
    // A system subtype the meter does not model, beside them, is still wake evidence.
    expect(
      claudePilot([
        ...shapes,
        claude("incoming", { type: "system", subtype: "brand_new_subtype" }),
      ]),
    ).toMatchObject({
      completed: false,
      discoveryBeforeFirstEdit: "MISSING",
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      missingReasons: ["turn_boundary_unknown"],
    });
  });

  const mcpStatus = codex("outgoing", {
    id: 5,
    method: "mcpServerStatus/list",
    params: { limit: 100, threadId: "t" },
  });
  const appList = codex("outgoing", {
    id: 6,
    method: "app/list",
    params: { limit: 100, threadId: "t" },
  });
  const moderation = (turnId: string) =>
    codex("incoming", {
      method: "turn/moderationMetadata",
      params: { threadId: "t", turnId, metadata: {} },
    });
  const readState = codex("incoming", {
    method: "thread/readState/changed",
    params: { threadId: "t", readState: { revision: "1" } },
  });
  const read = done("u1", {
    type: "commandExecution",
    id: "c1",
    command: "cat src/a.ts",
    status: "completed",
    exitCode: 0,
  });
  // As the pilot's log: the client's listings before the turn, then a read (100), the file change
  // (110) and a message (120), each after the turn's moderation metadata: 210 of 330 when exact.
  const codexPilot = (
    listings: ReadonlyArray<string>,
    metadata: boolean,
    usages: readonly [string | null, string, string] = [
      tokens("u1", 100, 100, 0),
      tokens("u1", 110, 210, 0),
      tokens("u1", 120, 330, 0),
    ],
  ) => {
    const meta = metadata ? [moderation("u1")] : [];
    const [first, second, third] = usages;
    return measureDiscovery([
      ...listings,
      ...turnStart(taskText, "u1"),
      ...meta,
      read,
      ...(first === null ? [] : [first]),
      ...meta,
      done("u1", change("c2", "completed")),
      second,
      ...meta,
      item("u1", { type: "agentMessage", id: "m1" }),
      third,
      completed("u1"),
    ]).turns[0]!;
  };
  const exactCodex = {
    completed: true,
    firstEdit: { tool: "fileChange" },
    discoveryBeforeFirstEdit: { read: 0, search: 0, list: 0, shellRead: 1, total: 1 },
    inputBeforeFirstEdit: { total: 210, cacheWrite: "protocol_default" },
    totalInput: { total: 330 },
    shareOfInputBeforeFirstEdit: 210 / 330,
    flags: [],
    missingReasons: [],
  };

  it("Codex: mcpServerStatus/list, app/list and turn/moderationMetadata no longer force MISSING", () => {
    for (const [listings, metadata] of [
      [[mcpStatus], false],
      [[appList], false],
      [[], true],
      [[mcpStatus, appList], true],
    ] as const) {
      expect(codexPilot(listings, metadata)).toMatchObject(exactCodex);
    }
  });

  it("Codex NEGATIVE: beside those shapes, incomplete usage or an unmodelled method is still MISSING", () => {
    const listings = [mcpStatus, appList];
    // A usage update missing in the window: the first one seen spans two responses.
    const missing = codexPilot(listings, true, [
      null,
      tokens("u1", 110, 210, 0),
      tokens("u1", 120, 330, 0),
    ]);
    expect(missing).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(missing.missingReasons).toContain("usage_after_gap");
    // A usage update summarised over the log's size limit in the window.
    const summarised = codexPilot(listings, true, [
      summarisedTokens("u1"),
      tokens("u1", 110, 210, 0),
      tokens("u1", 120, 330, 0),
    ]);
    expect(summarised).toMatchObject({
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      shareOfInputBeforeFirstEdit: "MISSING",
    });
    expect(summarised.missingReasons).toContain("usage_unreadable");
    // A method the meter does not model, beside them, still loses the thread's baseline.
    expect(
      codexPilot(
        [
          ...listings,
          codex("outgoing", { id: 9, method: "brand/newRequest", params: { threadId: "t" } }),
        ],
        true,
      ),
    ).toMatchObject({
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      missingReasons: ["turn_total_usage_missing", "usage_baseline_unknown"],
    });
    // thread/readState/changed stays unmodelled: the pilot's comes after its turn's last usage
    // update, so that turn did not need it. Any later turn of the thread is MISSING.
    const turns = measureDiscovery([
      ...listings,
      ...turnStart(taskText, "u1"),
      moderation("u1"),
      read,
      tokens("u1", 100, 100, 0),
      done("u1", change("c2", "completed")),
      tokens("u1", 110, 210, 0),
      item("u1", { type: "agentMessage", id: "m1" }),
      tokens("u1", 120, 330, 0),
      readState,
      completed("u1"),
      ...turnStart("Then fix src/b.ts.", "u2", 8),
      done("u2", {
        type: "commandExecution",
        id: "c3",
        command: "cat src/b.ts",
        status: "completed",
        exitCode: 0,
      }),
      tokens("u2", 130, 460, 0),
      done("u2", change("c4", "completed", "/repo/src/b.ts")),
      tokens("u2", 140, 600, 0),
      completed("u2"),
    ]).turns;
    expect(turns[0]).toMatchObject(exactCodex);
    expect(turns[1]).toMatchObject({
      firstEdit: { tool: "fileChange" },
      inputBeforeFirstEdit: "MISSING",
      totalInput: "MISSING",
      missingReasons: ["turn_total_usage_missing", "usage_baseline_unknown"],
    });
  });
});
