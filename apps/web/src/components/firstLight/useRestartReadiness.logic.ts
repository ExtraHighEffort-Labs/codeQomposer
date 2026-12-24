import type { SupervisorConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentShellStatus } from "@t3tools/client-runtime/state/shell";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { OrchestrationV2ShellSnapshot, OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { mSource, msg } from "gt-react";

import type {
  ComposerDraftFlushResult,
  ComposerDraftPersistenceStatus,
} from "../../composerDraftStore";
import type { MessageResolver } from "../../i18n/messages";
import type { AttachmentUploadState } from "../../lib/attachmentUploadState";

const ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export interface RestartDraftImageRecord {
  readonly id: string;
}

export interface RestartDraftFileRecord {
  readonly file: File | null;
  readonly uploadedAttachmentId?: string;
}

export interface RestartComposerDraftRecord {
  readonly images: ReadonlyArray<RestartDraftImageRecord>;
  readonly files: ReadonlyArray<RestartDraftFileRecord>;
  readonly nonPersistedImageIds: ReadonlyArray<string>;
  readonly persistedAttachments: ReadonlyArray<RestartDraftImageRecord>;
}

export interface RestartHeldMessageRecord {
  readonly status: "unknown" | "checking" | "unanswered" | "missing" | "sending" | "refused";
  readonly snapshot: {
    readonly images: ReadonlyArray<unknown>;
  };
}

export interface RestartPullRequestReviewState {
  readonly drafts: Readonly<Record<string, ReadonlyArray<unknown>>>;
  readonly summaries: Readonly<Record<string, string>>;
}

export interface DraftReadinessInput {
  readonly composerPersistence: ComposerDraftPersistenceStatus;
  readonly workspaceSaveFailed?: boolean;
  readonly flushResult?: ComposerDraftFlushResult;
  readonly hasPendingDraftWork: boolean;
  readonly hasPreparingImages: boolean;
  readonly hasNonPersistedImages: boolean;
  readonly hasUnuploadedLocalFiles: boolean;
  readonly hasUploadingAttachment: boolean;
  readonly hasFailedAttachment: boolean;
  readonly hasUnsavedProjectFiles: boolean;
  readonly hasPendingQuestionAttachmentPrep: boolean;
  readonly hasPendingUserInputDrafts: boolean;
  readonly hasUnsavedPullRequestReview: boolean;
  readonly hasInFlightMessageDelivery: boolean;
  readonly hasInMemoryHeldImages: boolean;
}

export interface DraftReadinessResult {
  readonly draftsSaved: boolean;
  readonly problem: string | null;
}

export interface InterruptibleWorkCounts {
  readonly activeRunCount: number;
  readonly backgroundTaskThreadCount: number;
}

export interface RestartReadinessInput extends DraftReadinessInput {
  readonly connectionPhase: SupervisorConnectionPhase | null;
  readonly shellStatus: EnvironmentShellStatus;
  readonly snapshot: OrchestrationV2ShellSnapshot | null;
  readonly runningTerminalCount: number;
}

export interface RestartReadinessEvaluation extends DraftReadinessResult {
  readonly canRestart: boolean;
}

export function hasNonPersistedComposerImages(
  draftsByThreadKey: Readonly<Record<string, RestartComposerDraftRecord>>,
): boolean {
  for (const draft of Object.values(draftsByThreadKey)) {
    if (draft.nonPersistedImageIds.length > 0) return true;
    if (draft.images.length === 0) continue;
    const persistedIds = new Set(draft.persistedAttachments.map((attachment) => attachment.id));
    if (draft.images.some((image) => !persistedIds.has(image.id))) return true;
  }
  return false;
}

export function hasUnuploadedComposerFiles(
  draftsByThreadKey: Readonly<Record<string, RestartComposerDraftRecord>>,
): boolean {
  for (const draft of Object.values(draftsByThreadKey)) {
    if (draft.files.some((file) => file.file !== null && file.uploadedAttachmentId === undefined)) {
      return true;
    }
  }
  return false;
}

export function hasUploadingAttachmentUpload(
  uploadsByImageId: Readonly<Record<string, Pick<AttachmentUploadState, "status">>>,
): boolean {
  for (const upload of Object.values(uploadsByImageId)) {
    if (upload.status === "uploading") return true;
  }
  return false;
}

export function hasFailedAttachmentUpload(
  uploadsByImageId: Readonly<Record<string, Pick<AttachmentUploadState, "status">>>,
): boolean {
  for (const upload of Object.values(uploadsByImageId)) {
    if (upload.status === "failed") return true;
  }
  return false;
}

export function hasPendingQuestionAttachmentPrep(
  counts: Readonly<Record<string, number>>,
): boolean {
  for (const count of Object.values(counts)) {
    if (count > 0) return true;
  }
  return false;
}

export function hasPendingUserInputDrafts(
  answersByKey: Readonly<Record<string, Readonly<Record<string, PendingUserInputDraftAnswer>>>>,
): boolean {
  for (const byQuestion of Object.values(answersByKey)) {
    for (const answer of Object.values(byQuestion)) {
      if (
        (answer.customAnswer?.trim().length ?? 0) > 0 ||
        (answer.selectedOptionValues?.length ?? 0) > 0
      ) {
        return true;
      }
    }
  }
  return false;
}

export function hasUnsavedPullRequestReview(state: RestartPullRequestReviewState): boolean {
  for (const comments of Object.values(state.drafts)) {
    if (comments.length > 0) return true;
  }
  for (const summary of Object.values(state.summaries)) {
    if (summary.trim().length > 0) return true;
  }
  return false;
}

export function hasInFlightMessageDelivery(held: ReadonlyArray<RestartHeldMessageRecord>): boolean {
  return held.some((message) => message.status === "sending" || message.status === "checking");
}

export function hasInMemoryHeldImages(held: ReadonlyArray<RestartHeldMessageRecord>): boolean {
  return held.some((message) => message.snapshot.images.length > 0);
}

export function countInterruptibleEnvironmentWork(
  snapshot: OrchestrationV2ShellSnapshot | null,
): InterruptibleWorkCounts {
  if (snapshot === null) {
    return { activeRunCount: 0, backgroundTaskThreadCount: 0 };
  }
  let activeRunCount = 0;
  let backgroundTaskThreadCount = 0;
  for (const thread of snapshot.threads) {
    if (thread.deletedAt !== null) continue;
    const hasActiveRun =
      thread.activeRunId !== null ||
      ACTIVE_RUN_STATUSES.has(thread.status) ||
      (thread.activityRunStatus != null && ACTIVE_RUN_STATUSES.has(thread.activityRunStatus));
    if (hasActiveRun) {
      activeRunCount += 1;
      continue;
    }
    if ((thread.pendingBackgroundTasks?.length ?? 0) > 0) {
      backgroundTaskThreadCount += 1;
    }
  }
  return { activeRunCount, backgroundTaskThreadCount };
}

export function evaluateDraftReadiness(
  input: DraftReadinessInput,
  resolve: MessageResolver = mSource,
): DraftReadinessResult {
  const { composerPersistence, flushResult } = input;
  if (input.workspaceSaveFailed) {
    return {
      draftsSaved: false,
      problem: resolve(
        msg(
          "Some tabs or reading positions could not be saved. Check your browser storage before restarting.",
        ),
      ),
    };
  }
  if (
    !composerPersistence.durable ||
    (flushResult?.ok === false && flushResult.reason === "unavailable")
  ) {
    return {
      draftsSaved: false,
      problem: resolve(
        msg(
          "Browser storage is unavailable, so composer drafts cannot be saved before restarting.",
        ),
      ),
    };
  }
  if (
    composerPersistence.failed ||
    (flushResult?.ok === false && flushResult.reason === "failed")
  ) {
    return {
      draftsSaved: false,
      problem: resolve(
        msg("Could not save composer drafts. Check available storage and try again."),
      ),
    };
  }
  if (
    composerPersistence.pending ||
    (flushResult?.ok === false && flushResult.reason === "pending")
  ) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Composer drafts are still saving.")),
    };
  }
  if (input.hasPendingDraftWork) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Draft attachments or context are still being added.")),
    };
  }
  if (input.hasPreparingImages) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Composer images are still being prepared.")),
    };
  }
  if (input.hasNonPersistedImages) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Some composer images are not saved yet and would be lost on restart.")),
    };
  }
  if (input.hasUploadingAttachment) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Attachments are still uploading.")),
    };
  }
  if (input.hasFailedAttachment) {
    return {
      draftsSaved: false,
      problem: resolve(msg("An attachment upload failed and has not been saved.")),
    };
  }
  if (input.hasUnuploadedLocalFiles) {
    return {
      draftsSaved: false,
      problem: resolve(
        msg(
          "Some draft files have not finished uploading and would need to be attached again after restarting.",
        ),
      ),
    };
  }
  if (input.hasUnsavedProjectFiles) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Unsaved file edits would be lost on restart.")),
    };
  }
  if (input.hasPendingQuestionAttachmentPrep) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Question attachments are still being prepared.")),
    };
  }
  if (input.hasPendingUserInputDrafts) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Unsent answers to a pending question would be lost on restart.")),
    };
  }
  if (input.hasUnsavedPullRequestReview) {
    return {
      draftsSaved: false,
      problem: resolve(msg("Unsaved pull request review comments would be lost on restart.")),
    };
  }
  if (input.hasInFlightMessageDelivery) {
    return {
      draftsSaved: false,
      problem: resolve(msg("A message is still being sent or checked.")),
    };
  }
  if (input.hasInMemoryHeldImages) {
    return {
      draftsSaved: false,
      problem: resolve(msg("An undelivered message has images that would not survive a restart.")),
    };
  }
  return { draftsSaved: true, problem: null };
}

export function evaluateRestartReadiness(
  input: RestartReadinessInput,
  resolve: MessageResolver = mSource,
): RestartReadinessEvaluation {
  const drafts = evaluateDraftReadiness(input, resolve);
  if (!drafts.draftsSaved) {
    return { draftsSaved: false, problem: drafts.problem, canRestart: false };
  }
  if (input.connectionPhase !== "connected") {
    return {
      draftsSaved: true,
      problem: resolve(msg("Cannot verify running agents while disconnected from this computer.")),
      canRestart: false,
    };
  }
  if (input.shellStatus !== "live" || input.snapshot === null) {
    return {
      draftsSaved: true,
      problem: resolve(msg("Cannot verify running agents until the workspace finishes syncing.")),
      canRestart: false,
    };
  }
  const { activeRunCount, backgroundTaskThreadCount } = countInterruptibleEnvironmentWork(
    input.snapshot,
  );
  if (activeRunCount > 0) {
    return {
      draftsSaved: true,
      problem:
        activeRunCount === 1
          ? resolve(msg("Wait for 1 active agent run to finish before restarting."))
          : resolve(
              msg`Wait for ${{ count: activeRunCount }} active agent runs to finish before restarting.`,
            ),
      canRestart: false,
    };
  }
  if (backgroundTaskThreadCount > 0) {
    return {
      draftsSaved: true,
      problem: resolve(
        msg("Background agent work is still running and would be interrupted by restarting."),
      ),
      canRestart: false,
    };
  }
  if (input.runningTerminalCount > 0) {
    return {
      draftsSaved: true,
      problem: resolve(msg("Stop running terminal commands before restarting.")),
      canRestart: false,
    };
  }
  return { draftsSaved: true, problem: null, canRestart: true };
}
