import {
  type OrchestrationThreadSearchSource,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProjectRole,
  type RoleBinding,
  type RoleTeam,
  type RunId,
  type ScheduledTask,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { withoutPrivateValues } from "../roles/RoleMemoryMerge.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import { isSharedAt } from "../roles/sharedChat.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import {
  isLiveCallerShell,
  teammateThreadRefused,
  teamReadDenied,
  unavailable,
} from "./threadAccess.ts";

type Threads = ThreadManagementService["Service"];
type Target = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "archivedAt" | "deletedAt" | "handoff"
>;
type TimelineRow = OrchestrationV2ThreadProjection["visibleTurnItems"][number];

const CHANGED_RUN_LIMIT = 20;
const CHANGED_FILE_LIMIT = 30;

export const TEAM_CHAT_NOTE =
  "Read a teammate's shared chat with t3_thread_read and its threadId. Their activity, instructions and memory stay private. Only role_propose_handoff sends them work.";
export const TEAM_ACTIVITY_NOTE =
  "A teammate shares only messages, so `activity` is left out. role_list has their branch, worktree and changed files.";

const isGone = (thread: Pick<OrchestrationV2ThreadShell, "archivedAt" | "deletedAt" | "handoff">) =>
  thread.archivedAt !== null || thread.deletedAt !== null || thread.handoff?.state === "departed";

/** The role's current chat, when its team shares it. Earlier and private chats are never returned. */
const sharedChatOf = ({ bindings }: Pick<RoleTeam, "bindings">, role: ProjectRole) =>
  role.archived || role.primaryThreadId === null
    ? undefined
    : bindings.find(
        (binding) =>
          binding.threadId === role.primaryThreadId &&
          binding.roleId === role.id &&
          binding.studio === true &&
          !binding.archived,
      );

const followedRun = (message: OrchestrationV2ConversationMessage, run: OrchestrationV2Run) =>
  run.restartContinuationOfRunId ??
  run.manualContinuationOfRunId ??
  run.usageLimitContinuationOfRunId ??
  message.delegatedCompletion?.parentRunId ??
  message.notification?.sourceRunId;

const isServerMessage = (message: OrchestrationV2ConversationMessage) =>
  message.createdBy === "system" ||
  message.notification !== undefined ||
  message.delegatedCompletion !== undefined ||
  message.idleCompaction !== undefined ||
  message.workflowScript === true;

/** The given runs that teammates may see. A run that follows another is judged by the one it follows. */
export const sharedRuns = Effect.fn("mcp.teamReads.sharedRuns")(function* (
  threads: Pick<Threads, "getThreadRecords" | "getMessagesById">,
  binding: RoleBinding,
  runIds: ReadonlyArray<RunId>,
) {
  if (binding.sharedFrom === undefined) return new Set(runIds);
  const verdicts = new Map<RunId, boolean | RunId>();
  let unknown = new Set(runIds);
  while (unknown.size > 0) {
    for (const id of unknown) verdicts.set(id, false);
    const { runs } = yield* threads.getThreadRecords(binding.threadId, ["runs"], {
      runIds: [...unknown],
    });
    const messages = yield* threads.getMessagesById(
      binding.threadId,
      runs.map((run) => run.userMessageId),
    );
    unknown = new Set();
    for (const run of runs) {
      const message = messages.get(run.userMessageId);
      if (message === undefined) continue;
      const followed = followedRun(message, run);
      verdicts.set(
        run.id,
        followed ?? (!isServerMessage(message) && isSharedAt(binding, message.createdAt)),
      );
      if (followed !== undefined && !verdicts.has(followed)) unknown.add(followed);
    }
  }
  const isShared = (id: RunId) => {
    const seen = new Set<RunId>();
    let verdict: boolean | RunId | undefined = id;
    while (typeof verdict === "string" && !seen.has(verdict)) {
      seen.add(verdict);
      verdict = verdicts.get(verdict);
    }
    return verdict === true;
  };
  return new Set(runIds.filter(isShared));
}, Effect.mapError(unavailable));

/** The row as a teammate sees it, or null. Only what was said in the chat itself leaves it. */
export function teammateRow(
  row: TimelineRow,
  message: OrchestrationV2ConversationMessage | undefined,
  { binding, runs }: { readonly binding: RoleBinding; readonly runs: ReadonlySet<RunId> },
): TimelineRow | null {
  const { item } = row;
  if (row.sourceThreadId !== binding.threadId) return null;
  if (item.runId === null ? binding.sharedFrom !== undefined : !runs.has(item.runId)) return null;
  switch (item.type) {
    case "user_message": {
      if (message === undefined || isServerMessage(message)) return null;
      // A handoff's own text also holds the steps its agent was told to follow.
      const text = message.context?.roleHandoff?.summary ?? item.text;
      return { ...row, item: { ...item, text: withoutPrivateValues(text) } };
    }
    case "assistant_message":
      return { ...row, item: { ...item, text: withoutPrivateValues(item.text) } };
    case "proposed_plan":
      return { ...row, item: { ...item, markdown: withoutPrivateValues(item.markdown) } };
    default:
      return null;
  }
}

/** Where a teammate works and what its shared turns changed, or undefined when it shares no chat. */
export const teammateChat = Effect.fn("mcp.teamReads.teammateChat")(function* (
  threads: Threads,
  team: RoleTeam,
  role: ProjectRole,
) {
  const binding = sharedChatOf(team, role);
  if (binding === undefined) return undefined;
  const { threadId } = binding;
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  if (shell === null || shell.projectId !== role.projectId || isGone(shell)) return undefined;
  const { runs } = yield* threads
    .getThreadRecords(threadId, ["runs"], { latestRunLimit: CHANGED_RUN_LIMIT })
    .pipe(Effect.mapError(unavailable));
  const shared = yield* sharedRuns(
    threads,
    binding,
    runs.map((run) => run.id),
  );
  const checkpointIds = runs.flatMap((run) =>
    shared.has(run.id) && run.status !== "rolled_back" && run.checkpointId !== null
      ? [run.checkpointId]
      : [],
  );
  const { checkpoints } =
    checkpointIds.length === 0
      ? { checkpoints: [] }
      : yield* threads
          .getThreadRecords(threadId, ["checkpoints"], { checkpointIds })
          .pipe(Effect.mapError(unavailable));
  const files = new Map<string, { path: string; added: number; removed: number }>();
  for (const checkpoint of checkpoints) {
    if (checkpoint.status !== "ready" || checkpoint.conversationOnly) continue;
    for (const { path, additions, deletions } of checkpoint.files) {
      const { added, removed } = files.get(path) ?? { added: 0, removed: 0 };
      files.set(path, { path, added: added + additions, removed: removed + deletions });
    }
  }
  return {
    threadId,
    status: shell.status,
    branch: shell.branch,
    worktreePath: shell.worktreePath,
    changedFiles: [...files.values()].slice(0, CHANGED_FILE_LIMIT),
    ...(files.size > CHANGED_FILE_LIMIT ? { moreFiles: files.size - CHANGED_FILE_LIMIT } : {}),
  };
});

/**
 * What an Agent Team role may do with the other roles' threads: read their shared chats, and change
 * none. Threads that belong to no other role keep the access they had, unless `scope.teamReadsOnly`
 * limits the session to its own chat and its team.
 */
export const make = Effect.gen(function* () {
  const roles = yield* Effect.serviceOption(RoleStore);
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const enabled = Option.isNone(settings)
    ? Effect.succeed(false)
    : settings.value.getSettings.pipe(
        Effect.map(({ features }) => features.roles),
        Effect.mapError(unavailable),
      );

  /** The calling thread and its role. A delegated thread counts as the role that started it. */
  const callingRole = Effect.fn("mcp.teamReads.callingRole")(function* (
    scope: McpInvocationScope,
    threads: Pick<Threads, "getThreadShell">,
  ) {
    if (scope.thread === undefined || Option.isNone(roles) || !(yield* enabled)) return null;
    const thread = yield* threads
      .getThreadShell(scope.thread.threadId)
      .pipe(Effect.mapError(unavailable));
    if (thread === null) return null;
    const role = yield* roles.value
      .forThread({ projectId: thread.projectId, threadId: thread.id }, { inheritLimits: true })
      .pipe(Effect.mapError(unavailable));
    return role === null ? null : { store: roles.value, thread, role };
  });

  /** The other role a thread belongs to, as one of its chats or as work it delegated. */
  const teammateOf = Effect.fn("mcp.teamReads.teammateOf")(function* (
    caller: NonNullable<Effect.Success<ReturnType<typeof callingRole>>>,
    target: { readonly projectId: ProjectId; readonly threadId: ThreadId },
  ) {
    const owner = yield* caller.store
      .forThread(target, { inheritLimits: true })
      .pipe(Effect.mapError(unavailable));
    return owner?.projectId === caller.role.projectId && owner.id === caller.role.id ? null : owner;
  });

  /** The teammate's binding for another role's shared chat, or null for a thread read in full. */
  const access = Effect.fn("mcp.teamReads.access")(function* (
    scope: McpInvocationScope,
    threads: Pick<Threads, "getThreadShell">,
    target: Target,
  ) {
    if (scope.thread === undefined || target.id === scope.thread.threadId) return null;
    const caller = yield* callingRole(scope, threads);
    const owner =
      caller && (yield* teammateOf(caller, { projectId: target.projectId, threadId: target.id }));
    if (!caller || !owner) {
      return scope.teamReadsOnly === true ? yield* teamReadDenied() : null;
    }
    const { projectId } = caller.thread;
    if (
      caller.role.archived ||
      owner.projectId !== projectId ||
      target.projectId !== projectId ||
      isGone(target) ||
      !isLiveCallerShell(caller.thread, scope.thread.providerInstanceId)
    ) {
      return yield* teamReadDenied();
    }
    const team = yield* caller.store.team({ projectId }).pipe(Effect.mapError(unavailable));
    const binding = sharedChatOf(team, owner);
    if (binding?.threadId !== target.id) return yield* teamReadDenied();
    return binding;
  });

  /** Fails when the thread belongs to another role. Work crosses roles only by approved handoff. */
  const refuseTeammate = Effect.fn("mcp.teamReads.refuseTeammate")(function* (
    scope: McpInvocationScope,
    threads: Pick<Threads, "getThreadShell">,
    threadId: ThreadId,
    what?: string,
  ) {
    const caller = yield* callingRole(scope, threads);
    if (!caller || threadId === caller.thread.id) return;
    const target = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (target === null) return;
    const owner = yield* teammateOf(caller, { projectId: target.projectId, threadId });
    if (owner) return yield* teammateThreadRefused(owner.name, what);
  });

  /**
   * What a read may show of a thread besides its status: all of it, only what the teammate's
   * binding shares, or nothing when the thread is another role's and not shared.
   */
  const contentView = Effect.fn("mcp.teamReads.contentView")(function* (
    scope: McpInvocationScope,
    threads: Pick<Threads, "getThreadShell">,
    target: Target,
  ) {
    const caller = yield* callingRole(scope, threads);
    if (!caller || target.id === caller.thread.id) return "all" as const;
    const owner = yield* teammateOf(caller, { projectId: target.projectId, threadId: target.id });
    if (!owner) return "all" as const;
    return yield* access(scope, threads, target).pipe(
      Effect.map((binding) => binding ?? ("status" as const)),
      Effect.catchIf(
        (error) => error.code === "capability_denied",
        () => Effect.succeed("status" as const),
      ),
    );
  });

  return {
    access,

    refuseTeammate,

    /** Fails when the task's runs post to another role's thread. */
    refuseScheduledTask: Effect.fn("mcp.teamReads.refuseScheduledTask")(function* (
      scope: McpInvocationScope,
      threads: Pick<Threads, "getThreadShell">,
      { threadId }: { readonly threadId: ThreadId | null },
    ) {
      if (threadId === null) return;
      yield* refuseTeammate(scope, threads, threadId, "The thread this scheduled task posts to");
    }),

    contentView,

    /**
     * Whether a read may show what the task says. One saved while its chat was private stays so,
     * because editing it later does not show which words are new.
     */
    showsScheduledTask: Effect.fn("mcp.teamReads.showsScheduledTask")(function* (
      scope: McpInvocationScope,
      threads: Pick<Threads, "getThreadShell">,
      { threadId, createdAt }: Pick<ScheduledTask, "threadId" | "createdAt">,
    ) {
      if (threadId === null || threadId === scope.thread?.threadId) return true;
      if ((yield* callingRole(scope, threads)) === null) return true;
      const target = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      if (target === null) return true;
      const view = yield* contentView(scope, threads, target);
      return (
        view === "all" || (view !== "status" && isSharedAt(view, DateTime.makeUnsafe(createdAt)))
      );
    }),

    /** Search hits without the other roles' private words. */
    searchable: Effect.fn("mcp.teamReads.searchable")(function* <
      Match extends {
        readonly threadId: ThreadId;
        readonly projectId: ProjectId;
        readonly source: OrchestrationThreadSearchSource | "title";
      },
    >(
      scope: McpInvocationScope,
      threads: Pick<Threads, "getThreadShell">,
      matches: ReadonlyArray<Match>,
    ) {
      const caller = yield* callingRole(scope, threads);
      if (!caller) return matches;
      const { projectId } = caller.role;
      const team = yield* caller.store.team({ projectId }).pipe(Effect.mapError(unavailable));
      const hidden = new Map<ThreadId, "all" | "messages">();
      for (const match of new Map(matches.map((match) => [match.threadId, match])).values()) {
        const owner = yield* teammateOf(caller, match);
        if (!owner) continue;
        const shared = owner.projectId === projectId ? sharedChatOf(team, owner) : undefined;
        if (shared?.threadId !== match.threadId) hidden.set(match.threadId, "all");
        // A hit does not say which turn it came from, so none of a partly private chat's show.
        else if (shared.sharedFrom !== undefined) hidden.set(match.threadId, "messages");
      }
      return matches.filter(({ threadId, source }) => {
        const part = hidden.get(threadId);
        return part === undefined || (part === "messages" && source === "title");
      });
    }),
  };
});

/** `McpToolAccess` gives every tool handler this, so each write to a named thread is checked. */
export class TeamReads extends Context.Service<TeamReads, Effect.Success<typeof make>>()(
  "t3/mcp/teamReads",
) {}
