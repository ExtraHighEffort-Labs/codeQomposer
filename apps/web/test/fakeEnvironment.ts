// An in-process environment for app render scenarios: a fetch stub for its HTTP API and a
// session that answers the shell, thread and config subscriptions from fixtures. Other RPCs
// stay pending so nothing retries on timers. Everything above the wire is the app's own.
import {
  type AuthEnvironmentScope,
  AuthStandardClientScopes,
  EnvironmentId,
  EventId,
  ExecutionEnvironmentDescriptor,
  MessageId,
  NodeId,
  OrchestrationV2DispatchCommandError,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ServerConfig,
  type ServerConfigStreamEvent,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  WsRpcGroup,
  type VcsStatusStreamEvent,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2Command,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type TerminalMetadataStreamEvent,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import type {
  ConnectionAttemptError,
  ConnectionCatalogEntry,
  EnvironmentConnectionLease,
  RouteCheck,
} from "@t3tools/client-runtime/connection";
// The package entry loads the driver, whose mock waits for this file.
import { ConnectionTransientError } from "../../../packages/client-runtime/src/connection/model";
import type { WsRpcProtocolClient } from "@t3tools/client-runtime/rpc";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { APP_VERSION } from "~/branding";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { RpcSchema } from "effect/rpc";

export const ENVIRONMENT_ID = EnvironmentId.make("environment-render");
export const PROJECT_ID = ProjectId.make("project-render");
const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
// After the last visit, so the wake is unseen.
const WOKE_AT = DateTime.makeUnsafe("2026-03-17T20:12:28.000Z");

const descriptor = {
  environmentId: ENVIRONMENT_ID,
  label: "Render scenarios",
  platform: { os: "linux", arch: "x64" },
  // A matching version, since a mismatch adds an update banner a typical user never sees.
  serverVersion: APP_VERSION,
  orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
  capabilities: {
    repositoryIdentity: true,
    sideChats: true,
    freshContext: true,
    worktreeLaunchWithoutBaseRef: true,
    fileAttachments: { maxUploadBytes: 10_000_000 },
    threadStop: true,
  },
};
const auth = {
  policy: "loopback-browser",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "t3_session",
};

const readyProvider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<{ readonly slug: string; readonly name: string }>,
) => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-03-17T19:12:28.000Z",
  models: models.map((model) => ({ ...model, isCustom: false, capabilities: null })),
});
export const CODEX_PROVIDER = readyProvider(CODEX, "codex", [
  { slug: "gpt-5.4", name: "GPT-5.4" },
  { slug: "gpt-5.5", name: "GPT-5.5" },
]);
export const CLAUDE_PROVIDER = {
  ...readyProvider("claudeAgent", "claudeAgent", [
    { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
  ]),
  slashCommands: [{ name: "compact" }],
};

const decodeServerConfig = Schema.decodeUnknownSync(ServerConfig);
const makeServerConfig = (
  providers: ReadonlyArray<unknown>,
  supportsIssues = false,
  settings: Record<string, unknown> = {},
  scratchWorkspaceRoot?: string,
  capabilities: Record<string, boolean> = {},
): ServerConfig => ({
  ...decodeServerConfig({
    environment: {
      ...descriptor,
      capabilities: { ...descriptor.capabilities, issues: supportsIssues, ...capabilities },
    },
    auth,
    cwd: "/workspace/render",
    ...(scratchWorkspaceRoot !== undefined ? { scratchWorkspaceRoot } : {}),
    keybindingsConfigPath: "/workspace/.t3/keybindings.json",
    keybindings: [],
    issues: [],
    providers,
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/.t3/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings,
    threadSnapshotPagination: true,
    threadResumeCompletionMarker: true,
    shellResumeCompletionMarker: true,
  }),
  keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
});
let baseServerConfig = makeServerConfig([CODEX_PROVIDER]);
// A server only leaves threads out of the shell when it serves their families.
const serverConfig = (): ServerConfig =>
  threads.some((thread) => thread.olderSettled)
    ? { ...baseServerConfig, shellThreadFamilies: true }
    : baseServerConfig;

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "render",
  workspaceRoot: "/workspace/render",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-03-17T19:12:28.000Z",
  updatedAt: "2026-03-17T19:12:28.000Z",
};

const base = (threadId: ThreadId, runId: RunId, id: string, ordinal: number) => ({
  id: TurnItemId.make(id),
  threadId,
  runId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});

function userItem(threadId: ThreadId, runId: RunId, id: string, ordinal: number, text: string) {
  return {
    ...base(threadId, runId, id, ordinal),
    type: "user_message",
    messageId: MessageId.make(id),
    text,
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
  } satisfies OrchestrationV2TurnItem;
}

export function assistantItem(
  threadId: ThreadId,
  runId: RunId,
  id: string,
  ordinal: number,
  text: string,
  streaming = false,
) {
  return {
    ...base(threadId, runId, id, ordinal),
    type: "assistant_message",
    messageId: MessageId.make(id),
    text,
    streaming,
    ...(streaming ? { status: "running" as const, completedAt: null } : {}),
  } satisfies OrchestrationV2TurnItem;
}

function run(
  threadId: ThreadId,
  id: RunId,
  ordinal: number,
  userMessageId: string,
  modelSelection: ModelSelection = MODEL,
) {
  return {
    id,
    threadId,
    ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(userMessageId),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: AT,
    startedAt: AT,
    completedAt: AT,
    checkpointId: null,
    contextHandoffId: null,
  } satisfies OrchestrationV2Run;
}

export interface FakeThread {
  readonly projectId?: ProjectId;
  /** Makes this a side chat of that thread. */
  readonly sideChatOf?: ThreadId;
  /** Makes this a subagent the provider started under that thread, which takes no messages. */
  readonly providerSubagentOf?: ThreadId;
  /** Makes this an older settled thread the shell leaves out; only its family read returns it. */
  readonly olderSettled?: true;
  readonly archived?: true;
  readonly worktreePath?: string;
  /** Makes this a thread whose snooze has ended, which the sidebar marks Woke until it is visited. */
  readonly woke?: true;
  /** Makes this a thread deleted on the server: the shell leaves it out and its detail says so. */
  readonly deleted?: true;
  readonly id: ThreadId;
  readonly title: string;
  /** Defaults to GPT-5.4 on Codex. */
  readonly modelSelection?: ModelSelection;
  /** The first is the thread's active provider thread. */
  readonly providerThreads?: ReadonlyArray<OrchestrationV2ProviderThread>;
  readonly design?: OrchestrationV2ThreadShell["design"];
  readonly issues?: OrchestrationV2ThreadShell["issues"];
  readonly pullRequests?: OrchestrationV2ThreadShell["pullRequests"];
  /** Makes this a thread a linked environment's agent started, delegated from that thread. */
  readonly linkOrigin?: OrchestrationV2ThreadShell["linkOrigin"];
  readonly delegatedFrom?: OrchestrationV2ThreadShell["delegatedFrom"];
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly runtimeRequests?: OrchestrationV2ThreadProjection["runtimeRequests"];
  readonly subagents?: OrchestrationV2ThreadProjection["subagents"];
  readonly messages?: OrchestrationV2ThreadProjection["messages"];
  /** The shell reports the first pending runtime request, as a server's does for the sidebar. */
  readonly shellRequest?: true;
  /** The shell reports the latest run as the one at work, whose turn Stop ends. */
  readonly shellRunning?: true;
  /** Subagents the shell reports at work, which can outlive the turn that started them. */
  readonly runningSubagentCount?: number;
}

/** A thread of `turns` user prompts, each answered in markdown with a list and inline code. */
export function threadWithHistory(
  name: string,
  turns: number,
  modelSelection: ModelSelection = MODEL,
): FakeThread {
  const id = ThreadId.make(name);
  const runs: OrchestrationV2Run[] = [];
  const items: OrchestrationV2TurnItem[] = [];
  for (let turn = 0; turn < turns; turn++) {
    const runId = RunId.make(`${name}-run-${turn}`);
    runs.push(run(id, runId, turn + 1, `${name}-user-${turn}`, modelSelection));
    items.push(
      userItem(id, runId, `${name}-user-${turn}`, turn * 2, `${name}: question ${turn}`),
      assistantItem(
        id,
        runId,
        `${name}-assistant-${turn}`,
        turn * 2 + 1,
        `Answer ${turn} for ${name}.\n\n- checked \`Sidebar.tsx\`\n- ran the tests\n\n` +
          "The width is now `clamp(next, MIN_WIDTH, MAX_WIDTH)`, so the layout no longer jumps.",
      ),
    );
  }
  return { id, title: `Thread ${name}`, modelSelection, runs, items };
}

/** A one-turn thread whose agent waits on an answer to one question. */
export function threadWithQuestion(name: string, question: string): FakeThread {
  const thread = threadWithHistory(name, 1);
  const requestId = RuntimeRequestId.make(`${name}-request`);
  return {
    ...thread,
    items: [
      ...thread.items,
      {
        ...base(thread.id, RunId.make(`${name}-run-0`), `${name}-question`, 2),
        type: "user_input_request",
        requestId,
        responseMode: "message",
        questions: [
          {
            id: "choice",
            header: "Choice",
            question,
            required: true,
            allowCustomAnswer: false,
            options: [{ label: "Continue", value: "continue", description: "Resume work" }],
          },
        ],
      },
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make(`${name}-node`),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: AT,
        resolvedAt: null,
      },
    ],
  };
}

function pendingRequestOf(thread: FakeThread): OrchestrationV2ThreadShell["pendingRuntimeRequest"] {
  const request = thread.shellRequest
    ? thread.runtimeRequests?.find((candidate) => candidate.status === "pending")
    : undefined;
  return request ? { id: request.id, kind: request.kind, createdAt: request.createdAt } : null;
}

const parentOf = (thread: FakeThread) => thread.sideChatOf ?? thread.providerSubagentOf;

function shellOf(thread: FakeThread): OrchestrationV2ThreadShell {
  const latest = thread.runs.at(-1);
  const failedItem =
    latest?.status === "failed"
      ? thread.items.findLast(
          (item) =>
            item.runId === latest.id &&
            item.nodeId === latest.rootNodeId &&
            item.parentItemId === null &&
            item.type === "error",
        )
      : undefined;
  const modelSelection = thread.modelSelection ?? MODEL;
  return {
    id: thread.id,
    projectId: thread.projectId ?? PROJECT_ID,
    title: thread.title,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: thread.worktreePath ?? null,
    activeProviderThreadId: thread.providerThreads?.[0]?.id ?? null,
    ...(thread.design === undefined ? {} : { design: thread.design }),
    ...(thread.issues === undefined ? {} : { issues: thread.issues }),
    ...(thread.pullRequests === undefined ? {} : { pullRequests: thread.pullRequests }),
    ...(thread.linkOrigin === undefined ? {} : { linkOrigin: thread.linkOrigin }),
    ...(thread.delegatedFrom === undefined ? {} : { delegatedFrom: thread.delegatedFrom }),
    lineage: {
      rootThreadId: parentOf(thread) ?? thread.id,
      parentThreadId: parentOf(thread) ?? null,
      relationshipToParent: thread.providerSubagentOf ? "subagent" : null,
      ...(thread.sideChatOf ? { sideChat: true } : {}),
    },
    forkedFrom: null,
    createdBy: thread.providerSubagentOf ? "agent" : "user",
    creationSource: thread.providerSubagentOf ? "provider" : "web",
    latestRunId: latest?.id ?? null,
    activeRunId: thread.shellRunning ? (latest?.id ?? null) : null,
    // Idle reads as waiting on the user, which shows a per-second duration in the sidebar.
    status: thread.shellRunning
      ? "running"
      : latest?.status === "failed"
        ? "failed"
        : latest
          ? "completed"
          : "idle",
    ...(latest?.status === "failed" ? { latestRunCompletedAt: latest.completedAt } : {}),
    ...(failedItem?.type === "error" ? { lastErrorClass: failedItem.failure.class } : {}),
    ...(thread.runningSubagentCount === undefined
      ? {}
      : { runningSubagentCount: thread.runningSubagentCount }),
    pendingRuntimeRequest: pendingRequestOf(thread),
    latestVisibleMessage: null,
    latestUserMessageAt: AT,
    hasActionableProposedPlan: false,
    itemCount: thread.items.length,
    visibleItemCount: thread.items.length,
    createdAt: AT,
    updatedAt: AT,
    archivedAt: null,
    settledOverride: thread.olderSettled ? "settled" : null,
    settledAt: thread.olderSettled ? AT : null,
    lastVisitedAt: AT,
    deletedAt: null,
    ...(thread.woke ? { snoozedAt: AT, snoozedUntil: WOKE_AT } : {}),
  };
}

function projectionOf(thread: FakeThread): OrchestrationV2ThreadProjection {
  const shell = shellOf(thread);
  const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = thread.items.map(
    (item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: thread.id,
      sourceItemId: item.id,
      item,
    }),
  );
  return {
    thread: {
      id: shell.id,
      projectId: shell.projectId,
      title: shell.title,
      providerInstanceId: shell.providerInstanceId,
      modelSelection: shell.modelSelection,
      runtimeMode: shell.runtimeMode,
      interactionMode: shell.interactionMode,
      branch: shell.branch,
      worktreePath: shell.worktreePath,
      activeProviderThreadId: shell.activeProviderThreadId,
      lineage: shell.lineage,
      forkedFrom: null,
      ...(shell.design === undefined ? {} : { design: shell.design }),
      ...(shell.linkOrigin === undefined ? {} : { linkOrigin: shell.linkOrigin }),
      ...(shell.delegatedFrom === undefined ? {} : { delegatedFrom: shell.delegatedFrom }),
      createdBy: shell.createdBy,
      creationSource: shell.creationSource,
      createdAt: AT,
      updatedAt: AT,
      archivedAt: thread.archived ? AT : null,
      settledOverride: shell.settledOverride,
      settledAt: shell.settledAt,
      lastVisitedAt: AT,
      deletedAt: thread.deleted ? AT : null,
    },
    runs: [...thread.runs],
    attempts: [],
    nodes: [],
    subagents: [...(thread.subagents ?? [])],
    providerSessions: [],
    providerThreads: [...(thread.providerThreads ?? [])],
    providerTurns: [],
    runtimeRequests: [...(thread.runtimeRequests ?? [])],
    messages: [...(thread.messages ?? [])],
    plans: [],
    turnItems: [...thread.items],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems,
    updatedAt: AT,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Keyed by thread id: a live thread subscription's queue, for pushing events to it.
const threadSubscribers = new Map<string, Queue.Queue<OrchestrationV2ThreadStreamItem>>();
let terminalMetadataSubscriber: Queue.Queue<TerminalMetadataStreamEvent> | null = null;
let shellSubscriber: Queue.Queue<OrchestrationV2ShellStreamItem> | null = null;
const configSubscribers = new Set<Queue.Queue<ServerConfigStreamEvent>>();
let threads: ReadonlyArray<FakeThread> = [];
let dispatched: OrchestrationV2Command[] = [];
let acceptCommands = false;
let projects: ReadonlyArray<OrchestrationProjectShell> = [project];
let holdCommand: (command: OrchestrationV2Command) => boolean = () => false;
/** Thread ids the server has never had: subscribing fails and the snapshot is not found. */
let missingThreadIds: ReadonlyArray<string> = [];
let failingThreadIds: ReadonlySet<string> = new Set();
let pendingDispatches: Array<{
  readonly command: OrchestrationV2Command;
  readonly reply: Deferred.Deferred<never, OrchestrationV2DispatchCommandError>;
}> = [];
let sequence = 1;
const configSnapshot = () => ({
  version: 1 as const,
  type: "snapshot" as const,
  config: serverConfig(),
});
const shellSnapshot = (): OrchestrationV2ShellStreamItem => ({
  kind: "snapshot",
  snapshot: {
    schemaVersion: 1,
    snapshotSequence: sequence,
    projects,
    threads: threads
      .filter((thread) => !thread.olderSettled && !thread.archived && !thread.deleted)
      .map(shellOf),
    archivedThreads: [],
  },
});
const publishSnapshots = () => {
  for (const subscriber of configSubscribers) {
    Effect.runSync(Queue.offer(subscriber, configSnapshot()));
  }
  if (shellSubscriber !== null) {
    sequence += 1;
    Effect.runSync(Queue.offerAll(shellSubscriber, [shellSnapshot(), { kind: "synchronized" }]));
  }
};
const subscribeConfig = () =>
  subscribe<ServerConfigStreamEvent>([configSnapshot()], (queue) => {
    configSubscribers.add(queue);
    return () => {
      configSubscribers.delete(queue);
    };
  });
let vcsStatusSubscriber: Queue.Queue<VcsStatusStreamEvent> | null = null;

const subscribe = <A>(first: ReadonlyArray<A>, register?: (queue: Queue.Queue<A>) => () => void) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<A>();
      yield* Queue.offerAll(queue, first);
      if (register) {
        const unregister = register(queue);
        yield* Effect.addFinalizer(() => Effect.sync(unregister));
      }
      return Stream.fromQueue(queue);
    }),
  );

const handlers: Record<string, (input: never) => unknown> = {
  // Recorded, and accepted only when the scenario asks, since a pending command holds every
  // later command on its thread. Accepted commands' events never arrive.
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
    Effect.suspend(() => {
      dispatched.push(command);
      if (acceptCommands && !holdCommand(command)) {
        if (command.type !== "thread.fork" || shellSubscriber === null)
          return Effect.succeed({ sequence: sequence + 1 });
        const fork: FakeThread = {
          id: command.targetThreadId,
          title: command.title ?? (command.sideChat ? "Side chat" : "Fork"),
          ...(command.sideChat ? { sideChatOf: command.sourceThreadId } : {}),
          runs: [],
          items: [],
        };
        threads = [...threads, fork];
        sequence += 1;
        return Queue.offer(shellSubscriber, {
          kind: "thread.updated",
          sequence,
          location: "active",
          thread: shellOf(fork),
        }).pipe(Effect.as({ sequence }));
      }
      const reply = Deferred.makeUnsafe<never, OrchestrationV2DispatchCommandError>();
      pendingDispatches.push({ command, reply });
      return Deferred.await(reply);
    }),
  [WS_METHODS.subscribeTerminalMetadata]: () =>
    subscribe<TerminalMetadataStreamEvent>([{ type: "snapshot", terminals: [] }], (queue) => {
      terminalMetadataSubscriber = queue;
      return () => {
        if (terminalMetadataSubscriber === queue) terminalMetadataSubscriber = null;
      };
    }),
  [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: () =>
    Effect.succeed({
      schemaVersion: 1,
      snapshotSequence: sequence,
      projects,
      threads: threads
        .filter((thread) => thread.archived)
        .map((thread) => ({ ...shellOf(thread), archivedAt: AT })),
    }),
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
    subscribe<OrchestrationV2ShellStreamItem>(
      [shellSnapshot(), { kind: "synchronized" }],
      (queue) => {
        shellSubscriber = queue;
        return () => {
          if (shellSubscriber === queue) shellSubscriber = null;
        };
      },
    ),
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: { readonly threadId: ThreadId }) => {
    const thread = threads.find((candidate) => candidate.id === input.threadId);
    if (!thread && missingThreadIds.includes(input.threadId)) {
      return Stream.die(new Error(`Thread ${input.threadId} was not found`));
    }
    if (failingThreadIds.has(input.threadId)) {
      return Stream.die(new Error(`Thread ${input.threadId} could not be read`));
    }
    if (!thread) return Stream.never;
    return subscribe<OrchestrationV2ThreadStreamItem>(
      [
        { kind: "snapshot", snapshotSequence: sequence, projection: projectionOf(thread) },
        { kind: "synchronized" },
      ],
      (queue) => {
        threadSubscribers.set(thread.id, queue);

        // A replaced subscription closes after its successor registers.
        return () => {
          if (threadSubscribers.get(thread.id) === queue) threadSubscribers.delete(thread.id);
        };
      },
    );
  },
  [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: (input: { readonly threadId: ThreadId }) => {
    const rootOf = (thread: FakeThread) => parentOf(thread) ?? thread.id;
    const requested = threads.find((candidate) => candidate.id === input.threadId);
    return Effect.succeed({
      snapshotSequence: sequence,
      threads: requested
        ? threads.filter((thread) => rootOf(thread) === rootOf(requested)).map(shellOf)
        : [],
    });
  },
  [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: (input: {
    readonly threadIds: ReadonlyArray<ThreadId>;
  }) =>
    Effect.succeed(
      Object.fromEntries(
        threads.flatMap(({ id, title }) => (input.threadIds.includes(id) ? [[id, title]] : [])),
      ),
    ),
  [WS_METHODS.subscribeVcsStatus]: () =>
    subscribe<VcsStatusStreamEvent>([], (queue) => {
      vcsStatusSubscriber = queue;
      return () => {
        if (vcsStatusSubscriber === queue) vcsStatusSubscriber = null;
      };
    }),
  [WS_METHODS.subscribeServerConfig]: subscribeConfig,
};

// Unanswered calls stay pending, like a server that has not replied yet.
const client = new Proxy(handlers, {
  get: (target, method: string) =>
    target[method] ??
    (() => {
      const rpc = WsRpcGroup.requests.get(method);
      return rpc && RpcSchema.isStreamSchema(rpc.successSchema) ? Stream.never : Effect.never;
    }),
});

let connectionLost = Deferred.makeUnsafe<never, ConnectionAttemptError>();
let connectionBack: Deferred.Deferred<void> | null = null;

const session: EnvironmentConnectionLease["session"] = {
  client: client as unknown as WsRpcProtocolClient,
  initialConfig: Effect.sync(serverConfig),
  subscribeServerConfig: subscribeConfig,
  ready: Effect.void,
  probe: Effect.void,
  inboundFrames: Effect.succeed(0),
  awaitingReply: Effect.succeed(false),
  closed: Effect.suspend(() => Deferred.await(connectionLost)),
};

/** Stands in for client-runtime's ConnectionDriver: every connection opens the session above. */
export const fakeDriver = {
  connect: (
    entry: ConnectionCatalogEntry,
  ): Effect.Effect<EnvironmentConnectionLease, ConnectionAttemptError, Scope.Scope> =>
    // Like the real driver, a connection is not up until its session is ready.
    Effect.suspend(() =>
      connectionBack === null ? session.ready : Deferred.await(connectionBack),
    ).pipe(
      Effect.as({
        prepared: {
          environmentId: ENVIRONMENT_ID,
          label: descriptor.label,
          httpBaseUrl: window.location.origin,
          socketUrl: window.location.origin.replace(/^http/, "ws"),
          httpAuthorization: null,
          target: entry.target,
        },
        session,
        refusedRouteIds: [],
      }),
    ),
  preflight: () => Effect.succeed(true),
  checkHost: () => Effect.succeed<RouteCheck>("unchecked"),
};
export type FakeDriver = typeof fakeDriver;

const realFetch = globalThis.fetch;
// The app polls for its environment from import, before a test installs one. Hold that
// first discovery until then, so it neither asks the dev server nor waits for the next poll.
let releaseFirstDiscovery = () => {};
const firstInstall = new Promise<void>((resolve) => (releaseFirstDiscovery = resolve));
globalThis.fetch = (input, init) =>
  new URL(input instanceof Request ? input.url : String(input), window.location.href).pathname ===
  "/.well-known/t3/environment"
    ? firstInstall.then(() => globalThis.fetch(input, init))
    : realFetch(input, init);
const encodedDescriptor = Schema.encodeSync(ExecutionEnvironmentDescriptor)(
  Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor)(descriptor),
);

/** Serves the environment's HTTP API and these threads until disposed. */
export function installFakeEnvironment(
  fixtures: ReadonlyArray<FakeThread>,
  options?: {
    readonly acceptCommands?: boolean;
    readonly keybindings?: ResolvedKeybindingsConfig;
    readonly threadFind?: boolean;
    readonly extraProjects?: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "title">>;
    /** Starts as a new profile, with no project until `emitProject`. */
    readonly noProjects?: boolean;
    /** Where the server keeps the project behind "No project". */
    readonly scratchWorkspaceRoot?: string;
    /** Commands left unanswered even when accepting, until `rejectPendingCommand`. */
    readonly holdCommand?: (command: OrchestrationV2Command) => boolean;
    readonly providers?: ReadonlyArray<unknown>;
    /** Server settings the environment reports, such as project workflow defaults. */
    readonly settings?: Record<string, unknown>;
    /** Capabilities the server has besides the defaults, such as planning. */
    readonly capabilities?: Record<string, boolean>;
    /** What this client may do there. Defaults to a standard client's scopes. */
    readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
    /** Thread ids the server has never had, as a link to a deleted conversation finds. */
    readonly missingThreadIds?: ReadonlyArray<string>;
    /** Thread ids whose detail the server fails to read, while the set holds them. */
    readonly failingThreadIds?: ReadonlySet<string>;
    /** Answers an HTTP request before the defaults; `undefined` leaves it to them. */
    readonly http?: (url: URL, init: RequestInit | undefined) => Response | undefined;
  },
): Disposable {
  threads = fixtures;
  baseServerConfig = {
    ...makeServerConfig(
      options?.providers ?? [CODEX_PROVIDER],
      fixtures.some((thread) => (thread.issues?.length ?? 0) > 0),
      options?.settings,
      options?.scratchWorkspaceRoot,
      options?.capabilities,
    ),
    keybindings: options?.keybindings ?? DEFAULT_RESOLVED_KEYBINDINGS,
    ...(options?.threadFind ? { threadFind: true } : {}),
  };
  dispatched = [];
  acceptCommands = options?.acceptCommands === true;
  projects = [
    ...(options?.noProjects ? [] : [project]),
    ...(options?.extraProjects ?? []).map((extra) => ({
      ...project,
      ...extra,
      workspaceRoot: `/workspace/${extra.title}`,
    })),
  ];
  publishSnapshots();
  holdCommand = options?.holdCommand ?? (() => false);
  missingThreadIds = options?.missingThreadIds ?? [];
  failingThreadIds = options?.failingThreadIds ?? new Set();
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.origin !== window.location.origin) return realFetch(input, init);
    const answered = options?.http?.(url, init);
    if (answered) return answered;
    if (url.pathname === "/.well-known/t3/environment") return json(encodedDescriptor);
    // A server whose Plans were never used: nothing to list, and no saved plan.
    if (url.pathname === "/api/orchestration/planned-tasks/attention") return json({ items: [] });
    if (url.pathname === "/api/orchestration/planned-tasks") {
      return json({ _tag: "PlanConflict", message: "Unknown plan revision" }, 409);
    }
    if (url.pathname === "/api/auth/session") {
      return json({
        authenticated: true,
        auth,
        scopes: options?.scopes ?? AuthStandardClientScopes,
        sessionMethod: "browser-session-cookie",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    }
    // A conversation the server never had answers as the real server does.
    const snapshotOf = /^\/api\/orchestration\/threads\/([^/]+)(?:\/bounded)?$/.exec(url.pathname);
    if (snapshotOf && missingThreadIds.includes(decodeURIComponent(snapshotOf[1]!))) {
      return json(
        {
          _tag: "EnvironmentResourceNotFoundError",
          code: "not_found",
          reason: "thread_not_found",
          traceId: "trace-fake",
        },
        404,
      );
    }
    if (snapshotOf && failingThreadIds.has(decodeURIComponent(snapshotOf[1]!))) {
      return json(
        {
          _tag: "EnvironmentInternalError",
          code: "internal_error",
          reason: "orchestration_thread_snapshot_failed",
          traceId: "trace-fake",
        },
        500,
      );
    }
    // Snapshot endpoints fall back to the socket, which serves the same fixtures.
    if (/^\/(api|oauth|\.well-known)\//.test(url.pathname)) return json({}, 404);
    return realFetch(input, init);
  };
  releaseFirstDiscovery();
  return {
    [Symbol.dispose]: () => {
      globalThis.fetch = realFetch;
      threads = [];
      baseServerConfig = makeServerConfig([CODEX_PROVIDER]);
      dispatched = [];
      acceptCommands = false;
      projects = [project];
      holdCommand = () => false;
      missingThreadIds = [];
      failingThreadIds = new Set();
      pendingDispatches = [];
      publishSnapshots();
    },
  };
}

/** Answers the oldest unanswered command with the server's rejection. */
export async function rejectPendingCommand(message: string): Promise<void> {
  const pending = pendingDispatches.shift();
  if (!pending) throw new Error("No pending command");
  await Effect.runPromise(
    Deferred.fail(
      pending.reply,
      new OrchestrationV2DispatchCommandError({
        commandId: pending.command.commandId,
        commandType: pending.command.type,
        message,
      }),
    ),
  );
}

/** Commands the app dispatched to the environment, oldest first. */
export function dispatchedCommands(): ReadonlyArray<OrchestrationV2Command> {
  return dispatched;
}

type ThreadEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>["event"];

/** Answers one RPC method with `handler` until disposed. */
export function answerRpc(method: string, handler: (input: never) => unknown): Disposable {
  const previous = handlers[method];
  handlers[method] = handler;
  return {
    [Symbol.dispose]: () => {
      if (previous) handlers[method] = previous;
      else delete handlers[method];
    },
  };
}

/** Drops the connection and holds every reconnect until disposed. */
export function disconnect(): Disposable {
  const lost = connectionLost;
  const back = Deferred.makeUnsafe<void>();
  connectionLost = Deferred.makeUnsafe();
  connectionBack = back;
  Deferred.doneUnsafe(
    lost,
    Effect.fail(new ConnectionTransientError({ reason: "transport", detail: "Connection lost" })),
  );
  return {
    [Symbol.dispose]: () => {
      connectionBack = null;
      Deferred.doneUnsafe(back, Effect.void);
    },
  };
}

/** Whether the app holds a live subscription to the thread, so events reach it. */
export function isThreadSubscribed(threadId: ThreadId): boolean {
  return threadSubscribers.has(threadId);
}

export async function emitThreadShell(thread: FakeThread): Promise<void> {
  if (!shellSubscriber) throw new Error("No live shell subscription");
  threads = threads.map((previous) => (previous.id === thread.id ? thread : previous));
  sequence += 1;
  await Effect.runPromise(
    Queue.offer(shellSubscriber, {
      kind: "thread.updated",
      sequence,
      location: "active",
      thread: shellOf(thread),
    }),
  );
}

/** Replaces the providers, as a refresh does, until disposed. */
export function emitProviders(next: ReadonlyArray<unknown>): Disposable {
  const push = (config: ServerConfig) => {
    baseServerConfig = config;
    for (const queue of configSubscribers) {
      Queue.offerUnsafe(queue, {
        version: 1,
        type: "providerStatuses",
        payload: { providers: config.providers },
      });
    }
  };
  const previous = baseServerConfig;
  push({ ...previous, providers: makeServerConfig(next).providers });
  return { [Symbol.dispose]: () => push(previous) };
}

/** Replaces the server settings, as the host tells its clients after a save. */
export function emitServerSettings(settings: ServerConfig["settings"]): void {
  baseServerConfig = { ...baseServerConfig, settings };
  for (const queue of configSubscribers) {
    Queue.offerUnsafe(queue, { version: 1, type: "settingsUpdated", payload: { settings } });
  }
}

/** Adds a project, as when the server creates one. */
export async function emitProject(
  added: Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot">,
): Promise<void> {
  if (!shellSubscriber) throw new Error("No live shell subscription");
  const shell = { ...project, ...added };
  projects = [...projects, shell];
  sequence += 1;
  await Effect.runPromise(
    Queue.offer(shellSubscriber, { kind: "project.updated", sequence, project: shell }),
  );
}

/** Deletes a conversation, as when the server deletes it: its row goes and its own feed says so. */
export async function emitThreadDeleted(threadId: ThreadId): Promise<void> {
  if (!shellSubscriber) throw new Error("No live shell subscription");
  const thread = threads.find((candidate) => candidate.id === threadId);
  if (!thread) throw new Error(`No thread ${threadId}`);
  threads = threads.filter((candidate) => candidate !== thread);
  if (threadSubscribers.has(threadId)) {
    await emitThreadEvent(threadId, {
      type: "thread.deleted",
      payload: { ...projectionOf(thread).thread, deletedAt: AT },
    });
  }
  sequence += 1;
  await Effect.runPromise(
    Queue.offer(shellSubscriber, {
      kind: "thread.removed",
      sequence,
      location: "active",
      threadId,
    }),
  );
}

export async function emitProjectRemoved(projectId: ProjectId): Promise<void> {
  if (!shellSubscriber) throw new Error("No live shell subscription");
  projects = projects.filter((candidate) => candidate.id !== projectId);
  sequence += 1;
  await Effect.runPromise(
    Queue.offer(shellSubscriber, { kind: "project.removed", sequence, projectId }),
  );
}

/** Delivers one domain event, such as a run or turn-item update, to the thread's subscription. */
export async function emitThreadEvent(
  threadId: ThreadId,
  event: Pick<ThreadEvent, "type" | "payload">,
): Promise<void> {
  const queue = threadSubscribers.get(threadId);
  if (!queue) throw new Error(`No live subscription for ${threadId}`);
  sequence += 1;
  await Effect.runPromise(
    Queue.offer(queue, {
      kind: "event",
      sequence,
      event: { ...event, id: EventId.make(`event-${sequence}`), threadId, occurredAt: AT },
    } as OrchestrationV2ThreadStreamItem),
  );
}

export function runningRun(threadId: ThreadId, id: string, ordinal: number, userMessageId: string) {
  return {
    ...run(threadId, RunId.make(id), ordinal, userMessageId),
    status: "running" as const,
    completedAt: null,
  };
}

export { userItem };

export async function emitVcsStatus(event: VcsStatusStreamEvent): Promise<void> {
  if (vcsStatusSubscriber === null) throw new Error("No VCS status subscription");
  await Effect.runPromise(Queue.offer(vcsStatusSubscriber, event));
}
