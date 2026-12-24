import { type M, mSource, msg } from "gt-react";
import {
  CommandId,
  MessageId,
  type OrchestrationV2ConversationMessage,
  type PreviewAnnotationContextRecord,
  type PreviewAnnotationPayload,
  type RunId,
} from "@t3tools/contracts";
import type { SessionPhase } from "../../types";

export type ReviewedFeedbackBlock =
  | "unavailable"
  | "busy"
  | "offline"
  | "request-open"
  | "editing"
  | "model-unavailable"
  | "multiple-models"
  | "needs-composer";

export interface ReviewedFeedbackState {
  readonly canOperate: boolean;
  /** A started conversation on this server, not a local draft or a new thread. */
  readonly regularThread: boolean;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly offline: boolean;
  readonly phase: SessionPhase;
  readonly requestOpen: boolean;
  readonly editing: boolean;
  readonly providerAvailable: boolean;
  readonly multipleModels: boolean;
  /** The next composer message carries a choice (fresh session, compaction) this send must not use up. */
  readonly composerTurnPending: boolean;
}

export function reviewedFeedbackBlock(state: ReviewedFeedbackState): ReviewedFeedbackBlock | null {
  if (!state.canOperate || !state.regularThread || state.loading) return "unavailable";
  if (state.offline) return "offline";
  if (state.busy || (state.phase !== "ready" && state.phase !== "disconnected")) return "busy";
  if (state.requestOpen) return "request-open";
  if (state.editing) return "editing";
  if (!state.providerAvailable) return "model-unavailable";
  if (state.multipleModels) return "multiple-models";
  if (state.composerTurnPending) return "needs-composer";
  return null;
}

export function reviewedFeedbackBlockMessage(block: ReviewedFeedbackBlock, m: M = mSource): string {
  switch (block) {
    case "unavailable":
      return m(msg("Feedback can't be sent to this chat right now."));
    case "offline":
      return m(msg("Not connected. Send the feedback once the environment reconnects."));
    case "busy":
      return m(msg("The agent is still working. Send the feedback when it finishes."));
    case "request-open":
      return m(msg("Answer the agent's open request before sending feedback."));
    case "editing":
      return m(msg("Finish editing the queued message before sending feedback."));
    case "model-unavailable":
      return m(msg("The selected model is unavailable. Choose another model, then send again."));
    case "multiple-models":
      return m(msg("Choose one model to send feedback."));
    case "needs-composer":
      return m(msg("Send your next message from the composer first, then send the feedback."));
  }
}

/** The same annotation always dispatches the same command, so the server replays a retry. */
export function reviewedFeedbackIds(annotation: Pick<PreviewAnnotationPayload, "id">) {
  return {
    commandId: CommandId.make(`preview-feedback:${annotation.id}`),
    messageId: MessageId.make(`preview-feedback:${annotation.id}`),
  };
}

export interface AcceptedFeedback {
  readonly record: PreviewAnnotationContextRecord;
  readonly runId: RunId | null;
}

/** The server's own copy of a sent review. A replayed send keeps the first payload, so only this proves what went. */
export function acceptedReviewedFeedback(
  messages: readonly Pick<OrchestrationV2ConversationMessage, "id" | "runId" | "context">[],
  id: string,
): AcceptedFeedback | null {
  const { messageId } = reviewedFeedbackIds({ id });
  const message = messages.find((entry) => entry.id === messageId);
  for (const record of message?.context?.records ?? []) {
    if (
      !("payload" in record) &&
      record.kind === "preview-annotation" &&
      record.annotationId === id
    )
      return { record, runId: message!.runId };
  }
  return null;
}

type Delivery =
  | { readonly status: "unknown"; readonly threadKey: string }
  | { readonly status: "done"; readonly threadKey: string; readonly runId: RunId | null };

export type ReviewedFeedbackClaim =
  | { readonly kind: "send" }
  | { readonly kind: "done"; readonly runId: RunId | null }
  | { readonly kind: "sending" }
  | { readonly kind: "other-thread" };

const sending = new Map<string, string>();
const deliveries = new Map<string, Delivery>();
const MAX_DELIVERIES = 64;

/** The last send of this annotation that ended without an answer; each such send gives a new object. */
export function unansweredFeedback(id: string): object | undefined {
  const delivery = deliveries.get(id);
  return delivery?.status === "unknown" ? delivery : undefined;
}

/** What a send of this annotation may do now; a claimed send must end in `settleReviewedFeedback`. */
export function claimReviewedFeedback(id: string, threadKey: string): ReviewedFeedbackClaim {
  const active = sending.get(id);
  if (active !== undefined) return { kind: active === threadKey ? "sending" : "other-thread" };
  const delivery = deliveries.get(id);
  if (delivery !== undefined && delivery.threadKey !== threadKey) return { kind: "other-thread" };
  switch (delivery?.status) {
    case "done":
      return { kind: "done", runId: delivery.runId };
    case "unknown":
    case undefined:
      deliveries.delete(id);
      sending.set(id, threadKey);
      return { kind: "send" };
  }
}

/**
 * `refused`: the server certainly did not take it, so the review may be sent afresh.
 * `unknown`: a retry reuses the same command id. An accepted command is final even if the run arrives later.
 */
export function settleReviewedFeedback(
  id: string,
  outcome:
    | { readonly status: "refused" }
    | { readonly status: "unknown" }
    | { readonly status: "done"; readonly runId: RunId | null },
): void {
  const threadKey = sending.get(id);
  if (threadKey === undefined) return;
  sending.delete(id);
  if (outcome.status === "refused") return;
  deliveries.set(id, { ...outcome, threadKey });
  if (deliveries.size > MAX_DELIVERIES) deliveries.delete(deliveries.keys().next().value!);
}
