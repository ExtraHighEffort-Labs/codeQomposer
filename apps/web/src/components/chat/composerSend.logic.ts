import type {
  EnvironmentId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  ThreadContextRecord,
  ThreadId,
} from "@t3tools/contracts";
import { supportsModelComparison } from "./modelComparison.logic";
import { msg, mSource } from "gt-react";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { MessageResolver } from "../../i18n/messages";
import type { ComposerThreadDraftState } from "../../composerDraftStore";

export function hasTicketRequest(
  threadId: ThreadId,
  messages: ReadonlyArray<
    Pick<
      OrchestrationV2ConversationMessage,
      | "id"
      | "threadId"
      | "context"
      | "role"
      | "createdBy"
      | "creationSource"
      | "senderThreadId"
      | "linkedSender"
      | "scheduledTaskId"
    >
  >,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "userMessageId" | "threadId" | "design">>,
) {
  return messages.some(
    (message) =>
      message.context?.tickets !== undefined &&
      !message.context.guest &&
      message.threadId === threadId &&
      message.role === "user" &&
      message.createdBy === "user" &&
      (message.creationSource === "web" || message.creationSource === "mobile") &&
      !message.senderThreadId &&
      !message.linkedSender &&
      !message.scheduledTaskId &&
      runs.some(
        (run) => run.userMessageId === message.id && run.threadId === threadId && !run.design,
      ),
  );
}

/** Compare user content, including edited image bytes, without treating upload metadata as an edit. */
export function composerDraftContentChanged(
  before: ComposerThreadDraftState | null,
  after: ComposerThreadDraftState | null,
): boolean {
  if (before === after) return false;
  if (!before || !after) return true;
  const sameIds = (left: ReadonlyArray<{ id: string }>, right: ReadonlyArray<{ id: string }>) =>
    left.length === right.length && left.every((item, index) => item.id === right[index]?.id);
  return (
    before.prompt !== after.prompt ||
    !sameIds(before.images, after.images) ||
    before.images.some((image, index) => image.file !== after.images[index]?.file) ||
    !sameIds(before.files, after.files) ||
    before.terminalContexts !== after.terminalContexts ||
    before.previewAnnotations !== after.previewAnnotations ||
    before.reviewComments !== after.reviewComments ||
    before.threadContexts !== after.threadContexts ||
    before.environmentContexts !== after.environmentContexts ||
    before.knowledge !== after.knowledge ||
    before.tickets !== after.tickets ||
    before.replyTo !== after.replyTo
  );
}

/** Attached threads the prompt still links to; replacing linked text leaves stale records. */
export function referencedThreadContexts(draft: {
  readonly prompt: string;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
}): ReadonlyArray<ThreadContextRecord> {
  if (draft.threadContexts.length === 0) return [];
  const referenced = new Set(
    collectComposerContextReferences(draft.prompt).map((reference) => reference.contextId),
  );
  return draft.threadContexts.filter((record) => referenced.has(record.contextId));
}

interface ThreadReaders {
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly candidateEnvironmentIds: ReadonlyArray<EnvironmentId>;
  /** The draft's machine and the machines it links to, which the send guard also checks. */
  readonly draftEnvironmentId: EnvironmentId | null;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
}

/**
 * The candidates whose agent can read every attached thread. A machine holding all of them
 * comes first; only without one does the draft's machine count through its links.
 */
export function environmentsReadingEveryThread(input: ThreadReaders): EnvironmentId[] {
  const owners = input.candidateEnvironmentIds.filter((environmentId) =>
    input.threadContexts.every((record) => record.environmentId === environmentId),
  );
  if (owners.length > 0) return owners;
  return input.candidateEnvironmentIds.filter(
    (environmentId) =>
      environmentId === input.draftEnvironmentId &&
      input.threadContexts.every(
        (record) =>
          record.environmentId === environmentId ||
          input.linkedEnvironments.has(record.environmentId),
      ),
  );
}

/** Why a send waits for the user to pick a machine when no machine was chosen automatically. */
export function loadBalancingSendWarning(
  input: ThreadReaders & { readonly pending: boolean },
  resolve: MessageResolver = mSource,
) {
  if (input.pending) {
    return {
      title: resolve(msg("Checking machine resources")),
      description: resolve(
        msg("Resource checks are still running. You can choose a machine in the composer."),
      ),
    };
  }
  const noMachineReadsEveryThread =
    input.threadContexts.length > 0 && environmentsReadingEveryThread(input).length === 0;
  return {
    title: resolve(msg("Choose a machine to continue")),
    description: noMachineReadsEveryThread
      ? resolve(
          msg(
            "No machine can read every attached thread. Choose a machine in the composer or remove the threads.",
          ),
        )
      : resolve(
          msg(
            "No eligible machine has available resources. Choose a machine in the composer to override.",
          ),
        ),
  };
}

export function multipleModelSendBlock(input: {
  readonly selectionCount: number;
  readonly capabilities: Parameters<typeof supportsModelComparison>[0];
  readonly isLocalDraftThread: boolean;
  readonly isGitRepo: boolean;
  readonly branch: string | null;
}): "server-outdated" | "needs-new-git-thread" | null {
  if (!supportsModelComparison(input.capabilities)) return "server-outdated";
  if (
    !input.isLocalDraftThread ||
    !input.isGitRepo ||
    !input.branch ||
    input.selectionCount === 0
  ) {
    return "needs-new-git-thread";
  }
  return null;
}

/** Why a message sent over pending approvals did not go out, or null to stop quietly. */
export function approvalRedirectNotice(
  input: {
    readonly draftChanged: boolean;
    readonly declined: boolean;
    readonly approvalResponding: boolean;
    readonly approvalArrived: boolean;
  },
  resolve: MessageResolver = mSource,
): string | null {
  if (input.draftChanged) {
    return input.declined
      ? resolve(msg("Approval declined. Your message changed, so it wasn't sent."))
      : resolve(msg("Your message changed, so it wasn't sent."));
  }
  if (input.approvalResponding) {
    return resolve(msg("An approval is already being answered, so your message wasn't sent."));
  }
  if (input.declined && input.approvalArrived) {
    return resolve(msg("Another approval arrived, so your message wasn't sent."));
  }
  return null;
}

/**
 * Decides whether a failed composer send leaves delivery open. Retrying an untouched copy of an
 * earlier uncertain send keeps that uncertainty open even if the repeat is refused (for example,
 * because the first send already claimed the pending upload), unless the server proved the draft's
 * bootstrap thread was deleted.
 */
export function resolveFailedSendRecovery<Turn>(input: {
  readonly failureMayHaveArrived: boolean;
  readonly dispatched: { readonly turn: Turn; readonly onArrived: () => void } | null;
  readonly original: Turn | null;
  readonly bootstrapThreadDeleted: boolean;
}): {
  readonly openSend: { readonly turn: Turn; readonly onArrived: () => void } | null;
  readonly deliveryUnknown: boolean;
} {
  if (input.dispatched !== null && input.failureMayHaveArrived) {
    return { openSend: input.dispatched, deliveryUnknown: true };
  }
  if (input.dispatched !== null && input.original !== null && !input.bootstrapThreadDeleted) {
    return {
      openSend: { turn: input.original, onArrived: input.dispatched.onArrived },
      deliveryUnknown: true,
    };
  }
  return { openSend: null, deliveryUnknown: false };
}
