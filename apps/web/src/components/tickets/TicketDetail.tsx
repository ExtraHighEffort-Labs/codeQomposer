import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  TICKET_FIX_LIMIT,
  type TicketDiff,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  CircleCheckIcon,
  CircleIcon,
  RefreshCwIcon,
  WrenchIcon,
} from "lucide-react";
import { type MouseEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useStore } from "zustand";

import { observeResize } from "~/lib/observeResize";
import { createTurnAttemptResolver } from "~/session-logic";
import { useQuietThreadProjection } from "~/state/entities";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { ticketDetailSnapshot } from "~/state/ticketDetailDiff";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { liveRunActivity } from "../chat/LiveRunDetails.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { TicketActions } from "./TicketActions";
import { TicketActivity, useTicketAgent } from "./TicketActivity";
import { TicketEditForm, useTaskDraft } from "./TicketEditForm";
import { TicketNotes } from "./TicketNotes";
import { TicketReceipt } from "./TicketReceipt";
import {
  type DetailProps,
  type TaskTab,
  createSteerDrafts,
  isVerified,
  steerDraftKey,
} from "./TicketsPanel.logic";
import { MessageAuthor, TicketSummary, ticketTone } from "./TicketSummary";
import { TicketThreadLink } from "./TicketThreadLink";
import { TicketWalkthroughButton } from "./TicketWalkthrough";
import { TicketPatch } from "./TicketWalkthroughPatch";

function TicketWork({ ticket, threadRef, projectId }: DetailProps) {
  const gt = useGT();
  const allowed = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const child = useTicketAgent(threadRef, ticket)?.child;
  const target =
    allowed &&
    child &&
    child.id === ticket.childThreadId &&
    child.projectId === projectId &&
    child.lineage.relationshipToParent === "subagent"
      ? scopeThreadRef(threadRef.environmentId, child.id)
      : null;
  const detail = useQuietThreadProjection(target);
  if (!allowed) return null;
  if (!child) return <TicketActivity threadRef={threadRef} ticket={ticket} />;
  if (!target) return null;
  const projection = detail?.projection.thread.id === target.threadId ? detail.projection : null;
  const runId = child.runtime?.activeRunId ?? child.latestRun?.runId;
  const run = projection?.runs.find((entry) => entry.id === runId);
  if (run?.status === "rolled_back") return null;
  const resolve = projection && run?.activeAttemptId ? createTurnAttemptResolver(projection) : null;
  const { steps } = liveRunActivity(projection, runId);
  const done = steps.filter((step) => step.status === "completed").length;
  const current = steps.find((step) => step.status === "running");
  const tool =
    run &&
    projection?.visibleTurnItems.findLast(({ item, sourceThreadId, visibility }) => {
      if (
        visibility !== "local" ||
        sourceThreadId !== target.threadId ||
        item.threadId !== target.threadId ||
        item.runId !== run.id ||
        item.toolNonExecutionKind
      )
        return false;
      const attempt = resolve?.(item);
      if (attempt && attempt.id !== run.activeAttemptId) return false;
      return (
        item.type === "command_execution" ||
        item.type === "file_change" ||
        item.type === "dynamic_tool" ||
        item.type === "file_search" ||
        item.type === "web_search"
      );
    })?.item;
  const action =
    tool?.type === "command_execution"
      ? tool.description || tool.title || gt`Command`
      : tool?.type === "file_change"
        ? tool.fileName
        : tool?.type === "dynamic_tool"
          ? tool.title || tool.toolName
          : tool?.type === "file_search"
            ? gt`File search`
            : tool?.type === "web_search"
              ? gt`Web search`
              : null;
  const statuses = {
    idle: gt`Idle`,
    pending: gt`Pending`,
    running: gt`Running`,
    waiting: gt`Waiting`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    interrupted: gt`Interrupted`,
    cancelled: gt`Cancelled`,
  };
  return (
    <>
      <TicketActivity threadRef={threadRef} ticket={ticket} />
      {(steps.length > 0 || action) && (
        <div className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border bg-muted/20 px-3 py-2.5 text-xs">
          {steps.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium">
                <span className="tabular-nums">{gt`Subagent steps · ${{ done }}/${{ total: steps.length }}`}</span>
                {current && <bdi className="ms-2 text-muted-foreground">{current.text}</bdi>}
              </summary>
              <ol className="mt-2 grid gap-1.5">
                {steps.map((step) => (
                  <li
                    key={step.id}
                    className="flex items-start gap-2"
                    aria-current={step === current ? "step" : undefined}
                  >
                    <span
                      className={
                        step.status === "running" ? "text-info-foreground" : "text-muted-foreground"
                      }
                    >
                      {statuses[step.status]}
                    </span>
                    <bdi>{step.text}</bdi>
                  </li>
                ))}
              </ol>
            </details>
          )}
          {tool && action && (
            <div className="flex min-w-0 items-center gap-2">
              <WrenchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="shrink-0 font-medium">{statuses[tool.status]}</span>
              <span dir="auto" className="line-clamp-2 min-w-0 text-muted-foreground">
                {action}
              </span>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// Returning to All tasks unmounts the conversation, even while a send is pending.
const steerDrafts = createSteerDrafts();

function TicketConversation(props: DetailProps & { readonly active: boolean }) {
  const { ticket, threadRef, board, active } = props;
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const allowed = useAtomValue(ticketEnvironment.steer.permissionAtom(environmentId));
  const resolve = useMessages();
  const steer = useAtomCommand(ticketEnvironment.steer, { reportFailure: false });
  const key = steerDraftKey(props, ticket.id);
  const draft = useStore(steerDrafts.store, (drafts) => drafts.get(key));
  const text = draft?.text ?? "";
  const sending = draft?.sending ?? false;
  const messages = board.messages.filter((item) => item.ticketId === ticket.id);
  const stream = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const content = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow new messages and resized live steps until the reader scrolls back.
  useLayoutEffect(() => {
    const log = stream.current;
    const body = content.current;
    if (!active || !log || !body) return;
    return observeResize([body, log], () => {
      if (follow.current && body.childElementCount > 1) log.scrollTop = log.scrollHeight;
    });
  }, [active]);

  async function send() {
    if (!allowed || !ticket.childThreadId) return;
    const pending = steerDrafts.beginSend(key);
    if (!pending) return;
    const result = await steer({
      environmentId,
      input: { threadId, ticketId: ticket.id, message: pending.message },
    });
    pending.finish(result._tag === "Success");
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: formatEnvironmentQueryError(result.cause, resolve),
      });
    }
  }
  return (
    <div className="flex h-full min-w-0 flex-col gap-3">
      <div
        ref={stream}
        role="log"
        tabIndex={0}
        aria-label={gt`Task conversation`}
        className="min-h-0 flex-1 overflow-y-auto rounded-xl focus-visible:outline-2 focus-visible:outline-ring"
        onScroll={({ currentTarget }) => {
          if (!currentTarget.clientHeight) return;
          follow.current =
            currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop < 24;
        }}
      >
        {!!board.archivedMessages && (
          <p className="mb-2.5 px-0.5 text-xs text-muted-foreground">
            {gt`Earlier Swarm messages are kept but not shown here.`}
          </p>
        )}
        <div ref={content} className="grid grid-cols-1 gap-2.5 text-sm leading-relaxed">
          <article className="min-w-0 rounded-xl border border-s-2 border-s-success bg-success/4 px-3.5 py-3">
            <header className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
              <strong className="font-semibold text-success-foreground">{gt`Lead · Assignment`}</strong>
              <span className="text-muted-foreground tabular-nums">{gt`${{ count: ticket.fixes }}/${{ limit: TICKET_FIX_LIMIT }} fixes requested`}</span>
            </header>
            <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
              {ticket.task}
            </p>
            {ticket.worktree && (
              <p
                dir="ltr"
                className="mt-2 border-t pt-2 font-mono text-xs text-muted-foreground wrap-anywhere"
              >
                {ticket.worktree}
              </p>
            )}
          </article>
          {messages.map((message) => (
            <article
              key={message.id}
              className={`grid min-w-0 grid-cols-1 gap-1 rounded-xl border border-s-2 px-3.5 py-3 ${message.from === "lead" ? "border-s-success bg-success/4" : message.from === "human" ? "border-s-warning bg-warning/5" : "border-s-info bg-info/4"}`}
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <strong className="font-semibold">
                  <MessageAuthor from={message.from} />
                </strong>
                <time className="text-muted-foreground tabular-nums" dateTime={message.createdAt}>
                  {new Date(message.createdAt).toLocaleTimeString(undefined, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              <p className="whitespace-pre-wrap wrap-anywhere" dir="auto">
                {message.text}
              </p>
            </article>
          ))}
          {active && ticket.childThreadId && <TicketWork {...props} />}
        </div>
      </div>
      {allowed &&
        ticket.childThreadId &&
        ticket.status !== "verified" &&
        ticket.status !== "cancelled" && (
          <form
            className="grid shrink-0 grid-cols-1 gap-1.5 rounded-xl border bg-muted/30 p-2.5 shadow-xs focus-within:border-ring/60"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <div className="flex flex-wrap items-center justify-end gap-2">
              <div className="min-w-0 flex-1 basis-36">
                <Input
                  size="compact"
                  required
                  maxLength={8000}
                  readOnly={sending}
                  value={text}
                  aria-label={gt`Steer ${{ ticketId: ticket.id }} subagent`}
                  placeholder={gt`Message the subagent…`}
                  onChange={(event) => steerDrafts.edit(key, event.target.value)}
                />
              </div>
              <Button size="compact" type="submit" disabled={!text.trim() || sending}>
                <ArrowUpIcon aria-hidden="true" />
                {sending ? gt`Sending…` : gt`Steer`}
              </Button>
            </div>
            <p className="px-0.5 text-xs text-muted-foreground">{gt`The lead gets a copy.`}</p>
          </form>
        )}
    </div>
  );
}

function TicketFile({
  file,
  single,
}: {
  readonly file: TicketDiff["files"][number];
  readonly single: boolean;
}) {
  const [expanded, setExpanded] = useState(single);
  return (
    <details
      className="rounded-lg border"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer px-2.5 py-2 font-mono wrap-anywhere" dir="ltr">
        {file.path} <span className="text-success-foreground">+{file.additions}</span>{" "}
        <span className="text-destructive-foreground">−{file.deletions}</span>
      </summary>
      {expanded && (
        <pre
          dir="ltr"
          tabIndex={0}
          className="max-h-[55dvh] overflow-auto border-t bg-muted/20 p-2"
        >
          <TicketPatch patch={file.patch} />
        </pre>
      )}
    </details>
  );
}

function useTicketDiff({ threadRef, ticket }: DetailProps, active: boolean) {
  const { environmentId, threadId } = threadRef;
  const allowed = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const queryFor = active ? ticketEnvironment.diff : ticketDetailSnapshot;
  const query = useEnvironmentQuery(
    allowed && ticket.childThreadId
      ? queryFor({ environmentId, input: { threadId, ticketId: ticket.id } })
      : null,
  );
  return { allowed, query, diff: query.isSuccess ? query.data : null };
}

function DiffCounts({ diff }: { readonly diff: TicketDiff }) {
  const gt = useGT();
  const added = diff.files.reduce((sum, file) => sum + file.additions, 0);
  const removed = diff.files.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <span dir="ltr" className="inline-flex items-center gap-1 font-mono text-xs tabular-nums">
      <span className="text-success-foreground">+{added}</span>
      <span className="text-destructive-foreground">−{removed}</span>
      {diff.truncated && (
        <>
          <span aria-hidden="true">…</span>
          <span className="sr-only">{gt`Partial diff`}</span>
        </>
      )}
    </span>
  );
}

function TicketDiffView({
  ticket,
  allowed,
  query,
  diff,
}: Pick<DetailProps, "ticket"> & ReturnType<typeof useTicketDiff>) {
  const gt = useGT();
  if (!allowed) return <p>{gt`File access is required to view changes.`}</p>;
  if (!ticket.childThreadId) {
    return (
      <p>
        {ticket.status === "cancelled"
          ? gt`Cancelled before a subagent started.`
          : gt`Waiting for a subagent.`}
      </p>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-2 text-xs" aria-busy={query.isPending}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground">
          {ticket.isolation === "shared"
            ? gt`Shared checkout. Changes may include other tasks.`
            : gt`Task worktree`}
        </span>
        <Button variant="outline" size="xs" disabled={query.isPending} onClick={query.refresh}>
          <RefreshCwIcon aria-hidden="true" />
          {gt`Refresh`}
        </Button>
      </div>
      {query.error && <p role="alert">{query.error}</p>}
      {!diff && query.isPending && <p role="status">{gt`Loading changes…`}</p>}
      {diff?.truncated && (
        <p className="text-warning-foreground">{gt`Only part of this diff is shown.`}</p>
      )}
      {diff && !diff.files.length && !diff.truncated && <p>{gt`No changes yet.`}</p>}
      {diff && diff.files.length > 0 && (
        <div className="flex items-center gap-2 font-medium tabular-nums">
          {gt`Files shown · ${{ count: diff.files.length }}`}
          <DiffCounts diff={diff} />
        </div>
      )}
      {diff?.files.map((file) => (
        <TicketFile key={file.path} file={file} single={diff.files.length === 1} />
      ))}
    </div>
  );
}

export function TicketDetail(
  props: DetailProps & { readonly initialTab: TaskTab; readonly onBack: () => void },
) {
  const gt = useGT();
  const { ticket, threadRef, board } = props;
  const childId = ticket.childThreadId;
  const [tab, setTab] = useState<string>(props.initialTab);
  const saved = useTaskDraft(props);
  const readOnly = ticket.status === "cancelled" || board.closedAt !== undefined;
  const draft = readOnly ? undefined : saved;
  const changes = useTicketDiff(props, tab === "diff" && !draft);
  const done = ticket.checklist.filter((item) => item.done).length;
  const messages = board.messages.filter((message) => message.ticketId === ticket.id).length;
  const tabs = { chat: gt`Lead ↔ Subagent`, checklist: gt`Checklist`, diff: gt`Diff` };

  function viewDiff({ currentTarget }: MouseEvent<HTMLButtonElement>) {
    const detail = currentTarget.closest("[data-task-detail]");
    flushSync(() => setTab("diff"));
    detail?.querySelector<HTMLElement>('[data-tab="diff"]')?.focus();
  }

  return (
    <div
      data-task-detail=""
      className="mx-auto flex h-full min-h-0 w-full max-w-3xl min-w-0 flex-col gap-3"
    >
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button size="compact" variant="ghost-muted" className="me-auto" onClick={props.onBack}>
          <ArrowLeftIcon aria-hidden="true" />
          {gt`All tasks`}
        </Button>
        <TicketActions {...props} />
        {isVerified(board.spec?.version ?? 0, ticket) && (
          <TicketWalkthroughButton
            threadRef={threadRef}
            projectId={props.projectId}
            board={board}
            ticketId={ticket.id}
          />
        )}
        {childId && (
          <TicketThreadLink environmentId={threadRef.environmentId} threadId={childId}>
            {ticket.mode === "design" ? gt`Open Design thread` : gt`Open thread`}
          </TicketThreadLink>
        )}
      </div>
      <div
        className={`shrink-0 rounded-xl border border-s-2 bg-muted/20 p-3 shadow-xs @lg:p-4 ${ticketTone(ticket, board).border}`}
      >
        <TicketSummary threadRef={threadRef} board={board} ticket={ticket} />
      </div>
      {ticket.issue && (
        <p
          role="alert"
          className="max-h-24 shrink-0 overflow-y-auto rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 whitespace-pre-wrap text-warning-foreground wrap-anywhere"
          dir="auto"
        >
          {ticket.issue}
        </p>
      )}
      <TicketNotes board={board} ticket={ticket} />
      {draft && <TicketEditForm {...props} taskDraft={draft} />}
      <Tabs.Root
        value={tab}
        onValueChange={(value) => setTab(String(value))}
        className={draft ? "hidden" : "flex min-h-60 min-w-0 flex-1 flex-col gap-3"}
      >
        <Tabs.List
          aria-label={gt`Task details`}
          className="flex w-fit max-w-full shrink-0 gap-0.5 overflow-x-auto rounded-xl border bg-muted/60 p-0.5"
        >
          {Object.entries(tabs).map(([value, label]) => (
            <Tabs.Tab
              key={value}
              value={value}
              data-tab={value}
              className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-active:border-border data-active:bg-background data-active:text-foreground data-active:shadow-xs pointer-coarse:min-h-10"
            >
              {value === "chat" ? (
                <>
                  <span className="@max-sm:sr-only">{label}</span>
                  <span className="@sm:hidden" aria-hidden="true">{gt`Chat`}</span>
                </>
              ) : (
                label
              )}
              {value === "chat" && messages > 0 && (
                <span className="rounded-md bg-foreground/6 px-1.5 py-0.5 font-mono tabular-nums">
                  {messages}
                </span>
              )}
              {value === "checklist" && (
                <span
                  dir="ltr"
                  className="rounded-md bg-foreground/6 px-1.5 py-0.5 font-mono tabular-nums"
                >
                  {done}/{ticket.checklist.length}
                </span>
              )}
              {value === "diff" && changes.diff && <DiffCounts diff={changes.diff} />}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <Tabs.Panel value="chat" keepMounted className="min-h-0 flex-1">
          <TicketConversation {...props} active={tab === "chat" && !draft} />
        </Tabs.Panel>
        <Tabs.Panel value="checklist" className="min-h-0 flex-1 overflow-y-auto">
          <ul className="grid grid-cols-1 gap-2">
            {ticket.checklist.map((item, index) => (
              <li
                // oxlint-disable-next-line react/no-array-index-key -- Ticket progress identifies each fixed criterion by position. Labels can repeat.
                key={index}
                className="flex items-start gap-2.5 rounded-xl border bg-muted/20 px-3.5 py-3"
              >
                {item.done ? (
                  <CircleCheckIcon
                    className="mt-0.5 size-4 shrink-0 text-success-foreground"
                    aria-hidden="true"
                  />
                ) : (
                  <CircleIcon
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                )}
                <span className="sr-only">{item.done ? gt`Done` : gt`Pending`}</span>
                <span className="wrap-anywhere" dir="auto">
                  {item.text}
                </span>
              </li>
            ))}
          </ul>
          {ticket.summary && (
            <div className="mt-4">
              <h3 className="mb-1 font-semibold">{gt`Submitted for review`}</h3>
              <p className="whitespace-pre-wrap wrap-anywhere" dir="auto">
                {ticket.summary}
              </p>
            </div>
          )}
          <div className="mt-4 grid grid-cols-1 gap-4 empty:hidden">
            <TicketReceipt
              board={board}
              ticket={ticket}
              threadRef={threadRef}
              onViewDiff={viewDiff}
            />
          </div>
          {ticket.evidence && (
            <div className="mt-4">
              <h3 className="mb-1 font-semibold">{gt`Review evidence`}</h3>
              <p className="whitespace-pre-wrap wrap-anywhere" dir="auto">
                {ticket.evidence}
              </p>
            </div>
          )}
        </Tabs.Panel>
        <Tabs.Panel value="diff" className="min-h-0 flex-1 overflow-y-auto">
          <TicketDiffView ticket={ticket} {...changes} />
        </Tabs.Panel>
      </Tabs.Root>
    </div>
  );
}
