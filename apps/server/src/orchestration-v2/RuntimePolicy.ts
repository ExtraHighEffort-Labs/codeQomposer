import {
  isRuntimeModeAbove,
  managedRuntimeModeCeilingMessage,
  ModelSelection,
  OrchestrationV2AppThread,
  ProjectId,
  type ProjectRole,
  providerRuntimeMode,
  ProviderInstanceId,
  roleReadOnlyProtection,
  type RunDesign,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { canProposeHandoff } from "../mcp/roleAccess.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";

export class RuntimePolicyResolveError extends Schema.TaggedError<RuntimePolicyResolveError>()(
  "RuntimePolicyResolveError",
  {
    projectId: ProjectId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resolve runtime policy for provider instance ${this.providerInstanceId} in project ${this.projectId}.`;
  }
}

/**
 * A turn would start in a mode above the policy's ceiling. The orchestrator refuses those when
 * they are dispatched; this catches the ones it never saw, such as a run resumed after a restart
 * on a thread whose mode predates the policy.
 */
export class RuntimePolicyAboveCeilingError extends Schema.TaggedError<RuntimePolicyAboveCeilingError>()(
  "RuntimePolicyAboveCeilingError",
  {
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
    maxRuntimeMode: RuntimeMode,
    organization: Schema.String,
  },
) {
  override get message(): string {
    return `${managedRuntimeModeCeilingMessage(this.organization, this.maxRuntimeMode)} Switch this thread's mode to continue.`;
  }
}

export const isRuntimePolicyAboveCeilingError = Schema.is(RuntimePolicyAboveCeilingError);

/** A Design turn never falls back to the thread's own access, so an unproven provider stops here. */
export class RuntimePolicyDesignUnsupportedError extends Schema.TaggedError<RuntimePolicyDesignUnsupportedError>()(
  "RuntimePolicyDesignUnsupportedError",
  {
    threadId: ThreadId,
    providerInstanceId: ProviderInstanceId,
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return (
      this.detail ??
      "This agent can't keep the project read-only, which Design needs. Switch to Code or choose another agent."
    );
  }
}

export const RuntimePolicyV2Error = Schema.Union([
  RuntimePolicyResolveError,
  RuntimePolicyAboveCeilingError,
  RuntimePolicyDesignUnsupportedError,
]);
export type RuntimePolicyV2Error = typeof RuntimePolicyV2Error.Type;

export const RuntimePolicyV2Override = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  reasoningEffort: Schema.optional(Schema.String),
});
export type RuntimePolicyV2Override = typeof RuntimePolicyV2Override.Type;

/** Nothing asks, so nothing can be approved out of the provider's read-only sandbox. */
export const DESIGN_ACCESS = {
  runtimeMode: "approval-required",
  interactionMode: "default",
  approvalPolicy: "never",
  sandboxPolicy: { type: "readOnly", networkAccess: false },
} as const;

export interface RuntimePolicyV2Shape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly modelSelection: ModelSelection;
    readonly includeWorkspace?: boolean;
    /** The run's own; the thread's choice can have changed since. */
    readonly design?: RunDesign | undefined;
    /** The project role this thread works as. It can only tighten the thread's own access. */
    readonly role?:
      | (Pick<ProjectRole, "permissionMode"> &
          Partial<Pick<ProjectRole, "id" | "projectId" | "archived">>)
      | null
      | undefined;
  }) => Effect.Effect<ProviderAdapter.ProviderAdapterRuntimePolicy, RuntimePolicyV2Error>;
}

export class RuntimePolicyV2 extends Context.Service<RuntimePolicyV2, RuntimePolicyV2Shape>()(
  "t3/orchestration-v2/RuntimePolicy/RuntimePolicyV2",
) {}

export { providerRuntimeMode };

/**
 * Planning is Supervised and read-only in every mode. Only whether reading asks first follows the
 * mode the thread itself could run in, so a mode above the ceiling, or one the provider does not
 * offer, never loosens it.
 */
export const resolvePlanning = Effect.fn("RuntimePolicyV2.resolvePlanning")(function* (
  runtimePolicy: RuntimePolicyV2Shape,
  input: Parameters<RuntimePolicyV2Shape["resolve"]>[0],
) {
  const chosen = yield* runtimePolicy.resolve(input).pipe(Effect.option);
  const planning = yield* runtimePolicy.resolve({
    ...input,
    thread: { ...input.thread, runtimeMode: "approval-required", interactionMode: "plan" },
  });
  return {
    ...planning,
    planInspection:
      Option.isSome(chosen) && chosen.value.runtimeMode !== "approval-required"
        ? ("unprompted" as const)
        : ("ask" as const),
  };
});

const READ_ONLY_ROLE_REFUSAL =
  "This agent can't keep the project read-only, which this role needs. Choose another agent or change the role's access.";

const refuseAboveCeiling = (
  managedPolicy: ServerSettings.ServerSettingsService["Service"]["managedPolicy"],
  thread: OrchestrationV2AppThread,
) => {
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  return managedPolicy !== undefined &&
    maxRuntimeMode !== undefined &&
    isRuntimeModeAbove(thread.runtimeMode, maxRuntimeMode)
    ? Effect.fail(
        new RuntimePolicyAboveCeilingError({
          threadId: thread.id,
          runtimeMode: thread.runtimeMode,
          maxRuntimeMode,
          organization: managedPolicy.organization,
        }),
      )
    : Effect.void;
};

/** Lays the policy's ceiling over another runtime policy, as `layerFromProjectStore` does. */
export const layerEnforcingCeiling: Layer.Layer<
  RuntimePolicyV2,
  never,
  RuntimePolicyV2 | ServerSettings.ServerSettingsService
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicyV2;
    const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolveWithinCeiling")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        return yield* base.resolve(input);
      }),
    });
  }),
);

export const layerFromProjectStore: Layer.Layer<
  RuntimePolicyV2,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | ServerSettings.ServerSettingsService
  | WorkspaceFolders.WorkspaceFolders
  | AgentSourceControlEnvironment.AgentSourceControlEnvironment
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const agentEnvironment = yield* AgentSourceControlEnvironment.AgentSourceControlEnvironment;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    // The same ceiling the orchestrator enforces, fixed for the server's life.
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const { managedPolicy } = serverSettings;
    const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolve")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const snapshot = instance === undefined ? undefined : yield* instance.snapshot.getSnapshot;
        const supportedRuntimeModes = snapshot?.supportedRuntimeModes;
        const reviewing = input.thread.lineage.swarmReview === true;
        const designing = input.design?.mode === "design";
        const readOnlyRole = input.role?.permissionMode === "read-only";
        // A Design turn already holds the project read-only and needs T3's design tools.
        const restricted = reviewing || (readOnlyRole && !designing);
        const checked = snapshot?.design?.protection === "checked";
        // Reviews and read-only roles need a lock, not an agent that asks first.
        const protection = roleReadOnlyProtection(
          instance && snapshot && { ...snapshot, driver: instance.driverKind },
        );
        if (
          (designing || restricted) &&
          (snapshot?.design?.available !== true ||
            ((reviewing || readOnlyRole) && protection !== "enforced") ||
            // A provider that promises to hold the project needs the mode that does it.
            (!checked && supportedRuntimeModes?.includes("approval-required") === false))
        ) {
          return yield* new RuntimePolicyDesignUnsupportedError({
            threadId: input.thread.id,
            providerInstanceId: input.modelSelection.instanceId,
            detail: readOnlyRole
              ? [READ_ONLY_ROLE_REFUSAL, snapshot?.design?.detail].filter(Boolean).join(" ")
              : snapshot?.design?.detail,
          });
        }
        const cwd =
          input.thread.worktreePath ??
          (yield* projects.get(input.thread.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimePolicyResolveError({
                  projectId: input.thread.projectId,
                  providerInstanceId: input.modelSelection.instanceId,
                  cause,
                }),
            ),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(
                    new RuntimePolicyResolveError({
                      projectId: input.thread.projectId,
                      providerInstanceId: input.modelSelection.instanceId,
                      cause: "Project not found.",
                    }),
                  ),
                onSome: (project) => Effect.succeed(project.workspaceRoot),
              }),
            ),
          ));
        const { role, thread } = input;
        const activeRole =
          (designing || restricted) &&
          !reviewing &&
          role?.id !== undefined &&
          role.projectId === thread.projectId &&
          role.archived === false &&
          (yield* serverSettings.getSettings.pipe(
            Effect.map(({ features }) => features.roles),
            Effect.orElseSucceed(() => false),
          ));
        if (restricted) {
          const roleHandoff = activeRole && canProposeHandoff({ archived: false }, thread);
          return ProviderAdapter.ProviderAdapterRuntimePolicy.make({
            ...DESIGN_ACCESS,
            cwd,
            allowExternalConnectors: false,
            ...(roleHandoff ? { roleHandoff } : {}),
            ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
          });
        }
        // An old client, draft or restored chat can carry more access than the current card.
        const chatMode = providerRuntimeMode(thread.runtimeMode, supportedRuntimeModes);
        const roleMode =
          role && role.permissionMode !== "read-only"
            ? providerRuntimeMode(role.permissionMode, supportedRuntimeModes)
            : chatMode;
        const policy = {
          ...(designing
            ? DESIGN_ACCESS
            : {
                runtimeMode: isRuntimeModeAbove(chatMode, roleMode) ? roleMode : chatMode,
                interactionMode: thread.interactionMode,
              }),
          cwd,
          ...(designing && activeRole ? { teamReads: true as const } : {}),
          ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
        };
        if (input.includeWorkspace === false)
          return ProviderAdapter.ProviderAdapterRuntimePolicy.make(policy);
        // The turn can still run in its own cwd, as a single-folder thread does.
        const readWorkspace = workspaceFolders
          .forThread({
            projectId: input.thread.projectId,
            worktreePath: input.thread.worktreePath,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
                Effect.as(undefined),
              ),
            ),
          );
        // A GitHub token set on the provider instance itself names who that agent is.
        const readEnvironment = serverSettings.getSettings.pipe(
          Effect.map((settings) =>
            (settings.providerInstances[input.modelSelection.instanceId]?.environment ?? []).some(
              (variable) => variable.name === "GH_TOKEN" || variable.name === "GITHUB_TOKEN",
            ),
          ),
          Effect.orElseSucceed(() => false),
          Effect.flatMap((instanceSetsToken) =>
            instanceSetsToken ? Effect.succeed({}) : agentEnvironment.forCheckout(cwd),
          ),
        );
        const [workspace, environment] = yield* Effect.all([readWorkspace, readEnvironment], {
          concurrency: 2,
        });
        return ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          ...policy,
          ...(workspace === undefined || workspace.folders.length === 0 ? {} : { workspace }),
          ...(Object.keys(environment).length === 0 ? {} : { environment }),
        });
      }),
    });
  }),
);

export function layerWithOverride(
  override: RuntimePolicyV2Override,
): Layer.Layer<RuntimePolicyV2, never, RuntimePolicyV2> {
  return Layer.effect(
    RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicyV2;
      return {
        resolve: (input) =>
          base.resolve(input).pipe(
            Effect.map((policy) =>
              ProviderAdapter.ProviderAdapterRuntimePolicy.make({
                ...policy,
                ...(override.cwd === undefined ? {} : { cwd: override.cwd }),
                ...(override.approvalPolicy === undefined
                  ? {}
                  : { approvalPolicy: override.approvalPolicy }),
                ...(override.sandboxPolicy === undefined
                  ? {}
                  : { sandboxPolicy: override.sandboxPolicy }),
                ...(override.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: override.reasoningEffort }),
              }),
            ),
          ),
      } satisfies RuntimePolicyV2Shape;
    }),
  );
}
