import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Equal from "effect/Equal";
import {
  isTransportConnectionErrorMessage,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandOptions,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type CommandId,
  type EnvironmentId,
  type MessageId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { hasProperty, isTagged } from "effect/Predicate";
import { getMessages, type M, mSource, msg } from "gt-react";
import { useEffect } from "react";
import { create } from "zustand";
import { createJSONStorage, persist, type PersistStorage } from "zustand/middleware";

import {
  composerDraftHasUserContent,
  composerFileNeedsReattach,
  DraftId,
  finalizePromotedDraftThreadByRef,
  flushComposerDraftPersistence,
  resolveLiveComposerDraftTarget,
  restoreFailedDraftThread,
  syncComposerDraftPromotion,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { onEnvironmentDataCleared } from "../../connection/environmentCleanup";
import { readAttachmentUpload, releaseDraftAttachments } from "../../lib/attachmentUploadQueue";
import { resolveStorage } from "../../lib/storage";
import { newThreadId } from "../../lib/utils";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerSendSnapshot } from "./composerSendSnapshot";
import { restoreComposerDraft } from "./restoreComposerDraft";
import { UNSETTLE_FIRST } from "./settledComposer.logic";

const CHECK_TIMEOUT_MS = 15_000;

/** A send exactly as it went out. The server answers a repeat of its ids with the first result. */
export interface MessageTurn {
  readonly environmentId: EnvironmentId;
  readonly input: StartThreadTurnInput & { readonly commandId: CommandId };
}

export type HeldMessageFailureKind =
  | "connection-lost"
  | "app-interrupted"
  | "interrupted-before-send"
  | "unanswered"
  | "refused";

export interface DroppedHeldAttachment {
  readonly id: string;
  readonly name: string;
}

export interface HeldAttachmentEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "file";
  readonly missingBytes: boolean;
}

export interface HeldAttachmentTruth {
  readonly attachments: ReadonlyArray<HeldAttachmentEntry>;
  readonly missingImageCount: number;
  readonly missingFileCount: number;
}

/** A sent message with no confirmed delivery, or one refused while a newer draft had the composer. */
export interface HeldMessage {
  readonly messageId: MessageId;
  readonly threadRef: ScopedThreadRef;
  readonly draftTarget: ComposerThreadTarget;
  readonly snapshot: ComposerSendSnapshot;
  /** Null once refused: the server repeats a refusal, so the message needs new ids. */
  readonly turn: MessageTurn | null;
  readonly status: "unknown" | "checking" | "unanswered" | "missing" | "sending" | "refused";
  /** Why delivery is open or failed, so recovery copy distinguishes crashes, drops and refusals. */
  readonly failureKind?: HeldMessageFailureKind;
  /** Why a repeat was refused. The thread's own error explains a first refusal. */
  readonly reason?: string;
  /** The composer has the message again, so only its delivery is still open. */
  readonly inDraft: boolean;
  /** False when a live connection left the send unanswered. */
  readonly connectionLost: boolean;
  /** Images whose bytes could not be kept across a reload. */
  readonly missingImages?: ReadonlyArray<DroppedHeldAttachment>;
  /** True when inline data-URL image bytes were stripped from `turn` on persist. */
  readonly inlineAttachmentsDropped?: true;
  /** In-memory only: set while `useComposerSend` owns this live send attempt. */
  readonly activeSend?: true;
  /** What the send would have done on success. A reload drops it. */
  readonly onArrived?: () => void;
}

/** A first message has no thread to look in until it arrives, and its draft can vanish unsent. */
export const isFirstMessage = ({ draftTarget, turn }: Pick<HeldMessage, "draftTarget" | "turn">) =>
  typeof draftTarget === "string" || turn?.input.bootstrap?.createThread !== undefined;

function withoutSocketResend(turn: MessageTurn): MessageTurn {
  return turn.input.resendAfterSocketLoss === false
    ? turn
    : {
        ...turn,
        input: { ...turn.input, resendAfterSocketLoss: false },
      };
}

function sanitizePersistedFile(
  file: ComposerFileAttachment,
  environmentId: EnvironmentId,
): ComposerFileAttachment {
  const upload = readAttachmentUpload(file.id);
  const { uploadedAttachmentId, uploadEnvironmentId, ...base } = file;
  if (upload?.status === "ready" && upload.environmentId === environmentId) {
    return {
      ...base,
      file: null,
      uploadedAttachmentId: upload.attachmentId,
      uploadEnvironmentId: upload.environmentId,
    };
  }
  if (uploadedAttachmentId !== undefined && uploadEnvironmentId === environmentId) {
    return {
      ...base,
      file: null,
      uploadedAttachmentId,
      uploadEnvironmentId,
    };
  }
  return { ...base, file: null };
}

function sanitizePersistedTurn(turn: MessageTurn | null): {
  readonly turn: MessageTurn | null;
  readonly inlineAttachmentsDropped: boolean;
} {
  if (turn === null) return { turn: null, inlineAttachmentsDropped: false };
  const attachments = turn.input.message.attachments;
  const hasInlineDataUrl = attachments.some((attachment) => "dataUrl" in attachment);
  if (!hasInlineDataUrl) return { turn, inlineAttachmentsDropped: false };
  return {
    turn: {
      ...turn,
      input: {
        ...turn.input,
        message: {
          ...turn.input.message,
          attachments: attachments.filter((attachment) => !("dataUrl" in attachment)),
        },
      },
    },
    inlineAttachmentsDropped: true,
  };
}

function collectDroppedImages(message: HeldMessage): DroppedHeldAttachment[] {
  const { images } = message.snapshot;
  if (!images.length && !message.missingImages?.length) return [];
  const seen = new Set<string>();
  const dropped: DroppedHeldAttachment[] = [];
  for (const group of [message.missingImages, images]) {
    if (!group) continue;
    for (const { id, name } of group) {
      if (seen.has(id)) continue;
      seen.add(id);
      dropped.push({ id, name });
    }
  }
  return dropped;
}

function recoveredDelivery(message: Partial<HeldMessage>) {
  const { turn, inlineAttachmentsDropped } = sanitizePersistedTurn(message.turn ?? null);
  let status = message.status ?? "unknown";
  let { failureKind } = message;
  const interrupted = status === "sending";
  if (interrupted) {
    status = turn === null ? "refused" : "unknown";
    failureKind = turn === null ? "interrupted-before-send" : "app-interrupted";
  } else if (status === "checking") {
    status = "unknown";
  }
  return {
    turn,
    status,
    ...(failureKind !== undefined ? { failureKind } : {}),
    connectionLost: !interrupted && Boolean(message.connectionLost),
    ...(message.inlineAttachmentsDropped || inlineAttachmentsDropped
      ? { inlineAttachmentsDropped: true as const }
      : {}),
  };
}

/** What a reload can bring back: upload-backed files survive in their environment, raw bytes do not. */
function persistedMessage(message: HeldMessage): HeldMessage {
  const {
    activeSend: _activeSend,
    onArrived: _onArrived,
    missingImages: _missingImages,
    inlineAttachmentsDropped: _inlineAttachmentsDropped,
    snapshot,
    ...rest
  } = message;
  const files = snapshot.files.map((file) =>
    sanitizePersistedFile(file, message.threadRef.environmentId),
  );
  const missingImages = collectDroppedImages(message);
  return {
    ...rest,
    ...recoveredDelivery(message),
    ...(missingImages.length > 0 ? { missingImages } : {}),
    snapshot: {
      ...snapshot,
      images: [],
      files,
      attachments: files,
    },
  };
}

function hydrateHeldMessage(raw: unknown): HeldMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Partial<HeldMessage>;
  if (
    typeof candidate.messageId !== "string" ||
    typeof candidate.threadRef !== "object" ||
    candidate.threadRef === null ||
    typeof candidate.threadRef.environmentId !== "string" ||
    typeof candidate.threadRef.threadId !== "string" ||
    typeof candidate.snapshot !== "object" ||
    candidate.snapshot === null
  ) {
    return null;
  }
  const files = Array.isArray(candidate.snapshot.files)
    ? candidate.snapshot.files.map((file) =>
        sanitizePersistedFile(file, candidate.threadRef!.environmentId),
      )
    : [];
  let missingImages = candidate.missingImages ?? [];
  if (!missingImages.length && Array.isArray(candidate.snapshot.attachments)) {
    const fileIds = new Set(files.map((file) => file.id));
    const legacyMissingImages: DroppedHeldAttachment[] = [];
    for (const entry of candidate.snapshot.attachments) {
      if (entry && typeof entry.id === "string" && !fileIds.has(entry.id)) {
        legacyMissingImages.push({
          id: entry.id,
          name: typeof entry.name === "string" ? entry.name : "image",
        });
      }
    }
    missingImages = legacyMissingImages;
  }
  return {
    messageId: candidate.messageId,
    threadRef: candidate.threadRef,
    draftTarget: candidate.draftTarget ?? candidate.threadRef,
    ...recoveredDelivery(candidate),
    ...(typeof candidate.reason === "string" ? { reason: candidate.reason } : {}),
    inDraft: Boolean(candidate.inDraft),
    ...(missingImages.length > 0 ? { missingImages } : {}),
    snapshot: {
      ...candidate.snapshot,
      images: [],
      files,
      attachments: files,
    },
  };
}

/** Describes every attachment on a held message and whether its bytes still exist locally or on the host. */
export function heldMessageAttachmentTruth(message: HeldMessage): HeldAttachmentTruth {
  const attachments: HeldAttachmentEntry[] = [];
  const seen = new Set<string>();
  let missingImageCount = 0;
  let missingFileCount = 0;

  for (const image of message.snapshot.images) {
    seen.add(image.id);
    attachments.push({ id: image.id, name: image.name, kind: "image", missingBytes: false });
  }
  for (const image of message.missingImages ?? []) {
    if (seen.has(image.id)) continue;
    seen.add(image.id);
    missingImageCount += 1;
    attachments.push({ id: image.id, name: image.name, kind: "image", missingBytes: true });
  }
  for (const file of message.snapshot.files) {
    seen.add(file.id);
    const missingBytes = composerFileNeedsReattach(file);
    if (missingBytes) missingFileCount += 1;
    attachments.push({ id: file.id, name: file.name, kind: "file", missingBytes });
  }
  // Legacy records before `missingImages` may still list dropped images only in `snapshot.attachments`.
  for (const entry of message.snapshot.attachments) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    missingImageCount += 1;
    attachments.push({ id: entry.id, name: entry.name, kind: "image", missingBytes: true });
  }

  return { attachments, missingImageCount, missingFileCount };
}

type DeliveryState = { readonly held: ReadonlyArray<HeldMessage> };

function heldMessageStorage(): PersistStorage<DeliveryState> | undefined {
  const storage = createJSONStorage<DeliveryState>(() =>
    resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
  );
  if (!storage) return undefined;
  return {
    getItem: (name: string) => {
      try {
        return storage.getItem(name);
      } catch (error) {
        console.warn("Could not read saved undelivered messages.", error);
        return null;
      }
    },
    removeItem: (name) => storage.removeItem(name),
    setItem: (name, value) => {
      try {
        storage.setItem(name, value);
      } catch (error) {
        // Throwing here would strand the failed send that is being recorded.
        console.warn("Could not save an undelivered message for the next reload.", error);
      }
    },
  };
}

export const useMessageDeliveryStore = create<DeliveryState>()(
  persist((): DeliveryState => ({ held: [] }), {
    name: "t3code:held-messages:v1",
    version: 1,
    storage: heldMessageStorage(),
    partialize: ({ held }) => ({ held: held.map(persistedMessage) }),
    merge: (persisted, current) => {
      const candidate = persisted as { readonly held?: unknown } | null | undefined;
      if (!candidate || !Array.isArray(candidate.held)) return current;
      const hydrated = candidate.held
        .map(hydrateHeldMessage)
        .filter((entry): entry is HeldMessage => entry !== null);
      return { ...current, held: hydrated };
    },
  }),
);

const { getState, setState } = useMessageDeliveryStore;

const findHeld = (messageId: MessageId) =>
  getState().held.find((message) => message.messageId === messageId);

const sameThread = (left: ScopedThreadRef, right: ScopedThreadRef) =>
  scopedThreadKey(left) === scopedThreadKey(right);

function updateHeld(
  messageId: MessageId,
  patch: Partial<
    Pick<
      HeldMessage,
      | "status"
      | "failureKind"
      | "reason"
      | "inDraft"
      | "turn"
      | "connectionLost"
      | "activeSend"
      | "onArrived"
      | "threadRef"
      | "snapshot"
    >
  >,
): void {
  setState(({ held }) => ({
    held: held.map((message) =>
      message.messageId === messageId ? { ...message, ...patch } : message,
    ),
  }));
}

function upsertHeld(next: HeldMessage): void {
  setState(({ held }) => {
    const exists = held.some((message) => message.messageId === next.messageId);
    return {
      held: exists
        ? held.map((message) => (message.messageId === next.messageId ? next : message))
        : [...held, next],
    };
  });
}

export function dismissMessage(messageId: MessageId): void {
  setState(({ held }) => ({ held: held.filter((message) => message.messageId !== messageId) }));
}

/** Call once a new send succeeds: that send now speaks for every draft copy it replaced. */
export function forgetDraftCopies(threadRef: ScopedThreadRef): void {
  for (const { inDraft, messageId, threadRef: owner } of getState().held) {
    if (inDraft && sameThread(owner, threadRef)) dismissMessage(messageId);
  }
}

/**
 * Records a send durably before the composer clears, so an abrupt close during preparation
 * or transport never loses the message or its command identity.
 */
export function beginPendingSend(input: {
  readonly messageId: MessageId;
  readonly threadRef: ScopedThreadRef;
  readonly draftTarget: ComposerThreadTarget;
  readonly snapshot: ComposerSendSnapshot;
  readonly turn: MessageTurn | null;
}): void {
  const existing = findHeld(input.messageId);
  upsertHeld({
    messageId: input.messageId,
    threadRef: input.threadRef,
    draftTarget: input.draftTarget,
    snapshot: input.snapshot,
    turn: input.turn ?? existing?.turn ?? null,
    status: "sending",
    inDraft: false,
    connectionLost: false,
    activeSend: true,
    ...(existing?.missingImages ? { missingImages: existing.missingImages } : {}),
    ...(existing?.inlineAttachmentsDropped ? { inlineAttachmentsDropped: true } : {}),
  });
}

/** Upgrades a pending send right before wire dispatch so a crash mid-flight preserves its ids. */
export function markPendingSendDispatched(
  messageId: MessageId,
  dispatched: { readonly turn: MessageTurn; readonly onArrived: () => void },
): void {
  updateHeld(messageId, {
    turn: dispatched.turn,
    onArrived: dispatched.onArrived,
    status: "sending",
    activeSend: true,
  });
  // Another tab can see the new thread and promote its composer before our debounce fires.
  const pending = findHeld(messageId);
  if (pending && isFirstMessage(pending)) flushComposerDraftPersistence();
}

/** Clears the live in-flight record once the server acknowledges the send. */
export function completePendingSend(messageId: MessageId): void {
  const entry = findHeld(messageId);
  dismissMessage(messageId);
  if (entry !== undefined) forgetDraftCopies(entry.threadRef);
}

/**
 * Keeps a failed send's message reachable without touching a draft typed since. Returns the images
 * it put back in the composer, or null when the message is only held beside it.
 */
export function keepFailedMessage({
  openSend,
  wasDispatched,
  reason,
  ...message
}: Pick<HeldMessage, "messageId" | "threadRef" | "draftTarget" | "snapshot" | "connectionLost"> & {
  readonly wasDispatched: boolean;
  /** The request that may have arrived, or null when the message certainly did not go out. */
  readonly openSend: { readonly turn: MessageTurn; readonly onArrived: () => void } | null;
  readonly reason?: string;
}): ComposerImageAttachment[] | null {
  const { draftTarget, snapshot } = message;
  const composerTaken = composerDraftHasUserContent(
    useComposerDraftStore.getState().getComposerDraft(draftTarget),
  );
  const existing = findHeld(message.messageId);
  const existingOpenTurn = existing?.turn ?? null;
  // The sidebar lists no empty draft, so a first message must return to its own to stay findable.
  const inDraft =
    !composerTaken &&
    (openSend === null ||
      isFirstMessage({ draftTarget, turn: openSend.turn }) ||
      (existingOpenTurn !== null && isFirstMessage({ draftTarget, turn: existingOpenTurn })));
  const restoredImages = inDraft ? restoreComposerDraft(draftTarget, snapshot) : null;
  if (!wasDispatched && openSend === null && existing !== undefined && existing.turn !== null) {
    // An untouched copy that failed before dispatch: the original's delivery is still open.
    const { activeSend: _activeSend, ...prior } = existing;
    upsertHeld({
      ...prior,
      threadRef: message.threadRef,
      snapshot,
      status: "unknown",
      inDraft,
      connectionLost: message.connectionLost,
      failureKind:
        existing.failureKind ?? (message.connectionLost ? "connection-lost" : "unanswered"),
    });
  } else if (openSend !== null || composerTaken) {
    const held: HeldMessage = {
      ...message,
      inDraft,
      ...(openSend
        ? {
            turn: openSend.turn,
            onArrived: openSend.onArrived,
            status: "unknown",
            failureKind: message.connectionLost ? "connection-lost" : "unanswered",
          }
        : {
            turn: null,
            status: "refused",
            failureKind: "refused",
            ...(reason ? { reason } : {}),
          }),
    };
    upsertHeld(held);
  } else if (existing?.activeSend) {
    // Fresh send refused or failed before dispatch and returned directly to the empty composer.
    dismissMessage(message.messageId);
  }
  return restoredImages;
}

const UNANSWERED_ERRORS = [
  "ConnectionTransientError",
  "EnvironmentNotRegisteredError",
  "EnvironmentRpcUnavailableError",
  "RpcClientError",
  "SocketError",
  "TimeoutException",
];

/** Whether a failed send can still have reached the server, rather than been refused by it. */
export function mayHaveArrived(failure: AtomCommandResult<unknown, unknown>): boolean {
  if (failure._tag !== "Failure") return false;
  if (isAtomCommandInterrupted(failure)) return true;
  const error = squashAtomCommandFailure(failure);
  // A typed reply can quote a transport error of its own, so only an untyped one is read.
  return hasProperty(error, "_tag")
    ? UNANSWERED_ERRORS.some((tag) => isTagged(error, tag))
    : isTransportConnectionErrorMessage(error instanceof Error ? error.message : null);
}

function isAuthorizationFailure(failure: AtomCommandResult<unknown, unknown>): boolean {
  if (failure._tag !== "Failure") return false;
  return isTagged(squashAtomCommandFailure(failure), "EnvironmentAuthorizationError");
}

interface ThreadMessages {
  readonly messages: ReadonlyArray<{ readonly id: MessageId }>;
  readonly visibleTurnItems: ReadonlyArray<{
    readonly item: { readonly type: string; readonly messageId?: MessageId | null };
  }>;
  readonly turnItems?: ReadonlyArray<{
    readonly type: string;
    readonly messageId?: MessageId | null;
  }>;
  readonly runs?: ReadonlyArray<{ readonly userMessageId?: MessageId | null }>;
}

/** Queued messages are in `messages`; long bounded windows still keep every accepted `run.userMessageId`. */
function threadHasMessage(thread: ThreadMessages | null, messageId: MessageId): boolean {
  if (thread === null) return false;
  for (const message of thread.messages) if (message.id === messageId) return true;
  for (const { item } of thread.visibleTurnItems) {
    if (item.type === "user_message" && item.messageId === messageId) return true;
  }
  for (const item of thread.turnItems ?? []) {
    if (item.type === "user_message" && item.messageId === messageId) return true;
  }
  for (const run of thread.runs ?? []) if (run.userMessageId === messageId) return true;
  return false;
}

type ReadRequest<Input, Output> = (
  value: { readonly environmentId: EnvironmentId; readonly input: Input },
  call?: Pick<AtomCommandOptions, "signal">,
) => Promise<AtomCommandResult<Output, unknown>>;

export interface DeliveryRequests {
  readonly readTitles: ReadRequest<
    { readonly threadIds: ReadonlyArray<ThreadId> },
    Readonly<Record<ThreadId, string>>
  >;
  readonly readThread: ReadRequest<{ readonly threadId: ThreadId }, ThreadMessages>;
  readonly startTurn: (turn: MessageTurn) => Promise<AtomCommandResult<unknown, unknown>>;
  /** Why the thread takes no new turn now; null when it does. */
  readonly refusal: (threadRef: ScopedThreadRef) => string | null;
}

/** Asks the server itself, since this client's copy can be stale. Null when it gives no answer. */
async function serverHasMessage(
  message: HeldMessage,
  { readTitles, readThread }: DeliveryRequests,
): Promise<boolean | null> {
  const { environmentId, threadId } = message.threadRef;
  const call = { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) };
  // Reading a thread that was never created fails like any other error, so look for it first.
  if (isFirstMessage(message)) {
    const titles = await readTitles({ environmentId, input: { threadIds: [threadId] } }, call);
    if (titles._tag === "Failure") return null;
    if (titles.value[threadId] === undefined) return false;
  }
  const thread = await readThread({ environmentId, input: { threadId } }, call);
  return thread._tag === "Failure" ? null : threadHasMessage(thread.value, message.messageId);
}

function sameIds<K extends "id" | "contextId">(
  left: ReadonlyArray<Record<K, string>>,
  right: ReadonlyArray<Record<K, string>>,
  key: K,
): boolean {
  return (
    left.length === right.length && left.every((item, index) => item[key] === right[index]?.[key])
  );
}

function sameContent(
  { snapshot, missingImages }: HeldMessage,
  other: ComposerThreadDraftState | ComposerSendSnapshot,
): boolean {
  const text = "draftText" in other ? other.draftText : other.prompt;
  return (
    snapshot.draftText.trim() === text.trim() &&
    snapshot.replyTo?.contextId === other.replyTo?.contextId &&
    Equal.equals(snapshot.knowledge, other.knowledge) &&
    Equal.equals(snapshot.tickets, other.tickets) &&
    sameIds(snapshot.terminalContexts, other.terminalContexts, "id") &&
    sameIds(snapshot.previewAnnotations, other.previewAnnotations, "id") &&
    snapshot.previewAnnotations.every(
      ({ comment }, index) => comment === other.previewAnnotations[index]?.comment,
    ) &&
    sameIds(snapshot.reviewComments, other.reviewComments, "id") &&
    sameIds(snapshot.threadContexts, other.threadContexts, "contextId") &&
    sameIds(snapshot.environmentContexts, other.environmentContexts, "contextId") &&
    sameIds(
      [...snapshot.images, ...(missingImages ?? []), ...snapshot.files],
      [...other.images, ...other.files],
      "id",
    )
  );
}

/** A reload during an upload brings the whole draft back, so the held copy would repeat it. */
function wasRestoredToDraft(
  message: HeldMessage,
  drafts: ReturnType<typeof useComposerDraftStore.getState>,
): boolean {
  if (message.failureKind !== "interrupted-before-send" || message.inDraft) return false;
  const draft = drafts.getComposerDraft(message.draftTarget);
  return draft !== null && composerDraftHasUserContent(draft) && sameContent(message, draft);
}

/** Clears a stuck `promotedTo` marker on a first-message draft once the server proves it was not created. */
function releaseStuckDraftPromotion(message: HeldMessage): void {
  if (!isFirstMessage(message) || typeof message.draftTarget !== "string") return;
  const draftId = DraftId.make(message.draftTarget);
  const session = useComposerDraftStore.getState().getDraftSession(draftId);
  if (session?.promotedTo && sameThread(session.promotedTo, message.threadRef)) {
    restoreFailedDraftThread(draftId, session, session.threadId);
  }
}

/** The send an untouched copy stands for. Repeating its ids cannot deliver the message twice. */
export function originalTurn(
  threadRef: ScopedThreadRef,
  snapshot: ComposerSendSnapshot,
): MessageTurn | null {
  const copy = getState().held.find(
    (message) =>
      !message.activeSend &&
      message.status !== "refused" &&
      message.turn !== null &&
      !message.inlineAttachmentsDropped &&
      message.inDraft &&
      sameThread(message.threadRef, threadRef) &&
      sameContent(message, snapshot),
  );
  return copy?.turn ?? null;
}

/** Finishes the send of a message the server has. A copy edited since is the user's next message. */
export function confirmDelivery(messageId: MessageId): void {
  const message = findHeld(messageId);
  if (message === undefined) return;
  if (isFirstMessage(message)) syncComposerDraftPromotion();
  dismissMessage(messageId);
  const { draftTarget, inDraft, onArrived, snapshot, threadRef } = message;
  const releasable = [...snapshot.images, ...snapshot.files];
  const store = useComposerDraftStore.getState();
  let keepAttachmentsInDraft = false;
  if (inDraft) {
    // A reload forgets where another tab moved the draft, but the message still knows its thread.
    const target = resolveLiveComposerDraftTarget(draftTarget) ?? threadRef;
    const draft = store.getComposerDraft(target);
    if (draft !== null && sameContent(message, draft)) {
      store.clearComposerContent(target);
      if (isFirstMessage(message)) flushComposerDraftPersistence();
    } else if (draft !== null) {
      const draftIds = new Set([...draft.images, ...draft.files].map((item) => item.id));
      keepAttachmentsInDraft = releasable.some((item) => draftIds.has(item.id));
    }
  }
  if (!keepAttachmentsInDraft) {
    releaseDraftAttachments(releasable);
  }
  if (isFirstMessage(message) && typeof draftTarget === "string") {
    const draftId = DraftId.make(draftTarget);
    const session = useComposerDraftStore.getState().getDraftSession(draftId);
    if (
      session !== null &&
      session.environmentId === threadRef.environmentId &&
      session.threadId === threadRef.threadId
    ) {
      const remainingDraft = useComposerDraftStore.getState().getComposerDraft(draftId);
      if (composerDraftHasUserContent(remainingDraft)) {
        // Keep the user's newer unsent draft safe under a fresh thread id so it never collides.
        restoreFailedDraftThread(draftId, session, newThreadId());
      } else {
        finalizePromotedDraftThreadByRef(threadRef);
      }
    }
  }
  onArrived?.();
}

function idleMessage(messageId: MessageId) {
  const current = findHeld(messageId);
  return current?.activeSend || current?.status === "checking" || current?.status === "sending"
    ? undefined
    : current;
}

function refuseDroppedImages(messageId: MessageId, m: M): void {
  updateHeld(messageId, {
    status: "refused",
    turn: null,
    failureKind: "refused",
    reason: m(msg("Images were not kept across restart. Add to draft and attach them again.")),
  });
}

export async function checkDelivery(
  message: HeldMessage,
  requests: DeliveryRequests,
): Promise<void> {
  const current = idleMessage(message.messageId);
  if (current === undefined) return;
  const { messageId } = current;
  updateHeld(messageId, { status: "checking" });
  const arrived = await serverHasMessage(current, requests);
  const m = await getMessages();
  // The thread itself can show the message while the check runs.
  const latest = findHeld(messageId);
  if (latest === undefined) return;
  if (arrived) {
    confirmDelivery(messageId);
    toastManager.add({ type: "success", title: m(msg("Message delivered")) });
    return;
  }
  if (arrived === null) {
    updateHeld(messageId, { status: "unanswered" });
    return;
  }
  releaseStuckDraftPromotion(latest);
  if (latest.inlineAttachmentsDropped) return refuseDroppedImages(messageId, m);
  const target = resolveLiveComposerDraftTarget(latest.draftTarget);
  const stillInDraft =
    latest.inDraft &&
    target !== null &&
    composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(target));
  updateHeld(messageId, { status: "missing", inDraft: stillInDraft });
  if (stillInDraft) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg("Message not found")),
        description: m(msg("It is still in your draft, ready to send.")),
      }),
    );
  }
}

export async function sendAgain(message: HeldMessage, requests: DeliveryRequests): Promise<void> {
  const current = idleMessage(message.messageId);
  if (!current?.turn) return;
  const { messageId, turn } = current;
  if (current.inlineAttachmentsDropped) return refuseDroppedImages(messageId, await getMessages());
  if (requests.refusal(current.threadRef) !== null) {
    const title = (await getMessages())(UNSETTLE_FIRST);
    toastManager.add(stackedThreadToast({ type: "warning", title }));
    return;
  }
  updateHeld(messageId, { status: "sending" });
  const result = await requests.startTurn(withoutSocketResend(turn));
  if (result._tag === "Success") return confirmDelivery(messageId);
  const m = await getMessages();
  const latest = findHeld(messageId);
  if (latest === undefined) return;
  if (mayHaveArrived(result)) {
    updateHeld(messageId, {
      status: "unknown",
      failureKind: latest.connectionLost ? "connection-lost" : "unanswered",
    });
    return;
  }
  if (isAuthorizationFailure(result)) {
    updateHeld(messageId, {
      status: "missing",
      reason:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
        m(msg("This connection cannot send messages.")),
    });
    return;
  }
  // Expired uploads refuse a repeat even when the first send arrived, so the thread decides.
  const arrived = await serverHasMessage(latest, requests);
  if (findHeld(messageId) === undefined) return;
  if (arrived) return confirmDelivery(messageId);
  if (arrived === null) {
    updateHeld(messageId, { status: "unanswered" });
    return;
  }
  releaseStuckDraftPromotion(latest);
  updateHeld(messageId, {
    status: "refused",
    turn: null,
    failureKind: "refused",
    reason:
      thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("Failed to send message.")),
  });
}

/** Puts the message back in the composer, after anything typed since. False when it does not fit. */
export function returnToDraft(message: HeldMessage, m: M = mSource): boolean {
  const current = findHeld(message.messageId) ?? message;
  releaseStuckDraftPromotion(current);
  const { draftTarget, messageId, snapshot, status } = current;
  const target = resolveLiveComposerDraftTarget(draftTarget);
  if (target === null) return false;
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  if (current.inDraft && draft !== null && sameContent(current, draft)) {
    if (status === "refused") dismissMessage(messageId);
    return true;
  }
  const returning = snapshot.images.length + snapshot.files.length;
  if (
    (draft?.images.length ?? 0) + (draft?.files.length ?? 0) + returning >
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS
  ) {
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("Message not added")),
        description: m(msg("Make room for its attachments in the composer first.")),
      }),
    );
    return false;
  }
  restoreComposerDraft(target, snapshot);
  const { missingImageCount, missingFileCount } = heldMessageAttachmentTruth(current);
  if (missingImageCount > 0 && missingFileCount > 0) {
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("Attachments need to be reattached")),
        description: m(msg("Attach unavailable images and files again before you send.")),
      }),
    );
  } else if (missingImageCount > 0) {
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("Images not restored")),
        description: m(msg("Attach them again before you send.")),
      }),
    );
  } else if (missingFileCount > 0) {
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("Files need to be reattached")),
        description: m(msg("Attach unavailable files again before you send.")),
      }),
    );
  }
  if (status === "refused") dismissMessage(messageId);
  else updateHeld(messageId, { inDraft: true });
  return true;
}

/** Clears held records for a deleted thread. */
export function clearThreadDeliveries(threadRef: ScopedThreadRef): void {
  const removed = getState().held.filter((message) => sameThread(message.threadRef, threadRef));
  if (removed.length === 0) return;
  setState(({ held }) => ({
    held: held.filter((message) => !sameThread(message.threadRef, threadRef)),
  }));
  for (const message of removed) {
    if (message.status === "refused" || message.status === "missing") {
      releaseDraftAttachments([...message.snapshot.images, ...message.snapshot.files]);
    }
  }
}

/**
 * Updates held records when a draft is intentionally discarded: a discarded draft session drops
 * its entries; a cleared server-thread composer drops confirmed-unsent copies and marks open
 * uncertain entries as no longer in the draft.
 */
export function clearDraftDeliveries(target: ComposerThreadTarget): void {
  if (typeof target === "string") {
    setState(({ held }) => ({
      held: held.filter((message) => message.draftTarget !== target),
    }));
    return;
  }
  setState(({ held }) => ({
    held: held.flatMap((message) => {
      if (!sameThread(message.threadRef, target) || !message.inDraft) return [message];
      if (message.status === "missing" || message.status === "refused") return [];
      return [{ ...message, inDraft: false }];
    }),
  }));
}

/** Clears held records belonging to a removed environment. */
export function clearEnvironmentDeliveries(environmentId: EnvironmentId): void {
  setState(({ held }) => ({
    held: held.filter((message) => message.threadRef.environmentId !== environmentId),
  }));
}
onEnvironmentDataCleared(clearEnvironmentDeliveries);

export interface ThreadDeliveriesOptions {
  /** Show held entries even before a projection loads when the host is offline. */
  readonly offline?: boolean;
  /** Show held entries when loading the thread projection failed. */
  readonly loadFailed?: boolean;
}

const EMPTY_DELIVERIES = { arrived: [], open: [] } as const;

/** A thread's held messages: those its projection already shows, and those still to resolve. */
export function threadDeliveries(
  held: ReadonlyArray<HeldMessage>,
  threadRef: ScopedThreadRef | null,
  projection: ThreadMessages | null,
  options?: ThreadDeliveriesOptions,
): { readonly arrived: ReadonlyArray<HeldMessage>; readonly open: ReadonlyArray<HeldMessage> } {
  if (threadRef === null || held.length === 0) return EMPTY_DELIVERIES;
  const key = scopedThreadKey(threadRef);
  const ofThread = held.filter(
    (message) => !message.activeSend && scopedThreadKey(message.threadRef) === key,
  );
  if (ofThread.length === 0) return EMPTY_DELIVERIES;
  const arrived: HeldMessage[] = [];
  const open: HeldMessage[] = [];
  // Direct comparisons cost less for a few ids. Scan the projection once for a backlog.
  let missing: Set<MessageId> | undefined;
  if (projection && ofThread.length > 4) {
    missing = new Set(ofThread.map((message) => message.messageId));
    for (const message of projection.messages) missing.delete(message.id);
    for (const { item } of projection.visibleTurnItems) {
      if (item.type === "user_message" && item.messageId != null) missing.delete(item.messageId);
    }
    for (const item of projection.turnItems ?? []) {
      if (item.type === "user_message" && item.messageId != null) missing.delete(item.messageId);
    }
    for (const run of projection.runs ?? []) {
      if (missing.size === 0) break;
      if (run.userMessageId != null) missing.delete(run.userMessageId);
    }
  }
  const showWithoutProjection = options?.offline === true || options?.loadFailed === true;
  for (const message of ofThread) {
    if (
      missing ? !missing.has(message.messageId) : threadHasMessage(projection, message.messageId)
    ) {
      arrived.push(message);
    } else if (
      !(message.inDraft && message.status === "missing") &&
      // Until a connected saved thread loads, an open send may already be there.
      (projection !== null ||
        isFirstMessage(message) ||
        message.status === "refused" ||
        showWithoutProjection)
    ) {
      open.push(message);
    }
  }
  return { arrived, open };
}

/** The thread's messages whose delivery is still open. Confirms the others as they show up. */
export function useHeldMessages(
  threadRef: ScopedThreadRef | null,
  projection: ThreadStructure | null,
  options?: ThreadDeliveriesOptions,
): ReadonlyArray<HeldMessage> {
  const held = useMessageDeliveryStore((state) => state.held);
  const { arrived, open } = threadDeliveries(held, threadRef, projection, options);
  const restoredMessageId = useComposerDraftStore(
    (state) => open.find((message) => wasRestoredToDraft(message, state))?.messageId ?? null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a thread update confirms a delivery, and no handler sees it
  useEffect(() => {
    for (const { messageId } of arrived) confirmDelivery(messageId);
  }, [arrived]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a reload restores the draft, and no handler sees it
  useEffect(() => {
    if (restoredMessageId !== null) dismissMessage(restoredMessageId);
  }, [restoredMessageId]);
  return restoredMessageId === null
    ? open
    : open.filter((message) => message.messageId !== restoredMessageId);
}
