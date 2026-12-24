import type { TextGenerationActivity } from "@t3tools/provider-core/server/textGeneration";

/** Reads what a reviewer's CLI prints while it answers. Only what a line says becomes activity. */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const textOf = (value: unknown) => (typeof value === "string" ? value : "");

function parsed(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** The assessment itself, which is checked and saved as advice rather than shown as it arrives. */
const isAssessment = (text: string) => {
  const value = parsed(text.trim());
  return isRecord(value) && Array.isArray(value.findings) && Array.isArray(value.unverified);
};

function codexItem(item: Record<string, unknown>, done: boolean): TextGenerationActivity | null {
  const id = textOf(item.id);
  if (!id) return null;
  const status =
    item.status === "failed" || item.status === "declined"
      ? "failed"
      : done
        ? "completed"
        : "running";
  switch (item.type) {
    case "reasoning":
      return { id, kind: "reasoning", status, text: textOf(item.text) };
    case "agent_message":
      return isAssessment(textOf(item.text))
        ? { id, kind: "answer", status }
        : { id, kind: "message", status, text: textOf(item.text) };
    case "command_execution":
      return {
        id,
        kind: "tool",
        status,
        title: textOf(item.command),
        text: textOf(item.aggregated_output),
      };
    case "mcp_tool_call":
      return {
        id,
        kind: "tool",
        status,
        title: [textOf(item.server), textOf(item.tool)].filter(Boolean).join("."),
        text: isRecord(item.error) ? textOf(item.error.message) : "",
      };
    case "web_search":
      return { id, kind: "tool", status, title: textOf(item.query), text: "" };
    case "error":
      return { id, kind: "notice", status: "failed", text: textOf(item.message) };
    default:
      return null;
  }
}

/** One event of `codex exec --json`, which reports a step once it is done. */
export function codexReviewActivity(event: unknown): ReadonlyArray<TextGenerationActivity> {
  if (!isRecord(event)) return [];
  switch (event.type) {
    case "thread.started":
      return [{ id: "session", kind: "session", status: "running", reports: "steps" }];
    case "item.started":
    case "item.updated":
    case "item.completed": {
      const item = isRecord(event.item)
        ? codexItem(event.item, event.type === "item.completed")
        : null;
      return item ? [item] : [];
    }
    case "turn.completed":
      return [{ id: "session", kind: "session", status: "completed" }];
    case "turn.failed":
      return [
        {
          id: "failure",
          kind: "notice",
          status: "failed",
          text: isRecord(event.error) ? textOf(event.error.message) : "",
        },
        { id: "session", kind: "session", status: "failed" },
      ];
    // Codex says this when it retries a dropped connection, so it is not the end of the review.
    case "error":
      return [{ id: "notice", kind: "notice", status: "failed", text: textOf(event.message) }];
    default:
      return [];
  }
}

/** One JSON line of a CLI's output, or nothing when it is not one. */
export const parseActivityLine = (line: string) =>
  line.trimStart().startsWith("{") ? parsed(line) : undefined;

const STRUCTURED_ANSWER = "StructuredOutput";

/**
 * Messages of one `claude -p --output-format stream-json` run. Partial messages carry text as it is
 * written; the whole block that follows replaces it under the same id.
 */
export function makeClaudeReviewActivity() {
  let streaming = "";
  // Whole blocks of one message arrive one by one, in the order they were streamed.
  const arrived = new Map<string, number>();
  // The call that hands over the assessment has a result too, which says nothing of its own.
  const answers = new Set<string>();
  const block = (
    id: string,
    content: Record<string, unknown>,
    done: boolean,
  ): TextGenerationActivity | null => {
    const status = done ? "completed" : "running";
    switch (content.type) {
      case "thinking":
        return { id, kind: "reasoning", status, text: textOf(content.thinking) };
      case "redacted_thinking":
        return { id, kind: "reasoning", status, text: "" };
      case "text":
        return isAssessment(textOf(content.text))
          ? { id, kind: "answer", status }
          : { id, kind: "message", status, text: textOf(content.text) };
      case "tool_use":
        if (content.name === STRUCTURED_ANSWER) answers.add(textOf(content.id));
        return content.name === STRUCTURED_ANSWER
          ? { id, kind: "answer", status }
          : {
              // Its result names the call, not the block.
              id: textOf(content.id) || id,
              kind: "tool",
              status: "running",
              title: textOf(content.name),
              ...(done && isRecord(content.input) && Object.keys(content.input).length > 0
                ? { text: JSON.stringify(content.input) }
                : {}),
            };
      default:
        return null;
    }
  };
  const streamed = (event: Record<string, unknown>): ReadonlyArray<TextGenerationActivity> => {
    if (event.type === "message_start") {
      streaming = isRecord(event.message) ? textOf(event.message.id) : "";
      return [];
    }
    const id = `${streaming}:${String(event.index)}`;
    if (event.type === "content_block_start" && isRecord(event.content_block)) {
      const started = block(id, event.content_block, false);
      return started ? [started] : [];
    }
    if (event.type !== "content_block_delta" || !isRecord(event.delta)) return [];
    const { delta } = event;
    if (delta.type === "thinking_delta")
      return [{ id, kind: "reasoning", status: "running", append: textOf(delta.thinking) }];
    if (delta.type === "text_delta")
      return [{ id, kind: "message", status: "running", append: textOf(delta.text) }];
    return [];
  };
  return (message: unknown): ReadonlyArray<TextGenerationActivity> => {
    if (!isRecord(message)) return [];
    switch (message.type) {
      case "system":
        if (message.subtype === "init")
          return [{ id: "session", kind: "session", status: "running", reports: "live" }];
        if (message.subtype === "api_retry")
          return [{ id: "notice", kind: "notice", status: "failed", text: textOf(message.error) }];
        return [];
      case "stream_event":
        return isRecord(message.event) ? streamed(message.event) : [];
      case "assistant": {
        if (!isRecord(message.message) || !Array.isArray(message.message.content)) return [];
        const owner = textOf(message.message.id);
        return message.message.content.flatMap((content) => {
          if (!isRecord(content)) return [];
          const index = arrived.get(owner) ?? 0;
          arrived.set(owner, index + 1);
          const whole = block(`${owner}:${index}`, content, true);
          return whole ? [whole] : [];
        });
      }
      case "user": {
        if (!isRecord(message.message) || !Array.isArray(message.message.content)) return [];
        return message.message.content.flatMap((content): TextGenerationActivity[] =>
          isRecord(content) &&
          content.type === "tool_result" &&
          textOf(content.tool_use_id) &&
          !answers.has(textOf(content.tool_use_id))
            ? [
                {
                  id: textOf(content.tool_use_id),
                  kind: "tool",
                  status: content.is_error === true ? "failed" : "completed",
                  ...(typeof content.content === "string" ? { text: content.content } : {}),
                },
              ]
            : [],
        );
      }
      case "result":
        return [
          {
            id: "session",
            kind: "session",
            status: message.is_error === true ? "failed" : "completed",
          },
        ];
      default:
        return [];
    }
  };
}
