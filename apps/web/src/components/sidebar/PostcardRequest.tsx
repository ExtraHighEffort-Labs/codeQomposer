import "./PostcardRequest.css";

import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  userInputDraftKey,
  type PendingThreadRequests,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT, useMessages, plural, part, n } from "gt-react";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CircleAlert,
  ImageOff,
  MessageCircle,
  ShieldCheck,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { announce } from "../../lib/announce";
import { questionAttachmentDraftId, usePendingUserInputAnswers } from "../../questionAttachments";
import type { AttentionItem } from "../../state/attention";
import { useProject, useThreadStatus } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { resolveSidebarRowAccessibility, useSidebarRowSubscriptionLease } from "../Sidebar.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useQuestionAnswerRoute } from "../chat/usePendingThreadRequests";
import { useInboxDecision } from "./InboxDecisions";
import {
  quickAnswers,
  readableRequestId,
  waitingSince,
  type OptionImage,
  type QuickAnswer,
} from "./PostcardRequest.logic";
import { useAttentionSentence } from "./SidebarAttentionBlock";

const ICONS = {
  approval: ShieldCheck,
  question: MessageCircle,
  request: MessageCircle,
  failed: CircleAlert,
  limited: CircleAlert,
};
const NO_REQUESTS = Atom.make<PendingThreadRequests | null>(null).pipe(
  Atom.withLabel("web-postcard-request:none"),
);
const NO_ERROR = Atom.make(null).pipe(Atom.withLabel("web-postcard-request:no-error"));
const NO_STRUCTURE = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("web-postcard-request:no-structure"),
);

/** Reads one conversation's open requests, and only while its row is near the screen. */
function useRowRequests(
  thread: ScopedThreadRef,
  requestId: RuntimeRequestId | null,
  near: boolean,
) {
  const source = requestId !== null && near ? thread : null;
  const loaded = useAtomValue(
    source ? environmentThreadDetails.pendingRequestsAtom(source) : NO_REQUESTS,
  );
  const failed =
    useAtomValue(source ? environmentThreadDetails.errorAtom(source) : NO_ERROR) !== null;
  const structure = useAtomValue(
    source ? environmentThreadDetails.quietThreadAtom(source) : NO_STRUCTURE,
  );
  const status = useThreadStatus(source);
  const connected = useConnectedEnvironmentIds().includes(thread.environmentId);
  const [held, setHeld] = useState<PendingThreadRequests | null>(null);
  const [heldStructure, setHeldStructure] = useState<EnvironmentThreadStructure | null>(null);
  const names = (requests: PendingThreadRequests | null) =>
    requests !== null &&
    [...requests.approvals, ...requests.userInputs].some((one) => one.requestId === requestId);
  // A row that scrolls away keeps its words, so the list keeps its height.
  if (names(loaded) && loaded !== held) {
    setHeld(loaded);
    setHeldStructure(structure);
  }
  const requests = names(loaded) ? loaded : names(held) ? held : null;
  return {
    requests,
    projection: (structure ?? heldStructure)?.projection,
    connected,
    live: names(loaded) && status === "live",
    loading: requestId !== null && requests === null && connected && !failed && status !== "live",
  };
}

/** Words or files already in this answer. Only the chat can send them, or keep them. */
function useHasUnsentAnswer(
  { environmentId, threadId }: ScopedThreadRef,
  { requestId, questions }: ThreadPendingUserInput,
) {
  const typed = usePendingUserInputAnswers((drafts) =>
    Object.values(drafts[userInputDraftKey(environmentId, threadId, requestId)] ?? {}).some(
      (draft) => !!draft.customAnswer?.trim(),
    ),
  );
  const attached = useComposerDraftStore((store) =>
    questions.some((question) => {
      const key = questionAttachmentDraftId(environmentId, threadId, requestId, question.id);
      const draft = store.draftsByThreadKey[key];
      return draft !== undefined && draft.images.length + draft.files.length > 0;
    }),
  );
  return typed || attached;
}

function OptionPicture({
  thread: { environmentId, threadId },
  image,
}: {
  thread: ScopedThreadRef;
  image: OptionImage;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const asset = useAssetUrlState(environmentId, {
    _tag: "media-file",
    threadId,
    path: image.path,
    ...(image.relative ? { hostOnly: true as const } : {}),
  });
  const url = asset._tag === "Success" ? asset.url : null;
  return (
    <span data-request-picture="" aria-hidden>
      {asset._tag === "Failure" || (url !== null && url === broken) ? (
        <ImageOff />
      ) : (
        url && <img src={url} alt="" draggable={false} onError={() => setBroken(url)} />
      )}
    </span>
  );
}

function AnswerButton({
  answer: { label, description, image },
  thread,
  rowId,
  locked,
  chosen,
  onPick,
}: {
  answer: QuickAnswer;
  thread: ScopedThreadRef;
  rowId: string;
  locked: boolean;
  chosen: boolean;
  onPick: () => void;
}) {
  const button = (
    <button
      type="button"
      data-request-action="answer"
      data-sidebar-action-for={rowId}
      data-chosen={chosen || undefined}
      aria-disabled={locked || undefined}
      aria-description={description ?? undefined}
      onClick={(event) => {
        // A double-click's second press can land on the next request once the first one leaves.
        if (!locked && event.detail < 2) onPick();
      }}
    >
      {image && <OptionPicture thread={thread} image={image} />}
      <span>
        <span dir="auto">{label}</span>
        {description && (
          <small dir="auto" aria-hidden>
            {description}
          </small>
        )}
      </span>
    </button>
  );
  if (!description) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup side="top">{description}</TooltipPopup>
    </Tooltip>
  );
}

function OpenButton({
  rowId,
  onOpen,
  children,
  look = "open",
}: {
  rowId: string;
  onOpen: () => void;
  children: ReactNode;
  look?: "open" | "review" | "other";
}) {
  return (
    <button
      type="button"
      data-request-action={look}
      data-sidebar-action-for={rowId}
      onClick={onOpen}
    >
      {children}
      {look === "review" && <ArrowRight aria-hidden />}
    </button>
  );
}

/** The arrow that closes an inline reply, where the row above is the title. */
function JumpButton({ rowId, onOpen }: { rowId: string; onOpen: () => void }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-request-action="jump"
            data-sidebar-action-for={rowId}
            aria-label={gt`Open chat`}
            onClick={onOpen}
          />
        }
      >
        <ArrowUpRight aria-hidden />
      </TooltipTrigger>
      <TooltipPopup side="top">{gt`Open chat`}</TooltipPopup>
    </Tooltip>
  );
}

function Actions({
  textId,
  noteId,
  children,
}: {
  textId: string;
  noteId?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div role="group" data-request-actions="" aria-labelledby={textId} aria-describedby={noteId}>
      {children}
    </div>
  );
}

interface BodyProps {
  thread: ScopedThreadRef;
  rowId: string;
  textId: string;
  inline: boolean;
  onOpen: () => void;
}

function Question({
  thread,
  rowId,
  textId,
  inline,
  onOpen,
  ask,
  requests,
  projection,
  live,
  connected,
  workspaceRoot,
}: BodyProps & {
  ask: ThreadPendingUserInput;
  requests: PendingThreadRequests;
  projection: EnvironmentThreadStructure["projection"] | undefined;
  live: boolean;
  connected: boolean;
  workspaceRoot: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = thread;
  const { requestId } = ask;
  const noteId = useId();
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const unsent = useHasUnsentAnswer(thread, ask);
  const route = useQuestionAnswerRoute(thread, environmentId, projection, ask);
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const { state, error, record } = useInboxDecision(thread, requestId);
  const [chosen, setChosen] = useState<string | null>(null);

  const closed =
    ask.responseCapability === "not_resumable"
      ? gt`Provider process is gone. Interrupt or restart the run to respond.`
      : live && !allowed
        ? gt`This connection is view only. You can still read the conversation.`
        : null;
  const answered = state === "sending" || state === "sent";
  const offline = connected ? null : gt`Reconnect to respond to this request.`;
  const note = state === "sent" ? null : (closed ?? offline);
  // A row cannot name another provider, so an answer bound for one opens the chat instead.
  const elsewhere = !!route && !!(route.blocked || route.busy || route.send.modelSelection);
  const answers =
    closed || ((unsent || elsewhere) && !answered)
      ? null
      : quickAnswers(requests, requestId, workspaceRoot);
  const locked = !live || !connected || answered;
  const count = requests.userInputs.reduce((total, one) => total + one.questions.length, 0);

  async function send(answer: QuickAnswer) {
    if (locked || !record("sending")) return;
    setChosen(answer.label);
    const result = await respond({
      environmentId,
      input: { threadId, requestId, answers: answer.answers },
    }).catch(() => null);
    if (result?._tag === "Success") {
      record("sent", "answered");
      announce(gt`Answer sent`);
      return;
    }
    const message =
      result && !isAtomCommandInterrupted(result)
        ? thrownErrorMessage(squashAtomCommandFailure(result), m)
        : undefined;
    record("failed", undefined, message ?? undefined);
  }

  return (
    <>
      <p id={textId} data-request-text={answers ? "whole" : "short"} dir="auto">
        {ask.questions[0]?.question}
      </p>
      {count > 1 && (
        <p data-request-note="">
          {gt`${plural(
            { count },
            {
              one: part`${n} question`,
              other: part`${n} questions`,
            },
          )}`}
        </p>
      )}
      {note && (
        <p id={noteId} data-request-note="">
          {note}
        </p>
      )}
      <Actions textId={textId} noteId={note ? noteId : undefined}>
        {answers?.map((answer) => (
          <AnswerButton
            key={answer.label}
            answer={answer}
            thread={thread}
            rowId={rowId}
            locked={locked}
            chosen={answered && chosen === answer.label}
            onPick={() => void send(answer)}
          />
        ))}
        {answered ? (
          <span data-request-status="">
            {state === "sent" && <Check aria-hidden />}
            {state === "sent" ? gt`Answer sent` : gt`Sending…`}
          </span>
        ) : !answers ? (
          <OpenButton rowId={rowId} onOpen={onOpen}>
            {note ? gt`Open chat` : gt`Answer in chat`}
          </OpenButton>
        ) : inline ? (
          <JumpButton rowId={rowId} onOpen={onOpen} />
        ) : (
          ask.questions[0]?.allowCustomAnswer !== false && (
            <OpenButton rowId={rowId} onOpen={onOpen} look="other">
              {gt({ context: "button that opens the chat to type another answer" })`Other…`}
            </OpenButton>
          )
        )}
      </Actions>
      {state === "failed" && (
        <p role="alert" data-request-note="error">
          {error ?? gt`Failed to submit user input.`}
        </p>
      )}
    </>
  );
}

function Approval({
  rowId,
  textId,
  onOpen,
  approval,
}: BodyProps & { approval: ThreadPendingApproval }) {
  const gt = useGT();
  const gone = approval.responseCapability !== "live";
  const heading = {
    command: gt`Run this command?`,
    "file-change": gt`Allow these file changes?`,
    "file-read": gt`Allow file access?`,
    permission: gt`Grant this permission?`,
    "mcp-elicitation": gt`Allow this app access?`,
  }[approval.requestKind];
  return (
    <>
      <p id={textId} data-request-text="short" dir="auto">
        {approval.reason ?? heading}
      </p>
      {!approval.reason && approval.detail && (
        <code data-request-detail="code">{approval.detail}</code>
      )}
      {gone && (
        <p data-request-note="">
          {gt`Provider process is gone. Interrupt or restart the run to respond.`}
        </p>
      )}
      <Actions textId={textId}>
        <OpenButton rowId={rowId} onOpen={onOpen} look={gone ? "open" : "review"}>
          {gone ? gt`Open chat` : gt`Review request`}
        </OpenButton>
      </Actions>
    </>
  );
}

/**
 * What waits in one conversation. A question with a few plain options is answered here; everything
 * else, and every permission, opens the conversation, where its whole request is reviewed.
 */
export function PostcardRequest({
  item,
  active,
  onOpen,
  inline = false,
  navigationParent,
}: {
  item: AttentionItem;
  inline?: boolean;
  navigationParent?: string;
  active: boolean;
  onOpen: () => void;
}) {
  const gt = useGT();
  const { kind, thread } = item;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const rowId = inline ? scopedThreadKey(ref) : `request:${item.key}`;
  const textId = useId();
  const { reason } = useAttentionSentence()(item);
  const since = waitingSince(item);
  const age = useRelativeTimeState(since);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const requestId = readableRequestId(item);
  const { leaseLiveStatus, rowRef } = useSidebarRowSubscriptionLease(active);
  const { requests, projection, loading, live, connected } = useRowRequests(
    ref,
    requestId,
    leaseLiveStatus,
  );
  const ask = requests?.userInputs.find((one) => one.requestId === requestId);
  const approval = requests?.approvals.find((one) => one.requestId === requestId);
  const error = kind === "failed" || kind === "limited" ? thread.runtime?.lastError : null;
  const { label, current } = resolveSidebarRowAccessibility({
    title: thread.title,
    statusLabel: age.status === "relative" ? `${reason}, ${age.label}` : reason,
    projectDisplayName: null,
    isActive: active,
  });
  const Icon = ICONS[kind];
  const body = { thread: ref, rowId, textId, inline, onOpen };
  return (
    <div
      ref={rowRef}
      data-postcard-request={kind === "failed" || kind === "limited" ? "stopped" : "waiting"}
      data-inline={inline || undefined}
      data-current={(active && !inline) || undefined}
      // Inline it sits in a draggable row, which a shaky press on an answer would pick up.
      onPointerDown={inline ? (event) => event.stopPropagation() : undefined}
    >
      {!inline && (
        <button
          type="button"
          data-request-open=""
          data-sidebar-parent={navigationParent}
          data-sidebar-row={rowId}
          aria-label={label}
          aria-current={current}
          aria-describedby={textId}
          onClick={onOpen}
        >
          <Icon aria-hidden />
          <span dir="auto">{thread.title}</span>
          {age.status === "relative" && <time dateTime={since}>{age.value}</time>}
          <ArrowUpRight aria-hidden />
        </button>
      )}
      {requests && ask ? (
        <Question
          key={ask.requestId}
          {...body}
          ask={ask}
          requests={requests}
          projection={projection}
          live={live}
          connected={connected}
          workspaceRoot={thread.worktreePath ?? project?.workspaceRoot}
        />
      ) : approval ? (
        <Approval {...body} approval={approval} />
      ) : (
        <>
          <p id={textId} data-request-text="short">
            {reason}
          </p>
          {error && (
            <p data-request-detail="" dir="auto">
              {error}
            </p>
          )}
          <Actions textId={textId}>
            {kind === "approval" ? (
              <OpenButton rowId={rowId} onOpen={onOpen} look="review">
                {gt`Review request`}
              </OpenButton>
            ) : loading ? (
              <span data-request-status="">{gt`Loading…`}</span>
            ) : (
              <OpenButton rowId={rowId} onOpen={onOpen}>
                {kind === "question" ? gt`Answer in chat` : gt`Open chat`}
              </OpenButton>
            )}
          </Actions>
        </>
      )}
    </div>
  );
}
