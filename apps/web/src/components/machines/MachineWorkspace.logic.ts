import type { OrchestrationV2ProjectedTurnItem, ProjectEntry, ThreadId } from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { isHostPath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import type { ThreadRuntimeSummary } from "@t3tools/client-runtime/state/shell";
import type { Machine, MachineArtKind } from "./types";

export interface WorkingTreeFileStat {
  readonly path: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly uncounted?: boolean | undefined;
}

export interface LatestFileSummary {
  readonly path: string;
  readonly additions: number | null;
  readonly deletions: number | null;
}

export type AgentActivityState = "offline" | "approval" | "input" | "running" | "waiting" | "idle";

type CommandExecutionEntry = OrchestrationV2ProjectedTurnItem & {
  readonly item: Extract<
    OrchestrationV2ProjectedTurnItem["item"],
    { readonly type: "command_execution" }
  >;
};

export function machineArtTone(
  machine: Pick<Machine, "connected" | "environment">,
): "active" | "offline" | "ssh" {
  if (!machine.connected) return "offline";
  if (machine.environment.entry.target._tag === "SshConnectionTarget") {
    return "ssh";
  }
  return "active";
}

export function isLocalMachineTarget(
  machine: Pick<Machine, "environment">,
  isDesktopApp: boolean,
): boolean {
  const tag = machine.environment.entry.target._tag;
  return isDesktopApp && tag === "PrimaryConnectionTarget";
}

export function splitDisplayPath(path: string): {
  readonly dir: string;
  readonly name: string;
} {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return { dir: "", name: normalized };
  return {
    dir: normalized.slice(0, slash + 1),
    name: normalized.slice(slash + 1),
  };
}

export function normalizeWorkspaceFilePath(rawPath: string, workspaceRoot: string): string | null {
  const normalized = rawPath.replaceAll("\\", "/").trim();
  if (!normalized) return null;
  const relative = isHostPath(normalized)
    ? workspaceRelativeFilePath(normalized, workspaceRoot)
    : normalized.replace(/^\.\//, "");
  if (!relative || relative === "." || isHostPath(relative)) return null;
  if (relative.includes(":")) return null;
  const segments = relative.split("/");
  if (segments.some((segment) => segment === "..")) return null;
  return relative;
}

export function extractPortFromUrl(rawUrl: string): number | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.port) {
      const port = Number.parseInt(parsed.port, 10);
      return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
    }
    return parsed.protocol === "https:" ? 443 : 80;
  } catch {
    return null;
  }
}

export function extractPathFromUrl(rawUrl: string): string {
  if (!rawUrl) return "/";
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch {
    return "/";
  }
}

export function safePreviewDisplayHost(rawUrl: string, machineLabel: string): string {
  if (!rawUrl) return machineLabel;
  try {
    const parsed = new URL(rawUrl);
    return isLoopbackHost(parsed.hostname) ? machineLabel : parsed.hostname;
  } catch {
    return machineLabel;
  }
}

export function resolveSafeExternalUrl(input: {
  readonly resolvedUrl: string;
  readonly isLocalMachine: boolean;
}): string | null {
  try {
    const parsed = new URL(input.resolvedUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!input.isLocalMachine && isLoopbackHost(parsed.hostname)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function latestChangedFile(input: {
  readonly turnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly workingTreeFiles: ReadonlyArray<WorkingTreeFileStat> | undefined;
  readonly workspaceRoot: string;
}): LatestFileSummary | null {
  const statsByPath = new Map<string, WorkingTreeFileStat>();
  for (const file of input.workingTreeFiles ?? []) {
    const key = file.path.replaceAll("\\", "/");
    if (!file.uncounted) statsByPath.set(key, file);
  }

  for (let index = input.turnItems.length - 1; index >= 0; index -= 1) {
    const item = input.turnItems[index]?.item;
    if (!item || item.type !== "file_change" || item.toolNonExecutionKind) continue;
    const rawPath = item.changes?.[0]?.path ?? item.fileName;
    const path =
      normalizeWorkspaceFilePath(rawPath, input.workspaceRoot) ?? rawPath.replaceAll("\\", "/");
    const stat = statsByPath.get(path);
    return {
      path,
      additions: item.additions ?? stat?.insertions ?? null,
      deletions: item.deletions ?? stat?.deletions ?? null,
    };
  }

  const firstWorkingFile = input.workingTreeFiles?.[0];
  if (!firstWorkingFile) return null;
  return {
    path: firstWorkingFile.path.replaceAll("\\", "/"),
    additions: firstWorkingFile.uncounted ? null : firstWorkingFile.insertions,
    deletions: firstWorkingFile.uncounted ? null : firstWorkingFile.deletions,
  };
}

export function activeAgentStatus(input: {
  readonly connected: boolean;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly runtimeStatus: ThreadRuntimeSummary["status"] | undefined;
}): AgentActivityState {
  if (!input.connected) return "offline";
  if (input.hasPendingApprovals) return "approval";
  if (input.hasPendingUserInput) return "input";
  if (
    input.runtimeStatus === "running" ||
    input.runtimeStatus === "starting" ||
    input.runtimeStatus === "preparing" ||
    input.runtimeStatus === "queued"
  ) {
    return "running";
  }
  if (input.runtimeStatus === "waiting") return "waiting";
  return "idle";
}

export function recentCommandItems(
  turnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  threadId: ThreadId,
  limit = 14,
): ReadonlyArray<CommandExecutionEntry> {
  const result: CommandExecutionEntry[] = [];
  for (let index = turnItems.length - 1; index >= 0 && result.length < limit; index -= 1) {
    const entry = turnItems[index];
    if (!entry || entry.sourceThreadId !== threadId || entry.item.type !== "command_execution") {
      continue;
    }
    result.push({ ...entry, item: entry.item });
  }
  return result;
}

const AGENT_TIMELINE_TYPES = new Set<OrchestrationV2ProjectedTurnItem["item"]["type"]>([
  "user_message",
  "assistant_message",
  "file_change",
  "command_execution",
  "approval_request",
  "user_input_request",
  "proposed_plan",
]);

export function recentAgentItems(
  turnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  limit = 16,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const result: OrchestrationV2ProjectedTurnItem[] = [];
  for (let index = turnItems.length - 1; index >= 0 && result.length < limit; index -= 1) {
    const entry = turnItems[index];
    if (!entry || !AGENT_TIMELINE_TYPES.has(entry.item.type)) continue;
    if (entry.item.type === "assistant_message" && !entry.item.text.trim()) continue;
    result.push(entry);
  }
  return result.reverse();
}

export function filterFileEntries(
  entries: ReadonlyArray<ProjectEntry>,
  query: string,
): ReadonlyArray<ProjectEntry> {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return entries;
  return entries.filter((entry) => entry.path.toLowerCase().includes(trimmed));
}

export function machineKindIsDesktop(kind: MachineArtKind): boolean {
  return kind === "desktop" || kind === "studio";
}
