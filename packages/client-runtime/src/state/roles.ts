import {
  clampManagedRuntimeMode,
  isRuntimeModeAbove,
  type ManagedPolicySummary,
  type ProjectRole,
  providerRuntimeMode,
  type RoleCardDraft,
  roleReadOnlyProtection,
  type RoleTeam,
  type RoleThreadRef,
  RuntimeMode,
  type SaveRoleInput,
  type ServerConfig,
  type ServerProvider,
  WS_METHODS,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { isArchivedRoleChat, patchRole } from "./roleCards.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createRoleAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const state = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:roles:state",
    tag: WS_METHODS.roleSubscribe,
    idleTtlMs: 0,
  });
  const memory = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:roles:memory",
    tag: WS_METHODS.roleMemorySubscribe,
    idleTtlMs: 0,
  });
  const studio = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:roles:studio",
    tag: WS_METHODS.studioSubscribe,
    idleTtlMs: 0,
  });
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial",
    key: ({ environmentId, input }: Parameters<typeof state>[0]) =>
      JSON.stringify([environmentId, input.projectId]),
  } as const;

  return {
    state,
    memory,
    studio,
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:save",
      tag: WS_METHODS.roleSave,
      scheduler,
      concurrency,
    }),
    archive: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:archive",
      tag: WS_METHODS.roleArchive,
      scheduler,
      concurrency,
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:open",
      tag: WS_METHODS.roleOpen,
      scheduler,
      concurrency,
    }),
    propose: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:propose",
      tag: WS_METHODS.rolePropose,
      scheduler,
      concurrency,
    }),
    decide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:decide",
      tag: WS_METHODS.roleDecide,
      scheduler,
      concurrency,
    }),
    // Acknowledgements name exact handoff IDs. A slow one must not block opening or saving a role.
    read: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:read",
      tag: WS_METHODS.roleRead,
    }),
    refresh: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:refresh",
      tag: WS_METHODS.roleRefresh,
      scheduler,
      concurrency,
    }),
    resetChat: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:reset-chat",
      tag: WS_METHODS.roleChatReset,
      scheduler,
      concurrency,
    }),
    restoreChat: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:restore-chat",
      tag: WS_METHODS.roleChatRestore,
      scheduler,
      concurrency,
    }),
    studioSend: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:studio-send",
      tag: WS_METHODS.studioSend,
      scheduler,
      concurrency,
    }),
    // A stop must not wait behind a send or a chat that is still opening.
    studioStop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:studio-stop",
      tag: WS_METHODS.studioStop,
    }),
    // A refresh waits for a model, so memory stays out of the queue that opens chats and sends handoffs.
    saveMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:save-memory",
      tag: WS_METHODS.roleMemorySave,
    }),
    refreshMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:refresh-memory",
      tag: WS_METHODS.roleMemoryRefresh,
    }),
  };
}

export type RolePermissionMode = RoleCardDraft["permissionMode"];
type RoleProvider = Pick<ServerProvider, "design" | "driver" | "supportedRuntimeModes">;

/** The host checks every turn. Clients can already explain a known incompatible selection. */
export function isRoleProviderBlocked(
  permissionMode: RolePermissionMode | undefined,
  provider: RoleProvider | undefined,
): boolean {
  return (
    permissionMode === "read-only" &&
    provider !== undefined &&
    roleReadOnlyProtection(provider) !== "enforced"
  );
}

export interface ThreadRole {
  readonly role: ProjectRole;
  /** False for an archived role or chat, whose setup stays as it is. */
  readonly editable: boolean;
}

/** The role a chat belongs to, or null for an ordinary chat and for another project's team. */
export function resolveThreadRole(
  team: RoleTeam | null | undefined,
  { projectId, threadId }: RoleThreadRef,
): ThreadRole | null {
  if (!team || team.projectId !== projectId) return null;
  const binding = team.bindings.find((candidate) => candidate.threadId === threadId);
  const role = team.roles.find(
    (candidate) => candidate.id === binding?.roleId && candidate.projectId === projectId,
  );
  return role
    ? { role, editable: !role.archived && !isArchivedRoleChat(team.bindings, threadId) }
    : null;
}

/** Pass the role the person was shown, so a save over someone else's edit is refused. */
export function rolePermissionSave(
  role: ProjectRole,
  permissionMode: RolePermissionMode,
): SaveRoleInput {
  return {
    projectId: role.projectId,
    role: patchRole(role, { permissionMode }),
    expectedRevision: role.revision,
  };
}

const offers = (provider: RoleProvider | undefined, mode: RuntimeMode) =>
  !provider?.supportedRuntimeModes?.length || provider.supportedRuntimeModes.includes(mode);

/**
 * The mode a role's chat runs in, as the server works it out: read-only starts Supervised, a
 * managed ceiling lowers the rest, and a mode the agent lacks becomes Supervised, never a wider one.
 */
export function roleThreadRuntimeMode(
  permissionMode: RolePermissionMode,
  options: {
    readonly managedPolicy?: ManagedPolicySummary | undefined;
    readonly provider?: RoleProvider | undefined;
  },
): RuntimeMode {
  const mode = permissionMode === "read-only" ? "approval-required" : permissionMode;
  const allowed = clampManagedRuntimeMode(options.managedPolicy, mode) ?? "approval-required";
  return providerRuntimeMode(allowed, options.provider?.supportedRuntimeModes);
}

/** "loading" while it is not known yet whether the chat has a role. */
export type ThreadRoleState = ThreadRole | "loading" | null;

/**
 * The read-only role that keeps a message from going to this agent, or null. A role or agent that
 * isn't known yet blocks nothing here, since the host checks every turn.
 */
export function roleBlockingSend(
  state: ThreadRoleState,
  config: Pick<ServerConfig, "providers"> | null | undefined,
  instanceId: string | undefined,
): ProjectRole | null {
  if (state === null || state === "loading") return null;
  const provider = config?.providers.find((candidate) => candidate.instanceId === instanceId);
  return isRoleProviderBlocked(state.role.permissionMode, provider) ? state.role : null;
}

/** `saved` is this device's last save. It stands in until the live team catches up with it. */
export function threadRoleState(
  team: RoleTeam,
  ref: RoleThreadRef,
  saved: ProjectRole | null,
): ThreadRole | null {
  const bound = resolveThreadRole(team, ref);
  if (bound === null) return null;
  const role =
    saved !== null && saved.id === bound.role.id && saved.revision > bound.role.revision
      ? saved
      : bound.role;
  return { role, editable: bound.editable && !role.archived };
}

/**
 * The mode a chat's next message runs in. A role's chat follows its role, whatever mode an old draft
 * still holds. Until the role is known, a draft can lower the chat's mode but not raise it.
 */
export function chatRuntimeMode(options: {
  readonly role: ThreadRoleState;
  readonly draftMode: RuntimeMode | undefined;
  readonly threadMode: RuntimeMode;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly provider?: RoleProvider | undefined;
}): RuntimeMode {
  const { role, draftMode, threadMode } = options;
  if (role !== null && role !== "loading") {
    return roleThreadRuntimeMode(role.role.permissionMode, options);
  }
  if (draftMode === undefined) return threadMode;
  return role === "loading" && isRuntimeModeAbove(draftMode, threadMode) ? threadMode : draftMode;
}

export interface RolePermissionChoice {
  readonly mode: RolePermissionMode;
  readonly selected: boolean;
  /** "policy": above the managed ceiling. "protection": this agent can't hold a read-only role. */
  readonly unavailable: "policy" | "protection" | null;
  /** The agent lacks this mode and runs Supervised instead. */
  readonly runsSupervised: boolean;
}

/** All five choices, narrowest first. An unknown provider rules nothing out. */
export function rolePermissionChoices(options: {
  readonly current: RolePermissionMode;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly provider?: RoleProvider | undefined;
}): ReadonlyArray<RolePermissionChoice> {
  const { current, managedPolicy, provider } = options;
  return [
    {
      mode: "read-only",
      selected: current === "read-only",
      unavailable: isRoleProviderBlocked("read-only", provider) ? "protection" : null,
      runsSupervised: false,
    },
    ...RuntimeMode.literals.map((mode): RolePermissionChoice => ({
      mode,
      selected: current === mode,
      unavailable: isRuntimeModeAbove(mode, managedPolicy?.limits?.maxRuntimeMode)
        ? "policy"
        : null,
      runsSupervised: !offers(provider, mode),
    })),
  ];
}

/** What a role needs from its agent. */
export type RoleRequirement = "read-only" | "design";

/** Null for a role any agent can take. Read-only is the stricter need, also for a role that designs. */
export function roleRequirement({
  permissionMode,
  workspaceMode,
}: Pick<RoleCardDraft, "permissionMode" | "workspaceMode">): RoleRequirement | null {
  if (permissionMode === "read-only") return "read-only";
  return workspaceMode === "design" ? "design" : null;
}

/** How the server will treat this agent's turns. It refuses them when this is "unavailable". */
export function roleProtection(
  provider: RoleProvider,
  requirement: RoleRequirement,
): "enforced" | "checked" | "unavailable" {
  // An ordinary Design turn takes a checked agent. A read-only role never does.
  return requirement === "design" &&
    provider.design?.available === true &&
    provider.design.protection === "checked"
    ? "checked"
    : roleReadOnlyProtection(provider);
}

/**
 * Whether saving would put a read-only role on an agent that can't hold it. A role saved that way
 * earlier can still take other edits.
 */
export function isRoleEditBlocked(
  saved: RoleCardDraft | null,
  draft: RoleCardDraft,
  provider: RoleProvider | undefined,
): boolean {
  return (
    isRoleProviderBlocked(draft.permissionMode, provider) &&
    (saved?.permissionMode !== "read-only" ||
      saved.modelSelection?.instanceId !== draft.modelSelection?.instanceId)
  );
}
