import * as Schema from "effect/Schema";

import { isNonBlank, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Where every in-app report goes. Never read from a request, a checkout or the environment. */
export const ISSUE_REPORT_REPOSITORY = "ExtraHighEffort-Labs/codeQomposer";

/** The label of the one field in GitHub's own form, which heads the text it posts. */
export const ISSUE_REPORT_FORM_LABEL = "Report";

/** GitHub refuses longer titles, and bodies past 65,536 characters. */
export const ISSUE_REPORT_TITLE_MAX_LENGTH = 256;
export const ISSUE_REPORT_BODY_MAX_LENGTH = 60_000;

/** The login a report would be posted as; null when the server has no GitHub access for it. */
export const IssueReportAccount = Schema.Struct({
  account: Schema.NullOr(TrimmedNonEmptyString),
});
export type IssueReportAccount = typeof IssueReportAccount.Type;

export const IssueReportInput = Schema.Struct({
  /** Made by the client once per draft, so a retry finds the issue an earlier attempt created. */
  reportId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** The login the preview named. The server refuses to post as anyone else. */
  account: TrimmedNonEmptyString,
  // Not trimmed: GitHub gets exactly what the preview showed.
  title: Schema.String.check(isNonBlank, Schema.isMaxLength(ISSUE_REPORT_TITLE_MAX_LENGTH)),
  body: Schema.String.check(isNonBlank, Schema.isMaxLength(ISSUE_REPORT_BODY_MAX_LENGTH)),
});
export type IssueReportInput = typeof IssueReportInput.Type;

export const IssueReportResult = Schema.Struct({ url: TrimmedNonEmptyString });
export type IssueReportResult = typeof IssueReportResult.Type;

export const IssueReportFailure = Schema.Literals([
  "signed-out",
  "account-changed",
  /** The account may not open issues there. */
  "refused",
  /** The report was sent and GitHub never answered, so the issue may exist. */
  "unconfirmed",
  /** An earlier wording under the same report id is already an issue, at `url`. */
  "already-posted",
  /** Nothing was posted. */
  "failed",
]);
export type IssueReportFailure = typeof IssueReportFailure.Type;

export class IssueReportError extends Schema.TaggedError<IssueReportError>()("IssueReportError", {
  reason: IssueReportFailure,
  detail: Schema.String,
  url: Schema.optional(Schema.String),
}) {
  override get message(): string {
    return this.detail;
  }
}
