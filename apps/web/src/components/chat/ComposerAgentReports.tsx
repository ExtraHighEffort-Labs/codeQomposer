import type {
  OrchestrationV2ProviderCapabilities,
  ProviderInstanceId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronRightIcon, CircleMinusIcon, CirclePauseIcon } from "lucide-react";

import { useQuietThreadProjection } from "../../state/entities";

const REPORTS = [
  {
    id: "streamsReasoning",
    label: msg("Streams reasoning"),
    read: ({ streaming }: OrchestrationV2ProviderCapabilities) => streaming.streamsReasoning,
  },
  {
    id: "streamsToolOutput",
    label: msg("Streams command output while it runs"),
    read: ({ streaming }: OrchestrationV2ProviderCapabilities) => streaming.streamsToolOutput,
  },
  {
    id: "emitsProposedPlan",
    label: msg("Proposes plans itself"),
    read: ({ planning }: OrchestrationV2ProviderCapabilities) => planning.emitsProposedPlan,
  },
  {
    id: "emitsTodoList",
    label: msg("Reports a to-do list"),
    read: ({ planning }: OrchestrationV2ProviderCapabilities) => planning.emitsTodoList,
  },
  {
    id: "supportsSubagents",
    label: msg("Runs subagents"),
    read: ({ subagents }: OrchestrationV2ProviderCapabilities) => subagents.supportsSubagents,
  },
  {
    id: "exposesSubagentThreadIds",
    label: msg("Subagents can be opened as conversations"),
    read: ({ subagents }: OrchestrationV2ProviderCapabilities) =>
      subagents.exposesSubagentThreadIds,
  },
  {
    id: "supportsMcpTools",
    label: msg("Uses MCP tools"),
    read: ({ tools }: OrchestrationV2ProviderCapabilities) => tools.supportsMcpTools,
  },
  {
    id: "supportsActiveSteering",
    label: msg("Accepts a message during a turn"),
    read: ({ turns }: OrchestrationV2ProviderCapabilities) => turns.supportsActiveSteering,
  },
] as const;

export type AgentReportId = (typeof REPORTS)[number]["id"];

/**
 * What the agent's own session in this conversation says it reports. An agent that has not run
 * here has said nothing yet, so it gets no list. A capability the agent lacks reads differently
 * from one it has that this conversation has switched off for now, and neither grants permission.
 */
export function ComposerAgentReports(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly instanceId: ProviderInstanceId;
  readonly agent: string;
  /** Reported capabilities this conversation cannot use right now, with the reason. */
  readonly off?: Partial<Record<AgentReportId, string>> | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const sessions = useQuietThreadProjection(props.threadRef)?.projection.providerSessions ?? [];
  const capabilities = sessions.findLast(
    (session) => session.providerInstanceId === props.instanceId,
  )?.capabilities;
  if (!capabilities) return null;
  return (
    <details className="mh-reports" key={props.instanceId}>
      <summary className="mh-reports-title">
        <ChevronRightIcon aria-hidden size={14} />
        {gt`Agent capabilities`}
      </summary>
      <div className="mh-reports-content">
        <p className="mh-reports-scope">
          {gt`Reported by ${{ agent: props.agent }} for this conversation. Your permissions still apply.`}
        </p>
        <ul className="mh-reports-list">
          {REPORTS.map((report) => {
            const label = m(report.label);
            const offReason = props.off?.[report.id];
            const state = !report.read(capabilities)
              ? "unsupported"
              : offReason !== undefined
                ? "off"
                : "supported";
            return (
              <li key={report.id} data-reported={state !== "unsupported"} data-state={state}>
                {state === "supported" ? (
                  <CheckIcon aria-hidden />
                ) : state === "unsupported" ? (
                  <CircleMinusIcon aria-hidden />
                ) : (
                  <CirclePauseIcon aria-hidden />
                )}
                {state === "supported"
                  ? label
                  : state === "unsupported"
                    ? gt`${{ capability: label }} · Not offered by ${{ agent: props.agent }}`
                    : gt`${{ capability: label }} · Off for now: ${{ reason: offReason }}`}
              </li>
            );
          })}
        </ul>
      </div>
    </details>
  );
}
