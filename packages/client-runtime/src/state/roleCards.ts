import {
  type EnvironmentId,
  type ProjectRole,
  ROLE_MCP_SERVER_LIMIT,
  type RoleBinding,
  type RoleCardDraft,
  RoleSlug,
  type RoleTeam,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { resolveThreadListStatus, type ThreadListStatusInput } from "./threadStatus.ts";

const SLUG_LIMIT = 48;
const isRoleSlug = Schema.is(RoleSlug);

/** A free file name for a role called `name`. It can't change once the role is saved. */
export function roleSlug(name: string, taken: ReadonlyArray<string>, submitted?: string): string {
  // The subscription can announce our own role before the save response arrives.
  if (submitted) return submitted;
  const plain = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SLUG_LIMIT)
    .replace(/^-+|-+$/g, "");
  // Some names, such as "con", can't be files on Windows.
  const base = isRoleSlug(plain) ? plain : isRoleSlug(`role-${plain}`) ? `role-${plain}` : "role";
  for (let number = 1; ; number += 1) {
    const suffix = number === 1 ? "" : `-${number}`;
    const slug = base.slice(0, SLUG_LIMIT - suffix.length).replace(/-+$/, "") + suffix;
    if (!taken.includes(slug)) return slug;
  }
}

/** Up to two initials, or the start of a single-word name. */
export function roleInitials(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters =
    words.length > 1
      ? words.slice(0, 2).map((word) => [...word][0] ?? "")
      : [...(words[0] ?? "")].slice(0, 2);
  return letters.join("").toUpperCase().slice(0, 6);
}

export const BLANK_ROLE: RoleCardDraft = {
  slug: "",
  name: "",
  shortLabel: "",
  modelSelection: null,
  permissionMode: "approval-required",
  workspaceMode: "code",
  sessionCadence: "continuous",
  autoRefreshMemory: true,
  instructions: "",
};

/** The editable part of a role. */
export function roleDraft(role: RoleCardDraft): RoleCardDraft {
  return {
    slug: role.slug,
    name: role.name,
    shortLabel: role.shortLabel,
    modelSelection: role.modelSelection,
    permissionMode: role.permissionMode,
    workspaceMode: role.workspaceMode,
    sessionCadence: role.sessionCadence,
    autoRefreshMemory: role.autoRefreshMemory,
    ...(role.allowedMcpServers
      ? { allowedMcpServers: [...new Set(role.allowedMcpServers)].sort() }
      : {}),
    instructions: role.instructions,
  };
}

/** Undefined tool servers follow the project, so a patch can clear them. */
export type RolePatch = Partial<Omit<RoleCardDraft, "allowedMcpServers">> & {
  readonly allowedMcpServers?: RoleCardDraft["allowedMcpServers"] | undefined;
};

export function patchRole(role: RoleCardDraft, patch: RolePatch): RoleCardDraft {
  const { allowedMcpServers, ...rest } = { ...role, ...patch };
  return roleDraft({ ...rest, ...(allowedMcpServers ? { allowedMcpServers } : {}) });
}

export function sameRoleDraft(left: RoleCardDraft, right: RoleCardDraft): boolean {
  return JSON.stringify(roleDraft(left)) === JSON.stringify(roleDraft(right));
}

export function roleDraftProblems(draft: RoleCardDraft) {
  return {
    name: !draft.name.trim(),
    shortLabel: !draft.shortLabel.trim(),
    instructions: !draft.instructions.trim(),
    allowedMcpServers: new Set(draft.allowedMcpServers).size > ROLE_MCP_SERVER_LIMIT,
  };
}

export function roleThreadIndex(
  teams: ReadonlyArray<{ environmentId: EnvironmentId; team: RoleTeam }>,
) {
  const byThread = new Map<string, ProjectRole>();
  for (const { environmentId, team } of teams) {
    const roles = new Map(team.roles.map((role) => [role.id, role]));
    for (const { threadId, roleId } of team.bindings) {
      const role = roles.get(roleId);
      if (role?.projectId === team.projectId) {
        byThread.set(scopedThreadKey(scopeThreadRef(environmentId, threadId)), role);
      }
    }
  }
  return (thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId" | "id">) => {
    const role = byThread.get(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)));
    return role?.projectId === thread.projectId ? role : undefined;
  };
}

export function isContinuousRoleChat(role: ProjectRole | undefined, threadId: ThreadId) {
  return (
    role?.sessionCadence === "continuous" && !role.archived && role.primaryThreadId === threadId
  );
}

export interface RoleActivity {
  readonly status: "needs-you" | "working" | "idle";
  /** Unread work first, then the main chat or the newest live task. */
  readonly threadId: ThreadId | null;
  readonly resumeOnHost: boolean;
}

/** What a role's chats are doing. `shells` are the ones on the role's own environment. */
export function roleActivity(
  role: Pick<ProjectRole, "id" | "projectId" | "primaryThreadId">,
  bindings: ReadonlyArray<RoleBinding>,
  shells: ReadonlyArray<
    ThreadListStatusInput &
      Pick<EnvironmentThreadShell, "id" | "projectId" | "archivedAt" | "deletedAt" | "updatedAt">
  >,
  currentThreadId?: ThreadId,
): RoleActivity {
  const bound = new Map<ThreadId, RoleBinding>();
  for (const binding of bindings) {
    if (binding.roleId === role.id) bound.set(binding.threadId, binding);
  }
  let status: RoleActivity["status"] = "idle";
  let newest: (typeof shells)[number] | null = null;
  let unread: (typeof shells)[number] | null = null;
  let primary: ThreadId | null = null;
  let missingPrimary = role.primaryThreadId !== null && bound.has(role.primaryThreadId);
  for (const shell of shells) {
    if (shell.id === role.primaryThreadId) missingPrimary = false;
    const binding = bound.get(shell.id);
    if (
      !binding ||
      shell.projectId !== role.projectId ||
      shell.archivedAt !== null ||
      shell.deletedAt !== null
    ) {
      continue;
    }
    if (shell.id === role.primaryThreadId) primary = shell.id;
    if (
      binding.unread &&
      (!unread ||
        unread.id === currentThreadId ||
        (shell.id !== currentThreadId && shell.updatedAt > unread.updatedAt))
    ) {
      unread = shell;
    }
    if (!newest || shell.updatedAt > newest.updatedAt) newest = shell;
    const current = resolveThreadListStatus(shell);
    if (["approval", "input", "action", "request"].includes(current)) status = "needs-you";
    else if (status === "idle" && ["preparing", "working"].includes(current)) status = "working";
  }
  // An older settled primary or delivery can be outside the shell page. Let the host locate it.
  if (!unread && (missingPrimary || [...bound.values()].some((binding) => binding.unread))) {
    return { status, threadId: null, resumeOnHost: true };
  }
  return { status, threadId: unread?.id ?? primary ?? newest?.id ?? null, resumeOnHost: false };
}

export function splitRoles(team: RoleTeam | null) {
  const roles = team?.roles ?? [];
  return {
    active: roles.filter((role) => !role.archived),
    archived: roles.filter((role) => role.archived),
  };
}

export interface RoleTemplate {
  readonly id: "lead-dev" | "product-qa" | "ui-designer" | "reviewer";
  readonly label: string;
  /** Saved as the role's instructions, so it stays in English. */
  readonly draft: Pick<
    RoleCardDraft,
    | "name"
    | "shortLabel"
    | "permissionMode"
    | "workspaceMode"
    | "sessionCadence"
    | "autoRefreshMemory"
    | "instructions"
  >;
}

/** Optional starting points. Nothing is created until the user saves one. */
export const ROLE_TEMPLATES: ReadonlyArray<RoleTemplate> = [
  {
    id: "lead-dev",
    label: msg("Lead Dev"),
    draft: {
      name: "Lead Dev",
      shortLabel: "LD",
      permissionMode: "auto",
      workspaceMode: "swarm",
      sessionCadence: "continuous",
      autoRefreshMemory: true,
      instructions: `You are the lead developer on this project.

- Read the project notes that apply before changing code.
- Keep changes small and follow the patterns already in the codebase.
- Run the checks that cover your change and report their real results.
- Say what you decided and why, so the next role can pick it up.`,
    },
  },
  {
    id: "product-qa",
    label: msg("Product & QA"),
    draft: {
      name: "Product & QA",
      shortLabel: "PQ",
      permissionMode: "approval-required",
      workspaceMode: "code",
      sessionCadence: "continuous",
      autoRefreshMemory: true,
      instructions: `You look after product quality on this project.

- Turn requests into clear outcomes and acceptance criteria.
- Test the way a user would, including empty, error and slow states.
- Report bugs with steps to reproduce, what you expected and what happened.
- Leave fixes to the developer unless you are asked to make them.`,
    },
  },
  {
    id: "ui-designer",
    label: msg("UI Designer"),
    draft: {
      name: "UI Designer",
      shortLabel: "UI",
      permissionMode: "approval-required",
      workspaceMode: "design",
      sessionCadence: "continuous",
      autoRefreshMemory: true,
      instructions: `You design the interface of this project.

- Start from the components, spacing and colors it already uses.
- Cover hover, focus, empty, loading and error states.
- Check contrast, keyboard use and small screens.
- Explain each choice in a sentence the developer can act on.`,
    },
  },
  {
    id: "reviewer",
    label: msg("Reviewer"),
    draft: {
      name: "Reviewer",
      shortLabel: "RV",
      permissionMode: "read-only",
      workspaceMode: "code",
      sessionCadence: "fresh-per-task",
      autoRefreshMemory: true,
      instructions: `You review finished work independently.

- Read the change and the code around it before judging it.
- Look for bugs, missing cases, security problems and broken conventions.
- Give each finding a file, a line and a concrete way it fails.
- Don't edit files. Say plainly when the work is good to go.`,
    },
  },
];
