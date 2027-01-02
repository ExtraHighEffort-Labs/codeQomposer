import {
  type ChatAttachment,
  type KnowledgeNote,
  type ProjectId,
  type ProjectRole,
  resolveStudioRecipient,
  type StudioPost,
  type StudioSendInput,
} from "@t3tools/contracts";

/** A file the host holds, with the ID the draft gave it. */
export interface StudioSentFile {
  readonly draftId: string;
  readonly attachment: ChatAttachment;
}

/** A message as it was last sent. It keeps its ID until it arrives or its content changes. */
export interface StudioAttempt {
  readonly requestId: string;
  readonly content: string;
}

/** Whether a message reaches someone. Files can go out alone, or with only a teammate's name. */
export const canPostToStudio = (
  roles: readonly ProjectRole[],
  text: string,
  targetRoleId: string | undefined,
  hasFiles: boolean,
): boolean => "role" in resolveStudioRecipient(roles, hasFiles ? `${text}\n.` : text, targetRoleId);

/**
 * What to send. An edited or redirected message is a new one, and the same message must not arrive
 * twice. Files count by their draft IDs, because an upload that expired gets a new ID on the host.
 */
export function studioPost({
  projectId,
  draft,
  targetRoleId,
  delivery,
  files,
  newId,
}: {
  readonly projectId: ProjectId;
  readonly draft: {
    readonly text: string;
    readonly notes: readonly Pick<KnowledgeNote, "id">[];
    readonly attempt?: StudioAttempt | undefined;
  };
  readonly targetRoleId: string;
  readonly delivery?: StudioSendInput["delivery"];
  readonly files: readonly StudioSentFile[];
  readonly newId: () => string;
}): { readonly attempt: StudioAttempt; readonly input: StudioSendInput } {
  const text = draft.text.trim();
  const noteIds = draft.notes.map((note) => note.id);
  const content = JSON.stringify([
    text,
    noteIds,
    targetRoleId,
    files.map(({ draftId }) => draftId),
  ]);
  const attempt =
    draft.attempt?.content === content ? draft.attempt : { requestId: newId(), content };
  return {
    attempt,
    input: {
      projectId,
      requestId: attempt.requestId,
      text,
      targetRoleId,
      ...(delivery && { delivery }),
      ...(noteIds.length > 0 && { noteIds }),
      ...(files.length > 0 && { attachments: files.map(({ attachment }) => attachment) }),
    },
  };
}

/** A post in one line: what it says, or the files it is made of. */
export const studioPostLine = (post: Pick<StudioPost, "text" | "attachments">): string =>
  post.text.trim() || (post.attachments ?? []).map(({ name }) => name).join(", ");
