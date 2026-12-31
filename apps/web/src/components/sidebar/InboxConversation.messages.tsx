import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isPendingUserInputOptionSelected } from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  derivePendingThreadRequests,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import { providerAccountLabel } from "@t3tools/client-runtime/state/provider-instance-display";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import type {
  ModelSelection,
  ProviderDriverKind,
  RuntimeRequestId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages, plural, part, n } from "gt-react";
import {
  Check,
  ChevronUp,
  CircleAlert,
  LockKeyhole,
  MessageCircleQuestion,
  Paperclip,
  RotateCw,
  ShieldCheck,
} from "lucide-react";
import { useLayoutEffect, useState, type ReactNode } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { useClientSettings } from "../../hooks/useSettings";
import { resolveUserMessageContext } from "../../lib/composerContextRecords";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import { selectMessageImageResources } from "../../session-logic";
import type { AttentionItem, AttentionKind } from "../../state/attention";
import {
  useAssistantMessageText,
  useProject,
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadHistory,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { threadEnvironment, useThreadLoadFailure } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadSyncLabel } from "../../threadSync";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { isImageAttachment, type ChatMessage } from "../../types";
import type { MarkdownExtensions } from "../../markdown/wordsHast";
import ChatMarkdown from "../ChatMarkdown";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { MarkdownFindContext } from "../chat/markdownFindContext";
import { agentNames } from "../chat/planAgents";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getThreadErrorBannerMessage } from "../chat/ThreadErrorBanner";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "../chat/TimelineRowParts";
import { usePendingUserInputDraft } from "../chat/usePendingThreadRequests";
import { useProjectModelChoices } from "../chat/useProjectModelChoices";
import { useTallEnoughToFold } from "../chat/useTallEnoughToFold";
import { AttachmentImage } from "../media/AttachmentImage";
import { approvalBackground } from "./InboxApproval.logic";
import {
  approvalWords,
  conversationBriefId,
  conversationRows,
  EARLIER_STEP,
  settledAnswers,
  visibleRows,
  type ConversationRow,
  type ConversationView,
  type ReadingStart,
} from "./InboxConversation.logic";
import { rowId, startAtRequest, type ConversationReader } from "./InboxConversation.reader";
import { useInboxDecision } from "./InboxDecisions";
import { useInboxAgent } from "./InboxList";
import { optionLabel, optionPicture, pictureFit, questionText } from "./InboxQuestion.logic";

const USER_MARKDOWN: MarkdownExtensions = { userMessage: true, leadingWhitespace: true };

type RowOf<Kind extends ConversationRow["kind"]> = Extract<ConversationRow, { kind: Kind }>;

interface Speaker {
  readonly name: string;
  readonly driverKind: ProviderDriverKind;
}

interface Place {
  readonly ref: ScopedThreadRef;
  readonly cwd: string | undefined;
  /** Find is open, so long messages show in full. */
  readonly finding: boolean;
  readonly expand: (preview: ExpandedImagePreview) => void;
  readonly speaker: (selection: ModelSelection | undefined) => Speaker | null;
  readonly runs: ThreadStructure["runs"];
}

/** Where a conversation's files are, for the paths its messages name. */
export function useWorkspaceRoot(thread: EnvironmentThreadShell) {
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  return thread.worktreePath ?? project?.workspaceRoot;
}

/** What waits in a conversation, as its own Inbox page words it, with what was put down for it. */
export function useWaitingRequest(
  { thread, secret, waiting }: ConversationView,
  kind: AttentionKind,
) {
  const gt = useGT();
  const { environmentId, id: threadId } = thread;
  const ref = secret ? null : scopeThreadRef(environmentId, threadId);
  const projection = useQuietThreadProjection(ref)?.projection;
  const visibleTurnItems = useTimelineVisibleTurnItems(ref);
  const pending = projection && waiting?.id ? derivePendingThreadRequests(projection) : null;
  const ask = pending?.userInputs.find((one) => one.requestId === waiting?.id) ?? null;
  const draft = usePendingUserInputDraft({
    environmentId,
    activeThreadId: threadId,
    activePendingUserInput: ask,
    supportsQuestionAttachments: true,
  });

  const approval = pending?.approvals.find((one) => one.requestId === waiting?.id);
  const noteKey = userInputDraftKey(environmentId, threadId, approval?.requestId);
  // The approval page keeps a note that was not sent yet under this name.
  const note = usePendingUserInputAnswers((drafts) => drafts[noteKey]?.feedback?.customAnswer);
  const titles = {
    command: gt`Run this command?`,
    "file-change": gt`Allow these file changes?`,
    "file-read": gt`Allow file access?`,
    permission: gt`Grant this permission?`,
    "mcp-elicitation": gt`Allow this app access?`,
  };

  let error: string | null | undefined;
  if (kind === "failed" || kind === "limited") {
    const run = projection?.runs.find((one) => one.id === thread.latestRun?.runId) ?? null;
    const failure = projection && latestRootProviderFailure(run, projection.turnItems);
    error = failure?.message ?? thread.runtime?.lastError;
  }
  return {
    ask,
    answers: draft.activePendingDraftAnswers,
    at: draft.activePendingQuestionIndex,
    approval:
      projection && approval
        ? {
            title: titles[approval.requestKind],
            appName: approval.appName,
            createdAt: approval.createdAt,
            note: (approval.supportsFeedback && note?.trim()) || "",
            ...approvalWords(
              approval,
              approvalBackground({ ...projection, visibleTurnItems }, approval.requestId).command,
            ),
          }
        : null,
    error: error ? getThreadErrorBannerMessage(error) : null,
  };
}

/** An answer sent from the Inbox or the sidebar counts at once, before its machine confirms it. */
export function RequestState({
  threadRef,
  requestId,
  children,
}: {
  threadRef: ScopedThreadRef;
  requestId: RuntimeRequestId;
  children: ReactNode;
}) {
  const gt = useGT();
  const { state } = useInboxDecision(threadRef, requestId);
  return state === "sending" ? gt`Sending…` : state === "sent" ? gt`Sent` : children;
}

/** A small picture of an option's own preview. The words beside it name the option. */
export function OptionThumb({
  preview,
  cwd,
  threadRef,
}: {
  preview: string;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
}) {
  const [fit, setFit] = useState<ReturnType<typeof pictureFit>>("fill");
  return (
    <div
      data-part="thumb"
      data-picture={optionPicture(preview, cwd) ? fit : undefined}
      inert
      aria-hidden
      onLoad={({ target }) => {
        if (target instanceof HTMLImageElement)
          setFit(pictureFit(target.naturalWidth, target.naturalHeight));
      }}
    >
      <ChatMarkdown text={preview} cwd={cwd} threadRef={threadRef} lineBreaks />
    </div>
  );
}

function Byline({
  who,
  at,
  model,
  children,
}: {
  who: Speaker | null;
  at: string | null;
  model?: string;
  children?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const name = who?.name ?? gt({ context: "author of a message in the conversation" })`Agent`;
  return (
    <header data-part="by">
      {who && (
        <ProviderInstanceIcon
          driverKind={who.driverKind}
          displayName={name}
          showBadge={false}
          iconClassName="size-4.5"
        />
      )}
      <h3>{name}</h3>
      {model && <span>{model}</span>}
      {at && (
        <time dateTime={at}>{formatDayAwareTimestamp(at, format, undefined, undefined, m)}</time>
      )}
      {children}
    </header>
  );
}

function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { ref, tallEnough } = useTallEnoughToFold();
  return (
    <>
      <div data-part="fold" data-folded={tallEnough && !expanded && !open}>
        <div ref={ref}>{children}</div>
      </div>
      {tallEnough && !open && (
        <button
          type="button"
          data-part="more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Show less` : gt`Show full message`}
        </button>
      )}
    </>
  );
}

function Prose({ text, place, streaming }: { text: string; place: Place; streaming?: boolean }) {
  return (
    <div data-thread-find-text="true">
      <ChatMarkdown
        text={text}
        className="mh-prose"
        renderInsights
        cwd={place.cwd}
        threadRef={place.ref}
        isStreaming={streaming ?? false}
        lineBreaks={shouldPreserveAssistantLineBreaks(text)}
        headingLevelOffset={MESSAGE_HEADING_LEVEL}
        onImageExpand={place.expand}
      />
    </div>
  );
}

function Attachments({
  attachments,
  place,
}: {
  attachments: NonNullable<ChatMessage["attachments"]>;
  place: Place;
}) {
  const gt = useGT();
  const resources = selectMessageImageResources(attachments);
  const urls = useAssetUrls(place.ref.environmentId, resources);
  const images = attachments.filter(isImageAttachment).map((image) => {
    const url = urls[resources.findIndex((one) => one.attachmentId === image.id)];
    return url ? { ...image, previewUrl: url } : image;
  });
  const files = attachments.filter((one) => !isImageAttachment(one));
  if (attachments.length === 0) return null;
  return (
    <div data-part="files">
      {images.map((image) => (
        <button
          key={image.id}
          type="button"
          aria-label={gt`Preview ${{ label: image.name }}`}
          onClick={() => {
            const preview = buildExpandedImagePreview(images, image.id);
            if (preview) place.expand(preview);
          }}
        >
          {image.previewUrl ? (
            <AttachmentImage
              name={image.name}
              mimeType={image.mimeType}
              src={image.previewUrl}
              alt=""
              decoding="async"
              loading="lazy"
              draggable={false}
            />
          ) : (
            image.name
          )}
        </button>
      ))}
      {files.map((file) => (
        <span key={file.id} data-part="file">
          <Paperclip size={14} aria-hidden />
          {file.name}
        </span>
      ))}
    </div>
  );
}

function UserMessage({ item, place }: { item: RowOf<"you">["item"]; place: Place }) {
  const gt = useGT();
  const { environmentId } = place.ref;
  const said = resolveUserMessagePresentation({ ...item, id: item.messageId, role: "user" });
  const sender = useQuietThreadShell(
    said.attribution === "agent" && item.senderThreadId
      ? scopeThreadRef(environmentId, item.senderThreadId)
      : null,
  );
  const { text } = resolveUserMessageContext({
    text: said.roleHandoff?.summary ?? said.text,
    context: item.context,
  });
  const words = replaceComposerContextReferences(text, (reference) => reference.label);
  const author =
    said.guestName !== undefined ? (
      gt`${{ name: said.guestName }} (guest)`
    ) : said.roleHandoff ? (
      gt`From @${{ role: said.roleHandoff.sourceName }}`
    ) : said.attribution === "automation" ? (
      gt`Automation`
    ) : said.attribution === "t3code" ? (
      <T>Sent by codeQomposer</T>
    ) : said.attribution === "agent" ? (
      sender?.title ||
      item.linkedSender?.title ||
      gt({ context: "sender of a message from another agent" })`Agent`
    ) : null;
  return (
    <li data-part="row" data-from="you" data-timeline-row-id={rowId(item.messageId)}>
      {author ? (
        <h3 data-part="author" dir="auto">
          {author}
        </h3>
      ) : (
        <MessageAuthorHeading>
          {gt({ context: "author of the user's own message" })`You`}
        </MessageAuthorHeading>
      )}
      <div data-part="bubble">
        <Attachments attachments={item.attachments} place={place} />
        {words.trim() && (
          <div data-part="words">
            <Fold open={place.finding}>
              <div data-thread-find-text="true" dir="auto">
                <ChatMarkdown
                  text={words}
                  className="user-message-markdown"
                  cwd={place.cwd}
                  threadRef={place.ref}
                  lineBreaks
                  parseRawHtml={false}
                  extensions={USER_MARKDOWN}
                  headingLevelOffset={MESSAGE_HEADING_LEVEL}
                  onImageExpand={place.expand}
                />
              </div>
            </Fold>
          </div>
        )}
      </div>
    </li>
  );
}

function AgentMessage({
  row: { id, item, text, visual },
  place,
  continues,
}: {
  row: RowOf<"agent">;
  place: Place;
  /** The message above is from the same turn, so its byline covers this one. */
  continues: boolean;
}) {
  const gt = useGT();
  const message = item.type === "assistant_message" ? item : null;
  const live = useAssistantMessageText(message?.streaming ? place.ref : null, item.id);
  const prose = <Prose text={live ?? text} place={place} streaming={message?.streaming === true} />;
  return (
    <li
      data-part="row"
      data-from="agent"
      data-continues={continues}
      data-timeline-row-id={rowId(id)}
    >
      {!continues && (
        <Byline
          who={place.speaker(place.runs.find((run) => run.id === item.runId)?.modelSelection)}
          at={DateTime.formatIso(item.startedAt ?? item.updatedAt)}
        />
      )}
      <div data-part="said">
        {visual ? (
          <HtmlRenderFrame
            environmentId={place.ref.environmentId}
            threadRef={place.ref}
            htmlRender={visual}
          />
        ) : item.type === "proposed_plan" ? (
          <>
            <strong>{gt`Plan`}</strong>
            <Fold open={place.finding}>{prose}</Fold>
          </>
        ) : (
          prose
        )}
        {message?.attachments && <Attachments attachments={message.attachments} place={place} />}
      </div>
    </li>
  );
}

function AnsweredQuestion({ row: { id, item } }: { row: RowOf<"answered"> }) {
  const gt = useGT();
  return (
    <li data-part="row" data-from="you" data-timeline-row-id={rowId(id)}>
      <h3 data-part="author">{gt`Your answer`}</h3>
      <dl data-part="bubble" data-thread-find-text="true">
        {settledAnswers(item).map((settled) => (
          <div key={settled.id}>
            <dt dir="auto">{settled.question}</dt>
            <dd dir="auto">
              {settled.answer}
              {settled.files.map((name) => (
                <span key={name} data-part="file">
                  <Paperclip size={14} aria-hidden />
                  {name}
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

function Questions({
  request: { ask, answers },
  agent,
  place,
}: {
  request: ReturnType<typeof useWaitingRequest>;
  agent: string;
  place: Place;
}) {
  const gt = useGT();
  return (
    <ol data-part="questions" data-many={(ask?.questions.length ?? 0) > 1}>
      {ask?.questions.map((question) => {
        const { title, detail } = questionText(question);
        // One preview has nothing beside it to compare, so only its name shows.
        const visual = question.options.filter((option) => option.preview?.trim()).length > 1;
        return (
          <li key={question.id} data-visual={visual}>
            <div data-part="question" data-thread-find-text="true">
              <strong dir="auto">{title}</strong>
              {detail && (
                <ChatMarkdown text={detail} cwd={place.cwd} threadRef={place.ref} lineBreaks />
              )}
            </div>
            {question.options.length > 0 && (
              <ul data-part="options">
                {question.options.map((option) => {
                  const value = option.value ?? option.label;
                  const { text, suggested } = optionLabel(option.label);
                  const description = option.description.trim();
                  const picked = isPendingUserInputOptionSelected(
                    question,
                    answers[question.id],
                    value,
                  );
                  return (
                    <li key={value} data-picked={picked}>
                      {visual && option.preview?.trim() && (
                        <OptionThumb
                          preview={option.preview}
                          cwd={place.cwd}
                          threadRef={place.ref}
                        />
                      )}
                      <p data-thread-find-text="true">
                        <span dir="auto">{text}</span>
                        {suggested && <em>{gt`${{ agent }}’s pick`}</em>}
                        {picked && (
                          <>
                            <Check size={15} strokeWidth={2.4} aria-hidden />
                            <span className="sr-only">{gt`Your answer`}</span>
                          </>
                        )}
                      </p>
                      {description && description !== option.label.trim() && (
                        <small dir="auto">{description}</small>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function RequestCard({
  view,
  item,
  reason,
  lead,
  guests,
  place,
}: {
  view: ConversationView;
  item: AttentionItem;
  reason: string;
  /** What the agent said right before it asked. */
  lead: string | null;
  guests: NonNullable<ThreadStructure["thread"]["guestShare"]> | null;
  place: Place;
}) {
  const { thread, waiting } = view;
  const { agent, entry } = useInboxAgent({ ...item, thread });
  const choices = useProjectModelChoices(thread.environmentId, thread.projectId);
  const { model } = agentNames(choices, thread.modelSelection);
  const request = useWaitingRequest(view, item.kind);
  const { ask, approval, error } = request;
  const stopped = item.kind === "failed" || item.kind === "limited";
  const Icon = stopped
    ? CircleAlert
    : item.kind === "approval"
      ? ShieldCheck
      : MessageCircleQuestion;
  return (
    <li
      data-part="request"
      data-kind={item.kind}
      data-timeline-row-id={rowId("request")}
      aria-label={reason}
    >
      <Byline
        who={entry ? { name: agent, driverKind: entry.driverKind } : null}
        model={model}
        at={
          ask?.createdAt ??
          approval?.createdAt ??
          (stopped ? (thread.latestRun?.completedAt ?? null) : null)
        }
      >
        <span data-part="state">
          <Icon size={15} aria-hidden />
          {waiting?.id ? (
            <RequestState threadRef={place.ref} requestId={waiting.id}>
              {reason}
            </RequestState>
          ) : (
            reason
          )}
        </span>
      </Byline>
      <div data-part="said">
        {lead && <Prose text={lead} place={place} />}
        {ask && <Questions request={request} agent={agent} place={place} />}
        {approval && (
          <div data-part="question" data-thread-find-text="true">
            <strong>{approval.title}</strong>
            {approval.reasons.map((why) => (
              <p key={why} dir="auto">
                {why}
              </p>
            ))}
            {approval.subject && (
              <code data-part="command" dir="auto">
                {approval.subject}
              </code>
            )}
            {approval.appName && <small>{approval.appName}</small>}
          </div>
        )}
        {error && (
          <p data-part="error" data-thread-find-text="true" dir="auto">
            {error}
          </p>
        )}
        {item.kind === "request" &&
          guests?.messages
            .filter((message) => message.status === "pending")
            .map((message) => (
              <blockquote key={message.id} data-thread-find-text="true">
                {guests.guestName && <cite dir="auto">{guests.guestName}</cite>}
                <p dir="auto">{message.text}</p>
              </blockquote>
            ))}
      </div>
    </li>
  );
}

/** Asks the server for the turns before the ones already here. */
export function useEarlierTurns(ref: ScopedThreadRef) {
  const history = useThreadHistory(ref);
  const load = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  return {
    ...history,
    load() {
      if (!history.loading)
        void load({ environmentId: ref.environmentId, input: { threadId: ref.threadId } });
    },
  };
}

function Talk({
  view,
  item,
  reason,
  projection,
  reader,
  finding,
  expand,
}: {
  view: ConversationView;
  item: AttentionItem;
  reason: string;
  projection: ThreadStructure;
  reader: ConversationReader;
  finding: boolean;
  expand: (preview: ExpandedImagePreview) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread, waiting } = view;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const { entries } = useProjectModelChoices(thread.environmentId, thread.projectId);
  const earlier = useEarlierTurns(ref);
  const place: Place = {
    ref,
    cwd: useWorkspaceRoot(thread),
    finding,
    expand,
    runs: projection.runs,
    speaker(selection) {
      const entry = entries.find((one) => one.instanceId === selection?.instanceId);
      return entry
        ? { name: providerAccountLabel(entry, entries, m).name, driverKind: entry.driverKind }
        : null;
    },
  };

  const rows = conversationRows(useTimelineVisibleTurnItems(ref), waiting);
  const stoppedRunId =
    item.kind === "failed" || item.kind === "limited" ? (thread.latestRun?.runId ?? null) : null;
  const briefId = conversationBriefId(projection, waiting?.id ?? null, stoppedRunId);
  const [reading, setReading] = useState<ReadingStart>(() => ({
    id: visibleRows(rows, null, briefId).rows[0]?.id ?? "",
    before: 0,
  }));
  // Find looks at what is on the page, and what it turned up stays after it closes.
  if (finding && reading.before !== Infinity) setReading({ ...reading, before: Infinity });
  const { rows: shown, pinned, hidden } = visibleRows(rows, reading, briefId);

  const asked = shown.findIndex((row) => row.kind === "request");
  const before = shown[asked - 1];
  const lead =
    waiting?.id &&
    before?.kind === "agent" &&
    !before.visual &&
    (before.item.type === "dynamic_tool" ||
      (before.item.type === "assistant_message" && !before.item.attachments?.length))
      ? before
      : null;

  const first = (shown[0] === lead ? shown[1] : shown[0])?.id ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- earlier messages land above the reader, and only the scroller knows where the reader is
  useLayoutEffect(() => reader.startsAt(first), [first, reader]);

  return (
    <MarkdownFindContext value={finding}>
      <ol data-part="talk" ref={startAtRequest}>
        {pinned?.kind === "you" && <UserMessage item={pinned.item} place={place} />}
        {(hidden > 0 || earlier.hasMoreHistory || earlier.error !== null) && (
          <li data-part="earlier">
            <button
              type="button"
              aria-disabled={earlier.loading}
              onClick={() => {
                setReading({ ...reading, before: reading.before + EARLIER_STEP });
                if (hidden === 0) earlier.load();
              }}
            >
              <ChevronUp size={14} aria-hidden />
              {earlier.loading
                ? gt`Loading earlier turns…`
                : earlier.hasMoreHistory || hidden === 0
                  ? gt`Load earlier turns`
                  : gt`${plural(
                      { count: hidden },
                      {
                        one: part`${n} earlier message`,
                        other: part`${n} earlier messages`,
                      },
                    )}`}
            </button>
            {earlier.error !== null && <p role="status">{threadErrorText(earlier.error, m)}</p>}
          </li>
        )}
        {shown.map((row, index) => {
          if (row === lead) return null;
          const above = shown[index - 1];
          switch (row.kind) {
            case "you":
              return <UserMessage key={row.id} item={row.item} place={place} />;
            case "agent":
              return (
                <AgentMessage
                  key={row.id}
                  row={row}
                  place={place}
                  continues={above?.kind === "agent" && above.item.runId === row.item.runId}
                />
              );
            case "answered":
              return <AnsweredQuestion key={row.id} row={row} />;
            case "request":
              return (
                <RequestCard
                  key={row.id}
                  view={view}
                  item={item}
                  reason={reason}
                  lead={lead?.text ?? null}
                  guests={projection.thread.guestShare ?? null}
                  place={place}
                />
              );
          }
        })}
      </ol>
    </MarkdownFindContext>
  );
}

function Unread({ threadRef: { environmentId, threadId } }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const machine = useEnvironment(environmentId);
  const { failed, retry } = useThreadLoadFailure(environmentId, threadId);
  const away = machine !== null && machine.connection.phase !== "connected";
  return (
    <div data-part="note" role="status">
      <p>
        {away
          ? gt`${{ server: machine.label }} is not connected`
          : failed
            ? gt`Messages could not be loaded.`
            : threadSyncLabel("loading", m)}
      </p>
      {failed && !away && (
        <button type="button" data-part="more" onClick={retry}>
          <RotateCw size={14} aria-hidden />
          {gt`Try again`}
        </button>
      )}
    </div>
  );
}

/** The conversation itself. It takes focus first, so arrow and page keys read it at once. */
export function ConversationStream({
  labelledBy,
  attach,
  ...props
}: Omit<Parameters<typeof Talk>[0], "projection"> & {
  labelledBy: string;
  attach: ConversationReader["attach"];
}) {
  const gt = useGT();
  const { view } = props;
  const ref = scopeThreadRef(view.thread.environmentId, view.thread.id);
  const projection = useQuietThreadProjection(view.secret ? null : ref)?.projection;
  return (
    <div
      data-part="stream"
      data-inbox-context-focus=""
      role="region"
      aria-labelledby={labelledBy}
      tabIndex={0}
      ref={attach}
    >
      {view.secret ? (
        <div data-part="note">
          <LockKeyhole size={20} aria-hidden />
          <p>{gt`Open the conversation to respond privately.`}</p>
        </div>
      ) : projection ? (
        <Talk {...props} projection={projection} />
      ) : (
        <Unread threadRef={ref} />
      )}
    </div>
  );
}
