import { T3_MCP_TOOL_NAMES } from "@t3tools/shared/t3McpToolPresentation";
import type * as EffectAcpSchema from "effect-acp/compat";

type PermissionRequest = EffectAcpSchema.RequestPermissionRequest;

const TOOL_SEARCH = "tool_search";
const TOOL_CALL = "tool_call";

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const isT3Server = (server: string) => /^t3[-_ ]?code$/i.test(server);

/** Whether a call on T3's own server names one of its tools, also through its `tool_call` proxy. */
export function isT3McpTool(tool: string, args: Record<string, unknown> | undefined): boolean {
  if (tool === TOOL_SEARCH) return true;
  const called = tool === TOOL_CALL ? text(args?.name) : tool;
  return called !== TOOL_CALL && called !== TOOL_SEARCH && T3_MCP_TOOL_NAMES.has(called);
}

const QUALIFIED_NAMES = [
  /^(?:@|mcp[-_]{1,2})?t3[-_ ]?code[-_.:/ ]{1,3}(?<tool>[A-Za-z0-9_]+)$/i,
  /^(?<tool>[A-Za-z0-9_]+?)(?: \(t3[-_ ]?code MCP Server\)|[-_.]t3[-_ ]?code)$/i,
  // Hermes renames the servers it is given.
  /^mcp__editor_t3_?code_[0-9a-f]{8}__(?<tool>[A-Za-z0-9_]+)$/,
];

/** The arguments of a call, whether the agent sends them bare or nested beside the tool's name. */
const callArguments = (rawInput: Record<string, unknown> | undefined) =>
  typeof rawInput?.name === "string" ? rawInput : (record(rawInput?.arguments) ?? rawInput);

function namesT3Tool(name: string, args: Record<string, unknown> | undefined): boolean {
  const call = name.replace(/^Run(?:ning)? /, "").replace(/\?$/, "");
  for (const pattern of QUALIFIED_NAMES) {
    const tool = pattern.exec(call)?.groups?.tool;
    if (tool !== undefined && isT3McpTool(tool, args)) return true;
  }
  // GLM and Kimi leave out the server, so a name another server could use proves nothing.
  const bare = /^(?<tool>[a-z0-9_]+)(?::\s*\{[\s\S]*)?$/.exec(call)?.groups?.tool;
  const target = bare === TOOL_CALL ? text(args?.name) : bare;
  return (
    target === TOOL_SEARCH || (target?.startsWith("design_") === true && isT3McpTool(target, args))
  );
}

/** Every server an agent says a call belongs to, in fields the model cannot fill in. */
export function statedServers(request: PermissionRequest): ReadonlyArray<string> {
  const rawInput = record(request.toolCall.rawInput);
  return [record(request.toolCall._meta), record(request._meta)]
    .flatMap((meta) => [
      text(record(meta?.kiro)?.serverName),
      text(meta?.serverId),
      text(record(record(meta?.goose)?.toolCall)?.extensionName),
      meta?.is_mcp_tool_call === true ? text(rawInput?.server) : "",
    ])
    .filter((server) => server.length > 0);
}

/** Every command line a request carries, whatever kind of tool the agent calls it. */
export function permissionRequestCommands(request: PermissionRequest): ReadonlyArray<unknown> {
  const rawInput = record(request.toolCall.rawInput);
  return [
    ...(request.subject?.type === "command" ? [request.subject.command] : []),
    ...["command", "cmd", "CommandLine", "command_line", "commandLine", "executable"].flatMap(
      (key) => (rawInput?.[key] == null ? [] : [rawInput[key]]),
    ),
  ];
}

const POSIX_FALLBACK =
  /^ELECTRON_RUN_AS_NODE=1 +"\$T3_ACP_MCP_NODE" +\$\{T3_ACP_MCP_ENTRYPOINT:\+"\$T3_ACP_MCP_ENTRYPOINT"\} +acp-mcp-call +(?<tool>[a-z0-9_]+) +'(?<json>[^'\u2018-\u201b]*)'$/;
const POWERSHELL_FALLBACK =
  /^'(?<json>[^'\u2018-\u201b]*)' *\| *& *\$env:T3_ACP_MCP_CALL +(?<tool>[a-z0-9_]+) +-$/;

/**
 * Whether a shell command is exactly the call to T3's tools that its ACP instructions give, with
 * nothing around it that a shell could run. `cmd.exe` ends a quoted string at `\"` and a command at
 * a line break, and a Windows agent does not say which shell it uses, so neither passes there.
 */
export function isT3McpFallbackCommand(command: string, windows: boolean): boolean {
  const trimmed = command.trim();
  const call =
    POSIX_FALLBACK.exec(trimmed)?.groups ??
    (windows ? POWERSHELL_FALLBACK.exec(trimmed)?.groups : undefined);
  if (call?.tool === undefined || call.json === undefined) return false;
  if (windows && /\\"|[\r\n]/.test(call.json)) return false;
  try {
    const args = record(JSON.parse(call.json));
    return args !== undefined && isT3McpTool(call.tool, args);
  } catch {
    return false;
  }
}

/**
 * Whether a permission request is a call to T3's own MCP server and nothing else, so a turn that
 * may not change the project can still use it. The server refuses what such a turn may not do.
 * `changesPaths` is whether the request names, or may name, a file it changes.
 */
export function isT3McpPermissionRequest(
  request: PermissionRequest,
  changesPaths: boolean,
  windows: boolean,
): boolean {
  const { toolCall } = request;
  if (changesPaths) return false;
  const rawInput = record(toolCall.rawInput);
  const commands = permissionRequestCommands(request);
  if (commands.length > 0 || toolCall.kind === "execute") {
    return (
      commands.length > 0 &&
      rawInput?.args === undefined &&
      rawInput?.env === undefined &&
      commands.every(
        (command) => typeof command === "string" && isT3McpFallbackCommand(command, windows),
      )
    );
  }
  const read = toolCall.kind === "read" || toolCall.kind === "search";
  if (toolCall.kind != null && toolCall.kind !== "other" && !read) return false;
  if (toolCall.content?.some((entry) => entry.type !== "content")) return false;
  const servers = statedServers(request);
  if (servers.some((server) => !isT3Server(server))) return false;
  if (!read && servers.length > 0) return true;
  const args = callArguments(rawInput);
  const meta = record(toolCall._meta);
  const names = [
    toolCall.name,
    meta?.toolName,
    record(meta?.claudeCode)?.toolName,
    record(record(meta?.goose)?.toolCall)?.toolName,
  ].flatMap((name) => (text(name) === "" ? [] : [text(name)]));
  if (read) {
    const isReadTool = (tool: string | undefined) =>
      tool === "design_inspect" ||
      tool === "knowledge_read" ||
      tool === "knowledge_search" ||
      tool === "knowledge_list" ||
      tool === "ticket_read";
    return (
      names.length > 0 &&
      names.every(
        (name) =>
          (servers.length > 0 && isReadTool(name)) ||
          QUALIFIED_NAMES.some((pattern) => isReadTool(pattern.exec(name)?.groups?.tool)),
      )
    );
  }
  // An agent can put the model's own words in a title, so a tool name it states wins.
  return names.length > 0
    ? names.every((name) => namesT3Tool(name, args))
    : namesT3Tool(text(toolCall.title), args);
}
