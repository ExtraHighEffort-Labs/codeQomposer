import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  useComposerDraftStore,
  type ComposerThreadDraftState,
  type DraftId,
} from "~/composerDraftStore";
import {
  isPullRequestSummaryContext,
  previewAnnotationContextId,
  reviewCommentContextId,
  terminalContextReference,
} from "~/lib/composerContextRecords";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { isTerminalContextExpired } from "~/lib/terminalContext";

export function workspaceReferenceMarkers(
  ids: readonly string[],
  draft: Pick<
    ComposerThreadDraftState,
    "terminalContexts" | "reviewComments" | "previewAnnotations"
  >,
) {
  const markers = new Map<string, string>();
  if (ids.length === 0) return markers;
  const visible = new Set<string>();
  for (const record of draft.reviewComments) {
    if (!isPullRequestSummaryContext(record)) visible.add(reviewCommentContextId(record.id));
  }
  for (const record of draft.previewAnnotations) visible.add(previewAnnotationContextId(record.id));
  for (const record of draft.terminalContexts) {
    if (!isTerminalContextExpired(record)) visible.add(terminalContextReference(record).contextId);
  }
  for (const id of ids) {
    if (!visible.has(id) || markers.has(id)) continue;
    markers.set(
      id,
      markers.size < 26 ? String.fromCharCode(65 + markers.size) : String(markers.size + 1),
    );
  }
  return markers;
}

export function useWorkspaceReferenceMarker(
  target: ScopedThreadRef | DraftId,
  contextId: string | undefined,
) {
  return useComposerDraftStore((state) => {
    if (!contextId) return undefined;
    const draft = state.getComposerDraft(target);
    return (
      draft &&
      workspaceReferenceMarkers(collectInlineContextIds(draft.prompt), draft).get(contextId)
    );
  });
}
