import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  userInputDraftKey,
  type ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type ProviderApprovalDecision,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { fileBasename, workspaceRelativeFilePath } from "@t3tools/shared/path";
import * as Option from "effect/Option";
import { useGT, useMessages, plural, part } from "gt-react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  FileCode2,
  FileText,
  ShieldCheck,
  Terminal,
  TriangleAlert,
} from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { useClientSettings } from "../../hooks/useSettings";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import type { AttentionItem } from "../../state/attention";
import { useProject } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment, useEnvironmentThread } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import {
  type ApprovalOption,
  useApprovalOptionLabel,
  useApprovalOptions,
} from "../chat/ComposerPendingApprovalActions";
import { ProviderInstanceIcon, providerLogoColor } from "../chat/ProviderInstanceIcon";
import { resolveTimelineMinimapPreview } from "../chat/timelineMinimapItems";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { approvalBackground, type ApprovalBackground } from "./InboxApproval.logic";
import { InboxScene } from "./InboxArt";
import { InboxButton } from "./InboxControls";
import { useInboxDecision } from "./InboxDecisions";
import { useInboxAgent } from "./InboxList";
import "./InboxApproval.css";

const outcomes = {
  accept: "allowed",
  acceptForSession: "session",
  acceptAlways: "always",
  decline: "declined",
  cancel: "cancelled",
} as const;

// The note is kept with unsent answers, so it survives another request and returns to the chat's
// composer if this one is withdrawn.
const NOTE = "feedback";
const NOTE_LIMIT = 3000;
// Longer than this takes three lines at the large size.
const LONG_COMMAND = 92;
const FILES_SHOWN = 5;

function CopyButton({ text, label }: { text: string; label: string }) {
  const gt = useGT();
  const m = useMessages();
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => showAnchoredCopyErrorToast(ref, error, m),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
  });
  return (
    <InboxButton
      ref={ref}
      icon={isCopied ? Check : Copy}
      label={isCopied ? gt`Copied` : label}
      onClick={() => copyToClipboard(text)}
    />
  );
}

function BeforeThis({
  said,
  files,
  folder,
  agent,
  logo,
  onContext,
}: Pick<ApprovalBackground, "said" | "files"> & {
  folder: string | null | undefined;
  agent: string;
  logo: ReactNode;
  onContext: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((s) => s.timestampFormat);
  const title = useId();
  const open = useRef<HTMLButtonElement>(null);
  const messages = said.flatMap((one) => {
    const preview = resolveTimelineMinimapPreview({
      id: one.id,
      rowIndex: 0,
      userText: one.mine ? one.text : null,
      assistantText: one.mine ? null : one.text,
    });
    const text = preview?.userText ?? preview?.assistantText;
    return text ? [{ ...one, text }] : [];
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Inbox keeps focus on its shell or list, outside this page, so the page's key needs a listener there.
  useEffect(() => {
    const button = open.current;
    const shell = button?.closest<HTMLElement>(".ib-shell");
    if (!button || !shell) return;
    const press = (event: KeyboardEvent) => {
      const { target, key } = event;
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey || key.toLowerCase() !== "c") return;
      if (!(target instanceof Element) || button.closest("[hidden]")) return;
      if (shell.closest("[data-ib-needs]") && !target.closest(".fi-stage")) return;
      if (target.closest("input, textarea, select, [contenteditable=true]")) return;
      event.preventDefault();
      button.click();
    };
    shell.addEventListener("keydown", press);
    return () => shell.removeEventListener("keydown", press);
  }, []);

  return (
    <aside aria-labelledby={title}>
      <header>
        <h4 id={title}>{gt`Before this`}</h4>
        <button ref={open} type="button" data-part="open" aria-keyshortcuts="C" onClick={onContext}>
          {gt`Open chat`}
          <kbd aria-hidden>C</kbd>
        </button>
      </header>
      {messages.length > 0 && (
        <ol>
          {messages.map(({ id, mine, text, at }) => (
            <li key={id}>
              <div>
                {!mine && logo}
                <strong>{mine ? gt`You` : agent}</strong>
                <time dateTime={at}>
                  {formatDayAwareTimestamp(at, format, undefined, undefined, m)}
                </time>
              </div>
              <p dir="auto">{text}</p>
            </li>
          ))}
        </ol>
      )}
      {files.length > 0 && (
        <>
          <h5>
            {gt`${plural(
              { count: files.length },
              {
                one: part`${{ count: files.length }} file changed`,
                other: part`${{ count: files.length }} files changed`,
              },
            )}`}
          </h5>
          <ul>
            {files.slice(0, FILES_SHOWN).map((path) => {
              const shown = workspaceRelativeFilePath(path, folder) ?? path;
              const name = fileBasename(shown);
              const place = shown.slice(0, -name.length).replace(/[\\/]+$/, "");
              return (
                <Tooltip key={path}>
                  <TooltipTrigger render={<li />}>
                    <FileCode2 size={15} aria-hidden />
                    <code dir="ltr">{name}</code>
                    {place && <small dir="ltr">{place}</small>}
                  </TooltipTrigger>
                  <TooltipPopup>{shown}</TooltipPopup>
                </Tooltip>
              );
            })}
          </ul>
          {files.length > FILES_SHOWN && (
            <p>{gt`+${{ count: files.length - FILES_SHOWN }} more`}</p>
          )}
        </>
      )}
    </aside>
  );
}

export function InboxApproval({
  threadRef,
  approval,
  live,
  openChat,
  snoozed,
  item,
  machine,
  project,
  projectKey,
  agent,
  onContext,
}: {
  threadRef: ScopedThreadRef;
  approval: ThreadPendingApproval;
  live: boolean;
  openChat: () => void;
  snoozed: boolean;
  item: AttentionItem;
  machine: string;
  project: string;
  projectKey: string;
  agent: string;
  onContext: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = useApprovalOptionLabel();
  const { thread } = item;
  const { entry } = useInboxAgent(item);
  const { environmentId, threadId } = threadRef;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const { state, error, record } = useInboxDecision(threadRef, approval.requestId);
  const projection = Option.getOrNull(useEnvironmentThread(environmentId, threadId).data);
  const around = projection && approvalBackground(projection, approval.requestId);
  const root = useProject(scopeProjectRef(environmentId, thread.projectId))?.workspaceRoot;
  const folder = around?.folder ?? thread.worktreePath ?? root;
  const age = useRelativeTimeState(approval.createdAt);
  const draft = userInputDraftKey(environmentId, threadId, approval.requestId);
  const note = usePendingUserInputAnswers((drafts) => drafts[draft]?.[NOTE]?.customAnswer ?? "");
  const [refused, setRefused] = useState(false);
  const [confirm, setConfirm] = useState<ProviderApprovalDecision | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const noteId = useId();
  const pending = state === "sending" || state === "sent";
  const options = useApprovalOptions(environmentId, approval.options);
  const decline = options.find((one) => one.decision === "decline");
  const accept = options.find((one) => one.decision === "accept");
  const more = options.filter((one) => one.decision !== "decline" && one.decision !== "accept");
  const selected = more.find((one) => one.decision === confirm);
  const unavailable =
    approval.responseCapability !== "live"
      ? gt`Provider process is gone. Interrupt or restart the run to respond.`
      : !live
        ? gt`Reconnect to respond to this request.`
        : !canOperate
          ? gt`This connection is view only. You can still read the conversation.`
          : options.length === 0
            ? gt`Open chat to see the latest request.`
            : null;
  const disabled = snoozed || pending || !!unavailable;
  const answerable = approval.responseCapability === "live" && options.length > 0;
  const [heading, detail, Icon] = (
    {
      command: [
        gt`Run this command?`,
        gt({ context: "noun, shell command awaiting approval" })`Command`,
        Terminal,
      ],
      "file-change": [gt`Allow these file changes?`, gt`File change`, FileText],
      "file-read": [gt`Allow file access?`, gt`File to read`, FileText],
      permission: [gt`Grant this permission?`, gt`Permission request`, ShieldCheck],
      "mcp-elicitation": [gt`Allow this app access?`, gt`App access request`, ShieldCheck],
    } as const
  )[approval.requestKind];
  const prompt = approval.detail?.trim() ?? "";
  const shell = approval.requestKind === "command" ? around?.command : null;
  const request = shell ?? prompt;
  const reasons = new Set([approval.reason?.trim(), request.trim() === prompt ? "" : prompt]);
  const once = gt`Allow once`;
  const facts = [
    { name: gt`Machine`, value: machine },
    { name: gt`Folder`, value: folder, path: true },
    { name: gt`Branch`, value: thread.branch, path: true },
    { name: gt`App`, value: approval.appName },
    {
      name: gt({ context: "what approving permits, such as: This command, one time" })`Allows`,
      value: shell && accept && label(accept, once) === once ? gt`This command, one time` : null,
    },
  ];
  const logo = entry && (
    <span aria-hidden style={{ color: providerLogoColor(entry.driverKind) ?? undefined }}>
      <ProviderInstanceIcon
        driverKind={entry.driverKind}
        displayName={agent}
        accentColor={entry.accentColor}
        acpRegistryAgentId={entry.acpRegistryAgentId}
        acpRegistryIconUrl={entry.acpRegistryIconUrl}
        showBadge={false}
        iconClassName="size-4"
      />
    </span>
  );

  function setNote(text: string) {
    setRefused(false);
    usePendingUserInputAnswers.setState((drafts) => ({
      ...drafts,
      [draft]: { [NOTE]: { customAnswer: text } },
    }));
  }

  async function send(decision: ProviderApprovalDecision, feedback?: string) {
    const option = options.find((one) => one.decision === decision);
    if (disabled || !option || !record("sending")) return;
    setConfirm(null);
    // The pressed button is disabled from here, and a disabled control drops keyboard focus.
    title.current?.focus({ preventScroll: true });
    const result = await respond({
      environmentId,
      input: {
        threadId,
        requestId: approval.requestId,
        decision,
        ...(feedback === undefined ? {} : { feedback }),
      },
    }).catch(() => null);
    if (result?._tag === "Success") {
      if (feedback !== undefined) setNote("");
      record("sent", option.scope === "thread" ? "thread" : outcomes[decision]);
      return;
    }
    const message =
      result && !isAtomCommandInterrupted(result)
        ? thrownErrorMessage(squashAtomCommandFailure(result), m)
        : undefined;
    record("failed", undefined, message ?? undefined);
  }
  const returnFocus = () => (pending ? title.current : true);

  function refuseFiles(event: ClipboardEvent | DragEvent) {
    const { types } = "clipboardData" in event ? event.clipboardData : event.dataTransfer;
    if (!types.includes("Files") || types.includes("text/plain")) return;
    event.preventDefault();
    if (event.type !== "dragover") setRefused(true);
  }

  function mainAction(option: ApprovalOption) {
    const control = (
      <button
        type="button"
        disabled={disabled}
        aria-description={option.warning}
        className={option.decision === "accept" ? "cq-letter-primary" : "cq-letter-decline"}
        onClick={() => void send(option.decision)}
      >
        {option.warning && <TriangleAlert size={15} aria-hidden />}
        {label(option, once)}
      </button>
    );
    return option.warning ? (
      <Tooltip>
        <TooltipTrigger render={control} />
        <TooltipPopup side="top">{option.warning}</TooltipPopup>
      </Tooltip>
    ) : (
      control
    );
  }

  return (
    <div
      role="group"
      aria-label={heading}
      data-inbox-approval=""
      data-v2-item-type="approval_request"
      aria-busy={state === "sending"}
    >
      <div data-part="scene" aria-hidden>
        <InboxScene projectKey={projectKey} kind="banner" />
      </div>
      <div data-part="layout">
        <div data-part="card">
          <div data-part="source">
            <span data-part="agent">
              {logo}
              {agent}
            </span>
            <span data-part="from" dir="auto">
              {project} · {thread.title}
            </span>
            <span data-part="kind">
              <ShieldCheck size={15} aria-hidden />
              {gt`Approval`}
            </span>
            {age.status === "relative" && <time dateTime={approval.createdAt}>{age.label}</time>}
          </div>
          <h3 ref={title} className="cq-letter-heading" tabIndex={-1}>
            {heading}
          </h3>
          {[...reasons].map(
            (reason) =>
              reason && (
                <p key={reason} className="cq-letter-prompt" dir="auto">
                  {reason}
                </p>
              ),
          )}
          <div
            data-part="command"
            data-long={request.length > LONG_COMMAND || request.includes("\n") || undefined}
          >
            <span data-part="mark" aria-hidden>
              {shell ? "$" : <Icon size="1em" />}
            </span>
            <code
              aria-label={detail}
              data-approval-detail="complete"
              data-kind={approval.requestKind}
              dir="auto"
              tabIndex={0}
              onKeyDown={(event) => {
                const { scrollHeight, clientHeight } = event.currentTarget;
                // The Inbox moves between requests on these keys; a long command scrolls first.
                if (/^Arrow(Up|Down)$/.test(event.key) && scrollHeight > clientHeight)
                  event.stopPropagation();
              }}
            >
              {request}
            </code>
            <CopyButton
              text={request}
              label={approval.requestKind === "command" ? gt`Copy command` : gt`Copy`}
            />
          </div>
          <dl data-part="facts">
            {facts.map(
              ({ name, value, path }) =>
                value && (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd dir="auto">{path ? <code dir="ltr">{value}</code> : value}</dd>
                  </div>
                ),
            )}
          </dl>
          {approval.fullAccessOverride && (
            <details className="cq-letter-override">
              <summary>
                <ShieldCheck size={17} aria-hidden />
                {m(FULL_ACCESS_OVERRIDE_QUESTION)}
              </summary>
              <p>{fullAccessOverrideExplanation(approval.fullAccessOverride, m)}</p>
            </details>
          )}
          {!snoozed && unavailable && state !== "sent" && (
            <p className="cq-letter-note" role="status">
              {unavailable}
            </p>
          )}
          {!snoozed && (
            <div data-part="actions">
              {answerable ? (
                <>
                  {(accept || more.length > 0) && (
                    <div className="cq-letter-allow">
                      {accept && mainAction(accept)}
                      {more.length > 0 && (
                        <Menu>
                          <MenuTrigger
                            disabled={disabled}
                            aria-label={gt`More approval options`}
                            render={
                              <button type="button" className="cq-letter-primary cq-letter-menu" />
                            }
                          >
                            {!accept &&
                              gt({ context: "button that opens more approval options" })`More`}
                            <ChevronDown size={16} aria-hidden />
                          </MenuTrigger>
                          <MenuPopup
                            side="top"
                            align="start"
                            width="content"
                            finalFocus={returnFocus}
                          >
                            {more.map((option) => (
                              <MenuItem
                                key={option.decision}
                                disabled={disabled}
                                onClick={() => {
                                  if (option.decision === "cancel") void send(option.decision);
                                  else setConfirm(option.decision);
                                }}
                              >
                                <span className="min-w-0 whitespace-normal wrap-break-word">
                                  {label(option)}
                                  {option.warning && (
                                    <small className="block text-warning-foreground">
                                      {option.warning}
                                    </small>
                                  )}
                                </span>
                              </MenuItem>
                            ))}
                          </MenuPopup>
                        </Menu>
                      )}
                    </div>
                  )}
                  {decline && mainAction(decline)}
                </>
              ) : (
                <button type="button" className="cq-letter-primary" onClick={openChat}>
                  {gt`Go to chat`}
                </button>
              )}
              <p role="status">
                {state === "sending" ? gt`Sending…` : state === "sent" ? gt`Decision sent` : null}
              </p>
            </div>
          )}
          {state === "failed" && (
            <p role="alert" className="cq-letter-note">
              {error ?? gt`Failed to submit approval decision.`}
            </p>
          )}
          {!snoozed && answerable && canOperate && approval.supportsFeedback && decline && (
            <form
              data-part="note"
              onSubmit={(event) => {
                event.preventDefault();
                if (note.trim()) void send("decline", note.trim());
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
                if (event.altKey || event.shiftKey) return;
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                if (!event.repeat) event.currentTarget.requestSubmit();
              }}
            >
              <p>
                <label htmlFor={noteId}>{gt`Or send guidance`}</label>
                <span id={noteId + "-about"}>
                  {shell
                    ? gt`${{ agent }} skips the command and reads your note.`
                    : gt`${{ agent }} skips this step and reads your note.`}
                </span>
              </p>
              <div data-part="field">
                <textarea
                  id={noteId}
                  aria-describedby={noteId + "-about"}
                  placeholder={gt`Try something else, or ask a question…`}
                  rows={1}
                  maxLength={NOTE_LIMIT}
                  dir="auto"
                  value={note}
                  disabled={pending}
                  onChange={(event) => setNote(event.currentTarget.value)}
                  onPaste={refuseFiles}
                  onDragOver={refuseFiles}
                  onDrop={refuseFiles}
                />
                <button
                  type="submit"
                  data-part="send"
                  disabled={disabled || !note.trim()}
                  aria-keyshortcuts="Control+Enter Meta+Enter"
                >
                  {gt`Send`}
                  <ArrowUp size={15} aria-hidden />
                </button>
              </div>
              {refused && (
                <p role="alert" className="cq-letter-note">
                  {gt`Feedback can only contain text.`}
                </p>
              )}
            </form>
          )}
        </div>
        <BeforeThis
          said={around?.said ?? []}
          files={around?.files ?? []}
          folder={folder}
          agent={agent}
          logo={logo}
          onContext={onContext}
        />
      </div>
      <AlertDialog
        open={!!selected}
        onOpenChange={(next) => {
          if (!next) setConfirm(null);
        }}
      >
        <AlertDialogPopup finalFocus={returnFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {selected?.scope === "thread"
                ? gt`Allow this server for this thread?`
                : confirm === "acceptForSession"
                  ? gt`Allow for this session?`
                  : gt`Always allow this request?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {selected && (selected.warning ?? approval.reason ?? label(selected))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <code className="max-h-48 overflow-y-auto select-text whitespace-pre-wrap wrap-anywhere">
            {request}
          </code>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            {selected && (
              <Button disabled={disabled} onClick={() => void send(selected.decision)}>
                {label(selected)}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
