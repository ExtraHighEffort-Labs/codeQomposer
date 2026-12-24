import {
  normalizeSelectedOptionValues,
  resolvePendingUserInputAnswer,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";

export function questionSummary(
  question: ThreadUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
) {
  const answer = resolvePendingUserInputAnswer(question, draft);
  const attachmentCount = draft?.attachmentCount ?? 0;
  const custom = question.allowCustomAnswer === false ? "" : (draft?.customAnswer ?? "");
  const typed = question.initialAnswer === undefined ? custom.trim() : custom;
  const selections = normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  const text =
    replaceComposerContextReferences(typed, (reference) => reference.label) ||
    selections
      .map(
        (value) =>
          question.options.find((option) => (option.value ?? option.label) === value)?.label,
      )
      .join(", ");
  return {
    text,
    attachmentCount,
    complete: answer !== null,
    skipped: answer !== null && !text && !attachmentCount,
  };
}
