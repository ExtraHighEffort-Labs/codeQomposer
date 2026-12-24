import type { OrchestrationV2ProviderThread, ThreadId, ToolGuideServer } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

const PROVIDER_DISCOVERY_TIMEOUT = Duration.seconds(5);
const MAX_GUIDE_SERVERS = 64;
const MAX_GUIDE_TOOLS_PER_SERVER = 200;
const MAX_GUIDE_ID_SEGMENT_LENGTH = 80;
const MAX_GUIDE_TOOL_NAME_LENGTH = 128;
const MAX_GUIDE_LABEL_LENGTH = 80;
const MAX_GUIDE_DESCRIPTION_LENGTH = 240;

const INTERNAL_MCP_SERVERS = new Set(["t3-code", "t3-code-direct"]);
const SKIPPED_THREAD_STATUSES = new Set<OrchestrationV2ProviderThread["status"]>([
  "closed",
  "archived",
]);

const SECRET_KEY_PATTERN =
  "access[_-]?token|api[_-]?key|auth(?:orization)?|bearer|client[_-]?secret|cookie|credential|password|private[_-]?key|refresh[_-]?token|secret|session|token|x-api-key";
const JSON_SECRET_REGEX = new RegExp(
  `(["'][\\w-]*(?:${SECRET_KEY_PATTERN})["']\\s*:\\s*["'])[^"']*(["'])`,
  "giu",
);
const KV_SECRET_REGEX = new RegExp(
  `((?<![\\w-])[\\w-]*(?:${SECRET_KEY_PATTERN})\\b\\s*[:=]\\s*)(?:"[^"]*"|'[^']*'|[^\\s,;]+)`,
  "giu",
);
const KNOWN_TOKEN_REGEX =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/gu;

function redactUrl(match: string): string {
  const trailing = /[),.;!?]+$/u.exec(match)?.[0] ?? "";
  const candidate = trailing.length === 0 ? match : match.slice(0, -trailing.length);
  try {
    const url = new URL(candidate);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return `${url.toString()}${trailing}`;
  } catch {
    return "[REDACTED_URL]";
  }
}

function stripUnsafeControlCharacters(value: string): string {
  const sanitized: Array<string> = [];
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    sanitized.push(codePoint <= 0x1f || codePoint === 0x7f ? " " : character);
  }
  return sanitized.join("");
}

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  let end = Math.max(0, maxLength - 1);
  const finalCodeUnit = value.charCodeAt(end - 1);
  if (finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return `${value.slice(0, end)}…`;
}

export function redactMcpSecrets(value: string): string {
  return value
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/giu, "$1 [REDACTED]")
    .replace(JSON_SECRET_REGEX, "$1[REDACTED]$2")
    .replace(KV_SECRET_REGEX, "$1[REDACTED]")
    .replace(KNOWN_TOKEN_REGEX, "[REDACTED]");
}

function sanitizeGuideText(value: string, maxLength: number): string {
  const redacted = redactMcpSecrets(
    stripUnsafeControlCharacters(value).replace(/\bhttps?:\/\/[^\s<>"']+/giu, redactUrl),
  )
    .replace(/\s+/gu, " ")
    .trim();
  return truncateText(redacted, maxLength);
}

function threadPriority(thread: OrchestrationV2ProviderThread): number {
  if (thread.status === "active") return 2;
  if (thread.status === "idle") return 1;
  return 0;
}

function orderCandidateThreads(
  providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>,
): ReadonlyArray<OrchestrationV2ProviderThread> {
  return providerThreads
    .filter(
      (candidate) =>
        candidate.providerSessionId !== null && !SKIPPED_THREAD_STATUSES.has(candidate.status),
    )
    .toSorted((left, right) => {
      const priorityDiff = threadPriority(right) - threadPriority(left);
      if (priorityDiff !== 0) return priorityDiff;
      return DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt);
    });
}

function toGuideServer(
  instanceId: string,
  server: ProviderAdapter.ProviderAdapterV2McpServer,
  usedIds: Set<string>,
): ToolGuideServer | undefined {
  const rawName = server.name.trim();
  if (rawName.length === 0 || INTERNAL_MCP_SERVERS.has(rawName)) {
    return undefined;
  }
  const safeName = sanitizeGuideText(rawName, MAX_GUIDE_LABEL_LENGTH);
  const safeIdSegment = sanitizeGuideText(rawName, MAX_GUIDE_ID_SEGMENT_LENGTH);
  if (safeName.length === 0 || safeIdSegment.length === 0) {
    return undefined;
  }
  const baseId = `provider:${encodeURIComponent(instanceId)}:${encodeURIComponent(safeIdSegment)}`;
  if (usedIds.has(baseId)) {
    return undefined;
  }
  usedIds.add(baseId);

  const seenTools = new Set<string>();
  const tools = [];
  for (const tool of server.tools) {
    if (tools.length >= MAX_GUIDE_TOOLS_PER_SERVER) break;
    const rawToolName = tool.name.trim();
    if (rawToolName.length === 0) continue;
    const name = sanitizeGuideText(rawToolName, MAX_GUIDE_TOOL_NAME_LENGTH);
    if (name.length === 0 || seenTools.has(name)) continue;
    seenTools.add(name);
    const title = tool.title == null ? name : sanitizeGuideText(tool.title, MAX_GUIDE_LABEL_LENGTH);
    tools.push({
      name,
      title: title.length > 0 ? title : name,
      description:
        tool.description == null
          ? ""
          : sanitizeGuideText(tool.description, MAX_GUIDE_DESCRIPTION_LENGTH),
      access:
        tool.readOnly === true
          ? ("read" as const)
          : tool.readOnly === false
            ? ("write" as const)
            : ("unknown" as const),
      rule: "ask" as const,
    });
  }
  tools.sort((left, right) => left.name.localeCompare(right.name));

  return {
    id: baseId,
    name: safeName,
    account: null,
    status: server.status,
    managed: false,
    tools,
  };
}

export const guideProviderServers = Effect.fn("GuideProviders.list")(function* (
  threadId: ThreadId,
): Effect.fn.Return<
  ReadonlyArray<ToolGuideServer>,
  never,
  ThreadManagementService.ThreadManagementService | ProviderSessionManager.ProviderSessionManagerV2
> {
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  const projection = yield* threadManagement
    .getThreadRecords(threadId, ["providerThreads"])
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.undefined,
      ),
    );
  if (projection === undefined) {
    return [];
  }

  const servers: Array<ToolGuideServer> = [];
  const usedIds = new Set<string>();
  const queriedThreads = new Set<string>();

  for (const providerThread of orderCandidateThreads(projection.providerThreads)) {
    if (servers.length >= MAX_GUIDE_SERVERS) break;
    const providerSessionId = providerThread.providerSessionId;
    if (providerSessionId === null) continue;
    const queryKey = `${providerSessionId}\u0000${providerThread.nativeThreadRef?.nativeId ?? providerThread.id}`;
    if (queriedThreads.has(queryKey)) continue;
    queriedThreads.add(queryKey);

    const runtimeOption = yield* providerSessions
      .get(providerSessionId)
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeedNone,
        ),
      );
    if (Option.isNone(runtimeOption)) continue;
    const runtime = runtimeOption.value;
    const listServers = runtime.mcpApps?.listServers;
    if (listServers === undefined) continue;

    const discovered = yield* listServers({ providerThread }).pipe(
      Effect.timeout(PROVIDER_DISCOVERY_TIMEOUT),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed<ReadonlyArray<ProviderAdapter.ProviderAdapterV2McpServer>>([]),
      ),
    );

    const instanceId = String(runtime.instanceId);
    for (const server of discovered) {
      if (servers.length >= MAX_GUIDE_SERVERS) break;
      const mapped = toGuideServer(instanceId, server, usedIds);
      if (mapped !== undefined) {
        servers.push(mapped);
      }
    }
  }

  servers.sort((left, right) => {
    const byName = left.name.localeCompare(right.name);
    return byName !== 0 ? byName : left.id.localeCompare(right.id);
  });
  return servers;
});
