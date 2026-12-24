import type { ScopedProjectRef } from "@t3tools/contracts";
import type { ComposerThreadDraftState, DraftSessionState } from "../../composerDraftStore";
import { withCurrentAnnotationLabels } from "../../lib/composerContextRecords";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { planRequestText } from "@t3tools/shared/localNaming";

/** The first line of an unsent message, without the planning command that its composer hides. */
export function draftPromptLine(
  { prompt, previewAnnotations }: Pick<ComposerThreadDraftState, "prompt" | "previewAnnotations">,
  terminalLabels?: ReadonlyMap<string, string>,
): string {
  const text = assistantCitationsToPlainText(
    composerFileLinksToPlainText(
      replaceComposerContextReferences(
        withCurrentAnnotationLabels(planRequestText(prompt) ?? prompt, previewAnnotations),
        (occurrence) =>
          (occurrence.kind === "terminal" && terminalLabels?.get(occurrence.contextId)) ||
          occurrence.label,
      ),
    ),
  );
  return text.trim().split("\n", 1)[0] ?? "";
}

type DraftTarget = Pick<
  DraftSessionState,
  "threadId" | "environmentId" | "projectId" | "createdAt" | "promotedTo"
>;

export function recentProjectDraft(
  sessions: Readonly<Record<string, DraftTarget>>,
  project: ScopedProjectRef,
  currentId: string,
  available: (id: string, session: DraftTarget) => boolean,
) {
  let latest: string | null = null;
  let current: string | null = null;
  for (const [id, session] of Object.entries(sessions)) {
    if (
      session.environmentId !== project.environmentId ||
      session.projectId !== project.projectId ||
      session.promotedTo ||
      !available(id, session)
    )
      continue;
    if (id === currentId) current = id;
    else if (!latest || session.createdAt > sessions[latest]!.createdAt) latest = id;
  }
  return latest ?? current;
}
