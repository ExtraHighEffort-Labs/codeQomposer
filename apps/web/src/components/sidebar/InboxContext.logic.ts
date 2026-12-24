import {
  isPlanProposalMessage,
  isPlannedTaskMessage,
  type MessageId,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";

type BriefMessage = Pick<
  OrchestrationV2ConversationMessage,
  | "id"
  | "role"
  | "createdBy"
  | "text"
  | "workflowScript"
  | "scheduledTaskId"
  | "senderThreadId"
  | "notification"
>;

// A later queued turn or generated handoff is not the brief that led to this request.
export function inboxBriefMessage(
  messages: readonly BriefMessage[],
  anchor: MessageId | undefined,
) {
  if (!anchor) return null;
  for (let i = messages.findLastIndex((one) => one.id === anchor); i >= 0; i--) {
    const message = messages[i]!;
    if (
      message.role === "user" &&
      message.createdBy === "user" &&
      !message.workflowScript &&
      !message.scheduledTaskId &&
      !message.senderThreadId &&
      !message.notification &&
      !isPlanProposalMessage(message.id) &&
      !isPlannedTaskMessage(message.id) &&
      message.text.trim()
    )
      return message;
  }
  return null;
}

export function inboxBrief(messages: readonly BriefMessage[], anchor: MessageId | undefined) {
  return inboxBriefMessage(messages, anchor)?.text ?? null;
}
