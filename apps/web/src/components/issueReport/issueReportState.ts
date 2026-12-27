import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { toastManager } from "../ui/toast";

export const issueReportOpenAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("issue-report:open"),
);

let undoToast: string | null = null;

export const openIssueReport = () => {
  // Undoing now would overwrite whatever is typed next.
  if (undoToast !== null) toastManager.close(undoToast);
  undoToast = null;
  appAtomRegistry.set(issueReportOpenAtom, true);
};
export const closeIssueReport = () => appAtomRegistry.set(issueReportOpenAtom, false);

/** A post whose outcome is unknown: who sent what, and through which server. */
const IssueReportAttempt = Schema.Struct({
  environmentId: EnvironmentId,
  account: Schema.String,
  title: Schema.String,
  body: Schema.String,
});

const IssueReportDraft = Schema.Struct({
  /** Kept until the draft is gone, so every retry of it is one report to the server. */
  id: Schema.String,
  title: Schema.String,
  happened: Schema.String,
  steps: Schema.String,
  diagnostics: Schema.Boolean,
  /** GitHub's own form was opened with it, which says nothing about whether it was posted. */
  openedOnGitHub: Schema.Boolean,
  /** Set before sending, and kept until something shows whether the report was posted. */
  attempt: Schema.NullOr(IssueReportAttempt),
});
export type IssueReportDraft = typeof IssueReportDraft.Type;

const DRAFT_STORAGE_KEY = "t3code:issue-report-draft:v1";
const StoredDraft = Schema.NullOr(IssueReportDraft);

export const readIssueReportDraft = (): IssueReportDraft =>
  readLocalStorageValue(DRAFT_STORAGE_KEY, null, StoredDraft) ?? {
    id: randomUUID(),
    title: "",
    happened: "",
    steps: "",
    diagnostics: true,
    openedOnGitHub: false,
    attempt: null,
  };

export const writeIssueReportDraft = (draft: IssueReportDraft | null) =>
  writeLocalStorageValue(DRAFT_STORAGE_KEY, draft, null, StoredDraft, { keepRejected: true });

/** Clears the draft and closes the form, with a way back. */
export function discardIssueReport(
  draft: IssueReportDraft,
  text: { readonly title: string; readonly undo: string },
) {
  writeIssueReportDraft(null);
  closeIssueReport();
  undoToast = toastManager.add({
    type: "success",
    title: text.title,
    timeout: 10_000,
    actionProps: {
      children: text.undo,
      onClick: () => {
        writeIssueReportDraft(draft);
        openIssueReport();
      },
    },
  });
}
