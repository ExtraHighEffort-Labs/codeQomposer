import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  HeadroomEntry,
  ScopedThreadRef,
  TicketMessage,
  TicketRecord,
  TicketState,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BotIcon, FileTextIcon, GitBranchIcon, LayersIcon, PaletteIcon } from "lucide-react";

import { brandProviderInstanceEntries, deriveProviderInstanceEntries } from "~/providerInstances";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "~/state/vcs";
import { useTicketHeadroom } from "../headroom/useHeadroom";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { useTicketAgent } from "./TicketActivity";
import { isVerified, reviewerStatus, ticketSync } from "./TicketsPanel.logic";

export function MessageAuthor({ from }: Pick<TicketMessage, "from">) {
  const gt = useGT();
  return from === "lead" ? gt`Lead` : from === "human" ? gt`You` : gt`Subagent`;
}

const tones = {
  idle: {
    border: "border-s-muted-foreground/50",
    pill: "bg-muted text-muted-foreground",
    fill: "bg-muted-foreground",
  },
  active: {
    border: "border-s-info/70",
    pill: "bg-info/10 text-info-foreground",
    fill: "bg-info",
  },
  attention: {
    border: "border-s-warning/75",
    pill: "bg-warning/12 text-warning-foreground",
    fill: "bg-warning",
  },
  verified: {
    border: "border-s-success/75",
    pill: "bg-success/10 text-success-foreground",
    fill: "bg-success",
  },
};

export function ticketTone(ticket: TicketRecord, board: TicketState) {
  const sync = ticketSync(board, ticket)?.type;
  if (ticket.status === "cancelled") return tones.idle;
  if (isVerified(board.spec?.version ?? 0, ticket)) return tones.verified;
  if (sync === "review") return tones.attention;
  if (ticket.status === "queued" || (ticket.status === "verified" && sync === "checking")) {
    return tones.idle;
  }
  if (ticket.status === "reviewing" || ticket.status === "working") return tones.active;
  return tones.attention;
}

interface SummaryProps {
  readonly threadRef: ScopedThreadRef;
  readonly board: TicketState;
  readonly ticket: TicketRecord;
}

const chip =
  "inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border/75 bg-muted/60 px-2 py-0.5 font-medium leading-5 text-muted-foreground";

export function TicketModel({
  threadRef,
  ticket,
  compact = false,
}: Pick<SummaryProps, "threadRef" | "ticket"> & {
  /** One line of plain text that names the model only. */
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const { agent, child } = useTicketAgent(threadRef, ticket) ?? {};
  const selection = child?.modelSelection ?? agent?.modelSelection;
  const instanceId =
    selection?.instanceId ??
    child?.providerInstanceId ??
    agent?.providerInstanceId ??
    ticket.target?.providerInstanceId;
  const driver = agent?.driver ?? ticket.target?.driverKind;
  const model = selection?.model ?? agent?.model ?? ticket.target?.model;
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(threadRef.environmentId));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(threadRef.environmentId));
  const instance = providers.find((item) =>
    instanceId ? item.instanceId === instanceId : item.driver === driver,
  );
  const entries = instance ? deriveProviderInstanceEntries([instance]) : [];
  const [entry] = settings ? brandProviderInstanceEntries(entries, settings) : entries;
  const driverKind = entry?.driverKind ?? driver;
  const name = entry?.displayName ?? instanceId ?? driverKind;
  const option = instance?.models.find((item) => item.slug === model);
  const modelName = option ? getDisplayModelName(option) : model;
  const label = [name, modelName].filter(Boolean).join(" · ");
  return (
    <span
      className={compact ? "inline-flex min-w-0 items-center gap-1 text-muted-foreground" : chip}
    >
      {driverKind && name ? (
        <ProviderInstanceIcon
          driverKind={driverKind}
          displayName={name}
          acpRegistryAgentId={entry?.acpRegistryAgentId}
          acpRegistryIconUrl={entry?.acpRegistryIconUrl}
          size="compact"
          iconClassName={compact ? "size-3.5" : "size-4"}
        />
      ) : (
        <BotIcon aria-hidden="true" className={`${compact ? "size-3.5" : "size-4"} shrink-0`} />
      )}
      <bdi className={`min-w-0 ${compact ? "truncate" : "text-foreground wrap-anywhere"}`}>
        {(compact ? modelName || label : label) || gt`Lead defaults`}
      </bdi>
    </span>
  );
}

export function ReviewerNote({ threadRef, board, ticket }: SummaryProps) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const lead = useQuietThreadShell(threadRef);
  const project = useProject(scopeProjectRef(environmentId, board.projectId));
  const cwd = lead && (lead.worktreePath ?? project?.workspaceRoot);
  const checkout = useAtomValue(
    cwd
      ? chatGitStatusAtom(vcsEnvironment.status({ environmentId, input: { cwd } }))
      : NO_CHAT_GIT_STATUS_ATOM,
  );
  const { review } = ticket;
  const reviewer = useQuietThreadShell(
    review && !review.verdict ? scopeThreadRef(environmentId, review.threadId) : null,
  );
  const activity = useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef), (thread) =>
    review
      ? thread?.projection.subagents.findLast(
          (agent) =>
            agent.id === review.taskId &&
            agent.childThreadId === review.threadId &&
            !agent.remoteChild,
        )?.status
      : undefined,
  );
  const live =
    reviewer?.lineage.swarmReview &&
    reviewer.lineage.parentThreadId === threadRef.threadId &&
    reviewer.forkedFrom?.type === "node" &&
    reviewer.forkedFrom.nodeId === review?.taskId
      ? reviewer.source.status
      : undefined;
  const status = reviewerStatus(board.spec?.version ?? 0, ticket, checkout, live ?? activity);
  const labels = {
    lead: gt`Waiting for the Lead to request independent review`,
    commit: gt`Independent reviewer waiting for a clean Lead commit`,
    unavailable: gt`Independent reviewer unavailable. The Lead can retry.`,
    requested: gt`Independent review requested`,
    queued: gt`Independent reviewer queued`,
    running: gt`Independent reviewer running`,
    waiting: gt`Independent reviewer waiting`,
    finished: gt`Independent reviewer finished. Waiting for the Lead.`,
    failed: gt`Independent reviewer failed. The Lead can retry.`,
    stopped: gt`Independent reviewer stopped. The Lead can retry.`,
    stale: gt`A new independent review is needed`,
    inconclusive: gt`Independent review inconclusive. The Lead can retry.`,
    changes_requested: gt`Independent reviewer requested changes`,
    pass: gt`Independent review passed`,
  };
  const warning =
    status === "unavailable" ||
    status === "failed" ||
    status === "stopped" ||
    status === "changes_requested" ||
    status === "inconclusive" ||
    status === "stale";
  return (
    <span
      className={`font-medium wrap-anywhere ${warning ? "text-warning-foreground" : "text-muted-foreground"}`}
    >
      {labels[status]}
    </span>
  );
}

export function TicketSyncNote({
  board,
  ticket,
  className,
}: Pick<SummaryProps, "board" | "ticket"> & { readonly className?: string }) {
  const gt = useGT();
  const sync = ticketSync(board, ticket);
  if (!sync || sync.type === "checking") return null;
  const label =
    sync.type === "review"
      ? // The status pill carries this label unless the task is blocked.
        ticket.status === "blocked" && gt`Needs re-review (Spec v${{ version: sync.version }})`
      : sync.type === "unaffected"
        ? gt`Unaffected by Spec v${{ version: sync.version }}`
        : sync.sent
          ? gt`Updating`
          : gt`Update waiting to be sent`;
  if (!label && !sync.reason) return null;
  return (
    <span className={className}>
      {label && <strong className="font-medium text-foreground">{label}</strong>}
      {label && sync.reason && " · "}
      <bdi>{sync.reason}</bdi>
    </span>
  );
}

export function TicketStatus({
  board,
  ticket,
  wait,
}: Pick<SummaryProps, "board" | "ticket"> & { readonly wait: HeadroomEntry | undefined }) {
  const gt = useGT();
  const version = board.spec?.version ?? 0;
  const tone = wait ? tones.idle : ticketTone(ticket, board);
  const sync = ticketSync(board, ticket);
  const labels = {
    queued: gt`Queued`,
    working: gt`Working`,
    talking_to_lead: gt`Talking to Lead`,
    reviewing: gt`In review`,
    verified: isVerified(version, ticket)
      ? gt`Verified`
      : sync?.type === "checking"
        ? gt`Checking Spec v${{ version }}`
        : gt`Review needed`,
    blocked: gt`Needs you`,
    cancelled: gt`Cancelled`,
  };
  const status = wait
    ? gt`Waiting for resources`
    : sync?.type === "review" && ticket.status !== "blocked"
      ? gt`Needs re-review (Spec v${{ version: sync.version }})`
      : labels[ticket.status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 font-medium leading-5 ${tone.pill}`}
    >
      <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${tone.fill}`} />
      {status}
    </span>
  );
}

export function TicketFacts({ threadRef, ticket }: Pick<SummaryProps, "threadRef" | "ticket">) {
  const gt = useGT();
  const WorkspaceIcon = ticket.isolation === "worktree" ? GitBranchIcon : LayersIcon;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <TicketModel threadRef={threadRef} ticket={ticket} />
      {ticket.mode === "design" && (
        <span className={chip}>
          <PaletteIcon aria-hidden="true" className="size-3.5 shrink-0" />
          {gt`Design`}
        </span>
      )}
      <span className={chip}>
        <WorkspaceIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {ticket.isolation === "worktree" ? gt`Worktree` : gt`Shared`}
      </span>
      <span className={chip}>
        <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {gt`Spec v${{ version: ticket.specVersion }}`}
      </span>
      {ticket.dependsOn.length > 0 && (
        <span className="basis-full text-muted-foreground">{gt`Depends on ${{ tickets: ticket.dependsOn.join(", ") }}`}</span>
      )}
    </span>
  );
}

export function TicketSummary({ threadRef, board, ticket }: SummaryProps) {
  const gt = useGT();
  const wait = useTicketHeadroom(threadRef, ticket);
  const tone = wait ? tones.idle : ticketTone(ticket, board);
  const sync = ticketSync(board, ticket);
  const cancelled = ticket.status === "cancelled";
  const done = ticket.checklist.filter((item) => item.done).length;
  const total = ticket.checklist.length;
  return (
    <span className="grid min-w-0 grid-cols-1 gap-2.5">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-md border bg-muted px-1.5 py-0.5 font-mono text-sm font-semibold leading-5">
          {ticket.id}
        </span>
        <TicketStatus board={board} ticket={ticket} wait={wait} />
      </span>
      <span
        className={`text-base leading-snug text-pretty wrap-anywhere ${cancelled ? "font-medium text-muted-foreground" : "font-semibold"}`}
        dir="auto"
      >
        {ticket.title}
      </span>
      {wait && (
        <span className="text-sm text-muted-foreground wrap-anywhere" dir="auto">
          {wait.reason}
        </span>
      )}
      <TicketSyncNote
        board={board}
        ticket={ticket}
        className="line-clamp-3 text-muted-foreground wrap-anywhere"
      />
      {ticket.status === "reviewing" && board.reviewer && sync?.type !== "checking" && (
        <ReviewerNote threadRef={threadRef} board={board} ticket={ticket} />
      )}
      {!cancelled && <TicketFacts threadRef={threadRef} ticket={ticket} />}
      {total > 0 && !cancelled && (
        <span className="flex min-w-0 items-center gap-2.5 text-sm text-muted-foreground">
          <span>{gt`Checklist`}</span>
          <span
            role="progressbar"
            aria-label={gt`${{ ticketId: ticket.id }} checklist`}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            className="h-1.5 min-w-0 max-w-44 flex-1 rounded-full bg-foreground/10"
          >
            <span
              className={`block h-full rounded-full ${tone.fill}`}
              style={{ width: `${(done / total) * 100}%` }}
            />
          </span>
          <span className="font-medium tabular-nums">
            {done}/{total}
          </span>
        </span>
      )}
    </span>
  );
}
