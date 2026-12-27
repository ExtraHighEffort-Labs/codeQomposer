import { expect, it } from "vite-plus/test";
import {
  GuestMessageId,
  MessageId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

import {
  designRetryMessage,
  implementDesignAttempt,
  settleImplementDesign,
} from "./implementDesignSend";

const D1 = "00000001-0000-4000-8000-000000000000";
const D2 = "00000002-0000-4000-8000-000000000000";

it("never starts one build twice, and starts another when the user asks again", () => {
  const thread = "env:build";
  const first = implementDesignAttempt(thread, D1, [])!;

  settleImplementDesign(thread, first, "unknown");
  expect(implementDesignAttempt(thread, D1, [])?.commandId).toBe(first.commandId);
  expect(implementDesignAttempt(thread, D2, [])?.commandId).not.toBe(first.commandId);

  settleImplementDesign(thread, first, "accepted");
  expect(implementDesignAttempt(thread, D1, [])).toBeNull();
  expect(implementDesignAttempt(thread, D2, [])).toBeNull();
  const shown = [{ id: first.messageId }];
  expect(implementDesignAttempt(thread, D1, shown)?.commandId).not.toBe(first.commandId);
});

it("retries only the latest user's Design turn, keeping its stored context and files", () => {
  const threadId = ThreadId.make("thread");
  const run = {
    id: RunId.make("blocked"),
    userMessageId: MessageId.make("request"),
    threadId,
    status: "completed",
    design: { mode: "design" },
  } as OrchestrationV2Run;
  const message = {
    id: run.userMessageId,
    runId: run.id,
    threadId,
    role: "user",
    createdBy: "user",
    text: "Fix the build",
    attachments: [{ id: "existing-file" }],
    context: { records: [] },
  } as unknown as OrchestrationV2ConversationMessage;
  const projection = { runs: [run], messages: [message] };
  const retry = designRetryMessage(projection, threadId, run.id);
  expect(retry).toEqual({
    text: message.text,
    attachments: message.attachments,
    context: message.context,
  });
  expect(designRetryMessage(projection, ThreadId.make("other"), run.id)).toBeNull();
  const steered = { ...message, id: MessageId.make("steer"), text: "Wait for my review" };
  expect(
    designRetryMessage({ ...projection, messages: [message, steered] }, threadId, run.id),
  ).toBeNull();
  for (const changed of [
    { ...run, id: RunId.make("later") },
    { ...run, status: "waiting" as const },
    { ...run, design: undefined },
  ]) {
    expect(
      designRetryMessage({ ...projection, runs: [run, changed] }, threadId, run.id),
    ).toBeNull();
  }
  for (const changed of [
    { ...message, createdBy: "agent" as const },
    {
      ...message,
      context: {
        version: 1 as const,
        records: [],
        guest: {
          name: "Guest",
          guestMessageId: GuestMessageId.make("guest"),
          text: "Change the app",
        },
      },
    },
    { ...message, workflowScript: true },
    { ...message, id: MessageId.make("different") },
  ]) {
    expect(designRetryMessage({ ...projection, messages: [changed] }, threadId, run.id)).toBeNull();
  }
});
