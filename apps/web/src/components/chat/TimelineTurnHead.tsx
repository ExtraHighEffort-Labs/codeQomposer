import { containsSignInAddress } from "@t3tools/client-runtime/state/provider-instance-display";
import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { formatModelSelectionEffort } from "@t3tools/client-runtime/state/thread-execution";
import {
  type EnvironmentId,
  ProviderDriverKind,
  type RunId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { use, type ReactNode } from "react";
import { TimelineRowTimestamp } from "./TimelineRowParts";

import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ConversationLayoutContext } from "./conversationLayoutContext";
import {
  ProviderInstanceIcon,
  resolveProviderInstanceAcpRegistryIconUrl,
} from "./ProviderInstanceIcon";
import { AgentChip, type AgentRole, useAgentRoleLabel } from "./AgentChip";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import { TimelineRowCtx } from "./timelineRowContext";
import type { HandoffTimelineRun } from "./V2LifecycleRow";

function providerEntry(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  settings: ServerSettings | null | undefined,
  run: HandoffTimelineRun | undefined,
) {
  const entries = deriveProviderInstanceEntries(providers ?? []).filter(
    (candidate) => candidate.instanceId === run?.providerInstanceId,
  );
  return (settings ? brandProviderInstanceEntries(entries, settings) : entries)[0];
}

/** The agent and model a run records, by the names the server lists them under. */
function useRunAgent(environmentId: EnvironmentId, run: HandoffTimelineRun | undefined) {
  const providers = serverEnvironment.providersValueAtom(environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  // Strings, so a status push that leaves the names alone does not re-render the turn.
  const agent = useAtomValue(
    providers,
    (all) => providerEntry(all, settings, run)?.displayName ?? null,
  );
  const conversationPage = use(ConversationLayoutContext);
  const driverKind = useAtomValue(providers, (all) =>
    conversationPage && run
      ? (all?.find((entry) => entry.instanceId === run.providerInstanceId)?.driver ??
        ProviderDriverKind.make(run.providerInstanceId))
      : undefined,
  );
  const iconUrl = useAtomValue(providers, (all) => {
    if (driverKind !== "acpRegistry") return undefined;
    const entry = providerEntry(all, settings, run);
    return (
      resolveProviderInstanceAcpRegistryIconUrl({
        driverKind,
        agentId: entry?.acpRegistryAgentId,
        iconUrl: entry?.acpRegistryIconUrl,
      }) ?? undefined
    );
  });
  const effort = useAtomValue(providers, (all) => {
    if (!conversationPage || !run?.modelSelection.options?.length) return null;
    const provider = all?.find((entry) => entry.instanceId === run.providerInstanceId);
    return formatModelSelectionEffort(run.modelSelection, provider?.models);
  });
  const model = useAtomValue(providers, (all) => {
    if (run === undefined) return null;
    const entry = providerEntry(all, settings, run);
    const listed = entry?.models.find((candidate) => candidate.slug === run.modelSelection.model);
    return listed
      ? getTriggerDisplayModelName(listed, entry?.driverKind)
      : run.modelSelection.model.trim() || null;
  });
  return { agent, model, driverKind, iconUrl, effort };
}

/** Who worked on a turn. Says only what the run recorded, and nothing for a run that is not loaded. */
export function TurnAgent({
  runId,
  role,
  answeredAt,
}: {
  runId: RunId;
  role: AgentRole | undefined;
  answeredAt?: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const run = ctx.runs.find(
    (candidate) => candidate.id === runId || runId.startsWith(`${candidate.id}:`),
  );
  const {
    agent,
    model: recorded,
    driverKind,
    iconUrl,
    effort,
  } = useRunAgent(ctx.activeThreadEnvironmentId, run);
  const roleLabel = useAgentRoleLabel(role);
  const gt = useGT();
  const model = recorded === agent ? null : recorded;
  if (!run || (agent === null && model === null)) return null;
  if (driverKind) {
    const name = agent ?? run.providerInstanceId;
    const displayName = containsSignInAddress(name)
      ? gt({ context: "author of a message in the conversation" })`Agent`
      : name;
    const label = [roleLabel, displayName, model, effort].filter(Boolean).join(" · ");
    return (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                role="img"
                aria-label={label}
                tabIndex={0}
                className="cq-agent-portrait focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                data-turn-agent=""
                data-agent-role={role}
              />
            }
          >
            <ProviderInstanceIcon
              driverKind={driverKind}
              displayName={displayName}
              acpRegistryIconUrl={iconUrl}
              showBadge={false}
              className="cq-turn-icon"
              iconClassName="size-full"
            />
            <span data-turn-name="">{displayName}</span>
          </TooltipTrigger>
          <TooltipPopup>{label}</TooltipPopup>
        </Tooltip>
        {answeredAt && (
          <TimelineRowTimestamp
            className="cq-turn-time"
            alwaysVisible
            createdAt={answeredAt}
            timestampFormat={ctx.timestampFormat}
          />
        )}
      </>
    );
  }
  if (role !== undefined) {
    return <AgentChip role={role} agent={agent ?? model ?? ""} model={agent ? model : null} />;
  }
  return (
    <span className="mh-turn-agent" data-turn-agent="">
      {agent ? <b>{agent}</b> : null}
      {model ? <span>{model}</span> : null}
    </span>
  );
}

/** The line that opens a turn: who worked, then how long or what they are doing now. */
export function TurnHead({ children }: { children: ReactNode }) {
  return <div className="mh-turn-head group/timeline-row">{children}</div>;
}
