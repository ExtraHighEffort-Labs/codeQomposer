import type { EnvironmentId, KnowledgeNote, ProjectId, StudioSendInput } from "@t3tools/contracts";
import { create } from "zustand";

import { randomUUID } from "~/lib/utils";

export interface StudioDraftContent {
  readonly text: string;
  readonly notes: readonly KnowledgeNote[];
}

interface StudioDraft extends StudioDraftContent {
  /** The last message sent from here. It keeps its ID until it arrives or its content changes. */
  readonly attempt?: { readonly requestId: string; readonly content: string } | undefined;
  readonly sending?: boolean | undefined;
  /** The composer that sent the message that failed. The room around it shows the reason. */
  readonly failedIn?: object | undefined;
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
    if (draft.text || draft.notes.length > 0 || draft.sending) next.set(key, draft);
    else next.delete(key);
    return next;
  }, true);
}

export function editStudioDraft(key: string, change: Partial<StudioDraftContent>) {
  save(key, { ...readStudioDraft(key), ...change, failedIn: undefined });
}

/** One message per project at a time. An answer clears only the draft that was sent. */
export async function sendStudioDraft(
  key: string,
  {
    projectId,
    composer,
    onSend,
  }: {
    readonly projectId: ProjectId;
    readonly composer: object;
    readonly onSend: (input: StudioSendInput) => Promise<boolean>;
  },
) {
  const draft = readStudioDraft(key);
  if (draft.sending) return;
  const text = draft.text.trim();
  const noteIds = draft.notes.map((note) => note.id);
  const content = JSON.stringify([text, noteIds]);
  // An edited message is a new one. The same message must not arrive twice.
  const attempt =
    draft.attempt?.content === content ? draft.attempt : { requestId: randomUUID(), content };
  save(key, { ...draft, attempt, sending: true, failedIn: undefined });
  const sent = await onSend({
    projectId,
    requestId: attempt.requestId,
    text,
    ...(noteIds.length > 0 && { noteIds }),
  }).catch(() => false);
  const latest = readStudioDraft(key);
  if (!sent) return save(key, { ...latest, sending: false, failedIn: composer });
  const unchanged = latest.text === draft.text && latest.notes === draft.notes;
  save(key, unchanged ? EMPTY : { text: latest.text, notes: latest.notes });
}
