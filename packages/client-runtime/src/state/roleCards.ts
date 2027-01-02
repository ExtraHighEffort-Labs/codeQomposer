import {
  type EnvironmentId,
  isRuntimeModeAbove,
  type KnowledgeNote,
  type KnowledgeState,
  type ManagedPolicySummary,
  type ProjectRole,
  ROLE_MCP_SERVER_LIMIT,
  ROLE_MEMORY_LIMIT,
  type RoleBinding,
  type RoleCardDraft,
  type RoleMemory,
  RoleSlug,
  type RoleTeam,
  RuntimeMode,
  type ServerProvider,
  type StudioPost,
  type ThreadId,
} from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { hasUnseenRunFailure } from "./threadSettled.ts";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  resolveThreadRequest,
  type ThreadListStatusInput,
  type ThreadUnseenCompletionInput,
} from "./threadStatus.ts";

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
function roleInitials(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters =
    words.length > 1
      ? words.slice(0, 2).map((word) => [...word][0] ?? "")
      : [...(words[0] ?? "")].slice(0, 2);
  return letters.join("").toUpperCase().slice(0, 6);
}

/** The pictures a role can wear. An id is saved with the role, so it can't be renamed. */
export const ROLE_AVATARS = [
  { id: "fox", label: msg("Fox") },
  { id: "rabbit", label: msg("Rabbit") },
  { id: "parrot", label: msg("Parrot") },
  { id: "owl", label: msg("Owl") },
  { id: "bear", label: msg("Bear") },
  { id: "cat", label: msg("Cat") },
  { id: "frog", label: msg("Frog") },
  { id: "whale", label: msg("Whale") },
  { id: "penguin", label: msg("Penguin") },
  { id: "hedgehog", label: msg("Hedgehog") },
  { id: "octopus", label: msg("Octopus") },
  { id: "turtle", label: msg("Turtle") },
] as const;
export type RoleAvatarId = (typeof ROLE_AVATARS)[number]["id"];
/** Saved when someone picks initials, so a preset's own picture doesn't come back. */
export const ROLE_INITIALS = "initials";

/** The picture to draw, or null for initials. Roles saved before avatars get their preset's. */
export function roleAvatar(role: Pick<RoleCardDraft, "slug" | "avatar">): RoleAvatarId | null {
  const id =
    role.avatar ?? ROLE_TEMPLATES.find((template) => template.id === role.slug)?.draft.avatar;
  return ROLE_AVATARS.find((avatar) => avatar.id === id)?.id ?? null;
}

export const BLANK_ROLE: RoleCardDraft = {
  slug: "",
  name: "",
  shortLabel: "",
  modelSelection: null,
  permissionMode: "auto",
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
    ...(role.avatar ? { avatar: role.avatar } : {}),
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

/** Where an open editor stands against the saved role. An untouched form follows it. */
export function roleEditState(base: RoleCardDraft, draft: RoleCardDraft, latest: RoleCardDraft) {
  const sent = { ...draft, name: draft.name.trim(), shortLabel: draft.shortLabel.trim() };
  const moved = !sameRoleDraft(latest, base);
  /** The saved role already says this, as when a save went through but its answer was lost. */
  const landed = moved && sameRoleDraft(sent, latest);
  const dirty = !landed && !sameRoleDraft(draft, base);
  const follows = moved && !dirty;
  const shown = follows ? latest : draft;
  const source = follows ? latest : base;
  return {
    shown,
    landed,
    dirty,
    conflict: moved && dirty,
    change(patch: RolePatch) {
      // A custom badge survives a rename, even if an intermediate name matches it.
      const customBadge = source.shortLabel !== roleInitials(source.name);
      const initials =
        patch.name !== undefined && !customBadge ? { shortLabel: roleInitials(patch.name) } : {};
      return { base: source, draft: patchRole(shown, { ...patch, ...initials }) };
    },
  };
}

export function roleDraftProblems(draft: RoleCardDraft) {
  return {
    name: !draft.name.trim(),
    shortLabel: !draft.shortLabel.trim(),
    instructions: !draft.instructions.trim(),
    allowedMcpServers: new Set(draft.allowedMcpServers).size > ROLE_MCP_SERVER_LIMIT,
  };
}

/** Names the role behind a thread, so Chats can leave it out. */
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

type RoleChatShell = ThreadListStatusInput &
  Pick<
    EnvironmentThreadShell,
    "id" | "projectId" | "title" | "archivedAt" | "deletedAt" | "updatedAt" | "runningSubagentCount"
  >;

type RoleChatStatus = "needs-you" | "working" | "idle";

function roleChatStatus(shell: RoleChatShell): RoleChatStatus {
  if (resolveThreadRequest(shell)) return "needs-you";
  // Work it delegated wakes the role again, even after a turn that failed.
  const delegates =
    (shell.runningSubagentCount ?? 0) > 0 ||
    backgroundWorkHoldsCompletion(
      (shell.pendingBackgroundTasks ?? []).filter((task) => !isPullRequestWatchTask(task)),
    );
  return delegates || ["preparing", "working", "waiting"].includes(resolveThreadListStatus(shell))
    ? "working"
    : "idle";
}

export interface EarlierRoleChat {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly updatedAt: string | null;
  readonly archived: boolean;
  /** Zero while archived, when nothing in the chat can be read. */
  readonly unread: number;
  /** Drafts this chat proposed that still wait for an answer. */
  readonly pendingHandoffs: number;
  readonly status: RoleChatStatus;
}

/** An archived chat cannot be opened, so only a draft stranded in it asks for attention. */
export function needsAttention({ pendingHandoffs, unread, status }: EarlierRoleChat) {
  return pendingHandoffs > 0 || unread > 0 || status !== "idle";
}

export function isArchivedRoleChat(bindings: ReadonlyArray<RoleBinding>, threadId: ThreadId) {
  return bindings.some((binding) => binding.threadId === threadId && binding.archived === true);
}

/** The role's other chats, those with something going on first. */
export function earlierRoleChats(
  role: Pick<ProjectRole, "id" | "projectId" | "primaryThreadId" | "memoryPath">,
  bindings: ReadonlyArray<RoleBinding>,
  shells: ReadonlyArray<RoleChatShell>,
  openThreadId?: ThreadId,
): ReadonlyArray<EarlierRoleChat> {
  // A 0.1.1 host can leave the role's chat unnamed, and then the open one is it.
  const currentId =
    role.primaryThreadId ?? (role.memoryPath === undefined ? openThreadId : undefined);
  const byId = new Map(shells.map((shell) => [shell.id, shell]));
  return bindings
    .flatMap((binding): EarlierRoleChat[] => {
      if (binding.roleId !== role.id || binding.threadId === currentId) return [];
      const shell = byId.get(binding.threadId);
      if (shell && (shell.projectId !== role.projectId || shell.deletedAt !== null)) return [];
      const archived = binding.archived ?? (shell ? shell.archivedAt !== null : false);
      return [
        {
          threadId: binding.threadId,
          title: (shell?.title ?? binding.title ?? "").trim(),
          updatedAt: shell?.updatedAt ?? binding.updatedAt ?? null,
          archived,
          unread: archived ? 0 : (binding.unread ?? 0),
          pendingHandoffs: binding.pendingHandoffs ?? 0,
          status: shell && !archived ? roleChatStatus(shell) : "idle",
        },
      ];
    })
    .sort(
      (left, right) =>
        Number(needsAttention(right)) - Number(needsAttention(left)) ||
        Date.parse(right.updatedAt ?? "1970") - Date.parse(left.updatedAt ?? "1970"),
    );
}

export interface RoleActivity {
  readonly status: RoleChatStatus;
  /** The role's one chat. Null when the host has to find or start it. */
  readonly threadId: ThreadId | null;
  readonly resumeOnHost: boolean;
  /** Drafts this chat proposed that still wait for an answer. */
  readonly pendingHandoffs: number;
}

/** What the role's one chat is doing. `shells` are the ones on the role's own environment. */
export function roleActivity(
  role: Pick<ProjectRole, "id" | "projectId" | "primaryThreadId" | "memoryPath">,
  bindings: ReadonlyArray<RoleBinding>,
  shells: ReadonlyArray<RoleChatShell>,
): RoleActivity {
  const { primaryThreadId } = role;
  const pendingHandoffs =
    bindings.find(({ threadId }) => threadId === primaryThreadId)?.pendingHandoffs ?? 0;
  const none = { status: "idle", threadId: null, resumeOnHost: false, pendingHandoffs: 0 } as const;
  const shell = shells.find(({ id }) => id === primaryThreadId);
  if (shell) {
    const live =
      shell.projectId === role.projectId && shell.archivedAt === null && shell.deletedAt === null;
    return live
      ? { ...none, status: roleChatStatus(shell), threadId: shell.id, pendingHandoffs }
      : none;
  }
  // A settled chat can be outside the shell page. A 0.1.1 host may still name an archived one.
  if (primaryThreadId !== null && role.memoryPath !== undefined) {
    return { ...none, threadId: primaryThreadId, pendingHandoffs };
  }
  const resumeOnHost =
    role.memoryPath === undefined && bindings.some((binding) => binding.roleId === role.id);
  return { ...none, resumeOnHost };
}

/** The role's own chat and the open ones it shares with the team, without its private earlier ones. */
function deskChats<Shell extends RoleChatShell>(
  role: Pick<ProjectRole, "id" | "projectId" | "primaryThreadId">,
  bindings: ReadonlyArray<RoleBinding>,
  shells: ReadonlyArray<Shell>,
) {
  const own = bindings.filter(({ roleId }) => roleId === role.id);
  const ids = new Set(own.flatMap(({ studio, threadId }) => (studio ? [threadId] : [])));
  if (role.primaryThreadId !== null) ids.add(role.primaryThreadId);
  const byId = new Map(shells.map((shell) => [shell.id, shell]));
  return [...ids].flatMap((threadId) => {
    const binding = own.find((candidate) => candidate.threadId === threadId);
    const shell = byId.get(threadId);
    if (
      binding?.archived ||
      (shell && (shell.projectId !== role.projectId || shell.archivedAt || shell.deletedAt))
    ) {
      return [];
    }
    return [{ threadId, shell, pendingHandoffs: binding?.pendingHandoffs ?? 0 }];
  });
}

interface RoleAttention {
  readonly reason: NonNullable<ReturnType<typeof resolveThreadRequest>> | "handoff" | "unread";
  /** The chat where the person can resolve it. */
  readonly threadId: ThreadId;
}

/** What holds the role up until the person answers, or null. Unread handoffs hold nothing up. */
export function roleAttention(
  role: Pick<ProjectRole, "id" | "projectId" | "primaryThreadId">,
  bindings: ReadonlyArray<RoleBinding>,
  shells: ReadonlyArray<RoleChatShell>,
): RoleAttention | null {
  const chats = deskChats(role, bindings, shells);
  for (const { threadId, shell } of chats) {
    const reason = shell ? resolveThreadRequest(shell) : null;
    if (reason) return { reason, threadId };
  }
  // A settled chat can be outside the loaded shells and still hold a draft.
  const drafted = chats.find(({ pendingHandoffs }) => pendingHandoffs > 0);
  return drafted ? { reason: "handoff", threadId: drafted.threadId } : null;
}

export interface RoleDesk {
  readonly status: "needs-you" | "working" | "failed" | "done" | "idle";
  /** Why it needs the person. Null in every other status. */
  readonly attention: RoleAttention | null;
  /** Chats whose latest result nobody has opened or marked reviewed. */
  readonly unseen: ReadonlyArray<ThreadId>;
}

type DeskPost = Pick<
  StudioPost,
  "threadId" | "roleId" | "status" | "createdAt" | "reply" | "replyAt" | "finishedAt"
>;

/**
 * The chat with its last real result. A queued message removed after that result leaves its own
 * cancelled run as the latest, which would hide it.
 */
function withLastResult<Shell extends RoleChatShell & ThreadUnseenCompletionInput>(
  shell: Shell,
  posts: ReadonlyArray<DeskPost>,
): Shell {
  const { latestRun } = shell;
  if (latestRun?.status !== "cancelled" || latestRun.startedAt !== null) return shell;
  let last: { readonly status: DeskPost["status"]; readonly at: string } | undefined;
  for (const { threadId, status, reply, createdAt, replyAt, finishedAt } of posts) {
    // A stopped turn that had answered is a result too, so an older failure does not return.
    const ended =
      status === "completed" || status === "failed" || (status === "cancelled" && reply);
    if (threadId !== shell.id || !ended) continue;
    const at = finishedAt ?? replyAt ?? createdAt;
    if (!last || Date.parse(at) >= Date.parse(last.at)) last = { status, at };
  }
  if (last?.status !== "completed" && last?.status !== "failed") return shell;
  return { ...shell, latestRun: { ...latestRun, status: last.status, completedAt: last.at } };
}

/** What a role's desk says. A handoff it is working on is not the person's to read yet. */
export function roleDesk(
  role: Pick<ProjectRole, "id" | "projectId" | "primaryThreadId" | "unread">,
  bindings: ReadonlyArray<RoleBinding>,
  shells: ReadonlyArray<RoleChatShell & ThreadUnseenCompletionInput>,
  posts: ReadonlyArray<DeskPost>,
): RoleDesk {
  const chats = deskChats(role, bindings, shells).flatMap(({ shell }) =>
    shell ? withLastResult(shell, posts) : [],
  );
  const failed = chats.filter(hasUnseenRunFailure);
  const unseen = chats
    .filter((shell) => hasUnseenRunFailure(shell) || hasUnseenCompletion(shell))
    .map(({ id }) => id);
  const attention = roleAttention(role, bindings, shells);
  if (attention) return { status: "needs-you", attention, unseen };
  // A pending post can be held after Stop or a failure. The chat itself says when a queue is moving.
  const working =
    chats.some((shell) => roleChatStatus(shell) === "working") ||
    posts.some(({ roleId, status }) => roleId === role.id && status === "working");
  if (working) return { status: "working", attention: null, unseen };
  if (role.unread > 0 && role.primaryThreadId !== null) {
    const unread = { reason: "unread", threadId: role.primaryThreadId } as const;
    return { status: "needs-you", attention: unread, unseen };
  }
  const status = failed.length > 0 ? "failed" : unseen.length > 0 ? "done" : "idle";
  return { status, attention: null, unseen };
}

/** The post each role's desk shows: what it works on, else its last result, else what never ran. */
export function deskPosts<Post extends DeskPost>(
  posts: ReadonlyArray<Post>,
  shells: ReadonlyArray<RoleChatShell>,
): ReadonlyMap<string, Post> {
  const busy = new Set(
    shells.flatMap((shell) => (roleChatStatus(shell) === "working" ? [shell.id] : [])),
  );
  const rank = ({ threadId, status, reply }: Post) => {
    if (status === "working") return 3;
    if (status === "pending") return busy.has(threadId) ? 2 : 0;
    return status === "cancelled" && !reply ? 0 : 1;
  };
  const shown = new Map<string, Post>();
  for (const post of posts) {
    const current = shown.get(post.roleId);
    if (!current || rank(post) >= rank(current)) shown.set(post.roleId, post);
  }
  return shown;
}

/** Where "Open @role" leads now, whichever chat a handoff was sent in. Null when it has none. */
export function currentRoleChat(
  team: RoleTeam,
  roleId: string,
  shells: ReadonlyArray<RoleChatShell>,
): ThreadId | null {
  const role = team.roles.find(({ id }) => id === roleId);
  const threadId = role ? roleActivity(role, team.bindings, shells).threadId : null;
  return threadId !== null && !isArchivedRoleChat(team.bindings, threadId) ? threadId : null;
}

const AUTO_MEMORY_MARKER = /^[ \t]*<!--[ \t]*\/?cq:auto-memory[ \t]*-->[ \t]*(?:\r?\n|$)/gm;

export function hasAutoMemory(content: string): boolean {
  return content.search(AUTO_MEMORY_MARKER) >= 0;
}

/** Role memory for reading. The marker lines only tell an automatic pass which text it may change. */
export function readableRoleMemory(content: string): string {
  return content.replace(AUTO_MEMORY_MARKER, "").trim();
}

/** A role's instructions and memory reach only its own chat, so nothing may pin or attach them. */
export function isShareableNote({
  roleGuidance,
  roleMemory,
}: Pick<KnowledgeNote, "roleGuidance" | "roleMemory">): boolean {
  return !roleGuidance && roleMemory === undefined;
}

/** A link target beyond the first page says nothing about its owner, so its path decides. */
export function isCitableNote(
  note: KnowledgeNote | NonNullable<KnowledgeState["moreLinkTargets"]>[number],
): boolean {
  return "pinned" in note
    ? note.roleMemory === undefined
    : !/^cq-internal\/roles\/[^/.]+\.memory\.md$/i.test(note.id);
}

/** The archived role a memory note belongs to. Its memory is kept to read until it is restored. */
export function archivedMemoryRole(
  team: RoleTeam | null,
  { roleMemory }: Pick<KnowledgeNote, "roleMemory">,
) {
  return team?.roles.find((role) => role.archived && role.id === roleMemory);
}

type SavedRoleMemory = Pick<RoleMemory, "content" | "revision">;

export interface RoleMemoryDraft {
  readonly text: string;
  readonly base: SavedRoleMemory;
  /** The revision our own save replaced. The subscription can still show it for a moment. */
  readonly replaced?: SavedRoleMemory["revision"];
}

/** What stays open once `sent` is saved over `replaced`. Anything typed since builds on it. */
export function roleMemoryAfterSave(
  draft: RoleMemoryDraft | null,
  sent: string,
  replaced: SavedRoleMemory["revision"],
  saved: SavedRoleMemory,
): RoleMemoryDraft | null {
  return draft && draft.text !== sent ? { text: draft.text, base: saved, replaced } : null;
}

/** An untouched draft follows the saved note. Only real edits can conflict with it. */
export function roleMemoryDraftState(draft: RoleMemoryDraft, saved: SavedRoleMemory) {
  const edited = draft.text !== draft.base.content;
  const text = edited ? draft.text : saved.content;
  const dirty = text !== saved.content;
  const conflict =
    dirty && draft.base.revision !== saved.revision && draft.replaced !== saved.revision;
  return {
    text,
    dirty,
    conflict,
    canSave: dirty && !conflict && text.length <= ROLE_MEMORY_LIMIT,
    /** The draft after typing `next`. */
    edit: (next: string): RoleMemoryDraft =>
      edited ? { ...draft, text: next } : { text: next, base: saved },
  };
}

export function splitRoles(team: RoleTeam | null) {
  const roles = team?.roles ?? [];
  return {
    active: roles.filter((role) => !role.archived),
    archived: roles.filter((role) => role.archived),
  };
}

/**
 * The permission a new role starts with when its preset names `wanted`. Full access steps down to
 * the widest mode its agent and organization both allow. An unsupported one would run as Supervised.
 */
export function presetPermission(
  wanted: RoleCardDraft["permissionMode"],
  {
    managedPolicy,
    provider,
  }: {
    readonly managedPolicy: ManagedPolicySummary | undefined;
    readonly provider: Pick<ServerProvider, "supportedRuntimeModes"> | undefined;
  },
): RoleCardDraft["permissionMode"] {
  if (wanted !== "full-access") return wanted;
  const offered = provider?.supportedRuntimeModes;
  return (
    RuntimeMode.literals.findLast(
      (mode) =>
        (!offered?.length || offered.includes(mode)) &&
        !isRuntimeModeAbove(mode, managedPolicy?.limits?.maxRuntimeMode),
    ) ?? "approval-required"
  );
}

export interface RoleTemplate {
  readonly id: "lead-dev" | "product-qa" | "ui-designer" | "reviewer";
  readonly label: string;
  /** For a narrow tile, where the label would be cut off. A part of it, so speech control finds it. */
  readonly tile?: string;
  /** Saved as the role's instructions, so it stays in English. */
  readonly draft: Pick<
    RoleCardDraft,
    | "name"
    | "shortLabel"
    | "permissionMode"
    | "workspaceMode"
    | "autoRefreshMemory"
    | "instructions"
  > & { readonly avatar: RoleAvatarId };
}

/** Optional starting points. Nothing is created until the user saves one. */
export const ROLE_TEMPLATES: ReadonlyArray<RoleTemplate> = [
  {
    id: "lead-dev",
    label: msg("Lead Dev"),
    draft: {
      name: "Lead Dev",
      shortLabel: "LD",
      avatar: "fox",
      permissionMode: "auto",
      workspaceMode: "swarm",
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
    tile: msg("QA"),
    draft: {
      name: "Product & QA",
      shortLabel: "PQ",
      avatar: "rabbit",
      permissionMode: "full-access",
      workspaceMode: "code",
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
    tile: msg("Designer"),
    draft: {
      name: "UI Designer",
      shortLabel: "UI",
      avatar: "parrot",
      permissionMode: "auto",
      workspaceMode: "design",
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
      avatar: "owl",
      permissionMode: "auto",
      workspaceMode: "code",
      autoRefreshMemory: true,
      instructions: `You review finished work independently.

- Read the change and the code around it before judging it.
- Look for bugs, missing cases, security problems and broken conventions.
- Give each finding a file, a line and a concrete way it fails.
- Don't edit files. Say plainly when the work is good to go.`,
    },
  },
];
