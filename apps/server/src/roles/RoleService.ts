import {
  type ArchiveRoleInput,
  CommandId,
  type DecideRoleHandoffInput,
  type DesignSnapshot,
  type DesignSnapshotId,
  hasKnowledgeMapping,
  hasKnowledgeWriteMapping,
  isDelegatedAppThread,
  isListedThreadLineage,
  isRuntimeModeAbove,
  isSwarmOpen,
  isTicketSettled,
  knowledgeCitation,
  MessageId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProjectRole,
  type ProposeRoleHandoffInput,
  type ProviderInstanceId,
  providerRuntimeMode,
  type ResetRoleChatInput,
  type RestoreRoleChatInput,
  RoleCardDraft,
  RoleError,
  type RoleHandoff,
  type RoleMemoryRefresh,
  type RoleOpenInput,
  type RoleThreadRef,
  roleReadOnlyProtection,
  type RunId,
  type RuntimeMode,
  type SaveRoleInput,
  type ServerSettings as ServerSettingsShape,
  type StudioRoomInput,
  type StudioRoomState,
  type StudioSendInput,
  type StudioStopInput,
  type ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { requestsDispatchHold, swarmRequest } from "@t3tools/shared/swarmDispatch";
import { resolveRoleModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type * as ServerConfig from "../config.ts";
import { DesignPictures } from "../design/DesignPictures.ts";
import { DesignSandbox } from "../design/DesignSandbox.ts";
import { roleNoteText } from "../knowledge/KnowledgeScope.ts";
import * as KnowledgeVaultService from "../knowledge/KnowledgeVaultService.ts";
import { McpGateway } from "../mcp/McpGateway.ts";
import { isLiveLead } from "../mcp/ticketAccess.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { providerTurnCapabilities } from "../orchestration-v2/CommandPolicy.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import { MessageTargetCheck } from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadMoveLock from "../project/ThreadMoveLock.ts";
import type * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { clearLeftoverSwarm } from "../tickets/TicketLeftover.ts";
import { isPersonMessage } from "../tickets/TicketPrompt.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import * as RoleMemory from "./RoleMemory.ts";
import * as RoleStore from "./RoleStore.ts";
import { isSharedAt } from "./sharedChat.ts";
import * as StudioDispatch from "./StudioDispatch.ts";
import { followedRun, makeStudioProjection, readSnapshots } from "./StudioProjection.ts";
import { stopStudio } from "./StudioStop.ts";

export class RoleService extends Context.Service<
  RoleService,
  {
    /**
     * Choosing a permission, the saved one included, also moves the role's chat to it. When one
     * can't change, neither does. Read-only always saves, because every turn start enforces it.
     */
    readonly save: RoleStore.RoleStore["Service"]["save"];
    readonly archive: RoleStore.RoleStore["Service"]["archive"];
    /** The role's one chat, started with the role's defaults when it has none. */
    readonly open: (input: RoleOpenInput) => Effect.Effect<ThreadId, RoleError>;
    /** Archives the role's chat and starts a clean one. The old chat returns if that fails. */
    readonly resetChat: (input: ResetRoleChatInput) => Effect.Effect<ThreadId, RoleError>;
    /** Makes an earlier chat the role's chat again. A replaced chat nobody used is discarded. */
    readonly restoreChat: (input: RestoreRoleChatInput) => Effect.Effect<ThreadId, RoleError>;
    /**
     * Saves a proposal for a person to review, in place of what an agent's chat already has waiting
     * for that role. With Auto-collaborate on, one from an agent's running
     * turn `runId` is sent at once, unless it repeats a loop, was stopped or can't be delivered.
     */
    readonly propose: (
      input: ProposeRoleHandoffInput,
      origin: RoleHandoff["origin"],
      runId?: RunId | null,
    ) => Effect.Effect<RoleHandoff, RoleError>;
    /** A person's decision. Agents must never reach this. Repeating a decision returns its result. */
    readonly decide: (input: DecideRoleHandoffInput) => Effect.Effect<RoleHandoff, RoleError>;
    /** Updates the role's memory from this chat, even when automatic updates are off. */
    readonly refreshMemory: (input: RoleThreadRef) => Effect.Effect<RoleMemoryRefresh, RoleError>;
    /** `refreshMemory` for clients that predate role memory. */
    readonly refresh: (input: RoleThreadRef) => Effect.Effect<void, RoleError>;
    readonly studioChanges: (input: StudioRoomInput) => Stream.Stream<StudioRoomState, RoleError>;
    /**
     * Sends a person's Studio Room post to one role's chat. Repeating a request returns the chat that
     * already has it.
     */
    readonly studioSend: (input: StudioSendInput) => Effect.Effect<ThreadId, RoleError>;
    /** Stops one role or the team. A turn stopped here can't hand off automatically any more. */
    readonly studioStop: (input: StudioStopInput) => Effect.Effect<void, RoleError>;
  }
>()("t3/roles/RoleService") {}

const REVIEW_NOTES = "Review the project Knowledge notes this work relies on.";
const PROPOSE_EDITS =
  "If one is out of date, propose an edit. Do not add a note that repeats an existing one.";
const REPORT_EDITS = "You cannot edit notes here, so say which are out of date and why.";

const refuse = (message: string) => new RoleError({ message });
const unreadable = () => refuse("Could not read this project's threads. Retry the request.");

const closedSource = () => refuse("Hand off work from an open thread in this project.");
const privateMemory = () =>
  refuse("A role's working memory stays with that role. Put what matters in the summary.");
const privateInstructions = () =>
  refuse("A role's instructions stay with that role. Put what matters in the summary.");
const changedChat = (role: ProjectRole) =>
  refuse(`${role.name}'s chat changed. Open the role again and retry.`);

const cardsEqual = Schema.toEquivalence(RoleCardDraft);

/** A save that edits something else says nothing about access. One that edits nothing repeats it. */
const choosesPermission = (next: RoleCardDraft, saved: ProjectRole) =>
  next.permissionMode !== saved.permissionMode ||
  cardsEqual(
    {
      ...next,
      instructions: roleNoteText(next.instructions),
      // The store keeps its own value for these when a client sends an older one or none.
      sessionCadence: saved.sessionCadence,
      ...(next.avatar === undefined && saved.avatar !== undefined ? { avatar: saved.avatar } : {}),
    },
    saved,
  );

const isMoving = ({ handoff }: OrchestrationV2ThreadShell) =>
  handoff !== undefined && handoff.state !== "failed";

/** Whether this machine can still use the chat, archived or not. */
function isKept(
  thread: OrchestrationV2ThreadShell | null,
  projectId: ProjectId,
): thread is OrchestrationV2ThreadShell {
  return (
    thread !== null &&
    thread.projectId === projectId &&
    thread.deletedAt === null &&
    !isMoving(thread) &&
    !thread.linkOrigin &&
    !isDelegatedAppThread(thread) &&
    isListedThreadLineage(thread.lineage)
  );
}

const isLive = (
  thread: OrchestrationV2ThreadShell | null,
  projectId: ProjectId,
): thread is OrchestrationV2ThreadShell => isKept(thread, projectId) && thread.archivedAt === null;

/** The most a handoff's `noteIds` holds. */
const MAX_HANDOFF_NOTES = 12;

/** An agent's turn handing off without a person's approval. */
interface AutomaticHop {
  readonly runId: RunId;
  /** When this call began, in epoch milliseconds. */
  readonly since: number;
}

/** Building a design changes the project, so the role must be allowed to. */
const requireBuilder = (role: ProjectRole) =>
  role.workspaceMode === "design" || role.permissionMode === "read-only"
    ? Effect.fail(
        refuse(`${role.name} can't change this project. Choose a role that can write code.`),
      )
    : Effect.void;

const requireSwarmBuilder = (
  role: ProjectRole,
  { features }: Pick<ServerSettingsShape, "features">,
) =>
  role.workspaceMode === "swarm" && role.permissionMode !== "read-only" && features.swarm
    ? Effect.void
    : Effect.fail(
        refuse(
          `${role.name} can't lead a Swarm here. Dismiss this and implement the design directly.`,
        ),
      );

function designLine({ number, name, source }: DesignSnapshot, sender: string) {
  const renumbered = source !== undefined && source.number !== number;
  return `- Design: D${number}${name === undefined ? "" : ` ${JSON.stringify(name)}`}${renumbered ? ` (D${source.number} in @${sender}'s chat)` : ""}`;
}

function handoffText(
  handoff: RoleHandoff,
  source: string,
  review: string | null,
  design: DesignSnapshot | null,
) {
  const evidence = [
    ...(design ? [designLine(design, source)] : []),
    ...(handoff.commitSha ? [`- Commit: ${handoff.commitSha}`] : []),
    ...(handoff.receiptId && handoff.receiptSpecVersion
      ? [
          `- Verified Swarm task: ${handoff.receiptId} (source spec v${handoff.receiptSpecVersion})` +
            (handoff.receiptLeadTitle ? ` · ${handoff.receiptLeadTitle}` : ""),
        ]
      : []),
    ...(handoff.noteIds ?? []).map((id) => `- Note: ${knowledgeCitation(id)} (${id})`),
  ];
  return [
    `Handoff from @${source}`,
    handoff.summary,
    ...(evidence.length > 0 ? [["Evidence:", ...evidence].join("\n")] : []),
    ...(review ? [`Before you finish: ${review}`] : []),
  ].join("\n\n");
}

const make = Effect.gen(function* () {
  const store = yield* RoleStore.RoleStore;
  const memory = yield* RoleMemory.RoleMemory;
  const gateway = yield* McpGateway;
  const projections = yield* ProjectionStoreV2;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const vault = yield* KnowledgeVaultService.KnowledgeVaultService;
  const tickets = yield* TicketStore.TicketStore;
  const designs = yield* DesignSandbox;
  const pictures = yield* DesignPictures;
  const intake = yield* Effect.context<
    | ThreadManagementService.ThreadManagementService
    | FileSystem.FileSystem
    | ServerConfig.ServerConfig
    | DocumentText.DocumentText
  >();
  // Two clicks must not start two chats or deliver one handoff twice.
  const locks = yield* KeyedLock.make<ProjectId>();
  const moves = yield* ThreadMoveLock.ThreadMoveLock;
  const studio = makeStudioProjection({ store, threads, tickets, designs });

  const readThread = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.mapError(unreadable));

  const readSettings = serverSettings.getSettings.pipe(
    Effect.mapError(() => refuse("Could not read the settings. Retry the request.")),
  );

  const applyPolicy = (projectId: ProjectId) =>
    readSettings.pipe(
      Effect.flatMap((settings) => gateway.rolesChanged(settings, projectId, store)),
      Effect.provideService(ProjectionStoreV2, projections),
      Effect.ignore({ log: true }),
    );
  const update =
    <A extends { readonly projectId: ProjectId }>(
      change: (input: A) => Effect.Effect<ProjectRole, RoleError>,
    ) =>
    (input: A) =>
      locks.withLock(
        input.projectId,
        change(input).pipe(
          Effect.tap(() => applyPolicy(input.projectId)),
          Effect.uninterruptible,
        ),
      );

  /** Asks only for what this thread can do. Null when the project has no Knowledge. */
  const reviewPrompt = Effect.fn("RoleService.reviewPrompt")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
  ) {
    const settings = yield* readSettings;
    if (!hasKnowledgeMapping(settings, role.projectId)) return null;
    const canEdit =
      role.permissionMode !== "read-only" &&
      thread.interactionMode !== "plan" &&
      thread.design?.mode !== "design" &&
      hasKnowledgeWriteMapping(settings, role.projectId);
    return `${REVIEW_NOTES} ${canEdit ? PROPOSE_EDITS : REPORT_EDITS}`;
  });

  const requireProject = Effect.fn("RoleService.requireProject")(function* (projectId: ProjectId) {
    const project = yield* projects.getById(projectId).pipe(Effect.mapError(unreadable));
    if (Option.isNone(project)) return yield* refuse("This project no longer exists.");
    return project.value;
  });

  const requireRole = Effect.fn("RoleService.requireRole")(function* (
    roles: readonly ProjectRole[],
    roleId: string,
  ) {
    const role = roles.find(({ id }) => id === roleId);
    if (!role) return yield* refuse("This role is not in this project.");
    if (role.archived) return yield* refuse("This role is archived. Restore it first.");
    return role;
  });

  const activeRole = (projectId: ProjectId, roleId: string) =>
    store.team({ projectId }).pipe(Effect.flatMap(({ roles }) => requireRole(roles, roleId)));

  /** The mode a provider's turns run in when it doesn't offer the one asked for. */
  const offeredRuntimeMode = (mode: RuntimeMode, instanceId: ProviderInstanceId) =>
    Effect.map(providers.getProviders, (all) =>
      providerRuntimeMode(
        mode,
        all.find((provider) => provider.instanceId === instanceId)?.supportedRuntimeModes,
      ),
    );

  const cardRuntimeMode = (
    { permissionMode }: Pick<ProjectRole, "permissionMode">,
    instanceId: ProviderInstanceId,
  ) => {
    // Read-only is enforced per role. The thread also starts in the lowest mode there is.
    const mode = permissionMode === "read-only" ? "approval-required" : permissionMode;
    const ceiling = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
    return offeredRuntimeMode(
      ceiling !== undefined && isRuntimeModeAbove(mode, ceiling) ? ceiling : mode,
      instanceId,
    );
  };

  /** Check before recording delivery. The runtime checks again when the turn starts. */
  const requireReadOnlyAgent = Effect.fn("RoleService.requireReadOnlyAgent")(function* (
    role: ProjectRole,
    instanceId: ProviderInstanceId,
  ) {
    if (role.permissionMode !== "read-only") return;
    const provider = (yield* providers.getProviders).find(
      (candidate) => candidate.instanceId === instanceId,
    );
    if (roleReadOnlyProtection(provider) !== "enforced") {
      return yield* refuse(
        `${role.name}'s agent can't keep the project read-only, which this role needs. Choose another agent or change the role's access.`,
      );
    }
  });

  const launchDefaults = Effect.fn("RoleService.launchDefaults")(function* (role: ProjectRole) {
    const { projectId } = role;
    const project = yield* requireProject(projectId);
    const { settings } = resolveProjectSettings(yield* readSettings, projectId, project);
    const selection = resolveRoleModelSelection({
      explicitSelection: role.modelSelection,
      providers: yield* providers.getProviders,
      managedPolicy: serverSettings.managedPolicy,
      settings,
      projectId,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    });
    if (!selection) {
      return yield* refuse(`Choose a model for ${role.name} or a default model for this project.`);
    }
    return {
      modelSelection: selection,
      runtimeMode: yield* cardRuntimeMode(role, selection.instanceId),
      design: role.workspaceMode === "design" && settings.features.design,
    };
  });

  const launch = Effect.fn("RoleService.launch")(function* (
    role: ProjectRole,
    defaults: Effect.Success<ReturnType<typeof launchDefaults>>,
  ) {
    const { projectId } = role;
    const id = yield* randomUuidV4;
    // No first message: the thread must belong to its role before any turn reads the role's policy.
    const { threadId } = yield* launches
      .launch({
        commandId: CommandId.make(`role-open:${id}`),
        projectId,
        title: role.name,
        modelSelection: defaults.modelSelection,
        runtimeMode: defaults.runtimeMode,
        interactionMode: "default",
        ...(defaults.design ? { design: { mode: "design" as const } } : {}),
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(
        Effect.tapError((error) => Effect.logWarning("Role chat launch failed", error._tag)),
        Effect.mapError((error) =>
          refuse(
            error._tag === "ThreadManagementProviderInstanceDisabledError"
              ? `${role.name}'s provider is off for this project. Choose another model.`
              : `Could not start a chat for ${role.name}. Retry the request.`,
          ),
        ),
      );
    yield* store.bind({ projectId, threadId, roleId: role.id }).pipe(
      Effect.tapError(() =>
        threads
          .dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`role-open:${id}:discard`),
            threadId,
            onlyIfUnused: true,
          })
          .pipe(Effect.ignoreCause({ log: true })),
      ),
    );
    yield* applyPolicy(projectId);
    return threadId;
  });

  /** Every open, handoff and post goes through here, so a role never has two current chats. */
  const chatFor = Effect.fn("RoleService.chatFor")(function* (
    role: ProjectRole,
    defaults?: Effect.Success<ReturnType<typeof launchDefaults>>,
  ) {
    const { projectId, primaryThreadId: threadId } = role;
    if (threadId === null) return yield* launch(role, defaults ?? (yield* launchDefaults(role)));
    // Records a chat standing in for a missing one, so later activity elsewhere cannot replace it.
    yield* store.bind({ projectId, threadId, roleId: role.id });
    return threadId;
  });

  const isCurrentChat = (role: ProjectRole, threadId: ThreadId) =>
    store
      .forThread({ projectId: role.projectId, threadId })
      .pipe(
        Effect.map(
          (bound) => bound?.id === role.id && !bound.archived && bound.primaryThreadId === threadId,
        ),
      );

  const setArchived = Effect.fn("RoleService.setArchived")(function* (
    threadId: ThreadId,
    archived: boolean,
  ) {
    yield* threads.dispatch({
      type: archived ? "thread.archive" : "thread.unarchive",
      commandId: CommandId.make(`role-chat:${yield* randomUuidV4}`),
      threadId,
    });
  });

  /** Archiving a chat takes its open side chats with it. */
  const openSideChats = Effect.fn("RoleService.openSideChats")(function* (threadId: ThreadId) {
    const { contextTransfers } = yield* threads
      .getThreadRecords(threadId, ["contextTransfers"])
      .pipe(Effect.mapError(unreadable));
    const forks = contextTransfers.flatMap(({ type, sourceThreadId, targetThreadId }) =>
      type === "fork" && sourceThreadId === threadId ? [targetThreadId] : [],
    );
    const shells = yield* Effect.forEach(new Set(forks), readThread);
    return shells.filter(
      (shell): shell is OrchestrationV2ThreadShell =>
        shell !== null &&
        shell.lineage.sideChat === true &&
        shell.deletedAt === null &&
        shell.archivedAt === null,
    );
  });

  /** Why the chat is not at rest, or null. `who` starts it, since a side chat can be the busy one. */
  const threadBusy = Effect.fn("RoleService.threadBusy")(function* (
    thread: OrchestrationV2ThreadShell,
    who: string,
  ) {
    if (thread.pendingRuntimeRequest !== null || (thread.pendingGuestMessageCount ?? 0) > 0) {
      return `${who} is waiting for your answer. Answer it, then retry.`;
    }
    const { runs, subagents } = yield* threads
      .getThreadRecords(thread.id, ["runs", "subagents"], {
        runStatuses: [...ThreadManagementService.ACTIVE_RUN_STATUSES, "queued"],
        subagentStatuses: ["idle", "pending", "running", "waiting"],
      })
      .pipe(Effect.mapError(unreadable));
    if (runs.some(ThreadManagementService.isActiveRun)) {
      return `${who} is still working. Stop it or let it finish, then retry.`;
    }
    if (runs.length > 0) {
      return `${who} has a queued message. Send it or remove it from the queue, then retry.`;
    }
    // An idle app task is held in its queue. An idle provider child is finished unless it is parked.
    const delegated = subagents.some((task) =>
      task.origin === "app_owned"
        ? task.childThreadId !== null || task.remoteChild !== undefined
        : task.parked === true,
    );
    if (delegated || (thread.runningSubagentCount ?? 0) > 0) {
      return `${who} has unfinished delegated tasks. Stop them or let them finish, then retry.`;
    }
    const background = thread.pendingBackgroundTasks ?? [];
    if (background.some((task) => !isPullRequestWatchTask(task))) {
      return `${who} has background tasks running. Stop them or let them finish, then retry.`;
    }
    return background.length > 0
      ? `${who} is watching a pull request. Stop watching it, then retry.`
      : null;
  });

  const requireThreadIdle = (thread: OrchestrationV2ThreadShell, who: string) =>
    threadBusy(thread, who).pipe(
      Effect.flatMap((busy) => (busy === null ? Effect.void : Effect.fail(refuse(busy)))),
    );

  const receiptOf = (commandId: CommandId) =>
    receipts.getByCommandId(commandId).pipe(Effect.mapError(unreadable));

  const moveChatTo = Effect.fn("RoleService.moveChatTo")(function* (
    thread: OrchestrationV2ThreadShell,
    runtimeMode: RuntimeMode,
    who: string,
  ) {
    const commandId = CommandId.make(`role-permission:${yield* randomUuidV4}`);
    yield* threads
      .dispatch({ type: "thread.runtime-mode.set", commandId, threadId: thread.id, runtimeMode })
      .pipe(
        Effect.tapError((error) => Effect.logWarning("Role permission sync failed", error._tag)),
        Effect.catch(() =>
          Effect.gen(function* () {
            // Starting the chat's next queued message can fail after the mode was saved.
            const receipt = yield* receiptOf(commandId);
            if (Option.isSome(receipt) && receipt.value.status === "accepted") return;
            return yield* refuse(
              (yield* threadBusy(thread, who)) ??
                `Could not change ${who}'s access in its chat. Retry.`,
            );
          }),
        ),
      );
  });

  /** Lowers a chat that has more access than its role's card. A stricter chat stays as it is. */
  const limitChat = Effect.fn("RoleService.limitChat")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
  ) {
    const target = yield* cardRuntimeMode(role, thread.modelSelection.instanceId);
    if (isRuntimeModeAbove(thread.runtimeMode, target))
      yield* moveChatTo(thread, target, role.name);
  });

  /** For work that must go on. A turn is held to the card even when its chat can't change now. */
  const tryLimitChat = Effect.fn("RoleService.tryLimitChat")(
    function* (role: ProjectRole, threadId: ThreadId | null) {
      const thread = threadId === null ? null : yield* readThread(threadId);
      if (isLive(thread, role.projectId)) yield* limitChat(role, thread);
    },
    Effect.ignoreCause({ log: true }),
  );

  /**
   * The chat never has more access than its card, whichever half fails: it goes down before the
   * card and up after it. An edit that leaves the permission alone leaves the chat alone.
   */
  const saveWithChat = Effect.fn("RoleService.saveWithChat")(function* (
    input: SaveRoleInput,
    chat: ThreadId | null,
  ) {
    const { projectId, role: next } = input;
    const saved = yield* store.find({ projectId, roleId: next.slug });
    if (
      !saved ||
      saved.archived ||
      saved.revision !== input.expectedRevision ||
      !choosesPermission(next, saved)
    ) {
      return yield* store.save(input);
    }
    if (saved.primaryThreadId !== chat) return yield* changedChat(saved);
    const thread = chat === null ? null : yield* readThread(chat);
    if (!isLive(thread, projectId)) return yield* store.save(input);

    // Lowering the chat can start its next queued message, which must already find a read-only card.
    if (next.permissionMode === "read-only") {
      return yield* store.save(input).pipe(Effect.tap((role) => tryLimitChat(role, thread.id)));
    }
    const before = thread.runtimeMode;
    const target = yield* cardRuntimeMode(next, thread.modelSelection.instanceId);
    // A write can land and still report a failure, so each undo first reads what was saved.
    if (isRuntimeModeAbove(before, target)) {
      const undo = Effect.gen(function* () {
        const card = yield* store.find({ projectId, roleId: saved.id });
        const current = yield* readThread(thread.id);
        // A person can choose another mode in the chat meanwhile, and that choice stays.
        if (card?.permissionMode === saved.permissionMode && current?.runtimeMode === target) {
          yield* moveChatTo(current, before, saved.name);
        }
      });
      yield* moveChatTo(thread, target, saved.name);
      return yield* store.save(input).pipe(
        Effect.onError(() => undo.pipe(Effect.ignoreCause({ log: true }))),
        // A client still showing the old card can have raised the chat before the new one was saved.
        Effect.tap((role) => tryLimitChat(role, thread.id)),
      );
    }
    const role = yield* store.save(input);
    if (isRuntimeModeAbove(target, before)) {
      const undo = Effect.gen(function* () {
        if ((yield* readThread(thread.id))?.runtimeMode === target) return;
        yield* store.save({ projectId, role: saved, expectedRevision: role.revision });
      });
      yield* moveChatTo(thread, target, saved.name).pipe(
        Effect.onError(() => undo.pipe(Effect.ignoreCause({ log: true }))),
      );
    }
    return role;
  });

  const save = Effect.fn("RoleService.save")(function* (input: SaveRoleInput) {
    const { projectId } = input;
    const saved =
      input.expectedRevision === null
        ? null
        : yield* store.find({ projectId, roleId: input.role.slug });
    const chat = saved?.primaryThreadId ?? null;
    const change = update((edit: SaveRoleInput) => saveWithChat(edit, chat))(input);
    return yield* chat === null ? change : moves.withLock(chat, change);
  });

  /** A chat can be given another mode while its role is archived. */
  const archive = update((input: ArchiveRoleInput) =>
    store
      .archive(input)
      .pipe(
        Effect.tap((role) =>
          role.archived ? Effect.void : tryLimitChat(role, role.primaryThreadId),
        ),
      ),
  );

  const open = Effect.fn("RoleService.open")(
    function* ({ projectId, roleId }: RoleOpenInput) {
      const role = yield* activeRole(projectId, roleId);
      const threadId = yield* chatFor(role);
      // The chat can come back from the archive with the access it had before the card changed.
      yield* tryLimitChat(role, threadId);
      return threadId;
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  /** The role's chat for a Studio Room post, set up as the role's card says now. */
  const studioChatFor = Effect.fn("RoleService.studioChatFor")(function* (role: ProjectRole) {
    const { projectId } = role;
    const defaults = yield* launchDefaults(role);
    const { modelSelection } = defaults;
    yield* requireReadOnlyAgent(role, modelSelection.instanceId);
    const threadId = yield* chatFor(role, defaults);
    const thread = yield* readThread(threadId);
    // The caller reports a chat that closed or is moving.
    if (!isLive(thread, projectId)) return { threadId, modelSelection };
    const changes = StudioDispatch.cardChanges(thread, defaults);
    if (changes.length > 0) {
      const busy = yield* threadBusy(thread, role.name);
      // A post never runs with more access than the card allows, so that work has to end first.
      const current = yield* offeredRuntimeMode(thread.runtimeMode, modelSelection.instanceId);
      if (busy !== null && isRuntimeModeAbove(current, defaults.runtimeMode)) {
        return yield* refuse(busy);
      }
      // Design support is checked against the chat's provider, so a new one goes first.
      const switched =
        thread.modelSelection.instanceId === modelSelection.instanceId
          ? []
          : [{ type: "thread.model-selection.set" as const, modelSelection }];
      // Each turn keeps the design mode it was sent in. The rest would reach work already under way,
      // so it waits for a post that finds the chat at rest.
      const ready =
        busy === null
          ? [...switched, ...changes]
          : changes.filter(({ type }) => type === "thread.design.set");
      for (const change of ready) {
        const commandId = CommandId.make(`studio-chat:${yield* randomUuidV4}`);
        yield* threads.dispatch({ ...change, commandId, threadId }).pipe(
          Effect.tapError((error) => Effect.logWarning("Studio chat setup failed", error._tag)),
          Effect.mapError(() =>
            refuse(
              busy ??
                `Could not apply ${role.name}'s current settings. Check its card, then retry.`,
            ),
          ),
        );
      }
    }
    return { threadId, modelSelection };
  });

  /** A handoff keeps how the chat is set up, but never runs with more access than the card allows. */
  const handoffChatFor = Effect.fn("RoleService.handoffChatFor")(function* (role: ProjectRole) {
    const defaults = role.primaryThreadId === null ? yield* launchDefaults(role) : undefined;
    if (defaults) yield* requireReadOnlyAgent(role, defaults.modelSelection.instanceId);
    const threadId = yield* chatFor(role, defaults);
    const thread = yield* readThread(threadId);
    if (!isLive(thread, role.projectId)) return threadId;
    const { instanceId } = thread.modelSelection;
    if (instanceId !== defaults?.modelSelection.instanceId) {
      yield* requireReadOnlyAgent(role, instanceId);
    }
    const runtimeMode = yield* cardRuntimeMode(role, instanceId);
    const current = yield* offeredRuntimeMode(thread.runtimeMode, instanceId);
    if (!isRuntimeModeAbove(current, runtimeMode)) return threadId;
    yield* requireThreadIdle(thread, role.name);
    yield* threads
      .dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make(`role-chat:${yield* randomUuidV4}`),
        threadId,
        runtimeMode,
      })
      .pipe(
        Effect.tapError((error) => Effect.logWarning("Role chat setup failed", error._tag)),
        Effect.mapError(() => refuse(`Could not limit ${role.name}'s access to its card. Retry.`)),
      );
    return threadId;
  });

  const requireOpenChat = Effect.fn("RoleService.requireOpenChat")(function* (
    role: ProjectRole,
    threadId: ThreadId,
    what: string,
  ) {
    const thread = yield* readThread(threadId);
    if (isLive(thread, role.projectId)) return thread;
    return yield* refuse(
      thread && isMoving(thread)
        ? `${role.name}'s chat is moving to another machine. Wait and retry.`
        : `${role.name}'s chat closed before the ${what} was sent. Retry.`,
    );
  });

  /** Archiving a chat cancels its queued messages and ends its tasks, so it must be at rest. */
  const requireIdle = Effect.fn("RoleService.requireIdle")(function* (
    role: ProjectRole,
    threadId: ThreadId,
  ) {
    const thread = yield* readThread(threadId);
    if (!thread) return yield* changedChat(role);
    if (isMoving(thread)) {
      return yield* refuse(`${role.name}'s chat is moving to another machine. Wait and retry.`);
    }
    yield* requireThreadIdle(thread, role.name);
    for (const sideChat of yield* openSideChats(threadId)) {
      yield* requireThreadIdle(sideChat, `A side chat in ${role.name}'s chat`);
    }
    const board = yield* tickets
      .read(threadId)
      .pipe(Effect.mapError(() => refuse("Could not read this role's Swarm. Retry.")));
    // A board without a spec has no plan or tasks to lose.
    if (board?.spec && isSwarmOpen(board)) {
      return yield* refuse(
        `${role.name}'s Swarm has unfinished tasks. Finish or cancel them, then retry.`,
      );
    }
    const { bindings } = yield* store.team({ projectId: role.projectId });
    if (bindings.some((binding) => binding.threadId === threadId && binding.pendingHandoffs)) {
      return yield* refuse("Approve or dismiss the handoff waiting in this chat, then retry.");
    }
  });

  const resetChat = Effect.fn("RoleService.resetChat")(
    function* ({ projectId, roleId, expectedThreadId }: ResetRoleChatInput) {
      const role = yield* activeRole(projectId, roleId);
      if (role.primaryThreadId !== expectedThreadId) return yield* changedChat(role);
      yield* requireIdle(role, expectedThreadId);
      const defaults = yield* launchDefaults(role);
      yield* store.bind({ projectId, roleId, threadId: expectedThreadId });
      yield* setArchived(expectedThreadId, true).pipe(
        Effect.tapError((error) => Effect.logWarning("Role chat reset failed", error._tag)),
        Effect.mapError(() => refuse(`Could not archive ${role.name}'s chat. Retry.`)),
      );
      return yield* launch(role, defaults).pipe(
        Effect.onError(() =>
          setArchived(expectedThreadId, false).pipe(Effect.ignoreCause({ log: true })),
        ),
      );
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  /** Discards a chat nobody used. Handoffs keep a chat even when it has no messages. */
  const retire = Effect.fn("RoleService.retire")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const thread = yield* readThread(threadId);
    const used =
      thread?.latestRunId !== null ||
      (yield* threads.getMessageCount(threadId)) > 0 ||
      (yield* store.team({ projectId, threadId })).handoffs.length > 0;
    if (used) return yield* setArchived(threadId, true);
    yield* threads.dispatch({
      type: "thread.delete",
      commandId: CommandId.make(`role-chat:${yield* randomUuidV4}`),
      threadId,
      onlyIfUnused: true,
    });
  });

  const restoreChat = Effect.fn("RoleService.restoreChat")(
    function* ({ projectId, roleId, threadId, expectedThreadId }: RestoreRoleChatInput) {
      const role = yield* activeRole(projectId, roleId);
      const thread = yield* readThread(threadId);
      const owner = yield* store.forThread({ projectId, threadId });
      if (owner?.id !== role.id || !isKept(thread, projectId)) {
        return yield* refuse(`This chat is no longer one of ${role.name}'s chats.`);
      }
      const replaced = role.primaryThreadId;
      if (replaced === threadId) {
        yield* tryLimitChat(role, threadId);
        return yield* chatFor(role);
      }
      if (replaced !== expectedThreadId) return yield* changedChat(role);
      if (replaced !== null) yield* requireIdle(role, replaced);
      // The card may allow less than when this chat was last used.
      yield* limitChat(role, thread);
      const archived = thread.archivedAt !== null;
      if (archived) {
        yield* setArchived(threadId, false).pipe(
          Effect.tapError((error) => Effect.logWarning("Role chat restore failed", error._tag)),
          Effect.mapError(() => refuse(`Could not restore ${role.name}'s chat. Retry.`)),
        );
      }
      yield* store
        .bind({ projectId, threadId, roleId })
        .pipe(
          Effect.onError(() =>
            archived
              ? setArchived(threadId, true).pipe(Effect.ignoreCause({ log: true }))
              : Effect.void,
          ),
        );
      if (replaced !== null) {
        yield* retire(projectId, replaced).pipe(Effect.ignoreCause({ log: true }));
      }
      return threadId;
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  const checkCommit = Effect.fn("RoleService.checkCommit")(function* (
    source: OrchestrationV2ThreadShell,
    revision: string,
  ) {
    const { workspaceRoot } = yield* requireProject(source.projectId);
    const resolve = (cwd: string) => git.resolveCommit({ cwd, revision });
    const { commitSha } = yield* resolve(source.worktreePath ?? workspaceRoot).pipe(
      // The source's worktree may be gone. Its commits stay in the project's repository.
      Effect.catch(() => resolve(workspaceRoot)),
      Effect.mapError(() => refuse("This commit is not in the project's repository.")),
    );
    // Git also resolves a branch or tag whose name looks like a commit.
    if (!commitSha.toLowerCase().startsWith(revision.toLowerCase())) {
      return yield* refuse("This commit is not in the project's repository.");
    }
    return commitSha;
  });

  // Use the same live, closed and deleted Lead rules as the project's board picker.
  const sharedReceiptBoard = Effect.fn("RoleService.sharedReceiptBoard")(function* (
    projectId: ProjectId,
  ) {
    const listed = yield* tickets.listBoards(projectId);
    const leads = yield* Effect.forEach(
      listed.boards,
      (board) =>
        readThread(board.threadId).pipe(
          Effect.map(
            (lead) =>
              [
                board.threadId,
                !lead || lead.deletedAt !== null
                  ? "gone"
                  : isLiveLead(board, lead)
                    ? "live"
                    : "closed",
              ] as const,
          ),
        ),
      { concurrency: 4 },
    );
    return TicketStore.pickShared(listed, new Map(leads));
  });

  const checkReceipt = Effect.fn("RoleService.checkReceipt")(function* (
    source: OrchestrationV2ThreadShell,
    receiptId: string,
    leadId: ThreadId = source.id,
    attached?: RoleHandoff,
  ) {
    const own = leadId === source.id;
    const board = yield* (
      own || attached ? tickets.read(leadId) : sharedReceiptBoard(source.projectId)
    ).pipe(Effect.mapError(() => refuse("Could not read the Swarm. Retry the request.")));
    const lead = own
      ? source
      : board?.projectId === source.projectId && board.threadId === leadId
        ? yield* readThread(leadId)
        : null;
    const ticket =
      board?.projectId === source.projectId &&
      board.threadId === leadId &&
      isLive(lead, source.projectId)
        ? board.tickets.find(({ id }) => id === receiptId)
        : undefined;
    if (
      !board?.spec ||
      !ticket?.verification ||
      !isTicketSettled(board.spec.version, ticket) ||
      (attached &&
        (attached.receiptSpecVersion !== board.spec.version ||
          attached.commitSha !== ticket.verification.headSha))
    ) {
      return yield* refuse(
        attached
          ? "Swarm verification changed or is missing. Dismiss this handoff and attach the verified task again."
          : "Use a verified task ID from this thread's Swarm (for example, T-1).",
      );
    }
    const title = lead?.title
      .replace(/[\p{Cc}\s]+/gu, " ")
      .trim()
      .slice(0, 120)
      .toWellFormed();
    return {
      receiptId,
      ...(!own && { receiptLeadId: leadId }),
      ...(!own && title && { receiptLeadTitle: title }),
      receiptSpecVersion: board.spec.version,
      commitSha: ticket.verification.headSha,
    };
  });

  /** The design's note in Knowledge, or null where there is none. */
  const checkDesign = Effect.fn("RoleService.checkDesign")(function* (
    { projectId, threadId, targetRoleId, designSwarm }: ProposeRoleHandoffInput,
    snapshotId: DesignSnapshotId,
    origin: RoleHandoff["origin"],
  ) {
    if (origin !== "human") return yield* refuse("Only a person can start building a design.");
    const role = yield* activeRole(projectId, targetRoleId);
    yield* requireBuilder(role);
    if (designSwarm) yield* requireSwarmBuilder(role, yield* readSettings);
    const index = yield* designs
      .snapshotIndex(threadId)
      .pipe(Effect.mapError(({ message }) => refuse(message)));
    if (!index?.ids.has(snapshotId)) return yield* refuse("That saved design no longer exists.");
    return yield* designs.ensureKnowledgeNote({ projectId, threadId, snapshotId });
  });

  /** Marks a design approved once its builder has it. The build no longer depends on this. */
  const approveDesign = Effect.fn("RoleService.approveDesign")(function* (
    threadId: ThreadId,
    snapshotId: DesignSnapshotId | undefined,
  ) {
    if (snapshotId === undefined) return;
    yield* designs
      .setReference({ threadId, snapshotId })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("A sent design could not be marked approved.", { cause }),
        ),
      );
  });

  /** Compare follows the chat's latest design, so a queued one would change what it shows now. */
  const requireBuilderIdle = Effect.fn("RoleService.requireBuilderIdle")(function* (
    role: ProjectRole,
    threadId: ThreadId,
  ) {
    const thread = yield* readThread(threadId);
    if (thread) yield* requireThreadIdle(thread, role.name);
  });

  /**
   * Whether this turn may still send by itself. Also asked as the message goes out, because the
   * setting can change and someone can click Stop while the handoff is checked.
   */
  const mayHandOff = Effect.fn("RoleService.mayHandOff")(function* (
    { projectId, threadId }: RoleThreadRef,
    { runId, since }: AutomaticHop,
    targetThreadId: ThreadId | null,
  ) {
    const project = yield* requireProject(projectId);
    const { settings } = resolveProjectSettings(yield* readSettings, projectId, project);
    if (!settings.autoApproveRoleHandoffs) return false;
    const { runs, turnItems } = yield* threads
      .getThreadRecords(threadId, ["runs", "turnItems"], {
        runIds: [runId],
        turnItemRunIds: [runId],
        turnItemTypes: ["run_interrupt_request"],
      })
      .pipe(Effect.mapError(unreadable));
    const run = runs.find(({ id }) => id === runId);
    // A stopped turn stays active until its provider confirms.
    if (!run || !ThreadManagementService.isActiveRun(run) || turnItems.length > 0) return false;
    const time = DateTime.toEpochMillis(run.startedAt ?? run.requestedAt);
    if (yield* store.stoppedSince({ projectId, threadId, time })) return false;
    return (
      targetThreadId === null ||
      !(yield* store.stoppedSince({ projectId, threadId: targetThreadId, time: since }))
    );
  });

  /** Dispatch refuses an automatic handoff here too. Asked first so the chat is left untouched. */
  const isQueuePaused = Effect.fn("RoleService.isQueuePaused")(function* (threadId: ThreadId) {
    const { runs } = yield* threads
      .getThreadRecords(threadId, ["runs"], { runStatuses: ["queued"] })
      .pipe(Effect.mapError(unreadable));
    return runs.some(({ queueHeld }) => queueHeld === true);
  });

  /** Only a turn the room shows. What a chat held while it was private needs a person's approval. */
  const isRoomRun = Effect.fn("RoleService.isRoomRun")(function* (
    { projectId, threadId }: RoleThreadRef,
    runId: RunId,
  ) {
    const { roles, bindings } = yield* store.team({ projectId });
    const binding = bindings.find((candidate) => candidate.threadId === threadId);
    const role = roles.find(({ id }) => id === binding?.roleId);
    if (binding?.studio !== true || role?.primaryThreadId !== threadId) return false;
    if (binding.sharedFrom === undefined) return true;
    // A continued turn is as private as the one it continues, so every link has to be shared.
    const seen = new Set<RunId>();
    let next: RunId | undefined = runId;
    while (next !== undefined) {
      const id: RunId = next;
      if (seen.has(id)) return false;
      seen.add(id);
      const { runs, messages } = yield* threads
        .getThreadRecords(threadId, ["runs", "messages"], {
          runIds: [id],
          messageRunIds: [id],
          messageRoles: ["user"],
        })
        .pipe(Effect.mapError(unreadable));
      const run = runs.find((candidate) => candidate.id === id);
      const opening = messages.find((message) => message.id === run?.userMessageId);
      if (
        !run ||
        !opening ||
        !isSharedAt(binding, run.requestedAt) ||
        !messages.every(({ createdAt }) => isSharedAt(binding, createdAt))
      ) {
        return false;
      }
      next = followedRun(opening, run);
    }
    return true;
  });

  /** When a person last wrote in this turn, and when that, a file change or a design last came. */
  const lastProgress = Effect.fn("RoleService.lastProgress")(function* (
    threadId: ThreadId,
    runId: RunId,
    designing: boolean,
  ) {
    const { messages, turnItems } = yield* threads
      .getThreadRecords(threadId, ["messages", "turnItems"], {
        messageRunIds: [runId],
        messageRoles: ["user"],
        turnItemRunIds: [runId],
        turnItemTypes: ["file_change"],
        turnItemStatuses: ["completed"],
      })
      .pipe(Effect.mapError(unreadable));
    const snapshots = designing ? yield* readSnapshots(designs, threadId) : [];
    const asked = messages
      .filter((message) => isPersonMessage(message) && !message.context?.roleHandoff)
      .map(({ createdAt }) => DateTime.toEpochMillis(createdAt));
    const times = [
      ...asked,
      ...turnItems.map(({ completedAt, updatedAt }) =>
        DateTime.toEpochMillis(completedAt ?? updatedAt),
      ),
      ...snapshots
        .filter((snapshot) => snapshot.runId === runId)
        .map(({ createdAt }) => Date.parse(createdAt)),
    ];
    const latest = (all: readonly number[]) => (all.length > 0 ? Math.max(...all) : null);
    return { askedAt: latest(asked), progressAt: latest(times) };
  });

  const propose = Effect.fn("RoleService.propose")(function* (
    input: ProposeRoleHandoffInput,
    origin: RoleHandoff["origin"],
    runId?: RunId | null,
  ) {
    const { projectId, threadId, receiptId } = input;
    const hop: AutomaticHop | null =
      origin === "agent" && runId
        ? { runId, since: DateTime.toEpochMillis(yield* DateTime.now) }
        : null;
    const source = yield* readThread(threadId);
    if (!isLive(source, projectId)) return yield* closedSource();
    const verified =
      receiptId === undefined
        ? undefined
        : yield* checkReceipt(source, receiptId, input.receiptLeadId);
    const requested =
      input.commitSha === undefined ? undefined : yield* checkCommit(source, input.commitSha);
    if (verified && requested && verified.commitSha !== requested) {
      return yield* refuse("This task was verified on a different commit.");
    }
    const noteIds = Array.from(new Set(input.noteIds));
    yield* Effect.forEach(
      noteIds,
      Effect.fnUntraced(function* (noteId) {
        if (RoleStore.isRoleMemoryNote(noteId)) return yield* privateMemory();
        const { note } = yield* vault
          .read({ projectId, noteId })
          .pipe(Effect.mapError(() => refuse("A cited note is not in this project's Knowledge.")));
        if (note.roleMemory !== undefined) return yield* privateMemory();
        if (note.roleGuidance) return yield* privateInstructions();
      }),
      { discard: true },
    );
    const { designSnapshotId, designSwarm } = input;
    if (designSwarm && designSnapshotId === undefined) {
      return yield* refuse("Choose a saved design to build with a Swarm.");
    }
    if (designSnapshotId !== undefined) {
      const noteId = yield* checkDesign(input, designSnapshotId, origin);
      if (noteId !== null && !noteIds.includes(noteId)) {
        if (noteIds.length >= MAX_HANDOFF_NOTES) {
          return yield* refuse(
            `A message can carry ${MAX_HANDOFF_NOTES} notes, and the design adds its own. Remove one, then retry.`,
          );
        }
        noteIds.push(noteId);
      }
    }
    const proposal = {
      projectId,
      threadId,
      targetRoleId: input.targetRoleId,
      summary: input.summary,
      ...(requested === undefined ? {} : { commitSha: requested }),
      ...verified,
      ...(noteIds.length > 0 ? { noteIds } : {}),
      ...(designSnapshotId === undefined ? {} : { designSnapshotId }),
      ...(designSwarm === undefined ? {} : { designSwarm }),
    };
    // A move, reset or restore can take this chat away while the evidence is checked.
    const save = Effect.gen(function* () {
      const thread = yield* readThread(threadId);
      if (!isLive(thread, projectId)) return yield* closedSource();
      // The store checks that both roles belong to this project, are active and differ.
      if (hop === null) {
        return { handoff: yield* store.propose(proposal, origin), claimed: false };
      }
      // A failed check leaves the handoff for a person, like any other reason not to send it.
      const automatic = yield* mayHandOff(input, hop, null).pipe(
        Effect.flatMap((may) => (may ? isRoomRun(input, hop.runId) : Effect.succeed(false))),
        Effect.orElseSucceed(() => false),
      );
      const progress = yield* lastProgress(
        threadId,
        hop.runId,
        thread.design?.mode === "design",
      ).pipe(Effect.orElseSucceed(() => ({ askedAt: null, progressAt: null })));
      return yield* store.proposeFromRun(proposal, { runId: hop.runId, automatic, ...progress });
    }).pipe(
      (saving) => locks.withLock(projectId, saving),
      (saving) => moves.withLock(threadId, saving),
    );
    // The team is not told of a claimed handoff, so an agent that hangs up must not leave one.
    return yield* save.pipe(
      Effect.flatMap(({ handoff, claimed }) =>
        hop !== null && claimed ? sendAutomatically(handoff, hop) : Effect.succeed(handoff),
      ),
      Effect.uninterruptible,
    );
  });

  /** Where an earlier attempt delivered this handoff, or the command the next attempt uses. */
  const findDelivery = Effect.fn("RoleService.findDelivery")(function* (handoffId: string) {
    for (let attempt = 1; ; attempt++) {
      const commandId = CommandId.make(`role-handoff:${handoffId}:${attempt}`);
      const receipt = yield* receiptOf(commandId);
      if (Option.isNone(receipt)) return { commandId, threadId: null };
      // A refused command replays its refusal forever, so a retry needs a new one.
      if (receipt.value.status === "accepted") {
        return { commandId, threadId: receipt.value.threadId };
      }
    }
  });

  // A teammate message can discuss an active project Swarm without starting a competing one.
  const canStartSwarm = Effect.fn("RoleService.canStartSwarm")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
    /** A person asked for a new Swarm, so an earlier finished one doesn't matter. */
    asked: boolean,
  ) {
    const unavailable = () => refuse("Could not read this role's Swarm. Retry.");
    yield* clearLeftoverSwarm(
      tickets,
      threadId,
      threads.getThreadRecords(threadId, ["runs"]).pipe(Effect.map(({ runs }) => runs)),
    ).pipe(Effect.mapError(unavailable));
    const own = yield* tickets.read(threadId).pipe(Effect.mapError(unavailable));
    if (own && (own.projectId !== projectId || isSwarmOpen(own))) return false;
    if (!asked) {
      // A follow-up can queue before the first run has even written its board.
      if (own) return false;
      const { runs } = yield* threads
        .getThreadRecords(threadId, ["runs"], {
          runStatuses: [...ThreadManagementService.ACTIVE_RUN_STATUSES, "queued"],
        })
        .pipe(Effect.mapError(unavailable));
      if (runs.length) return false;
    }
    const shared = yield* tickets.activeShared(projectId).pipe(Effect.mapError(unavailable));
    if (!shared || !isSwarmOpen(shared)) return true;
    const lead = yield* readThread(shared.threadId);
    return !isLive(lead, projectId) || (!shared.spec && lead.activeRunId === null);
  });

  const startsSwarm = Effect.fn("RoleService.startsSwarm")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
    text: string,
  ) {
    return (
      role.workspaceMode === "swarm" &&
      role.permissionMode !== "read-only" &&
      (yield* readSettings).features.swarm &&
      thread.interactionMode === "default" &&
      thread.design?.mode !== "design" &&
      (yield* canStartSwarm(role.projectId, thread.id, swarmRequest(text) !== undefined))
    );
  });

  /** The person chose a Swarm, so where one can't start nothing is sent. */
  const requireDesignSwarm = Effect.fn("RoleService.requireDesignSwarm")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
  ) {
    yield* requireSwarmBuilder(role, yield* readSettings);
    if (thread.interactionMode === "plan") {
      return yield* refuse(`${role.name}'s chat is in Plan mode. Turn it off, then retry.`);
    }
    if (!(yield* canStartSwarm(role.projectId, thread.id, true))) {
      return yield* refuse(
        "This project has an unfinished Swarm. Finish or cancel it, or dismiss this and implement the design directly.",
      );
    }
  });

  const send = Effect.fn("RoleService.send")(function* (
    role: ProjectRole,
    thread: OrchestrationV2ThreadShell,
    commandId: CommandId,
    handoff: RoleHandoff,
    sender: string,
    design: DesignSnapshot | null,
    hop: AutomaticHop | null,
  ) {
    const { projectId } = role;
    const noteIds = handoff.noteIds ?? [];
    // A note can go missing after it was cited, which must not block the message.
    const notes = yield* Effect.forEach(
      noteIds,
      (id) =>
        vault.read({ projectId, noteId: id }).pipe(
          Effect.map(({ note }) => ({ id, title: note.title })),
          Effect.orElseSucceed(() => ({ id, title: knowledgeCitation(id).slice(2, -2) })),
        ),
      { concurrency: 4 },
    );
    const threadId = thread.id;
    const message = {
      commandId,
      threadId,
      messageId: MessageId.make(`message:${commandId}`),
      text: handoffText(
        handoff,
        sender,
        role.autoRefreshMemory ? yield* reviewPrompt(role, thread) : null,
        design,
      ),
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    } as const;
    // Only the person's choice makes a Swarm build a design, never the role's mode or the summary.
    // Nobody approved an automatic handoff, so it never starts one.
    const swarm =
      design === null
        ? hop === null && (yield* startsSwarm(role, thread, handoff.summary))
        : handoff.designSwarm !== undefined;
    const autoDispatch =
      handoff.designSwarm !== "pause-after-spec" && !requestsDispatchHold(handoff.summary);
    // `sendToThread` carries no message context, which is what starts a Swarm.
    const delivery = swarm
      ? threads
          .dispatch({
            ...message,
            type: "message.dispatch",
            context: {
              version: 1,
              tickets: { autoDispatch },
              records: [],
            },
            ...(design === null ? {} : { implementDesign: design.id }),
            dispatchMode: { type: "queue_after_active" },
            explicitQueue: true,
          })
          .pipe(Effect.asVoid)
      : threads
          .sendToThread({
            ...message,
            projectId,
            mode: "queue",
            ...(design === null ? {} : { implementDesign: design.id }),
          })
          .pipe(Effect.asVoid);
    yield* delivery.pipe(
      Effect.provideService(MessageTargetCheck, {
        commandId,
        roleHandoff: {
          handoffId: handoff.id,
          origin: handoff.origin,
          sourceRoleId: handoff.sourceRoleId,
          sourceName: sender,
          sourceThreadId: handoff.threadId,
          summary: handoff.summary,
          notes,
          ...(handoff.designSnapshotId && { designSnapshotId: handoff.designSnapshotId }),
          ...(handoff.commitSha ? { commitSha: handoff.commitSha } : {}),
          ...(handoff.receiptId ? { receiptId: handoff.receiptId } : {}),
          ...(handoff.receiptLeadId ? { receiptLeadId: handoff.receiptLeadId } : {}),
          ...(handoff.receiptSpecVersion ? { receiptSpecVersion: handoff.receiptSpecVersion } : {}),
          ...(handoff.receiptLeadTitle ? { receiptLeadTitle: handoff.receiptLeadTitle } : {}),
          ...(hop === null ? {} : { autoApproved: true as const }),
        },
        valid: Effect.gen(function* () {
          // A turn can start while the design is copied.
          if (design !== null) yield* requireBuilderIdle(role, threadId);
          if (!(yield* isCurrentChat(role, threadId))) return false;
          return hop === null || (yield* mayHandOff(handoff, hop, threadId));
        }).pipe(Effect.orElseSucceed(() => false)),
      }),
      Effect.tapError((error) => Effect.logWarning("Role handoff delivery failed", error._tag)),
      Effect.catch((error) =>
        Effect.gen(function* () {
          // A send can fail after its message was saved.
          const receipt = yield* receiptOf(commandId);
          if (Option.isSome(receipt) && receipt.value.status === "accepted") return;
          if (design !== null) yield* requireBuilderIdle(role, threadId);
          return yield* refuse(
            error._tag === "OrchestratorRuntimeModeAboveCeilingError"
              ? error.message
              : `Could not send this handoff to ${role.name}. It still waits for your approval.`,
          );
        }),
      ),
    );
  });

  /** Never fails, so a sent handoff stays sent whatever happens to its sender's memory. */
  const remember = Effect.fn("RoleService.remember")(
    function* (handoff: RoleHandoff) {
      const { projectId, threadId } = handoff;
      const role = yield* store.forThread({ projectId, threadId });
      if (!role?.autoRefreshMemory || role.archived) return;
      yield* memory.capture({ role, threadId, trigger: "handoff", handoff });
    },
    Effect.ignoreCause({ log: true }),
  );

  /** Decides a handoff for a person, or sends it for the agent's turn in `hop`. Needs the lock. */
  const settle = Effect.fn("RoleService.settle")(function* (
    input: DecideRoleHandoffInput,
    hop: AutomaticHop | null,
  ) {
    const { projectId, threadId, handoffId, decision } = input;
    const handoff = yield* store.handoffForDecision(input);
    // Reporting success would hide that another recipient has the work.
    const sentElsewhere =
      decision === "approve" &&
      input.targetRoleId !== undefined &&
      input.targetRoleId !== handoff.targetRoleId;
    const alreadySent = () => refuse(`This handoff was already sent to @${handoff.targetRoleId}.`);
    if (handoff.status !== "pending") {
      if (handoff.status === "sent" && sentElsewhere) return yield* alreadySent();
      if (handoff.status === (decision === "approve" ? "sent" : "dismissed")) return handoff;
      return yield* refuse(`This handoff was already ${handoff.status}.`);
    }

    const { commandId, threadId: deliveredTo } = yield* findDelivery(handoff.id);
    if (deliveredTo) {
      yield* approveDesign(threadId, handoff.designSnapshotId);
      const recovered = yield* store
        .recoverDelivery(handoff, deliveredTo)
        .pipe(Effect.tap(remember));
      return sentElsewhere ? yield* alreadySent() : recovered;
    }
    // The summary can read the same while the commit, task or notes changed.
    if (input.expectedRevision !== undefined && input.expectedRevision !== handoff.revision) {
      return yield* refuse(RoleStore.REVISED_HANDOFF);
    }
    if (decision === "dismiss") return yield* store.decide(input, null);
    if (input.expectedSummary !== handoff.summary) {
      return yield* refuse("This handoff changed. Review its current summary before approving.");
    }
    // Older clients send neither field and can only approve the saved recipient.
    if (
      (input.targetRoleId !== undefined || input.expectedTargetRoleId !== undefined) &&
      input.expectedTargetRoleId !== handoff.targetRoleId
    ) {
      return yield* refuse(
        "This handoff's recipient changed. Review who it goes to before approving.",
      );
    }
    const targetRoleId = input.targetRoleId ?? handoff.targetRoleId;
    if (targetRoleId === handoff.sourceRoleId) {
      return yield* refuse("A role cannot hand off work to itself.");
    }

    const source = yield* readThread(threadId);
    if (source?.projectId !== projectId || source.deletedAt !== null) {
      return yield* refuse("The thread that proposed this handoff no longer exists.");
    }
    const { roles, bindings } = yield* store.team({ projectId });
    // A chat that moved to another machine is not listed.
    if (!bindings.some((binding) => binding.threadId === threadId)) {
      return yield* refuse("This chat moved to another machine. Dismiss this handoff here.");
    }
    const sender = roles.find(({ id }) => id === handoff.sourceRoleId);
    if (sender?.archived) {
      return yield* refuse(
        `${sender.name} is archived. Restore it to approve this handoff, or dismiss the handoff.`,
      );
    }
    if (handoff.receiptId)
      yield* checkReceipt(source, handoff.receiptId, handoff.receiptLeadId, handoff);
    const role = yield* requireRole(roles, targetRoleId);
    if (hop !== null) {
      const chat = role.primaryThreadId;
      if (
        !(yield* mayHandOff(handoff, hop, chat)) ||
        (chat !== null && (yield* isQueuePaused(chat)))
      ) {
        return yield* refuse("This handoff waits for approval.");
      }
    }
    const { designSnapshotId } = handoff;
    // The recipient, its card or the choice of recipient can have changed since the proposal.
    if (designSnapshotId !== undefined) yield* requireBuilder(role);
    const summary = input.summary ?? handoff.summary;
    const targetThreadId = yield* handoffChatFor(role);
    const target = yield* requireOpenChat(role, targetThreadId, "handoff");
    if (designSnapshotId !== undefined) yield* requireBuilderIdle(role, targetThreadId);
    if (handoff.designSwarm) yield* requireDesignSwarm(role, target);
    // Saved before the send, so recovery after a lost response keeps what went out and to whom.
    const deliver = Effect.gen(function* () {
      // An interrupted automatic send left its claim, but this one is the person's.
      if (hop === null) yield* store.releaseAutomatic(handoff);
      const approved =
        summary === handoff.summary && targetRoleId === handoff.targetRoleId
          ? handoff
          : yield* store.saveApproval(handoff, { summary, targetRoleId });
      const design =
        designSnapshotId === undefined
          ? null
          : yield* pictures
              .copySnapshot({
                sourceThreadId: threadId,
                targetThreadId,
                snapshotId: designSnapshotId,
              })
              .pipe(Effect.mapError(({ message }) => refuse(message)));
      yield* send(
        role,
        target,
        commandId,
        approved,
        sender?.name ?? handoff.sourceRoleId,
        design,
        hop,
      );
      yield* approveDesign(threadId, designSnapshotId);
    });
    // Opening the destination can take time. Exclude source edits from the check through dispatch.
    yield* handoff.receiptId
      ? tickets.withLeadLock(
          handoff.receiptLeadId ?? threadId,
          checkReceipt(source, handoff.receiptId, handoff.receiptLeadId, handoff).pipe(
            Effect.andThen(deliver),
          ),
        )
      : deliver;
    return yield* store
      .decide(
        { projectId, threadId, handoffId, decision, expectedRevision: handoff.revision ?? 1 },
        targetThreadId,
      )
      .pipe(Effect.tap(remember));
  });

  const decide = Effect.fn("RoleService.decide")(
    function* (input: DecideRoleHandoffInput) {
      return yield* settle(input, null);
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  /** Sends a claimed handoff. One that can't go out stays pending for a person. */
  const sendAutomatically = Effect.fn("RoleService.sendAutomatically")(
    function* (handoff: RoleHandoff, hop: AutomaticHop) {
      const { projectId, threadId, id: handoffId, summary, targetRoleId } = handoff;
      const approval = { projectId, threadId, handoffId, decision: "approve" as const };
      return yield* settle(
        { ...approval, expectedSummary: summary, expectedTargetRoleId: targetRoleId },
        hop,
      ).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* Effect.logInfo("Automatic handoff was not sent", { reason: error.message });
            const current = yield* store.handoffForDecision(approval);
            if (current.status !== "pending") return current;
            // The message can be out although saving that failed.
            const { threadId: deliveredTo } = yield* findDelivery(handoffId);
            return yield* deliveredTo
              ? store.recoverDelivery(current, deliveredTo).pipe(Effect.tap(remember))
              : store.releaseAutomatic(current);
          }),
        ),
      );
    },
    Effect.uninterruptible,
    (effect, { projectId }) => locks.withLock(projectId, effect),
  );

  /** False while the chat runs a turn the room does not show, or one that files would cut short. */
  const canJoinTurn = Effect.fn("RoleService.canJoinTurn")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
    hasFiles: boolean,
  ) {
    const { bindings } = yield* store.team({ projectId });
    const binding = bindings.find((candidate) => candidate.threadId === threadId);
    if (!binding) return false;
    const active = yield* threads
      .getThreadRecords(threadId, ["runs", "providerThreads", "providerSessions"], {
        runStatuses: [...ThreadManagementService.ACTIVE_RUN_STATUSES],
      })
      .pipe(Effect.mapError(unreadable));
    const { runs } = active;
    if (runs.length === 0) return true;
    const refusesFiles = (run: OrchestrationV2Run) =>
      providerTurnCapabilities(active, run)?.activeSteeringAcceptsAttachments === false;
    if (hasFiles && runs.some(refusesFiles)) return false;
    const { messages } = yield* threads
      .getThreadRecords(threadId, ["messages"], {
        messageRunIds: runs.map(({ id }) => id),
        messageRoles: ["user"],
      })
      .pipe(Effect.mapError(unreadable));
    return runs.every((run) =>
      StudioDispatch.isRoomTurn(
        binding,
        run,
        messages.filter(({ runId }) => runId === run.id),
      ),
    );
  });

  const studioSend = Effect.fn("RoleService.studioSend")(
    function* (input: StudioSendInput) {
      const { projectId, attachments = [] } = input;
      yield* StudioDispatch.requireStudio(yield* readSettings);
      const { commandId, threadId: deliveredTo } = yield* StudioDispatch.findStudioDelivery(
        receipts,
        input,
      );
      if (deliveredTo) return deliveredTo;
      const { roles } = yield* store.team({ projectId });
      const recipient = StudioDispatch.studioRecipient(roles, input);
      if ("error" in recipient) {
        return yield* refuse(StudioDispatch.RECIPIENT_PROBLEMS[recipient.error]);
      }
      const { text } = recipient;
      const role = yield* requireRole(roles, recipient.role.id);
      const noteIds = yield* StudioDispatch.checkStudioNotes(vault, projectId, input.noteIds ?? []);
      yield* StudioDispatch.checkStudioAttachments(attachments);
      const { threadId, modelSelection } = yield* studioChatFor(role);
      const thread = yield* requireOpenChat(role, threadId, "message");
      const swarm = yield* startsSwarm(role, thread, text);
      // A Swarm belongs to its own turn, and a changed provider must not cut the running one short.
      const steer =
        input.delivery === "steer" &&
        !swarm &&
        thread.modelSelection.instanceId === modelSelection.instanceId &&
        (yield* canJoinTurn(projectId, threadId, attachments.length > 0));
      yield* ThreadMessageIntake.dispatchCommand(
        {
          type: "message.dispatch",
          commandId,
          threadId,
          messageId: MessageId.make(`message:${commandId}`),
          text,
          modelSelection,
          attachments,
          createdBy: "user",
          creationSource: "web",
          ...(swarm || noteIds.length > 0
            ? {
                context: {
                  version: 1,
                  ...(swarm ? { tickets: { autoDispatch: !requestsDispatchHold(text) } } : {}),
                  ...(noteIds.length > 0 ? { knowledge: { include: noteIds, exclude: [] } } : {}),
                  records: [],
                },
              }
            : {}),
          // `auto` queues a post that the running turn cannot take.
          ...(steer
            ? { dispatchMode: { type: "start_immediately" }, deliveryIntent: "auto" }
            : { dispatchMode: { type: "queue_after_active" }, explicitQueue: true }),
        },
        // Intake asks this only about edits to a queued message.
        { managesProviders: false },
      ).pipe(
        Effect.provide(intake),
        Effect.provideService(MessageTargetCheck, {
          commandId,
          valid: isCurrentChat(role, threadId).pipe(Effect.orElseSucceed(() => false)),
        }),
        Effect.tapError((error) => Effect.logWarning("Studio message failed", error._tag)),
        Effect.catch((error) =>
          Effect.gen(function* () {
            // A send can fail after its message was saved.
            const receipt = yield* receiptOf(commandId);
            if (Option.isSome(receipt) && receipt.value.status === "accepted") return;
            return yield* refuse(
              error._tag === "OrchestratorRuntimeModeAboveCeilingError" ||
                error._tag === "AttachmentClaimError"
                ? error.message
                : error._tag === "ThreadManagementProviderInstanceDisabledError"
                  ? `${role.name}'s provider is off for this project. Choose another model.`
                  : `Could not send this message to ${role.name}. Retry.`,
            );
          }),
        ),
      );
      return threadId;
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
  );

  const recordStop = Effect.fn("RoleService.recordStop")(function* ({
    projectId,
    threadId,
    expectedLatestRunId: expected,
  }: StudioStopInput) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (threadId === undefined) return yield* store.recordStop({ projectId, at: now });
    if (expected === undefined) return yield* store.recordStop({ projectId, threadId, at: now });
    const thread = yield* readThread(threadId);
    if (thread?.latestRunId === expected) {
      return yield* store.recordStop({ projectId, threadId, at: now });
    }
    // The person saw an older turn, so a newer one keeps its right to hand off.
    const { runs } = yield* threads
      .getThreadRecords(threadId, ["runs"], { runIds: [expected] })
      .pipe(Effect.mapError(unreadable));
    const shown = runs.find(({ id }) => id === expected);
    if (!shown) return;
    const at = DateTime.toEpochMillis(shown.startedAt ?? shown.requestedAt);
    yield* store.recordStop({ projectId, threadId, at });
  });

  const studioStop = Effect.fn("RoleService.studioStop")(function* (input: StudioStopInput) {
    // Saved before waiting for the lock, so a handoff already being sent there sees the stop.
    yield* recordStop(input);
    yield* locks.withLock(
      input.projectId,
      // Again for a turn that started during the wait.
      recordStop(input).pipe(Effect.andThen(stopStudio({ input, store, threads }))),
    );
  }, Effect.uninterruptible);

  const refreshMemory = Effect.fn("RoleService.refreshMemory")(function* ({
    projectId,
    threadId,
  }: RoleThreadRef) {
    const thread = yield* readThread(threadId);
    const role = yield* store.forThread({ projectId, threadId });
    if (!role || !isLive(thread, projectId)) {
      return yield* refuse("Open one of this role's threads first.");
    }
    if (role.archived) return yield* refuse("This role is archived. Restore it first.");
    // A pass can wait on a model, so it must not hold the project's lock.
    return yield* memory.refresh({ role, threadId, trigger: "manual" });
  });

  return RoleService.of({
    save,
    archive,
    open,
    resetChat,
    restoreChat,
    propose,
    decide,
    refreshMemory,
    refresh: Effect.fn("RoleService.refresh")(function* (input) {
      yield* refreshMemory(input);
    }),
    studioChanges: studio.changes,
    studioSend,
    studioStop,
  });
});

export const layer = Layer.effect(RoleService, make).pipe(Layer.provide(ThreadMoveLock.layer));
