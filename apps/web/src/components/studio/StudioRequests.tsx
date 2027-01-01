import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  canWaitForResources,
  isWorking,
  type TeammateAsk,
  teammateAsks,
  teammateThreads,
  type TeammateWait,
  teammateWaits,
} from "@t3tools/client-runtime/state/studio-requests";
import type {
  ApprovalResponder,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type HeadroomEntry,
  type RoleTeam,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, HourglassIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  useProject,
  useQuietThreadProjection,
  useServerConfigs,
  useThreadError,
  useThreadStatus,
} from "~/state/entities";
import { headroomEnvironment } from "~/state/headroom";
import { useEnvironmentConnection } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { RequestCollapsed } from "../chat/RequestFrame";
import { RequestQuestionFooter } from "../chat/RequestQuestionFooter";
import { ApprovalRequest } from "../chat/TimelinePendingApprovalRow";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { useProjectModelChoices } from "../chat/useProjectModelChoices";
import { RunNowButton } from "../headroom/HeadroomRunNow";
import { useHeadroomRunNow } from "../headroom/useHeadroom";
import { RoleAvatar } from "../roles/RoleIdentity";
import { useInboxDecision } from "../sidebar/InboxDecisions";
import { InboxQuestionAnswer } from "../sidebar/InboxQuestionAnswer";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { OpenStudioThread } from "./StudioReferences";
import "./StudioRequests.css";

const threadsKey = (environmentId: EnvironmentId, threadIds: readonly ThreadId[]) =>
  JSON.stringify([environmentId, ...threadIds]);
const parseThreadsKey = (key: string) => JSON.parse(key) as [EnvironmentId, ...ThreadId[]];

const childAsksAtom = Atom.family((key: string) => {
  const [environmentId, ...threadIds] = parseThreadsKey(key);
  return Atom.make(
    (get): ReadonlyMap<ThreadId, readonly EnvironmentThreadShell[]> =>
      new Map(
        threadIds.map((threadId) => [
          threadId,
          get(environmentThreadShells.childThreadInputsAtom({ environmentId, threadId })),
        ]),
      ),
  ).pipe(Atom.withLabel("web-studio:child-asks"));
});

const waitsAtom = Atom.family((key: string) => {
  const [environmentId, ...threadIds] = parseThreadsKey(key);
  return Atom.make((get): ReadonlyMap<ThreadId, readonly HeadroomEntry[]> => {
    const entries = new Map<ThreadId, readonly HeadroomEntry[]>();
    for (const threadId of threadIds) {
      const result = get(headroomEnvironment.state({ environmentId, input: { threadId } }));
      if (AsyncResult.isSuccess(result)) entries.set(threadId, result.value.entries);
    }
    return entries;
  }).pipe(Atom.withLabel("web-studio:waits"));
});

/** What the whole team waits for the person to answer or start. */
export function useStudioRequests({
  environmentId,
  team,
  shells,
}: {
  readonly environmentId: EnvironmentId;
  readonly team: RoleTeam | null;
  /** The project's chats. */
  readonly shells: readonly EnvironmentThreadShell[];
}) {
  const hasHeadroom = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.headroom === true,
  );
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const threads = teammateThreads(team, shells);
  const childrenOf = useAtomValue(
    childAsksAtom(
      threadsKey(
        environmentId,
        threads.map(({ shell }) => shell.id),
      ),
    ),
  );
  const held =
    hasHeadroom && canRead ? threads.filter(({ shell }) => canWaitForResources(shell)) : [];
  const entriesOf = useAtomValue(
    waitsAtom(
      threadsKey(
        environmentId,
        held.map(({ shell }) => shell.id),
      ),
    ),
  );
  return { asks: teammateAsks(threads, childrenOf), waits: teammateWaits(held, entriesOf) };
}

/** A request that leaves takes its focused button along, so the next one, or the composer, gets it. */
function passFocusFrom(card: HTMLElement) {
  if (!card.contains(card.ownerDocument.activeElement)) return;
  const cards = [
    ...(card
      .closest("[data-studio-requests]")
      ?.querySelectorAll<HTMLElement>("[data-studio-ask]") ?? []),
  ];
  const at = cards.indexOf(card);
  const next =
    cards[at + 1] ??
    cards[at - 1] ??
    card
      .closest("[data-studio-talk]")
      ?.querySelector<HTMLElement>("[data-studio-composer] textarea");
  next?.focus({ preventScroll: true });
}

/** Holds focus while a decision is on its way, which disables the button that sent it. */
function useAskCard() {
  const card = useRef<HTMLDivElement | null>(null);
  const attach = useStableCallback((node: HTMLDivElement) => {
    card.current = node;
    return () => {
      passFocusFrom(node);
      card.current = null;
    };
  });
  return { attach, hold: () => card.current?.focus({ preventScroll: true }) };
}

/** Only a synced chat on a live connection shows requests that are certainly still open. */
type Link = "live" | "syncing" | "offline";

function Note({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="text-xs text-muted-foreground wrap-anywhere">
      {children}
    </p>
  );
}

function Failure({ children }: { readonly children: ReactNode }) {
  return (
    <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
      {children}
    </p>
  );
}

function TeammateApproval({
  thread,
  approval,
  link,
  workspace,
}: {
  readonly thread: ScopedThreadRef;
  readonly approval: ThreadPendingApproval;
  readonly link: Link;
  readonly workspace: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = thread;
  const { attach, hold } = useAskCard();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope, "current");
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const { state, error, record } = useInboxDecision(thread, approval.requestId);
  const [denied, setDenied] = useState(false);
  const sent = state === "sent";

  const decide: ApprovalResponder = async (requestId, decision, feedback) => {
    if (
      link !== "live" ||
      requestId !== approval.requestId ||
      approval.responseCapability !== "live" ||
      (feedback !== undefined && !approval.supportsFeedback)
    ) {
      return;
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope, "current")) {
      setDenied(true);
      return;
    }
    if (!record("sending")) return;
    setDenied(false);
    hold();
    const result = await respond({
      environmentId,
      input: {
        threadId,
        requestId,
        decision,
        ...(feedback === undefined ? {} : { feedback }),
      },
    }).catch(() => undefined);
    if (result?._tag === "Success") {
      const scope = approval.options?.find((option) => option.decision === decision)?.scope;
      record(
        "sent",
        scope === "thread"
          ? "thread"
          : (
              {
                accept: "allowed",
                acceptForSession: "session",
                acceptAlways: "always",
                decline: "declined",
                cancel: "cancelled",
              } as const
            )[decision],
      );
      return result;
    }
    const reason =
      result && !isAtomCommandInterrupted(result)
        ? thrownErrorMessage(squashAtomCommandFailure(result), m)
        : undefined;
    record("failed", undefined, reason ?? undefined);
    return result;
  };

  return (
    <div ref={attach} tabIndex={-1} data-studio-ask="" className="flex flex-col gap-1.5">
      <ApprovalRequest
        threadRef={thread}
        environmentId={environmentId}
        approval={approval}
        workspace={workspace}
        primary
        canOperateThread={canOperate && link === "live" && !sent}
        respondingRequestIds={state === "sending" ? [approval.requestId] : []}
        onRespondToApproval={decide}
      />
      {sent ? (
        <Note>{gt`Decision sent`}</Note>
      ) : (
        link !== "offline" &&
        (link === "syncing" || !canOperate) && (
          <Note>
            {link === "syncing"
              ? gt`Loading…`
              : gt`View only. Respond from a session with permission.`}
          </Note>
        )
      )}
      {(denied || state === "failed") && (
        <Failure>
          {denied
            ? gt`This connection cannot change threads.`
            : (error ?? gt`Failed to submit approval decision.`)}
        </Failure>
      )}
    </div>
  );
}

function TeammateQuestion({
  thread,
  projection,
  input,
  more,
  link,
  working,
  workspace,
  onOpen,
}: {
  readonly thread: ScopedThreadRef;
  readonly projection: EnvironmentThreadStructure["projection"];
  readonly input: ThreadPendingUserInput;
  /** Questions of the same chat that follow this one. */
  readonly more: number;
  readonly link: Link;
  readonly working: boolean;
  readonly workspace: string | undefined;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = thread;
  const { attach, hold } = useAskCard();
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const models = useProjectModelChoices(environmentId, projection.thread.projectId);
  const decision = useInboxDecision(thread, input.requestId);
  const promptRef = useRef("");
  const composerRef = useRef(null);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const scope = {
    environmentId,
    activeThreadId: threadId,
    supportsQuestionAttachments: useServerConfigs().has(environmentId),
  };
  const requests = usePendingThreadRequests({
    ...scope,
    serverProjection: projection,
    composerDraftTarget: thread,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError: (_, message) => setError(message),
  });
  const ask =
    requests.activePendingUserInput?.requestId === input.requestId
      ? requests.activePendingUserInput
      : null;
  const {
    activePendingDraftAnswers: drafts,
    activePendingResolvedAnswers: answers,
    activePendingProgress: progress,
    activePendingQuestionIndex: index,
  } = usePendingUserInputDraft({ ...scope, activePendingUserInput: ask });
  const question = progress?.activeQuestion;
  if (!ask || !question) return null;

  const route = requests.answerRoute;
  const receiver =
    route && (route.redirected || route.blocked || route.busy)
      ? (models.entries.find((entry) => entry.instanceId === route.receiver)?.displayName ??
        route.receiver)
      : undefined;
  const gone = ask.responseCapability === "not_resumable";
  const unavailable = gone
    ? gt`Provider process is gone. Interrupt or restart the run to respond.`
    : link === "offline"
      ? gt`Reconnect to respond to this request.`
      : link === "syncing"
        ? gt`Loading…`
        : !canOperate
          ? gt`View only. Respond from a session with permission.`
          : route?.blocked === "moved"
            ? gt`Switch back to the original provider to answer this question.`
            : route?.blocked === "unavailable"
              ? gt`${{ provider: receiver }} provider is unavailable.`
              : null;
  const sent = decision.state === "sent";
  const sending = !gone && (decision.state === "sending" || requests.activePendingIsResponding);
  const locked = unavailable !== null || sending || sent;
  const reviewing = requests.reviewingPendingAnswers;
  const asynchronous = ask.responseMode === "message" || ask.responseCapability === "message";
  const { questions, requestId } = ask;

  async function submit() {
    if (locked || !progress?.canAdvance) return;
    setError(null);
    if (questions.length > 1 && !reviewing) {
      requests.onAdvanceActivePendingUserInput();
      return;
    }
    if (!answers || !decision.record("sending")) return;
    hold();
    const result = await requests.submitActiveAnswers()?.catch(() => undefined);
    if (result?._tag === "Success") decision.record("sent", "answered");
    else decision.record("failed");
  }
  function submitFromKeyboard(event: KeyboardEvent) {
    if (
      event.key !== "Enter" ||
      !(event.metaKey || event.ctrlKey) ||
      event.shiftKey ||
      event.altKey ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      !event.currentTarget.contains(event.target as Node)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void submit();
  }

  if (collapsed) {
    return (
      <div ref={attach} tabIndex={-1} data-studio-ask="">
        <RequestCollapsed
          kind={asynchronous ? "async" : "question"}
          title={<span dir="auto">{question.question}</span>}
          onExpand={() => setCollapsed(false)}
        />
      </div>
    );
  }
  const failure = error ?? (decision.state === "failed" ? gt`Failed to submit user input.` : null);
  return (
    <div ref={attach} tabIndex={-1} data-studio-ask="" className="flex flex-col gap-1.5">
      <form
        className="cq-rq-card"
        aria-label={gt`Your answer`}
        aria-busy={sending}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={submitFromKeyboard}
      >
        {/* A digit picks an option in the chat that is open. Here several questions can be. */}
        <BackgroundThreadContext value>
          <ComposerPendingUserInputPanel
            embedded
            pendingUserInputs={[ask]}
            cwd={workspace}
            threadRef={thread}
            disabled={locked}
            unavailableReason={unavailable}
            respondingRequestIds={sending ? [requestId] : []}
            answers={drafts}
            questionIndex={index}
            reviewing={reviewing}
            turnFinished={!working}
            receivingProvider={receiver}
            answerBlocked={route?.blocked}
            receiverBusy={route?.busy}
            onToggleOption={requests.onSelectActivePendingUserInputOption}
            onAdvance={requests.onAdvanceActivePendingUserInputStable}
            onStep={requests.onStepPendingQuestion}
            onCollapse={() => setCollapsed(true)}
          />
        </BackgroundThreadContext>
        <div data-studio-ask-answer="">
          {!reviewing && question.allowCustomAnswer !== false && (
            <InboxQuestionAnswer
              key={question.id}
              threadRef={thread}
              ask={ask}
              question={question}
              answer={drafts[question.id]}
              locked={locked}
              unsent={!sending && !sent}
              onChange={(value) =>
                requests.onChangeActivePendingUserInputCustomAnswer(question.id, value)
              }
              onError={setError}
            />
          )}
          {drafts[question.id]?.attachmentsBlocked && (
            <Note>{gt`Wait for attachments to finish uploading, or remove failed uploads.`}</Note>
          )}
          {!gone && !sent && (
            <RequestQuestionFooter
              index={index}
              count={questions.length}
              reviewing={reviewing}
              sending={sending}
              disabled={locked || !progress?.canAdvance}
              complete={answers !== null}
              startTurn={asynchronous && !working}
              onBack={requests.onPreviousActivePendingUserInputQuestion}
              onChat={onOpen}
              onDismiss={
                asynchronous && ask.dismissible && !locked
                  ? () => {
                      setError(null);
                      hold();
                      void requests.onDismissUserInput(requestId);
                    }
                  : undefined
              }
              onPreview={undefined}
            >
              {null}
            </RequestQuestionFooter>
          )}
        </div>
      </form>
      {sent && <Note>{gt`Answer sent`}</Note>}
      {more > 0 && (
        <Note>
          {gt`${plural(
            { count: more },
            {
              one: part`${{ count: more }} more question follows this one.`,
              other: part`${{ count: more }} more questions follow this one.`,
            },
          )}`}
        </Note>
      )}
      {failure && !sent && <Failure>{failure}</Failure>}
    </div>
  );
}

/** One chat's open requests. Its transcript loads only while it asks. */
function TeammateAskRow({
  ask: { role, thread, shell, child },
  onOpen,
}: {
  readonly ask: TeammateAsk;
  readonly onOpen: (thread: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const titleId = useId();
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(thread));
  const projection = useQuietThreadProjection(thread)?.projection;
  const status = useThreadStatus(thread);
  const unreadable = useThreadError(thread) !== null;
  const { connection } = useEnvironmentConnection(thread.environmentId);
  const project = useProject(scopeProjectRef(thread.environmentId, shell.projectId));
  const synced = status === "live";
  const link = connection?.phase !== "connected" ? "offline" : synced ? "live" : "syncing";
  const workspace = shell.worktreePath ?? project?.workspaceRoot;
  const approvals = pending?.approvals ?? [];
  const questions = (pending?.userInputs ?? []).toSorted((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  );
  const [question] = questions;
  const request = shell.source.pendingRuntimeRequest;
  const elsewhere = request?.userOnly
    ? gt`This needs a private answer. Open the chat to give it.`
    : !request && shell.hasPendingUserInput
      ? gt`This waits for something only you can do. Open the chat to see what.`
      : null;
  const empty = approvals.length === 0 && !question;
  // The chat list can still name a request that the chat itself has already closed.
  if (empty && !elsewhere && synced) return null;
  return (
    <li>
      <article data-studio-message="" aria-labelledby={titleId}>
        <RoleAvatar role={role} />
        <header className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
          <h3 id={titleId} className="min-w-0 font-medium wrap-anywhere">
            <bdi>@{role.name}</bdi>
            {child && (
              <>
                {" · "}
                <bdi className="text-muted-foreground">{child}</bdi>
              </>
            )}
          </h3>
          <Badge variant="you" size="sm">
            {gt({ context: "status of an agent role that waits for the person" })`Needs you`}
          </Badge>
          <div className="ms-auto shrink-0">
            <Button size="xs" variant="ghost-muted" onClick={() => onOpen(thread)}>
              {gt`Open chat`}
              <ArrowUpRightIcon aria-hidden />
            </Button>
          </div>
        </header>
        <div data-studio-message-body="" className="flex flex-col gap-2.5">
          {approvals.map((approval) => (
            <TeammateApproval
              key={approval.requestId}
              thread={thread}
              approval={approval}
              link={link}
              workspace={workspace}
            />
          ))}
          {question && projection && (
            <TeammateQuestion
              key={question.requestId}
              thread={thread}
              projection={projection}
              input={question}
              more={questions.length - 1}
              link={link}
              working={isWorking(shell)}
              workspace={workspace}
              onOpen={() => onOpen(thread)}
            />
          )}
          {elsewhere && <Note>{elsewhere}</Note>}
          {empty && !elsewhere && (
            <Note>
              {unreadable
                ? gt`This request could not be loaded. Open the chat to answer it.`
                : gt`Loading…`}
            </Note>
          )}
        </div>
      </article>
    </li>
  );
}

function TeammateWaits({
  environmentId,
  waits,
}: {
  readonly environmentId: EnvironmentId;
  readonly waits: readonly TeammateWait[];
}) {
  const gt = useGT();
  const runNow = useHeadroomRunNow(environmentId);
  if (waits.length === 0) return null;
  return (
    <li className="flex min-w-0 flex-col gap-2">
      {waits.map(({ role, entry }) => (
        <div key={entry.id} data-studio-message="" data-studio-wait={entry.id}>
          <RoleAvatar role={role} />
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <HourglassIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <p className="min-w-0 flex-1 wrap-anywhere">
              <span className="font-medium">{gt`@${{ role: role.name }} waits for resources`}</span>
              <span className="text-muted-foreground">
                {entry.ticketId && ` · ${entry.ticketId}`} · <bdi>{entry.reason}</bdi>
              </span>
            </p>
            {runNow && <RunNowButton runNow={runNow} entry={entry} />}
          </div>
        </div>
      ))}
      {runNow && waits.length > 1 && (
        <div className="flex justify-end">
          <Button
            size="compact"
            variant="outline"
            title={gt`Start without waiting for free resources`}
            disabled={runNow.starting !== null}
            onClick={() => void runNow.startAll(waits.map(({ entry }) => entry))}
          >
            {runNow.startingAll ? gt`Starting…` : gt`Run all`}
          </Button>
        </div>
      )}
    </li>
  );
}

/** Permissions, questions and resource waits of every teammate, each answered in its own chat. */
export function StudioRequests({
  environmentId,
  requests: { asks, waits },
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly requests: ReturnType<typeof useStudioRequests>;
  readonly onOpenThread: OpenStudioThread;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  // A delegated task can run on another machine, which the room's own links do not reach.
  const open = (thread: ScopedThreadRef) =>
    thread.environmentId === environmentId
      ? onOpenThread(thread.threadId)
      : void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(thread),
        });
  return (
    <section data-studio-requests="" aria-label={gt`Waiting for you`}>
      <ul role="list" className="flex min-w-0 flex-col gap-5">
        {asks.map((ask) => (
          <TeammateAskRow key={ask.key} ask={ask} onOpen={open} />
        ))}
        <TeammateWaits environmentId={environmentId} waits={waits} />
      </ul>
    </section>
  );
}
