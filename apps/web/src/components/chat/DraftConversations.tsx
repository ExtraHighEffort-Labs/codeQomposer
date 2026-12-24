import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import { ArrowRightIcon, CheckIcon, FilePenLineIcon } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import {
  composerDraftHasUserContent,
  DraftId,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
  type ComposerThreadDraftState,
} from "../../composerDraftStore";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { toastManager } from "../ui/toast";
import { draftPromptLine, recentProjectDraft } from "./DraftConversations.logic";

function draftPreview(composer: ComposerThreadDraftState, gt: ReturnType<typeof useGT>) {
  const line = draftPromptLine(composer);
  if (line) return line;
  const count =
    Math.max(composer.images.length, composer.persistedAttachments.length) +
    composer.files.length +
    composer.terminalContexts.length +
    composer.previewAnnotations.length +
    composer.reviewComments.length +
    composer.threadContexts.length +
    composer.environmentContexts.length;
  return count
    ? gt`${plural(
        { count },
        {
          one: part`${n} attachment`,
          other: part`${n} attachments`,
        },
      )}`
    : gt`Unsent draft`;
}

function recoverableDraft(
  state: ReturnType<typeof useComposerDraftStore.getState>,
  project: ScopedProjectRef,
  draftId: DraftId,
) {
  return recentProjectDraft(
    state.draftThreadsByThreadKey,
    project,
    draftId,
    (id, session) =>
      composerDraftHasUserContent(state.draftsByThreadKey[id]) &&
      !state.backgroundSubmissionThreadKeys[
        scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId))
      ],
  );
}

export function DraftRecovery({
  project,
  draftId,
  onFocus,
}: {
  project: ScopedProjectRef;
  draftId: DraftId;
  onFocus: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const recent = useComposerDraftStore(
    useShallow((state) => {
      const id = recoverableDraft(state, project, draftId);
      if (!id) return null;
      const session = state.draftThreadsByThreadKey[id];
      const composer = state.draftsByThreadKey[id];
      return session && composer
        ? {
            id: DraftId.make(id),
            branch: session.branch,
            threadId: session.threadId,
            preview: id === draftId ? null : draftPreview(composer, gt),
          }
        : null;
    }),
  );
  if (!recent) return null;
  const current = recent.id === draftId;
  const resume = () => {
    const state = useComposerDraftStore.getState();
    if (
      resolveLiveComposerDraftTarget(recent.id) !== recent.id ||
      state.draftThreadsByThreadKey[recent.id]?.threadId !== recent.threadId ||
      recoverableDraft(state, project, draftId) !== recent.id
    ) {
      toastManager.add({ type: "warning", title: gt`This draft is no longer available.` });
      return;
    }
    if (current) return onFocus();
    useThreadSelectionStore.getState().clearSelection();
    void navigate({ to: "/draft/$draftId", params: { draftId: recent.id } }).catch(() =>
      toastManager.add({ type: "error", title: gt`Could not open a thread` }),
    );
  };
  return (
    <button
      type="button"
      data-draft-recovery=""
      data-action="draft.restore"
      data-focus-key={`c01-recent-draft:${recent.id}`}
      onClick={resume}
    >
      <span>
        <span data-draft-caption="">
          <FilePenLineIcon aria-hidden />
          {current ? gt`Unsent draft` : gt`Recent draft`}
          {recent.branch && <bdi>{recent.branch}</bdi>}
        </span>
        {recent.preview && <strong dir="auto">{recent.preview}</strong>}
      </span>
      <span>
        {current ? (
          <>
            {gt`In composer`}
            <CheckIcon aria-hidden />
          </>
        ) : (
          <>
            {gt`Resume`}
            <ArrowRightIcon aria-hidden />
          </>
        )}
      </span>
    </button>
  );
}
