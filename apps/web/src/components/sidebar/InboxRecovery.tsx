import "./InboxRecovery.css";

import { useAtomValue } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  connectionStatusTitle,
} from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg, useGT, useMessages, plural, part } from "gt-react";
import {
  Check,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleStop,
  Clock3,
  Gauge,
  MessagesSquare,
  Monitor,
  Pause,
  RotateCw,
  Unplug,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { useClientSettings } from "../../hooks/useSettings";
import type { AttentionItem } from "../../state/attention";
import { useEnvironment, type EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { useEnvironmentThread, useThreadLoadFailure } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { replyContinuation, stoppedReply, type StoppedReply } from "../chat/StoppedDock.logic";
import { getThreadErrorBannerMessage } from "../chat/ThreadErrorBanner";
import { useConnectionDiagnosis } from "../settings/ConnectionDiagnosisDetails";
import { InboxScene } from "./InboxArt";
import {
  recoveryAccess,
  rowsNearStop,
  stopPoint,
  type RecoveryAccess,
  type StopRow,
} from "./InboxRecovery.logic";
import { InboxRetry } from "./InboxRetry";
import { waitingSince } from "./PostcardRequest.logic";

const SHOWN_ROWS = 7;

const ROWS: Record<StopRow["state"], { icon: LucideIcon; label: string; quiet?: true }> = {
  done: { icon: Check, label: msg("Completed"), quiet: true },
  failed: { icon: X, label: msg("Failed") },
  stopped: { icon: CircleStop, label: msg("Stopped") },
  here: { icon: Pause, label: msg("Stopped here") },
  next: { icon: Circle, label: msg("Not started"), quiet: true },
};

/** A button that goes away while it has focus hands it to the heading, so Inbox keys keep working. */
function keepFocus(button: HTMLButtonElement) {
  return () => {
    if (button === document.activeElement)
      button
        .closest("[data-inbox-recovery]")
        ?.querySelector<HTMLElement>(".cq-letter-heading")
        ?.focus({ preventScroll: true });
  };
}

function useRunMachine(environmentId: EnvironmentId) {
  const environment = useEnvironment(environmentId);
  const attempting = useAtomValue(
    environmentCatalog.stateAtom(environmentId),
    (result) =>
      AsyncResult.getOrElse(result, () => AVAILABLE_CONNECTION_STATE).phase === "connecting",
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const session = useEnvironmentSessionState(environmentId);
  const retry = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const enable = useAtomCommand(environmentCatalog.setEnabled, { reportFailure: false });
  const [failed, setFailed] = useState(false);
  const access =
    environment &&
    recoveryAccess(environment.connection, {
      attempting,
      viewOnly: session.data !== null && !session.hasError && !canOperate,
    });
  async function reconnect() {
    if (access === "connecting") return;
    setFailed(false);
    // A retry does nothing while the machine is switched off.
    const result =
      environment?.entry.enabled === false
        ? await enable({ environmentId, enabled: true })
        : await retry(environmentId);
    setFailed(result._tag === "Failure" && !isAtomCommandInterrupted(result));
  }
  return { environment, access, failed, reconnect };
}

/** What the chat can do with this reply, in the chat's own words. */
function NextStep({
  access,
  reply,
  continuation,
  limitOpen,
  snoozed,
}: {
  access: RecoveryAccess | null;
  reply: StoppedReply | null;
  continuation: ReturnType<typeof replyContinuation>;
  limitOpen: boolean;
  snoozed: boolean;
}) {
  const gt = useGT();
  if (access === "disconnected" || access === "connecting")
    return gt`Reconnect first, then choose how to go on.`;
  if (access === "viewOnly")
    return gt`This connection is view only. You can still read the conversation.`;
  if (access !== "ready" || reply === null) return null;
  if (reply.outcome === "setup")
    return snoozed
      ? gt`Your prompt is saved.`
      : gt`Your prompt is saved. Retry the setup to send it.`;
  const canRetry = reply.prompt !== null;
  switch (continuation) {
    case "request":
      return gt`Answer the open request first.`;
    case "queue":
      return canRetry
        ? gt`Retry the last prompt or send your queued messages.`
        : gt`Your queued messages are still waiting.`;
    case "none":
      return canRetry
        ? gt`This reply can't pick up where it stopped. Retry the last prompt or send a new message.`
        : gt`This reply can't pick up where it stopped. Send a new message to go on.`;
    case "reply":
      return canRetry
        ? limitOpen
          ? gt`Continue once the limit resets or retry the last prompt.`
          : gt`Continue with the current files or retry the last prompt.`
        : limitOpen
          ? gt`Continue once the limit resets.`
          : gt`Continue with the current files.`;
  }
}

function StopList({ rows }: { rows: ReadonlyArray<StopRow> }) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [all, setAll] = useState(false);
  const near = rowsNearStop(rows, SHOWN_ROWS);
  const shown = all ? { start: 0, rows } : near;
  return (
    <>
      <ol id={id} role="list" start={shown.start + 1}>
        {shown.rows.map(({ id: key, text, state }) => {
          const { icon: Icon, label, quiet } = ROWS[state];
          return (
            <li key={key} data-state={state} aria-current={state === "here" ? "step" : undefined}>
              <Icon size={17} aria-hidden />
              <span dir="auto">{text}</span>
              <small className={quiet && "sr-only"}>{m(label)}</small>
            </li>
          );
        })}
      </ol>
      {near.rows.length < rows.length && (
        <button
          type="button"
          data-part="quiet"
          aria-expanded={all}
          aria-controls={id}
          onClick={() => setAll(!all)}
        >
          {all ? gt`Show fewer` : gt`Show all ${{ count: rows.length }}`}
        </button>
      )}
    </>
  );
}

function Machine({
  environment,
  name,
  access,
  failed,
  reconnect,
}: {
  environment: EnvironmentPresentation;
  name: string;
  access: RecoveryAccess;
  failed: boolean;
  reconnect: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { diagnosis } = useConnectionDiagnosis(environment);
  const reached = access === "ready" || access === "viewOnly";
  const waits = access === "disconnected" || access === "approval";
  const hint = waits && diagnosis?.steps[0];
  const Icon = reached ? Monitor : Unplug;
  return (
    <div data-part="machine" data-access={access}>
      <Icon size={16} aria-hidden />
      <p>
        <strong>{name}</strong>{" "}
        <span role="status">
          {access === "connecting"
            ? gt`Connecting…`
            : failed && access === "disconnected"
              ? gt`Failed to reconnect.`
              : (diagnosis?.headline ??
                (environment.connection.phase === "available"
                  ? gt`Not connected`
                  : connectionStatusTitle(environment.connection, m)))}
        </span>
        {hint && <small>{hint}</small>}
      </p>
      {(waits || access === "connecting") && (
        <button
          ref={keepFocus}
          type="button"
          className="fi-secondary"
          aria-disabled={access === "connecting" || undefined}
          onClick={reconnect}
        >
          <RotateCw size={14} aria-hidden />
          {gt`Check again`}
        </button>
      )}
    </div>
  );
}

/** A run that failed or hit a limit: how far it got, what it left, and what can be done from here. */
export function InboxRecovery({
  item,
  reason,
  project,
  projectKey,
  machine,
  agent,
  openChat,
  onContext,
  snoozed,
  receipt,
}: {
  item: AttentionItem;
  reason: string;
  project: string;
  projectKey: string;
  machine: string;
  agent: string;
  openChat: () => void;
  onContext: () => void;
  snoozed: boolean;
  receipt?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const { thread, kind } = item;
  const { environmentId, runtime, limitRecovery, snoozedUntil } = thread;
  const runId = thread.latestRun?.runId ?? null;
  const visibility = useClientSettings((settings) => settings.toolCallVisibility);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { environment, access, failed, reconnect } = useRunMachine(environmentId);
  const detail = useEnvironmentThread(environmentId, thread.id);
  const load = useThreadLoadFailure(environmentId, thread.id);
  const since = waitingSince(item);
  const ago = useRelativeTimeState(since);

  const projection = Option.getOrNull(detail.data);
  const reply = projection && runId && stoppedReply(projection, runId, visibility);
  const setup = reply?.outcome === "setup";
  const stop = projection && runId && stopPoint(projection, runId, visibility, m);
  const plan = stop?.plan;
  const rows: ReadonlyArray<StopRow> = setup
    ? [
        { id: "setup", text: gt`Set up the workspace`, state: "here" },
        { id: "prompt", text: gt`Send your prompt to ${{ agent }}`, state: "next" },
      ]
    : (stop?.rows ?? []);
  const held =
    projection?.runs.some(({ status, queueHeld }) => status === "queued" && queueHeld === true) ??
    false;

  const resetAt = kind === "limited" ? (runtime?.usageLimitResetAt ?? null) : null;
  const limitOpen = !useDeadlinePassed(resetAt === null ? null : Date.parse(resetAt));
  const resumes =
    limitRecovery?.autoResume === true &&
    limitRecovery.runId === runId &&
    limitRecovery.resetAt === resetAt;
  const resumesLater =
    resumes && resetAt && snoozedUntil && Date.parse(snoozedUntil) > Date.parse(resetAt);
  const limitTime =
    resetAt &&
    limitOpen &&
    formatUpcomingTimestamp(
      resumesLater ? snoozedUntil : resetAt,
      timestampFormat,
      undefined,
      undefined,
      m,
    );

  const reached = access === "ready" || access === "viewOnly";
  const loading = reply === null && reached && detail.status !== "live" && !load.failed;
  const failure = reply?.failure ?? runtime?.lastError ?? null;
  const files = reply?.files.count ?? 0;
  const threadRef = scopeThreadRef(environmentId, thread.id);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Inbox keeps focus on its shell or list, outside this section, so the section's keys need a listener there.
  useEffect(() => {
    const section = root.current;
    const shell = section?.closest<HTMLElement>(".ib-shell");
    if (!section || !shell) return;
    const press = (event: KeyboardEvent) => {
      const { target, key } = event;
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey || !/^[rc]$/i.test(key)) return;
      if (!(target instanceof Element) || section.closest("[hidden]")) return;
      if (shell.closest("[data-ib-needs]") && !target.closest(".fi-stage")) return;
      if (target.closest("input, textarea, select, [contenteditable=true]")) return;
      const button = section.querySelector<HTMLButtonElement>(
        `[aria-keyshortcuts="${key.toUpperCase()}"]`,
      );
      if (!button) return;
      event.preventDefault();
      button.click();
    };
    shell.addEventListener("keydown", press);
    return () => shell.removeEventListener("keydown", press);
  }, []);

  const StateIcon = kind === "limited" ? Gauge : CircleAlert;
  return (
    <div ref={root} data-inbox-recovery="">
      <header data-part="hero">
        <div data-part="scene">
          <InboxScene projectKey={projectKey} kind="banner" />
        </div>
        <div data-part="intro">
          <p data-part="tag">
            <strong>
              <StateIcon size={15} aria-hidden />
              {reason}
            </strong>
            <span>{gt`${{ project }} on ${{ server: machine }}`}</span>
            {ago.status === "relative" && <time dateTime={since}>{ago.label}</time>}
          </p>
          <h3
            className="cq-letter-heading"
            tabIndex={-1}
            dir="auto"
            aria-describedby={`${id}-lead`}
            data-long={thread.title.length > 64 || undefined}
          >
            {thread.title}
          </h3>
          <p id={`${id}-lead`} data-part="lead" data-loading={loading || undefined}>
            {reply &&
              (setup
                ? gt`Workspace setup failed before ${{ agent }} could start.`
                : plan
                  ? plan.step !== null
                    ? gt`${{ agent }} stopped during step ${{ step: plan.step }} of ${{ total: plan.total }}.`
                    : gt`${{ agent }} stopped with ${{ done: plan.done }} of ${{ total: plan.total }} steps done.`
                  : gt`${{ agent }} stopped before it finished.`)}{" "}
            <NextStep
              access={access}
              reply={reply}
              continuation={
                projection && runId ? replyContinuation(projection, runId, held) : "none"
              }
              limitOpen={resetAt !== null && limitOpen}
              snoozed={snoozed}
            />
          </p>
          <div className="fi-buttons">
            <InboxRetry
              threadRef={threadRef}
              runId={snoozed ? null : runId}
              openChat={openChat}
              reconnect={
                !snoozed && (access === "disconnected" || access === "connecting")
                  ? { busy: access === "connecting", run: () => void reconnect() }
                  : undefined
              }
            />
            {limitTime && (
              <span data-part="limit">
                <Clock3 size={15} aria-hidden />
                {resumes ? gt`Resumes ${{ time: limitTime }}` : gt`Resets ${{ time: limitTime }}`}
              </span>
            )}
          </div>
        </div>
      </header>

      <div data-part="body">
        <section data-part="stop" aria-labelledby={`${id}-stop`}>
          <header>
            <h4 id={`${id}-stop`}>
              {stop && !plan && !setup ? gt`Last actions` : gt`Where it stopped`}
            </h4>
            <button type="button" data-part="quiet" onClick={onContext}>
              <MessagesSquare size={15} aria-hidden />
              {gt`Read conversation`}
            </button>
          </header>
          {rows.length > 0 ? (
            <StopList rows={rows} />
          ) : (
            <p role="status">
              {loading
                ? gt`Loading…`
                : reply === null && !reached
                  ? gt`Reconnect to see where it stopped.`
                  : reply === null && load.failed
                    ? gt`Messages could not be loaded.`
                    : gt`No steps to show. Open the chat to see the whole conversation.`}
            </p>
          )}
          {reply === null && reached && load.failed && (
            <button
              ref={keepFocus}
              type="button"
              className="fi-secondary"
              onClick={() => load.retry()}
            >
              <RotateCw size={14} aria-hidden />
              {gt`Try again`}
            </button>
          )}
        </section>

        {environment && access && (
          <Machine
            environment={environment}
            name={machine}
            access={access}
            failed={failed}
            reconnect={() => void reconnect()}
          />
        )}

        {(failure !== null || reply?.partialReply || files > 0) && (
          <div data-part="details">
            {failure !== null && (
              <>
                <h4 id={`${id}-error`}>{gt`Error`}</h4>
                <div
                  data-part="error"
                  role="group"
                  aria-labelledby={`${id}-error`}
                  tabIndex={0}
                  dir="auto"
                >
                  {getThreadErrorBannerMessage(failure)}
                </div>
              </>
            )}
            {(reply?.partialReply || files > 0) && (
              <ul role="list" aria-label={gt`Kept`}>
                {reply?.partialReply && (
                  <li>
                    <CircleCheck size={16} aria-hidden />
                    {gt`The partial reply stays in this conversation.`}
                  </li>
                )}
                {files > 0 && (
                  <li>
                    <CircleCheck size={16} aria-hidden />
                    {gt`${plural(
                      { count: files },
                      {
                        one: part`${{ formatted: files.toLocaleString() }} changed file stays in place.`,
                        other: part`${{ formatted: files.toLocaleString() }} changed files stay in place.`,
                      },
                    )}`}
                  </li>
                )}
              </ul>
            )}
          </div>
        )}
        {receipt && <div data-part="receipt">{receipt}</div>}
      </div>
    </div>
  );
}
