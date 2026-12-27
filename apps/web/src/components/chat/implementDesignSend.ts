import {
  CommandId,
  type DesignSnapshot,
  MessageId,
  type OrchestrationV2ThreadProjection,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { type M, msg } from "gt-react";

import { randomUUID } from "~/lib/utils";
import type { ReviewedFeedbackBlock } from "./reviewedFeedbackSend";

export type DesignTurnRequest =
  | { readonly kind: "implement"; readonly snapshot: DesignSnapshot }
  | {
      readonly kind: "retry";
      readonly runId: RunId;
      readonly switchToCode: () => Promise<boolean>;
    };

/** Reuse the stored request exactly. Never promote a notification or agent instruction to Code. */
export function designRetryMessage(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages"> | undefined,
  threadId: ThreadId,
  runId: RunId,
) {
  const run = projection?.runs.at(-1);
  if (
    !run ||
    run.id !== runId ||
    run.threadId !== threadId ||
    run.design?.mode !== "design" ||
    !["completed", "failed", "interrupted"].includes(run.status)
  )
    return null;
  // A steer shares the run ID with its first message. There is no safe retry target in that case.
  const requests = projection?.messages.filter(
    (message) => message.runId === runId && message.role === "user",
  );
  const request = requests?.length === 1 ? requests[0] : undefined;
  if (
    !request ||
    request.id !== run.userMessageId ||
    request.threadId !== threadId ||
    request.createdBy !== "user" ||
    request.context?.guest ||
    request.scheduledTaskId ||
    request.notification ||
    request.workflowScript ||
    request.senderThreadId ||
    request.linkedSender ||
    request.delegatedCompletion ||
    request.idleCompaction ||
    (!request.text.trim() && !request.attachments.length)
  )
    return null;
  const { text, attachments, context } = request;
  return { text, attachments, ...(context ? { context } : {}) };
}

export function implementDesignBlockMessage(block: ReviewedFeedbackBlock, m: M): string {
  switch (block) {
    case "unavailable":
      return m(msg("This chat can't build a design right now. Send a message in it first."));
    case "offline":
      return m(msg("Not connected. Try again once the machine reconnects."));
    case "busy":
      return m(msg("The agent is still working. Try again when it finishes."));
    case "request-open":
      return m(msg("Answer the agent's open request in the chat first."));
    case "editing":
      return m(msg("Finish editing the queued message in the chat first."));
    case "model-unavailable":
      return m(msg("The selected model is unavailable. Choose another model first."));
    case "multiple-models":
      return m(msg("Choose one model to build a design."));
    case "needs-composer":
      return m(msg("Send your next message from the composer first, then build the design."));
  }
}

interface Attempt {
  readonly target: string;
  readonly commandId: CommandId;
  readonly messageId: MessageId;
}

const attempts = new Map<string, Attempt & { readonly acceptedAt: number | null }>();
// Its message normally shows within a second. A later press after a rewind must work again.
const SHOWS_WITHIN_MS = 30_000;

/**
 * The command to send for a build. One whose answer was lost is sent again as the same command, so
 * asking twice can't start it twice. Null while an accepted one has not shown up in the chat yet.
 */
export function implementDesignAttempt(
  threadKey: string,
  target: string,
  messages: readonly { readonly id: MessageId }[],
  now = Date.now(),
): Attempt | null {
  const earlier = attempts.get(threadKey);
  if (earlier && !messages.some(({ id }) => id === earlier.messageId)) {
    if (earlier.acceptedAt === null) {
      if (earlier.target === target) return earlier;
    } else if (now - earlier.acceptedAt < SHOWS_WITHIN_MS) return null;
  }
  const id = `implement-design:${randomUUID()}`;
  return { target, commandId: CommandId.make(id), messageId: MessageId.make(id) };
}

export function settleImplementDesign(
  threadKey: string,
  { target, commandId, messageId }: Attempt,
  outcome: "accepted" | "refused" | "unknown",
) {
  if (outcome === "refused") attempts.delete(threadKey);
  else
    attempts.set(threadKey, {
      target,
      commandId,
      messageId,
      acceptedAt: outcome === "accepted" ? Date.now() : null,
    });
}
