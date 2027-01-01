import { McpServerName } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type {
  EnvironmentId,
  OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

/**
 * Sent by MCP clients that cannot defer tools themselves. `"deferred"` lists a core set plus
 * `tool_search` (for clients that reload on `notifications/tools/list_changed`); `"deferred-proxy"`
 * keeps a fixed core set plus `tool_search` (with schemas) and `tool_call` (for clients that
 * freeze their toolbox per turn).
 */
export const MCP_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";
/** Sent on Codex's direct-only MCP registration to list only its direct tools. */
export const MCP_DIRECT_TOOLS_HEADER = "t3-direct-tools";
/** Reads a teammate's shared chat. A read-only sandbox approves it only for a session it limits. */
export const TEAM_READ_TOOL = "t3_thread_read";
/** Sent by a role's Design session, whose `TEAM_READ_TOOL` then opens only its team's shared chats. */
export const MCP_TEAM_READS_HEADER = "t3-team-reads";
/**
 * Sent by a session that runs a read-only role without connectors. Its process keeps only
 * `ROLE_HANDOFF_TOOLS`, also after the role is changed, archived or taken off the thread.
 */
export const MCP_ROLE_TOOLS_HEADER = "t3-role-tools";
export const ROLE_HANDOFF_TOOLS = ["role_list", "role_propose_handoff", TEAM_READ_TOOL] as const;

/** Whether a server's reported tools stay within `ROLE_HANDOFF_TOOLS`. */
export const onlyRoleHandoffTools = (tools: ReadonlyArray<{ readonly name: string }>) =>
  tools.every(({ name }) => ROLE_HANDOFF_TOOLS.some((tool) => tool === name));

export const TICKET_CHILD_TOOLS = [
  "ticket_progress",
  "ticket_message_lead",
  "ticket_submit_for_review",
  "ticket_read",
] as const;
export const TICKET_TOOLS = [
  "spec_write",
  "spec_update",
  "ticket_create",
  "ticket_dispatch",
  "ticket_reply",
  "ticket_sync_spec",
  "ticket_verify",
  "ticket_update",
  "ticket_edit",
  "ticket_cancel",
  "ticket_reconcile",
  "ticket_review",
  ...TICKET_CHILD_TOOLS,
] as const;
export const DIRECT_KNOWLEDGE_TOOLS = [
  "knowledge_search",
  "knowledge_read",
  "knowledge_capture",
  "knowledge_propose_edit",
] as const;
export const CODEX_DIRECT_ONLY_T3_TOOLS = [
  "t3_thread_wait",
  "delegate_task",
  ...DIRECT_KNOWLEDGE_TOOLS,
  ...TICKET_TOOLS,
] as const;
export const CODEX_DIRECT_ONLY_T3_TOOL_SET: ReadonlySet<string> = new Set(
  CODEX_DIRECT_ONLY_T3_TOOLS,
);

export type McpToolExposureMode = "deferred" | "deferred-proxy";

export function parseMcpToolExposureMode(
  value: string | undefined,
): McpToolExposureMode | undefined {
  const trimmed = value?.trim();
  return trimmed === "deferred" || trimmed === "deferred-proxy" ? trimmed : undefined;
}

/**
 * The user's tools for one thread, resolved from settings and the thread's overrides when the
 * session is prepared. Adapters add the servers next to `t3-code` and hide
 * the skills where their provider can.
 */
export interface McpProviderSessionTools {
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Separate HTTP registrations that enforce read-only tools at the gateway. */
  readonly designServers?: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /** Servers of the agent's own config the session skips, sorted; absent means none. */
  readonly disabledAgentMcpServers?: ReadonlyArray<string>;
  /**
   * Changes whenever `servers` or `disabledSkills` do, without exposing a
   * secret. Adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly subagent?: boolean;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** Recheck gateway routes before deciding whether a live process can serve this turn. */
  readonly refreshGatewayTools?: (
    thread: OrchestrationV2AppThread,
  ) => Effect.Effect<McpProviderSessionConfig | undefined>;
  /** The user's servers and skill switches; absent means none. */
  readonly tools?: McpProviderSessionTools;
  readonly mcpProject?:
    | { readonly id: ProjectId; readonly servers: ReadonlySet<string> }
    | undefined;
  /**
   * Labs MCP gateway: whether T3 must sign this routed server in again before it can serve it.
   * Only then should Settings offer sign-in for a failed startup.
   */
  readonly gatewaySignInRequired?: (server: string) => Effect.Effect<boolean>;
  /** Checks a tool on this session's ordinary, authenticated gateway registration. */
  readonly designMcpReadOnly?: (server: string, tool: string) => Effect.Effect<boolean>;
  /** Opaque lifetime of a routed server for an in-memory Design approval. */
  readonly designMcpRouteId?: (server: string) => string | undefined;
}

const isServerName = Schema.is(McpServerName);

export function designMcpServers(
  session: McpProviderSessionConfig | undefined,
): ReadonlyArray<ResolvedMcpServer> {
  if (!session || session.subagent) return [];
  return (session.tools?.designServers ?? []).filter(
    ({ name, transport }) =>
      isServerName(name) &&
      transport.type === "http" &&
      transport.url === `${session.endpoint}/up/!${name}` &&
      transport.headers.length === 1 &&
      transport.headers[0]?.name.toLowerCase() === "authorization" &&
      transport.headers[0].value === session.authorizationHeader,
  );
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
