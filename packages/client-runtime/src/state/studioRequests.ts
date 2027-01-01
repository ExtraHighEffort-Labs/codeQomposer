import type {
  HeadroomEntry,
  ProjectRole,
  RoleTeam,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const WORKING = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export const isWorking = ({ runtime }: Pick<EnvironmentThreadShell, "runtime">) =>
  runtime !== null && WORKING.has(runtime.status);

export interface TeammateThread {
  readonly role: ProjectRole;
  readonly shell: EnvironmentThreadShell;
}

/** Every open chat an active role can wait in: its own chat first, then its room and earlier ones. */
export function teammateThreads(
  team: RoleTeam | null,
  shells: readonly EnvironmentThreadShell[],
): readonly TeammateThread[] {
  if (!team) return [];
  const roles = team.roles.filter((role) => !role.archived && role.projectId === team.projectId);
  const owners = new Map<ThreadId, string>();
  for (const { id, primaryThreadId } of roles) {
    if (primaryThreadId && !owners.has(primaryThreadId)) owners.set(primaryThreadId, id);
  }
  for (const { threadId, roleId } of team.bindings) {
    if (!owners.has(threadId)) owners.set(threadId, roleId);
  }
  for (const { threadId, archived } of team.bindings) if (archived) owners.delete(threadId);
  const byId = new Map(shells.map((shell) => [shell.id, shell]));
  return roles.flatMap((role) =>
    [...owners].flatMap(([threadId, roleId]) => {
      const shell = byId.get(threadId);
      return roleId === role.id &&
        shell?.projectId === team.projectId &&
        shell.archivedAt === null &&
        shell.deletedAt === null
        ? [{ role, shell }]
        : [];
    }),
  );
}

export interface TeammateAsk {
  readonly key: string;
  readonly role: ProjectRole;
  readonly thread: ScopedThreadRef;
  readonly shell: EnvironmentThreadShell;
  /** Set when an agent working for the role asks, rather than the role. */
  readonly child: string | null;
}

/** The chats that wait for the person, each once. `childrenOf` lists the agents asking under one. */
export function teammateAsks(
  threads: readonly TeammateThread[],
  childrenOf: ReadonlyMap<ThreadId, readonly EnvironmentThreadShell[]>,
): readonly TeammateAsk[] {
  const asks = new Map<string, TeammateAsk>();
  const add = (role: ProjectRole, shell: EnvironmentThreadShell, child: string | null) => {
    const thread = scopeThreadRef(shell.environmentId, shell.id);
    const key = scopedThreadKey(thread);
    if (!asks.has(key)) asks.set(key, { key, role, thread, shell, child });
  };
  for (const { role, shell } of threads) {
    if (shell.hasPendingApprovals || shell.hasPendingUserInput) add(role, shell, null);
  }
  for (const { role, shell } of threads) {
    for (const child of childrenOf.get(shell.id) ?? []) add(role, child, child.title);
  }
  return [...asks.values()];
}

/** Whether work in the chat, or under it, can be held back by the machine's limits. */
export function canWaitForResources(shell: EnvironmentThreadShell) {
  return (
    isWorking(shell) ||
    shell.remoteWorking === true ||
    (shell.runningSubagentCount ?? 0) > 0 ||
    shell.pendingBackgroundTasks.length > 0
  );
}

export interface TeammateWait {
  readonly role: ProjectRole;
  readonly entry: HeadroomEntry;
}

/** One line per wait, though a chat and the chat above it both report it. */
export function teammateWaits(
  threads: readonly TeammateThread[],
  entriesOf: ReadonlyMap<ThreadId, readonly HeadroomEntry[]>,
): readonly TeammateWait[] {
  const waits = new Map<string, TeammateWait>();
  for (const { role, shell } of threads) {
    for (const entry of entriesOf.get(shell.id) ?? []) {
      if (!waits.has(entry.id) || entry.threadId === shell.id) waits.set(entry.id, { role, entry });
    }
  }
  return [...waits.values()];
}
