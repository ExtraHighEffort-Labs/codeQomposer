import { useAtomValue } from "@effect/atom-react";
import {
  ISSUE_REPORT_SECURITY_URL,
  ISSUE_REPORT_URL_MAX_LENGTH,
  ISSUE_REPORT_WINDOWS_APP_URL_MAX_LENGTH,
  type IssueReportDiagnostics,
  issueReportBody,
  issueReportDiagnosticLines,
  issueReportFormUrl,
  issueReportMentions,
  issueReportsByUrl,
} from "@t3tools/client-runtime/issue-report";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentAuthorizationError,
  type EnvironmentId,
  ISSUE_REPORT_BODY_MAX_LENGTH,
  ISSUE_REPORT_REPOSITORY,
  ISSUE_REPORT_TITLE_MAX_LENGTH,
  IssueReportError,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, type RefObject, useRef, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import {
  closeIssueReport,
  discardIssueReport,
  type IssueReportDraft,
  readIssueReportDraft,
  writeIssueReportDraft,
} from "./issueReportState";
import { readIssueReportSystem } from "./issueReportSystem";

type System = Omit<IssueReportDiagnostics, "serverOs">;
type EditDraft = (change: Partial<IssueReportDraft>) => void;

const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const isReportError = Schema.is(IssueReportError);

const focusOnMount = (element: HTMLElement | null) => element?.focus();

/**
 * The connected server that posts reports: this app's own when it can. A report that may already
 * be posted stays with the server that sent it, whose account is the one to look under.
 */
function useReportEnvironment(sentFrom: EnvironmentId | null) {
  const primaryId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const able = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.issueReports === true,
  );
  return {
    poster:
      able.find((environment) => environment.environmentId === (sentFrom ?? primaryId)) ??
      (sentFrom === null ? able[0] : undefined) ??
      null,
    serverOs: (
      environments.find((environment) => environment.environmentId === primaryId) ?? environments[0]
    )?.serverConfig?.environment.platform.os,
  };
}

export function IssueReportDialog() {
  const gt = useGT();
  const [draft, setDraft] = useState(readIssueReportDraft);
  const [step, setStep] = useState<"edit" | "preview">("edit");
  const [system, setSystem] = useState<System | null>(null);
  const [sending, setSending] = useState(false);
  const [postedUrl, setPostedUrl] = useState<string | null>(null);
  const titleField = useRef<HTMLInputElement>(null);

  const edit: EditDraft = (change) => {
    const next = { ...draft, ...change };
    setDraft(next);
    writeIssueReportDraft(next);
  };
  const finish = () =>
    discardIssueReport(draft, { title: gt`Report draft cleared`, undo: gt`Undo` });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) closeIssueReport();
      }}
    >
      <DialogPopup initialFocus={titleField} showCloseButton={!sending}>
        {postedUrl !== null ? (
          <PostedReport url={postedUrl} />
        ) : draft.attempt !== null || (step === "preview" && system !== null) ? (
          <ReportPreview
            draft={draft}
            system={system}
            sending={sending}
            onSending={setSending}
            onEdit={edit}
            onBack={() => {
              if (draft.attempt !== null) edit({ attempt: null });
              setStep("edit");
            }}
            onFinish={finish}
            onPosted={(url) => {
              writeIssueReportDraft(null);
              setPostedUrl(url);
            }}
          />
        ) : (
          <ReportForm
            draft={draft}
            titleField={titleField}
            returning={system !== null}
            onEdit={edit}
            onFinish={finish}
            onPreview={async () => {
              setSystem(await readIssueReportSystem());
              setStep("preview");
            }}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function SecurityNote() {
  return (
    <p className="text-muted-foreground text-xs">
      <T>
        Security problem?{" "}
        <a
          className="underline underline-offset-2"
          href={ISSUE_REPORT_SECURITY_URL}
          target="_blank"
          rel="noreferrer noopener"
        >
          Report it privately
        </a>{" "}
        instead.
      </T>
    </p>
  );
}

/** Opening GitHub's form proves nothing, so the draft stays until the person settles it. */
function OpenedOnGitHub({ onFinish }: { readonly onFinish: () => void }) {
  return (
    <Alert role="status">
      <AlertDescription>
        <p>
          <T>
            You opened this report on GitHub. It is posted only after you submit it there, and your
            draft stays here until then.
          </T>
        </p>
        <div>
          <Button size="sm" variant="outline" onClick={onFinish}>
            <T>I posted it</T>
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function Field(props: {
  readonly id: string;
  readonly label: string;
  readonly error: string | null;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={props.id}>{props.label}</Label>
      {props.children}
      {props.error === null ? null : (
        <p id={`${props.id}-error`} role="alert" className="text-destructive-foreground text-sm">
          {props.error}
        </p>
      )}
    </div>
  );
}

function ReportForm({
  draft,
  titleField,
  returning,
  onEdit,
  onFinish,
  onPreview,
}: {
  readonly draft: IssueReportDraft;
  readonly titleField: RefObject<HTMLInputElement | null>;
  readonly returning: boolean;
  readonly onEdit: EditDraft;
  readonly onFinish: () => void;
  readonly onPreview: () => Promise<void>;
}) {
  const gt = useGT();
  const happenedField = useRef<HTMLTextAreaElement>(null);
  const [checked, setChecked] = useState(false);
  const title = draft.title.trim();
  // Room for the headings and the diagnostics, which the preview adds.
  const over =
    draft.happened.trim().length + draft.steps.trim().length + 1_000 - ISSUE_REPORT_BODY_MAX_LENGTH;
  const titleError = !checked
    ? null
    : title === ""
      ? gt`Add a title.`
      : title.length > ISSUE_REPORT_TITLE_MAX_LENGTH
        ? gt`Shorten the title to ${{ limit: ISSUE_REPORT_TITLE_MAX_LENGTH }} characters or fewer.`
        : null;
  const happenedError = !checked
    ? null
    : draft.happened.trim() === ""
      ? gt`Describe what happened.`
      : over > 0
        ? gt`This report is ${{ count: over }} characters too long for GitHub.`
        : null;
  const isWritten = title !== "" || draft.happened.trim() !== "" || draft.steps.trim() !== "";

  return (
    <form
      className="contents"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (title === "" || title.length > ISSUE_REPORT_TITLE_MAX_LENGTH) {
          titleField.current?.focus();
        } else if (draft.happened.trim() === "" || over > 0) happenedField.current?.focus();
        else void onPreview();
      }}
    >
      <DialogHeader>
        <DialogTitle ref={returning ? focusOnMount : undefined} tabIndex={-1}>
          <T>Report an issue</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Reports are public on GitHub. Leave out passwords, private paths and project names. You
            check the exact text before anything is sent.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {draft.openedOnGitHub ? <OpenedOnGitHub onFinish={onFinish} /> : null}
        <Field id="issue-report-title" label={gt`Title`} error={titleError}>
          <Input
            ref={titleField}
            id="issue-report-title"
            required
            autoComplete="off"
            value={draft.title}
            aria-invalid={titleError !== null || undefined}
            aria-describedby={titleError === null ? undefined : "issue-report-title-error"}
            onChange={(event) => onEdit({ title: event.currentTarget.value })}
          />
        </Field>
        <Field id="issue-report-happened" label={gt`What happened?`} error={happenedError}>
          <Textarea
            ref={happenedField}
            id="issue-report-happened"
            required
            rows={4}
            value={draft.happened}
            aria-invalid={happenedError !== null || undefined}
            aria-describedby={happenedError === null ? undefined : "issue-report-happened-error"}
            onChange={(event) => onEdit({ happened: event.currentTarget.value })}
          />
        </Field>
        <Field id="issue-report-steps" label={gt`Steps to reproduce (optional)`} error={null}>
          <Textarea
            id="issue-report-steps"
            rows={3}
            value={draft.steps}
            onChange={(event) => onEdit({ steps: event.currentTarget.value })}
          />
        </Field>
        <SecurityNote />
      </DialogPanel>
      <DialogFooter>
        {isWritten ? (
          <Button type="button" variant="ghost" onClick={onFinish}>
            <T>Discard draft</T>
          </Button>
        ) : null}
        <Button type="button" variant="outline" onClick={closeIssueReport}>
          <T>Cancel</T>
        </Button>
        <Button type="submit">
          <T>Preview report</T>
        </Button>
      </DialogFooter>
    </form>
  );
}

function ReportPreview({
  draft,
  system,
  sending,
  onSending,
  onEdit,
  onBack,
  onFinish,
  onPosted,
}: {
  readonly draft: IssueReportDraft;
  /** Null only for a report sent earlier, whose text is already fixed. */
  readonly system: System | null;
  readonly sending: boolean;
  readonly onSending: (sending: boolean) => void;
  readonly onEdit: EditDraft;
  readonly onBack: () => void;
  readonly onFinish: () => void;
  readonly onPosted: (url: string) => void;
}) {
  const gt = useGT();
  const { attempt } = draft;
  const { poster, serverOs } = useReportEnvironment(attempt?.environmentId ?? null);
  const environmentId = poster?.environmentId ?? null;
  const allowed = useAtomValue(sourceControlEnvironment.reportIssue.permissionAtom(environmentId));
  const accountQuery = useEnvironmentQuery(
    environmentId !== null && allowed
      ? sourceControlEnvironment.reportAccount({ environmentId, input: {} })
      : null,
  );
  const report = useAtomCommand(sourceControlEnvironment.reportIssue, { reportFailure: false });
  const [problem, setProblem] = useState<{
    readonly text: string;
    readonly url?: string | undefined;
  } | null>(null);
  const [refused, setRefused] = useState(false);

  const title = attempt?.title ?? draft.title.trim();
  const body =
    attempt?.body ??
    issueReportBody({
      happened: draft.happened,
      steps: draft.steps,
      diagnostics:
        draft.diagnostics && system !== null
          ? issueReportDiagnosticLines({ ...system, serverOs })
          : [],
    });
  const mentions = issueReportMentions(body);
  const account = attempt?.account ?? (refused ? null : (accountQuery.data?.account ?? null));
  const checking = attempt === null && accountQuery.isPending;
  const canPost = environmentId !== null && allowed;
  const postsHere = checking || account !== null;
  const form = issueReportFormUrl({
    title,
    body,
    maxLength:
      window.desktopBridge?.getClientPlatform() === "win32"
        ? ISSUE_REPORT_WINDOWS_APP_URL_MAX_LENGTH
        : ISSUE_REPORT_URL_MAX_LENGTH,
  });

  const submit = async (as: string) => {
    if (environmentId === null || sending) return;
    const isRetry = attempt !== null;
    // Saved before sending: a reload or a lost connection must not forget that this may be posted.
    if (!isRetry) onEdit({ attempt: { environmentId, account: as, title, body } });
    onSending(true);
    setProblem(null);
    const result = await report({
      environmentId,
      input: { reportId: draft.id, account: as, title, body },
    });
    onSending(false);
    if (result._tag === "Success") {
      onPosted(result.value.url);
      return;
    }
    const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
    const failure = isReportError(error) ? error : null;
    // Any other failure is the connection's, which says nothing about what the server did.
    const reason = failure?.reason ?? (isAuthorizationError(error) ? "not-allowed" : "unconfirmed");
    if (reason === "unconfirmed") return;
    // A retry refused before it could look says nothing about the first attempt.
    if (isRetry && reason !== "already-posted") {
      setProblem({
        text: gt`codeQomposer could not check for the report this time. ${{ reason: failure?.detail ?? "" }}`,
      });
      return;
    }
    if (!isRetry) onEdit({ attempt: null });
    switch (reason) {
      case "not-allowed":
        setRefused(true);
        return;
      case "signed-out":
      case "refused":
        setRefused(true);
        setProblem({
          text: gt`GitHub did not accept the report from this account. You can post it on GitHub instead.`,
        });
        return;
      case "account-changed":
        accountQuery.refresh();
        setProblem({
          text: gt`The connected GitHub account changed. Check the account, then submit again.`,
        });
        return;
      case "already-posted":
        setProblem({
          text: gt`An earlier version of this report is already posted.`,
          url: failure?.url,
        });
        return;
      case "failed":
        setProblem({
          text: gt`codeQomposer could not post the report this time. ${{ reason: failure?.detail ?? "" }}`,
        });
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle ref={focusOnMount} tabIndex={-1}>
          <T>Check your public report</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Anyone can read this on GitHub in <Var>{ISSUE_REPORT_REPOSITORY}</Var>.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {postsHere || form.filled ? null : (
          <CopyReport title={form.titled ? null : title} body={body} />
        )}
        {draft.openedOnGitHub && attempt === null ? <OpenedOnGitHub onFinish={onFinish} /> : null}
        <section
          aria-label={gt`Report as it will be posted`}
          className="grid gap-3 rounded-lg border p-3 text-sm"
        >
          <p dir="auto" className="whitespace-pre-wrap wrap-anywhere font-medium">
            {title}
          </p>
          <pre dir="auto" className="whitespace-pre-wrap wrap-anywhere font-mono text-xs">
            {body}
          </pre>
        </section>
        <Label>
          <Switch
            checked={draft.diagnostics}
            disabled={sending || attempt !== null}
            onCheckedChange={(diagnostics) => onEdit({ diagnostics })}
          />
          <T>Include app and system details</T>
        </Label>
        {mentions.length === 0 || attempt !== null ? null : (
          <Alert role="note" variant="warning">
            <AlertDescription>
              {gt`GitHub may notify ${{ people: mentions.join(", ") }}. Go back and remove the @ if you do not mean to.`}
            </AlertDescription>
          </Alert>
        )}
        {attempt === null || sending ? null : (
          <UnconfirmedReport
            account={attempt.account}
            canCheck={canPost}
            onFound={onFinish}
            onNotFound={onBack}
          />
        )}
        {problem === null ? null : (
          <Alert variant="error">
            <AlertDescription>
              <p>{problem.text}</p>
              {problem.url === undefined ? null : <IssueLink url={problem.url} />}
            </AlertDescription>
          </Alert>
        )}
        <p role="status" className="text-sm">
          {checking
            ? gt`Checking your GitHub account…`
            : account !== null
              ? gt`Posting to GitHub as ${{ account }}`
              : null}
        </p>
        {postsHere ? null : (
          <p className="text-muted-foreground text-sm">
            {!canPost || refused || accountQuery.data?.account !== null ? (
              <T>You finish this report in your browser.</T>
            ) : (
              <T>
                You finish this report in your browser. To post from here, connect GitHub in{" "}
                <Link
                  className="underline underline-offset-2"
                  to="/settings/source-control"
                  onClick={closeIssueReport}
                >
                  Settings, Source Control
                </Link>
                .
              </T>
            )}
          </p>
        )}
        <SecurityNote />
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={sending || attempt !== null} onClick={onBack}>
          <T>Back</T>
        </Button>
        {postsHere ? (
          <Button
            disabled={sending || checking || !canPost}
            onClick={() => {
              if (account !== null) void submit(account);
            }}
          >
            {sending ? gt`Submitting…` : gt`Submit report`}
          </Button>
        ) : (
          <Button
            render={<a href={form.url} target="_blank" rel="noreferrer noopener" />}
            onClick={() => onEdit({ openedOnGitHub: true })}
          >
            <T>Continue on GitHub</T>
            <ArrowUpRightIcon aria-hidden />
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/** Until this is settled, posting anywhere else could open a second issue. */
function UnconfirmedReport(props: {
  readonly account: string;
  readonly canCheck: boolean;
  readonly onFound: () => void;
  readonly onNotFound: () => void;
}) {
  const gt = useGT();
  return (
    <Alert variant="warning">
      <AlertDescription>
        <p>
          {props.canCheck
            ? gt`GitHub did not confirm this report, so it may already be posted. Submit again to check: codeQomposer looks for it first and will not post it twice.`
            : gt`GitHub did not confirm this report, so it may already be posted. The server that sent it is not available. Wait for it to reconnect, or look for the report on GitHub.`}
        </p>
        <a
          className="w-fit underline underline-offset-2"
          href={issueReportsByUrl(props.account)}
          target="_blank"
          rel="noreferrer noopener"
        >
          {gt`Look for it on GitHub`}
        </a>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={props.onFound}>
            <T>It is there</T>
          </Button>
          <Button size="sm" variant="outline" onClick={props.onNotFound}>
            <T>It is not there</T>
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function CopyButton(props: {
  readonly text: string;
  readonly label: string;
  readonly onError: () => void;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({ onError: props.onError });
  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(props.text, undefined)}>
      {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      {isCopied ? gt`Copied` : props.label}
    </Button>
  );
}

/** What to do with a report GitHub's address has no room for. `title` is null when that fits. */
function CopyReport({ title, body }: { readonly title: string | null; readonly body: string }) {
  const gt = useGT();
  const [copyFailed, setCopyFailed] = useState(false);
  const onError = () => setCopyFailed(true);
  return (
    <Alert role="note" variant="warning">
      <AlertDescription>
        <p>
          {copyFailed
            ? gt`Could not copy. Select the report below and copy it yourself.`
            : title === null
              ? gt`This report is too long to fill in for you. Copy it, then paste it into the Report box on GitHub.`
              : gt`This title and report are too long to fill in for you. Copy each one, then paste them into the form on GitHub.`}
        </p>
        <div className="flex flex-wrap gap-2">
          {title === null ? null : (
            <CopyButton text={title} label={gt`Copy title`} onError={onError} />
          )}
          <CopyButton text={body} label={gt`Copy report`} onError={onError} />
        </div>
      </AlertDescription>
    </Alert>
  );
}

function IssueLink({ url }: { readonly url: string }) {
  return (
    <a
      className="w-fit wrap-anywhere underline underline-offset-2"
      href={url}
      target="_blank"
      rel="noreferrer noopener"
    >
      {url}
    </a>
  );
}

function PostedReport({ url }: { readonly url: string }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle ref={focusOnMount} tabIndex={-1}>
          <T>Your report is on GitHub</T>
        </DialogTitle>
        <DialogDescription>
          <T>Follow it there for replies.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <IssueLink url={url} />
      </DialogPanel>
      <DialogFooter>
        <DialogAction onClick={closeIssueReport}>
          <T>Done</T>
        </DialogAction>
      </DialogFooter>
    </>
  );
}
