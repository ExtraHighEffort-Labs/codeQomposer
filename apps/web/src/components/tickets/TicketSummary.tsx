import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef, TicketMessage, TicketRecord } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BotIcon, FileTextIcon, GitBranchIcon, LayersIcon, PaletteIcon } from "lucide-react";

import { brandProviderInstanceEntries, deriveProviderInstanceEntries } from "~/providerInstances";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "~/state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { useTicketAgent } from "./TicketActivity";
import { isVerified } from "./TicketsPanel.logic";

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

export function ticketTone(ticket: TicketRecord, version: number) {
  if (isVerified(version, ticket)) return tones.verified;
  if (ticket.status === "queued") return tones.idle;
  if (ticket.status === "reviewing" || ticket.status === "working") return tones.active;
  return tones.attention;
}

interface SummaryProps {
  readonly threadRef: ScopedThreadRef;
  readonly ticket: TicketRecord;
  readonly version: number;
}

const chip =
  "inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border/75 bg-muted/60 px-2 py-0.5 text-sm font-medium leading-5 text-muted-foreground";

function TicketModel({ threadRef, ticket }: Pick<SummaryProps, "threadRef" | "ticket">) {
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
  const label = [name, option ? getDisplayModelName(option) : model].filter(Boolean).join(" · ");
  return (
    <span className={chip}>
      {driverKind && name ? (
        <ProviderInstanceIcon
          driverKind={driverKind}
          displayName={name}
          acpRegistryAgentId={entry?.acpRegistryAgentId}
          acpRegistryIconUrl={entry?.acpRegistryIconUrl}
          size="compact"
          iconClassName="size-4"
        />
      ) : (
        <BotIcon aria-hidden="true" className="size-4 shrink-0" />
      )}
      <bdi className="min-w-0 text-foreground wrap-anywhere">{label || gt`Lead defaults`}</bdi>
    </span>
  );
}

export function TicketSummary({ threadRef, ticket, version }: SummaryProps) {
  const gt = useGT();
  const tone = ticketTone(ticket, version);
  const done = ticket.checklist.filter((item) => item.done).length;
  const total = ticket.checklist.length;
  const labels = {
    queued: gt`Queued`,
    working: gt`Working`,
    talking_to_lead: gt`Talking to Lead`,
    reviewing: gt`In review`,
    verified: isVerified(version, ticket) ? gt`Verified` : gt`Review needed`,
    blocked: gt`Needs you`,
  };
  const WorkspaceIcon = ticket.isolation === "worktree" ? GitBranchIcon : LayersIcon;
  return (
    <span className="grid min-w-0 grid-cols-1 gap-2.5">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-md border bg-muted px-1.5 py-0.5 font-mono text-sm font-semibold leading-5">
          {ticket.id}
        </span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-sm font-medium leading-5 ${tone.pill}`}
        >
          <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${tone.fill}`} />
          {labels[ticket.status]}
        </span>
      </span>
      <span className="text-base leading-snug font-semibold text-pretty wrap-anywhere" dir="auto">
        {ticket.title}
      </span>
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
          <span className="basis-full text-sm text-muted-foreground">{gt`Depends on ${{ tickets: ticket.dependsOn.join(", ") }}`}</span>
        )}
      </span>
      {total > 0 && (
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
