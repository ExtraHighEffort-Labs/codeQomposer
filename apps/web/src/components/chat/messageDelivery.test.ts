import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  EnvironmentAuthorizationError,
  EnvironmentId,
  MessageId,
  OrchestrationV2DispatchCommandError,
  ProjectId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type PreviewAnnotationPayload,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DraftId,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { readAttachmentUpload, useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import { previewAnnotationContextReference } from "../../lib/composerContextRecords";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { createMemoryStorage } from "../../lib/storage";
import { snapshotComposerSend } from "./composerSendSnapshot";
import {
  beginPendingSend,
  checkDelivery,
  clearDraftDeliveries,
  clearEnvironmentDeliveries,
  clearThreadDeliveries,
  completePendingSend,
  confirmDelivery,
  forgetDraftCopies,
  heldMessageAttachmentTruth,
  keepFailedMessage,
  markPendingSendDispatched,
  mayHaveArrived,
  originalTurn,
  returnToDraft,
  sendAgain,
  threadDeliveries,
  useMessageDeliveryStore,
  type DeliveryRequests,
  type HeldMessage,
  type MessageTurn,
} from "./messageDelivery";

const environmentId = EnvironmentId.make("environment-desk");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-gift-cards"));
const draftId = DraftId.make("draft-gift-cards");
const messageId = MessageId.make("message-original");
const text = "Use this artwork for the gift card.";
const artwork: ComposerFileAttachment = {
  type: "file",
  id: "file-artwork",
  name: "gift-card.svg",
  mimeType: "image/svg+xml",
  sizeBytes: 5,
  file: new File(["<svg>"], "gift-card.svg", { type: "image/svg+xml" }),
};
const snapshotOf = (
  prompt: string,
  files = [artwork],
  previewAnnotations: PreviewAnnotationPayload[] = [],
  tickets?: Parameters<typeof snapshotComposerSend>[0]["tickets"],
) =>
  snapshotComposerSend({
    prompt,
    tickets,
    images: [],
    files,
    terminalContexts: [],
    sendableTerminalContexts: [],
    previewAnnotations,
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
  });

const turn: MessageTurn = {
  environmentId,
  input: {
    commandId: CommandId.make("command-original"),
    threadId: threadRef.threadId,
    message: { messageId, role: "user", text, attachments: [] },
    runtimeMode: "full-access",
    interactionMode: "default",
  },
};
const firstTurn: MessageTurn = {
  environmentId,
  input: {
    ...turn.input,
    bootstrap: {
      createThread: {
        projectId: ProjectId.make("project-shop"),
        title: "Gift cards",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: "2026-12-17T10:25:00.000Z",
      },
    },
  },
};

const refusal = (message: string) =>
  new OrchestrationV2DispatchCommandError({
    commandId: turn.input.commandId,
    commandType: "message.dispatch",
    message,
  });
const failed = (error: unknown) => AsyncResult.failure<never, unknown>(Cause.fail(error));

/** A server whose thread has `messageIds`, or no thread at all. */
const server = (messageIds: ReadonlyArray<MessageId> | null) =>
  ({
    readTitles: vi.fn(async () =>
      AsyncResult.success(messageIds === null ? {} : { [threadRef.threadId]: "Gift cards" }),
    ),
    readThread: vi.fn(async () =>
      messageIds === null
        ? failed(new Error("Failed to load the thread."))
        : AsyncResult.success({
            messages: messageIds.map((id) => ({ id })),
            visibleTurnItems: [],
          }),
    ),
    startTurn: vi.fn(async () => AsyncResult.success(undefined)),
    refusal: () => null,
  }) satisfies DeliveryRequests;

const held = () => useMessageDeliveryStore.getState().held;
const composer = (target: ComposerThreadTarget = threadRef) =>
  useComposerDraftStore.getState().getComposerDraft(target);
const type = (prompt: string, target: ComposerThreadTarget = threadRef) =>
  useComposerDraftStore.getState().setPrompt(target, prompt);

function hold(overrides: Partial<Parameters<typeof keepFailedMessage>[0]> = {}): HeldMessage {
  keepFailedMessage({
    wasDispatched: overrides.openSend !== null,
    messageId,
    threadRef,
    draftTarget: threadRef,
    snapshot: snapshotOf(text),
    connectionLost: true,
    openSend: { turn, onArrived: () => {} },
    ...overrides,
  });
  return held().at(-1)!;
}

beforeEach(() => {
  useMessageDeliveryStore.setState({ held: [] });
  useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
});

describe("a failed send", () => {
  it.each([
    { error: { _tag: "RpcClientError" }, arrived: true },
    { error: { _tag: "EnvironmentRpcUnavailableError" }, arrived: true },
    { error: new Error("Socket is not connected"), arrived: true },
    { error: refusal("Socket is not connected"), arrived: false },
    { error: new Error("Attachment 'gift-card.svg' failed to upload."), arrived: false },
  ])("may have arrived ($arrived) after $error", ({ error, arrived }) => {
    expect(mayHaveArrived(failed(error))).toBe(arrived);
  });

  it("may have arrived when it was interrupted", () => {
    expect(mayHaveArrived(AsyncResult.failure(Cause.interrupt()))).toBe(true);
  });

  it.each([
    {
      label: "returns a refused message to an empty composer",
      openSend: null,
      newer: "",
      composed: text,
      files: 1,
      kept: [],
    },
    {
      label: "keeps a refused message beside a newer draft",
      openSend: null,
      newer: "Next idea",
      composed: "Next idea",
      files: 0,
      kept: [{ status: "refused", inDraft: false, turn: null }],
    },
    {
      label: "keeps an unanswered message out of its thread's composer",
      openSend: { turn, onArrived: () => {} },
      newer: "",
      composed: "",
      files: 0,
      kept: [{ status: "unknown", inDraft: false, turn }],
    },
    {
      label: "returns an unanswered first message to its draft, its delivery still open",
      openSend: { turn: firstTurn, onArrived: () => {} },
      newer: "",
      composed: text,
      files: 1,
      kept: [{ status: "unknown", inDraft: true, turn: firstTurn }],
    },
    {
      label: "never mixes an unanswered first message into a newer draft",
      openSend: { turn: firstTurn, onArrived: () => {} },
      newer: "Next idea",
      composed: "Next idea",
      files: 0,
      kept: [{ status: "unknown", inDraft: false, turn: firstTurn }],
    },
  ])("$label", ({ openSend, newer, composed, files, kept }) => {
    const draftTarget = openSend?.turn === firstTurn ? draftId : threadRef;
    type(newer, draftTarget);

    hold({ draftTarget, openSend });

    expect(composer(draftTarget)?.prompt ?? "").toBe(composed);
    expect(composer(draftTarget)?.files ?? []).toHaveLength(files);
    expect(held()).toMatchObject(kept);
    expect(held()).toHaveLength(kept.length);
  });
});

describe("checking delivery", () => {
  it("finishes the original send when the server has it, and sends nothing", async () => {
    useAttachmentUploadStore.setState({
      uploadsByImageId: {
        [artwork.id]: { status: "ready", environmentId, attachmentId: "upload-artwork" },
      },
    });
    const onArrived = vi.fn();
    const requests = server([messageId]);

    await checkDelivery(hold({ openSend: { turn, onArrived } }), requests);

    expect(requests.startTurn).not.toHaveBeenCalled();
    expect(onArrived).toHaveBeenCalledOnce();
    expect(readAttachmentUpload(artwork.id)).toBeUndefined();
    expect(held()).toEqual([]);
  });

  it.each([
    { found: "another message", messageIds: [MessageId.make("message-other")], status: "missing" },
    { found: "no answer", messageIds: null, status: "unanswered" },
  ])("is $status after $found", async ({ messageIds, status }) => {
    const requests = server(messageIds);

    await checkDelivery(hold(), requests);

    expect(held()).toMatchObject([{ messageId, status }]);
    expect(requests.startTurn).not.toHaveBeenCalled();
  });

  it("finds a first message missing from the thread that was never created", async () => {
    await checkDelivery(
      hold({ draftTarget: draftId, openSend: { turn: firstTurn, onArrived: () => {} } }),
      server(null),
    );

    expect(held()).toMatchObject([{ messageId, status: "missing" }]);
    expect(composer(draftId)?.prompt).toBe(text);
  });

  it("reconciles a message via projection runs even when messages and visibleTurnItems are bounded", async () => {
    const message = hold();
    const boundedProjection = {
      messages: [],
      visibleTurnItems: [],
      runs: [{ userMessageId: messageId }],
    };

    expect(threadDeliveries(held(), threadRef, boundedProjection)).toEqual({
      arrived: [message],
      open: [],
    });

    const requests: DeliveryRequests = {
      ...server([]),
      readThread: vi.fn(async () => AsyncResult.success(boundedProjection)),
    };
    await checkDelivery(message, requests);
    expect(held()).toEqual([]);
  });

  it("ignores concurrent checkDelivery clicks for the same message", async () => {
    const resolvers: Array<
      (
        value: AtomCommandResult<{ messages: { id: MessageId }[]; visibleTurnItems: [] }, unknown>,
      ) => void
    > = [];
    const readThread = vi.fn(
      () =>
        new Promise<
          AtomCommandResult<{ messages: { id: MessageId }[]; visibleTurnItems: [] }, unknown>
        >((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const requests: DeliveryRequests = { ...server([]), readThread };
    const message = hold();

    const first = checkDelivery(message, requests);
    const second = checkDelivery(message, requests);
    for (const resolve of resolvers) {
      resolve(AsyncResult.success({ messages: [], visibleTurnItems: [] }));
    }
    await Promise.all([first, second]);

    expect(readThread).toHaveBeenCalledTimes(1);
  });
});

describe("sending again", () => {
  it("repeats the original request without silent transport resend, so the server can recognize it", async () => {
    const requests = server([]);

    await sendAgain(hold(), requests);

    expect(requests.startTurn).toHaveBeenCalledExactlyOnceWith({
      ...turn,
      input: { ...turn.input, resendAfterSocketLoss: false },
    });
    expect(held()).toEqual([]);
  });

  it("sends nothing while the conversation is settled", async () => {
    const requests = { ...server([]), refusal: () => "Unsettle this conversation first." };
    const message = hold();

    await sendAgain(message, requests);

    expect(requests.startTurn).not.toHaveBeenCalled();
    expect(held()).toEqual([message]);
  });

  it("ignores concurrent sendAgain clicks for the same message", async () => {
    const resolvers: Array<(value: AtomCommandResult<void, unknown>) => void> = [];
    const startTurn = vi.fn(
      () =>
        new Promise<AtomCommandResult<void, unknown>>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const requests: DeliveryRequests = { ...server([]), startTurn };
    const message = hold();

    const first = sendAgain(message, requests);
    const second = sendAgain(message, requests);
    for (const resolve of resolvers) resolve(AsyncResult.success(undefined));
    await Promise.all([first, second]);

    expect(startTurn).toHaveBeenCalledTimes(1);
  });

  it("clears the refused turn id so an in-draft copy cannot replay a refused command", async () => {
    const message = hold({
      draftTarget: draftId,
      openSend: { turn: firstTurn, onArrived: () => {} },
    });

    await sendAgain(message, {
      ...server(null),
      startTurn: async () => failed(refusal("The upload expired.")),
    });

    expect(held()).toMatchObject([{ status: "refused", turn: null, inDraft: true }]);
    expect(originalTurn(threadRef, snapshotOf(text))).toBeNull();

    // Returning a refused message that is already in the draft must not duplicate its text.
    expect(returnToDraft(held()[0]!)).toBe(true);
    expect(composer(draftId)?.prompt).toBe(text);
    expect(held()).toEqual([]);
  });

  it("preserves the held turn when a manual retry fails with revoked authorization", async () => {
    const readThread = vi.fn(async () =>
      AsyncResult.success({ messages: [], visibleTurnItems: [] }),
    );
    await sendAgain(hold(), {
      ...server([]),
      readThread,
      startTurn: async () =>
        failed(
          new EnvironmentAuthorizationError({
            message: "Operate scope required.",
            requiredScope: AuthOrchestrationOperateScope,
          }),
        ),
    });

    expect(readThread).not.toHaveBeenCalled();
    expect(held()).toMatchObject([{ messageId, status: "missing", turn }]);
  });

  it.each([
    { label: "an unanswered repeat open", error: { _tag: "RpcClientError" }, has: [], kept: 1 },
    {
      label: "a refusal of a message that did arrive out",
      error: refusal("The upload expired."),
      has: [messageId],
    },
  ])("leaves $label", async ({ error, has, kept = 0 }) => {
    await sendAgain(hold(), { ...server(has), startTurn: async () => failed(error) });

    expect(held()).toHaveLength(kept);
    if (kept > 0) expect(held()).toMatchObject([{ status: "unknown", turn }]);
  });

  it("explains a refusal and returns the message with its files under new ids", async () => {
    await sendAgain(hold(), {
      ...server([]),
      startTurn: async () => failed(refusal("The upload expired.")),
    });
    expect(held()).toMatchObject([{ status: "refused", reason: "The upload expired." }]);

    expect(returnToDraft(held()[0]!)).toBe(true);

    expect(composer()).toMatchObject({ prompt: text, files: [artwork] });
    expect(originalTurn(threadRef, snapshotOf(text))).toBeNull();
    expect(held()).toEqual([]);
  });
});

describe("a message back in the composer", () => {
  it("goes after newer text, and is refused when its files do not fit", () => {
    type("Next idea");
    const message = hold();
    const full = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) => ({
      ...artwork,
      id: `file-${index}`,
      name: `file-${index}.svg`,
      file: new File(["<svg>"], `file-${index}.svg`, { type: artwork.mimeType }),
    }));
    useComposerDraftStore.getState().addFiles(threadRef, full, { appendReference: false });
    expect(composer()?.files).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);

    expect(returnToDraft(message)).toBe(false);
    expect(composer()?.prompt).toBe("Next idea");
    expect(held()).toMatchObject([{ inDraft: false }]);

    for (const { id } of full) useComposerDraftStore.getState().removeFile(threadRef, id);
    expect(returnToDraft(message)).toBe(true);
    expect(composer()).toMatchObject({ prompt: `Next idea\n\n${text}`, files: [artwork] });
  });

  it("keeps its original request until it is edited or goes out", () => {
    returnToDraft(hold());

    expect(originalTurn(threadRef, snapshotOf(text))).toEqual(turn);
    const tickets = {
      environmentId,
      projectId: ProjectId.make("project-shop"),
      autoDispatch: true,
    };
    expect(originalTurn(threadRef, snapshotOf(text, [artwork], [], tickets))).toBeNull();
    expect(originalTurn(threadRef, snapshotOf(`${text} In blue.`))).toBeNull();
    forgetDraftCopies(threadRef);
    expect(originalTurn(threadRef, snapshotOf(text))).toBeNull();
  });

  it("keeps a paused first send distinct from auto-dispatch, commands and ordinary retries", () => {
    const tickets = {
      environmentId,
      projectId: ProjectId.make("project-shop"),
      autoDispatch: false,
    };
    const snapshot = snapshotOf(text, [], [], tickets);
    expect(snapshot.tickets).toEqual(tickets);
    expect(snapshotOf(" /compact", [], [], tickets).tickets).toBeUndefined();
    const store = useComposerDraftStore.getState();
    store.setTickets(threadRef, tickets);
    const paused = {
      ...turn,
      input: {
        ...turn.input,
        message: {
          ...turn.input.message,
          context: { version: 1 as const, records: [], tickets: { autoDispatch: false } },
        },
      },
    };
    returnToDraft(hold({ snapshot, openSend: { turn: paused, onArrived: () => {} } }));
    expect(composer()?.tickets).toEqual(tickets);
    expect(originalTurn(threadRef, snapshot)).toEqual(paused);
    expect(originalTurn(threadRef, snapshotOf(text, []))).toBeNull();
    expect(
      originalTurn(threadRef, snapshotOf(text, [], [], { ...tickets, autoDispatch: true })),
    ).toBeNull();
  });

  it("does not repeat the original request after a note in its review changes", () => {
    const review = (comment: string): PreviewAnnotationPayload => ({
      id: "review",
      pageUrl: "http://localhost:5173/",
      pageTitle: null,
      comment,
      elements: [],
      regions: [],
      strokes: [],
      styleChanges: [],
      screenshot: null,
      createdAt: "2026-12-20T10:00:00.000Z",
    });
    // Too long for the change to show in the reference's own label.
    const note = "#1 (1, 2 px) Make the whole heading a good deal larger than it is today";
    const send = (comment: string) => {
      const annotation = review(comment);
      const link = formatInlineContextReference(previewAnnotationContextReference(annotation));
      return snapshotOf(`${text} ${link}`, [artwork], [annotation]);
    };
    returnToDraft(hold({ snapshot: send(`${note} in blue`) }));

    expect(originalTurn(threadRef, send(`${note} in blue`))).toEqual(turn);
    expect(originalTurn(threadRef, send(`${note} in green`))).toBeNull();
  });

  it("is still one message when its copy fails before going out and newer text took over", () => {
    returnToDraft(hold());
    type("Next idea");

    hold({ openSend: null });

    expect(composer()?.prompt).toBe("Next idea");
    expect(held()).toMatchObject([{ messageId, turn, inDraft: false }]);
    expect(held()).toHaveLength(1);
  });

  it.each([
    { label: "clears an untouched copy", edited: text, left: "" },
    { label: "keeps an edited copy", edited: `${text} In blue.`, left: `${text} In blue.` },
  ])("$label once the original turns up", ({ edited, left }) => {
    returnToDraft(hold());
    type(edited);

    confirmDelivery(messageId);

    expect(composer()?.prompt ?? "").toBe(left);
    expect(held()).toEqual([]);
  });

  it("keeps a draft whose context records changed when the original turns up", () => {
    returnToDraft(hold());
    const context = threadContextRecord(
      scopeThreadRef(environmentId, ThreadId.make("thread-attached")),
      "Attached",
    );
    useComposerDraftStore
      .getState()
      .addThreadContexts(threadRef, [context], { appendReference: false });

    confirmDelivery(messageId);

    expect(composer()?.prompt).toBe(text);
    expect(composer()?.threadContexts).toEqual([context]);
    expect(held()).toEqual([]);
  });

  it("finalizes an untouched first-message draft on confirm and re-ids a newer unsent draft", () => {
    const projectRef = scopeProjectRef(environmentId, ProjectId.make("project-shop"));
    const draftStore = useComposerDraftStore.getState();
    draftStore.setProjectDraftThreadId(projectRef, draftId, { threadId: threadRef.threadId });
    hold({ draftTarget: draftId, openSend: { turn: firstTurn, onArrived: () => {} } });

    confirmDelivery(messageId);

    expect(useComposerDraftStore.getState().getDraftSession(draftId)).toBeNull();
    expect(useComposerDraftStore.getState().getPromotedDraftRedirect(draftId)).toEqual(threadRef);

    // A newer unsent draft on the same draftId must survive with a fresh threadId.
    const secondDraftId = DraftId.make("draft-gift-cards-newer");
    draftStore.setProjectDraftThreadId(projectRef, secondDraftId, { threadId: threadRef.threadId });
    type("Brand new unsent draft", secondDraftId);
    hold({ draftTarget: secondDraftId, openSend: { turn: firstTurn, onArrived: () => {} } });

    confirmDelivery(messageId);

    expect(composer(secondDraftId)?.prompt).toBe("Brand new unsent draft");
    const session = useComposerDraftStore.getState().getDraftSession(secondDraftId);
    expect(session).not.toBeNull();
    expect(session?.threadId).not.toBe(threadRef.threadId);
    expect(session?.promotedTo).toBeNull();
  });
});

it("shows a thread only its own open messages, and hides loading connected threads unless offline or refused", () => {
  const elsewhere = scopeThreadRef(environmentId, ThreadId.make("thread-elsewhere"));
  const message = hold();
  hold({ messageId: MessageId.make("message-elsewhere"), threadRef: elsewhere });
  const thread = (ids: ReadonlyArray<MessageId>) => ({
    messages: ids.map((id) => ({ id })),
    visibleTurnItems: [],
  });

  expect(threadDeliveries(held(), threadRef, thread([]))).toEqual({ arrived: [], open: [message] });
  expect(threadDeliveries(held(), threadRef, thread([messageId]))).toEqual({
    arrived: [message],
    open: [],
  });
  expect(threadDeliveries(held(), threadRef, null).open).toEqual([]);
  expect(threadDeliveries(held(), threadRef, null, { offline: true }).open).toEqual([message]);
  expect(threadDeliveries(held(), threadRef, null, { loadFailed: true }).open).toEqual([message]);
  expect(threadDeliveries(held(), null, null).open).toEqual([]);

  const copy = (id: string) => ({ ...message, messageId: MessageId.make(id) });
  const run = copy("run");
  const visible = copy("visible");
  const hidden = copy("hidden");
  const pending = copy("pending");
  const backlog = [run, pending, message, visible, hidden];
  expect(
    threadDeliveries(backlog, threadRef, {
      messages: [{ id: messageId }],
      visibleTurnItems: [{ item: { type: "user_message", messageId: visible.messageId } }],
      turnItems: [
        { type: "assistant_message", messageId: pending.messageId },
        { type: "user_message", messageId: hidden.messageId },
      ],
      runs: [{ userMessageId: run.messageId }],
    }),
  ).toEqual({ arrived: [run, message, visible, hidden], open: [pending] });
});

it("survives a reload with its request and its files' uploads", async () => {
  useAttachmentUploadStore.setState({
    uploadsByImageId: {
      [artwork.id]: { status: "ready", environmentId, attachmentId: "upload-artwork" },
    },
  });
  const unfinished = { ...server([]), readThread: () => new Promise<never>(() => {}) };
  void checkDelivery(hold(), unfinished);
  expect(held()).toMatchObject([{ status: "checking" }]);

  await useMessageDeliveryStore.persist.rehydrate();

  expect(held()).toMatchObject([
    {
      messageId,
      status: "unknown",
      turn,
      snapshot: {
        draftText: text,
        files: [
          {
            file: null,
            uploadedAttachmentId: "upload-artwork",
            uploadEnvironmentId: environmentId,
          },
        ],
      },
    },
  ]);
});

it("does not stamp another environment's upload metadata across reload", async () => {
  const otherEnv = EnvironmentId.make("environment-laptop");
  useAttachmentUploadStore.setState({
    uploadsByImageId: {
      [artwork.id]: { status: "ready", environmentId: otherEnv, attachmentId: "upload-wrong-host" },
    },
  });
  hold();

  await useMessageDeliveryStore.persist.rehydrate();

  expect(held()[0]?.snapshot.files[0]).toMatchObject({ file: null });
  expect(held()[0]?.snapshot.files[0]?.uploadedAttachmentId).toBeUndefined();
  expect(held()[0]?.snapshot.files[0]?.uploadEnvironmentId).toBeUndefined();
});

describe("crash-safe active send lifecycle", () => {
  it.each([
    { order: "sender first", followUp: "" },
    { order: "peer before route", followUp: "Make the next one blue" },
    { order: "peer before page hide", followUp: text },
    { order: "peer after saved follow-up", followUp: "Keep this separate" },
    { order: "peer preference change", followUp: "" },
    { order: "preference after route", followUp: "Write a shorter version" },
    { order: "peer before delivery check", followUp: "" },
  ])("does not promote a sent first draft ($order)", async ({ order, followUp }) => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", localStorage);
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const sender = await import("../../composerDraftStore");
      const delivery = await import("./messageDelivery");
      const store = sender.useComposerDraftStore.getState();
      const projectRef = scopeProjectRef(environmentId, ProjectId.make("project-shop"));
      store.setProjectDraftThreadId(projectRef, draftId, { threadId: threadRef.threadId });
      store.setPrompt(draftId, text);
      sender.flushComposerDraftPersistence();

      vi.resetModules();
      const peer = await import("../../composerDraftStore");
      expect(peer.useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(text);
      delivery.beginPendingSend({
        messageId,
        threadRef,
        draftTarget: draftId,
        snapshot: snapshotOf(text, []),
        turn: null,
      });
      sender.markPromotedDraftThreadByRef(threadRef);
      store.clearComposerContent(draftId);
      delivery.markPendingSendDispatched(messageId, { turn: firstTurn, onArrived: () => {} });
      const sync = () =>
        window.dispatchEvent(
          Object.assign(new Event("storage"), { key: sender.COMPOSER_DRAFT_STORAGE_KEY }),
        );

      const senderFirst = order === "sender first" || order === "preference after route";
      const peerStore = peer.useComposerDraftStore.getState();
      if (order === "peer preference change") {
        vi.advanceTimersByTime(1);
        peerStore.setInteractionMode(draftId, "plan");
      }
      if (order === "peer before delivery check") {
        delivery.keepFailedMessage({
          wasDispatched: true,
          messageId,
          threadRef,
          draftTarget: draftId,
          snapshot: snapshotOf(text, []),
          connectionLost: true,
          openSend: { turn: firstTurn, onArrived: () => {} },
        });
        sender.flushComposerDraftPersistence();
      }
      // A tab without the hero transition can finish promotion before the sender routes.
      if (!senderFirst) peer.finalizePromotedDraftThreadByRef(threadRef);
      if (followUp) store.setPrompt(draftId, followUp);
      if (order === "preference after route") store.setRuntimeMode(draftId, "full-access");
      if (order === "peer after saved follow-up") sender.flushComposerDraftPersistence();
      if (!senderFirst) {
        peer.flushComposerDraftPersistence();
        if (order === "peer before delivery check") delivery.confirmDelivery(messageId);
        else if (order === "peer before page hide") sender.flushComposerDraftPersistence();
        else sync();
      }
      if (order !== "peer before delivery check") delivery.completePendingSend(messageId);
      sender.finalizePromotedDraftThreadByRef(threadRef);
      if (order === "preference after route") {
        vi.advanceTimersByTime(1);
        peerStore.setInteractionMode(draftId, "plan");
      }
      if (senderFirst) peer.finalizePromotedDraftThreadByRef(threadRef);
      sender.flushComposerDraftPersistence();
      peer.flushComposerDraftPersistence();
      sync();
      expect(store.getPromotedDraftRedirect(draftId)).toEqual(threadRef);
      await sender.useComposerDraftStore.persist.rehydrate();
      for (const tab of [sender, peer]) {
        const state = tab.useComposerDraftStore.getState();
        expect(state.getDraftSession(draftId)).toBeNull();
        expect(state.getComposerDraft(draftId)).toBeNull();
        expect(state.getComposerDraft(threadRef)?.prompt ?? "").toBe(followUp);
        if (order === "preference after route") {
          expect(state.getComposerDraft(threadRef)?.runtimeMode).toBe("full-access");
        }
        if (order === "peer preference change" || order === "preference after route") {
          expect(state.getComposerDraft(threadRef)?.interactionMode).toBe("plan");
        }
      }
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  const chip = "[gift-card.svg](t3-context://v1/file/file_file-artwork)";
  const restoredCases = [
    { label: "clears an untouched copy with its chip", sent: `${text} ${chip}`, left: null },
    { label: "clears an untouched copy without its chip", sent: text, left: null },
    { label: "keeps edited text", sent: text, edit: `${text} In blue.`, left: `${text} In blue.` },
    {
      label: "keeps a chip added since",
      sent: text,
      edit: `${chip} ${text}`,
      left: `${chip} ${text}`,
    },
    {
      label: "keeps a chip added since at the end",
      sent: text,
      edit: `${text} ${chip}`,
      left: `${text} ${chip}`,
    },
    { label: "keeps a chip removed since", sent: `${text} ${chip}`, edit: text, left: text },
    { label: "keeps a removed file", sent: text, edit: "remove file" as const, left: text },
    { label: "keeps a new mode", sent: text, edit: "new mode" as const, left: "" },
  ];
  it.each(
    restoredCases.flatMap((row) => [
      { ...row, reopen: false, when: "in the open tab" },
      { ...row, reopen: true, when: "after reopening" },
    ]),
  )(
    "$label once a restored first message moved by another tab is confirmed $when",
    async ({ sent, edit, left, reopen }) => {
      const localStorage = createMemoryStorage();
      vi.stubGlobal("localStorage", localStorage);
      vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
      vi.useFakeTimers();
      vi.resetModules();
      try {
        let sender = await import("../../composerDraftStore");
        let delivery = await import("./messageDelivery");
        const store = sender.useComposerDraftStore.getState();
        const projectRef = scopeProjectRef(environmentId, ProjectId.make("project-shop"));
        const file = {
          ...artwork,
          uploadedAttachmentId: "upload-artwork",
          uploadEnvironmentId: environmentId,
        };
        store.setProjectDraftThreadId(projectRef, draftId, { threadId: threadRef.threadId });
        store.setPrompt(draftId, sent);
        store.addFiles(draftId, [file], { appendReference: false });
        sender.flushComposerDraftPersistence();
        vi.resetModules();
        const peer = await import("../../composerDraftStore");

        const message = {
          messageId,
          threadRef,
          draftTarget: draftId,
          snapshot: snapshotOf(sent, [file]),
        };
        delivery.beginPendingSend({ ...message, turn: null });
        sender.markPromotedDraftThreadByRef(threadRef);
        store.clearComposerContent(draftId);
        const openSend = { turn: firstTurn, onArrived: () => {} };
        delivery.markPendingSendDispatched(messageId, openSend);
        delivery.keepFailedMessage({
          ...message,
          wasDispatched: true,
          connectionLost: true,
          openSend,
        });
        expect(store.getComposerDraft(draftId)?.prompt).toBe(sent);
        if (edit) {
          vi.advanceTimersByTime(1);
          if (edit === "remove file") store.removeFile(draftId, file.id);
          else if (edit === "new mode") store.setRuntimeMode(draftId, "approval-required");
          else store.setPrompt(draftId, edit);
        }
        sender.flushComposerDraftPersistence();
        peer.finalizePromotedDraftThreadByRef(threadRef);
        if (reopen) {
          vi.resetModules();
          sender = await import("../../composerDraftStore");
          delivery = await import("./messageDelivery");
        }

        delivery.confirmDelivery(messageId);

        sender.flushComposerDraftPersistence();
        window.dispatchEvent(
          Object.assign(new Event("storage"), { key: sender.COMPOSER_DRAFT_STORAGE_KEY }),
        );
        vi.resetModules();
        const reopened = await import("../../composerDraftStore");
        expect(delivery.useMessageDeliveryStore.getState().held).toEqual([]);
        for (const tab of [sender, peer, reopened]) {
          const state = tab.useComposerDraftStore.getState();
          expect(state.getComposerDraft(draftId)).toBeNull();
          const draft = state.getComposerDraft(threadRef);
          if (left === null) {
            expect(draft).toBeNull();
            continue;
          }
          expect(draft?.prompt).toBe(left);
          expect(draft?.files.map(({ id }) => id)).toEqual(
            left === "" || edit === "remove file" ? [] : [file.id],
          );
          expect(draft?.runtimeMode).toBe(edit === "new mode" ? "approval-required" : null);
        }
      } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.resetModules();
      }
    },
  );

  it("recovers a crash before wire dispatch as interrupted-before-send and never loses the message", async () => {
    beginPendingSend({
      messageId,
      threadRef,
      draftTarget: threadRef,
      snapshot: snapshotOf(text),
      turn: null,
    });
    // Live active sends stay hidden from DeliveryDock so normal sends do not flicker.
    expect(threadDeliveries(held(), threadRef, { messages: [], visibleTurnItems: [] })).toEqual({
      arrived: [],
      open: [],
    });
    expect(held()).toMatchObject([{ messageId, status: "sending", activeSend: true, turn: null }]);

    // Simulate abrupt app crash and relaunch (twice) before wire dispatch.
    await useMessageDeliveryStore.persist.rehydrate();
    await useMessageDeliveryStore.persist.rehydrate();

    expect(held()).toMatchObject([
      {
        messageId,
        status: "refused",
        failureKind: "interrupted-before-send",
        turn: null,
        connectionLost: false,
      },
    ]);
    expect(threadDeliveries(held(), threadRef, null).open.map((entry) => entry.messageId)).toEqual([
      messageId,
    ]);
  });

  it("recovers a crash after wire dispatch before ack: reconciles if committed, checks and replays exact commandId if missing", async () => {
    const projectRef = scopeProjectRef(environmentId, ProjectId.make("project-shop"));
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(projectRef, draftId, { threadId: threadRef.threadId });
    useComposerDraftStore.getState().markDraftThreadPromoting(draftId, threadRef);

    beginPendingSend({
      messageId,
      threadRef,
      draftTarget: draftId,
      snapshot: snapshotOf(text),
      turn: null,
    });
    markPendingSendDispatched(messageId, { turn: firstTurn, onArrived: () => {} });

    // Crash and relaunch before server ack arrives.
    await useMessageDeliveryStore.persist.rehydrate();

    expect(held()).toMatchObject([
      {
        messageId,
        status: "unknown",
        failureKind: "app-interrupted",
        turn: firstTurn,
        connectionLost: false,
      },
    ]);

    // Case 1 (D03): Server never created the thread -> check clears stuck promotedTo, then manual retry reuses exact commandId.
    const notFoundServer = server(null);
    await checkDelivery(held()[0]!, notFoundServer);
    expect(held()).toMatchObject([{ messageId, status: "missing" }]);
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toBeNull();

    await sendAgain(held()[0]!, notFoundServer);
    expect(notFoundServer.startTurn).toHaveBeenCalledExactlyOnceWith({
      ...firstTurn,
      input: { ...firstTurn.input, resendAfterSocketLoss: false },
    });
    expect(held()).toEqual([]);
  });

  it("reconciles an app-interrupted send automatically once the committed message loads, across repeated reopens", async () => {
    beginPendingSend({
      messageId,
      threadRef,
      draftTarget: threadRef,
      snapshot: snapshotOf(text),
      turn: null,
    });
    markPendingSendDispatched(messageId, { turn, onArrived: () => {} });

    await useMessageDeliveryStore.persist.rehydrate();
    const afterFirstRelaunch = threadDeliveries(held(), threadRef, {
      messages: [],
      visibleTurnItems: [],
    });
    expect(afterFirstRelaunch.open).toHaveLength(1);

    // Server had committed the turn before the crash; projection arrives with messageId.
    const arrived = threadDeliveries(held(), threadRef, {
      messages: [{ id: messageId }],
      visibleTurnItems: [],
    });
    expect(arrived.arrived).toHaveLength(1);
    confirmDelivery(messageId);

    // Second reopen stays clean with zero held records.
    await useMessageDeliveryStore.persist.rehydrate();
    expect(held()).toEqual([]);
  });

  it("clears both active send and earlier in-draft copy only when the send succeeds", () => {
    returnToDraft(hold());
    beginPendingSend({
      messageId: MessageId.make("message-replacement"),
      threadRef,
      draftTarget: threadRef,
      snapshot: snapshotOf("Edited prompt"),
      turn: null,
    });
    // Earlier uncertain copy is still preserved until replacement actually commits.
    expect(held().some((entry) => entry.messageId === messageId)).toBe(true);

    completePendingSend(MessageId.make("message-replacement"));
    expect(held()).toEqual([]);
  });
});

describe("attachment truth across reload", () => {
  it("strips inline dataUrl bytes on reload and refuses to send a mutilated repeat turn", async () => {
    const screenshot = {
      type: "image" as const,
      id: "image-shot",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 12,
      previewUrl: "blob:http://localhost/shot",
      file: new File(["png-bytes"], "shot.png", { type: "image/png" }),
    };
    const inlineTurn: MessageTurn = {
      environmentId,
      input: {
        ...turn.input,
        message: {
          ...turn.input.message,
          attachments: [
            {
              type: "image",
              id: screenshot.id,
              name: screenshot.name,
              mimeType: screenshot.mimeType,
              sizeBytes: screenshot.sizeBytes,
              dataUrl: "data:image/png;base64,cG5nLWJ5dGVz",
            },
          ],
        },
      },
    };
    const snapshotWithMedia = snapshotComposerSend({
      prompt: text,
      images: [screenshot],
      files: [artwork],
      terminalContexts: [],
      sendableTerminalContexts: [],
      previewAnnotations: [],
      reviewComments: [],
      threadContexts: [],
      environmentContexts: [],
      replyTo: null,
    });
    hold({ snapshot: snapshotWithMedia, openSend: { turn: inlineTurn, onArrived: () => {} } });

    await useMessageDeliveryStore.persist.rehydrate();

    const restored = held()[0]!;
    expect(restored.inlineAttachmentsDropped).toBe(true);
    expect(restored.turn?.input.message.attachments).toEqual([]);
    expect(heldMessageAttachmentTruth(restored)).toEqual({
      attachments: [
        { id: "image-shot", name: "shot.png", kind: "image", missingBytes: true },
        { id: "file-artwork", name: "gift-card.svg", kind: "file", missingBytes: true },
      ],
      missingImageCount: 1,
      missingFileCount: 1,
    });

    const requests = server([]);
    await sendAgain(restored, requests);
    expect(requests.startTurn).not.toHaveBeenCalled();
    expect(held()).toMatchObject([{ messageId, status: "refused", turn: null }]);
  });
});

describe("deletion and discard cleanup", () => {
  it("clears thread, draft, and environment deliveries while keeping intentional discards discarded", () => {
    const otherEnv = EnvironmentId.make("environment-remote");
    const otherThread = scopeThreadRef(otherEnv, ThreadId.make("thread-remote"));
    const draftMsgId = MessageId.make("message-draft");
    const serverMissingId = MessageId.make("message-missing");
    const serverUnknownId = MessageId.make("message-unknown");
    const remoteMsgId = MessageId.make("message-remote");

    hold({
      messageId: draftMsgId,
      draftTarget: draftId,
      openSend: { turn: firstTurn, onArrived: () => {} },
    });
    hold({ messageId: serverUnknownId });
    returnToDraft(held().find((m) => m.messageId === serverUnknownId)!);
    hold({ messageId: serverMissingId });
    returnToDraft(held().find((m) => m.messageId === serverMissingId)!);
    useMessageDeliveryStore.setState(({ held: list }) => ({
      held: list.map((m) => (m.messageId === serverMissingId ? { ...m, status: "missing" } : m)),
    }));
    hold({ messageId: remoteMsgId, threadRef: otherThread, draftTarget: otherThread });

    clearDraftDeliveries(draftId);
    expect(held().some((m) => m.messageId === draftMsgId)).toBe(false);

    // Discarding a server thread's composer drops confirmed-missing copy and unmarks open uncertain copy.
    clearDraftDeliveries(threadRef);
    expect(held().some((m) => m.messageId === serverMissingId)).toBe(false);
    expect(held().find((m) => m.messageId === serverUnknownId)).toMatchObject({
      status: "unknown",
      inDraft: false,
    });

    clearThreadDeliveries(threadRef);
    expect(held().some((m) => m.messageId === serverUnknownId)).toBe(false);

    clearEnvironmentDeliveries(otherEnv);
    expect(held()).toEqual([]);
  });
});
