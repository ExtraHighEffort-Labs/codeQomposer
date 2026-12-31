import {
  composerFileAttachmentMimeType,
  composerImageDedupKey,
  rememberComposerImageBytes,
} from "./components/chat/composerAttachmentFiles";
import {
  clearComposerDraftHistory,
  clearComposerDraftHistoryWhere,
  forgetComposerDraftEditorState,
} from "@t3tools/client-runtime/composer-editor/draft-history-cache";
import {
  clearPendingKeysWhere,
  hasPendingKeys,
  movePendingKeys,
} from "./components/chat/pendingKeys";
import { countPreparingComposerImages } from "./components/chat/preparingComposerImages";
import { base64Bytes } from "./lib/base64";
import { elementContextToPreviewAnnotation } from "./lib/elementContext";
import {
  ResponseContextRecord,
  ElementContextDetails,
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  EnvironmentId,
  KnowledgeSelection,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ProviderInteractionMode,
  ProviderDriverKind,
  RunId,
  ProviderOptionSelection,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ProviderOptionSelections,
  PreviewAnnotationPayloadSchema,
  PastedTextAttachmentSource,
  type PreviewAnnotationPayload,
  RuntimeMode,
  ThreadContextRecord,
  ThreadDesign,
  ThreadGroup,
  sameThreadGroup,
  EnvironmentContextRecord,
  type ServerProvider,
  type ScopedProjectRef,
  type ScopedThreadRef,
  ThreadId,
  SnapShotSource,
} from "@t3tools/contracts";
import {
  lazyScopedThreadKeySet,
  parseScopedProjectKey,
  parseScopedThreadKey,
  scopedProjectKey,
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import { DeepMutable } from "effect/Types";
import {
  createModelSelection,
  draftModelPickMatchesThread,
  normalizeCustomModelSlug,
  normalizeModelSlug,
} from "@t3tools/shared/model";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import type {
  EnvironmentShellState,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { subscribeMovedThreadDrafts } from "@t3tools/client-runtime/state/peerLinks";
import { waitForDraftHeroTransition } from "./components/chat/draftHeroTransition";
import { readThreadPreviewState } from "./previewStateStore";
import {
  readInstanceCustomModels,
  resolveAppModelSelection,
  resolveAppModelSelectionForInstance,
} from "./modelSelection";
import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ChatFileAttachment,
  type ChatImageAttachment,
  videoMimeType,
} from "./types";
import {
  type TerminalContextDraft,
  migrateLegacyTerminalContextPlaceholders,
  normalizeTerminalContextText,
} from "./lib/terminalContext";
import {
  appendInlineContextReference,
  type ComposerContextReference,
  ensureInlineContextReferences,
  formatInlineContextReference,
  removeInlineContextReference,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import {
  fileContextReference,
  previewAnnotationContextId,
  previewAnnotationContextReference,
  reviewCommentContextId,
  reviewCommentContextReference,
  terminalContextReference,
  threadContextReference,
  environmentContextReference,
} from "./lib/composerContextRecords";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useShallow } from "zustand/react/shallow";
import { draftModelSelectionApplies } from "./lib/chatThreadActions";
import {
  COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS,
  createComposerDraftPersistence,
  type ComposerDraftFlushResult,
  type ComposerDraftPersistenceDiagnostics,
  type ComposerDraftPersistenceFailureReason,
  type ComposerDraftPersistenceStatus,
  type ComposerPersistPayload,
  type ReconcileExternalSlices,
} from "./composerDraftPersistence";
import { getDefaultServerModel } from "./providerModels";
import {
  replaceComposerContextReferences,
  toComposerContextId,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { UnifiedSettings } from "@t3tools/contracts/settings";

const isElementContextDetails = Schema.is(ElementContextDetails);
import { ReviewCommentContextSchema, type ReviewCommentContext } from "./reviewCommentContext";
const isRuntimeMode = Schema.is(RuntimeMode);
const isProviderDriverKind = Schema.is(ProviderDriverKind);
const isReviewCommentContext = Schema.is(ReviewCommentContextSchema);
const isThreadContextRecord = Schema.is(ThreadContextRecord);
const isEnvironmentContextRecord = Schema.is(EnvironmentContextRecord);
const isSnapShotSource = Schema.is(SnapShotSource);
const isPreviewAnnotationPayload = Schema.is(PreviewAnnotationPayloadSchema);
const isResponseContextRecord = Schema.is(ResponseContextRecord);

export const COMPOSER_DRAFT_STORAGE_KEY = "t3code:composer-drafts:v1";
const COMPOSER_DRAFT_STORAGE_VERSION = 9;
const DraftThreadEnvModeSchema = Schema.Literals(["local", "worktree"]);
export type DraftThreadEnvMode = typeof DraftThreadEnvModeSchema.Type;

export const DraftId = Schema.String.pipe(Schema.brand("DraftId"));
export type DraftId = typeof DraftId.Type;

export type {
  ComposerDraftFlushResult,
  ComposerDraftPersistenceDiagnostics,
  ComposerDraftPersistenceFailureReason,
  ComposerDraftPersistenceStatus,
};

type ComposerPersistState = ComposerPersistPayload<
  ComposerDraftStoreState,
  PersistedComposerDraftStoreState
>;

// Drafts sent or cleared here since the last save, and when. What is typed next is a new message,
// so it must not take over images another tab saved for the old one. A draft restored
// unchanged (undo, failed send) equals the last save and is skipped like any unedited draft.
const composerDraftClearedKeys = new Map<string, number>();
// Backspacing to empty can remove the whole draft, just like a send or discard.
const erasedPromptKeys = new Set<string>();

/** Cleared drafts the next save settles. An uploading message's clear waits for what replaces it. */
function settledClearedKeys(state: ComposerDraftStoreState): string[] {
  return [...composerDraftClearedKeys.keys()].filter(
    (key) =>
      state.sendingDraftsByThreadKey[key] === undefined ||
      composerDraftHasUserContent(state.draftsByThreadKey[key]),
  );
}

export const PersistedComposerImageAttachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  source: Schema.optional(SnapShotSource),
  dataUrl: Schema.String,
});
export type PersistedComposerImageAttachment = typeof PersistedComposerImageAttachment.Type;

export interface ComposerImageAttachment extends Omit<ChatImageAttachment, "previewUrl"> {
  previewUrl: string;
  file: File;
  recalledAttachmentId?: string;
}

export interface ComposerFileAttachment extends Omit<ChatFileAttachment, "previewUrl"> {
  file: File | null;
  recalledAttachmentId?: string;
  uploadedAttachmentId?: string;
  uploadEnvironmentId?: EnvironmentId;
}

export function composerFileNeedsReattach(file: ComposerFileAttachment): boolean {
  return file.file === null && file.uploadedAttachmentId === undefined;
}

/** Upload IDs belong to a host, note selections to a single project on that host. */
function clearStaleDraftMetadata(
  draft: ComposerThreadDraftState,
  environmentId: EnvironmentId | null,
  projectId?: ProjectId,
): ComposerThreadDraftState {
  let changed = false;
  const files = draft.files.map((file) => {
    if (
      (file.uploadedAttachmentId === undefined && file.uploadEnvironmentId === undefined) ||
      file.uploadEnvironmentId === environmentId
    ) {
      return file;
    }

    changed = true;
    const nextFile = { ...file };
    delete nextFile.uploadedAttachmentId;
    delete nextFile.uploadEnvironmentId;
    return nextFile;
  });

  const scoped = <T extends { environmentId: EnvironmentId; projectId: ProjectId }>(value?: T) =>
    value?.environmentId === environmentId &&
    (projectId === undefined || value.projectId === projectId)
      ? value
      : undefined;
  const knowledge = scoped(draft.knowledge);
  const tickets = scoped(draft.tickets);
  return changed || knowledge !== draft.knowledge || tickets !== draft.tickets
    ? { ...draft, files, knowledge, tickets }
    : draft;
}

export const PersistedComposerFileAttachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  attachmentId: Schema.String,
  environmentId: EnvironmentId,
  source: Schema.optional(PastedTextAttachmentSource),
});
export type PersistedComposerFileAttachment = typeof PersistedComposerFileAttachment.Type;

/** File handles cannot serialize; metadata-only markers hydrate as needs-reattach rows. */
export const PersistedComposerDraftFileAttachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  attachmentId: Schema.optionalKey(Schema.String),
  environmentId: Schema.optionalKey(EnvironmentId),
  source: Schema.optional(PastedTextAttachmentSource),
});
export type PersistedComposerDraftFileAttachment = typeof PersistedComposerDraftFileAttachment.Type;
const isPersistedComposerDraftFileAttachment = Schema.is(PersistedComposerDraftFileAttachment);

const PersistedTerminalContextDraft = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  createdAt: Schema.String,
  terminalId: Schema.String,
  terminalLabel: Schema.String,
  lineStart: Schema.Number,
  lineEnd: Schema.Number,
  text: Schema.optionalKey(Schema.String),
});
type PersistedTerminalContextDraft = typeof PersistedTerminalContextDraft.Type;

export const ComposerKnowledge = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  selection: KnowledgeSelection,
});
export type ComposerKnowledge = typeof ComposerKnowledge.Type;
const isComposerKnowledge = Schema.is(ComposerKnowledge);

const ComposerTickets = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  autoDispatch: Schema.Boolean,
  /** The finished Swarm in this chat the choice was made on. */
  after: Schema.optionalKey(RunId),
});
export type ComposerTickets = typeof ComposerTickets.Type;
const isComposerTickets = Schema.is(ComposerTickets);

const PersistedComposerThreadDraftState = Schema.Struct({
  prompt: Schema.String,
  recoveredPrompts: Schema.optionalKey(Schema.Array(Schema.String)),
  attachments: Schema.Array(PersistedComposerImageAttachment),
  files: Schema.optionalKey(Schema.Array(PersistedComposerDraftFileAttachment)),
  terminalContexts: Schema.optionalKey(Schema.Array(PersistedTerminalContextDraft)),
  previewAnnotations: Schema.optionalKey(Schema.Array(PreviewAnnotationPayloadSchema)),
  reviewComments: Schema.optionalKey(Schema.Array(ReviewCommentContextSchema)),
  threadContexts: Schema.optionalKey(Schema.Array(ThreadContextRecord)),
  environmentContexts: Schema.optionalKey(Schema.Array(EnvironmentContextRecord)),
  replyTo: Schema.optionalKey(ResponseContextRecord),
  knowledge: Schema.optionalKey(ComposerKnowledge),
  tickets: Schema.optionalKey(ComposerTickets),
  modelSelectionByProvider: Schema.optionalKey(Schema.Record(ProviderInstanceId, ModelSelection)),
  activeProvider: Schema.optionalKey(Schema.NullOr(ProviderInstanceId)),
  modelSelectionExplicit: Schema.optionalKey(Schema.Boolean),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  interactionMode: Schema.optionalKey(ProviderInteractionMode),
});
type PersistedComposerThreadDraftState = typeof PersistedComposerThreadDraftState.Type;

type ProviderOptionSelectionsByProvider = Partial<
  Record<string, ReadonlyArray<ProviderOptionSelection>>
>;

type LegacyCodexFields = {
  effort?: unknown;
  codexFastMode?: unknown;
  serviceTier?: unknown;
};

type LegacyThreadModelFields = {
  provider?: unknown;
  model?: unknown;
  modelOptions?: unknown;
};

type LegacyV2ThreadDraftFields = {
  modelSelection?: ModelSelection | null;
  modelOptions?: unknown;
};

type LegacyPersistedComposerThreadDraftState = PersistedComposerThreadDraftState &
  LegacyCodexFields &
  LegacyThreadModelFields &
  LegacyV2ThreadDraftFields;

type LegacyStickyModelFields = {
  stickyProvider?: unknown;
  stickyModel?: unknown;
  stickyModelOptions?: unknown;
};

type LegacyV2StoreFields = {
  stickyModelSelection?: ModelSelection | null;
  stickyModelOptions?: unknown;
  projectDraftThreadIdByProjectId?: Record<string, string> | null;
  draftsByThreadId?: Record<string, PersistedComposerThreadDraftState> | null;
  draftThreadsByThreadId?: Record<string, PersistedDraftThreadState> | null;
  projectDraftThreadIdByProjectKey?: Record<string, string> | null;
  draftsByThreadKey?: Record<string, PersistedComposerThreadDraftState> | null;
  draftThreadsByThreadKey?: Record<string, PersistedDraftThreadState> | null;
  projectDraftThreadKeyByProjectKey?: Record<string, string> | null;
  logicalProjectDraftThreadKeyByLogicalProjectKey?: Record<string, string> | null;
};

type LegacyPersistedComposerDraftStoreState = PersistedComposerDraftStoreState &
  LegacyStickyModelFields &
  LegacyV2StoreFields;

const PersistedDraftThreadState = Schema.Struct({
  threadId: ThreadId,
  environmentId: Schema.String,
  projectId: ProjectId,
  logicalProjectKey: Schema.optionalKey(Schema.String),
  environmentSelection: Schema.optionalKey(Schema.Literals(["auto", "manual"])),
  loadBalancedEnvironmentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.String,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  envMode: DraftThreadEnvModeSchema,
  startFromOrigin: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  workspaceExplicit: Schema.optionalKey(Schema.Boolean),
  checkoutPullRequest: Schema.optionalKey(
    Schema.Struct({ url: Schema.String, branch: Schema.String }),
  ),
  worktreeRepositories: Schema.optionalKey(Schema.Array(Schema.String)),
  group: Schema.optionalKey(ThreadGroup),
  design: Schema.optionalKey(ThreadDesign),
  promotedTo: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        environmentId: Schema.String,
        threadId: Schema.String,
      }),
    ),
  ),
});
type PersistedDraftThreadState = typeof PersistedDraftThreadState.Type;

const PersistedComposerDraftStoreState = Schema.Struct({
  draftsByThreadKey: Schema.Record(Schema.String, PersistedComposerThreadDraftState),
  draftThreadsByThreadKey: Schema.Record(Schema.String, PersistedDraftThreadState),
  logicalProjectDraftThreadKeyByLogicalProjectKey: Schema.Record(Schema.String, Schema.String),
  stickyModelSelectionByProvider: Schema.optionalKey(
    Schema.Record(ProviderInstanceId, ModelSelection),
  ),
  stickyOptionsByModelByProvider: Schema.optionalKey(
    Schema.Record(ProviderInstanceId, Schema.Record(Schema.String, ProviderOptionSelections)),
  ),
  stickyActiveProvider: Schema.optionalKey(Schema.NullOr(ProviderInstanceId)),
});
type PersistedComposerDraftStoreState = typeof PersistedComposerDraftStoreState.Type;

export interface ComposerContextAddOptions {
  appendReference?: boolean;
  allowDuplicateReference?: boolean;
  /** `false` to append synchronously instead of asking a mounted editor for its current caret. */
  insertAtCaret?: boolean;
}

export type ComposerContextInsertionHandler = (
  references: ReadonlyArray<ComposerContextReference>,
) => boolean;
const contextInsertionHandlers = new Map<string, ComposerContextInsertionHandler>();

export interface ComposerThreadDraftState {
  prompt: string;
  recoveredPrompts?: readonly string[];
  images: ComposerImageAttachment[];
  files: ComposerFileAttachment[];
  nonPersistedImageIds: string[];
  persistedAttachments: PersistedComposerImageAttachment[];
  movedFromDraftKey?: string;
  terminalContexts: TerminalContextDraft[];
  previewAnnotations: PreviewAnnotationPayload[];
  reviewComments: ReviewCommentContext[];
  threadContexts: ThreadContextRecord[];
  environmentContexts: EnvironmentContextRecord[];
  /** The response this message replies to. It becomes a context record when the message is sent. */
  replyTo: ResponseContextRecord | null;
  knowledge?: ComposerKnowledge | undefined;
  tickets?: ComposerTickets | undefined;
  modelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
  activeProvider: ProviderInstanceId | null;
  modelSelectionExplicit?: boolean;
  runtimeMode: RuntimeMode | null;
  interactionMode: ProviderInteractionMode | null;
}

export function composerDraftHasNonPromptContent(
  draft: ComposerThreadDraftState | null | undefined,
): boolean {
  return !!draft && (draft.images.length > 0 || hasDraftContext(draft));
}

function hasDraftContext(draft: ComposerThreadDraftState): boolean {
  return (
    draft.files.length > 0 ||
    draft.persistedAttachments.length > 0 ||
    draft.terminalContexts.length > 0 ||
    draft.previewAnnotations.length > 0 ||
    draft.reviewComments.length > 0 ||
    draft.threadContexts.length > 0 ||
    draft.environmentContexts.length > 0 ||
    draft.replyTo !== null ||
    draft.knowledge !== undefined
  );
}

export function composerDraftHasUserContent(
  draft: ComposerThreadDraftState | null | undefined,
): boolean {
  if (!draft) {
    return false;
  }
  return /\S/.test(draft.prompt) || composerDraftHasNonPromptContent(draft);
}

export interface DraftSessionState {
  threadId: ThreadId;
  environmentId: EnvironmentId;
  projectId: ProjectId;
  logicalProjectKey: string;
  environmentSelection?: "auto" | "manual";
  loadBalancedEnvironmentId?: EnvironmentId | null;
  createdAt: string;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  branch: string | null;
  worktreePath: string | null;
  envMode: DraftThreadEnvMode;
  startFromOrigin: boolean;
  /** The user chose the workspace; without it a draft moving machine takes the new project's default. */
  workspaceExplicit?: true;
  /** Linked to the thread when the draft is sent on this branch. */
  checkoutPullRequest?: DraftCheckoutPullRequest;
  /**
   * Tracked repositories a new worktree thread gets a worktree for, by tracked path. Absent
   * until the user chooses, which leaves the choice to the server's default.
   */
  worktreeRepositories?: ReadonlyArray<string>;
  /**
   * The thread group this draft joins when sent ("New thread in group"). A group draft is its
   * own draft for the project: it is never the one an ordinary New thread opens.
   */
  group?: ThreadGroup;
  /** Design or Code for the first message. Absent until the user picks one. */
  design?: ThreadDesign;
  promotedTo?: ScopedThreadRef | null;
}

export type DraftThreadState = DraftSessionState;

export interface DraftCheckoutPullRequest {
  readonly url: string;
  readonly branch: string;
}

/**
 * The pull request to link when this draft becomes a thread. Matching the branch at send time,
 * rather than clearing on every branch write, matters: right after a local checkout the live
 * branch sync briefly writes the stale pre-checkout branch back onto the draft before the fresh
 * git status lands.
 */
export function checkoutPullRequestUrlToLink(
  draft: Pick<DraftSessionState, "branch" | "checkoutPullRequest"> | null | undefined,
): string | null {
  const checkout = draft?.checkoutPullRequest;
  return checkout && draft.branch === checkout.branch ? checkout.url : null;
}

interface ProjectDraftSession extends DraftSessionState {
  draftId: DraftId;
}

export type ComposerThreadTarget = ScopedThreadRef | DraftId;

interface DraftThreadOptions {
  branch?: string | null;
  worktreePath?: string | null;
  createdAt?: string;
  envMode?: DraftThreadEnvMode;
  startFromOrigin?: boolean;
  workspaceExplicit?: boolean;
  runtimeMode?: RuntimeMode;
  interactionMode?: ProviderInteractionMode;
  environmentSelection?: "auto" | "manual";
  loadBalancedEnvironmentId?: EnvironmentId | null;
  checkoutPullRequest?: DraftCheckoutPullRequest | null;
  worktreeRepositories?: ReadonlyArray<string> | null;
  design?: ThreadDesign;
}

interface ComposerDraftStoreState {
  draftsByThreadKey: Record<string, ComposerThreadDraftState>;
  draftThreadsByThreadKey: Record<string, DraftThreadState>;
  logicalProjectDraftThreadKeyByLogicalProjectKey: Record<string, string>;
  backgroundSubmissionThreadKeys: Record<string, true>;
  /**
   * Where each finalized draft went, so `/draft/<id>` keeps leading to its thread (Back, an
   * "Open draft" toast) after the draft is gone. A bounded tombstone informs other open tabs.
   */
  promotedDraftRedirects: Record<string, ScopedThreadRef>;
  /** Content cleared by a send that has not left yet, saved in place of an empty draft until then. */
  sendingDraftsByThreadKey: Record<string, ComposerThreadDraftState>;
  rewindingThreadKeys: ReadonlySet<string>;
  stickyModelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
  stickyOptionsByModelByProvider: Partial<
    Record<ProviderInstanceId, Partial<Record<string, ReadonlyArray<ProviderOptionSelection>>>>
  >;
  stickyActiveProvider: ProviderInstanceId | null;
  getComposerDraft: (target: ComposerThreadTarget) => ComposerThreadDraftState | null;
  /** The project's ordinary draft, or its draft for the group `groupId`. */
  getDraftSessionByLogicalProjectKey: (
    logicalProjectKey: string,
    groupId?: string,
  ) => ProjectDraftSession | null;
  getDraftThreadByProjectRef: (projectRef: ScopedProjectRef) => ProjectDraftSession | null;
  getDraftSessionByProjectRef: (projectRef: ScopedProjectRef) => ProjectDraftSession | null;
  getDraftSession: (draftId: DraftId) => DraftSessionState | null;
  getDraftSessionByRef: (threadRef: ScopedThreadRef) => DraftSessionState | null;
  getDraftIdByRef: (threadRef: ScopedThreadRef) => DraftId | null;
  getPromotedDraftRedirect: (draftId: DraftId) => ScopedThreadRef | null;
  getDraftThreadByRef: (threadRef: ScopedThreadRef) => DraftThreadState | null;
  getDraftThread: (threadRef: ComposerThreadTarget) => DraftThreadState | null;
  listDraftThreadKeys: () => string[];
  setLogicalProjectDraftThreadId: (
    logicalProjectKey: string,
    projectRef: ScopedProjectRef,
    draftId: DraftId,
    options?: DraftThreadOptions & {
      threadId?: ThreadId;
      /** Omitted keeps the draft's group. */
      group?: ThreadGroup | null;
    },
  ) => void;
  setProjectDraftThreadId: (
    projectRef: ScopedProjectRef,
    draftId: DraftId,
    options?: DraftThreadOptions & { threadId?: ThreadId },
  ) => void;
  setDraftThreadContext: (
    threadRef: ComposerThreadTarget,
    options: DraftThreadOptions & { projectRef?: ScopedProjectRef },
  ) => void;
  clearProjectDraftThreadId: (projectRef: ScopedProjectRef) => void;
  clearProjectDraftThreadById: (
    projectRef: ScopedProjectRef,
    threadRef: ComposerThreadTarget,
  ) => void;
  markDraftThreadPromoting: (threadRef: ComposerThreadTarget, promotedTo?: ScopedThreadRef) => void;
  finalizePromotedDraftThread: (threadRef: ComposerThreadTarget) => void;
  clearDraftThread: (threadRef: ComposerThreadTarget) => void;
  setStickyModelSelection: (modelSelection: ModelSelection | null | undefined) => void;
  setPrompt: (threadRef: ComposerThreadTarget, prompt: string) => void;
  resolveRecoveredPrompt: (
    threadRef: ComposerThreadTarget,
    text: string,
    action: "restore" | "discard",
  ) => void;
  setTerminalContexts: (threadRef: ComposerThreadTarget, contexts: TerminalContextDraft[]) => void;
  setModelSelection: (
    threadRef: ComposerThreadTarget,
    modelSelection: ModelSelection | null | undefined,
    opts?: {
      explicit?: boolean;
      /** Replace existing options even when the incoming selection has none. */
      replaceOptions?: boolean;
    },
  ) => void;
  /** Lets the thread's model show again once the server accepted this exact pick. */
  releaseModelSelection: (threadRef: ScopedThreadRef, modelSelection: ModelSelection) => void;
  applyStickyState: (threadRef: ComposerThreadTarget) => void;
  setProviderModelOptions: (
    threadRef: ComposerThreadTarget,
    provider: ProviderDriverKind,
    nextProviderOptions: ReadonlyArray<ProviderOptionSelection> | null | undefined,
    options?: {
      instanceId?: ProviderInstanceId | null | undefined;
      model?: string | null | undefined;
      persistSticky?: boolean;
    },
  ) => void;
  setRuntimeMode: (
    threadRef: ComposerThreadTarget,
    runtimeMode: RuntimeMode | null | undefined,
  ) => void;
  setInteractionMode: (
    threadRef: ComposerThreadTarget,
    interactionMode: ProviderInteractionMode | null | undefined,
  ) => void;
  addImage: (threadRef: ComposerThreadTarget, image: ComposerImageAttachment) => boolean;
  addImages: (
    threadRef: ComposerThreadTarget,
    images: ComposerImageAttachment[],
    options?: {
      allowDuplicates?: boolean;
      onCapacityExceeded?: (image: ComposerImageAttachment) => void;
    },
  ) => string[];
  removeImage: (threadRef: ComposerThreadTarget, imageId: string) => void;
  /** Swaps an image's bytes in place, keeping its id so references and position hold. */
  replaceImageFile: (threadRef: ComposerThreadTarget, imageId: string, file: File) => boolean;
  /** `addedIds` lists appended files; `committedIds` also lists re-picks that replaced a marker. */
  addFiles: (
    threadRef: ComposerThreadTarget,
    files: ComposerFileAttachment[],
    options?: {
      allowDuplicates?: boolean;
      /** Also drops a file whose name, type and size match a held one. The caller compares bytes. */
      skipMatches?: boolean;
      appendReference?: boolean;
    },
  ) => { addedIds: string[]; committedIds: string[] };
  removeFile: (threadRef: ComposerThreadTarget, fileId: string) => void;
  restoreFileBytes: (threadRef: ComposerThreadTarget, fileId: string, file: File) => void;
  /** Drops attachments another draft now holds: previews stay live, text and contexts stay put. */
  removeMovedAttachments: (threadRef: ComposerThreadTarget, ids: ReadonlySet<string>) => void;
  setFileUpload: (
    threadRef: ComposerThreadTarget,
    fileId: string,
    environmentId: EnvironmentId,
    attachmentId: string,
  ) => void;
  markFileUploadMissing: (
    threadRef: ComposerThreadTarget,
    fileId: string,
    environmentId: EnvironmentId,
    attachmentId: string,
  ) => boolean;
  insertTerminalContext: (
    threadRef: ComposerThreadTarget,
    prompt: string,
    context: TerminalContextDraft,
    index: number,
  ) => boolean;
  addTerminalContexts: (
    threadRef: ComposerThreadTarget,
    contexts: TerminalContextDraft[],
    options?: ComposerContextAddOptions,
  ) => void;
  removeTerminalContext: (threadRef: ComposerThreadTarget, contextId: string) => void;
  clearTerminalContexts: (threadRef: ComposerThreadTarget) => void;
  addPreviewAnnotation: (
    threadRef: ComposerThreadTarget,
    annotation: PreviewAnnotationPayload,
    options?: ComposerContextAddOptions,
  ) => void;
  setPreviewAnnotations: (
    threadRef: ComposerThreadTarget,
    annotations: ReadonlyArray<PreviewAnnotationPayload>,
  ) => void;
  removePreviewAnnotation: (threadRef: ComposerThreadTarget, annotationId: string) => void;
  /**
   * Swaps an annotation for one with other notes, and its picture when that was drawn again.
   * Does nothing and returns false once the draft no longer holds `previous`.
   */
  replacePreviewAnnotation: (
    threadRef: ComposerThreadTarget,
    previous: PreviewAnnotationPayload,
    next: PreviewAnnotationPayload,
    picture?: { readonly image: ComposerImageAttachment; readonly dataUrl: string },
  ) => boolean;
  setReplyTo: (threadRef: ComposerThreadTarget, response: ResponseContextRecord | null) => void;
  setKnowledge: (threadRef: ComposerThreadTarget, value: ComposerKnowledge | undefined) => void;
  setTickets: (threadRef: ComposerThreadTarget, value: ComposerTickets | undefined) => void;
  addReviewComment: (
    threadRef: ComposerThreadTarget,
    comment: ReviewCommentContext,
    options?: ComposerContextAddOptions,
  ) => void;
  setContextInsertionHandler: (
    threadRef: ComposerThreadTarget,
    handler: ComposerContextInsertionHandler | null,
  ) => (() => void) | undefined;
  setReviewComments: (
    threadRef: ComposerThreadTarget,
    comments: ReadonlyArray<ReviewCommentContext>,
  ) => void;
  removeReviewComment: (threadRef: ComposerThreadTarget, commentId: string) => void;
  addThreadContexts: (
    threadRef: ComposerThreadTarget,
    records: ReadonlyArray<ThreadContextRecord>,
    options?: ComposerContextAddOptions,
  ) => void;
  setThreadContexts: (
    threadRef: ComposerThreadTarget,
    records: ReadonlyArray<ThreadContextRecord>,
  ) => void;
  /** Mentions machines as context; already-mentioned machines are skipped. */
  addEnvironmentContexts: (
    threadRef: ComposerThreadTarget,
    records: ReadonlyArray<EnvironmentContextRecord>,
    options?: ComposerContextAddOptions,
  ) => void;
  setEnvironmentContexts: (
    threadRef: ComposerThreadTarget,
    records: ReadonlyArray<EnvironmentContextRecord>,
  ) => void;
  clearPersistedAttachments: (threadRef: ComposerThreadTarget) => void;
  /** Resolves false when the write was deferred, so storage could not confirm the records yet. */
  syncPersistedAttachments: (
    threadRef: ComposerThreadTarget,
    attachments: PersistedComposerImageAttachment[],
  ) => Promise<boolean>;
  /** Saves records for the supplied images that the draft still owns after serialization. */
  appendPersistedAttachments: (
    threadRef: ComposerThreadTarget,
    images: ReadonlyArray<ComposerImageAttachment>,
    attachments: ReadonlyArray<PersistedComposerImageAttachment>,
  ) => Promise<boolean>;
  clearComposerContent: (
    threadRef: ComposerThreadTarget,
    options?: { readonly keepSavedUntil?: Promise<unknown> },
  ) => void;
  /** Clears text and attachments, preserving terminal/element contexts, preview annotations, and review comments. */
  clearComposerPromptAndImages: (threadRef: ComposerThreadTarget) => void;
  /** Moves all user content into a destination that has none; otherwise leaves both drafts alone. */
  moveComposerContent: (from: ComposerThreadTarget, to: ComposerThreadTarget) => void;
}

export interface EffectiveComposerModelState {
  selectedModel: string;
  modelOptions: ProviderOptionSelectionsByProvider | null;
}

interface ComposerDraftModelState {
  activeProvider: ProviderInstanceId | null;
  modelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
  modelSelectionExplicit: boolean;
}

function selectionsByInstance(
  modelSelection: ModelSelection | null | undefined,
): Partial<Record<string, ModelSelection>> | null {
  return modelSelection ? { [modelSelection.instanceId]: modelSelection } : null;
}

function modelSelectionByProviderToOptions(
  map: Partial<Record<string, ModelSelection>> | null | undefined,
): ProviderOptionSelectionsByProvider | null {
  if (!map) return null;
  const result: ProviderOptionSelectionsByProvider = {};
  for (const [provider, selection] of Object.entries(map)) {
    if (selection?.options && selection.options.length > 0) {
      result[provider] = selection.options;
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

function cloneModelSelection(selection: ModelSelection): DeepMutable<ModelSelection> {
  return {
    ...selection,
    ...(selection.options ? { options: selection.options.map((option) => ({ ...option })) } : {}),
  } as DeepMutable<ModelSelection>;
}

function compactModelSelectionByProvider(
  selections: Partial<Record<ProviderInstanceId, ModelSelection>>,
): DeepMutable<Record<ProviderInstanceId, ModelSelection>> {
  const entries: Array<[string, DeepMutable<ModelSelection>]> = [];
  for (const [provider, selection] of Object.entries(selections)) {
    if (selection !== undefined) {
      entries.push([provider, cloneModelSelection(selection)]);
    }
  }
  return Object.fromEntries(entries) as DeepMutable<Record<ProviderInstanceId, ModelSelection>>;
}

function compactStickyOptionsByModel(
  optionsByModelByProvider: unknown,
): NonNullable<PersistedComposerDraftStoreState["stickyOptionsByModelByProvider"]> {
  if (
    !optionsByModelByProvider ||
    typeof optionsByModelByProvider !== "object" ||
    Array.isArray(optionsByModelByProvider)
  ) {
    return {};
  }
  const result: Record<string, Record<string, ReadonlyArray<ProviderOptionSelection>>> = {};
  for (const [rawInstanceId, optionsByModel] of Object.entries(optionsByModelByProvider)) {
    const instanceId = normalizeProviderInstanceId(rawInstanceId);
    if (
      !instanceId ||
      !optionsByModel ||
      typeof optionsByModel !== "object" ||
      Array.isArray(optionsByModel)
    ) {
      continue;
    }
    for (const [modelSlug, rawOptions] of Object.entries(optionsByModel)) {
      if (modelSlug.length === 0) continue;
      const options = coerceProviderOptionSelections(rawOptions);
      if (options === undefined || options.length === 0) continue;
      result[instanceId] ??= {};
      result[instanceId][modelSlug] = options;
    }
  }
  return result as NonNullable<PersistedComposerDraftStoreState["stickyOptionsByModelByProvider"]>;
}

function seedStickyOptionsByModel(
  stickySelections: Partial<Record<ProviderInstanceId, ModelSelection>>,
): NonNullable<PersistedComposerDraftStoreState["stickyOptionsByModelByProvider"]> {
  const result: Record<string, Record<string, ReadonlyArray<ProviderOptionSelection>>> = {};
  for (const [instanceId, selection] of Object.entries(stickySelections)) {
    if (
      selection === undefined ||
      selection.options === undefined ||
      selection.options.length === 0
    ) {
      continue;
    }
    result[instanceId] = { [selection.model]: selection.options };
  }
  return result as NonNullable<PersistedComposerDraftStoreState["stickyOptionsByModelByProvider"]>;
}

const EMPTY_PERSISTED_DRAFT_STORE_STATE = Object.freeze<PersistedComposerDraftStoreState>({
  draftsByThreadKey: {},
  draftThreadsByThreadKey: {},
  logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  stickyModelSelectionByProvider: {},
  stickyOptionsByModelByProvider: {},
  stickyActiveProvider: null,
});

const EMPTY_IMAGES: ComposerImageAttachment[] = [];
const EMPTY_FILES: ComposerFileAttachment[] = [];
const EMPTY_IDS: string[] = [];
const EMPTY_PERSISTED_ATTACHMENTS: PersistedComposerImageAttachment[] = [];
const EMPTY_TERMINAL_CONTEXTS: TerminalContextDraft[] = [];
const EMPTY_PREVIEW_ANNOTATIONS: PreviewAnnotationPayload[] = [];
const EMPTY_REVIEW_COMMENTS: ReviewCommentContext[] = [];
const EMPTY_THREAD_CONTEXTS: ThreadContextRecord[] = [];
const EMPTY_ENVIRONMENT_CONTEXTS: EnvironmentContextRecord[] = [];
Object.freeze(EMPTY_IMAGES);
Object.freeze(EMPTY_FILES);
Object.freeze(EMPTY_IDS);
Object.freeze(EMPTY_PERSISTED_ATTACHMENTS);
Object.freeze(EMPTY_PREVIEW_ANNOTATIONS);
Object.freeze(EMPTY_REVIEW_COMMENTS);
Object.freeze(EMPTY_THREAD_CONTEXTS);
Object.freeze(EMPTY_ENVIRONMENT_CONTEXTS);
const EMPTY_MODEL_SELECTION_BY_PROVIDER: Partial<Record<ProviderDriverKind, ModelSelection>> =
  Object.freeze({});
const EMPTY_COMPOSER_DRAFT_MODEL_STATE = Object.freeze<ComposerDraftModelState>({
  activeProvider: null,
  modelSelectionByProvider: EMPTY_MODEL_SELECTION_BY_PROVIDER,
  modelSelectionExplicit: false,
});
const EMPTY_THREAD_DRAFT = Object.freeze(createEmptyThreadDraft());

function createEmptyThreadDraft(): ComposerThreadDraftState {
  return {
    prompt: "",
    images: EMPTY_IMAGES,
    files: EMPTY_FILES,
    nonPersistedImageIds: EMPTY_IDS,
    persistedAttachments: EMPTY_PERSISTED_ATTACHMENTS,
    terminalContexts: EMPTY_TERMINAL_CONTEXTS,
    previewAnnotations: EMPTY_PREVIEW_ANNOTATIONS,
    reviewComments: EMPTY_REVIEW_COMMENTS,
    threadContexts: EMPTY_THREAD_CONTEXTS,
    environmentContexts: EMPTY_ENVIRONMENT_CONTEXTS,
    replyTo: null,
    knowledge: undefined,
    modelSelectionByProvider: EMPTY_MODEL_SELECTION_BY_PROVIDER,
    activeProvider: null,
    runtimeMode: null,
    interactionMode: null,
  };
}

/** Keep these content fields aligned with composerDraftHasUserContent. */
function composerDraftContent<
  T extends ComposerThreadDraftState | PersistedComposerThreadDraftState,
>({
  modelSelectionByProvider: _modelSelectionByProvider,
  activeProvider: _activeProvider,
  modelSelectionExplicit: _modelSelectionExplicit,
  runtimeMode: _runtimeMode,
  interactionMode: _interactionMode,
  tickets: _tickets,
  recoveredPrompts: _recoveredPrompts,
  ...content
}: T) {
  return content;
}

export function composerFileDedupKey(
  file: Pick<ComposerFileAttachment, "mimeType" | "sizeBytes" | "name">,
): string {
  return `${file.mimeType}\u0000${file.sizeBytes}\u0000${file.name}`;
}

export function composerFileMatchesReattachMarker(
  marker: Pick<ComposerFileAttachment, "mimeType" | "sizeBytes" | "name">,
  file: Pick<ComposerFileAttachment, "mimeType" | "sizeBytes" | "name">,
): boolean {
  if (marker.name !== file.name || marker.sizeBytes !== file.sizeBytes) return false;
  if (marker.mimeType === file.mimeType) return true;
  const normalizedMarkerMimeType = composerFileAttachmentMimeType({
    name: marker.name,
    type: marker.mimeType,
  });
  if (
    normalizedMarkerMimeType === "image/x-adobe-dng" &&
    normalizedMarkerMimeType ===
      composerFileAttachmentMimeType({ name: file.name, type: file.mimeType })
  ) {
    return true;
  }
  const markerMimeType = marker.mimeType.toLowerCase();
  return (
    (markerMimeType === "" || markerMimeType === "application/octet-stream") &&
    videoMimeType(marker) !== null &&
    videoMimeType(file) !== null
  );
}

export function terminalContextDedupKey(context: TerminalContextDraft): string {
  return `${context.terminalId}\u0000${context.lineStart}\u0000${context.lineEnd}\u0000${normalizeTerminalContextText(context.text)}`;
}

function normalizeTerminalContextForThread(
  threadId: ThreadId,
  context: TerminalContextDraft,
): TerminalContextDraft | null {
  const terminalId = context.terminalId.trim();
  const terminalLabel = context.terminalLabel.trim();
  if (terminalId.length === 0 || terminalLabel.length === 0) {
    return null;
  }
  const lineStart = Math.max(1, Math.floor(context.lineStart));
  const lineEnd = Math.max(lineStart, Math.floor(context.lineEnd));
  return {
    ...context,
    id: toComposerContextId(context.id),
    threadId,
    terminalId,
    terminalLabel,
    lineStart,
    lineEnd,
    text: normalizeTerminalContextText(context.text),
  };
}

function normalizeTerminalContextsForThread(
  threadId: ThreadId,
  contexts: ReadonlyArray<TerminalContextDraft>,
): TerminalContextDraft[] {
  const existingIds = new Set<string>();
  const existingDedupKeys = new Set<string>();
  const normalizedContexts: TerminalContextDraft[] = [];

  for (const context of contexts) {
    const normalizedContext = normalizeTerminalContextForThread(threadId, context);
    if (!normalizedContext) {
      continue;
    }
    const dedupKey = terminalContextDedupKey(normalizedContext);
    if (existingIds.has(normalizedContext.id) || existingDedupKeys.has(dedupKey)) {
      continue;
    }
    normalizedContexts.push(normalizedContext);
    existingIds.add(normalizedContext.id);
    existingDedupKeys.add(dedupKey);
  }

  return normalizedContexts;
}

function shouldRemoveDraft(draft: ComposerThreadDraftState): boolean {
  return (
    draft.prompt.length === 0 &&
    !draft.recoveredPrompts?.length &&
    draft.images.length === 0 &&
    !hasDraftContext(draft) &&
    Object.keys(draft.modelSelectionByProvider).length === 0 &&
    draft.activeProvider === null &&
    draft.runtimeMode === null &&
    draft.interactionMode === null &&
    draft.tickets === undefined
  );
}

function draftsWithUpdate(
  state: ComposerDraftStoreState,
  threadKey: string,
  draft: ComposerThreadDraftState,
) {
  const drafts = { ...state.draftsByThreadKey };
  if (shouldRemoveDraft(draft)) delete drafts[threadKey];
  else drafts[threadKey] = draft;
  composerDraftPersistence.recordDraftEdit(state.draftsByThreadKey, drafts, threadKey);
  return drafts;
}

/** The draft keeps the picture as an image attachment, not twice. */
function withoutScreenshotCopy(annotation: PreviewAnnotationPayload): PreviewAnnotationPayload {
  return {
    ...annotation,
    screenshot: annotation.screenshot ? { ...annotation.screenshot, dataUrl: "" } : null,
  };
}

function syncContextReferences<T>(
  prompt: string,
  previous: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
  idOf: (record: T) => string,
  reference: (record: T) => ComposerContextReference,
  contextId: (id: string) => string = (id) => id,
): string {
  if (previous.length > 0) {
    const retained = new Set(next.map(idOf));
    for (const record of previous) {
      const id = idOf(record);
      if (!retained.has(id)) {
        prompt = removeInlineContextReference(prompt, contextId(id)).prompt;
      }
    }
  }
  return ensureInlineContextReferences(prompt, next.map(reference));
}

function normalizeProviderDriverKind(value: unknown): ProviderDriverKind | null {
  return isProviderDriverKind(value) ? value : null;
}

/** The schema owns validation; this permissive pattern keeps Effect Schema off the hot path. */
const PROVIDER_INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

function normalizeProviderInstanceId(value: unknown): ProviderInstanceId | null {
  if (typeof value !== "string") return null;
  if (!PROVIDER_INSTANCE_ID_PATTERN.test(value)) return null;
  return value as ProviderInstanceId;
}

function coerceProviderOptionSelections(
  value: unknown,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (Array.isArray(value)) {
    const out: ProviderOptionSelection[] = [];
    for (const entry of value) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const id = record.id;
      const optionValue = record.value;
      if (typeof id !== "string" || id.length === 0) continue;
      if (typeof optionValue === "string" || typeof optionValue === "boolean") {
        out.push({ id, value: optionValue });
      }
    }
    return out.length > 0 ? out : undefined;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: ProviderOptionSelection[] = [];
    for (const [id, raw] of Object.entries(record)) {
      if (typeof raw === "string" || typeof raw === "boolean") {
        out.push({ id, value: raw });
      }
    }
    return out.length > 0 ? out : undefined;
  }
  return undefined;
}

function normalizeProviderModelOptions(
  value: unknown,
  provider?: ProviderDriverKind | null,
  legacy?: LegacyCodexFields,
): ProviderOptionSelectionsByProvider | null {
  const candidate = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  const result: ProviderOptionSelectionsByProvider = {};
  for (const providerKey of ["codex", "claudeAgent", "cursor", "opencode"] as const) {
    const selections = coerceProviderOptionSelections(candidate?.[providerKey]);
    if (selections) {
      result[providerKey] = selections;
    }
  }

  if (provider === "codex" && legacy) {
    const codexExtras: ProviderOptionSelection[] = [];
    if (typeof legacy.effort === "string" && legacy.effort.length > 0) {
      codexExtras.push({ id: "reasoningEffort", value: legacy.effort });
    }
    const fastMode =
      legacy.codexFastMode === true ||
      (typeof legacy.serviceTier === "string" && legacy.serviceTier === "fast");
    if (fastMode) {
      codexExtras.push({ id: "fastMode", value: true });
    }
    if (codexExtras.length > 0) {
      const existing = result.codex ?? [];
      const existingIds = new Set(existing.map((entry) => entry.id));
      const merged = [...existing];
      for (const extra of codexExtras) {
        if (!existingIds.has(extra.id)) merged.push(extra);
      }
      result.codex = merged;
    }
  }

  return Object.keys(result).length > 0 ? result : null;
}

function normalizeModelSelection(
  value: unknown,
  legacy?: {
    provider?: unknown;
    model?: unknown;
    modelOptions?: unknown;
    legacyCodex?: LegacyCodexFields;
  },
): NormalizedModelSelection | null {
  const candidate = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  const instanceId = normalizeProviderInstanceId(
    candidate?.instanceId ?? candidate?.provider ?? legacy?.provider,
  );
  if (instanceId === null) {
    return null;
  }
  const rawModel = candidate?.model ?? legacy?.model;
  if (typeof rawModel !== "string") {
    return null;
  }
  const driverKindHint =
    normalizeProviderDriverKind(candidate?.provider ?? legacy?.provider) ??
    ProviderDriverKind.make("codex");
  // Instance-scoped picks are already resolved slugs; a custom slug can match a static alias.
  const model =
    candidate?.instanceId === undefined
      ? normalizeModelSlug(rawModel, driverKindHint)
      : normalizeCustomModelSlug(rawModel);
  if (!model) {
    return null;
  }
  if (Array.isArray(candidate?.options)) {
    const selections = coerceProviderOptionSelections(candidate.options);
    return createModelSelection(instanceId, model, selections) as NormalizedModelSelection;
  }
  const kindForLegacyOptions = normalizeProviderDriverKind(instanceId);
  const modelOptions = kindForLegacyOptions
    ? normalizeProviderModelOptions(
        candidate?.options ? { [kindForLegacyOptions]: candidate.options } : legacy?.modelOptions,
        kindForLegacyOptions,
        kindForLegacyOptions === "codex" ? legacy?.legacyCodex : undefined,
      )
    : null;
  const options = kindForLegacyOptions ? modelOptions?.[kindForLegacyOptions] : undefined;
  return createModelSelection(instanceId, model, options) as NormalizedModelSelection;
}

type NormalizedModelSelection = Omit<ModelSelection, "instanceId"> & {
  readonly instanceId: ProviderInstanceId;
};

function legacySyncModelSelectionOptions(
  modelSelection: NormalizedModelSelection | null,
  modelOptions: ProviderOptionSelectionsByProvider | null | undefined,
): NormalizedModelSelection | null {
  if (modelSelection === null) {
    return null;
  }
  const kind = normalizeProviderDriverKind(modelSelection.instanceId);
  const options = kind ? modelOptions?.[kind] : undefined;
  return createModelSelection(
    modelSelection.instanceId,
    modelSelection.model,
    options,
  ) as NormalizedModelSelection;
}

function legacyMergeModelSelectionIntoProviderModelOptions(
  modelSelection: NormalizedModelSelection | null,
  currentModelOptions: ProviderOptionSelectionsByProvider | null | undefined,
): ProviderOptionSelectionsByProvider | null {
  if (!modelSelection?.options || modelSelection.options.length === 0) {
    return normalizeProviderModelOptions(currentModelOptions);
  }
  const kind = normalizeProviderDriverKind(modelSelection.instanceId);
  if (!kind) {
    return normalizeProviderModelOptions(currentModelOptions);
  }
  return legacyReplaceProviderModelOptions(
    normalizeProviderModelOptions(currentModelOptions),
    kind,
    modelSelection.options,
  );
}

function legacyReplaceProviderModelOptions(
  currentModelOptions: ProviderOptionSelectionsByProvider | null | undefined,
  provider: ProviderDriverKind,
  nextProviderOptions: ReadonlyArray<ProviderOptionSelection> | null | undefined,
): ProviderOptionSelectionsByProvider | null {
  const { [provider]: _discardedProviderModelOptions, ...otherProviderModelOptions } =
    currentModelOptions ?? {};
  const merged: ProviderOptionSelectionsByProvider = { ...otherProviderModelOptions };
  if (nextProviderOptions && nextProviderOptions.length > 0) {
    merged[provider] = nextProviderOptions;
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

function legacyToModelSelectionByProvider(
  modelSelection: NormalizedModelSelection | null,
  modelOptions: ProviderOptionSelectionsByProvider | null | undefined,
): Partial<Record<ProviderInstanceId, ModelSelection>> {
  const result: Partial<Record<ProviderInstanceId, ModelSelection>> = {};
  if (modelOptions) {
    for (const provider of ["codex", "claudeAgent", "cursor", "opencode"] as const) {
      const options = modelOptions[provider];
      if (options && options.length > 0) {
        const driverKind = ProviderDriverKind.make(provider);
        const instanceKey = defaultInstanceIdForDriver(driverKind);
        result[instanceKey] = createModelSelection(
          instanceKey,
          modelSelection?.instanceId === instanceKey
            ? modelSelection.model
            : (DEFAULT_MODEL_BY_PROVIDER[driverKind] ?? DEFAULT_MODEL),
          options,
        );
      }
    }
  }
  if (modelSelection) {
    result[modelSelection.instanceId] = modelSelection as ModelSelection;
  }
  return result;
}

// Static aliases are shared across instances; exact custom slugs and catalog aliases are not.
function composerModelIdentity(
  input: {
    providers: ReadonlyArray<ServerProvider>;
    settings: UnifiedSettings;
    selectedProvider: ProviderDriverKind;
  },
  instanceId: ProviderInstanceId,
  model: string | undefined,
) {
  const isCustom =
    input.providers
      .find((provider) => provider.instanceId === instanceId)
      ?.models.some((entry) => entry.slug === model && entry.isCustom) ||
    readInstanceCustomModels(input.settings, instanceId, input.selectedProvider).some(
      (entry) => entry.slug === model,
    );
  return isCustom ? model : normalizeModelSlug(model, input.selectedProvider);
}

export function deriveEffectiveComposerModelState(input: {
  draft:
    | Pick<
        ComposerThreadDraftState,
        "modelSelectionByProvider" | "activeProvider" | "modelSelectionExplicit"
      >
    | null
    | undefined;
  threadStarted: boolean;
  providers: ReadonlyArray<ServerProvider>;
  selectedProvider: ProviderDriverKind;
  selectedInstanceId?: ProviderInstanceId | null | undefined;
  /** The instance the draft, thread or project asked for; differs from the selection on fallback. */
  requestedInstanceId?: ProviderInstanceId | null | undefined;
  threadModelSelection: ModelSelection | null | undefined;
  projectModelSelection: ModelSelection | null | undefined;
  settings: UnifiedSettings;
}): EffectiveComposerModelState {
  const draft = draftModelSelectionApplies(input.draft, input.threadStarted) ? input.draft : null;
  const { requestedInstanceId, selectedInstanceId } = input;
  const instanceSelection = selectedInstanceId
    ? draft?.modelSelectionByProvider?.[selectedInstanceId]
    : undefined;
  const fallbackSource =
    requestedInstanceId &&
    selectedInstanceId &&
    requestedInstanceId !== selectedInstanceId &&
    !instanceSelection &&
    input.providers.find((provider) => provider.instanceId === requestedInstanceId)?.driver ===
      input.selectedProvider
      ? requestedInstanceId
      : null;
  const requestedDraft =
    fallbackSource && draft?.activeProvider === fallbackSource
      ? draft.modelSelectionByProvider[fallbackSource]
      : undefined;
  const baseSelection = input.threadModelSelection ?? input.projectModelSelection;
  const baseModelCandidate = requestedDraft?.model ?? baseSelection?.model ?? null;
  const preserveThreadModel =
    !requestedDraft &&
    input.selectedInstanceId !== null &&
    input.selectedInstanceId !== undefined &&
    input.threadModelSelection?.instanceId === input.selectedInstanceId;
  const baseModel =
    (input.selectedInstanceId
      ? resolveAppModelSelectionForInstance(
          input.selectedInstanceId,
          input.settings,
          input.providers,
          baseModelCandidate,
          {
            preserveUnavailableSelection: preserveThreadModel && (input.threadStarted || "runtime"),
            preserveHiddenSelection: preserveThreadModel && input.threadStarted,
          },
        )
      : null) ??
    // Antigravity has no static model or cross-account catalog fallback.
    (input.selectedProvider === "antigravity" && input.selectedInstanceId ? "" : null) ??
    resolveAppModelSelection(
      input.selectedProvider,
      input.settings,
      input.providers,
      baseModelCandidate,
    ) ??
    normalizeModelSlug(baseModelCandidate, input.selectedProvider) ??
    getDefaultServerModel(input.providers, input.selectedProvider);
  // Legacy driver-keyed drafts belong to the default instance.
  const legacySelection =
    input.selectedInstanceId &&
    input.selectedInstanceId !== defaultInstanceIdForDriver(input.selectedProvider)
      ? undefined
      : draft?.modelSelectionByProvider?.[ProviderInstanceId.make(input.selectedProvider)];
  const activeSelection = instanceSelection ?? legacySelection;
  const activeSelectionInstanceId = instanceSelection
    ? (input.selectedInstanceId ?? ProviderInstanceId.make(input.selectedProvider))
    : ProviderInstanceId.make(input.selectedProvider);
  const selectedModel = activeSelection?.model
    ? (resolveAppModelSelectionForInstance(
        activeSelectionInstanceId,
        input.settings,
        input.providers,
        activeSelection.model,
        { preserveUnavailableSelection: draft?.modelSelectionExplicit || "runtime" },
      ) ??
      (input.selectedProvider === "antigravity" ? "" : null) ??
      resolveAppModelSelection(
        input.selectedProvider,
        input.settings,
        input.providers,
        activeSelection.model,
      ))
    : baseModel;
  // Base options belong to the base model, so a draft pick of another model gets none of them.
  const draftPick = activeSelection ?? requestedDraft;
  const draftPicksOtherModel =
    !!draftPick?.model && !!baseSelection && !isSameModel(input, draftPick, baseSelection);
  // An existing thread's options, even none, outrank the project's. Next to draft options, they
  // fill in only for the model they were stored with. Each source keeps its selections so a
  // fallback instance can check which model its options belong to.
  const optionsFrom = (selections: Partial<Record<string, ModelSelection>> | null) => {
    const options = modelSelectionByProviderToOptions(selections);
    const source = fallbackSource && selections?.[fallbackSource];
    if (
      selectedInstanceId &&
      source?.options?.length &&
      isSameModel(input, source, { instanceId: selectedInstanceId, model: selectedModel })
    ) {
      return { ...options, [selectedInstanceId]: source.options };
    }
    return options;
  };
  const draftOptions = optionsFrom(draft?.modelSelectionByProvider ?? null);
  const storedIsShownModel =
    baseSelection != null &&
    isSameModel(input, baseSelection, {
      instanceId: input.selectedInstanceId ?? baseSelection.instanceId,
      model: selectedModel,
    });
  const storedOptions = optionsFrom(
    !draftPicksOtherModel && (draftOptions === null || storedIsShownModel)
      ? selectionsByInstance(baseSelection)
      : null,
  );

  return {
    selectedModel,
    modelOptions: draftOptions || storedOptions ? { ...storedOptions, ...draftOptions } : null,
  };
}

interface InstanceModel {
  readonly instanceId: ProviderInstanceId;
  readonly model: string | undefined;
}

export function isSameModel(
  input: {
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly selectedProvider: ProviderDriverKind;
    readonly settings: UnifiedSettings;
  },
  a: InstanceModel,
  b: InstanceModel,
): boolean {
  return (
    a.model === b.model ||
    composerModelIdentity(input, a.instanceId, a.model) ===
      composerModelIdentity(input, b.instanceId, b.model)
  );
}

function revokeObjectPreviewUrl(previewUrl: string): void {
  if (typeof URL === "undefined") {
    return;
  }
  if (!previewUrl.startsWith("blob:")) {
    return;
  }
  URL.revokeObjectURL(previewUrl);
}

function revokeDraftThreadPreviewUrls(draft: ComposerThreadDraftState | undefined): void {
  if (!draft) {
    return;
  }
  for (const image of draft.images) {
    revokeObjectPreviewUrl(image.previewUrl);
  }
}

function normalizePersistedAttachment(value: unknown): PersistedComposerImageAttachment | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const id = candidate.id;
  const name = candidate.name;
  const mimeType = candidate.mimeType;
  const sizeBytes = candidate.sizeBytes;
  const dataUrl = candidate.dataUrl;
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof mimeType !== "string" ||
    typeof sizeBytes !== "number" ||
    !Number.isFinite(sizeBytes) ||
    typeof dataUrl !== "string" ||
    id.length === 0 ||
    dataUrl.length === 0
  ) {
    return null;
  }
  return {
    id,
    name,
    mimeType,
    sizeBytes,
    dataUrl,
    ...(isSnapShotSource(candidate.source) ? { source: candidate.source } : {}),
  };
}

function normalizePersistedTerminalContextDraft(
  value: unknown,
): PersistedTerminalContextDraft | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const id = candidate.id;
  const threadId = candidate.threadId;
  const createdAt = candidate.createdAt;
  const lineStart = candidate.lineStart;
  const lineEnd = candidate.lineEnd;
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof threadId !== "string" ||
    threadId.length === 0 ||
    typeof createdAt !== "string" ||
    createdAt.length === 0 ||
    typeof lineStart !== "number" ||
    !Number.isFinite(lineStart) ||
    typeof lineEnd !== "number" ||
    !Number.isFinite(lineEnd)
  ) {
    return null;
  }
  const terminalId = typeof candidate.terminalId === "string" ? candidate.terminalId.trim() : "";
  const terminalLabel =
    typeof candidate.terminalLabel === "string" ? candidate.terminalLabel.trim() : "";
  if (terminalId.length === 0 || terminalLabel.length === 0) {
    return null;
  }
  const normalizedLineStart = Math.max(1, Math.floor(lineStart));
  const normalizedLineEnd = Math.max(normalizedLineStart, Math.floor(lineEnd));
  return {
    id: toComposerContextId(id),
    threadId: threadId as ThreadId,
    createdAt,
    terminalId,
    terminalLabel,
    lineStart: normalizedLineStart,
    lineEnd: normalizedLineEnd,
    ...(typeof candidate.text === "string" ? { text: candidate.text } : {}),
  };
}

function normalizeDraftThreadEnvMode(
  value: unknown,
  fallbackWorktreePath: string | null,
): DraftThreadEnvMode {
  if (value === "local" || value === "worktree") {
    return value;
  }
  return fallbackWorktreePath ? "worktree" : "local";
}

function projectDraftKey(projectRef: ScopedProjectRef): string {
  return scopedProjectKey(projectRef);
}

function logicalProjectDraftKey(logicalProjectKey: string): string {
  return logicalProjectKey.trim();
}

const GROUP_DRAFT_KEY_SEPARATOR = "\ngroup:";

/**
 * The key a project's draft is mapped under. A group draft has its own key, so a logical project
 * keeps one ordinary draft and one draft for each group.
 */
function draftMappingKey(logicalProjectKey: string, groupId: string | undefined): string {
  return groupId === undefined
    ? logicalProjectKey
    : `${logicalProjectKey}${GROUP_DRAFT_KEY_SEPARATOR}${groupId}`;
}

export function composerTargetKey(target: ScopedThreadRef | DraftId): string {
  if (typeof target === "string") {
    return target.trim();
  }
  return scopedThreadKey(target);
}

function normalizeLegacyComposerStorageKey(
  threadKeyOrId: string,
  options?: {
    environmentId?: EnvironmentId;
  },
): string {
  const parsedThreadRef = parseScopedThreadKey(threadKeyOrId);
  if (parsedThreadRef) {
    return composerTargetKey(parsedThreadRef);
  }
  if (options?.environmentId) {
    return composerTargetKey(scopeThreadRef(options.environmentId, threadKeyOrId as ThreadId));
  }
  return threadKeyOrId;
}

function composerThreadRefFromKey(threadKey: string): ScopedThreadRef | null {
  return parseScopedThreadKey(threadKey);
}

type ComposerThreadLookupState = Pick<
  ComposerDraftStoreState,
  "draftsByThreadKey" | "draftThreadsByThreadKey"
>;

// Sidebar selectors share an index until a session changes. Typing replaces only draftsByThreadKey.
const sessionIndexes = new WeakMap<
  ComposerThreadLookupState["draftThreadsByThreadKey"],
  Map<EnvironmentId, Map<ThreadId, string>>
>();

function sessionKeyByRef(
  sessions: ComposerThreadLookupState["draftThreadsByThreadKey"],
  ref: ScopedThreadRef,
): string | undefined {
  let index = sessionIndexes.get(sessions);
  if (!index) {
    index = new Map<EnvironmentId, Map<ThreadId, string>>();
    for (const [key, { environmentId, threadId }] of Object.entries(sessions)) {
      let threads = index.get(environmentId);
      if (!threads) {
        threads = new Map<ThreadId, string>();
        index.set(environmentId, threads);
      }
      if (!threads.has(threadId)) threads.set(threadId, key);
    }
    sessionIndexes.set(sessions, index);
  }
  return index.get(ref.environmentId)?.get(ref.threadId);
}

export function resolveComposerDraftKey(
  state: ComposerThreadLookupState,
  target: ComposerThreadTarget,
): string | null {
  if (!target) return null;
  if (typeof target === "string") return target.trim() || null;
  const scopedKey = scopedThreadKey(target);
  if (state.draftsByThreadKey[scopedKey]) return scopedKey;
  for (const key of Object.keys(state.draftThreadsByThreadKey)) {
    if (scopedThreadRefsEqual(state.draftThreadsByThreadKey[key], target)) return key;
  }
  return scopedKey;
}

const QUEUED_RUN_EDIT_DRAFT_PREFIX = "queued-edit:";

// Thread and run ids both contain colons, so the run id is encoded to keep the thread key parseable.
export function queuedRunEditDraftId(threadRef: ScopedThreadRef, runId: string): DraftId {
  return DraftId.make(
    `${QUEUED_RUN_EDIT_DRAFT_PREFIX}${scopedThreadKey(threadRef)}:${encodeURIComponent(runId)}`,
  );
}

function queuedRunEditThreadRef(draftId: string): ScopedThreadRef | null {
  if (!draftId.startsWith(QUEUED_RUN_EDIT_DRAFT_PREFIX)) return null;
  const rest = draftId.slice(QUEUED_RUN_EDIT_DRAFT_PREFIX.length);
  const lastColon = rest.lastIndexOf(":");
  if (lastColon <= 0) return null;
  return parseScopedThreadKey(rest.slice(0, lastColon));
}

function queuedRunEditThreadId(draftId: string): ThreadId | null {
  return queuedRunEditThreadRef(draftId)?.threadId ?? null;
}

function queuedRunEditEnvironmentId(draftId: string): EnvironmentId | null {
  return queuedRunEditThreadRef(draftId)?.environmentId ?? null;
}

function resolveComposerDraftEnvironmentId(
  state: ComposerThreadLookupState,
  target: ComposerThreadTarget,
  threadKey: string,
): EnvironmentId | null {
  if (typeof target !== "string") {
    return target.environmentId;
  }
  return (
    state.draftThreadsByThreadKey[threadKey]?.environmentId ??
    parseScopedThreadKey(threadKey)?.environmentId ??
    queuedRunEditEnvironmentId(threadKey)
  );
}

export function questionAttachmentDraftEnvironmentPrefix(environmentId: EnvironmentId): string {
  return `${encodeURIComponent(JSON.stringify(environmentId))}:question-`;
}

function draftKeyBelongsToEnvironment(draftKey: string, environmentId: EnvironmentId): boolean {
  return (
    (queuedRunEditThreadRef(draftKey) ?? parseScopedThreadKey(draftKey))?.environmentId ===
      environmentId || draftKey.startsWith(questionAttachmentDraftEnvironmentPrefix(environmentId))
  );
}

function resolveComposerThreadId(
  state: ComposerThreadLookupState,
  target: ComposerThreadTarget,
): ThreadId | null {
  if (!target) return null;
  if (typeof target !== "string") return target.threadId;
  const key = target.trim();
  if (!key) return null;
  return state.draftThreadsByThreadKey[key]?.threadId ?? queuedRunEditThreadId(key);
}

function getComposerDraftState(
  state: ComposerThreadLookupState,
  target: ComposerThreadTarget,
): ComposerThreadDraftState | null {
  if (!target) return null;
  const key = composerTargetKey(target);
  if (!key) return null;
  const direct = state.draftsByThreadKey[key];
  if (direct || typeof target === "string") return direct ?? null;
  const sessionKey = sessionKeyByRef(state.draftThreadsByThreadKey, target);
  return sessionKey ? (state.draftsByThreadKey[sessionKey] ?? null) : null;
}

/** Where a draft lives now: its thread once promoted, or null once it was discarded. */
export function resolveLiveComposerDraftTarget(
  target: ComposerThreadTarget,
): ComposerThreadTarget | null {
  if (typeof target !== "string") return target;
  const state = composerDraftStore.getState();
  const promoted = state.promotedDraftRedirects[target];
  if (promoted) return promoted;
  return state.draftThreadsByThreadKey[target] || state.draftsByThreadKey[target] ? target : null;
}

/** The stored prompt for a target, empty when it has no draft, or null when the target is gone. */
export function readComposerDraftPrompt(target: ComposerThreadTarget): string | null {
  const live = resolveLiveComposerDraftTarget(target);
  if (live === null) return null;
  const state = composerDraftStore.getState();
  const threadKey = resolveComposerDraftKey(state, live);
  if (!threadKey) return null;
  return state.draftsByThreadKey[threadKey]?.prompt ?? "";
}

function draftThreadHasOpenPreview(draftThread: DraftThreadState | undefined): boolean {
  if (draftThread === undefined) return false;
  const ref = scopeThreadRef(draftThread.environmentId, draftThread.threadId);
  return Object.keys(readThreadPreviewState(ref).sessions).length > 0;
}

function isComposerThreadKeyInUse(mappings: Record<string, string>, threadKey: string): boolean {
  return Object.values(mappings).includes(threadKey);
}

function toProjectDraftSession(
  draftId: DraftId,
  draftSession: DraftSessionState,
): ProjectDraftSession {
  return {
    draftId,
    ...draftSession,
  };
}

function createDraftThreadState(
  projectRef: ScopedProjectRef,
  threadId: ThreadId,
  logicalProjectKey: string,
  existingThread: DraftThreadState | undefined,
  options?: DraftThreadOptions & { group?: ThreadGroup | null },
): DraftThreadState {
  const projectChanged =
    existingThread !== undefined &&
    (existingThread.environmentId !== projectRef.environmentId ||
      existingThread.projectId !== projectRef.projectId);
  const nextWorktreePath =
    options?.worktreePath === undefined
      ? projectChanged
        ? null
        : (existingThread?.worktreePath ?? null)
      : (options.worktreePath ?? null);
  const nextBranch =
    options?.branch === undefined
      ? projectChanged
        ? null
        : (existingThread?.branch ?? null)
      : (options.branch ?? null);
  const nextStartFromOrigin =
    options?.startFromOrigin === undefined
      ? (existingThread?.startFromOrigin ?? false)
      : options.startFromOrigin;
  const environmentSelection =
    options?.environmentSelection ?? existingThread?.environmentSelection;
  const checkoutPullRequest = resolveCheckoutPullRequest(
    existingThread,
    options?.checkoutPullRequest,
    projectChanged,
  );
  const worktreeRepositories =
    options?.worktreeRepositories === undefined
      ? projectChanged
        ? undefined
        : existingThread?.worktreeRepositories
      : (options.worktreeRepositories ?? undefined);
  const group = options?.group === undefined ? existingThread?.group : options.group;
  const design = options?.design ?? existingThread?.design;
  return {
    threadId,
    environmentId: projectRef.environmentId,
    projectId: projectRef.projectId,
    logicalProjectKey,
    ...(environmentSelection ? { environmentSelection } : {}),
    ...(options?.loadBalancedEnvironmentId !== undefined
      ? { loadBalancedEnvironmentId: options.loadBalancedEnvironmentId }
      : existingThread?.loadBalancedEnvironmentId !== undefined
        ? {
            loadBalancedEnvironmentId: projectChanged
              ? null
              : existingThread.loadBalancedEnvironmentId,
          }
        : {}),
    createdAt: options?.createdAt ?? existingThread?.createdAt ?? new Date().toISOString(),
    runtimeMode: options?.runtimeMode ?? existingThread?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
    interactionMode:
      options?.interactionMode ?? existingThread?.interactionMode ?? DEFAULT_INTERACTION_MODE,
    branch: nextBranch,
    worktreePath: nextWorktreePath,
    envMode:
      options?.envMode ?? (nextWorktreePath ? "worktree" : (existingThread?.envMode ?? "local")),
    startFromOrigin: nextStartFromOrigin,
    ...((options?.workspaceExplicit ?? existingThread?.workspaceExplicit)
      ? { workspaceExplicit: true as const }
      : {}),
    ...(checkoutPullRequest ? { checkoutPullRequest } : {}),
    ...(worktreeRepositories ? { worktreeRepositories } : {}),
    ...(group ? { group } : {}),
    ...(design ? { design } : {}),
    promotedTo: null,
  };
}

function worktreeRepositoriesEqual(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  return left.every((path, index) => path === right[index]);
}

/** An explicit value wins; otherwise a checkout's pull request stays with its project. */
function resolveCheckoutPullRequest(
  existing: DraftThreadState | undefined,
  explicit: DraftCheckoutPullRequest | null | undefined,
  projectChanged: boolean,
): DraftCheckoutPullRequest | undefined {
  if (explicit !== undefined) return explicit ?? undefined;
  return projectChanged ? undefined : existing?.checkoutPullRequest;
}

function checkoutPullRequestsEqual(
  left: DraftCheckoutPullRequest | undefined,
  right: DraftCheckoutPullRequest | undefined,
): boolean {
  return left === right || (left?.url === right?.url && left?.branch === right?.branch);
}

function scopedThreadRefsEqual(
  left: ScopedThreadRef | null | undefined,
  right: ScopedThreadRef | null | undefined,
): boolean {
  if (!left || !right) {
    return left === right;
  }
  return left.environmentId === right.environmentId && left.threadId === right.threadId;
}

function isDraftThreadPromoting(draftThread: DraftThreadState | null | undefined): boolean {
  return draftThread?.promotedTo !== null && draftThread?.promotedTo !== undefined;
}

function draftThreadsEqual(left: DraftThreadState | undefined, right: DraftThreadState): boolean {
  return (
    !!left &&
    left.threadId === right.threadId &&
    left.environmentId === right.environmentId &&
    left.projectId === right.projectId &&
    left.logicalProjectKey === right.logicalProjectKey &&
    left.environmentSelection === right.environmentSelection &&
    left.loadBalancedEnvironmentId === right.loadBalancedEnvironmentId &&
    left.createdAt === right.createdAt &&
    left.runtimeMode === right.runtimeMode &&
    left.interactionMode === right.interactionMode &&
    left.branch === right.branch &&
    left.worktreePath === right.worktreePath &&
    left.envMode === right.envMode &&
    left.startFromOrigin === right.startFromOrigin &&
    left.workspaceExplicit === right.workspaceExplicit &&
    checkoutPullRequestsEqual(left.checkoutPullRequest, right.checkoutPullRequest) &&
    worktreeRepositoriesEqual(left.worktreeRepositories, right.worktreeRepositories) &&
    sameThreadGroup(left.group, right.group) &&
    left.design?.mode === right.design?.mode &&
    scopedThreadRefsEqual(left.promotedTo, right.promotedTo)
  );
}

function removeDraftThreadReferences(
  state: Pick<
    ComposerDraftStoreState,
    | "draftThreadsByThreadKey"
    | "draftsByThreadKey"
    | "logicalProjectDraftThreadKeyByLogicalProjectKey"
  >,
  threadKey: string,
  composerDestination?: ScopedThreadRef,
): Pick<
  ComposerDraftStoreState,
  | "draftThreadsByThreadKey"
  | "draftsByThreadKey"
  | "logicalProjectDraftThreadKeyByLogicalProjectKey"
> {
  const nextLogicalMappings = Object.fromEntries(
    Object.entries(state.logicalProjectDraftThreadKeyByLogicalProjectKey).filter(
      ([, draftThreadKey]) => draftThreadKey !== threadKey,
    ),
  ) as Record<string, string>;
  const { [threadKey]: _removedDraftThread, ...restDraftThreadsByThreadKey } =
    state.draftThreadsByThreadKey;
  const { [threadKey]: removedComposerDraft, ...restDraftsByThreadKey } = state.draftsByThreadKey;
  if (composerDestination && removedComposerDraft) {
    const destinationKey = composerTargetKey(composerDestination);
    const existingDestination = restDraftsByThreadKey[destinationKey];
    if (existingDestination && existingDestination !== removedComposerDraft) {
      const keptUrls = new Set(removedComposerDraft.images.map((image) => image.previewUrl));
      for (const image of existingDestination.images) {
        if (!keptUrls.has(image.previewUrl)) {
          revokeObjectPreviewUrl(image.previewUrl);
        }
      }
    }
    restDraftsByThreadKey[destinationKey] = clearStaleDraftMetadata(
      removedComposerDraft,
      composerDestination.environmentId,
    );
  } else {
    revokeDraftThreadPreviewUrls(removedComposerDraft);
  }
  return {
    draftsByThreadKey: restDraftsByThreadKey,
    draftThreadsByThreadKey: restDraftThreadsByThreadKey,
    logicalProjectDraftThreadKeyByLogicalProjectKey: nextLogicalMappings,
  };
}

function normalizePersistedCheckoutPullRequest(value: unknown): DraftCheckoutPullRequest | null {
  if (!value || typeof value !== "object") return null;
  const { url, branch } = value as Record<string, unknown>;
  return typeof url === "string" &&
    url.length > 0 &&
    typeof branch === "string" &&
    branch.length > 0
    ? { url, branch }
    : null;
}

function normalizePersistedDraftThreads(
  rawDraftThreadsByThreadId: unknown,
  rawProjectDraftThreadIdByProjectKey: unknown,
): Pick<
  PersistedComposerDraftStoreState,
  "draftThreadsByThreadKey" | "logicalProjectDraftThreadKeyByLogicalProjectKey"
> {
  const draftThreadsByThreadKey: Record<string, PersistedDraftThreadState> = {};
  const environmentIdByThreadId = new Map<ThreadId, EnvironmentId>();
  if (
    rawProjectDraftThreadIdByProjectKey &&
    typeof rawProjectDraftThreadIdByProjectKey === "object"
  ) {
    for (const [projectKey, threadId] of Object.entries(
      rawProjectDraftThreadIdByProjectKey as Record<string, unknown>,
    )) {
      if (typeof threadId !== "string" || threadId.length === 0) {
        continue;
      }
      const projectRef = parseScopedProjectKey(projectKey);
      if (!projectRef) {
        continue;
      }
      const parsedThreadRef = parseScopedThreadKey(threadId);
      if (parsedThreadRef) {
        environmentIdByThreadId.set(parsedThreadRef.threadId, parsedThreadRef.environmentId);
        continue;
      }
      environmentIdByThreadId.set(threadId as ThreadId, projectRef.environmentId);
    }
  }
  if (rawDraftThreadsByThreadId && typeof rawDraftThreadsByThreadId === "object") {
    for (const [threadKeyOrId, rawDraftThread] of Object.entries(
      rawDraftThreadsByThreadId as Record<string, unknown>,
    )) {
      if (typeof threadKeyOrId !== "string" || threadKeyOrId.length === 0) {
        continue;
      }
      if (!rawDraftThread || typeof rawDraftThread !== "object") {
        continue;
      }
      const candidateDraftThread = rawDraftThread as Record<string, unknown>;
      const parsedThreadRef = parseScopedThreadKey(threadKeyOrId);
      const threadKey = normalizeLegacyComposerStorageKey(threadKeyOrId);
      const threadId =
        parsedThreadRef?.threadId ??
        (typeof candidateDraftThread.threadId === "string" &&
        candidateDraftThread.threadId.length > 0
          ? (candidateDraftThread.threadId as ThreadId)
          : (threadKeyOrId as ThreadId));
      const environmentId =
        parsedThreadRef?.environmentId ??
        (typeof candidateDraftThread.environmentId === "string" &&
        candidateDraftThread.environmentId.length > 0
          ? (candidateDraftThread.environmentId as EnvironmentId)
          : environmentIdByThreadId.get(threadKeyOrId as ThreadId));
      const projectId = candidateDraftThread.projectId;
      const createdAt = candidateDraftThread.createdAt;
      const branch = candidateDraftThread.branch;
      const worktreePath = candidateDraftThread.worktreePath;
      const startFromOrigin = candidateDraftThread.startFromOrigin === true;
      const normalizedWorktreePath = typeof worktreePath === "string" ? worktreePath : null;
      const checkoutPullRequest = normalizePersistedCheckoutPullRequest(
        candidateDraftThread.checkoutPullRequest,
      );
      const promotedToCandidate = candidateDraftThread.promotedTo;
      const promotedToRecord =
        promotedToCandidate && typeof promotedToCandidate === "object"
          ? (promotedToCandidate as Record<string, unknown>)
          : null;
      const promotedTo =
        promotedToRecord &&
        typeof promotedToRecord.environmentId === "string" &&
        promotedToRecord.environmentId.length > 0 &&
        typeof promotedToRecord.threadId === "string" &&
        promotedToRecord.threadId.length > 0
          ? scopeThreadRef(
              promotedToRecord.environmentId as EnvironmentId,
              promotedToRecord.threadId as ThreadId,
            )
          : null;
      if (typeof projectId !== "string" || projectId.length === 0 || environmentId === undefined) {
        continue;
      }
      const normalizedEnvironmentId = environmentId as EnvironmentId;
      draftThreadsByThreadKey[threadKey] = {
        threadId,
        environmentId: normalizedEnvironmentId,
        projectId: projectId as ProjectId,
        logicalProjectKey:
          typeof candidateDraftThread.logicalProjectKey === "string" &&
          candidateDraftThread.logicalProjectKey.length > 0
            ? candidateDraftThread.logicalProjectKey
            : parsedThreadRef
              ? projectDraftKey(scopeProjectRef(normalizedEnvironmentId, projectId as ProjectId))
              : threadKeyOrId,
        createdAt:
          typeof createdAt === "string" && createdAt.length > 0
            ? createdAt
            : new Date().toISOString(),
        runtimeMode: isRuntimeMode(candidateDraftThread.runtimeMode)
          ? candidateDraftThread.runtimeMode
          : DEFAULT_RUNTIME_MODE,
        interactionMode:
          candidateDraftThread.interactionMode === "plan" ||
          candidateDraftThread.interactionMode === "default"
            ? candidateDraftThread.interactionMode
            : DEFAULT_INTERACTION_MODE,
        branch: typeof branch === "string" ? branch : null,
        worktreePath: normalizedWorktreePath,
        envMode: normalizeDraftThreadEnvMode(candidateDraftThread.envMode, normalizedWorktreePath),
        startFromOrigin,
        ...(candidateDraftThread.workspaceExplicit === true ? { workspaceExplicit: true } : {}),
        ...(candidateDraftThread.environmentSelection === "manual" ||
        candidateDraftThread.environmentSelection === "auto"
          ? { environmentSelection: candidateDraftThread.environmentSelection }
          : {}),
        ...(typeof candidateDraftThread.loadBalancedEnvironmentId === "string" &&
        candidateDraftThread.loadBalancedEnvironmentId.length > 0
          ? { loadBalancedEnvironmentId: candidateDraftThread.loadBalancedEnvironmentId }
          : candidateDraftThread.loadBalancedEnvironmentId === null
            ? { loadBalancedEnvironmentId: null }
            : {}),
        ...(checkoutPullRequest ? { checkoutPullRequest } : {}),
        ...(Array.isArray(candidateDraftThread.worktreeRepositories)
          ? {
              worktreeRepositories: candidateDraftThread.worktreeRepositories.filter(
                (path): path is string => typeof path === "string",
              ),
            }
          : {}),
        ...(isThreadGroup(candidateDraftThread.group) ? { group: candidateDraftThread.group } : {}),
        ...(isThreadDesign(candidateDraftThread.design)
          ? { design: candidateDraftThread.design }
          : {}),
        promotedTo,
      };
    }
  }

  const logicalProjectDraftThreadKeyByLogicalProjectKey: Record<string, string> = {};
  if (
    rawProjectDraftThreadIdByProjectKey &&
    typeof rawProjectDraftThreadIdByProjectKey === "object"
  ) {
    for (const [logicalProjectKey, threadKeyOrId] of Object.entries(
      rawProjectDraftThreadIdByProjectKey as Record<string, unknown>,
    )) {
      if (typeof threadKeyOrId !== "string" || threadKeyOrId.length === 0) {
        continue;
      }
      const projectRef = parseScopedProjectKey(logicalProjectKey);
      const parsedThreadRef = parseScopedThreadKey(threadKeyOrId);
      const threadKey = normalizeLegacyComposerStorageKey(threadKeyOrId);
      logicalProjectDraftThreadKeyByLogicalProjectKey[logicalProjectKey] = threadKey;
      // A group draft's key is not its logical project key, so it repairs no draft.
      if (logicalProjectKey.includes(GROUP_DRAFT_KEY_SEPARATOR)) continue;
      const existingDraftThread = draftThreadsByThreadKey[threadKey];
      if (parsedThreadRef) {
        environmentIdByThreadId.set(parsedThreadRef.threadId, parsedThreadRef.environmentId);
      }
      // Logical keys may contain workspace paths; a matching draft's concrete project id wins.
      if (existingDraftThread?.logicalProjectKey === logicalProjectKey) {
        continue;
      }
      if (!projectRef) {
        if (existingDraftThread) {
          draftThreadsByThreadKey[threadKey] = {
            ...existingDraftThread,
            logicalProjectKey,
          };
        }
        continue;
      }
      if (!existingDraftThread) {
        draftThreadsByThreadKey[threadKey] = {
          threadId: parsedThreadRef?.threadId ?? (threadKey as ThreadId),
          environmentId: projectRef.environmentId,
          projectId: projectRef.projectId,
          logicalProjectKey,
          createdAt: new Date().toISOString(),
          runtimeMode: DEFAULT_RUNTIME_MODE,
          interactionMode: DEFAULT_INTERACTION_MODE,
          branch: null,
          worktreePath: null,
          envMode: "local",
          startFromOrigin: false,
          promotedTo: null,
        };
      } else if (
        existingDraftThread.projectId !== projectRef.projectId ||
        existingDraftThread.environmentId !== projectRef.environmentId
      ) {
        draftThreadsByThreadKey[threadKey] = {
          ...existingDraftThread,
          threadId: existingDraftThread.threadId,
          environmentId: projectRef.environmentId,
          projectId: projectRef.projectId,
          logicalProjectKey,
        };
      }
    }
  }

  return { draftThreadsByThreadKey, logicalProjectDraftThreadKeyByLogicalProjectKey };
}

const isThreadGroup = Schema.is(ThreadGroup);
const isThreadDesign = Schema.is(ThreadDesign);
const decodePersistedModelSelection = Schema.decodeUnknownOption(ModelSelection);

/** Storage v3-v5 wrote `provider` and object-shaped options; the schema upgrades both. */
function normalizePersistedModelSelectionByProvider(
  value: object,
): Partial<Record<ProviderInstanceId, ModelSelection>> {
  return Object.fromEntries(
    Object.entries(value).flatMap(([instanceId, selection]) =>
      Option.match(decodePersistedModelSelection(selection), {
        onNone: () => [],
        onSome: (decoded) => [[instanceId, decoded] as const],
      }),
    ),
  );
}

function normalizePersistedDraftsByThreadId(
  rawDraftMap: unknown,
  draftThreadsByThreadKey: PersistedComposerDraftStoreState["draftThreadsByThreadKey"],
): PersistedComposerDraftStoreState["draftsByThreadKey"] {
  if (!rawDraftMap || typeof rawDraftMap !== "object") {
    return {};
  }

  const environmentIdByThreadId = new Map<ThreadId, EnvironmentId>();
  for (const [threadKey, draftThread] of Object.entries(draftThreadsByThreadKey)) {
    const parsedThreadRef = composerThreadRefFromKey(threadKey);
    if (!parsedThreadRef) {
      continue;
    }
    environmentIdByThreadId.set(
      parsedThreadRef.threadId,
      draftThread.environmentId as EnvironmentId,
    );
  }

  const nextDraftsByThreadKey: DeepMutable<PersistedComposerDraftStoreState["draftsByThreadKey"]> =
    {};
  for (const [threadKeyOrId, draftValue] of Object.entries(
    rawDraftMap as Record<string, unknown>,
  )) {
    if (typeof threadKeyOrId !== "string" || threadKeyOrId.length === 0) {
      continue;
    }
    if (!draftValue || typeof draftValue !== "object") {
      continue;
    }
    const draftCandidate = draftValue as PersistedComposerThreadDraftState;
    const promptCandidate = typeof draftCandidate.prompt === "string" ? draftCandidate.prompt : "";
    const recoveredPrompts = Array.isArray(draftCandidate.recoveredPrompts)
      ? draftCandidate.recoveredPrompts.filter(
          (text) => typeof text === "string" && text.length > 0,
        )
      : [];
    const attachments = Array.isArray(draftCandidate.attachments)
      ? draftCandidate.attachments.flatMap((entry) => {
          const normalized = normalizePersistedAttachment(entry);
          return normalized ? [normalized] : [];
        })
      : [];
    const files = Array.isArray(draftCandidate.files)
      ? draftCandidate.files.flatMap((entry): PersistedComposerDraftFileAttachment[] => {
          if (!isPersistedComposerDraftFileAttachment(entry)) return [];
          if (entry.id.length === 0 || !Number.isFinite(entry.sizeBytes)) return [];
          if (entry.attachmentId !== undefined && entry.environmentId !== undefined) {
            return [entry];
          }
          // Strip orphan upload half so incomplete records hydrate cleanly as needs-reattach markers.
          if (entry.attachmentId !== undefined || entry.environmentId !== undefined) {
            return [
              {
                id: entry.id,
                name: entry.name,
                mimeType: entry.mimeType,
                sizeBytes: entry.sizeBytes,
                ...(entry.source ? { source: entry.source } : {}),
              },
            ];
          }
          return [entry];
        })
      : [];
    const terminalContexts = Array.isArray(draftCandidate.terminalContexts)
      ? draftCandidate.terminalContexts.flatMap((entry) => {
          const normalized = normalizePersistedTerminalContextDraft(entry);
          return normalized ? [normalized] : [];
        })
      : [];
    const reviewComments = Array.isArray(draftCandidate.reviewComments)
      ? draftCandidate.reviewComments.filter(isReviewCommentContext)
      : [];
    const threadContexts = Array.isArray(draftCandidate.threadContexts)
      ? draftCandidate.threadContexts.filter(isThreadContextRecord)
      : [];
    const environmentContexts = Array.isArray(draftCandidate.environmentContexts)
      ? draftCandidate.environmentContexts.filter(isEnvironmentContextRecord)
      : [];
    const previewAnnotations = Array.isArray(draftCandidate.previewAnnotations)
      ? draftCandidate.previewAnnotations.filter(isPreviewAnnotationPayload)
      : [];
    const replyTo = isResponseContextRecord(draftCandidate.replyTo) ? draftCandidate.replyTo : null;
    const knowledge = isComposerKnowledge(draftCandidate.knowledge)
      ? draftCandidate.knowledge
      : null;
    const tickets = isComposerTickets(draftCandidate.tickets) ? draftCandidate.tickets : null;
    const legacyElements =
      "elementContexts" in draftValue && Array.isArray(draftValue.elementContexts)
        ? draftValue.elementContexts
        : [];
    for (const element of legacyElements) {
      if (
        !isElementContextDetails(element) ||
        !("id" in element) ||
        typeof element.id !== "string" ||
        !("pickedAt" in element) ||
        typeof element.pickedAt !== "string"
      )
        continue;
      if (!previewAnnotations.some((annotation) => annotation.id === element.id)) {
        previewAnnotations.push(
          elementContextToPreviewAnnotation(element, element.id, element.pickedAt),
        );
      }
    }
    const runtimeMode = isRuntimeMode(draftCandidate.runtimeMode)
      ? draftCandidate.runtimeMode
      : null;
    const interactionMode =
      draftCandidate.interactionMode === "plan" || draftCandidate.interactionMode === "default"
        ? draftCandidate.interactionMode
        : null;
    const contextIds = new Map<string, string>();
    for (const [kind, entries] of [
      ["image", attachments],
      ["file", files],
      ["terminal", terminalContexts],
      ["review-comment", reviewComments],
      ["preview-annotation", previewAnnotations],
    ] as const) {
      for (const entry of entries) {
        const contextId = toKindScopedComposerContextId(kind, entry.id);
        contextIds.set(`${kind}/${entry.id}`, contextId);
        contextIds.set(`${kind}/${toComposerContextId(entry.id)}`, contextId);
        if (kind === "preview-annotation") {
          contextIds.set(`${kind}/${toComposerContextId(`annotation-${entry.id}`)}`, contextId);
        }
      }
      for (const entry of entries) {
        const contextId = toKindScopedComposerContextId(kind, entry.id);
        contextIds.set(`${kind}/${contextId}`, contextId);
      }
    }
    const migratedPrompt = promptCandidate.replace(
      /!?\[([^\]\r\n]*)\]\(t3-context:\/\/v1\/([a-z-]+)\/([^/()\r\n]+)\)/g,
      (source, label: string, kind: string, id: string) => {
        const contextId = contextIds.get(`${kind}/${id}`);
        return contextId ? formatInlineContextReference({ kind, contextId, label }) : source;
      },
    );
    const prompt = ensureInlineContextReferences(
      migrateLegacyTerminalContextPlaceholders(migratedPrompt, terminalContexts),
      terminalContexts.map((context) => terminalContextReference({ ...context, text: "" })),
    );
    const legacyDraftCandidate = draftValue as LegacyPersistedComposerThreadDraftState;
    let modelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>> = {};
    let activeProvider: ProviderInstanceId | null = null;
    let modelSelectionExplicit: true | undefined = undefined;

    if (
      draftCandidate.modelSelectionByProvider &&
      typeof draftCandidate.modelSelectionByProvider === "object"
    ) {
      modelSelectionByProvider = normalizePersistedModelSelectionByProvider(
        draftCandidate.modelSelectionByProvider,
      );
      activeProvider = normalizeProviderInstanceId(draftCandidate.activeProvider);
      modelSelectionExplicit = draftCandidate.modelSelectionExplicit === true ? true : undefined;
    } else {
      const normalizedModelOptions =
        normalizeProviderModelOptions(
          legacyDraftCandidate.modelOptions,
          undefined,
          legacyDraftCandidate,
        ) ?? null;
      const normalizedModelSelection = normalizeModelSelection(
        legacyDraftCandidate.modelSelection,
        {
          provider: legacyDraftCandidate.provider,
          model: legacyDraftCandidate.model,
          modelOptions: normalizedModelOptions ?? (legacyDraftCandidate.modelOptions as unknown),
          legacyCodex: legacyDraftCandidate,
        },
      );
      const mergedModelOptions = legacyMergeModelSelectionIntoProviderModelOptions(
        normalizedModelSelection,
        normalizedModelOptions,
      );
      const modelSelection = legacySyncModelSelectionOptions(
        normalizedModelSelection,
        mergedModelOptions,
      );
      modelSelectionByProvider = legacyToModelSelectionByProvider(
        modelSelection,
        mergedModelOptions,
      );
      activeProvider = modelSelection?.instanceId ?? null;
    }

    const hasModelData =
      Object.keys(modelSelectionByProvider).length > 0 || activeProvider !== null;
    if (
      promptCandidate.length === 0 &&
      recoveredPrompts.length === 0 &&
      attachments.length === 0 &&
      files.length === 0 &&
      terminalContexts.length === 0 &&
      previewAnnotations.length === 0 &&
      reviewComments.length === 0 &&
      threadContexts.length === 0 &&
      environmentContexts.length === 0 &&
      replyTo === null &&
      knowledge === null &&
      tickets === null &&
      !hasModelData &&
      !runtimeMode &&
      !interactionMode
    ) {
      continue;
    }
    const parsedThreadRef = parseScopedThreadKey(threadKeyOrId);
    const normalizedThreadKey =
      parsedThreadRef !== null
        ? normalizeLegacyComposerStorageKey(threadKeyOrId)
        : draftThreadsByThreadKey[threadKeyOrId] !== undefined
          ? threadKeyOrId
          : (() => {
              const environmentId = environmentIdByThreadId.get(threadKeyOrId as ThreadId);
              return environmentId
                ? normalizeLegacyComposerStorageKey(threadKeyOrId, { environmentId })
                : threadKeyOrId;
            })();
    const targetEnvironmentId: EnvironmentId | null =
      parseScopedThreadKey(normalizedThreadKey)?.environmentId ??
      (draftThreadsByThreadKey[normalizedThreadKey]?.environmentId as EnvironmentId | undefined) ??
      queuedRunEditEnvironmentId(normalizedThreadKey);
    const hostScopedFiles =
      targetEnvironmentId === null
        ? files
        : files.map((file) => {
            if (
              file.attachmentId !== undefined &&
              file.environmentId !== undefined &&
              file.environmentId !== targetEnvironmentId
            ) {
              return {
                id: file.id,
                name: file.name,
                mimeType: file.mimeType,
                sizeBytes: file.sizeBytes,
                ...(file.source ? { source: file.source } : {}),
              };
            }
            return file;
          });
    nextDraftsByThreadKey[normalizedThreadKey] = {
      prompt,
      ...(recoveredPrompts.length > 0 ? { recoveredPrompts } : {}),
      attachments,
      ...(hostScopedFiles.length > 0 ? { files: hostScopedFiles } : {}),
      ...(terminalContexts.length > 0 ? { terminalContexts } : {}),
      ...(previewAnnotations.length > 0 ? { previewAnnotations } : {}),
      ...(reviewComments.length > 0 ? { reviewComments } : {}),
      ...(threadContexts.length > 0 ? { threadContexts } : {}),
      ...(environmentContexts.length > 0 ? { environmentContexts } : {}),
      ...(replyTo ? { replyTo: replyTo as DeepMutable<ResponseContextRecord> } : {}),
      ...(knowledge ? { knowledge: knowledge as DeepMutable<ComposerKnowledge> } : {}),
      ...(tickets ? { tickets } : {}),
      ...(hasModelData
        ? {
            modelSelectionByProvider: compactModelSelectionByProvider(modelSelectionByProvider),
            activeProvider,
            ...(modelSelectionExplicit ? { modelSelectionExplicit: true } : {}),
          }
        : {}),
      ...(runtimeMode ? { runtimeMode } : {}),
      ...(interactionMode ? { interactionMode } : {}),
    };
  }

  return nextDraftsByThreadKey;
}

function persistedComposerDraftHasUserContent(draft: PersistedComposerThreadDraftState): boolean {
  return (
    draft.prompt.trim().length > 0 ||
    draft.attachments.length > 0 ||
    (draft.files?.length ?? 0) > 0 ||
    (draft.terminalContexts?.length ?? 0) > 0 ||
    (draft.previewAnnotations?.length ?? 0) > 0 ||
    (draft.reviewComments?.length ?? 0) > 0 ||
    (draft.threadContexts?.length ?? 0) > 0 ||
    (draft.environmentContexts?.length ?? 0) > 0 ||
    draft.replyTo !== undefined ||
    draft.knowledge !== undefined
  );
}

function stripLegacyModelSeedsFromEmptyDraftSessions(
  draftsByThreadKey: PersistedComposerDraftStoreState["draftsByThreadKey"],
  draftThreadsByThreadKey: PersistedComposerDraftStoreState["draftThreadsByThreadKey"],
): PersistedComposerDraftStoreState["draftsByThreadKey"] {
  return Object.fromEntries(
    Object.entries(draftsByThreadKey).flatMap(([threadKey, draft]) => {
      if (
        draftThreadsByThreadKey[threadKey] === undefined ||
        draft.modelSelectionExplicit === true ||
        persistedComposerDraftHasUserContent(draft)
      ) {
        return [[threadKey, draft]];
      }

      const {
        activeProvider: _activeProvider,
        modelSelectionByProvider: _modelSelectionByProvider,
        modelSelectionExplicit: _modelSelectionExplicit,
        ...retained
      } = draft;
      return retained.runtimeMode || retained.interactionMode || retained.tickets
        ? [[threadKey, retained]]
        : [];
    }),
  );
}

// Older versions listed files outside the prompt. A current draft without a reference is the
// user's choice, so it loads exactly as saved.
function withLegacyFileReferences(
  draftsByThreadKey: PersistedComposerDraftStoreState["draftsByThreadKey"],
): PersistedComposerDraftStoreState["draftsByThreadKey"] {
  return Object.fromEntries(
    Object.entries(draftsByThreadKey).map(([threadKey, draft]) => [
      threadKey,
      draft.files
        ? {
            ...draft,
            prompt: ensureInlineContextReferences(
              draft.prompt,
              draft.files.map((file) =>
                fileContextReference({ ...file, type: "file", file: null }),
              ),
            ),
          }
        : draft,
    ]),
  );
}

function migratePersistedComposerDraftStoreState(
  persistedState: unknown,
): PersistedComposerDraftStoreState {
  const normalized = normalizeCurrentPersistedComposerDraftStoreState(persistedState);
  return {
    ...normalized,
    draftsByThreadKey: stripLegacyModelSeedsFromEmptyDraftSessions(
      withLegacyFileReferences(normalized.draftsByThreadKey),
      normalized.draftThreadsByThreadKey,
    ),
  };
}

export function partializeComposerDraftStoreState(
  state: ComposerDraftStoreState,
  baseline?: PersistedComposerDraftStoreState | null,
  stored = baseline,
): PersistedComposerDraftStoreState {
  const mappedDraftKeys = new Set(
    Object.values(state.logicalProjectDraftThreadKeyByLogicalProjectKey),
  );
  const keptSessionKeys = new Set<string>();
  const persistedDraftThreadsByThreadKey: DeepMutable<
    PersistedComposerDraftStoreState["draftThreadsByThreadKey"]
  > = {};
  for (const [threadKey, draftThread] of Object.entries(state.draftThreadsByThreadKey)) {
    if (
      mappedDraftKeys.has(threadKey) ||
      isDraftThreadPromoting(draftThread) ||
      composerDraftHasUserContent(state.draftsByThreadKey[threadKey]) ||
      state.draftsByThreadKey[threadKey]?.recoveredPrompts?.length ||
      state.sendingDraftsByThreadKey[threadKey] !== undefined ||
      draftThreadHasOpenPreview(draftThread)
    ) {
      keptSessionKeys.add(threadKey);
      const { worktreeRepositories, ...persistedDraftThread } = draftThread;
      persistedDraftThreadsByThreadKey[threadKey] = {
        ...persistedDraftThread,
        // The turn is dispatched only after its uploads finish, so a reload restores an unsent draft.
        ...(state.sendingDraftsByThreadKey[threadKey] !== undefined && { promotedTo: null }),
        ...(worktreeRepositories ? { worktreeRepositories: [...worktreeRepositories] } : {}),
      };
    }
  }
  const persistedDraftsByThreadKey: DeepMutable<
    PersistedComposerDraftStoreState["draftsByThreadKey"]
  > = {};
  const draftKeys = new Set([
    ...Object.keys(state.draftsByThreadKey),
    ...Object.keys(state.sendingDraftsByThreadKey),
  ]);
  for (const threadKey of draftKeys) {
    if (threadKey.length === 0) {
      continue;
    }
    const live = state.draftsByThreadKey[threadKey];
    const sending = state.sendingDraftsByThreadKey[threadKey];
    // A reload before the upload finishes would otherwise lose the message the server never got.
    const draft =
      sending && !composerDraftHasUserContent(live)
        ? { ...(live ?? sending), ...composerDraftContent(sending) }
        : live;
    if (!draft) continue;
    if (state.draftThreadsByThreadKey[threadKey] !== undefined && !keptSessionKeys.has(threadKey)) {
      continue;
    }
    // Keep the last save while an edit is encoding or failed. Only the write may
    // use these bytes: the live cache reuses data URLs by id on the next attempt.
    let attachments = draft.persistedAttachments;
    if (baseline && stored && attachments.length < draft.images.length) {
      let previous = baseline.draftsByThreadKey[threadKey]?.attachments;
      // Until the move is saved, the queued edit owns the last copy, possibly updated in another tab.
      if (draft.movedFromDraftKey && baseline.draftsByThreadKey[draft.movedFromDraftKey]) {
        previous = stored.draftsByThreadKey[draft.movedFromDraftKey]?.attachments;
      } else if (!previous) {
        const promoted = Object.entries(state.promotedDraftRedirects).find(
          ([, ref]) => scopedThreadKey(ref) === threadKey,
        );
        if (promoted) previous = baseline.draftsByThreadKey[promoted[0]]?.attachments;
      }
      if (previous?.length) {
        const byId = new Map([...previous, ...attachments].map((item) => [item.id, item]));
        attachments = draft.images.flatMap(({ id }) => byId.get(id) ?? []);
      }
    }
    const hasModelData =
      Object.keys(draft.modelSelectionByProvider).length > 0 || draft.activeProvider !== null;
    if (
      draft.prompt.length === 0 &&
      !draft.recoveredPrompts?.length &&
      attachments.length === 0 &&
      !hasDraftContext(draft) &&
      !hasModelData &&
      draft.runtimeMode === null &&
      draft.interactionMode === null &&
      draft.tickets === undefined
    ) {
      continue;
    }
    const persistedDraft: DeepMutable<PersistedComposerThreadDraftState> = {
      prompt: draft.prompt,
      ...(draft.recoveredPrompts?.length ? { recoveredPrompts: [...draft.recoveredPrompts] } : {}),
      attachments,
      ...(draft.files.length > 0
        ? {
            files: draft.files.map((file) => ({
              id: file.id,
              name: file.name,
              mimeType: file.mimeType,
              sizeBytes: file.sizeBytes,
              ...(file.source ? { source: file.source } : {}),
              ...(file.uploadedAttachmentId && file.uploadEnvironmentId
                ? {
                    attachmentId: file.uploadedAttachmentId,
                    environmentId: file.uploadEnvironmentId,
                  }
                : {}),
            })),
          }
        : {}),
      ...(draft.terminalContexts.length > 0
        ? {
            terminalContexts: draft.terminalContexts.map((context) => ({
              id: context.id,
              threadId: context.threadId,
              createdAt: context.createdAt,
              terminalId: context.terminalId,
              terminalLabel: context.terminalLabel,
              lineStart: context.lineStart,
              lineEnd: context.lineEnd,
              text: context.text,
            })),
          }
        : {}),
      ...(draft.previewAnnotations.length > 0
        ? {
            previewAnnotations: draft.previewAnnotations.map(
              (annotation) => ({ ...annotation }) as DeepMutable<PreviewAnnotationPayload>,
            ),
          }
        : {}),
      ...(draft.reviewComments.length > 0
        ? {
            reviewComments: draft.reviewComments.map((comment) => ({ ...comment })),
          }
        : {}),
      ...(draft.threadContexts.length > 0
        ? { threadContexts: draft.threadContexts.map((record) => ({ ...record })) }
        : {}),
      ...(draft.environmentContexts.length > 0
        ? { environmentContexts: draft.environmentContexts.map((record) => ({ ...record })) }
        : {}),
      ...(draft.replyTo
        ? { replyTo: { ...draft.replyTo } as DeepMutable<ResponseContextRecord> }
        : {}),
      ...(draft.knowledge ? { knowledge: draft.knowledge as DeepMutable<ComposerKnowledge> } : {}),
      ...(draft.tickets ? { tickets: draft.tickets } : {}),
      ...(hasModelData
        ? {
            modelSelectionByProvider: compactModelSelectionByProvider(
              draft.modelSelectionByProvider,
            ),
            activeProvider: draft.activeProvider,
            ...(draft.modelSelectionExplicit ? { modelSelectionExplicit: true } : {}),
          }
        : {}),
      ...(draft.runtimeMode ? { runtimeMode: draft.runtimeMode } : {}),
      ...(draft.interactionMode ? { interactionMode: draft.interactionMode } : {}),
    };
    persistedDraftsByThreadKey[threadKey] = persistedDraft;
  }
  return {
    draftsByThreadKey: persistedDraftsByThreadKey,
    draftThreadsByThreadKey: persistedDraftThreadsByThreadKey,
    logicalProjectDraftThreadKeyByLogicalProjectKey:
      state.logicalProjectDraftThreadKeyByLogicalProjectKey,
    stickyModelSelectionByProvider: compactModelSelectionByProvider(
      state.stickyModelSelectionByProvider,
    ),
    stickyOptionsByModelByProvider: compactStickyOptionsByModel(
      state.stickyOptionsByModelByProvider,
    ),
    stickyActiveProvider: state.stickyActiveProvider,
  };
}

function normalizeCurrentPersistedComposerDraftStoreState(
  persistedState: unknown,
): PersistedComposerDraftStoreState {
  if (!persistedState || typeof persistedState !== "object") {
    return EMPTY_PERSISTED_DRAFT_STORE_STATE;
  }
  const normalizedPersistedState = persistedState as LegacyPersistedComposerDraftStoreState;
  const { draftThreadsByThreadKey, logicalProjectDraftThreadKeyByLogicalProjectKey } =
    normalizePersistedDraftThreads(
      normalizedPersistedState.draftThreadsByThreadKey ??
        normalizedPersistedState.draftThreadsByThreadId,
      normalizedPersistedState.logicalProjectDraftThreadKeyByLogicalProjectKey ??
        normalizedPersistedState.projectDraftThreadKeyByProjectKey ??
        normalizedPersistedState.projectDraftThreadIdByProjectKey ??
        normalizedPersistedState.projectDraftThreadIdByProjectId,
    );

  let stickyModelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>> = {};
  let stickyActiveProvider: ProviderInstanceId | null = null;
  if (
    normalizedPersistedState.stickyModelSelectionByProvider &&
    typeof normalizedPersistedState.stickyModelSelectionByProvider === "object"
  ) {
    stickyModelSelectionByProvider = normalizePersistedModelSelectionByProvider(
      normalizedPersistedState.stickyModelSelectionByProvider,
    );
    stickyActiveProvider = normalizeProviderInstanceId(
      normalizedPersistedState.stickyActiveProvider,
    );
  } else {
    const stickyModelOptions =
      normalizeProviderModelOptions(normalizedPersistedState.stickyModelOptions) ?? {};
    const normalizedStickyModelSelection = normalizeModelSelection(
      normalizedPersistedState.stickyModelSelection,
      {
        provider: normalizedPersistedState.stickyProvider ?? "codex",
        model: normalizedPersistedState.stickyModel,
        modelOptions: stickyModelOptions,
      },
    );
    const nextStickyModelOptions = legacyMergeModelSelectionIntoProviderModelOptions(
      normalizedStickyModelSelection,
      stickyModelOptions,
    );
    const stickyModelSelection = legacySyncModelSelectionOptions(
      normalizedStickyModelSelection,
      nextStickyModelOptions,
    );
    stickyModelSelectionByProvider = legacyToModelSelectionByProvider(
      stickyModelSelection,
      nextStickyModelOptions,
    );
    stickyActiveProvider = normalizeProviderInstanceId(normalizedPersistedState.stickyProvider);
  }

  const draftsByThreadKey = normalizePersistedDraftsByThreadId(
    normalizedPersistedState.draftsByThreadKey ?? normalizedPersistedState.draftsByThreadId,
    draftThreadsByThreadKey,
  );
  return {
    draftsByThreadKey: normalizedPersistedState.draftsByThreadKey
      ? draftsByThreadKey
      : withLegacyFileReferences(draftsByThreadKey),
    draftThreadsByThreadKey,
    logicalProjectDraftThreadKeyByLogicalProjectKey,
    stickyModelSelectionByProvider: compactModelSelectionByProvider(stickyModelSelectionByProvider),
    stickyOptionsByModelByProvider:
      normalizedPersistedState.stickyOptionsByModelByProvider === undefined
        ? seedStickyOptionsByModel(stickyModelSelectionByProvider)
        : compactStickyOptionsByModel(normalizedPersistedState.stickyOptionsByModelByProvider),
    stickyActiveProvider,
  };
}

function readPersistedAttachmentsFromStorage(
  threadKey: string,
): ReadonlyArray<PersistedComposerImageAttachment> {
  if (threadKey.length === 0) {
    return [];
  }
  const persisted = composerDraftPersistence.readPersistedState();
  return persisted?.draftsByThreadKey[threadKey]?.attachments ?? [];
}

function verifyPersistedAttachments(
  threadKey: string,
  set: (
    partial:
      | ComposerDraftStoreState
      | Partial<ComposerDraftStoreState>
      | ((
          state: ComposerDraftStoreState,
        ) => ComposerDraftStoreState | Partial<ComposerDraftStoreState>),
    replace?: false,
  ) => void,
): boolean {
  const flushResult = composerDraftPersistence.flush();
  const deferred = !flushResult.ok && flushResult.readFailed === true;
  const saved =
    !deferred && composerDraftPersistence.isDurable()
      ? readPersistedAttachmentsFromStorage(threadKey)
      : [];
  let droppedUnpersistedAttachment = false;
  set((state) => {
    const current = state.draftsByThreadKey[threadKey];
    if (!current) {
      return state;
    }
    const imageIdSet = new Set(current.images.map((image) => image.id));
    const savedUrls = new Map(saved.map(({ id, dataUrl }) => [id, dataUrl]));
    const ownedAttachments = current.persistedAttachments.filter(({ id }) => imageIdSet.has(id));
    const confirmedAttachments = ownedAttachments.filter(
      ({ id, dataUrl }) => savedUrls.get(id) === dataUrl,
    );
    // A deferred write still carries the unconfirmed records; it clears their warning when it lands.
    const persistedAttachments = deferred ? ownedAttachments : confirmedAttachments;
    const persistedIdSet = new Set(confirmedAttachments.map(({ id }) => id));
    if (persistedAttachments.length < current.persistedAttachments.length) {
      droppedUnpersistedAttachment = true;
    }
    const nonPersistedImageIds: string[] = [];
    for (const image of current.images) {
      if (!persistedIdSet.has(image.id)) {
        nonPersistedImageIds.push(image.id);
      }
    }
    if (
      persistedAttachments.length === current.persistedAttachments.length &&
      nonPersistedImageIds.length === current.nonPersistedImageIds.length &&
      nonPersistedImageIds.every((id, index) => id === current.nonPersistedImageIds[index])
    ) {
      return state;
    }
    const nextDraft: ComposerThreadDraftState = {
      ...current,
      persistedAttachments,
      nonPersistedImageIds,
    };
    return { draftsByThreadKey: draftsWithUpdate(state, threadKey, nextDraft) };
  });
  // Retry once after dropping oversized images so the draft text and fitting images save immediately.
  if (!flushResult.ok && droppedUnpersistedAttachment && composerDraftPersistence.isDurable()) {
    composerDraftPersistence.flush();
  }
  return !deferred;
}

function confirmWrittenAttachments(written: PersistedComposerDraftStoreState): void {
  composerDraftStore.setState((state) => {
    let nextDraftsByThreadKey: Record<string, ComposerThreadDraftState> | null = null;
    for (const [threadKey, draft] of Object.entries(state.draftsByThreadKey)) {
      if (draft.nonPersistedImageIds.length === 0) continue;
      const savedUrls = new Map(
        (written.draftsByThreadKey[threadKey]?.attachments ?? []).map(({ id, dataUrl }) => [
          id,
          dataUrl,
        ]),
      );
      const confirmedIds = new Set(
        draft.persistedAttachments
          .filter(({ id, dataUrl }) => savedUrls.get(id) === dataUrl)
          .map(({ id }) => id),
      );
      const nonPersistedImageIds = draft.nonPersistedImageIds.filter((id) => !confirmedIds.has(id));
      if (nonPersistedImageIds.length === draft.nonPersistedImageIds.length) continue;
      nextDraftsByThreadKey ??= { ...state.draftsByThreadKey };
      nextDraftsByThreadKey[threadKey] = { ...draft, nonPersistedImageIds };
    }
    return nextDraftsByThreadKey ? { draftsByThreadKey: nextDraftsByThreadKey } : state;
  });
}

function hydratePersistedComposerImageAttachment(
  attachment: PersistedComposerImageAttachment,
): File | null {
  const commaIndex = attachment.dataUrl.indexOf(",");
  const header = commaIndex === -1 ? attachment.dataUrl : attachment.dataUrl.slice(0, commaIndex);
  const payload = commaIndex === -1 ? "" : attachment.dataUrl.slice(commaIndex + 1);
  if (!header.startsWith("data:") || payload.length === 0) {
    return null;
  }
  try {
    const isBase64 = header.includes(";base64");
    if (!isBase64) {
      const decodedText = decodeURIComponent(payload);
      const inferredMimeType =
        header.startsWith("data:") && header.includes(";")
          ? header.slice("data:".length, header.indexOf(";"))
          : attachment.mimeType;
      const textBytes = new TextEncoder().encode(decodedText);
      const textFile = new File([textBytes], attachment.name, {
        type: inferredMimeType || attachment.mimeType,
      });
      rememberComposerImageBytes(textFile, textBytes);
      return textFile;
    }
    const bytes = base64Bytes(payload);
    const file = new File([bytes], attachment.name, { type: attachment.mimeType });
    rememberComposerImageBytes(file, bytes);
    return file;
  } catch {
    return null;
  }
}

export function hydrateImagesFromPersisted(
  attachments: ReadonlyArray<PersistedComposerImageAttachment>,
): ComposerImageAttachment[] {
  return attachments.flatMap((attachment) => {
    const file = hydratePersistedComposerImageAttachment(attachment);
    if (!file) return [];

    return [
      {
        type: "image" as const,
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        previewUrl: attachment.dataUrl,
        file,
        ...(attachment.source ? { source: attachment.source } : {}),
      } satisfies ComposerImageAttachment,
    ];
  });
}

function toHydratedThreadDraft(
  persistedDraft: PersistedComposerThreadDraftState,
): ComposerThreadDraftState {
  const modelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>> =
    persistedDraft.modelSelectionByProvider ?? {};
  const activeProvider = normalizeProviderInstanceId(persistedDraft.activeProvider) ?? null;
  const files: ComposerFileAttachment[] =
    persistedDraft.files?.map((file) => ({
      type: "file" as const,
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      file: null,
      ...(file.source ? { source: file.source } : {}),
      ...(file.attachmentId !== undefined && file.environmentId !== undefined
        ? { uploadedAttachmentId: file.attachmentId, uploadEnvironmentId: file.environmentId }
        : {}),
    })) ?? [];

  const images = hydrateImagesFromPersisted(persistedDraft.attachments);
  const hydratedImageIds = new Set(images.map((image) => image.id));
  return {
    prompt: ensureInlineContextReferences(persistedDraft.prompt, [
      ...(persistedDraft.reviewComments ?? []).map(reviewCommentContextReference),
      ...(persistedDraft.previewAnnotations ?? []).map(previewAnnotationContextReference),
      ...(persistedDraft.threadContexts ?? []).map(threadContextReference),
      ...(persistedDraft.environmentContexts ?? []).map(environmentContextReference),
    ]),
    ...(persistedDraft.recoveredPrompts
      ? { recoveredPrompts: persistedDraft.recoveredPrompts }
      : {}),
    images,
    files,
    nonPersistedImageIds: [],
    persistedAttachments: persistedDraft.attachments.filter((attachment) =>
      hydratedImageIds.has(attachment.id),
    ),
    terminalContexts:
      persistedDraft.terminalContexts?.map((context) => ({
        ...context,
        text: context.text ?? "",
      })) ?? [],
    previewAnnotations:
      persistedDraft.previewAnnotations?.map((annotation) => ({ ...annotation })) ?? [],
    reviewComments: persistedDraft.reviewComments?.map((comment) => ({ ...comment })) ?? [],
    threadContexts: persistedDraft.threadContexts?.map((record) => ({ ...record })) ?? [],
    environmentContexts: persistedDraft.environmentContexts?.map((record) => ({ ...record })) ?? [],
    replyTo: persistedDraft.replyTo ?? null,
    knowledge: persistedDraft.knowledge,
    tickets: persistedDraft.tickets,
    modelSelectionByProvider,
    activeProvider,
    ...(persistedDraft.modelSelectionExplicit ? { modelSelectionExplicit: true } : {}),
    runtimeMode: persistedDraft.runtimeMode ?? null,
    interactionMode: persistedDraft.interactionMode ?? null,
  };
}

function toHydratedDraftThreadState(
  persistedDraftThread: PersistedDraftThreadState,
): DraftThreadState {
  return {
    threadId: persistedDraftThread.threadId,
    environmentId: persistedDraftThread.environmentId as EnvironmentId,
    projectId: persistedDraftThread.projectId,
    logicalProjectKey:
      persistedDraftThread.logicalProjectKey ??
      projectDraftKey(
        scopeProjectRef(
          persistedDraftThread.environmentId as EnvironmentId,
          persistedDraftThread.projectId,
        ),
      ),
    createdAt: persistedDraftThread.createdAt,
    runtimeMode: persistedDraftThread.runtimeMode,
    interactionMode: persistedDraftThread.interactionMode,
    branch: persistedDraftThread.branch,
    worktreePath: persistedDraftThread.worktreePath,
    envMode: persistedDraftThread.envMode,
    startFromOrigin: persistedDraftThread.startFromOrigin,
    ...(persistedDraftThread.workspaceExplicit ? { workspaceExplicit: true } : {}),
    ...(persistedDraftThread.environmentSelection
      ? { environmentSelection: persistedDraftThread.environmentSelection }
      : {}),
    ...(persistedDraftThread.loadBalancedEnvironmentId !== undefined
      ? {
          loadBalancedEnvironmentId:
            persistedDraftThread.loadBalancedEnvironmentId as EnvironmentId | null,
        }
      : {}),
    ...(persistedDraftThread.checkoutPullRequest
      ? { checkoutPullRequest: persistedDraftThread.checkoutPullRequest }
      : {}),
    ...(persistedDraftThread.worktreeRepositories
      ? { worktreeRepositories: persistedDraftThread.worktreeRepositories }
      : {}),
    ...(persistedDraftThread.group ? { group: persistedDraftThread.group } : {}),
    ...(persistedDraftThread.design ? { design: persistedDraftThread.design } : {}),
    promotedTo: persistedDraftThread.promotedTo
      ? scopeThreadRef(
          persistedDraftThread.promotedTo.environmentId as EnvironmentId,
          persistedDraftThread.promotedTo.threadId as ThreadId,
        )
      : null,
  };
}

const composerDraftPersistence = createComposerDraftPersistence<
  ComposerDraftStoreState,
  PersistedComposerDraftStoreState,
  PersistedComposerThreadDraftState,
  PersistedDraftThreadState,
  ModelSelection,
  Record<string, ReadonlyArray<ProviderOptionSelection>>,
  ProviderInstanceId
>({
  storageKey: COMPOSER_DRAFT_STORAGE_KEY,
  version: COMPOSER_DRAFT_STORAGE_VERSION,
  debounceMs: COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS,
  emptyPersistedState: EMPTY_PERSISTED_DRAFT_STORE_STATE,
  emptyDraft: { prompt: "", attachments: [] },
  isPromptErased: (key) => erasedPromptKeys.has(key) && !composerDraftClearedKeys.has(key),
  partialize: partializeComposerDraftStoreState,
  // An edit that leaves this tab's images alone keeps the ones another tab added, replaced or
  // removed. A message typed after a send has no images of its own and must not gain any.
  mergeDraft: ({ key, local, baseline, stored }) =>
    (local.attachments.length > 0 || !composerDraftClearedKeys.has(key)) &&
    persistedComposerDraftHasUserContent(baseline) &&
    persistedComposerDraftHasUserContent(local) &&
    Equal.equals(local.attachments, baseline.attachments)
      ? { ...local, attachments: stored?.attachments ?? [] }
      : local,
  isSupersededDraft: (key, savedAt): boolean => {
    const state: ComposerDraftStoreState = composerDraftStore.getState();
    return (
      savedAt <= (composerDraftClearedKeys.get(key) ?? -Infinity) &&
      state.sendingDraftsByThreadKey[key] !== undefined &&
      !composerDraftHasUserContent(state.draftsByThreadKey[key])
    );
  },
  normalize: normalizeCurrentPersistedComposerDraftStoreState,
  migrate: migratePersistedComposerDraftStoreState,
  promotedThreadKey: (state, id) => {
    const ref = state.promotedDraftRedirects[id];
    return ref ? scopedThreadKey(ref) : undefined;
  },
  reconcilePromotions: ({ local, baseline, stored, meta, knownRev, editedAt, acceptMerged }) => {
    for (const id of Object.keys(local.draftThreadsByThreadKey)) {
      const entry = meta.draftThreads?.[id];
      if (!entry || entry.rev <= knownRev) continue;
      const state = composerDraftStore.getState();
      const session = state.draftThreadsByThreadKey[id];
      if (!session || (meta.clearedEnvironments?.[session.environmentId]?.rev ?? 0) > knownRev) {
        continue;
      }
      const target = session.promotedTo ?? scopeThreadRef(session.environmentId, session.threadId);
      const key = scopedThreadKey(target);
      const finished = entry.promotedTo === key;
      const remote = stored.draftThreadsByThreadKey[id]?.promotedTo;
      if (
        !finished &&
        (remote?.environmentId !== target.environmentId || remote.threadId !== target.threadId)
      ) {
        continue;
      }

      const before = baseline.draftsByThreadKey[id];
      const draft = local.draftsByThreadKey[id];
      const current = state.draftsByThreadKey[id];
      const destination = finished ? key : id;
      const incoming = stored.draftsByThreadKey[destination];
      const unchangedContent =
        before &&
        draft &&
        current?.images.length === before.attachments.length &&
        Equal.equals(composerDraftContent(before), composerDraftContent(draft));
      const preferencesChanged = unchangedContent && !Equal.equals(before, draft);
      if (!finished && (!preferencesChanged || Equal.equals(incoming, before))) continue;

      const drafts = { ...state.draftsByThreadKey };
      const editTime = editedAt(id);
      let merged = false;
      if (
        current &&
        before &&
        draft &&
        (preferencesChanged ||
          (!unchangedContent &&
            composerDraftHasUserContent(current) &&
            incoming &&
            Equal.equals(composerDraftContent(incoming), composerDraftContent(before))))
      ) {
        // Only one tab changed the content, so combine it with the choices made in either tab.
        const next = {
          ...(incoming ? toHydratedThreadDraft(incoming) : createEmptyThreadDraft()),
          ...(unchangedContent ? {} : composerDraftContent(current)),
        };
        const storedAt = meta.drafts?.[destination]?.ts;
        const newer = storedAt === undefined || (editTime !== undefined && editTime > storedAt);
        const takesCurrent = (choice: (draft: PersistedComposerThreadDraftState) => unknown) =>
          !Equal.equals(choice(before), choice(draft)) &&
          (newer || !incoming || Equal.equals(choice(before), choice(incoming)));
        if (takesCurrent((entry) => entry.runtimeMode)) next.runtimeMode = current.runtimeMode;
        if (takesCurrent((entry) => entry.tickets)) next.tickets = current.tickets;
        if (takesCurrent((entry) => entry.interactionMode)) {
          next.interactionMode = current.interactionMode;
        }
        if (
          takesCurrent((entry) => [
            entry.activeProvider,
            entry.modelSelectionExplicit,
            entry.modelSelectionByProvider,
          ])
        ) {
          next.activeProvider = current.activeProvider;
          next.modelSelectionByProvider = current.modelSelectionByProvider;
          if (current.modelSelectionExplicit) next.modelSelectionExplicit = true;
          else delete next.modelSelectionExplicit;
        }
        if (!finished) revokeDraftThreadPreviewUrls(current);
        if (shouldRemoveDraft(next)) delete drafts[destination];
        else drafts[destination] = next;
        if (!unchangedContent) delete drafts[id];
        merged = true;
      } else if (current && !unchangedContent && composerDraftHasUserContent(current)) {
        drafts[key] = current;
        delete drafts[id];
      }
      composerDraftStore.setState({
        draftsByThreadKey: drafts,
        ...(finished
          ? { promotedDraftRedirects: { ...state.promotedDraftRedirects, [id]: target } }
          : {}),
      });
      if (merged) acceptMerged(destination, editTime);
    }
  },
  resolveDraftEnvironmentId: (key, _draft, draftThread) =>
    parseScopedThreadKey(key)?.environmentId ??
    (draftThread?.environmentId as EnvironmentId | undefined) ??
    queuedRunEditEnvironmentId(key),
  resolveDraftThreadEnvironmentId: (key, draftThread) =>
    (draftThread?.environmentId as EnvironmentId | undefined) ??
    parseScopedThreadKey(key)?.environmentId ??
    null,
  resolveLogicalProjectEnvironmentId: (logicalProjectKey, draftId, draftThreads) =>
    parseScopedProjectKey(logicalProjectKey)?.environmentId ??
    (draftId
      ? ((draftThreads[draftId]?.environmentId as EnvironmentId | undefined) ?? null)
      : null),
});

/** Drafts saved by every tab, including ones this tab never loaded into memory. */
export function readStoredComposerDrafts() {
  return Object.values(composerDraftPersistence.readPersistedState()?.draftsByThreadKey ?? {});
}

export function getComposerDraftPersistenceStatus(): ComposerDraftPersistenceStatus {
  return composerDraftPersistence.getStatus();
}

export function getComposerDraftPersistenceDiagnostics(): ComposerDraftPersistenceDiagnostics {
  return composerDraftPersistence.getDiagnostics();
}

export function subscribeComposerDraftPersistence(listener: () => void): () => void {
  return composerDraftPersistence.subscribeStatus(listener);
}

export function subscribeComposerDraftPersistenceDiagnostics(listener: () => void): () => void {
  return composerDraftPersistence.subscribeDiagnostics(listener);
}

export function flushComposerDraftPersistence(): ComposerDraftFlushResult {
  return composerDraftPersistence.flush();
}

const composerDraftStore = create<ComposerDraftStoreState>()(
  persist(
    (set, get) => {
      const draftKey = (target: ComposerThreadTarget) => resolveComposerDraftKey(get(), target);

      function updateDraft(
        threadKey: string | null,
        update: (
          draft: ComposerThreadDraftState | undefined,
          state: ComposerDraftStoreState,
        ) => ComposerThreadDraftState | undefined,
      ) {
        if (!threadKey) return;
        set((state) => {
          const next = update(state.draftsByThreadKey[threadKey], state);
          return next ? { draftsByThreadKey: draftsWithUpdate(state, threadKey, next) } : state;
        });
      }

      function addMentionContexts<T extends ThreadContextRecord | EnvironmentContextRecord>(
        target: ComposerThreadTarget,
        records: ReadonlyArray<T>,
        options: ComposerContextAddOptions | undefined,
        read: (draft: ComposerThreadDraftState) => T[],
        reference: (record: T) => ComposerContextReference,
        append: (
          draft: ComposerThreadDraftState,
          prompt: string,
          accepted: T[],
        ) => ComposerThreadDraftState,
      ) {
        const key = draftKey(target);
        if (!key) return;
        const current = get().draftsByThreadKey[key];
        const seen = new Set(current ? read(current).map((record) => record.contextId) : []);
        const incoming = records.filter((record) => {
          if (seen.has(record.contextId)) return false;
          seen.add(record.contextId);
          return true;
        });
        if (incoming.length === 0) return;
        const insert =
          options?.appendReference !== false && options?.insertAtCaret !== false
            ? contextInsertionHandlers.get(key)
            : undefined;
        const placedAtCaret = insert?.(incoming.map(reference)) ?? false;

        // The editor can change the prompt and the attached records during insertion.
        updateDraft(key, (draft = createEmptyThreadDraft()) => {
          let accepted = incoming;
          if (insert) {
            const known = new Set(read(draft).map((record) => record.contextId));
            accepted = incoming.filter((record) => !known.has(record.contextId));
            if (accepted.length === 0) return undefined;
          }
          const prompt =
            placedAtCaret || options?.appendReference === false
              ? draft.prompt
              : ensureInlineContextReferences(draft.prompt, accepted.map(reference));
          return append(draft, prompt, accepted);
        });
      }

      return {
        draftsByThreadKey: {},
        draftThreadsByThreadKey: {},
        logicalProjectDraftThreadKeyByLogicalProjectKey: {},
        backgroundSubmissionThreadKeys: {},
        promotedDraftRedirects: {},
        sendingDraftsByThreadKey: {},
        rewindingThreadKeys: new Set<string>(),
        stickyModelSelectionByProvider: {},
        stickyOptionsByModelByProvider: {},
        stickyActiveProvider: null,
        getComposerDraft: (target) => getComposerDraftState(get(), target),
        getDraftSessionByLogicalProjectKey: (logicalProjectKey, groupId) => {
          const normalizedLogicalProjectKey = logicalProjectDraftKey(logicalProjectKey);
          if (normalizedLogicalProjectKey.length === 0) {
            return null;
          }
          const draftId =
            get().logicalProjectDraftThreadKeyByLogicalProjectKey[
              draftMappingKey(normalizedLogicalProjectKey, groupId)
            ];
          if (!draftId) {
            return null;
          }
          const draftThread = get().draftThreadsByThreadKey[draftId];
          if (!draftThread || isDraftThreadPromoting(draftThread)) {
            return null;
          }
          return toProjectDraftSession(DraftId.make(draftId), draftThread);
        },
        getDraftThreadByProjectRef: (projectRef) => {
          return get().getDraftSessionByProjectRef(projectRef);
        },
        getDraftSessionByProjectRef: (projectRef) => {
          const state = get();
          for (const draftId of Object.values(
            state.logicalProjectDraftThreadKeyByLogicalProjectKey,
          )) {
            const draftThread = state.draftThreadsByThreadKey[draftId];
            if (!draftThread || isDraftThreadPromoting(draftThread)) {
              continue;
            }
            if (
              draftThread.projectId === projectRef.projectId &&
              draftThread.environmentId === projectRef.environmentId
            ) {
              return toProjectDraftSession(DraftId.make(draftId), draftThread);
            }
          }
          for (const [draftId, draftThread] of Object.entries(state.draftThreadsByThreadKey)) {
            if (isDraftThreadPromoting(draftThread)) {
              continue;
            }
            if (
              draftThread.projectId === projectRef.projectId &&
              draftThread.environmentId === projectRef.environmentId
            ) {
              return toProjectDraftSession(DraftId.make(draftId), draftThread);
            }
          }
          return null;
        },
        getDraftSession: (draftId) => get().draftThreadsByThreadKey[draftId] ?? null,
        getDraftSessionByRef: (threadRef) => {
          const sessions = get().draftThreadsByThreadKey;
          const key = sessionKeyByRef(sessions, threadRef);
          return key === undefined ? null : (sessions[key] ?? null);
        },
        getDraftIdByRef: (threadRef) => {
          const key = sessionKeyByRef(get().draftThreadsByThreadKey, threadRef);
          return key === undefined ? null : DraftId.make(key);
        },
        getPromotedDraftRedirect: (draftId) => get().promotedDraftRedirects[draftId] ?? null,
        getDraftThread: (threadRef) => {
          if (typeof threadRef === "string") {
            return get().getDraftSession(DraftId.make(threadRef));
          }
          return get().getDraftSessionByRef(threadRef);
        },
        getDraftThreadByRef: (threadRef) => {
          return get().getDraftSessionByRef(threadRef);
        },
        listDraftThreadKeys: () =>
          Object.values(get().draftThreadsByThreadKey).map((draftThread) =>
            scopedThreadKey(scopeThreadRef(draftThread.environmentId, draftThread.threadId)),
          ),
        setLogicalProjectDraftThreadId: (logicalProjectKey, projectRef, draftId, options) => {
          const normalizedLogicalProjectKey = logicalProjectDraftKey(logicalProjectKey);
          if (normalizedLogicalProjectKey.length === 0 || draftId.length === 0) {
            return;
          }
          set((state) => {
            const existingThread = state.draftThreadsByThreadKey[draftId];
            const nextDraftThread = createDraftThreadState(
              projectRef,
              options?.threadId ?? existingThread?.threadId ?? ThreadId.make(draftId),
              normalizedLogicalProjectKey,
              existingThread,
              options,
            );
            const mappingKey = draftMappingKey(
              normalizedLogicalProjectKey,
              nextDraftThread.group?.id,
            );
            const previousThreadKeyForLogicalProject =
              state.logicalProjectDraftThreadKeyByLogicalProjectKey[mappingKey];
            const hasSameLogicalMapping = previousThreadKeyForLogicalProject === draftId;
            const hasNoStaleMappingsForDraft = Object.entries(
              state.logicalProjectDraftThreadKeyByLogicalProjectKey,
            ).every(
              ([logicalKey, mappedDraftId]) =>
                mappedDraftId !== draftId || logicalKey === mappingKey,
            );
            if (
              hasSameLogicalMapping &&
              hasNoStaleMappingsForDraft &&
              draftThreadsEqual(existingThread, nextDraftThread)
            ) {
              return state;
            }
            const nextLogicalProjectDraftThreadKeyByLogicalProjectKey: Record<string, string> =
              Object.fromEntries(
                Object.entries(state.logicalProjectDraftThreadKeyByLogicalProjectKey).filter(
                  ([logicalKey, mappedDraftId]) =>
                    mappedDraftId !== draftId || logicalKey === mappingKey,
                ),
              );
            nextLogicalProjectDraftThreadKeyByLogicalProjectKey[mappingKey] = draftId;
            const nextDraftThreadsByThreadKey: Record<string, DraftThreadState> = {
              ...state.draftThreadsByThreadKey,
              [draftId]: nextDraftThread,
            };
            const existingDraft = state.draftsByThreadKey[draftId];
            let nextDraftsByThreadKey = state.draftsByThreadKey;
            if (
              existingThread &&
              (existingThread.environmentId !== projectRef.environmentId ||
                existingThread.projectId !== projectRef.projectId) &&
              existingDraft !== undefined
            ) {
              const nextDraft = clearStaleDraftMetadata(
                existingDraft,
                projectRef.environmentId,
                projectRef.projectId,
              );
              if (nextDraft !== existingDraft) {
                nextDraftsByThreadKey = {
                  ...state.draftsByThreadKey,
                  [draftId]: nextDraft,
                };
              }
            }
            const previousDraftThread =
              previousThreadKeyForLogicalProject === undefined
                ? undefined
                : nextDraftThreadsByThreadKey[previousThreadKeyForLogicalProject];
            // Keep populated drafts unmapped: sidebar rows still expose them when a new draft is opened.
            if (
              previousThreadKeyForLogicalProject &&
              previousThreadKeyForLogicalProject !== draftId &&
              !isComposerThreadKeyInUse(
                nextLogicalProjectDraftThreadKeyByLogicalProjectKey,
                previousThreadKeyForLogicalProject,
              ) &&
              !isDraftThreadPromoting(previousDraftThread) &&
              !hasPendingKeys(previousThreadKeyForLogicalProject) &&
              countPreparingComposerImages(previousThreadKeyForLogicalProject) === 0 &&
              !composerDraftHasUserContent(
                state.draftsByThreadKey[previousThreadKeyForLogicalProject],
              ) &&
              !draftThreadHasOpenPreview(previousDraftThread)
            ) {
              delete nextDraftThreadsByThreadKey[previousThreadKeyForLogicalProject];
              if (state.draftsByThreadKey[previousThreadKeyForLogicalProject] !== undefined) {
                nextDraftsByThreadKey = { ...nextDraftsByThreadKey };
                delete nextDraftsByThreadKey[previousThreadKeyForLogicalProject];
              }
            }
            return {
              draftsByThreadKey: nextDraftsByThreadKey,
              draftThreadsByThreadKey: nextDraftThreadsByThreadKey,
              logicalProjectDraftThreadKeyByLogicalProjectKey:
                nextLogicalProjectDraftThreadKeyByLogicalProjectKey,
            };
          });
        },
        setProjectDraftThreadId: (projectRef, draftId, options) => {
          get().setLogicalProjectDraftThreadId(
            projectDraftKey(projectRef),
            projectRef,
            draftId,
            options,
          );
        },
        setDraftThreadContext: (threadRef, options) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          set((state) => {
            const existing = state.draftThreadsByThreadKey[threadKey];
            if (!existing) {
              return state;
            }
            const nextProjectRef = options.projectRef ?? {
              environmentId: existing.environmentId,
              projectId: existing.projectId,
            };
            if (
              nextProjectRef.projectId.length === 0 ||
              nextProjectRef.environmentId.length === 0
            ) {
              return state;
            }
            const projectChanged =
              nextProjectRef.environmentId !== existing.environmentId ||
              nextProjectRef.projectId !== existing.projectId;
            const nextDraftThread = createDraftThreadState(
              nextProjectRef,
              existing.threadId,
              existing.logicalProjectKey,
              existing,
              {
                ...options,
                ...(options.environmentSelection === undefined &&
                (options.branch != null || options.worktreePath != null)
                  ? { environmentSelection: "manual" }
                  : {}),
                loadBalancedEnvironmentId:
                  options.loadBalancedEnvironmentId === undefined
                    ? projectChanged
                      ? null
                      : (existing.loadBalancedEnvironmentId ?? null)
                    : options.loadBalancedEnvironmentId,
                createdAt: options.createdAt || existing.createdAt,
              },
            );
            nextDraftThread.promotedTo = existing.promotedTo ?? null;
            if (draftThreadsEqual(existing, nextDraftThread)) {
              return state;
            }
            const existingDraft = state.draftsByThreadKey[threadKey];
            let nextDraftsByThreadKey = state.draftsByThreadKey;
            if (projectChanged && existingDraft) {
              const cleanedDraft = clearStaleDraftMetadata(
                existingDraft,
                nextProjectRef.environmentId,
                nextProjectRef.projectId,
              );
              if (cleanedDraft !== existingDraft) {
                nextDraftsByThreadKey = {
                  ...state.draftsByThreadKey,
                  [threadKey]: cleanedDraft,
                };
              }
            }
            return {
              ...(nextDraftsByThreadKey !== state.draftsByThreadKey
                ? { draftsByThreadKey: nextDraftsByThreadKey }
                : {}),
              draftThreadsByThreadKey: {
                ...state.draftThreadsByThreadKey,
                [threadKey]: nextDraftThread,
              },
            };
          });
        },
        clearProjectDraftThreadId: (projectRef) => {
          set((state) => {
            const matchingThreadKeys = Object.entries(state.draftThreadsByThreadKey)
              .filter(
                ([, draftThread]) =>
                  draftThread.projectId === projectRef.projectId &&
                  draftThread.environmentId === projectRef.environmentId,
              )
              .map(([threadKey]) => threadKey);
            if (matchingThreadKeys.length === 0) {
              return state;
            }
            clearPendingKeysWhere((draft) => matchingThreadKeys.includes(draft));
            let nextState = {
              draftsByThreadKey: state.draftsByThreadKey,
              draftThreadsByThreadKey: state.draftThreadsByThreadKey,
              logicalProjectDraftThreadKeyByLogicalProjectKey:
                state.logicalProjectDraftThreadKeyByLogicalProjectKey,
            };
            for (const threadKey of matchingThreadKeys) {
              nextState = removeDraftThreadReferences(nextState, threadKey);
            }
            return nextState;
          });
        },
        clearProjectDraftThreadById: (projectRef, threadRef) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          set((state) => {
            const draftThread = state.draftThreadsByThreadKey[threadKey];
            if (
              !draftThread ||
              draftThread.projectId !== projectRef.projectId ||
              draftThread.environmentId !== projectRef.environmentId
            ) {
              return state;
            }
            return removeDraftThreadReferences(state, threadKey);
          });
        },
        markDraftThreadPromoting: (threadRef, promotedTo) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) {
            return;
          }
          set((state) => {
            const existing = state.draftThreadsByThreadKey[threadKey];
            if (!existing) {
              return state;
            }
            const nextPromotedTo =
              promotedTo ?? scopeThreadRef(existing.environmentId, existing.threadId);
            if (scopedThreadRefsEqual(existing.promotedTo, nextPromotedTo)) {
              return state;
            }
            return {
              draftThreadsByThreadKey: {
                ...state.draftThreadsByThreadKey,
                [threadKey]: {
                  ...existing,
                  promotedTo: nextPromotedTo,
                },
              },
            };
          });
        },
        finalizePromotedDraftThread: (threadRef) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          set((state) => {
            const existing = state.draftThreadsByThreadKey[threadKey];
            if (!existing?.promotedTo) {
              return state;
            }
            movePendingKeys(threadKey, composerTargetKey(existing.promotedTo));
            return {
              ...removeDraftThreadReferences(state, threadKey, existing.promotedTo),
              promotedDraftRedirects: {
                ...state.promotedDraftRedirects,
                [threadKey]: existing.promotedTo,
              },
            };
          });
        },
        clearDraftThread: (threadRef) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          clearPendingKeysWhere((key) => key === threadKey || key === composerTargetKey(threadRef));
          clearComposerDraftHistory(threadKey);
          clearComposerDraftHistory(composerTargetKey(threadRef));
          set((state) => {
            const hasDraftThread = state.draftThreadsByThreadKey[threadKey] !== undefined;
            const hasLogicalProjectMapping = Object.values(
              state.logicalProjectDraftThreadKeyByLogicalProjectKey,
            ).includes(threadKey);
            const hasComposerDraft = state.draftsByThreadKey[threadKey] !== undefined;
            if (!hasDraftThread && !hasLogicalProjectMapping && !hasComposerDraft) {
              return state;
            }
            if (hasComposerDraft) composerDraftClearedKeys.set(threadKey, Date.now());
            return removeDraftThreadReferences(state, threadKey);
          });
        },
        setStickyModelSelection: (modelSelection) => {
          const normalized = normalizeModelSelection(modelSelection);
          set((state) => {
            if (!normalized) {
              return state;
            }
            const current = state.stickyModelSelectionByProvider[normalized.instanceId];
            // Model-only updates omit options; preserve sticky traits across model switches and new chats.
            const nextSelection =
              normalized.options !== undefined
                ? normalized
                : createModelSelection(normalized.instanceId, normalized.model, current?.options);
            const nextMap: Partial<Record<ProviderInstanceId, ModelSelection>> = {
              ...state.stickyModelSelectionByProvider,
              [normalized.instanceId]: nextSelection,
            };
            if (Equal.equals(state.stickyModelSelectionByProvider, nextMap)) {
              return state.stickyActiveProvider === normalized.instanceId
                ? state
                : { stickyActiveProvider: normalized.instanceId };
            }
            return {
              stickyModelSelectionByProvider: nextMap,
              stickyActiveProvider: normalized.instanceId,
            };
          });
        },
        applyStickyState: (threadRef) => {
          updateDraft(draftKey(threadRef), (base = createEmptyThreadDraft(), state) => {
            const { stickyModelSelectionByProvider: stickyMap, stickyActiveProvider } = state;
            const nextMap = compactModelSelectionByProvider(stickyMap);
            if (
              Equal.equals(base.modelSelectionByProvider, nextMap) &&
              base.activeProvider === stickyActiveProvider &&
              base.modelSelectionExplicit === undefined
            ) {
              return undefined;
            }
            const { modelSelectionExplicit: _modelSelectionExplicit, ...retained } = base;
            return {
              ...retained,
              modelSelectionByProvider: nextMap,
              activeProvider: stickyActiveProvider,
            };
          });
        },
        setPrompt: (threadRef, prompt) => {
          const key = draftKey(threadRef);
          if (!key) return;
          updateDraft(key, (draft) => {
            if (draft ? draft.prompt === prompt : prompt.length === 0) return undefined;
            if (prompt === "") erasedPromptKeys.add(key);
            else erasedPromptKeys.delete(key);
            return { ...(draft ?? createEmptyThreadDraft()), prompt };
          });
        },
        resolveRecoveredPrompt: (threadRef, text, action) => {
          updateDraft(draftKey(threadRef), (draft) => {
            if (!draft?.recoveredPrompts?.includes(text)) return undefined;
            const { recoveredPrompts, ...current } = draft;
            const remaining = new Set(recoveredPrompts);
            if (action === "restore") {
              if (current.prompt) remaining.add(current.prompt);
              current.prompt = text;
            }
            remaining.delete(text);
            return remaining.size ? { ...current, recoveredPrompts: [...remaining] } : current;
          });
        },
        setTerminalContexts: (threadRef, contexts) => {
          const threadKey = draftKey(threadRef);
          const threadId = resolveComposerThreadId(get(), threadRef);
          if (!threadKey || !threadId) {
            return;
          }
          const normalizedContexts = normalizeTerminalContextsForThread(threadId, contexts);
          updateDraft(threadKey, (draft = createEmptyThreadDraft()) => ({
            ...draft,
            prompt: syncContextReferences(
              draft.prompt,
              draft.terminalContexts,
              normalizedContexts,
              (context) => context.id,
              terminalContextReference,
              (id) => toKindScopedComposerContextId("terminal", id),
            ),
            terminalContexts: normalizedContexts,
          }));
        },
        setModelSelection: (threadRef, modelSelection, opts) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          const normalized = normalizeModelSelection(modelSelection);
          updateDraft(threadKey, (existing) => {
            if (!existing && normalized === null) {
              return undefined;
            }
            const base = existing ?? createEmptyThreadDraft();
            const nextMap = { ...base.modelSelectionByProvider };
            if (normalized) {
              const current = nextMap[normalized.instanceId];
              if (normalized.options !== undefined || opts?.replaceOptions) {
                nextMap[normalized.instanceId] = normalized as ModelSelection;
              } else {
                nextMap[normalized.instanceId] = createModelSelection(
                  normalized.instanceId,
                  normalized.model,
                  current?.options,
                );
              }
            }
            const nextActiveProvider = normalized?.instanceId ?? base.activeProvider;
            if (
              opts?.explicit !== true &&
              Equal.equals(base.modelSelectionByProvider, nextMap) &&
              base.activeProvider === nextActiveProvider &&
              !base.modelSelectionExplicit
            ) {
              return undefined;
            }
            const { modelSelectionExplicit: _previousExplicit, ...restBase } = base;
            return {
              ...restBase,
              modelSelectionByProvider: nextMap,
              activeProvider: nextActiveProvider,
              ...(opts?.explicit === true ? { modelSelectionExplicit: true as const } : {}),
            };
          });
        },
        releaseModelSelection: (threadRef, modelSelection) => {
          updateDraft(scopedThreadKey(threadRef), (draft) => {
            // A newer pick, even of the same model, is still waiting for its own reply.
            if (
              !draft?.activeProvider ||
              draft.modelSelectionByProvider[draft.activeProvider] !== modelSelection
            ) {
              return undefined;
            }
            const { modelSelectionExplicit: _explicit, ...retained } = draft;
            return { ...retained, activeProvider: null, modelSelectionByProvider: {} };
          });
        },
        setProviderModelOptions: (threadRef, provider, nextProviderOptions, options) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          const normalizedProvider = normalizeProviderDriverKind(provider);
          if (normalizedProvider === null) {
            return;
          }
          const instanceKey = options?.instanceId ?? defaultInstanceIdForDriver(normalizedProvider);
          const fallbackModel =
            normalizeCustomModelSlug(options?.model) ??
            DEFAULT_MODEL_BY_PROVIDER[normalizedProvider] ??
            DEFAULT_MODEL;
          const providerOpts =
            nextProviderOptions && nextProviderOptions.length > 0 ? nextProviderOptions : undefined;

          set((state) => {
            const existing = state.draftsByThreadKey[threadKey];
            const base = existing ?? createEmptyThreadDraft();

            const nextMap = { ...base.modelSelectionByProvider };
            // Traits apply to the model the composer shows, which on a started
            // thread is the thread's model rather than a stored seed.
            nextMap[instanceKey] = createModelSelection(
              instanceKey,
              normalizeCustomModelSlug(options?.model) ??
                nextMap[instanceKey]?.model ??
                fallbackModel,
              providerOpts,
            );

            let nextStickyMap = state.stickyModelSelectionByProvider;
            let nextOptionsByModel = state.stickyOptionsByModelByProvider;
            let nextStickyActiveProvider = state.stickyActiveProvider;
            if (options?.persistSticky === true) {
              nextStickyMap = { ...state.stickyModelSelectionByProvider };
              const stickyBase =
                nextStickyMap[instanceKey] ??
                base.modelSelectionByProvider[instanceKey] ??
                createModelSelection(instanceKey, fallbackModel);
              const rememberedModel = normalizeCustomModelSlug(options?.model) ?? stickyBase.model;
              // Traits for another shown model belong in per-model memory only;
              // the sticky selection keeps its own model's traits.
              const appliesToSticky = rememberedModel === stickyBase.model;
              if (providerOpts) {
                if (appliesToSticky) {
                  nextStickyMap[instanceKey] = createModelSelection(
                    instanceKey,
                    stickyBase.model,
                    providerOpts,
                  );
                }
                nextOptionsByModel = {
                  ...state.stickyOptionsByModelByProvider,
                  [instanceKey]: {
                    ...state.stickyOptionsByModelByProvider[instanceKey],
                    [rememberedModel]: providerOpts,
                  },
                };
              } else {
                if (appliesToSticky && (stickyBase.options?.length ?? 0) > 0) {
                  const { options: _, ...rest } = stickyBase;
                  nextStickyMap[instanceKey] = rest as ModelSelection;
                }
                const rememberedByModel = {
                  ...state.stickyOptionsByModelByProvider[instanceKey],
                };
                delete rememberedByModel[rememberedModel];
                nextOptionsByModel = {
                  ...state.stickyOptionsByModelByProvider,
                  [instanceKey]: rememberedByModel,
                };
              }
              nextStickyActiveProvider = options.instanceId
                ? instanceKey
                : (base.activeProvider ?? instanceKey);
            }

            const { modelSelectionExplicit: _previousExplicit, ...restBase } = base;
            const nextDraft: ComposerThreadDraftState = {
              ...restBase,
              ...(options?.instanceId ? { activeProvider: instanceKey } : {}),
              modelSelectionByProvider: nextMap,
              modelSelectionExplicit: true,
            };
            return {
              draftsByThreadKey: draftsWithUpdate(state, threadKey, nextDraft),
              ...(options?.persistSticky === true
                ? {
                    stickyModelSelectionByProvider: nextStickyMap,
                    stickyOptionsByModelByProvider: nextOptionsByModel,
                    stickyActiveProvider: nextStickyActiveProvider,
                  }
                : {}),
            };
          });
        },
        setRuntimeMode: (threadRef, runtimeMode) => {
          updateDraft(draftKey(threadRef), (draft) => {
            const next = isRuntimeMode(runtimeMode) ? runtimeMode : null;
            if ((draft ? draft.runtimeMode : null) === next) return undefined;
            return { ...(draft ?? createEmptyThreadDraft()), runtimeMode: next };
          });
        },
        setInteractionMode: (threadRef, interactionMode) => {
          updateDraft(draftKey(threadRef), (draft) => {
            const next =
              interactionMode === "plan" || interactionMode === "default" ? interactionMode : null;
            if ((draft ? draft.interactionMode : null) === next) return undefined;
            return { ...(draft ?? createEmptyThreadDraft()), interactionMode: next };
          });
        },
        addImage: (threadRef, image) => {
          const threadKey = draftKey(threadRef);
          const threadId = resolveComposerThreadId(get(), threadRef);
          if (!threadKey || !threadId) {
            return false;
          }
          const acceptedIds = get().addImages(
            typeof threadRef === "string" ? DraftId.make(threadKey) : threadRef,
            [image],
          );
          return acceptedIds.includes(image.id);
        },
        addImages: (threadRef, images, options) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey || images.length === 0) {
            return [];
          }
          let acceptedIds: string[] = [];
          const capacityRejections: ComposerImageAttachment[] = [];
          set((state) => {
            const existing = state.draftsByThreadKey[threadKey] ?? createEmptyThreadDraft();
            const existingIds = new Set(existing.images.map((image) => image.id));
            const existingDedupKeys = new Set(
              existing.images.map((image) => composerImageDedupKey(image)),
            );
            const acceptedPreviewUrls = new Set(existing.images.map((image) => image.previewUrl));
            const dedupedIncoming: ComposerImageAttachment[] = [];
            for (const image of images) {
              const dedupKey = composerImageDedupKey(image);
              if (
                existingIds.has(image.id) ||
                (!options?.allowDuplicates && existingDedupKeys.has(dedupKey))
              ) {
                // Avoid revoking a blob URL that's still referenced by an accepted image.
                if (!acceptedPreviewUrls.has(image.previewUrl)) {
                  revokeObjectPreviewUrl(image.previewUrl);
                }
                continue;
              }
              if (
                existing.images.length + existing.files.length + dedupedIncoming.length >=
                PROVIDER_SEND_TURN_MAX_ATTACHMENTS
              ) {
                capacityRejections.push(image);
                if (!acceptedPreviewUrls.has(image.previewUrl)) {
                  revokeObjectPreviewUrl(image.previewUrl);
                }
                continue;
              }
              dedupedIncoming.push(image);
              existingIds.add(image.id);
              existingDedupKeys.add(dedupKey);
              acceptedPreviewUrls.add(image.previewUrl);
            }
            if (dedupedIncoming.length === 0) {
              return state;
            }
            acceptedIds = dedupedIncoming.map((image) => image.id);
            return {
              draftsByThreadKey: {
                ...state.draftsByThreadKey,
                [threadKey]: {
                  ...existing,
                  images: [...existing.images, ...dedupedIncoming],
                },
              },
            };
          });
          capacityRejections.forEach((image) => options?.onCapacityExceeded?.(image));
          return acceptedIds;
        },
        removeImage: (threadRef, imageId) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          const existing = get().draftsByThreadKey[threadKey];
          if (!existing) {
            return;
          }
          const removedImage = existing.images.find((image) => image.id === imageId);
          if (removedImage) {
            revokeObjectPreviewUrl(removedImage.previewUrl);
          }
          updateDraft(threadKey, (current) => {
            if (!current) return undefined;
            return {
              ...current,
              prompt: removeInlineContextReference(
                current.prompt,
                toKindScopedComposerContextId("image", imageId),
              ).prompt,
              images: current.images.filter((image) => image.id !== imageId),
              nonPersistedImageIds: current.nonPersistedImageIds.filter((id) => id !== imageId),
              persistedAttachments: current.persistedAttachments.filter(
                (attachment) => attachment.id !== imageId,
              ),
            };
          });
        },
        replaceImageFile: (threadRef, imageId, file) => {
          const threadKey = draftKey(threadRef);
          const previous = threadKey
            ? get().draftsByThreadKey[threadKey]?.images.find((image) => image.id === imageId)
            : undefined;
          if (!previous) return false;
          // The edited bytes are a new image, so a resend must not match the recalled one.
          const { recalledAttachmentId: _recalledAttachmentId, ...kept } = previous;
          const replacement: ComposerImageAttachment = {
            ...kept,
            name: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
            previewUrl: URL.createObjectURL(file),
            file,
          };
          updateDraft(threadKey, (current) => {
            if (!current) return undefined;
            return {
              ...current,
              images: current.images.map((image) => (image.id === imageId ? replacement : image)),
              // Persistence reuses a stored data URL by id, so drop the stale bytes.
              persistedAttachments: current.persistedAttachments.filter(
                (attachment) => attachment.id !== imageId,
              ),
            };
          });
          revokeObjectPreviewUrl(previous.previewUrl);
          return true;
        },
        addFiles: (threadRef, files, options) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey || files.length === 0) {
            return { addedIds: [], committedIds: [] };
          }
          let acceptedIds: string[] = [];
          let committedIds: string[] = [];
          set((state) => {
            const existing = state.draftsByThreadKey[threadKey] ?? createEmptyThreadDraft();
            const knownIds = new Set(existing.files.map((file) => file.id));
            const knownFiles = [...existing.files];
            const accepted: ComposerFileAttachment[] = [];
            const replacements = new Map<string, ComposerFileAttachment>();
            for (const file of files) {
              if (knownIds.has(file.id)) {
                continue;
              }
              // A name and byte count can match distinct edits. Only a missing file needs a metadata match.
              const duplicate = options?.allowDuplicates
                ? undefined
                : (existing.files.find(
                    (candidate) =>
                      !composerFileNeedsReattach(file) &&
                      composerFileNeedsReattach(candidate) &&
                      !replacements.has(candidate.id) &&
                      composerFileMatchesReattachMarker(candidate, file),
                  ) ??
                  knownFiles.find(
                    (candidate) =>
                      (options?.skipMatches &&
                        composerFileDedupKey(candidate) === composerFileDedupKey(file)) ||
                      (file.file !== null && file.file === candidate.file) ||
                      (file.uploadedAttachmentId !== undefined &&
                        candidate.uploadedAttachmentId === file.uploadedAttachmentId &&
                        candidate.uploadEnvironmentId === file.uploadEnvironmentId),
                  ));
              if (duplicate) {
                if (composerFileNeedsReattach(duplicate) && !replacements.has(duplicate.id)) {
                  replacements.set(duplicate.id, file);
                  knownIds.add(file.id);
                  knownFiles.push(file);
                }
                continue;
              }
              if (
                existing.images.length + existing.files.length + accepted.length >=
                PROVIDER_SEND_TURN_MAX_ATTACHMENTS
              ) {
                continue;
              }
              accepted.push(file);
              knownIds.add(file.id);
              knownFiles.push(file);
            }
            if (accepted.length === 0 && replacements.size === 0) {
              return state;
            }
            acceptedIds = accepted.map((file) => file.id);
            const committed = new Set([...accepted, ...replacements.values()]);
            committedIds = files.filter((file) => committed.has(file)).map((file) => file.id);
            const retained = existing.files.map((file) => replacements.get(file.id) ?? file);
            const prompt =
              replacements.size === 0
                ? existing.prompt
                : replaceComposerContextReferences(existing.prompt, (occurrence) => {
                    const original = existing.files.find(
                      (file) => fileContextReference(file).contextId === occurrence.contextId,
                    );
                    const replacement = original ? replacements.get(original.id) : undefined;
                    return replacement
                      ? formatInlineContextReference(fileContextReference(replacement))
                      : occurrence.source;
                  });
            return {
              draftsByThreadKey: {
                ...state.draftsByThreadKey,
                [threadKey]: {
                  ...existing,
                  prompt: options?.appendReference
                    ? ensureInlineContextReferences(
                        prompt,
                        [...accepted, ...replacements.values()].map(fileContextReference),
                      )
                    : prompt,
                  files: [...retained, ...accepted],
                },
              },
            };
          });
          return { addedIds: acceptedIds, committedIds };
        },
        removeFile: (threadRef, fileId) => {
          updateDraft(draftKey(threadRef), (current) => {
            if (!current?.files.some((file) => file.id === fileId)) return undefined;
            return {
              ...current,
              prompt: removeInlineContextReference(
                current.prompt,
                toKindScopedComposerContextId("file", fileId),
              ).prompt,
              files: current.files.filter((file) => file.id !== fileId),
            };
          });
        },
        removeMovedAttachments: (threadRef, ids) => {
          const threadKey = resolveComposerDraftKey(get(), threadRef) ?? "";
          set((state) => {
            const current = state.draftsByThreadKey[threadKey];
            if (!current) {
              return state;
            }
            const nextDraft: ComposerThreadDraftState = {
              ...current,
              images: current.images.filter((image) => !ids.has(image.id)),
              files: current.files.filter((file) => !ids.has(file.id)),
              nonPersistedImageIds: current.nonPersistedImageIds.filter((id) => !ids.has(id)),
              persistedAttachments: current.persistedAttachments.filter(
                (attachment) => !ids.has(attachment.id),
              ),
            };
            const nextDraftsByThreadKey = { ...state.draftsByThreadKey };
            if (shouldRemoveDraft(nextDraft)) {
              delete nextDraftsByThreadKey[threadKey];
            } else {
              nextDraftsByThreadKey[threadKey] = nextDraft;
            }
            return { draftsByThreadKey: nextDraftsByThreadKey };
          });
        },
        restoreFileBytes: (threadRef, fileId, file) => {
          const threadKey = resolveComposerDraftKey(get(), threadRef) ?? "";
          if (threadKey.length === 0) {
            return;
          }
          set((state) => {
            const current = state.draftsByThreadKey[threadKey];
            const existing = current?.files.find((entry) => entry.id === fileId);
            if (
              !current ||
              !existing ||
              !composerFileNeedsReattach(existing) ||
              existing.name !== file.name ||
              existing.sizeBytes !== file.size
            ) {
              return state;
            }
            return {
              draftsByThreadKey: {
                ...state.draftsByThreadKey,
                [threadKey]: {
                  ...current,
                  files: current.files.map((entry) =>
                    entry.id === fileId ? { ...entry, file } : entry,
                  ),
                },
              },
            };
          });
        },
        setFileUpload: (threadRef, fileId, environmentId, attachmentId) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          set((state) => {
            const draftEnvironmentId = resolveComposerDraftEnvironmentId(
              state,
              threadRef,
              threadKey,
            );
            if (draftEnvironmentId !== null && draftEnvironmentId !== environmentId) {
              return state;
            }
            const current = state.draftsByThreadKey[threadKey];
            const file = current?.files.find((entry) => entry.id === fileId);
            if (
              !current ||
              !file ||
              (file.uploadEnvironmentId === environmentId &&
                file.uploadedAttachmentId === attachmentId)
            ) {
              return state;
            }
            return {
              draftsByThreadKey: {
                ...state.draftsByThreadKey,
                [threadKey]: {
                  ...current,
                  files: current.files.map((entry) =>
                    entry.id === fileId
                      ? {
                          ...entry,
                          uploadedAttachmentId: attachmentId,
                          uploadEnvironmentId: environmentId,
                        }
                      : entry,
                  ),
                },
              },
            };
          });
        },
        markFileUploadMissing: (threadRef, fileId, environmentId, attachmentId) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) {
            return false;
          }
          let markedMissing = false;
          set((state) => {
            const current = state.draftsByThreadKey[threadKey];
            const file = current?.files.find((entry) => entry.id === fileId);
            if (
              !current ||
              !file ||
              file.file !== null ||
              file.uploadEnvironmentId !== environmentId ||
              file.uploadedAttachmentId !== attachmentId
            ) {
              return state;
            }
            markedMissing = true;
            return {
              draftsByThreadKey: {
                ...state.draftsByThreadKey,
                [threadKey]: {
                  ...current,
                  files: current.files.map((entry) => {
                    if (entry.id !== fileId) {
                      return entry;
                    }
                    const marker = { ...entry };
                    delete marker.uploadedAttachmentId;
                    delete marker.uploadEnvironmentId;
                    return marker;
                  }),
                },
              },
            };
          });
          return markedMissing;
        },
        insertTerminalContext: (threadRef, prompt, context, index) => {
          const threadKey = draftKey(threadRef);
          const threadId = resolveComposerThreadId(get(), threadRef);
          if (!threadKey || !threadId) {
            return false;
          }
          let inserted = false;
          set((state) => {
            const existing = state.draftsByThreadKey[threadKey] ?? createEmptyThreadDraft();
            const normalizedContext = normalizeTerminalContextForThread(threadId, context);
            if (!normalizedContext) {
              return state;
            }
            const dedupKey = terminalContextDedupKey(normalizedContext);
            if (
              existing.terminalContexts.some((entry) => entry.id === normalizedContext.id) ||
              existing.terminalContexts.some((entry) => terminalContextDedupKey(entry) === dedupKey)
            ) {
              return state;
            }
            inserted = true;
            const boundedIndex = Math.max(0, Math.min(existing.terminalContexts.length, index));
            const nextDraft: ComposerThreadDraftState = {
              ...existing,
              prompt,
              terminalContexts: [
                ...existing.terminalContexts.slice(0, boundedIndex),
                normalizedContext,
                ...existing.terminalContexts.slice(boundedIndex),
              ],
            };
            return {
              draftsByThreadKey: {
                ...state.draftsByThreadKey,
                [threadKey]: nextDraft,
              },
            };
          });
          return inserted;
        },
        addTerminalContexts: (threadRef, contexts, options) => {
          const threadKey = draftKey(threadRef);
          const threadId = resolveComposerThreadId(get(), threadRef);
          if (!threadKey || !threadId || contexts.length === 0) {
            return;
          }
          const additions = (current: TerminalContextDraft[]) =>
            normalizeTerminalContextsForThread(threadId, [...current, ...contexts]).slice(
              current.length,
            );
          const incoming = additions(get().draftsByThreadKey[threadKey]?.terminalContexts ?? []);
          if (incoming.length === 0) return;
          const insert =
            options?.appendReference !== false && options?.insertAtCaret !== false
              ? contextInsertionHandlers.get(threadKey)
              : undefined;
          const placedAtCaret = insert?.(incoming.map(terminalContextReference)) ?? false;
          updateDraft(threadKey, (draft = createEmptyThreadDraft()) => {
            const accepted = insert ? additions(draft.terminalContexts) : incoming;
            if (accepted.length === 0) return undefined;
            const terminalContexts = [...draft.terminalContexts, ...accepted];
            return {
              ...draft,
              prompt:
                placedAtCaret || options?.appendReference === false
                  ? draft.prompt
                  : ensureInlineContextReferences(
                      draft.prompt,
                      terminalContexts.map(terminalContextReference),
                    ),
              terminalContexts,
            };
          });
        },
        removeTerminalContext: (threadRef, contextId) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey || contextId.length === 0) {
            return;
          }
          updateDraft(threadKey, (current) => {
            if (!current) return undefined;
            return {
              ...current,
              prompt: removeInlineContextReference(
                current.prompt,
                toKindScopedComposerContextId("terminal", contextId),
              ).prompt,
              terminalContexts: current.terminalContexts.filter(
                (context) => context.id !== contextId,
              ),
            };
          });
        },
        clearTerminalContexts: (threadRef) => {
          updateDraft(draftKey(threadRef), (current) => {
            if (!current || current.terminalContexts.length === 0) return undefined;
            return {
              ...current,
              prompt: current.terminalContexts.reduce(
                (prompt, context) =>
                  removeInlineContextReference(prompt, terminalContextReference(context).contextId)
                    .prompt,
                current.prompt,
              ),
              terminalContexts: [],
            };
          });
        },
        addPreviewAnnotation: (threadRef, annotation, options) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          const compactAnnotation = withoutScreenshotCopy(annotation);
          const reference = previewAnnotationContextReference(compactAnnotation);
          const current = get().draftsByThreadKey[threadKey];
          const alreadyPresent =
            current?.previewAnnotations.some((entry) => entry.id === annotation.id) ?? false;
          // The handler calls setPrompt; running it inside the updater would overwrite the inserted reference.
          const placedAtCaret =
            !alreadyPresent &&
            options?.appendReference !== false &&
            options?.insertAtCaret !== false &&
            (contextInsertionHandlers.get(threadKey)?.([reference]) ?? false);
          set((state) => {
            const existing = state.draftsByThreadKey[threadKey] ?? createEmptyThreadDraft();
            const nextAnnotations = existing.previewAnnotations.filter(
              (entry) => entry.id !== annotation.id,
            );
            return {
              draftsByThreadKey: {
                ...state.draftsByThreadKey,
                [threadKey]: {
                  ...existing,
                  prompt:
                    alreadyPresent || placedAtCaret || options?.appendReference === false
                      ? existing.prompt
                      : appendInlineContextReference(existing.prompt, reference),
                  previewAnnotations: [...nextAnnotations, compactAnnotation],
                },
              },
            };
          });
        },
        setPreviewAnnotations: (threadRef, annotations) => {
          updateDraft(draftKey(threadRef), (draft = createEmptyThreadDraft()) => ({
            ...draft,
            prompt: syncContextReferences(
              draft.prompt,
              draft.previewAnnotations,
              annotations,
              (entry) => entry.id,
              previewAnnotationContextReference,
              previewAnnotationContextId,
            ),
            previewAnnotations: [...annotations],
          }));
        },
        setTickets: (threadRef, tickets) => {
          updateDraft(draftKey(threadRef), (draft = createEmptyThreadDraft()) =>
            Equal.equals(draft.tickets, tickets) ? undefined : { ...draft, tickets },
          );
        },
        setKnowledge: (threadRef, knowledge) => {
          updateDraft(draftKey(threadRef), (draft = createEmptyThreadDraft()) => ({
            ...draft,
            knowledge,
          }));
        },
        setReplyTo: (threadRef, response) => {
          updateDraft(draftKey(threadRef), (draft = createEmptyThreadDraft()) => ({
            ...draft,
            replyTo: response,
          }));
        },
        removePreviewAnnotation: (threadRef, annotationId) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey || !annotationId) return;
          updateDraft(threadKey, (current) => {
            if (!current) return undefined;
            const previewAnnotations = current.previewAnnotations.filter(
              (entry) => entry.id !== annotationId,
            );
            if (previewAnnotations.length === current.previewAnnotations.length) return undefined;
            return {
              ...current,
              prompt: removeInlineContextReference(
                current.prompt,
                previewAnnotationContextId(annotationId),
              ).prompt,
              previewAnnotations,
              images: current.images.filter((image) => image.id !== annotationId),
              persistedAttachments: current.persistedAttachments.filter(
                (image) => image.id !== annotationId,
              ),
              nonPersistedImageIds: current.nonPersistedImageIds.filter(
                (imageId) => imageId !== annotationId,
              ),
            };
          });
        },
        replacePreviewAnnotation: (threadRef, previous, next, picture) => {
          let replaced = false;
          updateDraft(draftKey(threadRef), (current) => {
            if (!current?.previewAnnotations.includes(previous)) return undefined;
            replaced = true;
            const previewAnnotations = current.previewAnnotations.map((entry) =>
              entry === previous ? withoutScreenshotCopy(next) : entry,
            );
            if (!picture) return { ...current, previewAnnotations };
            const { id, name, mimeType, sizeBytes } = picture.image;
            return {
              ...current,
              previewAnnotations,
              images: current.images.map((image) => (image.id === id ? picture.image : image)),
              // Saving reuses the stored picture of an id, so it has to change with the image.
              persistedAttachments: current.persistedAttachments.map((entry) =>
                entry.id === id
                  ? { ...entry, name, mimeType, sizeBytes, dataUrl: picture.dataUrl }
                  : entry,
              ),
            };
          });
          return replaced;
        },
        addReviewComment: (threadRef, comment, options) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey || !isReviewCommentContext(comment)) return;
          const reference = reviewCommentContextReference(comment);
          const current = get().draftsByThreadKey[threadKey];
          const alreadyPresent =
            current?.reviewComments.some((entry) => entry.id === comment.id) ?? false;
          const shouldPlaceReference =
            options?.appendReference !== false &&
            (!alreadyPresent || options?.allowDuplicateReference === true);
          // Editor insertion must finish before this update reads the draft it extends.
          const placedAtCaret =
            shouldPlaceReference &&
            options?.insertAtCaret !== false &&
            (contextInsertionHandlers.get(threadKey)?.([reference]) ?? false);
          set((state) => {
            const existing = state.draftsByThreadKey[threadKey] ?? createEmptyThreadDraft();
            const reviewComments = existing.reviewComments.filter(
              (entry) => entry.id !== comment.id,
            );
            return {
              draftsByThreadKey: {
                ...state.draftsByThreadKey,
                [threadKey]: {
                  ...existing,
                  prompt:
                    !shouldPlaceReference || placedAtCaret
                      ? existing.prompt
                      : appendInlineContextReference(existing.prompt, reference),
                  reviewComments: [...reviewComments, { ...comment }],
                },
              },
            };
          });
        },
        setContextInsertionHandler: (threadRef, handler) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          if (handler) contextInsertionHandlers.set(threadKey, handler);
          else contextInsertionHandlers.delete(threadKey);
          return () => {
            if (contextInsertionHandlers.get(threadKey) === handler) {
              contextInsertionHandlers.delete(threadKey);
            }
          };
        },
        setReviewComments: (threadRef, comments) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          const reviewComments = comments
            .filter(isReviewCommentContext)
            .map((comment) => ({ ...comment }));
          updateDraft(threadKey, (draft = createEmptyThreadDraft()) => {
            const references = new Map(
              reviewComments.map((comment) => {
                const reference = reviewCommentContextReference(comment);
                return [reference.contextId, reference] as const;
              }),
            );
            // A comment can move to other lines, so its chip label follows the record.
            const prompt = replaceComposerContextReferences(
              syncContextReferences(
                draft.prompt,
                draft.reviewComments,
                reviewComments,
                (entry) => entry.id,
                reviewCommentContextReference,
                reviewCommentContextId,
              ),
              (occurrence) => {
                const reference = references.get(occurrence.contextId);
                return reference ? formatInlineContextReference(reference) : occurrence.source;
              },
            );
            return { ...draft, prompt, reviewComments };
          });
        },
        addThreadContexts: (threadRef, records, options) => {
          addMentionContexts(
            threadRef,
            records,
            options,
            (draft) => draft.threadContexts,
            threadContextReference,
            (draft, prompt, accepted) => ({
              ...draft,
              prompt,
              threadContexts: [...draft.threadContexts, ...accepted],
            }),
          );
        },
        setThreadContexts: (threadRef, records) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          const threadContexts = records
            .filter(isThreadContextRecord)
            .map((record) => ({ ...record }));
          updateDraft(threadKey, (draft = createEmptyThreadDraft()) => ({
            ...draft,
            prompt: syncContextReferences(
              draft.prompt,
              draft.threadContexts,
              threadContexts,
              (record) => record.contextId,
              threadContextReference,
            ),
            threadContexts,
          }));
        },
        addEnvironmentContexts: (threadRef, records, options) => {
          addMentionContexts(
            threadRef,
            records,
            options,
            (draft) => draft.environmentContexts,
            environmentContextReference,
            (draft, prompt, accepted) => ({
              ...draft,
              prompt,
              environmentContexts: [...draft.environmentContexts, ...accepted],
            }),
          );
        },
        setEnvironmentContexts: (threadRef, records) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          const environmentContexts = records
            .filter(isEnvironmentContextRecord)
            .map((record) => ({ ...record }));
          updateDraft(threadKey, (draft = createEmptyThreadDraft()) => ({
            ...draft,
            prompt: syncContextReferences(
              draft.prompt,
              draft.environmentContexts,
              environmentContexts,
              (record) => record.contextId,
              environmentContextReference,
            ),
            environmentContexts,
          }));
        },
        removeReviewComment: (threadRef, commentId) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey || !commentId) return;
          updateDraft(threadKey, (current) => {
            if (!current) return undefined;
            const reviewComments = current.reviewComments.filter((entry) => entry.id !== commentId);
            if (reviewComments.length === current.reviewComments.length) return undefined;
            return {
              ...current,
              prompt: removeInlineContextReference(
                current.prompt,
                reviewCommentContextId(commentId),
              ).prompt,
              reviewComments,
            };
          });
        },
        clearPersistedAttachments: (threadRef) => {
          updateDraft(draftKey(threadRef), (current) => {
            if (!current) return undefined;
            return { ...current, persistedAttachments: [], nonPersistedImageIds: [] };
          });
        },
        syncPersistedAttachments: async (threadRef, attachments) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) {
            return true;
          }
          updateDraft(threadKey, (current) => {
            if (!current) return undefined;
            const imageIdSet = new Set(current.images.map((image) => image.id));
            const ownedAttachments = attachments.filter((attachment) =>
              imageIdSet.has(attachment.id),
            );
            const ownedAttachmentIdSet = new Set(
              ownedAttachments.map((attachment) => attachment.id),
            );
            return {
              ...current,
              persistedAttachments: ownedAttachments,
              nonPersistedImageIds: current.nonPersistedImageIds.filter(
                (id) => !ownedAttachmentIdSet.has(id),
              ),
            };
          });
          await Promise.resolve();
          return verifyPersistedAttachments(threadKey, set);
        },
        appendPersistedAttachments: async (threadRef, images, attachments) => {
          const current = get().getComposerDraft(threadRef);
          if (!current || attachments.length === 0) return true;
          const ownedImages = new Set(current.images);
          const ownedIds = new Set(
            images.filter((image) => ownedImages.has(image)).map(({ id }) => id),
          );
          const ownedRecords = attachments.filter(({ id }) => ownedIds.has(id));
          if (ownedRecords.length === 0) return true;
          const persistedById = new Map(
            current.persistedAttachments.map((record) => [record.id, record]),
          );
          for (const record of ownedRecords) {
            if (!persistedById.has(record.id)) persistedById.set(record.id, record);
          }
          return get().syncPersistedAttachments(threadRef, [...persistedById.values()]);
        },
        clearComposerContent: (threadRef, options) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          clearPendingKeysWhere(
            (_, owner) => owner === threadKey || owner === composerTargetKey(threadRef),
          );
          forgetComposerDraftEditorState(threadKey);
          forgetComposerDraftEditorState(composerTargetKey(threadRef));
          const current = get().draftsByThreadKey[threadKey];
          if (!current) return;
          composerDraftClearedKeys.set(threadKey, Date.now());
          const nextDraft = { ...current, ...composerDraftContent(createEmptyThreadDraft()) };
          set((state) => ({
            draftsByThreadKey: draftsWithUpdate(state, threadKey, nextDraft),
            ...(options?.keepSavedUntil && {
              sendingDraftsByThreadKey: {
                ...state.sendingDraftsByThreadKey,
                [threadKey]: current,
              },
            }),
          }));
          const release = () =>
            set((state) => {
              if (state.sendingDraftsByThreadKey[threadKey] !== current) return state;
              const { [threadKey]: _released, ...rest } = state.sendingDraftsByThreadKey;
              return { sendingDraftsByThreadKey: rest };
            });
          options?.keepSavedUntil?.then(release, release);
        },
        clearComposerPromptAndImages: (threadRef) => {
          const threadKey = draftKey(threadRef);
          if (!threadKey) return;
          forgetComposerDraftEditorState(threadKey);
          forgetComposerDraftEditorState(composerTargetKey(threadRef));
          updateDraft(threadKey, (current) => {
            if (!current) return undefined;
            composerDraftClearedKeys.set(threadKey, Date.now());
            for (const image of current.images) {
              revokeObjectPreviewUrl(image.previewUrl);
            }
            return {
              ...current,
              prompt: ensureInlineContextReferences("", [
                ...current.terminalContexts.map(terminalContextReference),
                ...current.reviewComments.map(reviewCommentContextReference),
                ...current.threadContexts.map(threadContextReference),
                ...current.environmentContexts.map(environmentContextReference),
                ...current.previewAnnotations.map(previewAnnotationContextReference),
              ]),
              images: [],
              files: [],
              nonPersistedImageIds: [],
              persistedAttachments: [],
            };
          });
        },
        moveComposerContent: (from, to) => {
          const fromKey = resolveComposerDraftKey(get(), from) ?? "";
          const toKey = resolveComposerDraftKey(get(), to) ?? "";
          if (fromKey.length === 0 || toKey.length === 0 || fromKey === toKey) {
            return;
          }
          set((state) => {
            const source = state.draftsByThreadKey[fromKey];
            const destination = state.draftsByThreadKey[toKey] ?? createEmptyThreadDraft();
            if (!source || composerDraftHasUserContent(destination)) {
              return state;
            }
            const destinationEnvironmentId =
              typeof to === "string"
                ? (state.draftThreadsByThreadKey[toKey]?.environmentId ??
                  queuedRunEditThreadRef(toKey)?.environmentId ??
                  parseScopedThreadKey(toKey)?.environmentId ??
                  null)
                : to.environmentId;
            const nextDestination = clearStaleDraftMetadata(
              { ...destination, ...composerDraftContent(source), movedFromDraftKey: fromKey },
              destinationEnvironmentId,
              state.draftThreadsByThreadKey[toKey]?.projectId,
            );
            // Moved images still use these blob URLs at the destination; do not revoke them.
            const nextSource: ComposerThreadDraftState = {
              ...source,
              ...composerDraftContent(createEmptyThreadDraft()),
            };
            const nextDraftsByThreadKey = { ...state.draftsByThreadKey };
            if (shouldRemoveDraft(nextSource)) {
              delete nextDraftsByThreadKey[fromKey];
            } else {
              nextDraftsByThreadKey[fromKey] = nextSource;
            }
            if (shouldRemoveDraft(nextDestination)) {
              delete nextDraftsByThreadKey[toKey];
            } else {
              nextDraftsByThreadKey[toKey] = nextDestination;
            }
            return { draftsByThreadKey: nextDraftsByThreadKey };
          });
        },
      };
    },
    {
      name: COMPOSER_DRAFT_STORAGE_KEY,
      version: COMPOSER_DRAFT_STORAGE_VERSION,
      storage: composerDraftPersistence.persistStorage,
      migrate: migratePersistedComposerDraftStoreState,
      partialize: (state): ComposerPersistState => ({ capturedState: state }),
      onRehydrateStorage: () => {
        composerDraftPersistence.onHydrateStart();
        return (rehydratedState) => {
          if (rehydratedState) {
            composerDraftPersistence.onHydrateFinish(rehydratedState);
          }
        };
      },
      merge: (persistedState, currentState) => {
        const normalizedPersisted =
          normalizeCurrentPersistedComposerDraftStoreState(persistedState);
        const draftsByThreadKey = Object.fromEntries(
          Object.entries(normalizedPersisted.draftsByThreadKey).map(([threadKey, draft]) => [
            threadKey,
            toHydratedThreadDraft(draft),
          ]),
        );
        const draftThreadsByThreadKey = Object.fromEntries(
          Object.entries(normalizedPersisted.draftThreadsByThreadKey).map(
            ([threadKey, draftThread]) => [threadKey, toHydratedDraftThreadState(draftThread)],
          ),
        ) as Record<string, DraftThreadState>;
        return {
          ...currentState,
          draftsByThreadKey,
          draftThreadsByThreadKey,
          logicalProjectDraftThreadKeyByLogicalProjectKey:
            normalizedPersisted.logicalProjectDraftThreadKeyByLogicalProjectKey,
          stickyModelSelectionByProvider: normalizedPersisted.stickyModelSelectionByProvider ?? {},
          stickyOptionsByModelByProvider: normalizedPersisted.stickyOptionsByModelByProvider ?? {},
          stickyActiveProvider: normalizedPersisted.stickyActiveProvider ?? null,
        };
      },
    },
  ),
);

/** Another tab saves neither file contents nor an image still being encoded here, so keep both. */
function withUnsavedAttachments(
  incoming: ComposerThreadDraftState,
  current: ComposerThreadDraftState,
): ComposerThreadDraftState {
  const savedIds = new Set(current.persistedAttachments.map(({ id }) => id));
  const unsaved = new Map(
    current.images.filter(({ id }) => !savedIds.has(id)).map((image) => [image.id, image]),
  );
  const incomingImageIds = new Set(incoming.images.map(({ id }) => id));
  const contents = new Map(current.files.map(({ id, file }) => [id, file]));
  return {
    ...incoming,
    images: [
      ...incoming.images.map((image) => unsaved.get(image.id) ?? image),
      ...[...unsaved.values()].filter(({ id }) => !incomingImageIds.has(id)),
    ],
    persistedAttachments: incoming.persistedAttachments.filter(({ id }) => !unsaved.has(id)),
    nonPersistedImageIds: current.nonPersistedImageIds.filter((id) => unsaved.has(id)),
    files: incoming.files.map((file) => ({
      ...file,
      file: file.file ?? contents.get(file.id) ?? null,
    })),
  };
}

// Queued-message edits another open tab started. Their drafts reach this tab, but only that tab,
// or a page loaded later, may reopen them.
const otherTabsQueuedEdits = new Set<string>();

export const isQueuedEditOfAnotherTab = (draftId: DraftId): boolean =>
  otherTabsQueuedEdits.has(draftId);

function applyExternalComposerDraftState(
  externalState: PersistedComposerDraftStoreState,
  changedSlices: ReconcileExternalSlices,
): void {
  composerDraftStore.setState((currentState) => {
    const patch: Partial<ComposerDraftStoreState> = {};
    if (changedSlices.drafts.size > 0) {
      const nextDrafts = { ...currentState.draftsByThreadKey };
      for (const threadKey of changedSlices.drafts) {
        erasedPromptKeys.delete(threadKey);
        const externalDraft = externalState.draftsByThreadKey[threadKey];
        const previousDraft = nextDrafts[threadKey];
        if (externalDraft === undefined) {
          otherTabsQueuedEdits.delete(threadKey);
          if (previousDraft !== undefined) {
            revokeDraftThreadPreviewUrls(previousDraft);
            delete nextDrafts[threadKey];
          }
        } else {
          let hydrated = toHydratedThreadDraft(externalDraft);
          if (previousDraft === undefined) {
            if (queuedRunEditThreadRef(threadKey) !== null) otherTabsQueuedEdits.add(threadKey);
          } else {
            hydrated = withUnsavedAttachments(hydrated, previousDraft);
            const retainedUrls = new Set(hydrated.images.map((image) => image.previewUrl));
            for (const image of previousDraft.images) {
              if (!retainedUrls.has(image.previewUrl)) {
                revokeObjectPreviewUrl(image.previewUrl);
              }
            }
          }
          nextDrafts[threadKey] = hydrated;
        }
      }
      patch.draftsByThreadKey = nextDrafts;
    }
    if (changedSlices.draftThreads.size > 0) {
      const nextDraftThreads = { ...currentState.draftThreadsByThreadKey };
      for (const threadKey of changedSlices.draftThreads) {
        const externalThread = externalState.draftThreadsByThreadKey[threadKey];
        if (externalThread === undefined) {
          delete nextDraftThreads[threadKey];
        } else {
          nextDraftThreads[threadKey] = toHydratedDraftThreadState(externalThread);
        }
      }
      patch.draftThreadsByThreadKey = nextDraftThreads;
    }
    if (changedSlices.logicalProjects.size > 0) {
      const nextLogicalProjects = {
        ...currentState.logicalProjectDraftThreadKeyByLogicalProjectKey,
      };
      for (const logicalKey of changedSlices.logicalProjects) {
        const externalDraftId =
          externalState.logicalProjectDraftThreadKeyByLogicalProjectKey[logicalKey];
        if (externalDraftId === undefined) {
          delete nextLogicalProjects[logicalKey];
        } else {
          nextLogicalProjects[logicalKey] = externalDraftId;
        }
      }
      patch.logicalProjectDraftThreadKeyByLogicalProjectKey = nextLogicalProjects;
    }
    if (changedSlices.stickyModels.size > 0) {
      const nextStickyModels = { ...currentState.stickyModelSelectionByProvider };
      for (const providerKey of changedSlices.stickyModels) {
        const externalSelection =
          externalState.stickyModelSelectionByProvider?.[providerKey as ProviderInstanceId];
        if (externalSelection === undefined) {
          delete nextStickyModels[providerKey as ProviderInstanceId];
        } else {
          nextStickyModels[providerKey as ProviderInstanceId] = externalSelection;
        }
      }
      patch.stickyModelSelectionByProvider = nextStickyModels;
    }
    if (changedSlices.stickyOptions.size > 0) {
      const nextStickyOptions = { ...currentState.stickyOptionsByModelByProvider };
      for (const providerKey of changedSlices.stickyOptions) {
        const externalOptions =
          externalState.stickyOptionsByModelByProvider?.[providerKey as ProviderInstanceId];
        if (externalOptions === undefined) {
          delete nextStickyOptions[providerKey as ProviderInstanceId];
        } else {
          nextStickyOptions[providerKey as ProviderInstanceId] = externalOptions;
        }
      }
      patch.stickyOptionsByModelByProvider = nextStickyOptions;
    }
    if (changedSlices.stickyActiveProvider) {
      patch.stickyActiveProvider = externalState.stickyActiveProvider ?? null;
    }
    return patch;
  });
}

function composerDraftStoreHasUnpersistedImages(state: ComposerDraftStoreState): boolean {
  for (const draft of Object.values(state.draftsByThreadKey)) {
    if (draft.nonPersistedImageIds.length > 0) return true;
    if (draft.images.length === 0) continue;
    const persistedIds = new Set(draft.persistedAttachments.map((attachment) => attachment.id));
    if (draft.images.some((image) => !persistedIds.has(image.id))) return true;
  }
  return false;
}

composerDraftPersistence.attachStore({
  getState: () => composerDraftStore.getState(),
  applyExternalState: applyExternalComposerDraftState,
  hasUnpersistedAttachments: composerDraftStoreHasUnpersistedImages,
  onSaved: (saved) => {
    erasedPromptKeys.clear();
    for (const key of settledClearedKeys(composerDraftStore.getState())) {
      composerDraftClearedKeys.delete(key);
    }
    confirmWrittenAttachments(saved);
  },
});
composerDraftPersistence.attachBrowserListeners();

export const useComposerDraftStore = composerDraftStore;

export function subscribeComposerDraftModelReconciliation(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadRefsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly shellStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentShellState, unknown>>;
  readonly pendingThreadIdsAtom: (environmentId: EnvironmentId) => Atom.Atom<ReadonlySet<ThreadId>>;
}): () => void {
  const draftsAtom = Atom.make(composerDraftStore.getState());
  const unsubscribeDrafts = composerDraftStore.subscribe((state) =>
    input.registry.set(draftsAtom, state),
  );
  const threadKeysAtom = Atom.map(input.threadRefsAtom, lazyScopedThreadKeySet);
  const matchesAtom = Atom.make((get) => {
    const state = get(draftsAtom);
    const threadKeys = get(threadKeysAtom);
    const matches: Array<readonly [string, ComposerThreadDraftState]> = [];
    for (const [key, draft] of Object.entries(state.draftsByThreadKey)) {
      // Local drafts can materialize a shell before their first turn is submitted.
      if (state.draftThreadsByThreadKey[key] || draft.activeProvider === null) continue;
      const ref = parseScopedThreadKey(key);
      const pick = draft.modelSelectionByProvider[draft.activeProvider];
      if (!ref || !pick || !threadKeys.has(key)) continue;
      const thread = get(input.threadShellAtom(ref));
      if (!thread || !draftModelPickMatchesThread(pick, thread.modelSelection)) continue;
      // The pick can match an old model while an earlier pick in flight still replaces it.
      if (get(input.pendingThreadIdsAtom(ref.environmentId)).has(ref.threadId)) continue;
      // Status and selection must come from the same emission; derived atoms can update apart.
      const shell = AsyncResult.getOrElse(get(input.shellStateAtom(ref.environmentId)), () => null);
      if (shell?.status !== "live") continue;
      const authoritativeThread = Option.getOrNull(shell.snapshot)?.threads.find(
        (candidate) => candidate.id === ref.threadId,
      );
      if (
        authoritativeThread &&
        draftModelPickMatchesThread(pick, authoritativeThread.modelSelection)
      ) {
        matches.push([key, draft]);
      }
    }
    return matches;
  });
  const unsubscribeMatches = input.registry.subscribe(
    matchesAtom,
    (matches) => {
      if (matches.length === 0) return;
      composerDraftStore.setState((state) => {
        const drafts = { ...state.draftsByThreadKey };
        for (const [key, matchedDraft] of matches) {
          if (drafts[key] !== matchedDraft) continue;
          const { modelSelectionExplicit: _explicit, ...retained } = matchedDraft;
          const draft = { ...retained, activeProvider: null, modelSelectionByProvider: {} };
          if (shouldRemoveDraft(draft)) delete drafts[key];
          else drafts[key] = draft;
        }
        return { draftsByThreadKey: drafts };
      });
    },
    { immediate: true },
  );
  return () => {
    unsubscribeMatches();
    unsubscribeDrafts();
  };
}

/** Moves unsent drafts to the thread a move continues as; see `subscribeMovedThreadDrafts`. */
export function subscribeMovedComposerDrafts(
  input: Omit<Parameters<typeof subscribeMovedThreadDrafts>[0], "draftKeysAtom" | "move">,
): () => void {
  const draftKeysOf = (drafts: ComposerDraftStoreState["draftsByThreadKey"]) =>
    Object.entries(drafts).flatMap(([key, draft]) =>
      composerDraftHasUserContent(draft) ? [key] : [],
    );
  const draftKeysAtom = Atom.make(draftKeysOf(composerDraftStore.getState().draftsByThreadKey));
  const unsubscribeDrafts = composerDraftStore.subscribe((state) =>
    input.registry.set(draftKeysAtom, draftKeysOf(state.draftsByThreadKey)),
  );
  const unsubscribeMoves = subscribeMovedThreadDrafts({
    ...input,
    draftKeysAtom,
    move: (from, to) => composerDraftStore.getState().moveComposerContent(from, to),
  });
  return () => {
    unsubscribeMoves();
    unsubscribeDrafts();
  };
}

export function beginBackgroundDraftSubmissionByRef(threadRef: ScopedThreadRef): void {
  const threadKey = scopedThreadKey(threadRef);
  useComposerDraftStore.setState((state) => ({
    backgroundSubmissionThreadKeys: { ...state.backgroundSubmissionThreadKeys, [threadKey]: true },
  }));
}

export function clearBackgroundDraftSubmissionByRef(threadRef: ScopedThreadRef): void {
  const threadKey = scopedThreadKey(threadRef);
  useComposerDraftStore.setState((state) => {
    if (!state.backgroundSubmissionThreadKeys[threadKey]) {
      return state;
    }
    const backgroundSubmissionThreadKeys = { ...state.backgroundSubmissionThreadKeys };
    delete backgroundSubmissionThreadKeys[threadKey];
    return { backgroundSubmissionThreadKeys };
  });
}

export function clearComposerDraftsEnvironment(environmentId: EnvironmentId): void {
  composerDraftPersistence.markEnvironmentCleared(environmentId);
  const removedThreadKeys = new Set<string>();
  useComposerDraftStore.setState((state) => {
    for (const [threadKey, draftThread] of Object.entries(state.draftThreadsByThreadKey)) {
      if (draftThread.environmentId === environmentId) {
        removedThreadKeys.add(threadKey);
      }
    }
    for (const threadKey of [
      ...Object.keys(state.draftsByThreadKey),
      ...Object.keys(state.sendingDraftsByThreadKey),
    ]) {
      if (draftKeyBelongsToEnvironment(threadKey, environmentId)) {
        removedThreadKeys.add(threadKey);
      }
    }
    for (const [logicalProjectKey, threadKey] of Object.entries(
      state.logicalProjectDraftThreadKeyByLogicalProjectKey,
    )) {
      if (parseScopedProjectKey(logicalProjectKey)?.environmentId === environmentId) {
        removedThreadKeys.add(threadKey);
      }
    }

    const nextLogicalMappings = Object.fromEntries(
      Object.entries(state.logicalProjectDraftThreadKeyByLogicalProjectKey).filter(
        ([logicalProjectKey, threadKey]) =>
          parseScopedProjectKey(logicalProjectKey)?.environmentId !== environmentId &&
          !removedThreadKeys.has(threadKey),
      ),
    ) as Record<string, string>;
    const nextDraftThreads = Object.fromEntries(
      Object.entries(state.draftThreadsByThreadKey).filter(
        ([threadKey, draftThread]) =>
          draftThread.environmentId !== environmentId && !removedThreadKeys.has(threadKey),
      ),
    ) as Record<string, DraftThreadState>;
    const nextDrafts = Object.fromEntries(
      Object.entries(state.draftsByThreadKey).filter(([threadKey, draft]) => {
        if (!removedThreadKeys.has(threadKey)) {
          return true;
        }
        revokeDraftThreadPreviewUrls(draft);
        return false;
      }),
    ) as Record<string, ComposerThreadDraftState>;
    for (const [key, draft] of Object.entries(nextDrafts)) {
      if (draft.files.some((file) => file.uploadEnvironmentId === environmentId)) {
        const owner =
          nextDraftThreads[key]?.environmentId ??
          parseScopedThreadKey(key)?.environmentId ??
          queuedRunEditEnvironmentId(key);
        nextDrafts[key] = clearStaleDraftMetadata(draft, owner ?? null);
      }
    }
    const nextSendingDrafts = Object.fromEntries(
      Object.entries(state.sendingDraftsByThreadKey).filter(
        ([threadKey]) => !removedThreadKeys.has(threadKey),
      ),
    ) as Record<string, ComposerThreadDraftState>;
    const nextBackgroundSubmissionThreadKeys = Object.fromEntries(
      Object.entries(state.backgroundSubmissionThreadKeys).filter(
        ([threadKey]) => parseScopedThreadKey(threadKey)?.environmentId !== environmentId,
      ),
    ) as Record<string, true>;
    const nextPromotedDraftRedirects = Object.fromEntries(
      Object.entries(state.promotedDraftRedirects).filter(
        ([, promotedTo]) => promotedTo.environmentId !== environmentId,
      ),
    ) as Record<string, ScopedThreadRef>;

    return {
      draftsByThreadKey: nextDrafts,
      sendingDraftsByThreadKey: nextSendingDrafts,
      draftThreadsByThreadKey: nextDraftThreads,
      logicalProjectDraftThreadKeyByLogicalProjectKey: nextLogicalMappings,
      backgroundSubmissionThreadKeys: nextBackgroundSubmissionThreadKeys,
      promotedDraftRedirects: nextPromotedDraftRedirects,
      rewindingThreadKeys: new Set(
        [...state.rewindingThreadKeys].filter(
          (threadKey) => parseScopedThreadKey(threadKey)?.environmentId !== environmentId,
        ),
      ),
    };
  });
  // Undo history can outlive its store row (an emptied draft has none), so match keys directly.
  const removed = (draftKey: string) =>
    removedThreadKeys.has(draftKey) || draftKeyBelongsToEnvironment(draftKey, environmentId);
  clearComposerDraftHistoryWhere(removed);
  clearPendingKeysWhere(removed);
  composerDraftPersistence.flushInternal();
}

export function useComposerThreadDraft(threadRef: ComposerThreadTarget): ComposerThreadDraftState {
  return useComposerDraftStore((state) => {
    return getComposerDraftState(state, threadRef) ?? EMPTY_THREAD_DRAFT;
  });
}

function computeUnsentDraftKeys(
  state: Pick<ComposerDraftStoreState, "draftsByThreadKey" | "draftThreadsByThreadKey">,
): ReadonlySet<string> {
  let keys: Set<string> | undefined;
  const drafts = state.draftsByThreadKey;
  const sessions = state.draftThreadsByThreadKey;
  for (const key in drafts) {
    if (!Object.hasOwn(drafts, key)) continue;
    const draft = drafts[key];
    if (!composerDraftHasUserContent(draft)) continue;
    keys ??= new Set();
    keys.add(key);
    const session = sessions[key];
    if (session !== undefined) {
      const targetKey = scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId));
      if (!drafts[targetKey]) {
        keys.add(targetKey);
      }
    }
  }
  return keys ?? EMPTY_UNSENT_DRAFT_KEYS;
}

const EMPTY_UNSENT_DRAFT_KEYS: ReadonlySet<string> = new Set();

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

// Transition-only store: sidebar thread rows only wake when a draft flips empty <-> non-empty,
// not on every keystroke in an already non-empty composer.
const useUnsentDraftKeysStore = create<{ readonly keys: ReadonlySet<string> }>(() => ({
  keys: computeUnsentDraftKeys(useComposerDraftStore.getState()),
}));

useComposerDraftStore.subscribe((next, previous) => {
  if (
    next.draftsByThreadKey === previous.draftsByThreadKey &&
    next.draftThreadsByThreadKey === previous.draftThreadsByThreadKey
  ) {
    return;
  }
  const nextKeys = computeUnsentDraftKeys(next);
  if (!sameStringSet(useUnsentDraftKeysStore.getState().keys, nextKeys)) {
    useUnsentDraftKeysStore.setState({ keys: nextKeys });
  }
});

export function useThreadHasUnsentDraft(threadRef: ScopedThreadRef | null): boolean {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useUnsentDraftKeysStore((state) => (key === null ? false : state.keys.has(key)));
}

export function useComposerDraftModelState(
  threadRef: ComposerThreadTarget,
): ComposerDraftModelState {
  return useComposerDraftStore(
    useShallow((state) => {
      const draft = getComposerDraftState(state, threadRef);
      return draft
        ? {
            activeProvider: draft.activeProvider,
            modelSelectionByProvider: draft.modelSelectionByProvider,
            modelSelectionExplicit: draft.modelSelectionExplicit === true,
          }
        : EMPTY_COMPOSER_DRAFT_MODEL_STATE;
    }),
  );
}

/** Threads a sent draft is launching into: from their shell's arrival until the server owns the send. */
export function usePromotingDraftThreadKeys(): ReadonlyArray<string> {
  return useComposerDraftStore(
    useShallow((state) =>
      Object.values(state.draftThreadsByThreadKey).flatMap((draft) =>
        draft.promotedTo ? [scopedThreadKey(draft.promotedTo)] : [],
      ),
    ),
  );
}

export function markPromotedDraftThreadByRef(threadRef: ScopedThreadRef): void {
  const draftStore = useComposerDraftStore.getState();
  for (const [draftId, draftThread] of Object.entries(draftStore.draftThreadsByThreadKey)) {
    if (
      draftThread.environmentId === threadRef.environmentId &&
      draftThread.threadId === threadRef.threadId
    ) {
      draftStore.markDraftThreadPromoting(DraftId.make(draftId), threadRef);
    }
  }
}

export function restoreFailedDraftThread(
  draftId: DraftId,
  draftThread: DraftThreadState,
  threadId: ThreadId,
): void {
  useComposerDraftStore.setState((state) => ({
    draftThreadsByThreadKey: {
      ...state.draftThreadsByThreadKey,
      [draftId]: {
        ...(state.draftThreadsByThreadKey[draftId] ?? draftThread),
        threadId,
        ...(threadId !== draftThread.threadId ? { createdAt: new Date().toISOString() } : {}),
        promotedTo: null,
      },
    },
  }));
}

// Server updates can beat the storage event that cleared or moved a first message in another tab.
export function syncComposerDraftPromotion(): void {
  if (composerDraftPersistence.isDurable()) {
    composerDraftPersistence.handleStorageEvent({ key: COMPOSER_DRAFT_STORAGE_KEY });
  }
}

export function finalizePromotedDraftThreadByRef(threadRef: ScopedThreadRef): void {
  syncComposerDraftPromotion();
  const draftStore = useComposerDraftStore.getState();
  let promoted = false;
  for (const [draftId, draftThread] of Object.entries(draftStore.draftThreadsByThreadKey)) {
    const promotedRef = draftThread.promotedTo;
    const matches = promotedRef
      ? promotedRef.environmentId === threadRef.environmentId &&
        promotedRef.threadId === threadRef.threadId
      : draftThread.environmentId === threadRef.environmentId &&
        draftThread.threadId === threadRef.threadId;
    if (matches) {
      const target = DraftId.make(draftId);
      draftStore.markDraftThreadPromoting(target, threadRef);
      draftStore.finalizePromotedDraftThread(target);
      promoted = true;
    }
  }
  clearBackgroundDraftSubmissionByRef(threadRef);
  // Publish the redirect with the move. A delayed delete can race the next draft's first save.
  if (promoted) composerDraftPersistence.flush();
}

type DraftPromotionShell = Pick<EnvironmentThreadShell, "latestRun" | "latestUserMessageAt">;

/** The server owns a draft's send once its message persisted or its run started or stopped. */
export function resolveDraftPromotionNavigationTarget(input: {
  serverThreadRef: ScopedThreadRef | null;
  serverThread: DraftPromotionShell | null | undefined;
  backgroundSubmissionPending: boolean;
}): ScopedThreadRef | null {
  if (input.backgroundSubmissionPending) {
    return null;
  }
  const latestRun = input.serverThread?.latestRun ?? null;
  const runStarted = latestRun?.startedAt != null;
  const startupStopped =
    latestRun?.status === "failed" ||
    latestRun?.status === "interrupted" ||
    latestRun?.status === "cancelled";
  const messagePersisted = input.serverThread?.latestUserMessageAt != null;
  return runStarted || startupStopped || messagePersisted ? input.serverThreadRef : null;
}

/**
 * Drives every draft through promotion as server shells arrive: a draft whose reserved thread
 * appears on the server becomes promoting, and once the server owns its send (and any hero
 * transition has played) it finalizes into that thread. The draft route follows the redirect
 * that finalization records, so no route has to watch for these milestones.
 */
export function subscribeDraftThreadPromotion(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadRefsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<DraftPromotionShell | null>;
}): () => void {
  // Only the promotion slices: prompt edits replace the store state on every keystroke.
  const promotionSlices = (state: ComposerDraftStoreState) => ({
    draftThreadsByThreadKey: state.draftThreadsByThreadKey,
    backgroundSubmissionThreadKeys: state.backgroundSubmissionThreadKeys,
  });
  const draftsAtom = Atom.make(promotionSlices(composerDraftStore.getState()));
  const unsubscribeDrafts = composerDraftStore.subscribe((state, previous) => {
    if (
      state.draftThreadsByThreadKey === previous.draftThreadsByThreadKey &&
      state.backgroundSubmissionThreadKeys === previous.backgroundSubmissionThreadKeys
    ) {
      return;
    }
    input.registry.set(draftsAtom, promotionSlices(state));
  });
  const threadKeysAtom = Atom.map(input.threadRefsAtom, lazyScopedThreadKeySet);
  const milestonesAtom = Atom.make((get) => {
    const state = get(draftsAtom);
    const threadKeys = get(threadKeysAtom);
    const arrived: Array<readonly [DraftId, ScopedThreadRef]> = [];
    const owned: Array<readonly [DraftId, ScopedThreadRef]> = [];
    for (const [draftId, draftThread] of Object.entries(state.draftThreadsByThreadKey)) {
      const ref =
        draftThread.promotedTo ?? scopeThreadRef(draftThread.environmentId, draftThread.threadId);
      const threadKey = scopedThreadKey(ref);
      if (!threadKeys.has(threadKey)) continue;
      if (!draftThread.promotedTo) {
        arrived.push([DraftId.make(draftId), ref]);
        continue;
      }
      const target = resolveDraftPromotionNavigationTarget({
        serverThreadRef: ref,
        serverThread: get(input.threadShellAtom(ref)),
        backgroundSubmissionPending: state.backgroundSubmissionThreadKeys[threadKey] === true,
      });
      if (target) owned.push([DraftId.make(draftId), target]);
    }
    return { arrived, owned };
  });
  let disposed = false;
  const finalizing = new Set<DraftId>();
  const unsubscribeMilestones = input.registry.subscribe(
    milestonesAtom,
    ({ arrived, owned }) => {
      const store = composerDraftStore.getState();
      for (const [draftId, ref] of arrived) {
        store.markDraftThreadPromoting(draftId, ref);
      }
      for (const [draftId, ref] of owned) {
        if (finalizing.has(draftId)) continue;
        finalizing.add(draftId);
        void waitForDraftHeroTransition().then(() => {
          finalizing.delete(draftId);
          if (disposed) return;
          const current = composerDraftStore.getState().draftThreadsByThreadKey[draftId];
          if (!current || !scopedThreadRefsEqual(current.promotedTo, ref)) return;
          finalizePromotedDraftThreadByRef(ref);
        });
      }
    },
    { immediate: true },
  );
  return () => {
    disposed = true;
    unsubscribeMilestones();
    unsubscribeDrafts();
  };
}
