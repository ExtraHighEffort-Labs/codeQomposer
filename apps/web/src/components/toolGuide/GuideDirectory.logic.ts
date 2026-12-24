import type { ToolGuideRule, ToolGuideServer, ToolGuideTool } from "@t3tools/contracts";

type GuideServerFilter = "all" | "connected" | "auth" | "unavailable";

interface GuideServerCounts {
  readonly all: number;
  readonly connected: number;
  readonly auth: number;
  readonly unavailable: number;
}

interface GuideAccessCounts {
  readonly read: number;
  readonly write: number;
  readonly unknown: number;
}

interface GuideTaskMatch {
  readonly server: ToolGuideServer;
  readonly tool: ToolGuideTool;
  readonly label: string;
}

interface GuideTaskResult {
  readonly items: readonly GuideTaskMatch[];
  readonly total: number;
}

interface GuidePendingChange {
  readonly tool: string;
  readonly title: string;
  readonly from: ToolGuideRule;
  readonly to: ToolGuideRule;
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function countServersByStatus(servers: readonly ToolGuideServer[]): GuideServerCounts {
  let connected = 0;
  let auth = 0;
  let unavailable = 0;
  for (const server of servers) {
    if (server.status === "connected") connected += 1;
    else if (server.status === "auth") auth += 1;
    else unavailable += 1;
  }
  return {
    all: servers.length,
    connected,
    auth,
    unavailable,
  };
}

function countToolsTotal(servers: readonly ToolGuideServer[]): number {
  let total = 0;
  for (const server of servers) {
    total += server.tools.length;
  }
  return total;
}

export function countToolAccess(tools: readonly ToolGuideTool[]): GuideAccessCounts {
  let read = 0;
  let write = 0;
  let unknown = 0;
  for (const tool of tools) {
    if (tool.access === "read") read += 1;
    else if (tool.access === "write") write += 1;
    else unknown += 1;
  }
  return { read, write, unknown };
}

export function humanizeToolName(name: string): string {
  const cleaned = name
    .trim()
    .replaceAll(/[._:/-]+/g, " ")
    .replaceAll(/\s+/g, " ");
  if (!cleaned) return name;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function toolDisplayLabel(tool: ToolGuideTool): string {
  const title = tool.title.trim();
  return title.length > 0 ? title : humanizeToolName(tool.name);
}

function matchesTool(tool: ToolGuideTool, normalizedQuery: string, serverName?: string): boolean {
  if (!normalizedQuery) return true;
  if (tool.name.toLowerCase().includes(normalizedQuery)) return true;
  if (tool.title.toLowerCase().includes(normalizedQuery)) return true;
  if (tool.description.toLowerCase().includes(normalizedQuery)) return true;
  if (tool.access.toLowerCase().includes(normalizedQuery)) return true;
  if (serverName && serverName.toLowerCase().includes(normalizedQuery)) return true;
  return false;
}

function matchesServer(server: ToolGuideServer, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  if (server.name.toLowerCase().includes(normalizedQuery)) return true;
  if (server.id.toLowerCase().includes(normalizedQuery)) return true;
  if (server.account && server.account.toLowerCase().includes(normalizedQuery)) return true;
  if (!server.managed && "provider controlled".includes(normalizedQuery)) return true;
  return server.tools.some((tool) => matchesTool(tool, normalizedQuery));
}

export function filterServers(
  servers: readonly ToolGuideServer[],
  filter: GuideServerFilter,
  query: string,
): readonly ToolGuideServer[] {
  const normalized = normalizeQuery(query);
  return servers.filter((server) => {
    if (filter !== "all" && server.status !== filter) return false;
    return matchesServer(server, normalized);
  });
}

export function filterTools(
  tools: readonly ToolGuideTool[],
  query: string,
): readonly ToolGuideTool[] {
  const normalized = normalizeQuery(query);
  if (!normalized) return tools;
  return tools.filter((tool) => matchesTool(tool, normalized));
}

function toolMatchRank(tool: ToolGuideTool, normalizedQuery: string): number {
  const name = tool.name.toLowerCase();
  const title = tool.title.toLowerCase();
  if (name === normalizedQuery || title === normalizedQuery) return 0;
  if (name.startsWith(normalizedQuery) || title.startsWith(normalizedQuery)) return 1;
  if (name.includes(normalizedQuery) || title.includes(normalizedQuery)) return 2;
  return 3;
}

export function buildTaskEntries(
  servers: readonly ToolGuideServer[],
  query: string,
  defaultLimit = 4,
  searchLimit = 20,
): GuideTaskResult {
  const normalized = normalizeQuery(query);
  if (!normalized) {
    const ordered = [
      ...servers.filter((server) => server.status === "connected" && server.tools.length > 0),
      ...servers.filter((server) => server.status !== "connected" && server.tools.length > 0),
    ];
    const total = countToolsTotal(ordered);
    const items: GuideTaskMatch[] = [];
    const maxLen = ordered.reduce((acc, server) => Math.max(acc, server.tools.length), 0);
    for (let toolIndex = 0; toolIndex < maxLen && items.length < defaultLimit; toolIndex += 1) {
      for (const server of ordered) {
        if (items.length >= defaultLimit) break;
        const tool = server.tools[toolIndex];
        if (!tool) continue;
        items.push({ server, tool, label: toolDisplayLabel(tool) });
      }
    }
    return { items, total };
  }

  const ranked: Array<{ match: GuideTaskMatch; rank: number; order: number }> = [];
  let order = 0;
  for (const server of servers) {
    for (const tool of server.tools) {
      if (!matchesTool(tool, normalized, server.name)) continue;
      ranked.push({
        match: { server, tool, label: toolDisplayLabel(tool) },
        rank: toolMatchRank(tool, normalized),
        order,
      });
      order += 1;
    }
  }
  ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return {
    items: ranked.slice(0, searchLimit).map((entry) => entry.match),
    total: ranked.length,
  };
}

export function computePendingChanges(
  server: ToolGuideServer | null,
  changes: ReadonlyMap<string, ToolGuideRule>,
): readonly GuidePendingChange[] {
  if (!server || !server.managed || changes.size === 0) return [];
  const pending: GuidePendingChange[] = [];
  for (const tool of server.tools) {
    const next = changes.get(tool.name);
    if (next === undefined || next === tool.rule) continue;
    pending.push({
      tool: tool.name,
      title: toolDisplayLabel(tool),
      from: tool.rule,
      to: next,
    });
  }
  return pending;
}

export function romanNumeral(index: number): string {
  const n = index + 1;
  if (n < 1 || n >= 100) return String(n);
  const tens = ["", "x", "xx", "xxx", "xl", "l", "lx", "lxx", "lxxx", "xc"];
  const ones = ["", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix"];
  return `${tens[Math.floor(n / 10)] ?? ""}${ones[n % 10] ?? ""}`;
}

export function accountInitials(account: string): string {
  const trimmed = account.trim();
  if (!trimmed) return "";
  const parts = trimmed
    .split(/[\s._@/-]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length >= 2) {
    const first = parts[0]?.[0] ?? "";
    const second = parts[1]?.[0] ?? "";
    return `${first}${second}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function formatClockTime(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return trimmed;
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatDurationMs(durationMs: number): string {
  return `${Math.round(Math.max(0, durationMs))} ms`;
}
