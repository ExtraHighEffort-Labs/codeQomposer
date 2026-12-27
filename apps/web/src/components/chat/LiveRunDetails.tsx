import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import { observedStopRunId } from "@t3tools/client-runtime/state/thread-subagents";
import {
  AuthOrchestrationOperateScope,
  isOrchestrationV2WorkActive,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronRight,
  FileCode2,
  Layers,
  RotateCcw,
  Square,
  Terminal,
  TriangleAlert,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import { threadUndoNoticeSummary, useThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { useThreadActions } from "../../hooks/useThreadActions";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import {
  useHiddenThreadKeys,
  useQuietThreadShell,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ExpandableText } from "../settings/ExpandableText";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentStatus } from "./AgentRunStrip";
import type { AgentActions, AgentRun } from "./AgentRuns";
import { ContextWindowDetails } from "./ContextWindowDetails";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  agentGroup,
  canStopLiveAgent,
  liveAgentDetail,
  liveAgentRow,
  liveAgentTarget,
  liveRunActivity,
  liveRunAgents,
  visibleAgentRows,
  type AgentFilter,
  type LiveAgent,
  type AgentRowStatus,
  type LiveRunSource,
} from "./LiveRunDetails.logic";

interface Options extends LiveRunSource {
  readonly enabled: boolean;
  readonly live: boolean;
  readonly context: ContextWindowSnapshot | null;
}

interface Actions {
  family: AgentActions | null;
  onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  onOpenChanges?: ((path: string) => void) | undefined;
  onDirectLead?: ((text: string) => boolean) | undefined;
}

type Activity = ReturnType<typeof liveRunActivity>;

function useAgentRow(agent: LiveAgent, lead: EnvironmentThreadShell) {
  const target = liveAgentTarget(agent.child, lead);
  const child = useQuietThreadShell(agent.child ? target : null);
  const connected = useConnectedEnvironmentIds();
  const online = connected.includes(target?.environmentId ?? lead.environmentId);
  const shell = agent.child ? child : lead;
  return { target, childShell: child, ...liveAgentRow(agent, lead, shell, online) };
}

function AgentIdentity({
  agent,
  status,
  index,
  environmentId,
  detail = false,
}: {
  agent: LiveAgent;
  status: AgentRowStatus;
  index: number;
  environmentId: EnvironmentId;
  detail?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const remote = agent.child?.remoteChild;
  const id = remote?.environmentId ?? environmentId;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(id));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(id));
  const provider = providers?.find((entry) => entry.instanceId === agent.providerInstanceId);
  const entries = deriveProviderInstanceEntries(providers ?? []).filter(
    (candidate) => candidate.instanceId === agent.providerInstanceId,
  );
  const entry = (settings ? brandProviderInstanceEntries(entries, settings) : entries)[0];
  const driver =
    entry?.driverKind ?? agent.child?.driver ?? ProviderDriverKind.make(agent.providerInstanceId);
  const name =
    agent.run?.provider ??
    entry?.displayName ??
    remote?.label ??
    PROVIDER_DISPLAY_NAMES[driver] ??
    agent.providerInstanceId;
  const model =
    detail && agent.model
      ? resolveSubagentMetadata({ model: agent.model, provider }, m).modelLabel
      : null;
  return (
    <>
      <span
        className="lv-agent-face"
        data-tone={index === 0 ? "gold" : index % 2 ? "coral" : "aqua"}
        aria-hidden
      >
        <ProviderInstanceIcon
          driverKind={driver}
          displayName={name}
          acpRegistryAgentId={entry?.acpRegistryAgentId}
          acpRegistryIconUrl={entry?.acpRegistryIconUrl}
          showBadge={false}
          iconClassName="size-[21px]"
        />
      </span>
      <span className="lv-agent-name">
        <b dir="auto">{agent.name}</b>
        <small>
          {!detail && (
            <>
              <AgentStatus status={status} />
              <i />
            </>
          )}
          {!detail && !agent.child && <strong>{gt`Lead`}</strong>}
          <span>
            {name}
            {model ? " · " + model : ""}
          </span>
        </small>
        {agent.run?.needs && agent.run.detail && (
          <span className="lv-agent-question" dir="auto">
            {agent.run.detail}
          </span>
        )}
      </span>
    </>
  );
}

type OrganizeAction = "settle" | "unsettle" | "archive" | "restore";

function AgentRow({
  agent,
  lead,
  index,
  select,
  restore,
  archiveBlocked,
  organize,
  follow,
}: {
  agent: LiveAgent;
  lead: EnvironmentThreadShell;
  index: number;
  select: () => void;
  restore: Ref<HTMLButtonElement> | undefined;
  archiveBlocked: boolean;
  organize: (action: OrganizeAction, target: ScopedThreadRef) => Promise<void>;
  follow: (run: AgentRun) => void;
}) {
  const gt = useGT();
  const { target, status, canOrganize } = useAgentRow(agent, lead);
  const allowed = useEnvironmentScope(target?.environmentId ?? null, AuthOrchestrationOperateScope);
  const configured =
    useAtomValue(serverEnvironment.configValueAtom(target?.environmentId ?? lead.environmentId)) !=
    null;
  const [busy, setBusy] = useState(false);
  const run = agent.run;
  function actionButton(action: OrganizeAction) {
    if (!target || !allowed || !canOrganize) return null;
    const [Icon, label] = (
      {
        settle: [CheckCheck, gt`Settle`],
        unsettle: [RotateCcw, gt`Unsettle`],
        archive: [Archive, gt`Archive`],
        restore: [ArchiveRestore, gt`Restore`],
      } as const
    )[action];
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              className="lv-agent-quick"
              type="button"
              aria-label={label + " · " + agent.name}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void organize(action, target).finally(() => setBusy(false));
              }}
            >
              <Icon size={15} aria-hidden />
            </button>
          }
        />
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <div
      className="lv-agent-row"
      data-lead={!agent.child || undefined}
      data-needs={agent.run?.needs ?? undefined}
    >
      <button type="button" className="lv-agent-person" ref={restore} onClick={select}>
        <AgentIdentity
          agent={agent}
          status={status}
          index={index}
          environmentId={lead.environmentId}
        />
        <ChevronRight size={15} aria-hidden />
      </button>
      {run?.ref && status !== "archived" && (
        <button type="button" className="lv-agent-follow" onClick={() => follow(run)}>
          {run.needs === "answer" ? gt`Answer` : run.needs ? gt`Review` : gt`Follow`}
          <span className="sr-only"> {agent.name}</span>
        </button>
      )}
      {status === "archived" ? (
        actionButton("restore")
      ) : (
        <>
          {configured && actionButton(status === "settled" ? "unsettle" : "settle")}
          {!archiveBlocked && actionButton("archive")}
        </>
      )}
    </div>
  );
}

function AgentList({
  agents,
  lead,
  select,
  returnId,
  restore,
  archiveBlocked,
  filter,
  search,
  onFilter,
  onSearch,
  searchRef,
  follow,
}: {
  agents: readonly LiveAgent[];
  lead: EnvironmentThreadShell;
  select: (id: string) => void;
  returnId: string | null;
  restore: Ref<HTMLButtonElement>;
  archiveBlocked: boolean;
  filter: AgentFilter;
  search: string;
  onFilter: (filter: AgentFilter) => void;
  onSearch: (search: string) => void;
  searchRef: Ref<HTMLInputElement>;
  follow: (run: AgentRun) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { settleThread, unsettleThread, archiveThread, unarchiveThread } = useThreadActions();
  const notice = useThreadUndoNotice((state) => state.notice);
  const [lastNotice, setLastNotice] = useState<typeof notice>(null);
  async function organize(action: OrganizeAction, target: ScopedThreadRef) {
    const command = {
      settle: settleThread,
      unsettle: unsettleThread,
      archive: archiveThread,
      restore: unarchiveThread,
    }[action];
    const result = await command(target);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const title = {
        settle: gt`Failed to settle thread`,
        unsettle: gt`Failed to unsettle thread`,
        archive: gt`Failed to archive thread`,
        restore: gt`Failed to restore thread`,
      }[action];
      toastManager.add({
        type: "error",
        title,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      });
    } else if (action === "settle" || action === "archive") {
      setLastNotice(useThreadUndoNotice.getState().notice);
    }
  }
  function row(agent: LiveAgent, index: number) {
    return (
      <AgentRow
        agent={agent}
        index={index}
        lead={lead}
        select={() => select(agent.id)}
        restore={agent.id === returnId ? restore : undefined}
        archiveBlocked={!agent.child && archiveBlocked}
        organize={organize}
        follow={follow}
      />
    );
  }
  const [main, ...children] = agents;
  const rows = visibleAgentRows(agents, filter, search);
  const counts = { all: children.length, pending: 0, working: 0, history: 0 };
  for (const child of children) counts[agentGroup(child)]++;
  const tabs = [
    ["all", gt`All`],
    ["pending", gt`Needs you`],
    ["working", gt`Working`],
    ["history", gt`History`],
  ] as const;
  return (
    <div className="lv-agents">
      {main && row(main, 0)}
      {children.length > 0 && (
        <>
          <div className="lv-agent-filter">
            <Input
              type="search"
              ref={searchRef}
              aria-label={gt`Search subagents`}
              placeholder={gt`Find a task or provider…`}
              value={search}
              onChange={(event) => onSearch(event.currentTarget.value)}
            />
            <div role="group" aria-label={gt`Filter subagents`}>
              {tabs.map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={filter === value}
                  onClick={() => onFilter(value)}
                >
                  {label} {counts[value]}
                </button>
              ))}
            </div>
          </div>
          {rows.length ? (
            <ul aria-label={gt`Subagents`}>
              {rows.map(({ agent, depth }, index) => (
                <li key={agent.id} style={{ marginInlineStart: Math.min(depth, 4) * 14 }}>
                  {row(agent, index + 1)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="lv-agent-empty" role="status">
              {gt`No matching subagents.`}
            </p>
          )}
        </>
      )}
      {notice && notice === lastNotice && (
        <div className="lv-agent-undo">
          {threadUndoNoticeSummary(notice, m)}
          <button type="button" onClick={() => void notice.undo()}>
            {gt`Undo`}
          </button>
        </div>
      )}
    </div>
  );
}

function RunPlan({ steps, completed }: { steps: Activity["steps"]; completed: number }) {
  const gt = useGT();
  if (!steps.length) return null;
  return (
    <section className="lv-run-plan">
      <div className="lv-agent-kicker">
        <h3>{gt`Run plan`}</h3>
        <span>
          {completed} / {steps.length}
        </span>
      </div>
      <ol>
        {steps.map((step, index) => (
          <li
            key={step.id}
            data-step={step.status}
            aria-current={step.status === "running" ? "step" : undefined}
          >
            <i aria-hidden>
              {step.status === "completed" ? <Check size={12} strokeWidth={2.5} /> : index + 1}
            </i>
            <span dir="auto">
              {step.status === "completed" && <span className="sr-only">{gt`Completed`} </span>}
              {step.text}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function StopAgent({
  child,
  childShell,
  environmentId,
}: {
  child: OrchestrationV2Subagent;
  childShell: EnvironmentThreadShell | null;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  if (!allowed) return null;
  async function stop() {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    setBusy(true);
    const result = await interrupt({
      environmentId,
      input: {
        threadId: child.threadId,
        subagentId: child.id,
        ...(childShell && { expectedLatestRunId: observedStopRunId(childShell.source) }),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop subagent` });
    }
  }
  return (
    <button
      type="button"
      className="lv-agent-action"
      data-stop=""
      disabled={busy}
      onClick={() => void stop()}
    >
      <Square size={15} aria-hidden />
      {busy ? gt`Stopping…` : gt`Stop agent`}
    </button>
  );
}

function AgentDetail({
  agent,
  index,
  lead,
  activity,
  actions,
  note,
  edit,
  handoff,
  back,
}: {
  agent: LiveAgent;
  index: number;
  lead: EnvironmentThreadShell;
  activity: Activity;
  actions: Actions;
  note: string;
  edit: (value: string) => void;
  handoff: () => void;
  back: () => void;
}) {
  const gt = useGT();
  const { status, target, childShell } = useAgentRow(agent, lead);
  const canOperate = useEnvironmentScope(
    target?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const environmentId = lead.environmentId;
  const timeline = useTimelineVisibleTurnItems(
    agent.child ? null : scopeThreadRef(environmentId, lead.id),
  );
  const { brief, updates, files } = liveAgentDetail(activity, agent, timeline);
  const child = agent.child;
  const remote = child?.remoteChild;
  const openChanges = actions.onOpenChanges;
  const direct = actions.onDirectLead;
  const worker = agent.run;
  const retryInThread =
    canOperate && child?.origin === "app_owned" && (status === "failed" || status === "stopped");
  return (
    <>
      <div className="lv-agent-person">
        <AgentIdentity
          agent={agent}
          status={status}
          index={index}
          environmentId={environmentId}
          detail
        />
      </div>
      {brief && (
        <ExpandableText text={brief} className="lv-agent-brief" expandLabel={gt`Show more`} />
      )}
      <div className="lv-agent-kicker">
        <h3>{gt`Progress`}</h3>
        <AgentStatus status={status} />
      </div>
      {updates.length ? (
        <ol className="lv-agent-updates">
          {updates.map((update) => (
            <li key={update} dir="auto">
              <ExpandableText text={update} expandLabel={gt`Show more`} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="lv-agent-brief">{gt`No updates yet`}</p>
      )}
      {files.length > 0 && (
        <div className="lv-agent-files">
          {files.map((file) =>
            openChanges ? (
              <button
                type="button"
                key={file}
                aria-label={file}
                onClick={() => {
                  handoff();
                  openChanges(file);
                }}
              >
                <FileCode2 size={15} aria-hidden />
                {file.split(/[\\/]/).pop()}
                <ArrowUpRight size={14} aria-hidden />
              </button>
            ) : (
              <span key={file}>{file}</span>
            ),
          )}
        </div>
      )}
      {!child && direct && status === "working" && (
        <form
          className="lv-agent-note"
          onSubmit={(event) => {
            event.preventDefault();
            if (note.trim() && direct(note.trim())) {
              edit("");
              handoff();
            }
          }}
        >
          <textarea
            aria-label={gt`Agent instructions`}
            rows={2}
            placeholder={gt`Give this agent direction…`}
            value={note}
            onChange={(event) => edit(event.currentTarget.value)}
          />
          <button type="submit" disabled={!note.trim()} aria-label={gt`Add to composer`}>
            <ArrowUp size={15} aria-hidden />
          </button>
        </form>
      )}
      {child && target && status !== "offline" && status !== "archived" && (
        <button
          type="button"
          className="lv-agent-action"
          onClick={() => {
            handoff();
            if (worker?.ref && actions.family) actions.family.onFollow(worker);
            else actions.onOpenThread(target.threadId, target.environmentId);
          }}
        >
          <ArrowUpRight size={15} aria-hidden />
          {retryInThread
            ? gt`Open worker to retry`
            : remote
              ? gt`Open on ${{ label: remote.label }}`
              : gt`Follow`}
          <span className="sr-only"> {agent.name}</span>
        </button>
      )}
      {child &&
        (status === "working" ||
          status === "waiting" ||
          status === "preparing" ||
          status === "answer" ||
          status === "approval") &&
        canStopLiveAgent(child) && (
          <StopAgent child={child} childShell={childShell} environmentId={environmentId} />
        )}
      <button type="button" className="lv-agent-action" data-back="" onClick={back}>
        <ArrowLeft size={15} aria-hidden />
        {gt`All agents`}
      </button>
    </>
  );
}

function RunFooter({
  context,
  commands,
}: {
  context: ContextWindowSnapshot | null;
  commands: Activity["commands"];
}) {
  const gt = useGT();
  const [open, setOpen] = useState<"context" | "log" | null>(null);
  const used =
    context?.usedPercentage == null
      ? null
      : Math.round(Math.max(0, Math.min(100, context.usedPercentage)));
  const amount =
    used !== null
      ? gt`${{ used }}% used`
      : context
        ? gt`${{ usedTokens: formatContextWindowTokens(context.usedTokens) }} tokens used`
        : gt`Unavailable`;
  // Same cut-offs as the context meter in ThreadDetailsUsage.
  const tone = used === null || used < 80 ? undefined : used < 90 ? "warning" : "error";
  const ContextIcon = tone ? TriangleAlert : Layers;
  function toggle(part: "context" | "log") {
    setOpen(open === part ? null : part);
  }
  return (
    <footer className="lv-run-footer">
      <div className="lv-run-context" data-tone={tone}>
        <button
          type="button"
          aria-expanded={context ? open === "context" : undefined}
          disabled={!context}
          onClick={() => toggle("context")}
        >
          <ContextIcon size={16} aria-hidden />
          <b>{gt({ context: "context window row label" })`Context`}</b>
          <span>{amount}</span>
          {context && <ChevronRight size={14} aria-hidden />}
          {used !== null && <i style={{ "--used": used + "%" } as CSSProperties} aria-hidden />}
        </button>
        {open === "context" && context && (
          <div className="lv-context-details">
            <ContextWindowDetails usage={context} inline />
          </div>
        )}
      </div>
      {commands.length > 0 && (
        <>
          <button type="button" aria-expanded={open === "log"} onClick={() => toggle("log")}>
            <Terminal size={16} aria-hidden />
            {gt`Command log`}
            <ChevronRight size={14} aria-hidden />
          </button>
          {open === "log" && (
            <ol aria-label={gt`Command log`}>
              {commands.map((command) => (
                <li key={command.id}>
                  <code>{command.input}</code>
                  {command.exitCode != null && (
                    <span data-failed={command.exitCode !== 0}>
                      {gt`Exit code ${{ code: command.exitCode }}`}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </footer>
  );
}

export function useLiveRunDetails(options: Options) {
  const gt = useGT();
  const { thread, projection, runId, enabled, context, status } = options;
  const hidden = useHiddenThreadKeys();
  const key = JSON.stringify([thread?.environmentId, thread?.id, runId]);
  const [state, setState] = useState({ key, open: false, agent: null as string | null, note: "" });
  const [filter, setFilter] = useState<AgentFilter>("all");
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const restore = useRef<HTMLButtonElement>(null);
  const [returnId, setReturnId] = useState<string | null>(null);
  const focusSelection = useRef(false);
  const movingFocus = useRef(false);
  const available = enabled && !!thread;
  if (state.key !== key) setState({ key, open: false, agent: null, note: "" });
  else if (state.open && !available) setState({ ...state, open: false, agent: null });
  const activity = liveRunActivity(
    available && (options.live || state.open) && projection?.thread.id === thread?.id
      ? projection
      : null,
    runId,
  );
  const completedSteps = activity.steps.filter((step) => step.status === "completed").length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the destination button once the drawer has mounted its new contents
  useLayoutEffect(() => {
    if (!focusSelection.current) return;
    focusSelection.current = false;
    if (state.open)
      ((state.agent ? backRef : restore).current ?? searchRef.current ?? closeRef.current)?.focus();
  }, [state.agent, state.open]);
  function select(id: string | null) {
    focusSelection.current = true;
    setReturnId(state.agent);
    setState((previous) => ({ ...previous, agent: id }));
  }
  function close() {
    setState((previous) => ({ ...previous, open: false, agent: null }));
  }
  function handoff() {
    movingFocus.current = true;
    close();
  }
  const label = gt`Agents`;
  function openAgents(view: "all" | "pending" = "all", agentId?: string) {
    movingFocus.current = false;
    setFilter(view);
    setSearch("");
    setReturnId(null);
    setState((previous) => ({ ...previous, open: true, agent: agentId ?? null }));
  }
  function renderDetails(actions: Actions) {
    if (!available || !thread) return null;
    const agents = state.open
      ? liveRunAgents({ thread, projection, runId, status }, hidden, gt`Subagent`, actions.family)
      : [];
    const selectedIndex = agents.findIndex((agent) => agent.id === state.agent);
    const back = () => select(null);
    const agent = agents[selectedIndex];
    const earlier = agent?.child && agent.child.runId !== runId;
    return (
      <Dialog
        open={state.open}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogPopup
          showCloseButton={false}
          initialFocus={(method) =>
            method === "touch" ? closeRef.current : (searchRef.current ?? closeRef.current)
          }
          finalFocus={() => !movingFocus.current}
        >
          <div className="lv-drawer">
            <header className="lv-agent-top">
              {agent && (
                <button type="button" ref={backRef} aria-label={gt`All agents`} onClick={back}>
                  <ArrowLeft size={16} aria-hidden />
                </button>
              )}
              <DialogTitle>{agent ? gt`Agent activity` : label}</DialogTitle>
              {!agent && <span>{agents.length}</span>}
              <button
                type="button"
                ref={closeRef}
                aria-label={gt`Hide run details`}
                onClick={close}
              >
                <X size={16} aria-hidden />
              </button>
            </header>
            <div className="lv-agent-body" key={agent?.id}>
              {agent ? (
                <AgentDetail
                  agent={agent}
                  index={selectedIndex}
                  lead={thread}
                  activity={earlier ? liveRunActivity(projection, agent.child?.runId) : activity}
                  actions={earlier ? { ...actions, onOpenChanges: undefined } : actions}
                  note={state.note}
                  edit={(note) => setState((previous) => ({ ...previous, note }))}
                  handoff={handoff}
                  back={back}
                />
              ) : (
                <>
                  <AgentList
                    agents={agents}
                    lead={thread}
                    filter={filter}
                    search={search}
                    onFilter={setFilter}
                    onSearch={setSearch}
                    searchRef={searchRef}
                    follow={(run) => {
                      handoff();
                      actions.family?.onFollow(run);
                    }}
                    select={select}
                    returnId={returnId}
                    restore={restore}
                    archiveBlocked={
                      projection?.subagents.some(
                        (child) =>
                          child.origin === "app_owned" &&
                          child.childThreadId !== null &&
                          isOrchestrationV2WorkActive(child.status),
                      ) ?? false
                    }
                  />
                  {filter === "all" && !search && (
                    <RunPlan steps={activity.steps} completed={completedSteps} />
                  )}
                </>
              )}
            </div>
            {!agent?.child && filter === "all" && !search && (
              <RunFooter key={key} context={context} commands={activity.commands} />
            )}
          </div>
        </DialogPopup>
      </Dialog>
    );
  }
  return {
    openAgents,
    renderDetails,
    completedSteps,
    currentStep: activity.steps.find((step) => step.status === "running")?.text,
    totalSteps: activity.steps.length,
  };
}
