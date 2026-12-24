import {
  makeThreadRequestsResolvedAnnouncer,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  ApprovalRequestId,
  EnvironmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  RuntimeRequestId,
  ThreadId,
  ProjectId,
} from "@t3tools/contracts";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { beforeEach, expect, it, vi, onTestFinished } from "vite-plus/test";
import { useComposerDraftStore, DraftId, queuedRunEditDraftId } from "./composerDraftStore";
import { pinComment } from "./components/preview/previewFrame";
import { addFrameToQuestion } from "./components/preview/requestEvidence";
import {
  addPreparingComposerImages,
  cancelPreparingComposerImages,
  countPreparingComposerImages,
} from "./components/chat/preparingComposerImages";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { threadContextReference } from "./lib/composerContextRecords";
import {
  createPendingUserInputVoicePersistentDraft,
  questionAttachmentDraftId,
  changeQuestionAttachmentPreparation,
  clearQuestionAttachmentDraft,
  countQuestionAttachments,
  openQuestionAttachmentDraft,
  trackOpenQuestionAttachmentDraft,
  holdQuestionAttachmentPreparation,
  setQuestionAttachmentsAside,
  trackPendingUserInputRequest,
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
  useQuestionAttachmentPreparation,
} from "./questionAttachments";

const release = vi.hoisted(() => vi.fn());
vi.mock("./lib/attachmentUploadQueue", () => ({ releaseDraftAttachments: release }));
const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const requestId = ApprovalRequestId.make("request-1");
beforeEach(() => {
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  useQuestionAttachmentPreparation.setState({ counts: {} });
  usePendingUserInputAnswers.setState({}, true);
  usePendingUserInputQuestionIndex.setState({}, true);
  release.mockClear();
});
it("keeps question files separate from the normal draft and other questions", () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const store = useComposerDraftStore.getState();
  const first = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
  const second = questionAttachmentDraftId(environmentId, threadId, requestId, "second");
  store.setPrompt({ environmentId, threadId }, "Unsent prompt");
  const image = {
    type: "image" as const,
    id: "image-1",
    name: "image.png",
    mimeType: "image/png",
    sizeBytes: 5,
    previewUrl: "blob:question-image",
    file: new File(["image"], "image.png", { type: "image/png" }),
  };
  store.addImages(first, [image]);
  store.addFiles(second, [
    {
      type: "file",
      id: "file-1",
      name: "spec.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      file: new File(["spec"], "spec.txt", { type: "text/plain" }),
    },
  ]);
  changeQuestionAttachmentPreparation(first, 1);
  expect(store.getComposerDraft(first)?.images).toHaveLength(1);
  expect(store.getComposerDraft(second)?.files).toHaveLength(1);
  clearQuestionAttachmentDraft(first);
  expect(store.getComposerDraft(first)).toBeNull();
  expect(store.getComposerDraft(second)?.files).toHaveLength(1);
  expect(store.getComposerDraft({ environmentId, threadId })?.prompt).toBe("Unsent prompt");
  expect(useQuestionAttachmentPreparation.getState().counts[first]).toBeUndefined();
  expect(release).toHaveBeenCalledWith([image]);
  expect(revoke).toHaveBeenCalledWith(image.previewUrl);
  revoke.mockRestore();
});

it("keeps a download held before its attachments were set aside out of the next answer", () => {
  const key = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
  const stale = holdQuestionAttachmentPreparation(key);
  expect(
    setQuestionAttachmentsAside(key, { environmentId, threadId }, { environmentId, threadId }),
  ).toEqual([]);
  const current = holdQuestionAttachmentPreparation(key);

  expect(stale.owns()).toBe(false);
  stale.release();
  expect(useQuestionAttachmentPreparation.getState().counts[key]).toBe(1);
  expect(current.owns()).toBe(true);
  current.release();
  expect(useQuestionAttachmentPreparation.getState().counts[key] ?? 0).toBe(0);
});

function openFrameQuestion(maxFileAttachmentBytes = 1024) {
  const threadRef = { environmentId, threadId };
  const draftId = questionAttachmentDraftId(environmentId, threadId, requestId, "design");
  const other = questionAttachmentDraftId(environmentId, threadId, requestId, "scope");
  const target = { draftId, requestKeys: [other, draftId], maxFileAttachmentBytes };
  const file = new File(["frame"], "preview-annotation-1.png", { type: "image/png" });
  return {
    threadRef,
    target,
    other,
    canWrite: () => true,
    prepare: async () => ({
      attachment: {
        type: "image" as const,
        id: "frame-1",
        file,
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl: "data:image/png;base64,ZnJhbWU=",
      },
      annotation: {
        comment: pinComment([
          { id: "a", x: 0.1, y: 0.25, note: "Alineación" },
          { id: "b", x: 0.4, y: 0.5, note: "Keep this\nsecond line" },
        ]),
      },
    }),
    [Symbol.dispose]: trackOpenQuestionAttachmentDraft(threadRef, target),
  };
}

it("reserves the last two slots for the annotated frame and all notes without editing answers or chat", async () => {
  using question = openFrameQuestion();
  const { threadRef, target, other } = question;
  const store = useComposerDraftStore.getState();
  const key = userInputDraftKey(environmentId, threadId, requestId);
  const answer = { design: { selectedOptionValues: ["small", "large"] } };
  usePendingUserInputAnswers.setState({ [key]: answer });
  store.setPrompt(threadRef, "Unsent message");
  store.setPrompt(target.draftId, "Existing reference");
  changeQuestionAttachmentPreparation(other, PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 2);
  const pending = addFrameToQuestion(question);
  expect(countQuestionAttachments(target.requestKeys)).toBe(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
  await expect(pending).resolves.toEqual({ imageId: "frame-1" });
  const draft = store.getComposerDraft(target.draftId);
  expect(draft?.images.map(({ name }) => name)).toEqual(["preview-annotation-1.png"]);
  expect(draft?.files.map(({ name }) => name)).toEqual(["preview-annotation-1.txt"]);
  expect(await draft?.files[0]?.file?.text()).toBe(
    "#1 (10%, 25%) Alineación\n#2 (40%, 50%) Keep this\nsecond line",
  );
  expect(countQuestionAttachments(target.requestKeys)).toBe(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
  expect(draft?.prompt).toBe("Existing reference");
  expect(usePendingUserInputAnswers.getState()[key]).toEqual(answer);
  expect(store.getComposerDraft(threadRef)).toMatchObject({
    prompt: "Unsent message",
    files: [],
    images: [],
  });
});

it("rejects a frame when a competing attachment takes the last slot before or during preparation", async () => {
  using question = openFrameQuestion();
  const { target, other } = question;
  changeQuestionAttachmentPreparation(other, PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 2);
  const pending = addFrameToQuestion(question);
  changeQuestionAttachmentPreparation(other, 1);
  for (const attempt of [await pending, await addFrameToQuestion(question)]) {
    expect(attempt).toHaveProperty("error");
  }
  expect(countQuestionAttachments(target.requestKeys)).toBe(PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1);
  expect(useComposerDraftStore.getState().getComposerDraft(target.draftId)).toBeNull();
});

it("respects the request's combined image budget across questions", async () => {
  using question = openFrameQuestion();
  const { attachment } = await question.prepare();
  const store = useComposerDraftStore.getState();
  store.addImages(
    question.other,
    Array.from({ length: 8 }, (_, index) => ({
      ...attachment,
      id: `existing-${index}`,
      name: `existing-${index}.png`,
      sizeBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
    })),
  );
  await expect(addFrameToQuestion(question)).resolves.toHaveProperty("error");
  expect(countQuestionAttachments(question.target.requestKeys)).toBe(8);
  expect(store.getComposerDraft(question.target.draftId)).toBeNull();
});

it("releases reservations without storing a partial frame on encoding or notes size failure", async () => {
  using question = openFrameQuestion(4);
  await expect(addFrameToQuestion({ ...question, prepare: async () => null })).rejects.toThrow();
  await expect(addFrameToQuestion(question)).resolves.toHaveProperty("error");
  expect(countQuestionAttachments(question.target.requestKeys)).toBe(0);
});

it("rolls back the frame when the notes attachment is rejected", async () => {
  using question = openFrameQuestion();
  const { addFiles } = useComposerDraftStore.getState();
  using _restore = { [Symbol.dispose]: () => useComposerDraftStore.setState({ addFiles }) };
  useComposerDraftStore.setState({ addFiles: () => ({ addedIds: [], committedIds: [] }) });
  await expect(addFrameToQuestion(question)).rejects.toThrow();
  expect(countQuestionAttachments(question.target.requestKeys)).toBe(0);
});

it.each(["reopened", "permission lost"])(
  "drops an in-flight frame if its question becomes unavailable (%s)",
  async (reason) => {
    using question = openFrameQuestion();
    let writable = true;
    const pending = addFrameToQuestion({ ...question, canWrite: () => writable });
    writable = reason !== "permission lost";
    using _reopen = writable ? openFrameQuestion() : null;
    await expect(pending).rejects.toThrow();
    expect(countQuestionAttachments(question.target.requestKeys)).toBe(0);
    expect(useComposerDraftStore.getState().getComposerDraft(question.threadRef)).toBeNull();
  },
);

// Finished attachments go to the composer's draft and images still preparing to the thread's, so
// each needs room only for its share, unless both are one draft, as on a draft thread's route.
it.each([
  { target: "queued edit", full: "queued edit", ready: 1, preparing: 1, setAside: true },
  { target: "queued edit", full: "thread", ready: 2, preparing: 0, setAside: true },
  { target: "draft thread", full: "draft thread", ready: 1, preparing: 1, setAside: false },
] as const)(
  "answering from a $target while the $full is one short of the limit sets aside: $setAside",
  ({ target, full, ready, preparing, setAside }) => {
    const store = useComposerDraftStore.getState();
    const thread = { environmentId, threadId };
    const key = questionAttachmentDraftId(environmentId, threadId, requestId, "first");
    onTestFinished(() => {
      cancelPreparingComposerImages(key);
      cancelPreparingComposerImages(scopedThreadKey(thread));
    });
    const draftThread = DraftId.make("draft-1");
    if (target === "draft thread") {
      store.setProjectDraftThreadId(
        scopeProjectRef(environmentId, ProjectId.make("project-1")),
        draftThread,
        { threadId },
      );
    }
    const drafts = {
      thread,
      "queued edit": queuedRunEditDraftId(thread, "run-1"),
      "draft thread": draftThread,
    };
    const file = (id: string) => ({
      type: "file" as const,
      id,
      name: `${id}.txt`,
      mimeType: "text/plain",
      sizeBytes: 1,
      file: new File(["x"], `${id}.txt`, { type: "text/plain" }),
    });
    const filler = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, i) =>
      file(`filler-${i}`),
    );
    store.addFiles(drafts[full], filler);
    const readyIds = Array.from({ length: ready }, (_, i) => `ready-${i}`);
    store.addFiles(key, readyIds.map(file));
    const preparingIds = Array.from({ length: preparing }, (_, i) => `preparing-${i}`);
    addPreparingComposerImages(
      key,
      preparingIds.map((id) => ({
        id,
        name: `${id}.png`,
        file: new File(["p"], id),
        hidden: false,
      })),
    );

    expect(setQuestionAttachmentsAside(key, drafts[target], thread)).toEqual(
      setAside ? [...readyIds, ...preparingIds] : null,
    );
    const landed = store.getComposerDraft(drafts[target])?.files.map(({ id }) => id) ?? [];
    expect(landed.filter((id) => id.startsWith("ready-"))).toEqual(setAside ? readyIds : []);
    expect(countPreparingComposerImages(scopedThreadKey(thread))).toBe(setAside ? preparing : 0);
  },
);

it("clears attachment drafts for requests the thread resolved, wherever they were answered", () => {
  const store = useComposerDraftStore.getState();
  const pending = RuntimeRequestId.make("pending");
  const resolved = RuntimeRequestId.make("resolved");
  const otherThread = ThreadId.make("thread-2");
  const keep = questionAttachmentDraftId(environmentId, threadId, pending, "first");
  const drop = questionAttachmentDraftId(environmentId, threadId, resolved, "first");
  const elsewhere = questionAttachmentDraftId(environmentId, otherThread, resolved, "first");
  const threadRef = { environmentId, threadId };
  using _registration = {
    [Symbol.dispose]: trackOpenQuestionAttachmentDraft(threadRef, {
      draftId: drop,
      requestKeys: [drop],
    }),
  };
  for (const key of [keep, drop, elsewhere]) store.setPrompt(key, "Answer context");
  changeQuestionAttachmentPreparation(drop, 1);
  usePendingUserInputAnswers.setState({
    [userInputDraftKey(environmentId, threadId, resolved)]: { first: { customAnswer: "Sent" } },
  });

  // The thread's projection synchronizes with only `pending` left, e.g. after
  // `resolved` was answered on another device while no composer showed it.
  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([
    { id: pending, status: "pending" },
    { id: resolved, status: "resolved", answers: { first: "Sent" } },
  ]);

  expect(store.getComposerDraft(keep)?.prompt).toBe("Answer context");
  expect(store.getComposerDraft(drop)).toBeNull();
  expect(store.getComposerDraft(elsewhere)?.prompt).toBe("Answer context");
  expect(openQuestionAttachmentDraft(threadRef)).toBeNull();
  expect(useQuestionAttachmentPreparation.getState().counts[drop]).toBeUndefined();
  // An answered question's text was sent, so it does not come back as a draft.
  expect(store.getComposerDraft({ environmentId, threadId })).toBeNull();
  expect(usePendingUserInputAnswers.getState()).toEqual({});
});

// Stop cancels an open question; a provider timeout expires it. Neither sends the answer.
it.each(["cancelled"] as const)(
  "returns typed answers and their thread chips to the thread draft when a question is %s",
  (status) => {
    const store = useComposerDraftStore.getState();
    const request = RuntimeRequestId.make("stopped");
    const reference = threadContextRecord(
      { environmentId, threadId: ThreadId.make("reference-thread") },
      "Reference work",
    );
    const answer = `Purple, like ${formatInlineContextReference(threadContextReference(reference))}`;
    store.setPrompt({ environmentId, threadId }, "Earlier draft");
    const questionDraft = questionAttachmentDraftId(environmentId, threadId, request, "first");
    store.setThreadContexts(questionDraft, [reference]);
    store.addFiles(questionDraft, [
      {
        type: "file",
        id: "notes",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        file: new File(["notes"], "notes.txt", { type: "text/plain" }),
      },
    ]);
    const photo = {
      type: "image" as const,
      id: "photo",
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 5,
      previewUrl: "blob:photo",
      file: new File(["photo"], "photo.png", { type: "image/png" }),
    };
    store.addImages(questionDraft, [photo]);
    const savedPhoto = {
      id: "photo",
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 5,
      dataUrl: "data:image/png;base64,cGhvdG8=",
    };
    void store.syncPersistedAttachments(questionDraft, [savedPhoto]);
    usePendingUserInputAnswers.setState({
      [userInputDraftKey(environmentId, threadId, request)]: {
        first: { customAnswer: answer },
        second: { customAnswer: "  " },
        third: { customAnswer: "Also this" },
      },
    });

    makeThreadRequestsResolvedAnnouncer(environmentId, threadId)([{ id: request, status }]);

    expect(store.getComposerDraft({ environmentId, threadId })).toMatchObject({
      prompt: `Earlier draft\n\n${answer}\n\nAlso this`,
      threadContexts: [reference],
      files: [expect.objectContaining({ name: "notes.txt" })],
      images: [expect.objectContaining({ id: "photo" })],
      persistedAttachments: [savedPhoto],
    });
    expect(usePendingUserInputAnswers.getState()).toEqual({});
  },
);

it("persists question voice drafts while pending and stops writing once resolved", () => {
  const request = RuntimeRequestId.make("voice-question");
  const requestKey = userInputDraftKey(environmentId, threadId, request);
  const question = {
    id: "q2",
    options: [{ label: "Option A", value: "a" }],
    initialAnswer: "seed",
  };
  const onOpen = vi.fn();
  trackPendingUserInputRequest(environmentId, threadId, request);
  const draft = createPendingUserInputVoicePersistentDraft({
    environmentId,
    threadId,
    requestId: request,
    question,
    questionIndex: 1,
    onOpen,
  });

  expect(draft.readStoredText()).toBe("seed");
  usePendingUserInputAnswers.setState({
    [requestKey]: { q2: { customAnswer: "", selectedOptionValues: ["a"] } },
  });
  expect(draft.readStoredText()).toBe("");
  draft.commitStoredText("dictated answer");
  expect(usePendingUserInputAnswers.getState()[requestKey]?.q2).toEqual({
    customAnswer: "dictated answer",
  });

  draft.open();
  expect(usePendingUserInputQuestionIndex.getState()[requestKey]).toBe(1);
  expect(onOpen).toHaveBeenCalledOnce();

  makeThreadRequestsResolvedAnnouncer(
    environmentId,
    threadId,
  )([{ id: request, status: "resolved" }]);
  expect(draft.readStoredText()).toBeNull();
  draft.commitStoredText("ignored after resolved announcement");
  expect(usePendingUserInputAnswers.getState()[requestKey]).toBeUndefined();
});
