import type { ScopedProjectRef } from "@t3tools/contracts";
import { isTriagePrompt } from "@t3tools/shared/triagePrompt";
import { useGT } from "gt-react";
import { BugIcon, CompassIcon, FileDiffIcon } from "lucide-react";
import { useComposerDraftStore, type DraftId } from "../../composerDraftStore";
import { DraftRecovery } from "./DraftConversations";

export function DraftHeroActions({
  draftId,
  project,
  scratch,
  hasChanges,
  onInsert,
  onFocus,
}: {
  draftId: DraftId;
  project: ScopedProjectRef;
  scratch: boolean;
  hasChanges: boolean;
  onInsert: ((text: string) => boolean) | undefined;
  onFocus: () => void;
}) {
  const gt = useGT();
  const session = useComposerDraftStore((state) => state.draftThreadsByThreadKey[draftId]);
  const triage = useComposerDraftStore(
    (state) => scratch && isTriagePrompt(state.draftsByThreadKey[draftId]?.prompt ?? ""),
  );
  if (
    !session ||
    session.promotedTo ||
    triage ||
    session.environmentId !== project.environmentId ||
    session.projectId !== project.projectId
  )
    return null;
  const insert = (text: string) => {
    const store = useComposerDraftStore.getState();
    const active = store.getDraftSession(draftId);
    if (
      !active ||
      active.promotedTo ||
      active.environmentId !== project.environmentId ||
      active.projectId !== project.projectId
    )
      return;
    const current = store.getComposerDraft(draftId)?.prompt ?? "";
    if (current.trimEnd().endsWith(text.trimEnd())) return onFocus();
    onInsert?.(current.trim() ? "\n\n" + text : text);
  };
  return (
    <div data-draft-actions="">
      {onInsert && !scratch && (
        <div data-draft-starters="">
          {hasChanges && !(session.envMode === "worktree" && !session.worktreePath) && (
            <button
              type="button"
              onClick={() => insert(gt`Review the local changes for bugs and missing tests.`)}
            >
              <FileDiffIcon aria-hidden />
              {gt`Review changes`}
            </button>
          )}
          <button
            type="button"
            onClick={() => insert(gt`Help me diagnose and fix this issue.` + "\n")}
          >
            <BugIcon aria-hidden />
            {gt`Fix an issue`}
          </button>
          <button
            type="button"
            onClick={() => insert(gt`Walk me through this codebase and show me where to start.`)}
          >
            <CompassIcon aria-hidden />
            {gt`Explore codebase`}
          </button>
        </div>
      )}
      <DraftRecovery project={project} draftId={draftId} onFocus={onFocus} />
    </div>
  );
}
