import {
  type OrchestrationV2ProviderCapabilities,
  ProviderDriverKind,
  type RuntimeMode,
} from "@t3tools/contracts";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/capabilities";

export const DEEPSEEK_HARNESS_PROVIDER = ProviderDriverKind.make("deepseekHarness");
export const DEEPSEEK_HARNESS_NAME = "DeepSeek Harness";

/** Harness has no classifier that approves by itself, so the app's Auto mode is not offered. */
export const DEEPSEEK_RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
] as const satisfies ReadonlyArray<RuntimeMode>;

export const DeepSeekHarnessCapabilities = {
  ...AcpProviderCapabilities,
  sessions: { ...AcpProviderCapabilities.sessions, supportsModelSwitchInSession: true },
  threads: {
    ...AcpProviderCapabilities.threads,
    canForkThread: true,
    canForkFromTurn: true,
  },
  turns: {
    ...AcpProviderCapabilities.turns,
    supportsActiveSteering: true,
    // Harness reads a queued message at its next step, and only takes one block of text.
    activeSteeringInterruptsTools: false,
    activeSteeringAcceptsAttachments: false,
  },
  tools: { ...AcpProviderCapabilities.tools, supportsMcpTools: true },
  planning: { ...AcpProviderCapabilities.planning, emitsProposedPlan: true },
  subagents: {
    ...AcpProviderCapabilities.subagents,
    supportsSubagents: true,
    emitsSubagentLifecycle: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;
