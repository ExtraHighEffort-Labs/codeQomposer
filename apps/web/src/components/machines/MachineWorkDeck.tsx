/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in MachineWorkDeck.css. */
import { useAtomValue } from "@effect/atom-react";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import {
  terminalOutputText,
  type TerminalBufferState,
} from "@t3tools/client-runtime/state/terminal";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type TerminalObserveInput,
} from "@t3tools/contracts";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { TERMINAL_PALETTES, terminalOutputSpans } from "@t3tools/shared/terminalOutput";
import { useRouter } from "@tanstack/react-router";
import { sendFromMachine } from "./machineSend";
import { useGT, useMessages } from "gt-react";
import {
  Activity,
  ArrowUp,
  ArrowUpRight,
  CircleCheck,
  CircleSlash,
  Eye,
  FileCode2,
  FilePen,
  GitBranch,
  Monitor,
  Paperclip,
  PencilLine,
  Radio,
  SquareTerminal,
  TriangleAlert,
} from "lucide-react";
import { type FormEvent, type KeyboardEvent, useId, useRef } from "react";

import {
  composerDraftHasUserContent,
  composerDraftHasNonPromptContent,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { useRenderedAppearance } from "../../hooks/useTheme";
import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { clientHostEnvironmentAtom } from "../../state/clientHostEnvironment";
import { useQuietThreadProjection, useThreadCheckpointSummaries } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { hostEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useKnownTerminalSessions } from "../../state/terminalSessions";
import { useCommandOutputStreaming } from "../chat/CommandOutputPanel";
import { liveRunActivity } from "../chat/LiveRunDetails.logic";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  formatTerminalTail,
  resolveDeckActivityState,
  resolveDeckTargetRun,
  selectDeckChangedFiles,
  selectDeckCommandSource,
  selectDeckRequest,
  summarizeDraftExtras,
  type DeckActivityState,
  type DeckCommandSource,
  type DeckCommandTone,
} from "./MachineWorkDeck.logic";
import type { MachineWorkspaceProps } from "./types";
import "./MachineWorkDeck.css";

function EyebrowTick() {
  return (
    <svg className="mwd-tick" viewBox="0 0 10 10" aria-hidden="true">
      <path
        d="M1 1h3M1 1v3M9 9H6M9 9V6"
        stroke="var(--mc-accent)"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="5" cy="5" r="1.2" fill="var(--mc-accent)" />
    </svg>
  );
}

function StatusIcon({ tone }: { readonly tone: DeckCommandTone }) {
  if (tone === "running") return <Radio size={13} strokeWidth={2} aria-hidden />;
  if (tone === "ok") return <CircleCheck size={13} strokeWidth={2} aria-hidden />;
  if (tone === "error") return <TriangleAlert size={13} strokeWidth={2} aria-hidden />;
  if (tone === "stopped") return <CircleSlash size={13} strokeWidth={2} aria-hidden />;
  return <Activity size={13} strokeWidth={2} aria-hidden />;
}

function activityTone(state: DeckActivityState): DeckCommandTone {
  switch (state.kind) {
    case "editing":
    case "running_command":
    case "working":
    case "preparing":
    case "queued":
      return "running";
    case "approval":
    case "question":
    case "stopped":
      return "stopped";
    case "failed":
      return "error";
    case "done":
      return "ok";
    case "offline":
    case "idle":
      return "idle";
  }
}

function DeckTerminalView(props: {
  readonly machineLabel: string;
  readonly machineConnected: boolean;
  readonly machineId: MachineWorkspaceProps["machine"]["id"];
  readonly threadId: MachineWorkspaceProps["thread"]["id"];
  readonly source: DeckCommandSource | null;
  readonly onOpenTerminal: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const appearance = useRenderedAppearance();
  const canReadOrchestration = useEnvironmentScope(props.machineId, AuthOrchestrationReadScope);
  const canReadTerminal = useEnvironmentScope(props.machineId, AuthTerminalReadScope);
  const supportsCommandOutput = useCommandOutputStreaming(props.machineId);

  const commandItem = props.source?.kind === "command" ? props.source.item : null;
  const shouldQueryCommand =
    commandItem !== null &&
    canReadOrchestration &&
    supportsCommandOutput &&
    (commandItem.outputOmitted === true || commandItem.status === "running" || !commandItem.output);
  const commandQuery = useEnvironmentQuery<CommandOutputView, unknown>(
    shouldQueryCommand
      ? orchestrationEnvironment.v2.commandOutput({
          environmentId: props.machineId,
          input: { threadId: props.threadId, itemId: commandItem.id },
        })
      : null,
  );

  const observedSession = props.source?.kind === "terminal" ? props.source.session : null;
  const observeInput: TerminalObserveInput | null =
    observedSession !== null && canReadTerminal && props.machineConnected
      ? {
          threadId: observedSession.target.threadId,
          terminalId: observedSession.target.terminalId,
        }
      : null;
  const observeQuery = useEnvironmentQuery<TerminalBufferState, unknown>(
    observeInput !== null
      ? terminalEnvironment.observe({ environmentId: props.machineId, input: observeInput })
      : null,
  );

  if (!props.source) {
    return (
      <div className="mwd-term">
        <div className="mwd-term-empty">
          <p>{gt`No recent command output.`}</p>
          <button type="button" data-mc-button="ghost" onClick={props.onOpenTerminal}>
            <SquareTerminal size={14} aria-hidden />
            <span>{gt`Open terminal`}</span>
          </button>
        </div>
      </div>
    );
  }

  let title = "";
  let statusLabel = "";
  let rawOutput = "";
  let normalize = false;
  let truncated = false;
  let outputError: string | null = null;
  let waitingForOutput = false;

  if (props.source.kind === "command") {
    const item = props.source.item;
    title = item.input.replace(/\s+/g, " ").trim() || item.title || gt`Command`;
    if (props.source.tone === "running") {
      statusLabel = gt`Running`;
    } else if (props.source.tone === "error") {
      statusLabel = item.exitCode !== undefined ? gt`Exit ${{ code: item.exitCode }}` : gt`Failed`;
    } else if (props.source.tone === "stopped") {
      statusLabel = gt`Stopped`;
    } else if (props.source.tone === "ok") {
      statusLabel = item.exitCode !== undefined ? gt`Exit ${{ code: item.exitCode }}` : gt`Done`;
    } else {
      statusLabel = gt`Idle`;
    }
    const inlineOutput = commandItemOutput(item);
    const streamedText = commandQuery.data?.output.text ?? "";
    if (streamedText.length > 0) {
      rawOutput = streamedText;
      truncated = commandQuery.data?.output.truncated === true;
    } else if (inlineOutput) {
      rawOutput = inlineOutput;
      normalize = true;
    } else if (shouldQueryCommand && commandQuery.error) {
      outputError = commandQuery.error;
    } else if (shouldQueryCommand && commandQuery.data === null) {
      waitingForOutput = true;
    }
  } else {
    const session = props.source.session;
    title = resolveTerminalSessionLabel(session.target.terminalId, session.state.summary, messages);
    statusLabel =
      props.source.tone === "running"
        ? gt`Running`
        : props.source.tone === "error"
          ? gt`Error`
          : props.source.tone === "ok"
            ? gt`Open`
            : gt`Closed`;
    if (observeQuery.data) {
      rawOutput = terminalOutputText(observeQuery.data.output);
      normalize = true;
    } else if (observeQuery.error) {
      outputError = observeQuery.error;
    } else if (observeInput !== null && observeQuery.isPending) {
      waitingForOutput = true;
    }
  }

  const tail = formatTerminalTail(rawOutput, { normalize });
  const spans = tail.length > 0 ? terminalOutputSpans(tail, TERMINAL_PALETTES[appearance]) : [];

  return (
    <div className="mwd-term">
      <div className="mwd-termh">
        <SquareTerminal size={13} aria-hidden />
        <span className="mwd-termh-cmd">{title}</span>
        <span aria-hidden>·</span>
        <span className="mwd-termh-host">{props.machineLabel}</span>
        <span className={`mwd-st mwd-tone-${props.source.tone}`}>
          <StatusIcon tone={props.source.tone} />
          <span>{statusLabel}</span>
        </span>
      </div>
      <div
        className="mwd-termb"
        tabIndex={0}
        role="region"
        aria-label={gt`Recent output from ${{ command: title }}`}
      >
        {truncated ? <div className="mwd-term-trunc">{gt`Earlier output not shown`}</div> : null}
        {spans.length > 0 ? (
          spans.map((span, index) =>
            span.style === null ? (
              span.text
            ) : (
              // oxlint-disable-next-line react/no-array-index-key -- terminal spans rebuild on each update and never reorder
              <span key={index} style={span.style}>
                {span.text}
              </span>
            ),
          )
        ) : outputError ? (
          <span className="mwd-tone-error">{gt`Couldn’t load output.`}</span>
        ) : waitingForOutput ? (
          <span className="mwd-tone-idle">{gt`Loading output…`}</span>
        ) : props.source.kind === "terminal" && !canReadTerminal ? (
          <span className="mwd-tone-idle">{gt`Terminal output requires read permission.`}</span>
        ) : (
          <span className="mwd-tone-idle">
            {props.source.tone === "running" ? gt`Waiting for output…` : gt`No output captured.`}
          </span>
        )}
      </div>
    </div>
  );
}

export function MachineWorkDeck(props: MachineWorkspaceProps) {
  const gt = useGT();
  const { machine, machines, thread, threadRef, onChat } = props;
  const router = useRouter();
  const textareaId = useId();
  const extrasId = useId();
  const lastCompositionEndAtRef = useRef<number | null>(null);

  const quietThread = useQuietThreadProjection(threadRef);
  const projection =
    quietThread?.projection.thread.id === thread.id ? quietThread.projection : null;
  const checkpointSummaries = useThreadCheckpointSummaries(threadRef);
  const terminalSessions = useKnownTerminalSessions({
    environmentId: machine.id,
    threadId: thread.id,
  });

  const providers = useAtomValue(serverEnvironment.providersValueAtom(machine.id));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(machine.id));
  const targetRunId = resolveDeckTargetRun(thread, projection);
  const targetRun = projection?.runs.find((run) => run.id === targetRunId) ?? null;
  const providerInstanceId = targetRun?.providerInstanceId ?? thread.providerInstanceId;
  const entries = deriveProviderInstanceEntries(providers ?? []).filter(
    (candidate) => candidate.instanceId === providerInstanceId,
  );
  const providerEntry = (settings ? brandProviderInstanceEntries(entries, settings) : entries)[0];
  const driverKind = providerEntry?.driverKind ?? ProviderDriverKind.make(providerInstanceId);
  const agentName =
    providerEntry?.displayName ?? PROVIDER_DISPLAY_NAMES[driverKind] ?? providerInstanceId;

  const activity = liveRunActivity(projection, targetRunId);
  const requestText = selectDeckRequest(projection, targetRunId, activity.brief);
  const changedFiles = selectDeckChangedFiles({
    activityEdits: activity.edits,
    checkpointSummaries,
    targetRunId,
    maxFiles: 3,
  });
  const commandSource = selectDeckCommandSource({
    activityCommands: activity.commands,
    projection,
    terminalSessions,
  });
  const activityState = resolveDeckActivityState({
    connected: machine.connected,
    thread,
    activeFileName: changedFiles.activeFileName,
    commandSource,
  });

  let activityLabel = "";
  switch (activityState.kind) {
    case "offline":
      activityLabel = gt`Offline`;
      break;
    case "approval":
      activityLabel = gt`Waiting for approval`;
      break;
    case "question":
      activityLabel = gt`Waiting for answer`;
      break;
    case "editing":
      activityLabel = gt`Editing ${{ file: activityState.fileName }}`;
      break;
    case "running_command":
      activityLabel = gt`Running ${{ command: activityState.command }}`;
      break;
    case "working":
      activityLabel = gt`Working`;
      break;
    case "preparing":
      activityLabel = gt`Preparing`;
      break;
    case "queued":
      activityLabel = gt`Queued`;
      break;
    case "failed":
      activityLabel = gt`Failed`;
      break;
    case "stopped":
      activityLabel = gt`Stopped`;
      break;
    case "done":
      activityLabel = gt`Done`;
      break;
    case "idle":
      activityLabel = gt`Idle`;
      break;
  }

  // Real scoped draft; setPrompt keeps images, files, contexts, replyTo, and model choices intact.
  const draft = useComposerThreadDraft(threadRef);
  const hasDraft = composerDraftHasUserContent(draft);
  const extras = summarizeDraftExtras(draft);
  const sessionState = useEnvironmentSessionState(machine.id);
  const grantKnown = sessionState.data !== null && !sessionState.hasError;
  const canOperate = useEnvironmentScope(machine.id, AuthOrchestrationOperateScope);
  const readOnly = grantKnown && !canOperate;

  const isClientHost = useAtomValue(clientHostEnvironmentAtom(machine.id));
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const hostMachine =
    hostEnvironmentId === null
      ? null
      : (machines.find((entry) => entry.id === hostEnvironmentId) ?? null);
  const viewerLabel = isClientHost
    ? gt`this device`
    : hostMachine
      ? hostMachine.label
      : gt`this browser`;

  const extraParts: string[] = [];
  if (extras.attachmentCount > 0) {
    extraParts.push(
      extras.attachmentCount === 1
        ? gt`1 attachment preserved`
        : gt`${{ count: extras.attachmentCount }} attachments preserved`,
    );
  }
  const otherExtras = extras.totalExtras - extras.attachmentCount;
  if (otherExtras > 0) {
    extraParts.push(
      otherExtras === 1
        ? gt`1 context item preserved`
        : gt`${{ count: otherExtras }} context items preserved`,
    );
  }

  const reviewInChat =
    !machine.connected ||
    !canOperate ||
    !grantKnown ||
    !projection ||
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    composerDraftHasNonPromptContent(draft) ||
    draft.prompt.trimStart().startsWith("/") ||
    (draft.activeProvider !== null && draft.activeProvider !== thread.providerInstanceId);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (reviewInChat) {
      onChat();
      return;
    }
    if (!draft.prompt.trim()) return;
    if (useComposerDraftStore.getState().getComposerDraft(threadRef) !== draft) {
      onChat();
      return;
    }
    void sendFromMachine(router, threadRef, thread.providerInstanceId, draft.prompt);
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || (!event.metaKey && !event.ctrlKey)) return;
    event.preventDefault();
    if (event.nativeEvent.isComposing) return;
    if (
      lastCompositionEndAtRef.current !== null &&
      Math.abs(event.timeStamp - lastCompositionEndAtRef.current) < 50
    ) {
      return;
    }
    event.currentTarget.form?.requestSubmit();
  };

  const statusTone = activityTone(activityState);

  return (
    <section data-mc-deck="workspace" aria-label={gt`Workspace activity and draft`}>
      <div className="mwd-col">
        <h2 className="mwd-eye">
          <EyebrowTick />
          <span>{gt`Agent`}</span>
          <span className="mwd-rule" aria-hidden />
          <span className="mwd-end">
            <Monitor size={12} aria-hidden />
            <span>{gt`Runs on ${{ machine: machine.label }}`}</span>
          </span>
        </h2>

        <div className="mwd-agent">
          <span className="mwd-av" aria-hidden>
            <ProviderInstanceIcon
              driverKind={driverKind}
              displayName={agentName}
              acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
              acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
              showBadge={false}
              iconClassName="size-[18px]"
            />
          </span>
          <div className="mwd-agent-id">
            <strong>{agentName}</strong>
            <div className={`mwd-st mwd-tone-${statusTone}`}>
              <StatusIcon tone={statusTone} />
              <span className="mwd-st-label">{activityLabel}</span>
            </div>
          </div>
          <span className="mwd-hostc">
            <Monitor size={12} aria-hidden />
            <span className="mwd-hostc-text">{machine.label}</span>
          </span>
        </div>

        <blockquote className="mwd-ask">
          <span className="mwd-ask-kicker">{gt`Your request`}</span>
          {requestText ? (
            <p className="mwd-ask-body" dir="auto">
              {requestText}
            </p>
          ) : (
            <p className="mwd-ask-body mwd-ask-empty">{gt`No request recorded yet.`}</p>
          )}
        </blockquote>

        {changedFiles.files.length > 0 ? (
          <>
            <ul className="mwd-chg">
              {changedFiles.files.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    className={`mwd-file-btn${file.active ? " mwd-file-now" : ""}`}
                    aria-label={
                      file.hasDiffCounts
                        ? gt`${{ path: file.path }}, +${{ additions: file.additions }} -${{ deletions: file.deletions }}. Open in chat files.`
                        : gt`${{ path: file.path }}. Open in chat files.`
                    }
                    onClick={() => onChat("files")}
                  >
                    {file.active ? (
                      <FilePen size={14} aria-hidden />
                    ) : (
                      <FileCode2 size={14} aria-hidden />
                    )}
                    <span className="mwd-file-name">{file.fileName}</span>
                    {file.hasDiffCounts ? (
                      <span className="mwd-diff" aria-hidden>
                        <span className="mwd-add">+{file.additions}</span>
                        <span className="mwd-del">{`\u2212${file.deletions}`}</span>
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
            {changedFiles.remainingCount > 0 ? (
              <p className="mwd-more">
                {gt`+${{ count: changedFiles.remainingCount }} more files`}
              </p>
            ) : null}
          </>
        ) : (
          <p className="mwd-chg-empty">{gt`No changed files yet.`}</p>
        )}
      </div>

      <div className="mwd-col">
        <h2 className="mwd-eye">
          <EyebrowTick />
          <span>{gt`Terminal`}</span>
          <span className="mwd-rule" aria-hidden />
          {thread.branch ? <span className="mwd-end mwd-end-mono">{thread.branch}</span> : null}
        </h2>
        <DeckTerminalView
          machineId={machine.id}
          machineLabel={machine.label}
          machineConnected={machine.connected}
          threadId={thread.id}
          source={commandSource}
          onOpenTerminal={() => onChat("terminal")}
        />
      </div>

      <form className="mwd-col mwd-act" onSubmit={submit}>
        <h2 className="mwd-eye">
          <EyebrowTick />
          <span>{gt`Message`}</span>
          <span className="mwd-rule" aria-hidden />
          <span className="mwd-end">
            <PencilLine size={12} aria-hidden />
            <span>{readOnly ? gt`Read-only` : hasDraft ? gt`Draft saved` : gt`Draft`}</span>
          </span>
        </h2>

        <div className="mwd-comp">
          <label htmlFor={textareaId} className="mwd-sr-only">
            {gt`Message draft for ${{ agent: agentName }}`}
          </label>
          <textarea
            id={textareaId}
            className="mwd-textarea"
            readOnly={readOnly}
            value={draft.prompt}
            onChange={(event) => {
              useComposerDraftStore.getState().setPrompt(threadRef, event.currentTarget.value);
            }}
            onCompositionEnd={(event) => {
              lastCompositionEndAtRef.current = event.timeStamp;
            }}
            onKeyDown={handleTextareaKeyDown}
            aria-describedby={extraParts.length > 0 ? extrasId : undefined}
            placeholder={gt`Draft a follow-up for ${{ agent: agentName }}…`}
          />
          {extraParts.length > 0 ? (
            <p id={extrasId} className="mwd-extras">
              <Paperclip size={12} aria-hidden />
              <span>{extraParts.join(" · ")}</span>
            </p>
          ) : null}
          <div className="mwd-compf">
            <span className="mwd-chip">
              <Monitor size={12} aria-hidden />
              <span className="mwd-chip-text">{machine.label}</span>
            </span>
            {thread.branch ? (
              <span className="mwd-chip">
                <GitBranch size={12} aria-hidden />
                <span className="mwd-chip-text">{thread.branch}</span>
              </span>
            ) : null}
            <button
              type="submit"
              data-mc-button="primary"
              className="mwd-send"
              disabled={!reviewInChat && !draft.prompt.trim()}
            >
              <span>{reviewInChat ? gt`Open in chat` : gt`Send`}</span>
              {reviewInChat ? (
                <ArrowUpRight size={14} aria-hidden />
              ) : (
                <ArrowUp size={14} aria-hidden />
              )}
            </button>
          </div>
        </div>

        <p className={`mwd-view${!machine.connected || readOnly ? " mwd-view-warn" : ""}`}>
          <Eye size={13} aria-hidden />
          <span>
            {!machine.connected
              ? gt`${{ machine: machine.label }} is offline. Draft stays saved locally.`
              : readOnly
                ? gt`Read-only access on ${{ machine: machine.label }}. Open chat to view.`
                : reviewInChat
                  ? gt`Viewing from ${{ viewer: viewerLabel }}. Open in chat to send.`
                  : gt`Viewing from ${{ viewer: viewerLabel }}.`}
          </span>
        </p>
      </form>
    </section>
  );
}
