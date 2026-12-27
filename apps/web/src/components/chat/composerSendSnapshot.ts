import type {
  EnvironmentContextRecord,
  PreviewAnnotationPayload,
  ResponseContextRecord,
  ThreadContextRecord,
} from "@t3tools/contracts";
import { SLASH_COMMAND_PATTERN, trimMessageText } from "@t3tools/shared/model";
import type {
  ComposerFileAttachment,
  ComposerImageAttachment,
  ComposerKnowledge,
  ComposerTickets,
} from "../../composerDraftStore";
import { terminalContextReference } from "../../lib/composerContextRecords";
import { removeInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type { TerminalContextDraft } from "../../lib/terminalContext";
import type { ReviewCommentContext } from "../../reviewCommentContext";

/** What the composer held when the user pressed send, after a direct annotation merged in. */
export interface ComposerSendContents {
  readonly prompt: string;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly terminalContexts: ReadonlyArray<TerminalContextDraft>;
  readonly sendableTerminalContexts: ReadonlyArray<TerminalContextDraft>;
  readonly previewAnnotations: ReadonlyArray<PreviewAnnotationPayload>;
  readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly environmentContexts: ReadonlyArray<EnvironmentContextRecord>;
  readonly knowledge?: ComposerKnowledge | undefined;
  readonly tickets?: ComposerTickets | undefined;
  /** The response the message replies to. `prompt` already leads with its reference. */
  readonly replyTo: ResponseContextRecord | null;
}

/**
 * Copies the composer contents a send dispatches, so a failed send can put the
 * same draft back. Terminal contexts that lost their text are dropped from both
 * the contexts and the prompt's inline references.
 */
export function snapshotComposerSend(contents: ComposerSendContents) {
  const images = [...contents.images];
  const files = [...contents.files];
  const terminalContexts = [...contents.sendableTerminalContexts];
  const messageText = trimMessageText(
    contents.terminalContexts
      .filter((context) => !terminalContexts.includes(context))
      .reduce(
        (text, context) =>
          removeInlineContextReference(text, terminalContextReference(context).contextId).prompt,
        contents.prompt,
      ),
  );
  return {
    images,
    files,
    attachments: [...images, ...files],
    terminalContexts,
    previewAnnotations: [...contents.previewAnnotations],
    reviewComments: [...contents.reviewComments],
    threadContexts: [...contents.threadContexts],
    environmentContexts: [...contents.environmentContexts],
    knowledge: contents.knowledge,
    ...(contents.tickets && !SLASH_COMMAND_PATTERN.test(messageText.trimStart())
      ? { tickets: contents.tickets }
      : {}),
    replyTo: contents.replyTo,
    messageText,
    /** What a failed send puts back in the composer: the reply returns above it, not in the text. */
    draftText: contents.replyTo
      ? trimMessageText(
          removeInlineContextReference(messageText, contents.replyTo.contextId).prompt,
        )
      : messageText,
  };
}

export type ComposerSendSnapshot = ReturnType<typeof snapshotComposerSend>;

export function cloneComposerImageForRetry(
  image: ComposerImageAttachment,
): ComposerImageAttachment {
  if (typeof URL === "undefined" || !image.previewUrl.startsWith("blob:")) {
    return image;
  }
  try {
    return {
      ...image,
      previewUrl: URL.createObjectURL(image.file),
    };
  } catch {
    return image;
  }
}
