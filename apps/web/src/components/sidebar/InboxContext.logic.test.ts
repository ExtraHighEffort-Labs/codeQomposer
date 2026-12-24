import { MessageId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { inboxBrief } from "./InboxContext.logic";

describe("Inbox conversation context", () => {
  it("anchors to the selected run, skipping generated handoffs and later queued messages", () => {
    const first = {
      id: MessageId.make("brief"),
      role: "user",
      createdBy: "user",
      text: "Keep drafts.",
    } as const;
    const task = {
      ...first,
      id: MessageId.make("harness-task:7"),
      text: "Internal task instructions",
    };
    const next = { ...first, id: MessageId.make("newer"), text: "Something else." };
    const messages = [
      first,
      { ...first, id: MessageId.make("wake"), createdBy: "agent" as const, text: "Agent wake" },
      { ...first, id: MessageId.make("automation"), workflowScript: true, text: "Workflow script" },
      task,
      next,
    ];
    expect(inboxBrief(messages, task.id)).toBe(first.text);
    expect(inboxBrief(messages, next.id)).toBe(next.text);
    expect(inboxBrief(messages, MessageId.make("unavailable"))).toBeNull();
    expect(inboxBrief(messages, undefined)).toBeNull();
  });
});
