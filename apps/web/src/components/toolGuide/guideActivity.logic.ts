import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ToolGuideEvent,
} from "@t3tools/contracts";
import { commandIndicatesFailure, omitToolOutputImageData } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";

import { formatBytes } from "../../lib/formatBytes";
import type { GuideActivity } from "./guide";

export type GuideActivityFilter = "all" | "tool" | "setting" | "message";

export interface GuideActivityCounts {
  readonly all: number;
  readonly tool: number;
  readonly setting: number;
  readonly message: number;
}

export interface GuideActivityEntryPair {
  readonly key: string;
  readonly value: string;
}

const MAX_PREVIEW_CHARS = 4_000;
const MAX_COMMAND_CHARS = 1_000;
const MAX_DETAIL_CHARS = 400;
const MAX_WALK_DEPTH = 6;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 50;
const MAX_REQUEST_ENTRIES = 24;
const REDACTED = "[redacted]";

const EXACT_SENSITIVE_KEYS = new Set([
  "token",
  "key",
  "password",
  "passwd",
  "pwd",
  "secret",
  "auth",
  "authorization",
  "proxy_authorization",
  "cookie",
  "set_cookie",
  "credential",
  "credentials",
  "bearer",
  "dpop",
  "expo_session",
  "ws_ticket",
  "pairing_code",
  "pairing_token",
  "client_secret",
  "api_key",
  "apikey",
  "access_token",
  "refresh_token",
  "id_token",
  "auth_token",
  "session_token",
  "private_key",
  "signing_key",
  "webhook_secret",
  "access_key",
  "secret_key",
  "auth_key",
  "ssh_key",
  "encryption_key",
  "master_key",
  "session_key",
  "dsn",
  "connection_string",
  "x_api_key",
  "x_auth_token",
  "x_access_token",
]);

const SENSITIVE_KEY_SUFFIX_PATTERN =
  /_(?:api_key|apikey|access_token|refresh_token|id_token|auth_token|session_token|client_secret|private_key|signing_key|webhook_secret|password|passwd|secret|credential|credentials|token|ws_ticket|pairing_code|pairing_token|access_key|secret_key|ssh_key|connection_string|dsn|auth_key|encryption_key|master_key|session_key)$/;

const SENSITIVE_QUERY_KEYS = new Set([
  ...EXACT_SENSITIVE_KEYS,
  "sig",
  "signature",
  "code",
  "code_verifier",
  "session",
  "session_id",
  "state",
]);

const PEM_PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/giu;

const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/giu;

const HEADER_SECRET_PATTERN =
  /((?:^|[\r\n])\s*(?:proxy-authorization|authorization|set-cookie|cookie|x-api-key|x-auth-token|x-access-token|api-key|expo-session)\s*:\s*)([^\r\n]+)/giu;

const KNOWN_TOKEN_PATTERNS = [
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9_-]{12,}\b/gu,
  /\bsk-[A-Za-z0-9_-]{12,}\b/gu,
  /\bwhsec_[A-Za-z0-9_-]{12,}\b/gu,
  /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/gu,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/gu,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gu,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
  /\bAIza[0-9A-Za-z_-]{30,}\b/gu,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu,
  /\b(?:npm|hf)_[A-Za-z0-9]{16,}\b/gu,
  /\bpypi-[A-Za-z0-9_-]{16,}\b/gu,
];

const JSON_SECRET_PATTERN = /(["'])([\w.-]{1,64})(\1\s*:\s*["'])([^"']*)(["'])/gu;

const KV_SECRET_PATTERN =
  /((?<![\w-])([A-Za-z_][\w.-]{0,63})\s*([:=])\s*)(?:"([^"]*)"|'([^']*)'|([^\s,;]+))/gu;

const CLI_FLAG_SECRET_PATTERN =
  /(--(?:password|passwd|token|access-token|refresh-token|api-key|apikey|secret|client-secret|auth|authorization|cookie)\s+)(?:"[^"]*"|'[^']*'|[^\s]+)/giu;

const CURL_USER_FLAG_PATTERN = /((?:^|\s)-u\s+)(?:"[^"]*"|'[^']*'|[^\s:]+:[^\s]+)/gu;

const textEncoder = new TextEncoder();

function normalizeKey(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[-\s.]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

export function isSensitiveKey(rawKey: string): boolean {
  const normalized = normalizeKey(rawKey);
  if (!normalized) return false;
  if (EXACT_SENSITIVE_KEYS.has(normalized)) return true;
  return SENSITIVE_KEY_SUFFIX_PATTERN.test(normalized);
}

function stripControlChars(value: string): string {
  let result = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code <= 0x08 ||
      (code >= 0x0b && code <= 0x0c) ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      result += " ";
    } else {
      result += ch;
    }
  }
  return result;
}

function redactUrl(match: string): string {
  const trailing = /[),.;!?]+$/u.exec(match)?.[0] ?? "";
  const candidate = trailing.length === 0 ? match : match.slice(0, -trailing.length);
  try {
    const url = new URL(candidate);
    if (url.username || url.password) {
      url.username = "";
      url.password = "";
    }
    const keys = [...new Set(url.searchParams.keys())];
    for (const key of keys) {
      if (SENSITIVE_QUERY_KEYS.has(normalizeKey(key)) || isSensitiveKey(key)) {
        url.searchParams.set(key, REDACTED);
      }
    }
    if (url.hash.includes("=")) {
      const fragment = url.hash.slice(1);
      if (
        fragment
          .split("&")
          .some(
            (part) =>
              isSensitiveKey(part.split("=")[0] ?? "") ||
              SENSITIVE_QUERY_KEYS.has(normalizeKey(part.split("=")[0] ?? "")),
          )
      ) {
        url.hash = "";
      }
    }
    return `${url.toString().replaceAll("%5Bredacted%5D", REDACTED)}${trailing}`;
  } catch {
    return `${candidate.replace(/\/\/[^/@\s]+@/u, `//${REDACTED}@`)}${trailing}`;
  }
}

export function redactSecrets(input: string): string {
  let out = stripControlChars(input);
  out = out.replace(PEM_PRIVATE_KEY_PATTERN, "[redacted private key]");
  out = out.replace(HEADER_SECRET_PATTERN, `$1${REDACTED}`);
  out = out.replace(URL_PATTERN, redactUrl);
  out = out.replace(AUTH_SCHEME_PATTERN, `$1 ${REDACTED}`);
  out = out.replace(CLI_FLAG_SECRET_PATTERN, `$1${REDACTED}`);
  out = out.replace(CURL_USER_FLAG_PATTERN, `$1${REDACTED}`);
  out = out.replace(
    JSON_SECRET_PATTERN,
    (full, q: string, key: string, mid: string, _val: string, endQ: string) =>
      isSensitiveKey(key) ? `${q}${key}${mid}${REDACTED}${endQ}` : full,
  );
  out = out.replace(KV_SECRET_PATTERN, (full, prefix: string, key: string) =>
    isSensitiveKey(key) ? `${prefix}${REDACTED}` : full,
  );
  for (const pattern of KNOWN_TOKEN_PATTERNS) {
    out = out.replace(pattern, REDACTED);
  }
  return out;
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  let end = Math.max(0, maxLength - 1);
  const lastUnit = text.charCodeAt(end - 1);
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) {
    end -= 1;
  }
  return `${text.slice(0, end)}…`;
}

function sanitizeValue(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactSecrets(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return redactSecrets(String(value));
  if (seen.has(value)) return "[circular]";
  if (depth >= MAX_WALK_DEPTH) return "[truncated]";

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const slice = value
        .slice(0, MAX_ARRAY_ITEMS)
        .map((entry) => sanitizeValue(entry, depth + 1, seen));
      if (value.length > MAX_ARRAY_ITEMS) {
        slice.push(`[+${value.length - MAX_ARRAY_ITEMS} more]`);
      }
      return slice;
    }

    const record = value as Record<string, unknown>;
    const entries = Object.entries(record);
    const result: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, MAX_OBJECT_KEYS)) {
      result[key] = isSensitiveKey(key) ? REDACTED : sanitizeValue(entry, depth + 1, seen);
    }
    if (entries.length > MAX_OBJECT_KEYS) {
      result._truncatedKeys = entries.length - MAX_OBJECT_KEYS;
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

function safeJsonPreview(value: unknown, maxLength = MAX_PREVIEW_CHARS): string | null {
  if (value === undefined || value === null) return null;
  const withoutImages = omitToolOutputImageData(value);
  if (typeof withoutImages === "string") {
    const trimmed = withoutImages.trim();
    if (!trimmed) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object") {
        return truncateText(JSON.stringify(sanitizeValue(parsed), null, 2), maxLength);
      }
    } catch {
      // Plain text string payload.
    }
    return truncateText(redactSecrets(trimmed), maxLength);
  }
  try {
    const serialized = JSON.stringify(sanitizeValue(withoutImages), null, 2);
    if (!serialized) return null;
    return truncateText(serialized, maxLength);
  } catch {
    return null;
  }
}

function safeCommandPreview(input: string, maxLength = MAX_COMMAND_CHARS): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  return truncateText(redactSecrets(trimmed), maxLength);
}

function safeDetail(value: string | null | undefined, maxLength = MAX_DETAIL_CHARS): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return truncateText(redactSecrets(trimmed), maxLength);
}

function parseToolIdentity(
  toolName: string | null | undefined,
  toolSourceName?: string | null,
): { readonly server: string | null; readonly tool: string | null } {
  const source = toolSourceName?.trim() || null;
  const raw = toolName?.trim() || null;
  if (!raw) return { server: source, tool: null };

  const claudeMatch = /^mcp__([^_](?:.*[^_])?)__(.+)$/u.exec(raw);
  if (claudeMatch) {
    const parsedServer = claudeMatch[1]?.trim() || null;
    const parsedTool = claudeMatch[2]?.trim() || null;
    return { server: source ?? parsedServer, tool: parsedTool };
  }

  if (!raw.includes("/") && !raw.includes("\\") && !raw.includes(" ")) {
    const dotIndex = raw.indexOf(".");
    if (dotIndex > 0 && dotIndex < raw.length - 1) {
      return {
        server: source ?? raw.slice(0, dotIndex),
        tool: raw.slice(dotIndex + 1),
      };
    }
  }

  return { server: source, tool: raw };
}

function actualDurationMs(
  startedAt: DateTime.Utc | null | undefined,
  completedAt: DateTime.Utc | null | undefined,
): number | null {
  if (startedAt == null || completedAt == null) return null;
  const delta = DateTime.toEpochMillis(completedAt) - DateTime.toEpochMillis(startedAt);
  return Number.isFinite(delta) && delta >= 0 ? delta : null;
}

function mapItemStatus(status: OrchestrationV2TurnItem["status"]): GuideActivity["status"] {
  switch (status) {
    case "completed":
      return "succeeded";
    case "failed":
    case "cancelled":
    case "interrupted":
      return "failed";
    case "pending":
    case "running":
    case "waiting":
      return "working";
    case "idle":
      return "info";
  }
}

function formatApprovalDecision(req: OrchestrationV2RuntimeRequest): string {
  switch (req.decision) {
    case "accept":
      return mSource(msg("Approved"));
    case "acceptForSession":
      return mSource(msg("Approved for session"));
    case "acceptAlways":
      return mSource(msg("Approved always"));
    case "decline":
      return mSource(msg("Declined"));
    case "cancel":
      return mSource(msg("Cancelled"));
    case undefined:
      break;
  }
  switch (req.status) {
    case "pending":
      return mSource(msg("Waiting for approval"));
    case "expired":
      return mSource(msg("Approval expired"));
    case "cancelled":
      return mSource(msg("Cancelled"));
    case "resolved":
      return mSource(msg("Resolved"));
  }
}

function eventStatusForTest(detail: string): GuideActivity["status"] {
  const lowered = detail.toLowerCase();
  if (
    /(?<!\b(?:0|no)\s)\b(?:failed|failure|error|unavailable|timed out|timeout|unreachable|unauthorized|denied)\b/.test(
      lowered,
    )
  ) {
    return "failed";
  }
  if (/(?<!\b(?:not|never)\s)\b(?:passed|succeeded|connected)\b/.test(lowered)) {
    return "succeeded";
  }
  return "info";
}

function eventPermissionLabel(kind: ToolGuideEvent["kind"]): string | null {
  switch (kind) {
    case "allow":
      return mSource(msg("Allowed"));
    case "ask":
      return mSource(msg("Asked first"));
    case "off":
      return mSource(msg("Off"));
    case "deny":
      return mSource(msg("Denied"));
    case "rule":
      return mSource(msg("Rule updated"));
    case "test":
      return null;
  }
}

function mapGuideEvent(event: ToolGuideEvent): GuideActivity {
  const parsed = parseToolIdentity(event.tool || null);
  const detail = safeDetail(event.detail);
  const isTest = event.kind === "test";
  const server = isTest ? (parsed.server ?? (event.tool.trim() || null)) : parsed.server;
  const tool = isTest
    ? parsed.server
      ? parsed.tool
      : null
    : (parsed.tool ?? (event.tool.trim() || null));
  const label = tool ?? server ?? "Tool";

  let status: GuideActivity["status"] = "info";
  let title = `${label} rule updated`;
  switch (event.kind) {
    case "rule":
      status = "info";
      title = `${label} rule updated`;
      break;
    case "test":
      status = eventStatusForTest(detail);
      title =
        status === "succeeded"
          ? `${label} test passed`
          : status === "failed"
            ? `${label} test failed`
            : `${label} connection test`;
      break;
    case "allow":
      status = "succeeded";
      title = `${label} allowed`;
      break;
    case "ask":
      status = "info";
      title = `${label} asked for approval`;
      break;
    case "off":
      status = "info";
      title = `${label} blocked (off)`;
      break;
    case "deny":
      status = "failed";
      title = `${label} denied`;
      break;
  }

  return {
    id: `event:${event.id}`,
    kind: "setting",
    at: event.at,
    title,
    detail,
    status,
    server,
    tool,
    durationMs: null,
    request: null,
    result: null,
    permission: detail && event.kind === "rule" ? detail : eventPermissionLabel(event.kind),
    runId: null,
  };
}

function matchesEventTool(
  eventTool: string,
  rawToolName: string | null,
  identity: { readonly server: string | null; readonly tool: string | null },
): boolean {
  const normalizedEvent = eventTool.trim().toLowerCase();
  if (!normalizedEvent) return false;
  if (rawToolName && normalizedEvent === rawToolName.trim().toLowerCase()) return true;
  if (identity.tool && normalizedEvent === identity.tool.toLowerCase()) return true;
  if (
    identity.server &&
    identity.tool &&
    normalizedEvent === `${identity.server}.${identity.tool}`.toLowerCase()
  ) {
    return true;
  }
  return false;
}

function findPriorToolPermission(
  events: readonly ToolGuideEvent[],
  rawToolName: string | null,
  identity: { readonly server: string | null; readonly tool: string | null },
  atIso: string,
): string | null {
  const targetMs = Date.parse(atIso);
  if (!Number.isFinite(targetMs)) return null;
  let bestMs = -Infinity;
  let best: ToolGuideEvent | null = null;
  for (const event of events) {
    if (
      event.kind !== "allow" &&
      event.kind !== "ask" &&
      event.kind !== "off" &&
      event.kind !== "deny"
    ) {
      continue;
    }
    if (!matchesEventTool(event.tool, rawToolName, identity)) continue;
    const eventMs = Date.parse(event.at);
    if (!Number.isFinite(eventMs) || eventMs > targetMs) continue;
    if (eventMs >= bestMs) {
      bestMs = eventMs;
      best = event;
    }
  }
  if (!best) return null;
  return safeDetail(best.detail) || eventPermissionLabel(best.kind);
}

function formatMessageText(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" | "assistant_message" }>,
  messagesById: ReadonlyMap<string, OrchestrationV2ConversationMessage>,
): string {
  const raw = item.textOmitted ? (messagesById.get(item.messageId)?.text ?? "") : item.text;
  return safeDetail(raw);
}

function mapTurnItem(
  item: OrchestrationV2TurnItem,
  messagesById: ReadonlyMap<string, OrchestrationV2ConversationMessage>,
  runtimeRequestsById: ReadonlyMap<string, OrchestrationV2RuntimeRequest>,
  uniqueTurnApprovals: ReadonlyMap<string, OrchestrationV2RuntimeRequest>,
  events: readonly ToolGuideEvent[],
): GuideActivity | null {
  const startedAt = item.startedAt;
  const completedAt = item.completedAt;
  const at = DateTime.formatIso(startedAt ?? completedAt ?? item.updatedAt);
  const durationMs = actualDurationMs(startedAt, completedAt);
  const runId = item.runId;

  switch (item.type) {
    case "user_message": {
      const text = formatMessageText(item, messagesById);
      const attachmentDetail =
        item.attachments.length === 1
          ? "1 attachment"
          : item.attachments.length > 1
            ? `${item.attachments.length} attachments`
            : "";
      return {
        id: `item:${item.id}`,
        kind: "message",
        at,
        title: mSource(msg("You")),
        detail: text || attachmentDetail,
        status: "info",
        server: null,
        tool: null,
        durationMs: null,
        request: null,
        result: null,
        permission: null,
        runId,
      };
    }
    case "assistant_message": {
      const text = formatMessageText(item, messagesById);
      if (!text) return null;
      return {
        id: `item:${item.id}`,
        kind: "message",
        at,
        title: mSource(msg("Assistant")),
        detail: text,
        status: item.streaming ? "working" : "info",
        server: null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission: null,
        runId,
      };
    }
    case "dynamic_tool": {
      const identity = parseToolIdentity(item.toolName, item.toolSource?.name);
      const title =
        safeDetail(item.title, 140) ||
        (identity.server && identity.tool
          ? `${identity.server} · ${identity.tool}`
          : identity.tool || "Tool call");
      const request = safeJsonPreview(item.input);
      const result = item.outputOmitted ? null : safeJsonPreview(item.output);
      const turnApproval = item.providerTurnId
        ? uniqueTurnApprovals.get(item.providerTurnId)
        : undefined;
      const permission =
        (turnApproval ? formatApprovalDecision(turnApproval) : null) ??
        findPriorToolPermission(events, item.toolName, identity, at);
      const detail = item.outputOmitted
        ? "Output withheld"
        : item.viewedImagePath
          ? safeDetail(item.viewedImagePath)
          : "";
      return {
        id: `item:${item.id}`,
        kind: "tool",
        at,
        title,
        detail,
        status: mapItemStatus(item.status),
        server: identity.server,
        tool: identity.tool,
        durationMs,
        request,
        result,
        permission,
        runId,
      };
    }
    case "command_execution": {
      const status =
        item.status === "completed" && commandIndicatesFailure(item)
          ? "failed"
          : mapItemStatus(item.status);
      const exitLabel = item.exitCode !== undefined ? `Exit code ${item.exitCode}` : null;
      return {
        id: `item:${item.id}`,
        kind: "tool",
        at,
        title: safeDetail(item.title, 140) || mSource(msg("Command")),
        detail: item.outputOmitted
          ? mSource(msg("Raw command output omitted"))
          : (exitLabel ?? mSource(msg("Raw command logs not shown"))),
        status,
        server: item.toolSource?.name ?? null,
        tool: "command_execution",
        durationMs,
        request: safeCommandPreview(item.input),
        result: exitLabel,
        permission: null,
        runId,
      };
    }
    case "file_change": {
      const count = item.changes?.length ?? 0;
      const stat =
        item.additions !== undefined || item.deletions !== undefined
          ? `+${item.additions ?? 0} -${item.deletions ?? 0}`
          : null;
      const request = safeJsonPreview(
        item.changes?.length
          ? item.changes.map((change) => ({
              operation: change.operation,
              path: change.path,
              ...(change.oldPath ? { oldPath: change.oldPath } : {}),
            }))
          : { fileName: item.fileName },
      );
      return {
        id: `item:${item.id}`,
        kind: "tool",
        at,
        title: safeDetail(item.title, 140) || safeDetail(item.fileName, 140),
        detail: count > 1 ? mSource(msg`${{ count }} files changed`) : safeDetail(item.fileName),
        status: mapItemStatus(item.status),
        server: item.toolSource?.name ?? null,
        tool: "file_change",
        durationMs,
        request,
        result: stat,
        permission: null,
        runId,
      };
    }
    case "file_search": {
      const count = item.results?.length;
      const result =
        item.results && item.results.length > 0
          ? safeJsonPreview(
              item.results.slice(0, 20).map((entry) => ({
                fileName: entry.fileName,
                ...(entry.line !== undefined ? { line: entry.line } : {}),
              })),
            )
          : null;
      return {
        id: `item:${item.id}`,
        kind: "tool",
        at,
        title: safeDetail(item.title, 140) || mSource(msg("File search")),
        detail:
          count !== undefined
            ? `${count} ${count === 1 ? "match" : "matches"}`
            : safeDetail(item.pattern),
        status: mapItemStatus(item.status),
        server: item.toolSource?.name ?? null,
        tool: "file_search",
        durationMs,
        request: item.pattern ? safeCommandPreview(item.pattern) : null,
        result,
        permission: null,
        runId,
      };
    }
    case "web_search": {
      const count = item.results?.length;
      const result =
        item.results && item.results.length > 0
          ? safeJsonPreview(
              item.results.slice(0, 20).map((entry) => ({
                ...(entry.title ? { title: entry.title } : {}),
                ...(entry.url ? { url: entry.url } : {}),
              })),
            )
          : null;
      return {
        id: `item:${item.id}`,
        kind: "tool",
        at,
        title: safeDetail(item.title, 140) || mSource(msg("Web search")),
        detail: count !== undefined ? `${count} ${count === 1 ? "result" : "results"}` : "",
        status: mapItemStatus(item.status),
        server: item.toolSource?.name ?? null,
        tool: "web_search",
        durationMs,
        request: item.patterns?.length ? safeJsonPreview(item.patterns) : null,
        result,
        permission: null,
        runId,
      };
    }
    case "approval_request": {
      const req = runtimeRequestsById.get(item.requestId);
      const decisionStatus: GuideActivity["status"] =
        req?.decision === "decline" ||
        req?.decision === "cancel" ||
        req?.status === "expired" ||
        req?.status === "cancelled"
          ? "failed"
          : req?.decision === "accept" ||
              req?.decision === "acceptForSession" ||
              req?.decision === "acceptAlways"
            ? "succeeded"
            : req?.status === "pending" || item.status === "pending" || item.status === "waiting"
              ? "working"
              : mapItemStatus(item.status);
      const effectiveStart = item.startedAt ?? req?.createdAt ?? null;
      const effectiveEnd = item.completedAt ?? req?.resolvedAt ?? null;
      const effectiveAt = DateTime.formatIso(effectiveStart ?? effectiveEnd ?? item.updatedAt);
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at: effectiveAt,
        title:
          safeDetail(item.title, 140) ||
          (item.appName
            ? mSource(msg`${{ appName: safeDetail(item.appName, 80) }} permission`)
            : mSource(msg("Permission request"))),
        detail: safeDetail(item.reason || item.prompt || item.requestKind),
        status: decisionStatus,
        server: item.appName ?? item.toolSource?.name ?? null,
        tool: item.requestKind,
        durationMs: actualDurationMs(effectiveStart, effectiveEnd),
        request: item.prompt ? safeCommandPreview(item.prompt) : null,
        result: req?.feedback ? safeCommandPreview(req.feedback) : null,
        permission: req ? formatApprovalDecision(req) : null,
        runId,
      };
    }
    case "secret_request": {
      const status: GuideActivity["status"] =
        item.secretStatus === "saved"
          ? "succeeded"
          : item.secretStatus === "pending"
            ? "working"
            : "info";
      const permission =
        item.secretStatus === "saved"
          ? "Saved in secret store"
          : item.secretStatus === "declined"
            ? "Declined"
            : item.secretStatus === "cancelled"
              ? "Cancelled"
              : "Waiting for user";
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at,
        title: safeDetail(item.label, 140) || mSource(msg("Secret request")),
        detail: mSource(msg`Secret request · ${{ status: item.secretStatus }}`),
        status,
        server: null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission,
        runId,
      };
    }
    case "link_request": {
      const status: GuideActivity["status"] =
        item.linkStatus === "linked"
          ? "succeeded"
          : item.linkStatus === "failed"
            ? "failed"
            : item.linkStatus === "pending"
              ? "working"
              : "info";
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at,
        title: safeDetail(item.linkedLabel || item.label, 140) || mSource(msg("Link environment")),
        detail: safeDetail(item.failure || item.reason),
        status,
        server: null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission: item.linkStatus,
        runId,
      };
    }
    case "handoff_request":
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at,
        title: mSource(msg("Move thread request")),
        detail: safeDetail(item.acceptedLabel ?? item.label),
        status:
          item.handoffStatus === "accepted"
            ? "succeeded"
            : item.handoffStatus === "pending"
              ? "working"
              : "info",
        server: null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission: item.handoffStatus,
        runId,
      };
    case "feedback_request":
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at,
        title: mSource(msg("Feedback request")),
        detail: "",
        status:
          item.feedbackStatus === "sent"
            ? "succeeded"
            : item.feedbackStatus === "pending"
              ? "working"
              : "info",
        server: null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission: item.feedbackStatus,
        runId,
      };
    case "error":
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at,
        title:
          safeDetail(item.title, 140) ||
          (item.failure.class === "usage_limit"
            ? mSource(msg("Usage limit reached"))
            : mSource(msg("Error"))),
        detail: safeDetail(item.failure.message),
        status: "failed",
        server: item.toolSource?.name ?? null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission: null,
        runId,
      };
    case "handoff":
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at,
        title: safeDetail(item.title, 140) || mSource(msg("Context handoff")),
        detail: item.summary ? safeDetail(item.summary) : item.strategy,
        status: mapItemStatus(item.status),
        server: null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission: null,
        runId,
      };
    case "thread_created":
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at,
        title: safeDetail(item.title, 140) || mSource(msg("Thread created")),
        detail: safeDetail(item.targetModel),
        status: mapItemStatus(item.status),
        server: null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission: null,
        runId,
      };
    case "fork":
      return {
        id: `item:${item.id}`,
        kind: "setting",
        at,
        title: safeDetail(item.title, 140) || mSource(msg("Forked thread")),
        detail: item.source.type,
        status: mapItemStatus(item.status),
        server: null,
        tool: null,
        durationMs,
        request: null,
        result: null,
        permission: null,
        runId,
      };
    case "subagent":
      return {
        id: `item:${item.id}`,
        kind: "tool",
        at,
        title: safeDetail(item.title, 140) || mSource(msg("Subagent")),
        detail: safeDetail(item.progress),
        status: mapItemStatus(item.status),
        server: item.driver,
        tool: "subagent",
        durationMs,
        request: item.promptOmitted ? null : safeCommandPreview(item.prompt),
        result: item.resultOmitted || !item.result ? null : safeCommandPreview(item.result),
        permission: null,
        runId,
      };
    case "user_input_request":
    case "reasoning":
    case "proposed_plan":
    case "todo_list":
    case "checkpoint":
    case "compaction":
    case "notification":
    case "run_interrupt_request":
    case "run_interrupt_result":
    case "system_notice":
      return null;
  }
}

function mapStandaloneRuntimeRequest(request: OrchestrationV2RuntimeRequest): GuideActivity | null {
  if (request.kind === "user_input") return null;
  const status: GuideActivity["status"] =
    request.decision === "decline" ||
    request.decision === "cancel" ||
    request.status === "expired" ||
    request.status === "cancelled"
      ? "failed"
      : request.decision === "accept" ||
          request.decision === "acceptForSession" ||
          request.decision === "acceptAlways"
        ? "succeeded"
        : request.status === "pending"
          ? "working"
          : "info";
  const decision = formatApprovalDecision(request);
  return {
    id: `req:${request.id}`,
    kind: "setting",
    at: DateTime.formatIso(request.createdAt),
    title: mSource(msg`Permission request · ${{ kind: request.kind }}`),
    detail: decision,
    status,
    server: null,
    tool: request.kind,
    durationMs: actualDurationMs(request.createdAt, request.resolvedAt),
    request: null,
    result: request.feedback ? safeCommandPreview(request.feedback) : null,
    permission: decision,
    runId: null,
  };
}

interface SortableActivity {
  readonly entry: GuideActivity;
  readonly ms: number;
  readonly order: number;
}

export function guideActivity(
  thread: OrchestrationV2ThreadProjection | null,
  events: readonly ToolGuideEvent[],
): readonly GuideActivity[] {
  const rows: SortableActivity[] = [];

  const push = (entry: GuideActivity, order: number) => {
    const parsed = Date.parse(entry.at);
    rows.push({ entry, ms: Number.isFinite(parsed) ? parsed : -Infinity, order });
  };

  if (thread !== null) {
    const threadId = thread.thread.id;
    const rolledBack = new Set(
      thread.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
    );
    const omittedNodes = new Set(
      thread.nodes
        .filter((node) => node.runId !== null && rolledBack.has(node.runId))
        .map((node) => node.id),
    );
    const requests = thread.runtimeRequests.filter((request) => !omittedNodes.has(request.nodeId));
    const messagesById = new Map<string, OrchestrationV2ConversationMessage>();
    for (const message of thread.messages) {
      messagesById.set(message.id, message);
    }

    const runtimeRequestsById = new Map<string, OrchestrationV2RuntimeRequest>();
    const approvalsByTurn = new Map<string, OrchestrationV2RuntimeRequest[]>();
    for (const request of requests) {
      runtimeRequestsById.set(request.id, request);
      if (
        request.providerTurnId !== null &&
        (request.kind === "dynamic_tool_call" ||
          request.kind === "mcp-elicitation" ||
          request.kind === "permission")
      ) {
        const list = approvalsByTurn.get(request.providerTurnId);
        if (list) list.push(request);
        else approvalsByTurn.set(request.providerTurnId, [request]);
      }
    }

    const ownTurnItems = thread.turnItems.filter(
      (item) => item.threadId === threadId && (item.runId === null || !rolledBack.has(item.runId)),
    );
    const dynamicToolCountByTurn = new Map<string, number>();
    for (const item of ownTurnItems) {
      if (item.type === "dynamic_tool" && item.providerTurnId !== null) {
        dynamicToolCountByTurn.set(
          item.providerTurnId,
          (dynamicToolCountByTurn.get(item.providerTurnId) ?? 0) + 1,
        );
      }
    }

    // Only attach a turn-level approval when there is a single matching tool call in that turn.
    const uniqueTurnApprovals = new Map<string, OrchestrationV2RuntimeRequest>();
    for (const [turnId, list] of approvalsByTurn) {
      if (list.length === 1 && dynamicToolCountByTurn.get(turnId) === 1) {
        uniqueTurnApprovals.set(turnId, list[0]!);
      }
    }

    const approvalIdsFromItems = new Set<string>();
    for (const item of ownTurnItems) {
      if (item.type === "approval_request") {
        approvalIdsFromItems.add(item.requestId);
      }
      const mapped = mapTurnItem(
        item,
        messagesById,
        runtimeRequestsById,
        uniqueTurnApprovals,
        events,
      );
      if (mapped !== null) {
        push(mapped, item.ordinal);
      }
    }

    requests.forEach((request, index) => {
      if (approvalIdsFromItems.has(request.id)) return;
      const mapped = mapStandaloneRuntimeRequest(request);
      if (mapped !== null) {
        push(mapped, index);
      }
    });
  }

  events.forEach((event, index) => {
    push(mapGuideEvent(event), index);
  });

  rows.sort((a, b) => {
    if (b.ms !== a.ms) return b.ms - a.ms;
    if (b.order !== a.order) return b.order - a.order;
    return a.entry.id.localeCompare(b.entry.id);
  });

  return rows.map((row) => row.entry);
}

export function filterGuideActivities(
  activities: readonly GuideActivity[],
  filter: GuideActivityFilter,
): readonly GuideActivity[] {
  if (filter === "all") return activities;
  return activities.filter((entry) => entry.kind === filter);
}

export function countGuideActivities(activities: readonly GuideActivity[]): GuideActivityCounts {
  let tool = 0;
  let setting = 0;
  let message = 0;
  for (const entry of activities) {
    if (entry.kind === "tool") tool += 1;
    else if (entry.kind === "setting") setting += 1;
    else if (entry.kind === "message") message += 1;
  }
  return { all: activities.length, tool, setting, message };
}

export function formatActivityClock(
  iso: string,
  includeSeconds = false,
  options?: { readonly locale?: string; readonly timeZone?: string },
): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  return new Intl.DateTimeFormat(options?.locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {}),
    ...(options?.timeZone ? { timeZone: options.timeZone } : {}),
  }).format(new Date(parsed));
}

export function formatActivityShortClock(
  iso: string,
  options?: { readonly locale?: string; readonly timeZone?: string },
): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  return new Intl.DateTimeFormat(options?.locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(options?.timeZone ? { timeZone: options.timeZone } : {}),
  })
    .formatToParts(new Date(parsed))
    .filter((part) => part.type !== "dayPeriod")
    .map((part) => part.value)
    .join("")
    .trim();
}

export function formatActivityDuration(durationMs: number | null): string | null {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return null;
  const rounded = Math.round(durationMs);
  if (rounded < 1_000) return `${rounded} ms`;
  return `${(durationMs / 1_000).toFixed(durationMs >= 10_000 ? 1 : 2).replace(/\.0+$/, "")} s`;
}

export function formatActivityBytes(value: string | null): string | null {
  if (value === null || value.length === 0) return null;
  return formatBytes(textEncoder.encode(value).byteLength);
}

export function parseRequestEntries(
  request: string | null,
): readonly GuideActivityEntryPair[] | null {
  if (!request) return null;
  const trimmed = request.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length === 0 || entries.length > MAX_REQUEST_ENTRIES) return null;
    return entries.map(([key, value]) => ({
      key,
      value:
        typeof value === "string"
          ? JSON.stringify(value)
          : value === null || typeof value === "number" || typeof value === "boolean"
            ? String(value)
            : JSON.stringify(value),
    }));
  } catch {
    return null;
  }
}

export function canCreateActivityHandoff(activity: GuideActivity | null): boolean {
  return (
    activity !== null &&
    activity.kind === "tool" &&
    activity.result !== null &&
    activity.result.trim().length > 0
  );
}

export function buildCopyRequestText(activity: GuideActivity | null): string | null {
  if (activity === null || activity.request === null) return null;
  const trimmed = activity.request.trim();
  return trimmed.length > 0 ? activity.request : null;
}
