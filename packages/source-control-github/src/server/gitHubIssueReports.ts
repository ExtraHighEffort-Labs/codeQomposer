import {
  ISSUE_REPORT_FORM_LABEL,
  ISSUE_REPORT_REPOSITORY,
  IssueReportError,
  type IssueReportInput,
} from "@t3tools/contracts";
import type { SourceControlIssueReports } from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as GitHubAppAccess from "./GitHubAppAccess.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const HOST = "github.com";
const REMEMBERED_REPORTS = 200;

const decodeViewer = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ login: Schema.String })),
);
const decodeCreated = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ number: Schema.Int })),
);
const decodeRecent = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        number: Schema.Int,
        title: Schema.String,
        body: Schema.NullOr(Schema.String),
      }),
    ),
  ),
);

const issueUrl = (number: number) => `https://${HOST}/${ISSUE_REPORT_REPOSITORY}/issues/${number}`;

interface SentReport extends IssueReportInput {
  readonly url?: string;
}

const sameText = (left: string, right: string) =>
  left.replaceAll("\r\n", "\n").trim() === right.replaceAll("\r\n", "\n").trim();

/** Whether an issue is this report, posted here or through GitHub's own form. */
const isReport = (
  issue: { readonly title: string; readonly body: string | null },
  report: IssueReportInput,
) =>
  sameText(issue.title, report.title) &&
  [report.body, `### ${ISSUE_REPORT_FORM_LABEL}\n\n${report.body}`].some((body) =>
    sameText(issue.body ?? "", body),
  );

const failure = (reason: IssueReportError["reason"], detail: string) =>
  new IssueReportError({ reason, detail });

/** Why GitHub did not take a request it answered, or one that was never the post itself. */
function refusal(error: GitHubRequestPolicy.GitHubApiError): IssueReportError {
  switch (error._tag) {
    case "GitHubApiAuthenticationError":
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
      return failure("signed-out", "GitHub is not connected on this server.");
    case "GitHubApiNotFoundError":
      return failure("refused", "This GitHub account cannot open issues there.");
    case "GitHubApiResponseError":
      return error.status === 403 || error.status === 410
        ? failure("refused", "This GitHub account cannot open issues there.")
        : failure("failed", error.message);
    default:
      return failure("failed", error.message);
  }
}

/** Past this point GitHub may have opened the issue, whatever the answer looked like. */
const unconfirmed = () =>
  failure("unconfirmed", "GitHub did not confirm the report, so it may or may not be posted.");

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const appAccess = yield* GitHubAppAccess.GitHubAppAccess;
  const scope = yield* Scope.Scope;
  // One post at a time, so a second click or a reconnect meets the first one's result.
  const posting = yield* Semaphore.make(1);
  /** The text last sent for each report, and its issue once GitHub confirmed one. */
  const sent = new Map<string, SentReport>();
  const remember = (report: SentReport) => {
    sent.set(report.reportId, report);
    if (sent.size > REMEMBERED_REPORTS) sent.delete(sent.keys().next().value!);
  };

  /** The credential that can post, pinned so the login checked is the login that posts. */
  const poster = Effect.gen(function* () {
    const held = yield* appAccess.credentialFor(HOST, ISSUE_REPORT_REPOSITORY);
    // An app sign-in posts only where the app is installed, which is rarely this repository.
    if (
      held.source === "app" &&
      (yield* appAccess.reach(HOST, ISSUE_REPORT_REPOSITORY)) !== "covered"
    ) {
      return yield* failure("refused", "This GitHub sign-in cannot open issues there.");
    }
    const pinned = {
      host: HOST,
      token: held.token,
      credentialFingerprint: held.fingerprint,
      ...(held.source === undefined ? {} : { source: held.source }),
    };
    const response = yield* api
      .rest({ host: HOST, operation: "issueReportAccount", path: "user", allowReserve: true })
      .pipe(Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, pinned));
    const { login } = yield* decodeViewer(response.body).pipe(
      Effect.mapError(() => failure("failed", "GitHub did not say which account this is.")),
    );
    return { pinned, login };
  }).pipe(Effect.mapError((error) => (error._tag === "IssueReportError" ? error : refusal(error))));

  const recentIssues = Effect.fn("GitHubIssueReports.recentIssues")(function* (creator: string) {
    const query = new URLSearchParams({
      creator,
      state: "all",
      sort: "created",
      direction: "desc",
      per_page: "30",
    });
    const response = yield* api
      .rest({
        host: HOST,
        operation: "recentIssueReports",
        path: `repos/${ISSUE_REPORT_REPOSITORY}/issues?${query}`,
        allowReserve: true,
      })
      .pipe(Effect.mapError(refusal));
    return yield* decodeRecent(response.body).pipe(
      Effect.mapError(() => failure("failed", "GitHub's list of issues could not be read.")),
    );
  });

  const create = Effect.fn("GitHubIssueReports.create")(function* (input: IssueReportInput) {
    const response = yield* api
      .rest({
        host: HOST,
        operation: "createIssueReport",
        method: "POST",
        path: `repos/${ISSUE_REPORT_REPOSITORY}/issues`,
        body: { title: input.title, body: input.body },
        allowReserve: true,
      })
      .pipe(
        Effect.mapError((error) =>
          error._tag === "GitHubApiRequestError" ||
          (error._tag === "GitHubApiResponseError" && error.status >= 500)
            ? unconfirmed()
            : refusal(error),
        ),
      );
    return yield* decodeCreated(response.body).pipe(Effect.mapError(unconfirmed));
  });

  /** The issue of `report` as an answer to `input`, which may have been reworded since. */
  const settle = (report: IssueReportInput, url: string, input: IssueReportInput) => {
    remember({ ...report, url });
    return sameText(report.title, input.title) && sameText(report.body, input.body)
      ? Effect.succeed({ url })
      : Effect.fail(
          new IssueReportError({
            reason: "already-posted",
            detail: "An earlier version of this report is already posted.",
            url,
          }),
        );
  };

  const post = Effect.fn("GitHubIssueReports.post")(function* (input: IssueReportInput) {
    const earlier = sent.get(input.reportId);
    if (earlier?.url !== undefined) return yield* settle(earlier, earlier.url, input);
    const { pinned, login } = yield* poster;
    if (login !== input.account) {
      return yield* failure("account-changed", "The connected GitHub account changed.");
    }
    return yield* Effect.gen(function* () {
      // Always looked up first: after a restart or a lost answer nothing here knows of the issue.
      const recent = yield* recentIssues(login);
      for (const report of earlier === undefined ? [input] : [earlier, input]) {
        const found = recent.find((issue) => isReport(issue, report));
        if (found !== undefined) return yield* settle(report, issueUrl(found.number), input);
      }
      remember(input);
      const { number } = yield* create(input);
      return yield* settle(input, issueUrl(number), input);
    }).pipe(Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, pinned));
  });

  return {
    account: poster.pipe(
      Effect.map(({ login }): string | null => login),
      Effect.catchIf(
        (error) => error.reason === "signed-out",
        () => Effect.succeed(null),
      ),
    ),
    // Forked so a client that drops mid-post cannot abort it and leave the outcome unknown.
    submit: (input) =>
      posting.withPermit(post(input)).pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join)),
  } satisfies SourceControlIssueReports;
});
