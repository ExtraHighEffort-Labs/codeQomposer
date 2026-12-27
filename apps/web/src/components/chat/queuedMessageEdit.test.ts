import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  environmentContextRecord,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  DraftId,
  queuedRunEditDraftId,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
} from "../../composerDraftStore";
import { readAttachmentUpload, useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import { attachmentContextRecord, responseContextRecord } from "../../lib/composerContextRecords";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import {
  describeDepartedEdits,
  heldQueuedEditDrafts,
  messageReferences,
  prepareQueuedEditAttachments,
  queuedMessageBody,
  recoverQueuedMessageEdit,
  resolveQueuedMessageOutcome,
  restoreQueuedEditDraft,
} from "./queuedMessageEdit";

const environmentId = EnvironmentId.make("remote-environment");
const threadTarget = scopeThreadRef(environmentId, ThreadId.make("thread:edit"));
const editTarget = DraftId.make("queued-edit:test");
const originalModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "original-model",
};
const changedModelSelection = { ...originalModelSelection, model: "changed-model" };
const originalMessage = {
  editTarget,
  threadTarget,
  originalText: "Original message",
  originalReplyTo: null,
};
const reply = responseContextRecord({
  citation: {
    version: 1,
    environmentId,
    threadId: ThreadId.make("thread:edit"),
    messageId: MessageId.make("message:answer"),
    text: "Done.",
    start: 0,
    end: 5,
    prefix: "",
    suffix: "",
  },
  itemId: TurnItemId.make("item:answer"),
  subagents: [],
});
const file: ComposerFileAttachment = {
  type: "file",
  id: "file:report",
  name: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 6,
  file: new File(["report"], "report.pdf", { type: "application/pdf" }),
};
const image: ComposerImageAttachment = {
  type: "image",
  id: "image:screen",
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 5,
  file: new File(["image"], "screen.png", { type: "image/png" }),
  previewUrl: "blob:screen",
};
const uploadedFile = {
  type: "file" as const,
  id: "upload:report",
  name: file.name,
  mimeType: file.mimeType,
  sizeBytes: file.sizeBytes,
};
const thread = threadContextRecord(
  scopeThreadRef(environmentId, ThreadId.make("thread:other")),
  "Other",
);
const machine = environmentContextRecord(EnvironmentId.make("environment-vps"), "vps");

it("lists what a message refers to besides its files, in the order it mentions them", () => {
  const picture = attachmentContextRecord({ attachment: image, attachmentId: "upload:screen" });
  const taken = environmentContextRecord(EnvironmentId.make("environment-old"), "old");
  expect(
    messageReferences({
      text: [machine, picture, thread].map((record) => formatInlineContextReference(record)).join(),
      context: { version: 1, records: [thread, taken, picture, machine] },
    }),
  ).toEqual([machine, thread]);
});

it("keeps the first line's indentation of a queued code fragment", () => {
  const fragment = "  retries: 3\n  timeout: 30";
  expect(queuedMessageBody(`\n${fragment}\n`)).toBe(fragment);
});

describe("queued message file edits", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  });

  it.each([{ images: [image], label: "mixed" }])(
    "preserves a generic file in a $label save",
    async ({ images }) => {
      const attachments = await prepareQueuedEditAttachments({
        existingAttachments: [],
        images,
        files: [file],
        uploadFiles: async () => [uploadedFile],
        readImage: async () => "data:image/png;base64,aW1hZ2U=",
      });
      expect(attachments.at(-1)).toEqual(uploadedFile);
      expect(attachments.length).toBe(images.length + 1);
      if (images.length > 0)
        expect(attachments[0]).toMatchObject({
          type: "image",
          dataUrl: "data:image/png;base64,aW1hZ2U=",
        });
    },
  );

  it("keeps the mentions and reply of a kept edit in the thread draft", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(editTarget, "Edited message");
    store.addThreadContexts(editTarget, [thread]);
    store.addEnvironmentContexts(editTarget, [machine]);
    store.setReplyTo(editTarget, reply);
    const editedPrompt = store.getComposerDraft(editTarget)!.prompt;
    expect(recoverQueuedMessageEdit(originalMessage)).toBe("kept");
    expect(store.getComposerDraft(editTarget)).toBeNull();
    expect(store.getComposerDraft(threadTarget)).toMatchObject({
      prompt: editedPrompt,
      threadContexts: [thread],
      environmentContexts: [machine],
      replyTo: reply,
    });
  });

  it.each([
    {
      edit: "dismissed knowledge note",
      originalReplyTo: null,
      replyTo: null,
      knowledge: {
        environmentId,
        projectId: ProjectId.make("project"),
        selection: { include: [], exclude: ["vault/rules.md"] },
      },
      result: "kept",
    },
    {
      edit: "changed model",
      originalReplyTo: null,
      replyTo: null,
      modelSelection: changedModelSelection,
      result: "kept",
    },
    {
      edit: "unchanged model",
      originalReplyTo: null,
      replyTo: null,
      modelSelection: originalModelSelection,
      result: "clean",
    },
    {
      edit: "added reply",
      originalReplyTo: null,
      replyTo: reply,
      originalText: "",
      result: "kept",
    },
    { edit: "removed reply", originalReplyTo: reply, replyTo: null, result: "kept" },
    {
      edit: "unchanged reply",
      originalReplyTo: reply,
      replyTo: structuredClone(reply),
      result: "clean",
    },
  ])(
    "reports $result for a queued edit with $edit",
    ({
      originalReplyTo,
      replyTo,
      originalText = "Original message",
      modelSelection,
      knowledge,
      result,
    }) => {
      const store = useComposerDraftStore.getState();
      store.setPrompt(editTarget, originalText);
      if (knowledge) store.setKnowledge(editTarget, knowledge);
      store.setReplyTo(editTarget, replyTo);
      if (modelSelection) store.setModelSelection(editTarget, modelSelection, { explicit: true });
      expect(
        recoverQueuedMessageEdit({
          editTarget,
          threadTarget,
          originalText,
          originalReplyTo,
          originalModelSelection,
        }),
      ).toBe(result);
      if (result === "kept" && modelSelection) {
        expect(
          store.getComposerDraft(threadTarget)?.modelSelectionByProvider[modelSelection.instanceId],
        ).toEqual(modelSelection);
      }
      expect(store.getComposerDraft(editTarget)).toBeNull();
      expect(store.getComposerDraft(threadTarget)?.knowledge).toEqual(knowledge);
      expect(store.getComposerDraft(threadTarget)).toEqual(
        result === "kept" ? expect.objectContaining({ prompt: originalText, replyTo }) : null,
      );
    },
  );

  it("sets a changed edit aside beside a separate draft and adds it back on request", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadTarget, "Separate draft");
    store.setPrompt(editTarget, "Edited message");
    store.addFiles(editTarget, [file]);
    useAttachmentUploadStore.setState({
      uploadsByImageId: {
        [file.id]: { status: "ready", environmentId, attachmentId: uploadedFile.id },
      },
    });
    const editedPrompt = store.getComposerDraft(editTarget)!.prompt;
    expect(
      recoverQueuedMessageEdit({
        ...originalMessage,
        originalText: "Original",
        originalModelSelection,
      }),
    ).toBe("aside");
    expect(store.getComposerDraft(threadTarget)?.prompt).toBe("Separate draft");
    expect(store.getComposerDraft(editTarget)).toMatchObject({
      prompt: editedPrompt,
      files: [file],
    });

    restoreQueuedEditDraft(editTarget, threadTarget);
    expect(store.getComposerDraft(threadTarget)?.prompt).toContain("Separate draft\n\nEdited");
    expect(store.getComposerDraft(threadTarget)?.files).toEqual([file]);
    expect(store.getComposerDraft(editTarget)).toBeNull();
    // The composer still needs the upload the edit had staged.
    expect(readAttachmentUpload(file.id)).toBeDefined();
  });

  it("does not offer an edit back when the message left with it", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(editTarget, "Edited message");
    store.setReplyTo(editTarget, reply);
    store.setModelSelection(editTarget, changedModelSelection, { explicit: true });
    expect(
      recoverQueuedMessageEdit({
        ...originalMessage,
        originalModelSelection,
        deliveredText: "Edited message",
        deliveredReplyTo: reply,
        deliveredModelSelection: changedModelSelection,
      }),
    ).toBe("clean");
    expect(store.getComposerDraft(threadTarget)).toBeNull();
  });

  it("restores a set-aside edit to an empty composer with the model it chose", () => {
    const store = useComposerDraftStore.getState();
    const chip = formatInlineContextReference({
      kind: "image",
      contextId: "image_queued-1",
      label: "image.png",
    });
    store.setPrompt(threadTarget, "Separate draft");
    store.setPrompt(editTarget, `Check ${chip} closely`);
    expect(
      recoverQueuedMessageEdit({
        ...originalMessage,
        existingAttachmentContextIds: ["image_queued-1"],
      }),
    ).toBe("aside");
    store.clearComposerContent(threadTarget);
    restoreQueuedEditDraft(editTarget, threadTarget, changedModelSelection);
    expect(store.getComposerDraft(threadTarget)).toMatchObject({
      prompt: "Check closely",
      modelSelectionByProvider: { [changedModelSelection.instanceId]: changedModelSelection },
    });
    expect(store.getComposerDraft(editTarget)).toBeNull();
  });
});

const queuedRun = RunId.make("run:queued");
const messageId = MessageId.make("message:queued");

/** The runs, the edited message and its turn item, as the server leaves them after each exit. */
function projection(input: {
  readonly runs: ReadonlyArray<{
    readonly id: string;
    readonly status: string;
    readonly userMessageId?: string;
    readonly startedAt?: object;
  }>;
  readonly message?: { readonly runId?: string; readonly text?: string } | null;
  readonly item?: { readonly status: string };
}) {
  return {
    ...makeThreadProjectionFixture(),
    runs: input.runs.map((run) => ({ userMessageId: messageId, startedAt: null, ...run })),
    messages:
      input.message === null
        ? []
        : [
            {
              id: messageId,
              runId: queuedRun,
              text: "Sent text",
              attachments: [uploadedFile],
              ...input.message,
            },
          ],
    turnItems: input.item ? [{ type: "user_message", messageId, ...input.item }] : [],
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("messages that leave the queue during an edit", () => {
  const steeredInto = { id: "run:active", status: "running", userMessageId: "message:earlier" };

  it.each([
    ["turn", "starts its own turn", { runs: [{ id: queuedRun, status: "starting" }] }],
    [
      "turn",
      "fails after its turn started",
      { runs: [{ id: queuedRun, status: "failed", startedAt: {} }] },
    ],
    ["failed", "never starts", { runs: [{ id: queuedRun, status: "failed" }] }],
    ["removed", "is cancelled", { runs: [{ id: queuedRun, status: "cancelled" }] }],
    [
      "steer",
      "is steered, which cancels its run too",
      {
        runs: [{ id: queuedRun, status: "cancelled" }, steeredInto],
        message: { runId: "run:active" },
        item: { status: "pending" },
      },
    ],
    [
      "unconfirmed",
      "is steered but stopped before the agent read it",
      {
        runs: [{ id: queuedRun, status: "cancelled" }, steeredInto],
        message: { runId: "run:active" },
        item: { status: "cancelled" },
      },
    ],
    [
      "queued",
      "comes back because the steer was never read",
      {
        runs: [
          { id: queuedRun, status: "cancelled" },
          { id: "run:again", status: "queued" },
        ],
        message: { runId: "run:again" },
      },
    ],
    [
      "unknown",
      "is cancelled before its message loads",
      { runs: [{ id: queuedRun, status: "cancelled" }], message: null },
    ],
    ["unknown", "belongs to a run that is not loaded", { runs: [] }],
  ] as const)("reads %s when the message %s", (outcome, _when, state) => {
    expect(resolveQueuedMessageOutcome(projection(state), { runId: queuedRun, messageId })).toBe(
      outcome,
    );
  });

  it("shows what left, not what the edit opened with", () => {
    const departure = {
      runId: queuedRun,
      messageId,
      text: "Opened text",
      attachments: [],
      removedAttachments: [uploadedFile, { ...uploadedFile, id: "upload:gone" as never }],
      movedToComposer: true,
      modelSelection: null,
    };
    const started = projection({ runs: [{ id: queuedRun, status: "running" }] });
    expect(
      describeDepartedEdits({ projection: started, departures: [departure], heldDrafts: {} }),
    ).toEqual([
      {
        runId: queuedRun,
        outcome: "turn",
        text: "Sent text",
        attachments: [uploadedFile],
        removedAttachments: [uploadedFile],
        unsent: "composer",
      },
    ]);
  });

  it("finds a set-aside edit again after a reload, once its run has left", () => {
    const store = useComposerDraftStore.getState();
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
    const held = (editingRunId: RunId | null = null) =>
      heldQueuedEditDrafts(
        useComposerDraftStore.getState().draftsByThreadKey,
        threadTarget,
        editingRunId,
      );
    const describeHeld = (status: string) =>
      describeDepartedEdits({
        projection: projection({ runs: [{ id: queuedRun, status }] }),
        departures: [],
        heldDrafts: held(),
      });
    const target = queuedRunEditDraftId(threadTarget, queuedRun);
    const longerThread = scopeThreadRef(environmentId, ThreadId.make("thread:edit:child"));
    store.setPrompt(queuedRunEditDraftId(longerThread, queuedRun), "Another thread's edit");

    store.setPrompt(target, "Sent text");
    expect(describeHeld("running")).toEqual([]);
    store.setPrompt(target, "Changed text");
    expect(describeHeld("queued")).toEqual([]);
    expect(describeHeld("running")).toMatchObject([
      {
        runId: queuedRun,
        outcome: "turn",
        text: "Sent text",
        unsent: { text: "Changed text", attachmentNames: [] },
      },
    ]);
    expect(held(queuedRun)).toEqual({});
  });
});
