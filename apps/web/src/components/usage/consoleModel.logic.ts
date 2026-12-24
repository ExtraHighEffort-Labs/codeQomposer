import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import type {
  EnvironmentThreadShell,
  ThreadRuntimeSummary,
} from "@t3tools/client-runtime/state/models";
import { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import { threadSupportsProviderHandoff } from "@t3tools/client-runtime/state/thread-workflows";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  disallowedProviderMessage,
  isManagedDriverAllowed,
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type ScopedThreadRef,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import {
  createModelSelection,
  normalizeCustomModelSlug,
  normalizeModelSlug,
} from "@t3tools/shared/model";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import { exhaustedUsageWindow, resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { mSource, msg } from "gt-react";

import {
  deriveEffectiveComposerModelState,
  isSameModel,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  type DraftSessionState,
} from "../../composerDraftStore";
import type { MessageResolver } from "../../i18n/messages";
import { draftModelSelectionApplies, threadHasStarted } from "../../lib/chatThreadActions";
import { getAppModelOptionsForInstance, readInstanceCustomModels } from "../../modelSelection";
import {
  NO_PROVIDER_MODEL_SELECTION,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  resolveSelectableProviderInstanceEntry,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { getProviderModelCapabilities } from "../../providerModels";
import type { ThreadRouteTarget } from "../../threadRoutes";
import {
  buildLocalDraftThread,
  deriveLockedProvider,
  getAntigravitySendBlockReason,
  getStartedThreadModelChangeBlockReason,
  presentThreadShellFromProjection,
  resolveComposerProviderSelection,
} from "../ChatView.logic";
import {
  getComposerPromptInjectionState,
  getComposerProviderState,
} from "../chat/composerProviderState";

export type ConsoleDraftModelState = Pick<
  ComposerThreadDraftState,
  "activeProvider" | "modelSelectionByProvider" | "modelSelectionExplicit"
>;

const EMPTY_DRAFT_MODEL_STATE: ConsoleDraftModelState = {
  activeProvider: null,
  modelSelectionByProvider: {},
  modelSelectionExplicit: false,
};

export interface ConsoleModelDraftSnapshot {
  readonly draftSession: DraftSessionState | null;
  readonly promotedRedirect: ScopedThreadRef | null;
  readonly prompt: string;
  readonly modelState: ConsoleDraftModelState;
}

export interface ConsoleModelProject extends LegacyProjectSettingsFields {
  readonly id: ProjectId;
  readonly workspaceRoot: string;
}

export interface ConsoleModelLogicInput {
  readonly environmentId: EnvironmentId;
  readonly projectIds: readonly ProjectId[] | null;
  readonly target: ThreadRouteTarget | null;
  readonly shell: EnvironmentThreadShell | null;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly threadDeleted?: boolean;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly liveProviders?: ReadonlyArray<ServerProvider> | undefined;
  readonly settings: UnifiedSettings;
  readonly hasLiveSettings: boolean;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly project: ConsoleModelProject | null;
  readonly draftSnapshot: ConsoleModelDraftSnapshot;
  readonly canOperateThread: boolean;
  readonly multipleModelSelections: ReadonlyArray<ModelSelection> | null;
  readonly nowMs: number;
  readonly resolve?: MessageResolver;
}

export type ResolvedConsoleTarget =
  | { readonly kind: "none"; readonly reason: string; readonly showDraft: false }
  | { readonly kind: "invalid"; readonly reason: string; readonly showDraft: boolean }
  | {
      readonly kind: "server";
      readonly threadRef: ScopedThreadRef;
      readonly draftTarget: ScopedThreadRef;
      readonly routeThreadKey: string;
      readonly activeThread: EnvironmentThreadShell;
      readonly projection: OrchestrationV2ThreadProjection | null;
      readonly projectId: ProjectId;
      readonly worktreePath: string | null;
      readonly isLocalDraftThread: false;
    }
  | {
      readonly kind: "draft";
      readonly draftTarget: ComposerThreadTarget;
      readonly routeThreadKey: string;
      readonly draftSession: DraftSessionState;
      readonly projectId: ProjectId;
      readonly worktreePath: string | null;
      readonly isLocalDraftThread: true;
    };

export interface ConsoleModelState {
  readonly resolvedTarget: ResolvedConsoleTarget;
  readonly selection: ModelSelection | null;
  readonly draft: string;
  readonly canSelect: boolean;
  readonly blockReason: string | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providerStatuses: ReadonlyArray<ServerProvider>;
  readonly activeThread: EnvironmentThreadShell | null;
  readonly activeRuntime: Pick<ThreadRuntimeSummary, "providerInstanceId"> | null;
  readonly lockedProvider: ProviderDriverKind | null;
  readonly modelPickerLockedProvider: ProviderDriverKind | null;
  readonly lockedInstanceId: ProviderInstanceId | null;
  readonly lockedContinuationGroupKey: string | null;
  readonly supportsProviderSwitchingViaHandoff: boolean;
  readonly threadStarted: boolean;
  readonly activeProjectId: ProjectId | null;
}

export type ConsoleModelApplyResult =
  | {
      readonly ok: true;
      readonly draftTarget: ComposerThreadTarget;
      readonly selection: ModelSelection;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

export function resolveConsoleTarget(input: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: readonly ProjectId[] | null;
  readonly target: ThreadRouteTarget | null;
  readonly shell: EnvironmentThreadShell | null;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly threadDeleted?: boolean;
  readonly draftSession: DraftSessionState | null;
  readonly promotedRedirect: ScopedThreadRef | null;
  readonly resolve?: MessageResolver;
}): ResolvedConsoleTarget {
  const resolve = input.resolve ?? mSource;
  const { environmentId, target, shell, projection, draftSession, promotedRedirect } = input;
  if (target === null) {
    return {
      kind: "none",
      reason: resolve(msg("Open a chat to choose a model for its next message.")),
      showDraft: false,
    };
  }
  const { projectIds } = input;
  if (
    projectIds !== null &&
    ((!shell && !projection && !draftSession) ||
      (shell && !projectIds.includes(shell.projectId)) ||
      (projection && !projectIds.includes(projection.thread.projectId)) ||
      (draftSession && !projectIds.includes(draftSession.projectId)))
  ) {
    return {
      kind: "invalid",
      reason: resolve(msg("The active chat changed. Reopen the console and try again.")),
      showDraft: false,
    };
  }
  if (target.kind === "server") {
    const { threadRef } = target;
    if (threadRef.environmentId !== environmentId) {
      return {
        kind: "invalid",
        reason: resolve(msg("This chat belongs to another environment.")),
        showDraft: false,
      };
    }
    if (
      (shell !== null &&
        (shell.environmentId !== environmentId || shell.id !== threadRef.threadId)) ||
      (projection !== null && projection.thread.id !== threadRef.threadId)
    ) {
      return {
        kind: "invalid",
        reason: resolve(msg("The active chat changed. Reopen the console and try again.")),
        showDraft: false,
      };
    }
    if (
      input.threadDeleted === true ||
      shell?.deletedAt != null ||
      projection?.thread.deletedAt != null
    ) {
      return {
        kind: "invalid",
        reason: resolve(msg("This chat is no longer available.")),
        showDraft: false,
      };
    }
    const activeThread =
      shell ??
      (projection !== null
        ? presentThreadShellFromProjection(environmentId, threadRef.threadId, projection, {
            updatedAt: projection.updatedAt,
            lastVisitedAt: projection.thread.lastVisitedAt,
          })
        : null);
    if (activeThread !== null) {
      return {
        kind: "server",
        threadRef,
        draftTarget: threadRef,
        routeThreadKey: scopedThreadKey(threadRef),
        activeThread,
        projection,
        projectId: activeThread.projectId,
        worktreePath: activeThread.worktreePath,
        isLocalDraftThread: false,
      };
    }
    if (
      draftSession !== null &&
      draftSession.environmentId === environmentId &&
      draftSession.threadId === threadRef.threadId
    ) {
      return {
        kind: "draft",
        draftTarget: threadRef,
        routeThreadKey: scopedThreadKey(threadRef),
        draftSession,
        projectId: draftSession.projectId,
        worktreePath: draftSession.worktreePath,
        isLocalDraftThread: true,
      };
    }
    return {
      kind: "invalid",
      reason: resolve(msg("This chat is not ready yet.")),
      showDraft: true,
    };
  }
  const promoted = promotedRedirect ?? draftSession?.promotedTo ?? null;
  if (promoted !== null) {
    if (promoted.environmentId !== environmentId) {
      return {
        kind: "invalid",
        reason: resolve(msg("This chat belongs to another environment.")),
        showDraft: false,
      };
    }
    if (
      (shell !== null &&
        (shell.environmentId !== environmentId || shell.id !== promoted.threadId)) ||
      (projection !== null && projection.thread.id !== promoted.threadId)
    ) {
      return {
        kind: "invalid",
        reason: resolve(msg("This chat is moving to a live thread. Try again in a moment.")),
        showDraft: false,
      };
    }
    if (
      input.threadDeleted === true ||
      shell?.deletedAt != null ||
      projection?.thread.deletedAt != null
    ) {
      return {
        kind: "invalid",
        reason: resolve(msg("This chat is no longer available.")),
        showDraft: false,
      };
    }
    const activeThread =
      shell ??
      (projection !== null
        ? presentThreadShellFromProjection(environmentId, promoted.threadId, projection, {
            updatedAt: projection.updatedAt,
            lastVisitedAt: projection.thread.lastVisitedAt,
          })
        : null);
    if (activeThread === null) {
      return {
        kind: "invalid",
        reason: resolve(msg("This chat is moving to a live thread. Try again in a moment.")),
        showDraft: false,
      };
    }
    return {
      kind: "server",
      threadRef: promoted,
      draftTarget: promoted,
      routeThreadKey: scopedThreadKey(promoted),
      activeThread,
      projection,
      projectId: activeThread.projectId,
      worktreePath: activeThread.worktreePath,
      isLocalDraftThread: false,
    };
  }
  if (draftSession === null) {
    return {
      kind: "invalid",
      reason: resolve(msg("This draft is no longer open.")),
      showDraft: false,
    };
  }
  if (draftSession.environmentId !== environmentId) {
    return {
      kind: "invalid",
      reason: resolve(msg("This draft belongs to another environment.")),
      showDraft: false,
    };
  }
  return {
    kind: "draft",
    draftTarget: target.draftId,
    routeThreadKey: scopedThreadKey(
      scopeThreadRef(draftSession.environmentId, draftSession.threadId),
    ),
    draftSession,
    projectId: draftSession.projectId,
    worktreePath: draftSession.worktreePath,
    isLocalDraftThread: true,
  };
}

function resolveConsoleProviderEntries(input: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly liveProviders?: ReadonlyArray<ServerProvider> | undefined;
  readonly settings: UnifiedSettings;
  readonly projectId: ProjectId | null;
  readonly gitCwd: string | null;
}): {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providerStatuses: ReadonlyArray<ServerProvider>;
} {
  if (input.liveProviders !== undefined) {
    const providerStatuses = resolveProvidersForCwd(input.liveProviders, input.gitCwd);
    return {
      providerStatuses,
      entries: providerInstanceEntriesFor(providerStatuses, input.settings, input.projectId),
    };
  }
  const snapshots = resolveProvidersForCwd(
    input.entries.map((entry) => entry.snapshot),
    input.gitCwd,
  );
  const entries = input.entries.map((entry, index) => {
    const snapshot = snapshots[index]!;
    const projectOverride =
      input.projectId !== null
        ? input.settings.projectSettingsOverrides[input.projectId]?.providerInstances?.[
            entry.instanceId
          ]?.enabled
        : undefined;
    // Empty fallback settings default custom instances off, so only explicit disables tighten entries.
    const enabled = projectOverride === false ? false : entry.enabled;
    if (snapshot.models !== entry.snapshot.models || enabled !== entry.enabled) {
      return { ...entry, enabled, snapshot, models: snapshot.models };
    }
    return entry;
  });
  return {
    entries,
    providerStatuses: snapshots,
  };
}

function defaultSelectionFromEntries(
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ModelSelection | null {
  const firstDriver = entries[0]?.driverKind;
  const entry =
    resolveSelectableProviderInstanceEntry(
      entries.filter((candidate) => candidate.driverKind === firstDriver),
      undefined,
    ) ?? resolveSelectableProviderInstanceEntry(entries, undefined);
  if (!entry) return null;
  const model =
    entry.models.find((candidate) => candidate.isDefault && !candidate.isCustom)?.slug ??
    entry.models.find((candidate) => !candidate.isCustom)?.slug ??
    entry.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[entry.driverKind];
  return model ? { instanceId: entry.instanceId, model } : null;
}

function getEntryBlockReason(
  entry: ProviderInstanceEntry,
  input: {
    readonly settings: UnifiedSettings;
    readonly hasLiveSettings: boolean;
    readonly managedPolicy?: ManagedPolicySummary | undefined;
    readonly projectId: ProjectId | null;
    readonly lockedProvider: ProviderDriverKind | null;
    readonly modelPickerLockedProvider: ProviderDriverKind | null;
    readonly lockedInstanceId: ProviderInstanceId | null;
    readonly lockedContinuationGroupKey: string | null;
    readonly supportsProviderSwitchingViaHandoff: boolean;
    readonly activeRuntime: Pick<ThreadRuntimeSummary, "providerInstanceId"> | null;
    readonly entries: ReadonlyArray<ProviderInstanceEntry>;
    readonly activeThread: EnvironmentThreadShell;
    readonly resolve: MessageResolver;
  },
): string | null {
  const { resolve } = input;
  if (!isManagedDriverAllowed(input.managedPolicy, entry.driverKind)) {
    return disallowedProviderMessage(input.managedPolicy?.organization, entry.displayName);
  }
  const projectOverride =
    input.projectId === null
      ? undefined
      : input.settings.projectSettingsOverrides[input.projectId]?.providerInstances?.[
          entry.instanceId
        ]?.enabled;
  const projectEnabled = input.hasLiveSettings
    ? resolveProjectProviderInstanceEnabled(input.settings, input.projectId, entry.instanceId)
    : projectOverride !== false;
  if (!entry.enabled || !projectEnabled) {
    return resolve(
      projectOverride === false
        ? msg`${{ account: entry.displayName }} is turned off for this project.`
        : msg`${{ account: entry.displayName }} is turned off.`,
    );
  }
  if (!entry.installed || !entry.snapshot.installed) {
    return resolve(msg`${{ account: entry.displayName }} is not installed.`);
  }
  if (!entry.isAvailable || !isProviderAvailable(entry.snapshot)) {
    return resolve(msg`${{ account: entry.displayName }} is unavailable right now.`);
  }
  if (entry.snapshot.auth.status === "unauthenticated") {
    return resolve(msg`Sign in to ${{ account: entry.displayName }} before selecting a model.`);
  }
  if (!isProviderInstancePickerReady(entry)) {
    return resolve(msg`${{ account: entry.displayName }} is not ready to accept model changes.`);
  }
  if (!input.supportsProviderSwitchingViaHandoff && input.lockedProvider !== null) {
    if (entry.driverKind !== input.lockedProvider) {
      return resolve(msg("This thread does not support switching providers after it has started."));
    }
    if (input.activeRuntime?.providerInstanceId) {
      const currentEntry = input.entries.find(
        (candidate) => candidate.instanceId === input.activeRuntime?.providerInstanceId,
      );
      if (
        currentEntry?.continuationGroupKey &&
        entry.continuationGroupKey &&
        currentEntry.continuationGroupKey !== entry.continuationGroupKey
      ) {
        return resolve(msg("Start a new chat to switch accounts."));
      }
    }
  }
  if (
    input.modelPickerLockedProvider === "antigravity" &&
    input.lockedInstanceId !== null &&
    input.lockedContinuationGroupKey === null &&
    entry.instanceId !== input.lockedInstanceId
  ) {
    return resolve(msg("This Antigravity thread is tied to its current account."));
  }
  const threadBlockReason = getStartedThreadModelChangeBlockReason(
    {
      hasStartedSession: input.activeRuntime !== null,
      supportsProviderSwitchingViaHandoff: input.supportsProviderSwitchingViaHandoff,
      currentModelSelection: input.activeThread.modelSelection,
      currentProviderInstanceId: input.activeRuntime?.providerInstanceId ?? null,
      nextModelSelection: { instanceId: entry.instanceId, model: "" },
    },
    resolve,
  );
  if (threadBlockReason !== null) {
    return threadBlockReason.description;
  }
  return null;
}

function getModelDescriptors(
  entry: ProviderInstanceEntry,
  settings: UnifiedSettings,
  resolvedSlug: string,
  catalogModel: ServerProviderModel | undefined,
): ReadonlyArray<ProviderOptionDescriptor> {
  if (catalogModel !== undefined) {
    if (catalogModel.capabilities === null) return [];
    return (
      getProviderModelCapabilities(entry.models, resolvedSlug, entry.driverKind, false)
        .optionDescriptors ?? []
    );
  }
  const custom = readInstanceCustomModels(settings, entry.instanceId, entry.driverKind).find(
    (candidate) => candidate.slug === resolvedSlug,
  );
  return custom?.capabilities?.optionDescriptors ?? [];
}

function isOptionValidForDescriptors(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  option: ProviderOptionSelection,
): boolean {
  if (typeof option.id !== "string") return false;
  if (option.id.length === 0 || option.id.trim() !== option.id) return false;
  if (typeof option.value === "string") {
    if (option.value.trim().length === 0) return false;
  } else if (typeof option.value !== "boolean") {
    return false;
  }
  const descriptor = descriptors.find((candidate) => candidate.id === option.id);
  if (!descriptor) return false;
  if (descriptor.type === "boolean") {
    return typeof option.value === "boolean";
  }
  return (
    typeof option.value === "string" &&
    descriptor.options.some((choice) => choice.id === option.value) &&
    !(descriptor.promptInjectedValues?.includes(option.value) ?? false)
  );
}

function validateExplicitOptions(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  options: ReadonlyArray<ProviderOptionSelection>,
  resolve: MessageResolver,
):
  | { readonly ok: true; readonly options: ReadonlyArray<ProviderOptionSelection> | undefined }
  | { readonly ok: false; readonly message: string } {
  if (options.length === 0) return { ok: true, options: undefined };
  const seen = new Set<string>();
  const validated: ProviderOptionSelection[] = [];
  for (const option of options) {
    if (!option || typeof option !== "object" || seen.has(option.id)) {
      return { ok: false, message: resolve(msg("One of the selected model options is invalid.")) };
    }
    if (!isOptionValidForDescriptors(descriptors, option)) {
      return {
        ok: false,
        message: resolve(msg("One of the selected model options is no longer available.")),
      };
    }
    seen.add(option.id);
    validated.push({ id: option.id, value: option.value });
  }
  return { ok: true, options: validated };
}

function filterValidOptions(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (!options || options.length === 0) return undefined;
  const seen = new Set<string>();
  const kept: ProviderOptionSelection[] = [];
  for (const option of options) {
    if (!option || typeof option !== "object" || seen.has(option.id)) continue;
    if (!isOptionValidForDescriptors(descriptors, option)) continue;
    seen.add(option.id);
    kept.push({ id: option.id, value: option.value });
  }
  return kept.length > 0 ? kept : undefined;
}

function getModelBlockReason(
  entry: ProviderInstanceEntry,
  rawModel: string,
  input: {
    readonly settings: UnifiedSettings;
    readonly nowMs: number;
    readonly resolve: MessageResolver;
  },
):
  | {
      readonly ok: true;
      readonly slug: string;
      readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
    }
  | { readonly ok: false; readonly message: string } {
  const { resolve } = input;
  const rawSlug = normalizeCustomModelSlug(rawModel);
  if (rawSlug === null) {
    return { ok: false, message: resolve(msg("Choose a valid model.")) };
  }
  // Passing null omits synthetic unavailable rows so removed runtime-catalog models fail closed.
  const appOptions = getAppModelOptionsForInstance(input.settings, entry, null);
  const resolvedSlug = appOptions.find((option) => option.slug === rawSlug)?.slug;
  if (resolvedSlug === undefined) {
    const hiddenModels =
      input.settings.providerModelPreferences?.[entry.instanceId]?.hiddenModels ?? [];
    const normalizedAlias = normalizeModelSlug(rawSlug, entry.driverKind);
    const isCustom = readInstanceCustomModels(
      input.settings,
      entry.instanceId,
      entry.driverKind,
    ).some((custom) => custom.slug === rawSlug || custom.slug === normalizedAlias);
    if (
      !isCustom &&
      (hiddenModels.includes(rawSlug) ||
        (normalizedAlias !== null && hiddenModels.includes(normalizedAlias)))
    ) {
      return {
        ok: false,
        message: resolve(msg`That model is hidden for ${{ account: entry.displayName }}.`),
      };
    }
    return {
      ok: false,
      message: resolve(
        msg`That model is no longer available for ${{ account: entry.displayName }}.`,
      ),
    };
  }
  if (entry.driverKind === "antigravity" && resolvedSlug === ANTIGRAVITY_DEFAULT_MODEL) {
    return {
      ok: false,
      message: resolve(msg("Choose a specific Antigravity model.")),
    };
  }
  const antigravityReason = getAntigravitySendBlockReason(entry.snapshot, resolvedSlug, resolve);
  if (antigravityReason !== null) {
    return { ok: false, message: antigravityReason };
  }
  const catalogModel = entry.models.find((candidate) => candidate.slug === resolvedSlug);
  if (
    catalogModel !== undefined &&
    entry.snapshot.subProviders !== undefined &&
    catalogModel.subProvider !== undefined
  ) {
    const subProvider = entry.snapshot.subProviders.find(
      (candidate) => candidate.name === catalogModel.subProvider,
    );
    if (!subProvider) {
      return { ok: false, message: resolve(msg("That model's provider is unavailable.")) };
    }
    if (subProvider.unavailableReason !== undefined) {
      return {
        ok: false,
        message:
          subProvider.unavailableReason.trim() ||
          resolve(msg("That model's provider is unavailable.")),
      };
    }
  }
  if (entry.snapshot.usageLimits?.zeroSpendCap === true) {
    return { ok: false, message: resolve(msg("This account has no spend available.")) };
  }
  const exhausted = exhaustedUsageWindow(entry.snapshot, input.nowMs, resolvedSlug);
  if (exhausted !== undefined) {
    const windowLabel = exhausted.label.trim();
    return {
      ok: false,
      message:
        windowLabel.length > 0
          ? resolve(msg`This account's ${{ window: windowLabel }} quota is exhausted.`)
          : resolve(msg("This account's usage quota is exhausted.")),
    };
  }
  return {
    ok: true,
    slug: resolvedSlug,
    descriptors: getModelDescriptors(entry, input.settings, resolvedSlug, catalogModel),
  };
}

export function resolveConsoleModelState(input: ConsoleModelLogicInput): ConsoleModelState {
  const resolve = input.resolve ?? mSource;
  const resolvedTarget = resolveConsoleTarget({
    environmentId: input.environmentId,
    projectIds: input.projectIds,
    target: input.target,
    shell: input.shell,
    projection: input.projection,
    ...(input.threadDeleted === undefined ? {} : { threadDeleted: input.threadDeleted }),
    draftSession: input.draftSnapshot.draftSession,
    promotedRedirect: input.draftSnapshot.promotedRedirect,
    resolve,
  });
  const activeProjectId =
    resolvedTarget.kind === "server" || resolvedTarget.kind === "draft"
      ? resolvedTarget.projectId
      : null;
  const project =
    input.project !== null && activeProjectId !== null && input.project.id === activeProjectId
      ? input.project
      : null;
  const worktreePath =
    resolvedTarget.kind === "server" || resolvedTarget.kind === "draft"
      ? resolvedTarget.worktreePath
      : null;
  const gitCwd = project
    ? projectScriptCwd({ project: { cwd: project.workspaceRoot }, worktreePath })
    : null;
  const { entries, providerStatuses } = resolveConsoleProviderEntries({
    entries: input.entries,
    liveProviders: input.liveProviders,
    settings: input.settings,
    projectId: activeProjectId,
    gitCwd,
  });

  if (resolvedTarget.kind === "none" || resolvedTarget.kind === "invalid") {
    return {
      resolvedTarget,
      selection: null,
      draft: resolvedTarget.showDraft ? input.draftSnapshot.prompt : "",
      canSelect: false,
      blockReason: resolvedTarget.reason,
      entries,
      providerStatuses,
      activeThread: null,
      activeRuntime: null,
      lockedProvider: null,
      modelPickerLockedProvider: null,
      lockedInstanceId: null,
      lockedContinuationGroupKey: null,
      supportsProviderSwitchingViaHandoff: false,
      threadStarted: false,
      activeProjectId,
    };
  }

  const projectSettings = resolveProjectSettings(
    input.settings,
    activeProjectId,
    project ?? undefined,
  );
  const draftDefaultModelSelection = projectSettings.settings.defaultModelSelection;
  const draftModelResolution = resolvedTarget.isLocalDraftThread
    ? resolveNewThreadModelSelection({
        defaultSelection:
          draftDefaultModelSelection ??
          (input.liveProviders !== undefined && input.hasLiveSettings
            ? resolveProjectDefaultProviderModelSelection(
                providerStatuses,
                input.settings,
                activeProjectId,
              )
            : defaultSelectionFromEntries(entries)),
        fallbackSelection: input.settings.fallbackModelSelection,
        providers: providerStatuses,
        ...(input.hasLiveSettings ? { settings: input.settings } : {}),
        projectId: activeProjectId,
        now: input.nowMs,
      })
    : null;
  const draftFallback = draftModelResolution?.fallback ? draftModelResolution : null;
  const activeThread = resolvedTarget.isLocalDraftThread
    ? buildLocalDraftThread(
        resolvedTarget.draftSession.threadId,
        resolvedTarget.draftSession,
        (draftFallback ? draftFallback.selection : draftDefaultModelSelection) ??
          NO_PROVIDER_MODEL_SELECTION,
        resolve,
      )
    : resolvedTarget.activeThread;
  const activeProjectDefaultModelSelection =
    resolvedTarget.isLocalDraftThread && draftFallback
      ? draftFallback.selection
      : draftDefaultModelSelection;
  const activeRuntime = resolvedTarget.isLocalDraftThread
    ? (activeThread.runtime ?? null)
    : resolvedTarget.projection !== null
      ? deriveThreadStructureRuntime(resolvedTarget.projection)
      : (resolvedTarget.activeThread.runtime ?? null);
  const supportsProviderSwitchingViaHandoff = resolvedTarget.isLocalDraftThread
    ? false
    : threadSupportsProviderHandoff(resolvedTarget.projection);
  const threadStarted = threadHasStarted(activeThread);
  const draftModelState = input.draftSnapshot.modelState ?? EMPTY_DRAFT_MODEL_STATE;
  const composerModelSelectionApplies = draftModelSelectionApplies(draftModelState, threadStarted);
  const lockedProvider = deriveLockedProvider({
    thread: activeThread,
    selectedProvider: composerModelSelectionApplies ? draftModelState.activeProvider : null,
    threadProvider:
      activeThread.modelSelection.instanceId ??
      activeProjectDefaultModelSelection?.instanceId ??
      null,
    providers: providerStatuses,
  });
  const modelPickerLockedProvider = supportsProviderSwitchingViaHandoff ? null : lockedProvider;
  const lockedInstanceId =
    activeRuntime?.providerInstanceId ?? activeThread.modelSelection.instanceId;
  const providerSelection = resolveComposerProviderSelection({
    entries,
    explicitInstanceId: draftModelState.modelSelectionExplicit
      ? draftModelState.activeProvider
      : null,
    candidateInstanceIds: [
      composerModelSelectionApplies ? draftModelState.activeProvider : null,
      activeRuntime?.providerInstanceId,
      activeThread.modelSelection.instanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider: modelPickerLockedProvider,
    lockedInstanceId,
  });
  const selectedProviderEntry = providerSelection.selectedProviderEntry;
  const selectedInstanceId =
    selectedProviderEntry?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId;
  const selectedProvider =
    selectedProviderEntry?.driverKind ?? providerSelection.requestedDriverKind;
  const modelState = deriveEffectiveComposerModelState({
    draft: draftModelState,
    threadStarted,
    providers: providerStatuses,
    selectedProvider,
    selectedInstanceId,
    requestedInstanceId: providerSelection.requestedInstanceId,
    threadModelSelection: activeThread.modelSelection,
    projectModelSelection: activeProjectDefaultModelSelection,
    settings: input.settings,
  });
  const composerProviderState = getComposerProviderState({
    provider: selectedProvider,
    model: modelState.selectedModel,
    models: selectedProviderEntry?.models ?? [],
    promptInjectionState: getComposerPromptInjectionState(input.draftSnapshot.prompt),
    modelOptions: modelState.modelOptions?.[selectedInstanceId],
  });
  const selection =
    selectedProviderEntry !== undefined && modelState.selectedModel.trim().length > 0
      ? createModelSelection(
          selectedInstanceId,
          modelState.selectedModel,
          composerProviderState.modelOptionsForDispatch,
        )
      : null;

  let blockReason: string | null = null;
  if (!input.canOperateThread) {
    blockReason = resolve(msg("This connection cannot change threads."));
  } else if (input.multipleModelSelections !== null) {
    blockReason = resolve(msg("Model changes are unavailable while comparing multiple models."));
  } else {
    let hasSelectableModel = false;
    for (const entry of entries) {
      if (
        getEntryBlockReason(entry, {
          settings: input.settings,
          hasLiveSettings: input.hasLiveSettings,
          managedPolicy: input.managedPolicy,
          projectId: activeProjectId,
          lockedProvider,
          modelPickerLockedProvider,
          lockedInstanceId,
          lockedContinuationGroupKey: providerSelection.lockedContinuationGroupKey,
          supportsProviderSwitchingViaHandoff,
          activeRuntime,
          entries,
          activeThread,
          resolve,
        }) !== null
      ) {
        continue;
      }
      const options = getAppModelOptionsForInstance(input.settings, entry, null);
      if (
        options.some(
          (option) =>
            getModelBlockReason(entry, option.slug, {
              settings: input.settings,
              nowMs: input.nowMs,
              resolve,
            }).ok,
        )
      ) {
        hasSelectableModel = true;
        break;
      }
    }
    if (!hasSelectableModel) {
      blockReason = resolve(msg("No model is currently available for this chat."));
    }
  }

  return {
    resolvedTarget,
    selection,
    draft: input.draftSnapshot.prompt,
    canSelect: blockReason === null,
    blockReason,
    entries,
    providerStatuses,
    activeThread,
    activeRuntime,
    lockedProvider,
    modelPickerLockedProvider,
    lockedInstanceId,
    lockedContinuationGroupKey: providerSelection.lockedContinuationGroupKey,
    supportsProviderSwitchingViaHandoff,
    threadStarted,
    activeProjectId,
  };
}

export function validateConsoleModelApply(
  input: ConsoleModelLogicInput & {
    readonly selection: ModelSelection;
    readonly resolveDraftKey?: (target: ComposerThreadTarget) => string | null;
  },
): ConsoleModelApplyResult {
  const resolve = input.resolve ?? mSource;
  const state = resolveConsoleModelState(input);
  if (state.resolvedTarget.kind === "none" || state.resolvedTarget.kind === "invalid") {
    return { ok: false, message: state.resolvedTarget.reason };
  }
  if (!input.canOperateThread) {
    return { ok: false, message: resolve(msg("This connection cannot change threads.")) };
  }
  if (input.multipleModelSelections !== null) {
    return {
      ok: false,
      message: resolve(msg("Model changes are unavailable while comparing multiple models.")),
    };
  }
  if (
    !input.selection ||
    typeof input.selection !== "object" ||
    typeof input.selection.instanceId !== "string" ||
    input.selection.instanceId.trim().length === 0
  ) {
    return { ok: false, message: resolve(msg("Choose a valid account and model.")) };
  }
  const entry = state.entries.find(
    (candidate) => candidate.instanceId === input.selection.instanceId,
  );
  if (!entry) {
    return { ok: false, message: resolve(msg("That account is no longer available.")) };
  }
  if (!state.activeThread) {
    return { ok: false, message: resolve(msg("This chat is not ready yet.")) };
  }
  const entryReason = getEntryBlockReason(entry, {
    settings: input.settings,
    hasLiveSettings: input.hasLiveSettings,
    managedPolicy: input.managedPolicy,
    projectId: state.activeProjectId,
    lockedProvider: state.lockedProvider,
    modelPickerLockedProvider: state.modelPickerLockedProvider,
    lockedInstanceId: state.lockedInstanceId,
    lockedContinuationGroupKey: state.lockedContinuationGroupKey,
    supportsProviderSwitchingViaHandoff: state.supportsProviderSwitchingViaHandoff,
    activeRuntime: state.activeRuntime,
    entries: state.entries,
    activeThread: state.activeThread,
    resolve,
  });
  if (entryReason !== null) {
    return { ok: false, message: entryReason };
  }
  const modelResult = getModelBlockReason(entry, input.selection.model, {
    settings: input.settings,
    nowMs: input.nowMs,
    resolve,
  });
  if (!modelResult.ok) {
    return modelResult;
  }
  let nextOptions: ReadonlyArray<ProviderOptionSelection> | undefined;
  if (input.selection.options !== undefined) {
    const validatedOptions = validateExplicitOptions(
      modelResult.descriptors,
      input.selection.options,
      resolve,
    );
    if (!validatedOptions.ok) {
      return validatedOptions;
    }
    nextOptions = validatedOptions.options;
  } else {
    const draftModelState = input.draftSnapshot.modelState;
    const draftSelection = draftModelSelectionApplies(draftModelState, state.threadStarted)
      ? draftModelState.modelSelectionByProvider[entry.instanceId]
      : undefined;
    const candidateOptions =
      draftSelection !== undefined &&
      isSameModel(
        {
          providers: state.providerStatuses,
          selectedProvider: entry.driverKind,
          settings: input.settings,
        },
        draftSelection,
        { instanceId: entry.instanceId, model: modelResult.slug },
      )
        ? draftSelection.options
        : state.activeThread.modelSelection.instanceId === entry.instanceId &&
            isSameModel(
              {
                providers: state.providerStatuses,
                selectedProvider: entry.driverKind,
                settings: input.settings,
              },
              state.activeThread.modelSelection,
              { instanceId: entry.instanceId, model: modelResult.slug },
            )
          ? state.activeThread.modelSelection.options
          : undefined;
    nextOptions = filterValidOptions(modelResult.descriptors, candidateOptions);
  }
  if (input.resolveDraftKey && !input.resolveDraftKey(state.resolvedTarget.draftTarget)) {
    return { ok: false, message: resolve(msg("This chat draft is no longer available.")) };
  }
  return {
    ok: true,
    draftTarget: state.resolvedTarget.draftTarget,
    selection: createModelSelection(entry.instanceId, modelResult.slug, nextOptions),
  };
}
