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
  /** The last message sent from here. It keeps its ID until it arrives or its content changes. */
  readonly attempt?: { readonly requestId: string; readonly content: string } | undefined;
  readonly sending?: boolean | undefined;
  /** The composer that sent the message that failed. The room around it shows the reason. */
  readonly failedIn?: object | undefined;
  /** The draft as the last prefill left it, and what it held before. */
  readonly prefilled?: { readonly text: string; readonly body: string } | undefined;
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
    if (draft.text || draft.notes.length > 0 || draft.targetRoleId || draft.sending) {
      next.set(key, draft);
    } else next.delete(key);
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
    onSend,
  }: {
    readonly projectId: ProjectId;
    readonly composer: object;
    /** The role the composer showed as the recipient. */
    readonly targetRoleId: string;
    readonly delivery?: StudioSendInput["delivery"];
    readonly onSend: (input: StudioSendInput) => Promise<boolean>;
  },
): Promise<boolean> {
  const draft = readStudioDraft(key);
  if (draft.sending) return false;
  const text = draft.text.trim();
  const noteIds = draft.notes.map((note) => note.id);
  const content = JSON.stringify([text, noteIds, targetRoleId]);
  // An edited or redirected message is a new one. The same message must not arrive twice.
  const attempt =
    draft.attempt?.content === content ? draft.attempt : { requestId: randomUUID(), content };
  // Sending makes the words the person's own, so a failed message is never replaced.
  save(key, { ...draft, attempt, sending: true, failedIn: undefined, prefilled: undefined });
  const sent = await onSend({
    projectId,
    requestId: attempt.requestId,
    text,
    targetRoleId,
    ...(delivery && { delivery }),
    ...(noteIds.length > 0 && { noteIds }),
  }).catch(() => false);
  const latest = readStudioDraft(key);
  if (!sent) {
    save(key, { ...latest, sending: false, failedIn: composer });
    return false;
  }
  const unchanged = latest.text === draft.text && latest.notes === draft.notes;
  save(key, {
    ...(unchanged ? EMPTY : { text: latest.text, notes: latest.notes }),
    targetRoleId: latest.targetRoleId,
  });
  return true;
}
