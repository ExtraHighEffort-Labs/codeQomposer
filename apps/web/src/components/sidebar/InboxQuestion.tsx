import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type ProviderDriverKind,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT, useLocale, Var, plural, part, n } from "gt-react";
import { ArrowUpRight, Check, MessageSquare } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { isMacPlatform } from "../../lib/utils";
import type { AttentionItem } from "../../state/attention";
import { useProject, useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import ChatMarkdown from "../ChatMarkdown";
import { agentNames } from "../chat/planAgents";
import { ProviderInstanceIcon, providerLogoColor } from "../chat/ProviderInstanceIcon";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { useProjectModelChoices } from "../chat/useProjectModelChoices";
import { useInboxDecision } from "./InboxDecisions";
import { InboxOptions } from "./InboxOptions";
import { answerList, answerSummary, questionText, type AnswerSummary } from "./InboxQuestion.logic";
import { InboxQuestionAnswer } from "./InboxQuestionAnswer";

/** Where the request came from, and the way into its conversation. */
function Source({
  agent,
  driverKind,
  title,
  place,
  askedAt,
  onOpen,
}: {
  agent: string;
  driverKind: ProviderDriverKind | undefined;
  title: string;
  place: string | undefined;
  askedAt: string | null;
  onOpen: () => void;
}) {
  const gt = useGT();
  const age = useRelativeTimeState(askedAt);
  return (
    <header className="fi-ask-source">
      <p>
        <span style={{ color: (driverKind && providerLogoColor(driverKind)) ?? undefined }}>
          {driverKind && (
            <ProviderInstanceIcon
              driverKind={driverKind}
              displayName={agent}
              showBadge={false}
              iconClassName="size-5"
            />
          )}
          <strong>{agent}</strong>
        </span>
        <span dir="auto">{title}</span>
        {place && <span dir="auto">{place}</span>}
        {askedAt && age.status === "relative" && <time dateTime={askedAt}>{age.label}</time>}
      </p>
      <button type="button" onClick={onOpen}>
        {gt`Open chat`}
        <ArrowUpRight size={15} aria-hidden />
      </button>
    </header>
  );
}

/** A moon by night and a sun by day, beside the title. */
function Sky() {
  return (
    <svg className="fi-ask-sky" viewBox="0 0 360 108" aria-hidden>
      <g data-sky="night">
        <path
          data-sky="moon"
          d="M149 17.5A26 26 0 1 1 113.600 44.500A23.800 23.800 0 0 0 149 17.500Z"
        />
        <path
          data-sky="star"
          d="M228 14l1.300 4.700 4.700 1.300-4.700 1.300-1.300 4.700-1.300-4.700-4.700-1.300 4.700-1.300ZM77 52l1 3 3 1-3 1-1 3-1-3-3-1 3-1ZM197 35h2v2h-2ZM16 74h2v2h-2ZM336 57h2v2h-2ZM300 12h1.500v1.500h-1.500Z"
        />
      </g>
      <circle data-sky="sun" cx="140" cy="45" r="25" />
      <path
        data-sky="near"
        d="M162 70.700Q172.700 69.400 176 67.300C183.400 64 182 64.700 190.800 64.700S200.200 57.300 209.600 57.300Q218.300 56.600 227 63.300Q230.300 61.300 237 62.700Q242.400 66 251 66L271.200 68.700H237L219 70.700Z"
      />
      <path
        data-sky="far"
        d="M13 90.200Q27.200 88.500 31.700 85.800C41.500 81.300 39.700 82.200 51.300 82.200S63.700 72.400 76.200 72.400Q87.800 71.500 99.300 80.400Q103.800 77.800 112.700 79.500Q119.800 84 131.400 84L158 87.600H112.700L88.700 90.200ZM90.400 93.800H118.900L109.100 95.600H81.500Z"
      />
    </svg>
  );
}

/** What Send delivers, or what it still waits for. */
function SendSummary({
  summary: { missing, choices, written, files },
  questions,
  agent,
}: {
  summary: AnswerSummary;
  questions: readonly ThreadUserInputQuestion[];
  agent: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const open = missing === null ? undefined : questions[missing];
  if (open)
    return questions.length > 1
      ? gt`Part ${{ part: (missing ?? 0) + 1 }} still needs an answer.`
      : !open.options.length
        ? gt`Write an answer to send it.`
        : open.allowCustomAnswer === false
          ? gt`Choose an option to send it.`
          : gt`Choose an option or write an answer.`;
  // Long lists of choices say how many, so the button stays in place while people pick.
  const picked =
    choices.length > 3
      ? [
          gt`${plural(
            { count: choices.length },
            {
              one: part`${n} choice`,
              other: part`${n} choices`,
            },
          )}`,
        ]
      : choices;
  const rest = [
    ...(written
      ? [
          picked.length
            ? gt`${plural(
                { count: written },
                {
                  one: "your note",
                  other: "your notes",
                },
              )}`
            : gt`${plural(
                { count: written },
                {
                  one: "your answer",
                  other: "your answers",
                },
              )}`,
        ]
      : []),
    ...(files
      ? [
          gt`${plural(
            { count: files },
            {
              one: part`${n} file`,
              other: part`${n} files`,
            },
          )}`,
        ]
      : []),
  ];
  if (picked.length + rest.length === 0)
    return gt`You can send this to ${{ agent }} without an answer.`;
  // Nesting keeps each piece in order without keys.
  const contents = answerList(locale, picked, rest).reduce<ReactNode>(
    (list, { text, choice }) => (
      <>
        {list}
        {choice ? <b dir="auto">{text}</b> : text}
      </>
    ),
    null,
  );
  return (
    <T>
      <Var>{agent}</Var> gets <Var>{contents}</Var>.
    </T>
  );
}

export function InboxQuestion({
  threadRef,
  projection,
  requestId,
  live,
  snoozed = false,
  openChat,
  machine,
  project,
  agent,
  onContext,
}: {
  threadRef: ScopedThreadRef;
  projection: ThreadStructure;
  requestId: RuntimeRequestId;
  live: boolean;
  snoozed?: boolean;
  openChat: () => void;
  item?: AttentionItem;
  machine?: string;
  project?: string;
  projectKey?: string;
  agent?: string;
  /** Shows the conversation beside the request. Without it, Open chat leaves the Inbox. */
  onContext?: () => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const { thread } = projection;
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const workspace = useProject(scopeProjectRef(environmentId, thread.projectId));
  const models = useProjectModelChoices(environmentId, thread.projectId);
  const asker = agent ?? agentNames(models, thread.modelSelection).agent;
  const [error, setError] = useState<string | null>(null);
  const summaryId = useId();
  const decision = useInboxDecision(threadRef, requestId);
  const promptRef = useRef("");
  const composerRef = useRef(null);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const scope = {
    environmentId,
    activeThreadId: threadId,
    supportsQuestionAttachments: !!useServerConfigs().get(environmentId),
  };
  const requests = usePendingThreadRequests({
    ...scope,
    serverProjection: projection,
    composerDraftTarget: threadRef,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError: (_, message) => setError(message),
  });
  const ask =
    requests.activePendingUserInput?.requestId === requestId
      ? requests.activePendingUserInput
      : null;
  const { activePendingDraftAnswers: drafts, activePendingResolvedAnswers: answers } =
    usePendingUserInputDraft({ ...scope, activePendingUserInput: ask });
  const route = ask ? requests.answerRoute : undefined;
  const receiver = route
    ? (models.entries.find((one) => one.instanceId === route.receiver)?.displayName ??
      route.receiver)
    : asker;
  const sent = decision.state === "sent";
  const pending = decision.state === "sending" || requests.activePendingIsResponding;
  const unavailable =
    ask?.responseCapability === "not_resumable"
      ? gt`Provider process is gone. Interrupt or restart the run to respond.`
      : !live
        ? gt`Reconnect to respond to this request.`
        : !allowed
          ? gt`This connection is view only. You can still read the conversation.`
          : !ask?.questions.length ||
              ask.questions.some(
                (q) => q.required !== false && q.allowCustomAnswer === false && !q.options.length,
              )
            ? gt`Open chat to see the latest request.`
            : route?.blocked === "moved"
              ? gt`Switch back to the original provider to answer this question.`
              : route?.blocked === "unavailable"
                ? gt`${{ provider: receiver }} provider is unavailable.`
                : null;
  const interactive = !snoozed && unavailable === null;
  const disabled = !interactive || pending || sent;
  async function send() {
    if (disabled || !answers || !decision.record("sending")) return;
    setError(null);
    try {
      const result = await requests.submitActiveAnswers();
      if (result?._tag === "Success") {
        decision.record("sent", "answered");
      } else {
        decision.record("failed");
      }
    } catch {
      decision.record("failed");
    }
  }
  const failure = error ?? (decision.state === "failed" ? gt`Failed to submit user input.` : null);
  const actions = (
    <div className="cq-ib-answer-actions">
      {sent ? (
        <p role="status" className="cq-ib-answer-sent">
          <Check size={17} aria-hidden />
          {gt`Answer sent`}
        </p>
      ) : (
        interactive &&
        ask && (
          <p id={summaryId}>
            {ask.questions.some((q) => drafts[q.id]?.attachmentsBlocked) ? (
              gt`Wait for attachments to finish uploading, or remove failed uploads.`
            ) : (
              <SendSummary
                summary={answerSummary(ask.questions, drafts)}
                questions={ask.questions}
                agent={receiver}
              />
            )}
            {route?.busy &&
              ` ${gt`Your answer will go to ${{ provider: receiver }} because it is still working.`}`}
          </p>
        )
      )}
      {failure && (
        <p className="cq-letter-note" role="alert">
          {failure}
        </p>
      )}
      {interactive && (
        <button
          type="button"
          className="cq-letter-primary"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          aria-describedby={sent ? undefined : summaryId}
          disabled={disabled || !answers}
          onClick={send}
        >
          {decision.state === "sending" ? gt`Sending…` : gt`Send answer`}
          <kbd aria-hidden>{isMacPlatform(navigator.platform) ? "⌘ Enter" : "Ctrl Enter"}</kbd>
        </button>
      )}
      <button
        type="button"
        className={interactive ? "cq-letter-chat" : "cq-letter-primary"}
        disabled={decision.state === "sending"}
        onClick={openChat}
      >
        <MessageSquare aria-hidden />
        {interactive ? gt`Answer in chat` : gt`Open chat`}
      </button>
    </div>
  );
  const note = unavailable && !sent && (
    <p className="cq-letter-note" role="status">
      {unavailable}
    </p>
  );

  return (
    <div
      className="cq-ib-questions"
      aria-busy={decision.state === "sending"}
      onKeyDown={(event) => {
        if (
          !interactive ||
          event.key !== "Enter" ||
          !(event.metaKey || event.ctrlKey) ||
          event.shiftKey ||
          event.altKey ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void send();
      }}
    >
      <div className="fi-ask">
        <Sky />
        <Source
          agent={asker}
          driverKind={
            models.entries.find((one) => one.instanceId === thread.modelSelection.instanceId)
              ?.driverKind
          }
          title={thread.title}
          place={project && machine ? gt`${{ project }} on ${{ machine }}` : project}
          askedAt={ask?.createdAt ?? null}
          onOpen={onContext ?? openChat}
        />
        {ask?.questions.map((question, index) => {
          const { title, detail } = questionText(question);
          const last = index === ask.questions.length - 1;
          const answer = drafts[question.id];
          const step = [
            ...(ask.questions.length > 1
              ? [gt`Part ${{ part: index + 1 }} of ${{ total: ask.questions.length }}`]
              : []),
            // Only written answers may be left out; a list of choices always needs one.
            ...(question.required === false && !question.options.length ? [gt`Optional`] : []),
          ].join(" · ");
          return (
            <fieldset
              key={question.id}
              className="cq-ib-question"
              data-size={title.length > 150 ? "long" : title.length > 75 ? "medium" : "short"}
            >
              <legend>
                <hgroup>
                  <h3 className="cq-letter-heading" tabIndex={-1} dir="auto">
                    {title}
                  </h3>
                  {step && <p>{step}</p>}
                </hgroup>
              </legend>
              <div className="fi-ask-part">
                {detail && (
                  <ChatMarkdown
                    className="fi-ask-detail"
                    text={detail}
                    cwd={thread.worktreePath ?? workspace?.workspaceRoot}
                    threadRef={threadRef}
                    lineBreaks
                  />
                )}
                {index === 0 && note}
                {question.options.length > 0 && (
                  <InboxOptions
                    question={question}
                    answer={answer}
                    disabled={disabled}
                    threadRef={threadRef}
                    agent={asker}
                    cwd={thread.worktreePath ?? workspace?.workspaceRoot}
                    onSelect={(value) =>
                      requests.onSelectActivePendingUserInputOption(question.id, value)
                    }
                  />
                )}
                {question.allowCustomAnswer !== false && (
                  <InboxQuestionAnswer
                    threadRef={threadRef}
                    ask={ask}
                    question={question}
                    answer={answer}
                    locked={disabled}
                    unsent={!pending && !sent}
                    onChange={(value) =>
                      requests.onChangeActivePendingUserInputCustomAnswer(question.id, value)
                    }
                    onError={setError}
                  />
                )}
                {last && actions}
              </div>
            </fieldset>
          );
        })}
        {!ask?.questions.length && (
          <div className="cq-ib-question">
            <h3 className="cq-letter-heading" tabIndex={-1} dir="auto">
              {thread.title}
            </h3>
            <div className="fi-ask-part">
              {note}
              {actions}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
