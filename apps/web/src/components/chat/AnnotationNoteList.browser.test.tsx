import "~/index.css";

import { EnvironmentId } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  type ComposerImageAttachment,
  composerTargetKey,
  DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { readAttachmentUpload, setUploadState } from "../../lib/attachmentUploadQueue";
import {
  buildMessageContext,
  previewAnnotationContextId,
  withCurrentAnnotationLabels,
} from "../../lib/composerContextRecords";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import {
  ComposerContextActionsContext,
  composerContextRecordsFromDraft,
} from "../composerContextPresentation";
import {
  type ComposerPromptEditorHandle,
  ComposerPromptEditorTiptap,
} from "../ComposerPromptEditorTiptap";
import type { FeedbackDraft } from "../preview/feedbackTypes";
import { prepareFeedback } from "../preview/prepareFeedback";
import {
  type AnnotationNoteActions,
  editAnnotationNote,
  removeAnnotationNote,
} from "./annotationNotes";
import { pendingDraftWork } from "./pendingDraftWork";
import { WorkspaceDraftContext } from "./WorkspaceDraftContext";

const environmentId = EnvironmentId.make("desk");
const NOTES = { east: "Move the east label up", west: "Darken the west label", hidden: "Private" };

function review(id: string, shared: readonly (keyof typeof NOTES)[]): FeedbackDraft {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 240;
  const ctx = canvas.getContext("2d")!;
  const fade = ctx.createLinearGradient(0, 0, 320, 240);
  fade.addColorStop(0, "#1d6b52");
  fade.addColorStop(1, "#f3d9a4");
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 320, 240);
  return {
    id,
    frame: {
      runtimeTabId: "tab",
      url: "http://localhost:5173/",
      title: "Ticket",
      src: canvas.toDataURL("image/png"),
      width: 320,
      height: 240,
    },
    versionId: "v3",
    versionNumber: 3,
    tabId: null,
    capturedAt: "2026-12-20T10:00:00.000Z",
    hints: { elements: [], fields: [] },
    pins: (["east", "hidden", "west"] as const).map((pin, index) => ({
      id: pin,
      x: 0.25 * (index + 1),
      y: 0.5,
      note: NOTES[pin],
      hidden: !shared.includes(pin),
      element: null,
    })),
    masks: [],
    hideSensitive: true,
    includeAddress: true,
    includeElements: true,
  };
}

const receipt: ComposerImageAttachment = {
  type: "image",
  id: "receipt",
  name: "receipt.png",
  mimeType: "image/png",
  sizeBytes: 3,
  previewUrl: "data:image/png;base64,AAAA",
  file: new File(["png"], "receipt.png", { type: "image/png" }),
};

/** The composer's own chip and draft row over a real draft holding text, a picture and a review. */
async function setup(name: string) {
  const store = useComposerDraftStore.getState();
  const target = DraftId.make(name);
  const { annotation, attachment } = await prepareFeedback(review(name, ["east", "west"]));
  store.setPrompt(target, "Ticket memo");
  store.addImages(target, [receipt, attachment]);
  store.addPreviewAnnotation(target, annotation, { insertAtCaret: false });
  await store.syncPersistedAttachments(
    target,
    [receipt, attachment].map(({ id, name, mimeType, sizeBytes, previewUrl }) => ({
      id,
      name,
      mimeType,
      sizeBytes,
      dataUrl: previewUrl,
    })),
  );
  const draft = () => useComposerDraftStore.getState().getComposerDraft(target)!;
  function Composer() {
    const current = useComposerDraftStore((state) => state.getComposerDraft(target))!;
    const [cursor, setCursor] = useState(0);
    const editorRef = useRef<ComposerPromptEditorHandle>(null);
    const records = composerContextRecordsFromDraft(current);
    const annotationNotes: AnnotationNoteActions = {
      disabled: false,
      edit: (id, note, text) => editAnnotationNote(target, id, note, text),
      remove: async (id, note) => {
        const undo = await removeAnnotationNote(target, id, note);
        if (!undo) store.removePreviewAnnotation(target, id);
        return undo;
      },
    };
    return (
      <>
        <WorkspaceDraftContext
          markers={
            new Map(
              current.previewAnnotations.map(({ id }) => [previewAnnotationContextId(id), "A"]),
            )
          }
          records={records}
          noteActions={annotationNotes}
          onRemove={() => {}}
          onOpenFile={() => {}}
        />
        <ComposerContextActionsContext
          value={{
            environmentId,
            expandImage: () => {},
            expandVideo: () => {},
            openFile: () => {},
            openMention: () => {},
            openPullRequest: () => {},
            annotationNotes,
          }}
        >
          <ComposerPromptEditorTiptap
            editorRef={editorRef}
            value={current.prompt}
            cursor={cursor}
            contextRecords={records}
            skills={[]}
            richTextEnabled={false}
            disabled={false}
            placeholder=""
            onChange={(value, next) => {
              store.setPrompt(target, value);
              setCursor(next);
            }}
            onPaste={() => {}}
          />
        </ComposerContextActionsContext>
      </>
    );
  }
  const sentToAgent = () => {
    const { prompt, previewAnnotations, images } = draft();
    return projectComposerContextForProvider({
      text: withCurrentAnnotationLabels(prompt, previewAnnotations),
      records: buildMessageContext({
        terminalContexts: [],
        reviewComments: [],
        previewAnnotations,
        threadContexts: [],
        environmentContexts: [],
        attachments: images.map((attachment) => ({ attachment, attachmentId: attachment.id })),
      })!.records,
    });
  };
  return { target, draft, sentToAgent, Composer, original: attachment };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });

it("edits and removes one note of a review while the rest of the draft stays", async () => {
  const { target, draft, sentToAgent, Composer, original } = await setup("two-notes");
  using began = vi.spyOn(pendingDraftWork, "begin");
  await using screen = await render(<Composer />);
  await screen.getByRole("button", { name: /^Preview annotation, .*Show details$/ }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();

  await button("Edit note 2").click();
  const note = page.getByRole("textbox", { name: "Note 2" });
  await expect.element(note).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}and widen it");
  expect(draft().previewAnnotations[0]!.comment).toContain("Darken the west label\nand widen it");
  await userEvent.keyboard("{Escape}");
  expect(draft().previewAnnotations[0]!.comment).not.toContain("widen");
  await expect.element(button("Edit note 2")).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  await note.fill("Soften the west label");
  await userEvent.keyboard("{Enter}");
  await expect.element(button("Edit note 2")).toHaveFocus();
  expect(sentToAgent()).toContain("Soften the west label");
  expect(sentToAgent()).not.toContain("Darken");
  expect(draft().images[1]).toBe(original);

  setUploadState("two-notes", { status: "ready", environmentId, attachmentId: "old-picture" });
  await button("Remove note 1").click();
  expect(began).toHaveBeenCalledWith(composerTargetKey(target));
  await expect.element(button("Undo")).toHaveFocus();
  expect(pendingDraftWork.has(composerTargetKey(target))).toBe(false);
  await expect
    .element(page.getByRole("dialog").getByRole("listitem"))
    .toMatchTextContent(/Soften the west label/);

  const only = await prepareFeedback(review("two-notes", ["west"]));
  const [kept, picture] = draft().images;
  expect(kept).toBe(receipt);
  expect(picture!.previewUrl).toBe(only.attachment.previewUrl);
  expect(draft().persistedAttachments.map(({ dataUrl }) => dataUrl)).toEqual([
    receipt.previewUrl,
    only.attachment.previewUrl,
  ]);
  expect(readAttachmentUpload("two-notes")).toBeUndefined();
  expect(draft().prompt).toMatch(/^Ticket memo /);
  expect(sentToAgent().match(/Soften the west label/g)).toHaveLength(2);
  expect(sentToAgent()).not.toMatch(/east|Private/);
  expect(sentToAgent()).not.toContain("#2");

  await button("Undo").click();
  await expect.element(button("Edit note 1")).toHaveFocus();
  expect(draft().images[1]).toBe(original);
  expect(draft().persistedAttachments[1]!.dataUrl).toBe(original.previewUrl);
  expect(draft().previewAnnotations[0]!.regions.map(({ id }) => id)).toEqual(["east", "west"]);
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("takes the picture and reference out with the last note", async () => {
  const { draft, Composer } = await setup("last-note");
  await using screen = await render(<Composer />);
  await screen.getByRole("button", { name: /^Preview annotation, .*Show details$/ }).click();
  await button("Remove note 2").click();
  await expect.element(button("Undo")).toBeVisible();
  await button("Remove note 1").click();

  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(draft()).toMatchObject({
    prompt: "Ticket memo",
    previewAnnotations: [],
    images: [receipt],
  });
  expect(draft().persistedAttachments.map(({ id }) => id)).toEqual(["receipt"]);
  expect(collectInlineContextIds(draft().prompt)).toEqual([]);
});

it("says why a note stays when its pin cannot come off the picture", async () => {
  const { draft, Composer } = await setup("unreadable");
  const [annotation] = draft().previewAnnotations;
  useComposerDraftStore
    .getState()
    .replacePreviewAnnotation(DraftId.make("unreadable"), annotation!, annotation!, {
      image: { ...receipt, id: "unreadable" },
      dataUrl: receipt.previewUrl,
    });
  await using screen = await render(<Composer />);
  await screen.getByRole("button", { name: /^Preview annotation, .*Show details$/ }).click();
  await button("Remove note 1").click();
  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent(/can’t be taken off the picture/);
  await expect.element(button("Remove note 1")).toHaveFocus();
  expect(draft().previewAnnotations[0]!.regions).toHaveLength(2);
});
