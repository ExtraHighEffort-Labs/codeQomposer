import {
  ProviderDriverKind,
  type OrchestrationV2ProviderCapabilities,
  type RuntimeMode,
} from "@t3tools/contracts";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/capabilities";

export const ZCODE_DRIVER_KIND = ProviderDriverKind.make("zcode");
export const ZCODE_DISPLAY_NAME = "ZCode";
/** codeQomposer's slug for "whatever ZCode starts with", never a ZCode model id. */
export const ZCODE_DEFAULT_MODEL_SLUG = "default";
export const ZCODE_PERMISSIONS_CONFIG_ID = "permissions";
export const ZCODE_MODE_CONFIG_ID = "mode";

/** The adapter keeps the backend and its session store untouched for a client with this name. */
export const ZCODE_PROBE_CLIENT_NAME = "t3-code-provider-test";

export const ZCODE_SUPPORTED_RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const satisfies ReadonlyArray<RuntimeMode>;

export const ZCodeProviderCapabilities = {
  ...AcpProviderCapabilities,
  sessions: {
    ...AcpProviderCapabilities.sessions,
    supportsModelSwitchInSession: true,
  },
  threads: {
    ...AcpProviderCapabilities.threads,
    canReadThreadSnapshot: true,
  },
  turns: {
    ...AcpProviderCapabilities.turns,
    // Only on ACP v2, see makeZCodeSteering. It takes text only; attachments restart the turn.
    supportsActiveSteering: true,
    activeSteeringAcceptsAttachments: false,
  },
  tools: {
    ...AcpProviderCapabilities.tools,
    supportsMcpTools: true,
  },
  planning: {
    ...AcpProviderCapabilities.planning,
    emitsProposedPlan: true,
  },
  subagents: {
    ...AcpProviderCapabilities.subagents,
    supportsSubagents: true,
    emitsSubagentLifecycle: true,
  },
  checkpointing: {
    ...AcpProviderCapabilities.checkpointing,
    providerCanReadConversationSnapshot: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;
