import {
  NonNegativeInt,
  ProjectId,
  ThreadId,
  ToolGuideError,
  type ToolGuideAccess,
  type ToolGuideAnswerInput,
  type ToolGuideApplyInput,
  type ToolGuideApproval,
  type ToolGuideEvent,
  type ToolGuideEventKind,
  type ToolGuideRule,
  type ToolGuideServer,
  type ToolGuideSnapshot,
  type ToolGuideTarget,
  type ToolGuideTestInput,
  type ToolGuideTestResult,
  type ToolGuideTool,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { type McpSchema, Tool } from "effect/ai";

import * as ServerConfig from "../config.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { isDesigning } from "./designTurn.ts";
import * as GuideProviders from "./GuideProviders.ts";
import * as McpToolExposure from "./McpToolExposure.ts";
import {
  canCaptureKnowledge,
  isDesignTicketChild,
  McpInvocationContext,
} from "./McpInvocationContext.ts";
import { TicketsToolkit } from "./toolkits/tickets/tools.ts";
import { TEAM_READ_TOOL, TICKET_CHILD_TOOLS } from "@t3tools/provider-core/server/mcpSession";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import { DesignToolkit } from "./toolkits/design/tools.ts";
import { DeviceScreenshotToolkit, DeviceStandardToolkit } from "./toolkits/device/tools.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit } from "./toolkits/html/tools.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import { KnowledgeToolkit } from "./toolkits/knowledge/tools.ts";
import { MessageToolkit } from "./toolkits/message/tools.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import { PreviewToolkit } from "./toolkits/preview/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import { RolesToolkit } from "./toolkits/roles/tools.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { ThreadWorkToolkit } from "./toolkits/work/tools.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";

const STORE_FILENAME = "tool-guide.json";
const MAX_EVENTS_PER_PROJECT = 200;
const MAX_PENDING_APPROVALS = 100;
const MAX_THREAD_PROJECT_CACHE = 1_000;
const MAX_DETAIL_CHARS = 240;
const MAX_TOOL_NAME_CHARS = 128;
const MAX_DESCRIPTION_CHARS = 2_000;
const MAX_CHANGES_PER_APPLY = 500;
const DEFAULT_APPROVAL_TIMEOUT = Duration.minutes(5);
const PROVIDER_SERVER_PREFIX = "provider:";
const OTHER_SERVER_ID = "app:other";
const OTHER_SERVER_NAME = "Other app tools";

const StoredRule = Schema.Literals(["ask", "off"]);
type StoredRule = typeof StoredRule.Type;

const StoredEvent = Schema.Struct({
  id: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  at: Schema.String,
  tool: Schema.String,
  kind: Schema.Literals(["rule", "test", "allow", "ask", "off", "deny"]),
  detail: Schema.String,
});

const StoredProject = Schema.Struct({
  revision: NonNegativeInt,
  rules: Schema.Record(Schema.String, StoredRule),
  events: Schema.Array(StoredEvent),
});

const StoredFile = Schema.Struct({
  version: Schema.Literal(1),
  projects: Schema.Record(Schema.String, StoredProject),
});

type StoredFile = typeof StoredFile.Type;

interface MutableProjectState {
  revision: number;
  rules: Map<string, StoredRule>;
  events: Array<ToolGuideEvent>;
}

interface PendingEntry {
  readonly id: string;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly tool: string;
  readonly at: string;
  readonly deferred: Deferred.Deferred<boolean>;
  settled: boolean;
  approved: boolean | undefined;
}

export interface ToolGuideRegisteredTool {
  readonly tool: McpSchema.Tool;
  readonly annotations: Context.Context<never>;
}

export interface ToolGuideMcpSource {
  readonly tools: () => ReadonlyArray<ToolGuideRegisteredTool>;
  readonly announceListChanged: () => Effect.Effect<void>;
}

export type ToolGuideCallDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: "off" | "denied" | "timeout" | "unavailable" | "designing";
    };

export const designTurnRefusal = (toolName: string) =>
  `${toolName} is off during a Design turn, which changes only the design. Continue with the design tools. The user builds a design in the project by choosing Implement.`;

export interface ToolGuideOptions {
  readonly approvalTimeout?: Duration.Input;
}

interface ToolkitWithTools {
  readonly tools: Readonly<Record<string, Tool.Any>>;
}

interface GroupDefinition {
  readonly id: string;
  readonly name: string;
  readonly toolkits: ReadonlyArray<ToolkitWithTools>;
}

const TOOL_GROUPS: ReadonlyArray<GroupDefinition> = [
  {
    id: "app:issues-prs",
    name: "Issues and pull requests",
    toolkits: [IssuesToolkit, PullRequestsToolkit],
  },
  {
    id: "app:preview",
    name: "Preview",
    toolkits: [PreviewToolkit, PreviewControlsToolkit],
  },
  {
    id: "app:devices",
    name: "Devices",
    toolkits: [DeviceStandardToolkit, DeviceScreenshotToolkit],
  },
  {
    id: "app:design",
    name: "Design",
    toolkits: [DesignToolkit],
  },
  {
    id: "app:knowledge",
    name: "Knowledge",
    toolkits: [KnowledgeToolkit],
  },
  {
    id: "app:tickets",
    name: "Swarm",
    toolkits: [TicketsToolkit],
  },
  {
    id: "app:roles",
    name: "Agent Team",
    toolkits: [RolesToolkit],
  },
  {
    id: "app:html",
    name: "HTML output",
    toolkits: [HtmlRenderToolkit, HtmlPreviewToolkit],
  },
  {
    id: "app:work",
    name: "Tasks and threads",
    toolkits: [
      OrchestratorToolkit,
      ThreadToolkit,
      MessageToolkit,
      ThreadWorkToolkit,
      AttachmentToolkit,
    ],
  },
  {
    id: "app:projects",
    name: "Projects and worktrees",
    toolkits: [ProjectToolkit, WorktreeToolkit],
  },
  {
    id: "app:environment",
    name: "Environment and theme",
    toolkits: [EnvironmentToolkit, ThemeToolkit],
  },
];

interface RawToolEntry {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly access: ToolGuideAccess;
}

const GROUP_BY_TOOL = new Map<string, { readonly id: string; readonly name: string }>();
const GROUP_ORDER = new Map<string, number>();

for (const [index, group] of TOOL_GROUPS.entries()) {
  GROUP_ORDER.set(group.id, index);
  for (const toolkit of group.toolkits) {
    for (const tool of Object.values(toolkit.tools)) {
      GROUP_BY_TOOL.set(tool.name, { id: group.id, name: group.name });
    }
  }
}
GROUP_ORDER.set(OTHER_SERVER_ID, TOOL_GROUPS.length);

// Strip control characters and bound lengths before storing or returning audit strings.
const sanitizeText = (value: string, max: number): string => {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    } else {
      out += " ";
    }
  }
  const normalized = out.replaceAll(/\s+/gu, " ").trim();
  return normalized.length <= max ? normalized : `${normalized.slice(0, max - 1)}…`;
};

const humanizeToolName = (name: string): string => {
  const cleaned = name.replace(/^t3_/u, "").replaceAll("_", " ").trim();
  return cleaned.length === 0 ? name : `${cleaned[0]!.toUpperCase()}${cleaned.slice(1)}`;
};

const accessFromAnnotations = (
  annotations: Context.Context<never>,
  mcpAnnotations?: McpSchema.Tool["annotations"],
): ToolGuideAccess => {
  const readOnly = Context.getOption(annotations, Tool.Readonly);
  if (Option.isSome(readOnly)) {
    return readOnly.value ? "read" : "write";
  }
  const destructive = Context.getOption(annotations, Tool.Destructive);
  if (Option.isSome(destructive) && destructive.value) {
    return "write";
  }
  if (mcpAnnotations?.readOnlyHint === true) return "read";
  if (mcpAnnotations?.destructiveHint === true) return "write";
  if (mcpAnnotations?.readOnlyHint === false) return "write";
  return "unknown";
};

const rawFromToolkitTool = (tool: Tool.Any): RawToolEntry => ({
  name: tool.name,
  title: sanitizeText(
    Option.getOrUndefined(Context.getOption(tool.annotations, Tool.Title)) ??
      humanizeToolName(tool.name),
    MAX_TOOL_NAME_CHARS,
  ),
  description: sanitizeText(Tool.getDescription(tool) ?? "", MAX_DESCRIPTION_CHARS),
  access: accessFromAnnotations(tool.annotations),
});

const rawFromRegisteredTool = (entry: ToolGuideRegisteredTool): RawToolEntry => ({
  name: entry.tool.name,
  title: sanitizeText(
    Option.getOrUndefined(Context.getOption(entry.annotations, Tool.Title)) ??
      entry.tool.annotations?.title ??
      humanizeToolName(entry.tool.name),
    MAX_TOOL_NAME_CHARS,
  ),
  description: sanitizeText(entry.tool.description ?? "", MAX_DESCRIPTION_CHARS),
  access: accessFromAnnotations(entry.annotations, entry.tool.annotations),
});

const toolkitFallbackEntries = (): ReadonlyArray<RawToolEntry> => {
  const entries = new Map<string, RawToolEntry>();
  for (const group of TOOL_GROUPS) {
    for (const toolkit of group.toolkits) {
      for (const tool of Object.values(toolkit.tools)) {
        if (!McpToolExposure.isExposureTool(tool.name) && !entries.has(tool.name)) {
          entries.set(tool.name, rawFromToolkitTool(tool));
        }
      }
    }
  }
  return [...entries.values()];
};

const groupManagedTools = (
  entries: ReadonlyArray<RawToolEntry>,
  rules: ReadonlyMap<string, StoredRule>,
): ReadonlyArray<ToolGuideServer> => {
  const grouped = new Map<
    string,
    { readonly id: string; readonly name: string; readonly tools: Array<ToolGuideTool> }
  >();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (McpToolExposure.isExposureTool(entry.name) || seen.has(entry.name)) continue;
    seen.add(entry.name);
    const group = GROUP_BY_TOOL.get(entry.name) ?? { id: OTHER_SERVER_ID, name: OTHER_SERVER_NAME };
    let bucket = grouped.get(group.id);
    if (bucket === undefined) {
      bucket = { id: group.id, name: group.name, tools: [] };
      grouped.set(group.id, bucket);
    }
    bucket.tools.push({
      name: entry.name,
      title: entry.title,
      description: entry.description,
      access: entry.access,
      rule: rules.get(entry.name) ?? "allow",
    });
  }
  return [...grouped.values()]
    .sort((left, right) => (GROUP_ORDER.get(left.id) ?? 999) - (GROUP_ORDER.get(right.id) ?? 999))
    .map((group) => ({
      id: group.id,
      name: group.name,
      account: null,
      status: "connected" as const,
      managed: true,
      tools: group.tools.sort((left, right) => left.name.localeCompare(right.name)),
    }));
};

const sanitizeProviderServers = (
  servers: ReadonlyArray<ToolGuideServer>,
): ReadonlyArray<ToolGuideServer> =>
  servers
    .filter((server) => server.id.startsWith(PROVIDER_SERVER_PREFIX))
    .map((server) => ({
      ...server,
      managed: false,
    }));

const encodeStoredFile = Schema.encodeSync(Schema.fromJsonString(StoredFile));
const decodeStoredFile = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredFile));

const serializeProjects = (projects: ReadonlyMap<ProjectId, MutableProjectState>): StoredFile => {
  const record: Record<string, typeof StoredProject.Type> = {};
  for (const [projectId, state] of projects) {
    const rules: Record<string, StoredRule> = {};
    for (const [tool, rule] of state.rules) {
      rules[tool] = rule;
    }
    record[projectId] = {
      revision: state.revision,
      rules,
      events: state.events.slice(0, MAX_EVENTS_PER_PROJECT),
    };
  }
  return { version: 1, projects: record };
};

const deserializeProjects = (file: StoredFile): Map<ProjectId, MutableProjectState> => {
  const projects = new Map<ProjectId, MutableProjectState>();
  for (const [projectId, state] of Object.entries(file.projects)) {
    projects.set(ProjectId.make(projectId), {
      revision: state.revision,
      rules: new Map(Object.entries(state.rules)),
      events: state.events.slice(0, MAX_EVENTS_PER_PROJECT),
    });
  }
  return projects;
};

const toProjectSnapshot = (state: MutableProjectState | undefined): MutableProjectState => ({
  revision: state?.revision ?? 0,
  rules: new Map(state?.rules ?? []),
  events: [...(state?.events ?? [])],
});

const emptyProjectState = (): MutableProjectState => ({
  revision: 0,
  rules: new Map(),
  events: [],
});

const isRuleChangeToOrFromOff = (previous: ToolGuideRule, next: ToolGuideRule): boolean =>
  previous !== next && (previous === "off" || next === "off");

export class ToolGuide extends Context.Service<
  ToolGuide,
  {
    readonly list: (input: ToolGuideTarget) => Effect.Effect<ToolGuideSnapshot, ToolGuideError>;
    readonly apply: (
      input: ToolGuideApplyInput,
    ) => Effect.Effect<ToolGuideSnapshot, ToolGuideError>;
    readonly test: (
      input: ToolGuideTestInput,
    ) => Effect.Effect<ToolGuideTestResult, ToolGuideError>;
    readonly answer: (input: ToolGuideAnswerInput) => Effect.Effect<void, ToolGuideError>;
    readonly registerMcpServer: (source: ToolGuideMcpSource) => Effect.Effect<() => void>;
    readonly isToolHidden: (threadId: ThreadId, tool: string) => Effect.Effect<boolean>;
    readonly filterVisibleTools: <T extends { readonly name: string }>(
      threadId: ThreadId,
      tools: ReadonlyArray<T>,
    ) => Effect.Effect<ReadonlyArray<T>>;
    readonly authorizeCall: (input: {
      readonly threadId: ThreadId;
      readonly tool: string;
      /** The tool's own read-only annotation. */
      readonly readOnly: boolean;
    }) => Effect.Effect<ToolGuideCallDecision>;
  }
>()("t3/mcp/ToolGuide") {}

const failWith =
  (detail: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((cause) => Effect.logDebug("Tool guide storage failed", { detail, cause })),
      Effect.mapError(() => new ToolGuideError({ detail })),
    );

const makeWithOptions = Effect.fn("ToolGuide.make")(function* (options: ToolGuideOptions = {}) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const sessionManager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const storePath = path.join(config.stateDir, STORE_FILENAME);
  const approvalTimeout = options.approvalTimeout ?? DEFAULT_APPROVAL_TIMEOUT;

  const stateSemaphore = yield* Semaphore.make(1);
  const pending = new Map<string, PendingEntry>();
  const threadProjectCache = new Map<ThreadId, ProjectId>();
  let activeSource: ToolGuideMcpSource | undefined;
  let projects: Map<ProjectId, MutableProjectState> | undefined;
  let loadError: ToolGuideError | undefined;
  let loadWarningLogged = false;

  const readManagedEntries = (): ReadonlyArray<RawToolEntry> =>
    activeSource === undefined
      ? toolkitFallbackEntries()
      : activeSource.tools().map(rawFromRegisteredTool);

  const ensureLoadedUnsafe = Effect.fnUntraced(function* () {
    if (projects !== undefined) return projects;
    if (loadError !== undefined) return yield* loadError;
    const exists = yield* fileSystem
      .exists(storePath)
      .pipe(failWith("Could not access tool guide storage."));
    if (!exists) {
      projects = new Map();
      return projects;
    }
    const raw = yield* fileSystem
      .readFileString(storePath)
      .pipe(failWith("Could not read tool guide storage."));
    const decoded = yield* decodeStoredFile(raw).pipe(
      failWith("Stored tool guide rules could not be parsed."),
    );
    projects = deserializeProjects(decoded);
    return projects;
  });

  const ensureLoaded = stateSemaphore.withPermits(1)(
    ensureLoadedUnsafe().pipe(
      Effect.tapError((error) => {
        loadError = error;
        if (loadWarningLogged) return Effect.void;
        loadWarningLogged = true;
        return Effect.logWarning("tool guide failed to load stored rules", {
          detail: error.detail,
        });
      }),
    ),
  );

  const persistUnsafe = Effect.fnUntraced(function* (
    nextProjects: ReadonlyMap<ProjectId, MutableProjectState>,
  ) {
    const encoded = encodeStoredFile(serializeProjects(nextProjects));
    const unique = yield* random.uuidV4();
    const tempPath = `${storePath}.${unique}.tmp`;
    yield* fileSystem
      .makeDirectory(config.stateDir, { recursive: true })
      .pipe(failWith("Could not prepare tool guide storage."));
    yield* fileSystem.writeFileString(tempPath, encoded).pipe(
      Effect.andThen(fileSystem.rename(tempPath, storePath)),
      Effect.tapError(() => fileSystem.remove(tempPath).pipe(Effect.ignoreCause)),
      Effect.mapError(() => new ToolGuideError({ detail: "Could not persist tool guide state." })),
    );
  });

  const getOrCreateProject = (
    map: Map<ProjectId, MutableProjectState>,
    projectId: ProjectId,
  ): MutableProjectState => {
    let state = map.get(projectId);
    if (state === undefined) {
      state = emptyProjectState();
      map.set(projectId, state);
    }
    return state;
  };

  const resolveProjectForThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const cached = threadProjectCache.get(threadId);
    if (cached !== undefined) {
      threadProjectCache.delete(threadId);
      threadProjectCache.set(threadId, cached);
      return cached;
    }
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (shell === null) return undefined;
    threadProjectCache.set(threadId, shell.projectId);
    for (const oldest of threadProjectCache.keys()) {
      if (threadProjectCache.size <= MAX_THREAD_PROJECT_CACHE) break;
      threadProjectCache.delete(oldest);
    }
    return shell.projectId;
  });

  const assertThreadInProject = Effect.fnUntraced(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const resolved = yield* resolveProjectForThread(threadId);
    if (resolved === undefined || resolved !== projectId) {
      return yield* new ToolGuideError({
        detail: "Thread does not belong to the requested project.",
      });
    }
  });

  const formatIsoMillis = (millis: number): string =>
    DateTime.formatIso(DateTime.makeUnsafe(millis));

  const createEvent = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId | null;
    readonly tool: string;
    readonly kind: ToolGuideEventKind;
    readonly detail: string;
  }): Effect.fn.Return<ToolGuideEvent> {
    const [id, now] = yield* Effect.all([random.uuidV4(), Clock.currentTimeMillis]);
    return {
      id,
      threadId: input.threadId,
      at: formatIsoMillis(now),
      tool: sanitizeText(input.tool, MAX_TOOL_NAME_CHARS),
      kind: input.kind,
      detail: sanitizeText(input.detail, MAX_DETAIL_CHARS),
    };
  });

  const recordAuditEvent = Effect.fnUntraced(function* (
    projectId: ProjectId,
    input: {
      readonly threadId: ThreadId | null;
      readonly tool: string;
      readonly kind: ToolGuideEventKind;
      readonly detail: string;
    },
  ) {
    const event = yield* createEvent(input);
    yield* stateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const map = yield* ensureLoadedUnsafe();
        const current = getOrCreateProject(map, projectId);
        const nextEvents = [event, ...current.events].slice(0, MAX_EVENTS_PER_PROJECT);
        const nextMap = new Map(map);
        nextMap.set(projectId, {
          revision: current.revision,
          rules: new Map(current.rules),
          events: nextEvents,
        });
        yield* persistUnsafe(nextMap);
        current.events = nextEvents;
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("tool guide failed to persist audit event", {
            kind: input.kind,
            detail: error.detail,
          }),
        ),
      ),
    );
  });

  const pendingForProject = (projectId: ProjectId): ReadonlyArray<ToolGuideApproval> =>
    [...pending.values()]
      .filter((entry) => entry.projectId === projectId)
      .map((entry) => ({
        id: entry.id,
        threadId: entry.threadId,
        tool: entry.tool,
        at: entry.at,
      }));

  const readProviderServers = (threadId: ThreadId) =>
    GuideProviders.guideProviderServers(threadId).pipe(
      Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, sessionManager),
      Effect.map(sanitizeProviderServers),
    );

  const buildSnapshot = (
    projectId: ProjectId,
    threadId: ThreadId,
    projectState: MutableProjectState | undefined,
    providerServers: ReadonlyArray<ToolGuideServer>,
  ): ToolGuideSnapshot => {
    const rules = projectState?.rules ?? new Map<string, StoredRule>();
    const managedServers = groupManagedTools(readManagedEntries(), rules);
    const events = (projectState?.events ?? []).filter(
      (event) => event.threadId === null || event.threadId === threadId,
    );
    return {
      servers: [...managedServers, ...providerServers],
      revision: String(projectState?.revision ?? 0),
      events,
      pending: pendingForProject(projectId).filter((entry) => entry.threadId === threadId),
    };
  };

  const list = Effect.fn("ToolGuide.list")(function* (
    input: ToolGuideTarget,
  ): Effect.fn.Return<ToolGuideSnapshot, ToolGuideError> {
    yield* assertThreadInProject(input.projectId, input.threadId);
    if (input.onlyPending) {
      return {
        servers: [],
        revision: "",
        events: [],
        pending: pendingForProject(input.projectId).filter(
          (entry) => entry.threadId === input.threadId,
        ),
      };
    }
    const [map, providerServers] = yield* Effect.all([
      ensureLoaded,
      readProviderServers(input.threadId),
    ]);
    const projectState = map.get(input.projectId);
    return buildSnapshot(
      input.projectId,
      input.threadId,
      projectState === undefined ? undefined : toProjectSnapshot(projectState),
      providerServers,
    );
  });

  const apply = Effect.fn("ToolGuide.apply")(function* (
    input: ToolGuideApplyInput,
  ): Effect.fn.Return<ToolGuideSnapshot, ToolGuideError> {
    yield* assertThreadInProject(input.projectId, input.threadId);
    if (input.serverId.startsWith(PROVIDER_SERVER_PREFIX)) {
      return yield* new ToolGuideError({
        detail: "External provider server rules are read-only.",
      });
    }
    if (input.changes.length > MAX_CHANGES_PER_APPLY) {
      return yield* new ToolGuideError({ detail: "Too many rule changes in one request." });
    }
    const dedupedChanges = new Map<string, ToolGuideRule>();
    for (const change of input.changes) {
      dedupedChanges.set(change.tool, change.rule);
    }

    const [updatedProject, visibilityChanged] = yield* stateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const map = yield* ensureLoadedUnsafe().pipe(
          Effect.tapError((error) => {
            loadError = error;
            return Effect.void;
          }),
        );
        const current = map.get(input.projectId);
        const currentRevision = current?.revision ?? 0;
        if (String(currentRevision) !== input.revision) {
          return yield* new ToolGuideError({
            detail: "Tool rules are out of date. Reload and try again.",
          });
        }
        const managedServers = groupManagedTools(
          readManagedEntries(),
          current?.rules ?? new Map<string, StoredRule>(),
        );
        const targetServer = managedServers.find((server) => server.id === input.serverId);
        if (targetServer === undefined) {
          return yield* new ToolGuideError({ detail: "Server was not found." });
        }
        const serverTools = new Set(targetServer.tools.map((tool) => tool.name));
        for (const toolName of dedupedChanges.keys()) {
          if (!serverTools.has(toolName)) {
            return yield* new ToolGuideError({
              detail: `Tool ${sanitizeText(toolName, MAX_TOOL_NAME_CHARS)} does not belong to this server.`,
            });
          }
        }

        const nextRules = new Map(current?.rules ?? []);
        const ruleEvents: Array<ToolGuideEvent> = [];
        let listVisibilityChanged = false;
        for (const [toolName, nextRule] of dedupedChanges) {
          const previousRule: ToolGuideRule = nextRules.get(toolName) ?? "allow";
          if (previousRule === nextRule) continue;
          if (nextRule === "allow") {
            nextRules.delete(toolName);
          } else {
            nextRules.set(toolName, nextRule);
          }
          if (isRuleChangeToOrFromOff(previousRule, nextRule)) {
            listVisibilityChanged = true;
          }
          ruleEvents.push(
            yield* createEvent({
              threadId: null,
              tool: toolName,
              kind: "rule",
              detail: `Changed from ${previousRule} to ${nextRule}.`,
            }),
          );
        }

        if (ruleEvents.length === 0) {
          return [toProjectSnapshot(current), false] as const;
        }

        const nextProject: MutableProjectState = {
          revision: currentRevision + 1,
          rules: nextRules,
          events: [...ruleEvents.reverse(), ...(current?.events ?? [])].slice(
            0,
            MAX_EVENTS_PER_PROJECT,
          ),
        };
        const nextMap = new Map(map);
        nextMap.set(input.projectId, nextProject);
        yield* persistUnsafe(nextMap);
        map.set(input.projectId, nextProject);
        return [toProjectSnapshot(nextProject), listVisibilityChanged] as const;
      }),
    );

    if (visibilityChanged && activeSource !== undefined) {
      yield* activeSource.announceListChanged().pipe(Effect.ignoreCause);
    }
    const providerServers = yield* readProviderServers(input.threadId);
    return buildSnapshot(input.projectId, input.threadId, updatedProject, providerServers);
  });

  const test = Effect.fn("ToolGuide.test")(function* (
    input: ToolGuideTestInput,
  ): Effect.fn.Return<ToolGuideTestResult, ToolGuideError> {
    yield* assertThreadInProject(input.projectId, input.threadId);
    const startedAt = yield* Clock.currentTimeMillis;
    let result: Omit<ToolGuideTestResult, "at" | "durationMs">;

    if (input.serverId.startsWith(PROVIDER_SERVER_PREFIX)) {
      const providerServers = yield* readProviderServers(input.threadId);
      const target = providerServers.find((server) => server.id === input.serverId);
      if (target === undefined) {
        result = {
          ok: false,
          count: 0,
          detail: "No active provider session reported this server.",
        };
      } else {
        const ok = target.status === "connected";
        const count = target.tools.length;
        result = {
          ok,
          count,
          detail: ok
            ? `Listed ${count} tools from active session without dispatching.`
            : target.status === "auth"
              ? "Server needs authentication."
              : "Server is unavailable.",
        };
      }
    } else {
      const map = yield* ensureLoaded;
      const managedServers = groupManagedTools(
        readManagedEntries(),
        map.get(input.projectId)?.rules ?? new Map<string, StoredRule>(),
      );
      const target = managedServers.find((server) => server.id === input.serverId);
      if (target === undefined) {
        result = {
          ok: false,
          count: 0,
          detail: "Server is not registered on this host.",
        };
      } else {
        const count = target.tools.length;
        result = {
          ok: target.status === "connected",
          count,
          detail: `Verified ${count} registered tools without dispatching.`,
        };
      }
    }

    const endedAt = yield* Clock.currentTimeMillis;
    const testResult: ToolGuideTestResult = {
      ...result,
      at: formatIsoMillis(endedAt),
      durationMs: Math.max(0, endedAt - startedAt),
    };
    yield* recordAuditEvent(input.projectId, {
      threadId: input.threadId,
      tool: input.serverId,
      kind: "test",
      detail: testResult.detail,
    });
    return testResult;
  });

  const answer = Effect.fn("ToolGuide.answer")(function* (
    input: ToolGuideAnswerInput,
  ): Effect.fn.Return<void, ToolGuideError> {
    yield* assertThreadInProject(input.projectId, input.threadId);
    const entry = pending.get(input.id);
    if (
      entry === undefined ||
      entry.projectId !== input.projectId ||
      entry.threadId !== input.threadId ||
      entry.settled
    ) {
      return yield* new ToolGuideError({ detail: "Approval request is no longer pending." });
    }
    entry.settled = true;
    entry.approved = input.allow;
    pending.delete(input.id);
    const settled = yield* Deferred.succeed(entry.deferred, input.allow);
    if (!settled) {
      return yield* new ToolGuideError({ detail: "Approval request was already answered." });
    }
    yield* recordAuditEvent(entry.projectId, {
      threadId: entry.threadId,
      tool: entry.tool,
      kind: input.allow ? "allow" : "deny",
      detail: input.allow ? "Approved once." : "Denied.",
    });
  });

  const registerMcpServer = (source: ToolGuideMcpSource) =>
    Effect.sync(() => {
      activeSource = source;
      return () => {
        if (activeSource === source) {
          activeSource = undefined;
        }
      };
    });

  // Untraced: runs once per tool during tools/list without waiting or emitting events.
  const isToolHidden = Effect.fnUntraced(function* (threadId: ThreadId, tool: string) {
    if (McpToolExposure.isExposureTool(tool)) return false;
    const projectId = yield* resolveProjectForThread(threadId);
    if (projectId === undefined) return false;
    const loaded = yield* ensureLoaded.pipe(Effect.option);
    if (Option.isNone(loaded)) return true;
    return loaded.value.get(projectId)?.rules.get(tool) === "off";
  });

  // Untraced: runs once per tool_search request using a single project lookup.
  const filterVisibleTools = Effect.fnUntraced(function* <T extends { readonly name: string }>(
    threadId: ThreadId,
    tools: ReadonlyArray<T>,
  ): Effect.fn.Return<ReadonlyArray<T>> {
    const projectId = yield* resolveProjectForThread(threadId);
    if (projectId === undefined) return tools;
    const loaded = yield* ensureLoaded.pipe(Effect.option);
    if (Option.isNone(loaded)) return [];
    const rules = loaded.value.get(projectId)?.rules;
    if (rules === undefined || rules.size === 0) return tools;
    return tools.filter(
      (tool) => McpToolExposure.isExposureTool(tool.name) || rules.get(tool.name) !== "off",
    );
  });

  const authorizeCall = Effect.fn("ToolGuide.authorizeCall")(function* (input: {
    readonly threadId: ThreadId;
    readonly tool: string;
    readonly readOnly: boolean;
  }): Effect.fn.Return<ToolGuideCallDecision> {
    if (McpToolExposure.isExposureTool(input.tool)) return { allowed: true };
    if (!input.readOnly && (yield* isDesigning(threads, input.threadId))) {
      const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
      if (scope?.thread?.threadId !== input.threadId) {
        return { allowed: false, reason: "designing" };
      }
      const report =
        isDesignTicketChild(scope) && TICKET_CHILD_TOOLS.some((name) => name === input.tool);
      const capture =
        input.tool === "knowledge_capture" &&
        scope.knowledgeWrite === "capture" &&
        canCaptureKnowledge(scope);
      // It only messages a teammate, and waits for a person unless Auto-collaborate is on.
      const propose =
        input.tool === "role_propose_handoff" &&
        scope.roles === "propose" &&
        !scope.thread.subagent;
      // Not marked read-only because a read can acknowledge a task. A limited one never does.
      const teamRead =
        input.tool === TEAM_READ_TOOL &&
        scope.teamReadsOnly === true &&
        scope.roles !== undefined &&
        !scope.thread.subagent;
      if (!report && !capture && !propose && !teamRead) {
        return { allowed: false, reason: "designing" };
      }
    }
    const projectId = yield* resolveProjectForThread(input.threadId);
    if (projectId === undefined) return { allowed: true };
    const loaded = yield* ensureLoaded.pipe(Effect.option);
    if (Option.isNone(loaded)) return { allowed: false, reason: "unavailable" };
    const rule: ToolGuideRule = loaded.value.get(projectId)?.rules.get(input.tool) ?? "allow";
    if (rule === "allow") return { allowed: true };
    if (rule === "off") {
      yield* recordAuditEvent(projectId, {
        threadId: input.threadId,
        tool: input.tool,
        kind: "off",
        detail: "Blocked because rule is off.",
      });
      return { allowed: false, reason: "off" };
    }

    if (pending.size >= MAX_PENDING_APPROVALS) {
      yield* recordAuditEvent(projectId, {
        threadId: input.threadId,
        tool: input.tool,
        kind: "deny",
        detail: "Too many pending approvals.",
      });
      return { allowed: false, reason: "denied" };
    }

    const [id, now, deferred] = yield* Effect.all([
      random.uuidV4(),
      Clock.currentTimeMillis,
      Deferred.make<boolean>(),
    ]);
    const entry: PendingEntry = {
      id,
      projectId,
      threadId: input.threadId,
      tool: sanitizeText(input.tool, MAX_TOOL_NAME_CHARS),
      at: formatIsoMillis(now),
      deferred,
      settled: false,
      approved: undefined,
    };
    pending.set(id, entry);
    yield* recordAuditEvent(projectId, {
      threadId: input.threadId,
      tool: entry.tool,
      kind: "ask",
      detail: "Waiting for approval.",
    });

    const outcome = yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(approvalTimeout),
      Effect.onInterrupt(() =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            pending.delete(id);
            if (entry.settled) return;
            entry.settled = true;
            entry.approved = false;
            yield* Deferred.succeed(deferred, false);
            yield* recordAuditEvent(projectId, {
              threadId: input.threadId,
              tool: entry.tool,
              kind: "deny",
              detail: "Approval cancelled.",
            });
          }),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          pending.delete(id);
        }),
      ),
    );

    let approved: boolean;
    if (Option.isSome(outcome)) {
      approved = outcome.value;
    } else if (entry.settled) {
      approved = entry.approved === true;
    } else {
      entry.settled = true;
      entry.approved = false;
      yield* Deferred.succeed(deferred, false);
      yield* recordAuditEvent(projectId, {
        threadId: input.threadId,
        tool: entry.tool,
        kind: "deny",
        detail: "Approval timed out.",
      });
      return { allowed: false, reason: "timeout" };
    }

    if (!approved) {
      return { allowed: false, reason: "denied" };
    }
    // Re-check after waiting so a rule switched to off during approval still blocks execution.
    const refreshed = yield* ensureLoaded.pipe(Effect.option);
    if (Option.isNone(refreshed)) {
      return { allowed: false, reason: "unavailable" };
    }
    if (refreshed.value.get(projectId)?.rules.get(input.tool) === "off") {
      yield* recordAuditEvent(projectId, {
        threadId: input.threadId,
        tool: entry.tool,
        kind: "off",
        detail: "Blocked because rule is off.",
      });
      return { allowed: false, reason: "off" };
    }
    return { allowed: true };
  });

  return ToolGuide.of({
    list,
    apply,
    test,
    answer,
    registerMcpServer,
    isToolHidden,
    filterVisibleTools,
    authorizeCall,
  });
});

export const ToolGuideLive = Layer.effect(ToolGuide, makeWithOptions());

export const layerWithOptions = (options: ToolGuideOptions) =>
  Layer.effect(ToolGuide, makeWithOptions(options));
