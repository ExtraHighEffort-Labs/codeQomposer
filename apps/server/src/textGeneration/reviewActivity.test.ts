import { describe, expect, it } from "vite-plus/test";

import { codexReviewActivity, makeClaudeReviewActivity } from "./reviewActivity.ts";

describe("codexReviewActivity", () => {
  it("reports reasoning, messages, commands and the end of a turn as Codex prints them", () => {
    const events = [
      { type: "thread.started", thread_id: "t" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "item_0", type: "reasoning", text: "Reading D1" } },
      {
        type: "item.started",
        item: {
          id: "item_1",
          type: "command_execution",
          command: "git diff",
          aggregated_output: "",
          exit_code: null,
          status: "in_progress",
        },
      },
      {
        type: "item.completed",
        item: {
          id: "item_1",
          type: "command_execution",
          command: "git diff",
          aggregated_output: "denied",
          exit_code: 1,
          status: "failed",
        },
      },
      { type: "item.completed", item: { id: "item_2", type: "agent_message", text: "Checking." } },
      {
        type: "item.completed",
        item: { id: "item_3", type: "agent_message", text: '{"findings":[],"unverified":[]}' },
      },
      { type: "item.completed", item: { id: "item_4", type: "todo_list", items: [] } },
      { type: "turn.completed", usage: { input_tokens: 1 } },
    ];
    expect(events.flatMap(codexReviewActivity)).toEqual([
      { id: "session", kind: "session", status: "running", reports: "steps" },
      { id: "item_0", kind: "reasoning", status: "completed", text: "Reading D1" },
      { id: "item_1", kind: "tool", status: "running", title: "git diff", text: "" },
      { id: "item_1", kind: "tool", status: "failed", title: "git diff", text: "denied" },
      { id: "item_2", kind: "message", status: "completed", text: "Checking." },
      // The assessment is checked and saved as advice; its JSON is never shown as a message.
      { id: "item_3", kind: "answer", status: "completed" },
      { id: "session", kind: "session", status: "completed" },
    ]);
  });

  it("says when Codex retried and when the turn failed", () => {
    expect(codexReviewActivity({ type: "error", message: "Reconnecting... 1/5" })).toEqual([
      { id: "notice", kind: "notice", status: "failed", text: "Reconnecting... 1/5" },
    ]);
    expect(codexReviewActivity({ type: "turn.failed", error: { message: "limit" } })).toEqual([
      { id: "failure", kind: "notice", status: "failed", text: "limit" },
      { id: "session", kind: "session", status: "failed" },
    ]);
  });

  it("makes nothing of what it does not know", () => {
    for (const event of [
      undefined,
      "text",
      [],
      { type: "item.completed" },
      { type: "item.completed", item: { type: "reasoning", text: "no id" } },
      { type: "item.completed", item: { id: "x", type: "something_new" } },
      { type: "unknown" },
    ])
      expect(codexReviewActivity(event)).toEqual([]);
  });
});

describe("makeClaudeReviewActivity", () => {
  it("streams thinking and text, then replaces each with the whole block under the same id", () => {
    const read = makeClaudeReviewActivity();
    const stream = (event: object) => ({ type: "stream_event", event });
    const messages = [
      { type: "system", subtype: "init", model: "m" },
      stream({ type: "message_start", message: { id: "msg_1" } }),
      stream({
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "The diff" },
      }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "s" },
      }),
      {
        type: "assistant",
        message: { id: "msg_1", content: [{ type: "thinking", thinking: "The diff rounds." }] },
      },
      stream({ type: "content_block_stop", index: 0 }),
      stream({
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "toolu_1", name: "StructuredOutput", input: {} },
      }),
      stream({
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"find' },
      }),
      {
        type: "assistant",
        message: {
          id: "msg_1",
          content: [
            { type: "tool_use", id: "toolu_1", name: "StructuredOutput", input: { findings: [] } },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "toolu_1", content: "Structured output provided" },
          ],
        },
      },
      { type: "result", subtype: "success", is_error: false },
    ];
    expect(messages.flatMap(read)).toEqual([
      { id: "session", kind: "session", status: "running", reports: "live" },
      { id: "msg_1:0", kind: "reasoning", status: "running", text: "" },
      { id: "msg_1:0", kind: "reasoning", status: "running", append: "The diff" },
      { id: "msg_1:0", kind: "reasoning", status: "completed", text: "The diff rounds." },
      { id: "msg_1:1", kind: "answer", status: "running" },
      { id: "msg_1:1", kind: "answer", status: "completed" },
      { id: "session", kind: "session", status: "completed" },
    ]);
  });

  it("follows a tool call to its result and says when a request was retried or failed", () => {
    const read = makeClaudeReviewActivity();
    const messages = [
      {
        type: "assistant",
        message: {
          id: "msg_1",
          content: [
            { type: "text", text: "I will look." },
            { type: "tool_use", id: "toolu_9", name: "Read", input: { file: "a.ts" } },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "toolu_9", is_error: true, content: "No tools." },
          ],
        },
      },
      { type: "system", subtype: "api_retry", error: "overloaded" },
      { type: "result", subtype: "error_max_turns", is_error: true },
    ];
    expect(messages.flatMap(read)).toEqual([
      { id: "msg_1:0", kind: "message", status: "completed", text: "I will look." },
      { id: "toolu_9", kind: "tool", status: "running", title: "Read", text: '{"file":"a.ts"}' },
      { id: "toolu_9", kind: "tool", status: "failed", text: "No tools." },
      { id: "notice", kind: "notice", status: "failed", text: "overloaded" },
      { id: "session", kind: "session", status: "failed" },
    ]);
  });

  it("makes nothing of what it does not know", () => {
    const read = makeClaudeReviewActivity();
    for (const message of [
      null,
      { type: "system", subtype: "hook_started" },
      { type: "assistant", message: "text" },
      { type: "stream_event", event: { type: "ping" } },
      { type: "rate_limit_event" },
    ])
      expect(read(message)).toEqual([]);
  });
});
