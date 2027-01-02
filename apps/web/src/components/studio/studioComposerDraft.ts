import {
  type StudioAttempt,
  studioPost,
  type StudioSentFile,
} from "@t3tools/client-runtime/state/studio-draft";
import type { EnvironmentId, KnowledgeNote, ProjectId, StudioSendInput } from "@t3tools/contracts";
import { create } from "zustand";

import { randomUUID } from "~/lib/utils";

export interface StudioDraftContent {
  readonly text: string;
  readonly notes: readonly KnowledgeNote[];
  /** Who answers messages that open with no mention. It stays chosen after a send. */
  readonly targetRoleId?: string | undefined;
}

interface StudioDraft extends StudioDraftContent {
  readonly attempt?: StudioAttempt | undefined;
  readonly sending?: boolean | undefined;
  /** The send still waits for its files. Taking one out calls it off. */
  readonly uploading?: boolean | undefined;
  /** The composer that sent the message that failed. The room around it shows the reason. */
  readonly failedIn?: object | undefined;
  /** The draft as the last prefill left it, and what it held before. */
  readonly prefilled?: { readonly text: string; readonly body: string } | undefined;
}

/** The files that go with a draft. They are kept apart from it, with the chats' own. */
export interface StudioDraftFiles {
  /** Waits until the host holds them all. `cancelled` when one left the draft meanwhile. */
  readonly collect: () => Promise<readonly StudioSentFile[] | "cancelled" | "failed">;
  /** Takes the files that were sent out of the draft. */
  readonly sent: (draftIds: readonly string[]) => void;
}

const EMPTY: StudioDraft = { text: "", notes: [] };

// Kept outside the composer, which can unmount before the host answers.
const useDrafts = create<ReadonlyMap<string, StudioDraft>>(() => new Map());

export const studioDraftKey = (environmentId: EnvironmentId, projectId: ProjectId) =>
  JSON.stringify([environmentId, projectId]);

export const readStudioDraft = (key: string) => useDrafts.getState().get(key) ?? EMPTY;

export const useStudioDraft = (key: string) => useDrafts((drafts) => drafts.get(key) ?? EMPTY);

function save(key: string, draft: StudioDraft) {
  useDrafts.setState((drafts) => {
    const next = new Map(drafts);
    const { text, notes, targetRoleId, sending, attempt, failedIn } = draft;
    // A message of files alone keeps nothing else here between its tries.
    const unsent = sending || attempt || failedIn;
    if (text || notes.length > 0 || targetRoleId || unsent) next.set(key, draft);
    else next.delete(key);
    return next;
  }, true);
}

export function editStudioDraft(key: string, change: Partial<StudioDraftContent>) {
  save(key, { ...readStudioDraft(key), ...change, failedIn: undefined });
}

/** Chooses who answers without touching the message, a send in flight or why the last one failed. */
export function keepStudioRecipient(key: string, targetRoleId: string) {
  save(key, { ...readStudioDraft(key), targetRoleId });
}

/** Starts the message with `opening`, once, and keeps what the person wrote after it. */
function openWith(opening: string, body: string) {
  if (body.trimStart().startsWith(opening.trim())) return body;
  return body.trim() ? `${opening.trimEnd()} ${body.trimStart()}` : opening;
}

/** Writes `opening` in front of the draft. It takes the place of an earlier one nobody has edited. */
export function prefillStudioDraft(
  key: string,
  opening: string,
  withoutMention: (text: string) => string = (text) => text,
) {
  const draft = readStudioDraft(key);
  const { text: current, prefilled } = draft;
  const untouched = prefilled !== undefined && current.trim() === prefilled.text.trim();
  const body = withoutMention(untouched ? prefilled.body : current);
  const text = openWith(opening, body);
  save(key, { ...draft, text, prefilled: { text, body }, failedIn: undefined });
}

/** One message per project at a time. An answer clears only the draft that was sent. True once sent. */
export async function sendStudioDraft(
  key: string,
  {
    projectId,
    composer,
    targetRoleId,
    delivery,
    files,
    onSend,
  }: {
    readonly projectId: ProjectId;
    readonly composer: object;
    /** The role the composer showed as the recipient. */
    readonly targetRoleId: string;
    readonly delivery?: StudioSendInput["delivery"];
    /** Absent for a message without files. */
    readonly files?: StudioDraftFiles | undefined;
    readonly onSend: (input: StudioSendInput) => Promise<boolean>;
  },
): Promise<boolean> {
  const draft = readStudioDraft(key);
  if (draft.sending) return false;
  // Sending makes the words the person's own, so a failed message is never replaced.
  save(key, {
    ...draft,
    sending: true,
    uploading: files !== undefined,
    failedIn: undefined,
    prefilled: undefined,
  });
  const collected = files ? await files.collect().catch(() => "failed" as const) : [];
  if (typeof collected === "string") {
    save(key, {
      ...readStudioDraft(key),
      sending: false,
      uploading: false,
      failedIn: collected === "failed" ? composer : undefined,
    });
    return false;
  }
  const { attempt, input } = studioPost({
    projectId,
    draft,
    targetRoleId,
    files: collected,
    newId: randomUUID,
    ...(delivery && { delivery }),
  });
  save(key, { ...readStudioDraft(key), attempt, uploading: false });
  const sent = await onSend(input).catch(() => false);
  const latest = readStudioDraft(key);
  if (!sent) {
    save(key, { ...latest, sending: false, failedIn: composer });
    return false;
  }
  files?.sent(collected.map(({ draftId }) => draftId));
  const unchanged = latest.text === draft.text && latest.notes === draft.notes;
  save(key, {
    ...(unchanged ? EMPTY : { text: latest.text, notes: latest.notes }),
    targetRoleId: latest.targetRoleId,
  });
  return true;
}
