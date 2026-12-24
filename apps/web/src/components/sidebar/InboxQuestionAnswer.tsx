import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import { FileText, ImageIcon, type LucideIcon, Paperclip, RotateCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  composerFileNeedsReattach,
  composerTargetKey,
  useComposerDraftStore,
  useComposerThreadDraft,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
} from "../../composerDraftStore";
import { useAttachmentUploadProgress } from "../../hooks/useAttachmentUploadProgress";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  releaseAttachmentUpload,
  releaseDraftAttachment,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploads";
import { attachmentUploadFailureText } from "../../lib/attachmentUploadState";
import { countQuestionAttachments, questionAttachmentDraftId } from "../../questionAttachments";
import type { PendingUserInput } from "../../session-logic";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import {
  environmentFileUploadLimit,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { serializeComposerImages } from "../chat/composerImagePersistence";
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail";
import { usePreparingComposerImages } from "../chat/preparingComposerImages";
import { useComposerAttachmentIntake } from "../chat/useComposerAttachmentIntake";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "../chat/workspaceFileDrop";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

type Attachment = ComposerImageAttachment | ComposerFileAttachment;

const NO_EDITOR = { current: null };
const NOT_REVERTING = { current: false };

/** The answer's files live in the same draft the chat uses, so each side shows what the other added. */
function useAnswerFiles({
  threadRef: { environmentId, threadId },
  ask,
  question,
  text,
  locked,
  onError,
}: {
  threadRef: ScopedThreadRef;
  ask: PendingUserInput;
  question: ThreadUserInputQuestion;
  text: string;
  locked: boolean;
  onError: (message: string | null) => void;
}) {
  const draftOf = (questionId: string) =>
    questionAttachmentDraftId(environmentId, threadId, ask.requestId, questionId);
  const target = draftOf(question.id);
  const targetKey = composerTargetKey(target);
  const { images, files } = useComposerThreadDraft(target);
  const preparing = usePreparingComposerImages(targetKey);
  const config = useServerConfigs().get(environmentId);
  const { maxFileAttachmentBytes: maxFileBytes, indirectRoute } = environmentFileUploadLimit(
    config ?? null,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const canUpload = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && !!config;
  const addImages = useComposerDraftStore((store) => store.addImages);
  const addFiles = useComposerDraftStore((store) => store.addFiles);
  const removeImage = useComposerDraftStore((store) => store.removeImage);
  const removeFile = useComposerDraftStore((store) => store.removeFile);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- uploads what the draft holds, since the chat that usually does it may not be open
  useEffect(() => {
    if (!canUpload) return;
    for (const attachment of [...images, ...files]) {
      if (
        attachment.type === "file" &&
        (composerFileNeedsReattach(attachment) || attachment.sizeBytes > (maxFileBytes ?? 0))
      )
        continue;
      startAttachmentUpload({ environmentId, image: attachment, draftTarget: target });
    }
  }, [canUpload, environmentId, files, images, maxFileBytes, target]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves attached pictures with the draft so a reload keeps them
  useEffect(() => {
    const store = useComposerDraftStore.getState();
    if (images.length === 0) {
      store.clearPersistedAttachments(target);
      return;
    }
    let stale = false;
    const saved = store.getComposerDraft(target)?.persistedAttachments ?? [];
    void serializeComposerImages(images, saved).then((next) => {
      if (!stale) void store.syncPersistedAttachments(target, next);
    });
    return () => {
      stale = true;
    };
  }, [images, target]);

  const { addComposerAttachments, removeComposerImage, foldPastedText } =
    useComposerAttachmentIntake({
      activeThreadId: threadId,
      activePendingProgress: null,
      activePendingIsResponding: locked,
      pendingUserInputs: [ask],
      supportsQuestionAttachments: canUpload,
      isLiteralPendingAnswer: question.initialAnswer !== undefined,
      projectSelectionRequired: false,
      questionAttachmentTarget: target,
      attachmentTargetKey: targetKey,
      attachmentDraftTarget: target,
      fileStagingLimit: maxFileBytes,
      indirectUploadRoute: indirectRoute,
      promptRef: { current: text },
      composerImagesRef: { current: images },
      composerFilesRef: { current: files },
      composerEditorRef: NO_EDITOR,
      isRevertingCheckpointRef: NOT_REVERTING,
      setThreadError: (_, message) => onError(message),
      countReservedAttachments: () =>
        countQuestionAttachments(ask.questions.map(({ id }) => draftOf(id))),
      addComposerImage: (image) => addImages(target, [image]),
      addComposerImagesToDraft: (next) => addImages(target, next),
      addComposerFilesToDraft: (next) => addFiles(target, next, { appendReference: false }),
      removeComposerImageFromDraft: (id) => {
        releaseAttachmentUpload(id);
        removeImage(target, id);
      },
      // Answers carry their files beside the text, as the chat sends them.
      insertAttachmentReferences: () => false,
    });

  return {
    canUpload,
    preparing: preparing.filter((image) => !image.hidden),
    attached: [...images, ...files],
    add: (next: File[]) => void addComposerAttachments(next),
    foldPastedText,
    cancel: removeComposerImage,
    retry: (attachment: Attachment) =>
      retryAttachmentUpload({ environmentId, image: attachment, draftTarget: target }),
    remove: (attachment: Attachment) => {
      if (attachment.type === "image") {
        removeComposerImage(attachment.id);
        return;
      }
      releaseDraftAttachment(attachment);
      removeFile(target, attachment.id);
    },
  };
}

function AttachedFile({
  name,
  file,
  attachment,
  locked,
  onRetry,
  onRemove,
}: {
  name: string;
  file: File | null;
  /** Missing while the picture is still being prepared. */
  attachment?: Attachment;
  locked: boolean;
  onRetry?: () => void;
  onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = attachment?.id ?? "";
  const upload = useAttachmentUploadStore((store) => store.uploadsByImageId[id]);
  const progress = useAttachmentUploadProgress(id, upload);
  const locale = useFormattingLocale();
  const missing = attachment?.type === "file" && composerFileNeedsReattach(attachment);
  const failed = !missing && upload?.status === "failed";
  const state = !attachment
    ? gt({ context: "attachment status while an image is being processed" })`Preparing`
    : missing
      ? gt`Attach again`
      : failed
        ? attachmentUploadFailureText(upload, m)
        : (progress ?? formatAttachmentSize(attachment.sizeBytes, m, locale));
  return (
    <li data-problem={missing || failed}>
      {file && attachment?.type !== "file" ? (
        <span className="fi-ask-thumb">
          <ComposerImageThumbnail
            file={file}
            alt=""
            className="size-full object-cover"
            fallback={<ImageIcon size={16} aria-hidden />}
          />
        </span>
      ) : (
        <FileText size={16} aria-hidden />
      )}
      <bdi>{name}</bdi>
      <small>{state}</small>
      {failed && (
        <button
          type="button"
          aria-label={gt`Retry upload for ${{ name }}`}
          disabled={locked}
          onClick={onRetry}
        >
          <RotateCw size={14} aria-hidden />
        </button>
      )}
      <button
        type="button"
        aria-label={gt`Remove ${{ name }}`}
        disabled={locked}
        onClick={onRemove}
      >
        <X size={14} aria-hidden />
      </button>
    </li>
  );
}

function PickFiles({
  label,
  icon: Icon,
  accept,
  disabled,
  onPick,
}: {
  label: string;
  icon: LucideIcon;
  accept?: string;
  disabled: boolean;
  onPick: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={accept}
        disabled={disabled}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          onPick(files);
        }}
      />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={label}
              disabled={disabled}
              onClick={() => input.current?.click()}
            />
          }
        >
          <Icon size={17} aria-hidden />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
    </>
  );
}

/** Where one part of a question is answered in the person's own words, with files beside them. */
export function InboxQuestionAnswer({
  threadRef,
  ask,
  question,
  answer,
  locked,
  unsent,
  onChange,
  onError,
}: {
  threadRef: ScopedThreadRef;
  ask: PendingUserInput;
  question: ThreadUserInputQuestion;
  answer: PendingUserInputDraftAnswer | undefined;
  locked: boolean;
  unsent: boolean;
  onChange: (answer: string) => void;
  onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const field = useRef<HTMLTextAreaElement>(null);
  const [dropping, setDropping] = useState(false);
  const value = answer?.customAnswer ?? "";
  const hasOptions = question.options.length > 0;
  const files = useAnswerFiles({ threadRef, ask, question, text: value, locked, onError });
  const drafted = !!value || files.attached.length > 0;
  const drop = makeWorkspaceFileDropHandlers({
    setDragActive: setDropping,
    addFiles: files.add,
    addFolders: () => {},
  });
  const pick = (picked: File[]) => {
    files.add(picked);
    field.current?.focus();
  };
  return (
    <div
      className="cq-ib-reply"
      data-beside={hasOptions}
      data-locked={locked}
      data-dropping={dropping && !locked}
      {...drop}
    >
      {files.attached.length + files.preparing.length > 0 && (
        <ul className="fi-ask-files">
          {files.attached.map((attachment) => (
            <AttachedFile
              key={attachment.id}
              name={attachment.name}
              file={attachment.file}
              attachment={attachment}
              locked={locked}
              onRetry={() => files.retry(attachment)}
              onRemove={() => files.remove(attachment)}
            />
          ))}
          {files.preparing.map((image) => (
            <AttachedFile
              key={image.id}
              name={image.name}
              file={image.file}
              locked={locked}
              onRemove={() => files.cancel(image.id)}
            />
          ))}
        </ul>
      )}
      <div className="cq-ib-write" data-typing={!!value}>
        <textarea
          ref={field}
          dir="auto"
          rows={hasOptions ? 1 : 2}
          aria-label={gt`Your answer`}
          placeholder={
            dropping && !locked
              ? gt`Drop files to attach`
              : hasOptions
                ? gt`Or write your own answer…`
                : gt`Write your own answer…`
          }
          value={value}
          disabled={locked}
          onChange={(event) => onChange(event.currentTarget.value)}
          onPaste={(event) => {
            const { files: pasted } = splitTransferredFiles(event.clipboardData);
            const plainText = event.clipboardData.getData("text/plain");
            const { selectionStart: start, selectionEnd: end } = event.currentTarget;
            if (shouldHandleComposerAttachmentPaste({ files: pasted, plainText })) {
              event.preventDefault();
              files.add(pasted);
            } else if (files.foldPastedText(plainText, false, { start, end }))
              event.preventDefault();
          }}
        />
        <div className="fi-ask-tools">
          <PickFiles
            label={gt`Attach files`}
            icon={Paperclip}
            disabled={locked || !files.canUpload}
            onPick={pick}
          />
          <PickFiles
            label={gt`Attach images`}
            icon={ImageIcon}
            accept="image/*"
            disabled={locked || !files.canUpload}
            onPick={pick}
          />
          {drafted && unsent && <span className="fi-ask-draft">{gt`Unsent draft`}</span>}
          {value && !locked && (
            <button
              type="button"
              aria-label={gt`Clear answer`}
              onClick={() => {
                onChange("");
                field.current?.focus();
              }}
            >
              <X size={16} aria-hidden />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
