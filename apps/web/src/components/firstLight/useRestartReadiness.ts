import { useAtomValue } from "@effect/atom-react";
import { flushWorkspace, useWorkspaceSaveFailure } from "../chat/workspacePersistence";
import { selectRunningSubprocessTerminalIds } from "@t3tools/client-runtime/state/terminal";
import { AuthTerminalReadScope, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useSyncExternalStore } from "react";

import {
  flushComposerDraftPersistence,
  getComposerDraftPersistenceStatus,
  subscribeComposerDraftPersistence,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { environmentCatalog } from "../../connection/catalog";
import { useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import {
  usePendingUserInputAnswers,
  useQuestionAttachmentPreparation,
} from "../../questionAttachments";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentScope } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { knownTerminalSessionsAtom, useKnownTerminalSessions } from "../../state/terminalSessions";
import { useMessageDeliveryStore } from "../chat/messageDelivery";
import { pendingDraftWork } from "../chat/pendingDraftWork";
import {
  hasPreparingComposerImages,
  useHasPreparingComposerImages,
} from "../chat/preparingComposerImages";
import {
  hasUnsavedProjectFiles,
  subscribeUnsavedProjectFiles,
} from "../files/projectFilesQueryState";
import { usePullRequestReviewStore } from "../pullRequest/pullRequestReviewStore";
import {
  evaluateRestartReadiness,
  hasFailedAttachmentUpload,
  hasInFlightMessageDelivery,
  hasInMemoryHeldImages,
  hasNonPersistedComposerImages,
  hasPendingQuestionAttachmentPrep,
  hasPendingUserInputDrafts,
  hasUnsavedPullRequestReview,
  hasUnuploadedComposerFiles,
  hasUploadingAttachmentUpload,
} from "./useRestartReadiness.logic";

export interface RestartReadiness {
  readonly draftsSaved: boolean;
  readonly problem: string | null;
  readonly check: () => Promise<boolean>;
}

const subscribePendingDraftWork = (listener: () => void) => pendingDraftWork.subscribe(listener);
const readHasPendingDraftWork = () => pendingDraftWork.hasAny();

export function useRestartReadiness(environmentId: EnvironmentId): RestartReadiness {
  const workspaceFailure = useWorkspaceSaveFailure();
  const composerPersistence = useSyncExternalStore(
    subscribeComposerDraftPersistence,
    getComposerDraftPersistenceStatus,
    getComposerDraftPersistenceStatus,
  );
  const hasPendingDraftWork = useSyncExternalStore(
    subscribePendingDraftWork,
    readHasPendingDraftWork,
    readHasPendingDraftWork,
  );
  const hasPreparingImages = useHasPreparingComposerImages();
  const hasNonPersistedImages = useComposerDraftStore((state) =>
    hasNonPersistedComposerImages(state.draftsByThreadKey),
  );
  const hasUnuploadedLocalFiles = useComposerDraftStore((state) =>
    hasUnuploadedComposerFiles(state.draftsByThreadKey),
  );
  const hasUploadingAttachment = useAttachmentUploadStore((state) =>
    hasUploadingAttachmentUpload(state.uploadsByImageId),
  );
  const hasFailedAttachment = useAttachmentUploadStore((state) =>
    hasFailedAttachmentUpload(state.uploadsByImageId),
  );
  const hasUnsavedProjectFilesState = useSyncExternalStore(
    subscribeUnsavedProjectFiles,
    hasUnsavedProjectFiles,
    hasUnsavedProjectFiles,
  );
  const hasPendingQuestionPrep = useQuestionAttachmentPreparation((state) =>
    hasPendingQuestionAttachmentPrep(state.counts),
  );
  const hasPendingAnswers = usePendingUserInputAnswers(hasPendingUserInputDrafts);
  const hasUnsavedPrReview = usePullRequestReviewStore(hasUnsavedPullRequestReview);
  const hasInFlightDelivery = useMessageDeliveryStore((state) =>
    hasInFlightMessageDelivery(state.held),
  );
  const hasHeldImages = useMessageDeliveryStore((state) => hasInMemoryHeldImages(state.held));

  const connectionResult = useAtomValue(environmentCatalog.stateAtom(environmentId));
  const connectionPhase = Option.getOrNull(
    Option.map(AsyncResult.value(connectionResult), (state) => state.phase),
  );
  const shell = useAtomValue(environmentShell.stateValueAtom(environmentId));
  const terminalSessions = useKnownTerminalSessions({ environmentId, threadId: null });
  const runningTerminalCount = selectRunningSubprocessTerminalIds(terminalSessions ?? []).length;

  const readiness = evaluateRestartReadiness({
    composerPersistence,
    workspaceSaveFailed: workspaceFailure !== null,
    hasPendingDraftWork,
    hasPreparingImages,
    hasNonPersistedImages,
    hasUnuploadedLocalFiles,
    hasUploadingAttachment,
    hasFailedAttachment,
    hasUnsavedProjectFiles: hasUnsavedProjectFilesState,
    hasPendingQuestionAttachmentPrep: hasPendingQuestionPrep,
    hasPendingUserInputDrafts: hasPendingAnswers,
    hasUnsavedPullRequestReview: hasUnsavedPrReview,
    hasInFlightMessageDelivery: hasInFlightDelivery,
    hasInMemoryHeldImages: hasHeldImages,
    connectionPhase,
    shellStatus: shell.status,
    snapshot: Option.getOrNull(shell.snapshot),
    runningTerminalCount,
  });

  const check = async (): Promise<boolean> => {
    const flushResult = flushComposerDraftPersistence();
    const workspaceSaved = flushWorkspace();
    const draftState = useComposerDraftStore.getState();
    const uploadState = useAttachmentUploadStore.getState();
    const heldMessages = useMessageDeliveryStore.getState().held;
    const latestConnectionResult = appAtomRegistry.get(environmentCatalog.stateAtom(environmentId));
    const latestConnectionPhase = Option.getOrNull(
      Option.map(AsyncResult.value(latestConnectionResult), (state) => state.phase),
    );
    const latestShell = appAtomRegistry.get(environmentShell.stateValueAtom(environmentId));
    const latestTerminalSessions = readEnvironmentScope(environmentId, AuthTerminalReadScope)
      ? appAtomRegistry.get(knownTerminalSessionsAtom(environmentId, null))
      : null;

    const latest = evaluateRestartReadiness({
      composerPersistence: getComposerDraftPersistenceStatus(),
      workspaceSaveFailed: !workspaceSaved,
      flushResult,
      hasPendingDraftWork: pendingDraftWork.hasAny(),
      hasPreparingImages: hasPreparingComposerImages(),
      hasNonPersistedImages: hasNonPersistedComposerImages(draftState.draftsByThreadKey),
      hasUnuploadedLocalFiles: hasUnuploadedComposerFiles(draftState.draftsByThreadKey),
      hasUploadingAttachment: hasUploadingAttachmentUpload(uploadState.uploadsByImageId),
      hasFailedAttachment: hasFailedAttachmentUpload(uploadState.uploadsByImageId),
      hasUnsavedProjectFiles: hasUnsavedProjectFiles(),
      hasPendingQuestionAttachmentPrep: hasPendingQuestionAttachmentPrep(
        useQuestionAttachmentPreparation.getState().counts,
      ),
      hasPendingUserInputDrafts: hasPendingUserInputDrafts(usePendingUserInputAnswers.getState()),
      hasUnsavedPullRequestReview: hasUnsavedPullRequestReview(
        usePullRequestReviewStore.getState(),
      ),
      hasInFlightMessageDelivery: hasInFlightMessageDelivery(heldMessages),
      hasInMemoryHeldImages: hasInMemoryHeldImages(heldMessages),
      connectionPhase: latestConnectionPhase,
      shellStatus: latestShell.status,
      snapshot: Option.getOrNull(latestShell.snapshot),
      runningTerminalCount: selectRunningSubprocessTerminalIds(latestTerminalSessions ?? []).length,
    });
    return flushResult.ok && latest.canRestart;
  };

  return {
    draftsSaved: readiness.draftsSaved,
    problem: readiness.problem,
    check,
  };
}
