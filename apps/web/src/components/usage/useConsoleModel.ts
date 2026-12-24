import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ModelSelection,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useShallow } from "zustand/react/shallow";

import {
  resolveComposerDraftKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import {
  getClientSettings,
  mergeEnvironmentSettings,
  useEnvironmentSettings,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readProject, useProject, useThreadStatus } from "../../state/entities";
import { readEnvironmentProviders, useEnvironmentProviders } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { draftFanoutSelectionsAtom } from "../chat/chatViewSend";
import type {
  ConsoleModelDraftSnapshot,
  ConsoleModelLogicInput,
  ResolvedConsoleTarget,
} from "./consoleModel.logic";
import {
  resolveConsoleModelState,
  resolveConsoleTarget,
  validateConsoleModelApply,
} from "./consoleModel.logic";
import type { ConsoleView } from "./consoleView";

const EMPTY_FANOUT_ATOM = Atom.make<ReadonlyArray<ModelSelection> | null>(null);
const EMPTY_MODEL_SELECTION_BY_PROVIDER = {};

function readFlatDraftSnapshot(
  state: ReturnType<typeof useComposerDraftStore.getState>,
  target: ConsoleModelInput["target"],
) {
  if (target === null) {
    return {
      draftSession: null,
      promotedRedirect: null,
      prompt: "",
      activeProvider: null,
      modelSelectionByProvider: EMPTY_MODEL_SELECTION_BY_PROVIDER,
      modelSelectionExplicit: false,
    };
  }
  if (target.kind === "server") {
    const draft = state.getComposerDraft(target.threadRef);
    return {
      draftSession: state.getDraftSessionByRef(target.threadRef),
      promotedRedirect: null,
      prompt: draft?.prompt ?? "",
      activeProvider: draft?.activeProvider ?? null,
      modelSelectionByProvider:
        draft?.modelSelectionByProvider ?? EMPTY_MODEL_SELECTION_BY_PROVIDER,
      modelSelectionExplicit: draft?.modelSelectionExplicit === true,
    };
  }
  const draftSession = state.getDraftSession(target.draftId);
  const promotedRedirect = state.getPromotedDraftRedirect(target.draftId);
  const draft = state.getComposerDraft(
    promotedRedirect ?? draftSession?.promotedTo ?? target.draftId,
  );
  return {
    draftSession,
    promotedRedirect,
    prompt: draft?.prompt ?? "",
    activeProvider: draft?.activeProvider ?? null,
    modelSelectionByProvider: draft?.modelSelectionByProvider ?? EMPTY_MODEL_SELECTION_BY_PROVIDER,
    modelSelectionExplicit: draft?.modelSelectionExplicit === true,
  };
}

function toDraftSnapshot(
  flat: ReturnType<typeof readFlatDraftSnapshot>,
): ConsoleModelDraftSnapshot {
  return {
    draftSession: flat.draftSession,
    promotedRedirect: flat.promotedRedirect,
    prompt: flat.prompt,
    modelState: {
      activeProvider: flat.activeProvider,
      modelSelectionByProvider: flat.modelSelectionByProvider,
      modelSelectionExplicit: flat.modelSelectionExplicit,
    },
  };
}

function readLiveThreadRef(
  target: ConsoleModelInput["target"],
  draftSnapshot: ConsoleModelDraftSnapshot,
): ScopedThreadRef | null {
  if (target === null) return null;
  if (target.kind === "server") return target.threadRef;
  return draftSnapshot.promotedRedirect ?? draftSnapshot.draftSession?.promotedTo ?? null;
}

function readRouteThreadKey(
  target: ConsoleModelInput["target"],
  draftSnapshot: ConsoleModelDraftSnapshot,
  environmentId: EnvironmentId,
): string | null {
  const serverRef = readLiveThreadRef(target, draftSnapshot);
  if (serverRef !== null) {
    return serverRef.environmentId === environmentId ? scopedThreadKey(serverRef) : null;
  }
  const session = draftSnapshot.draftSession;
  if (session === null || session.environmentId !== environmentId) return null;
  return scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId));
}

export type ConsoleModelInput = Pick<
  ConsoleView,
  "target" | "shell" | "projection" | "entries" | "environmentId"
> &
  Pick<ConsoleModelLogicInput, "projectIds">;

export function useConsoleModel(input: ConsoleModelInput): {
  resolvedTarget: ResolvedConsoleTarget;
  selection: ModelSelection | null;
  draft: string;
  canSelect: boolean;
  blockReason: string | null;
  apply: (selection: ModelSelection) => void;
} {
  const messages = useMessages();
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(input.environmentId));
  const settings = useEnvironmentSettings(input.environmentId);
  const managedPolicy = useManagedPolicy(input.environmentId);
  const canOperateThread = useEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope);
  const providersByEnvironment = useEnvironmentProviders();
  const nowMinute = useNowMinute();
  const flatDraftSnapshot = useComposerDraftStore(
    useShallow((store) => readFlatDraftSnapshot(store, input.target)),
  );
  const draftSnapshot = toDraftSnapshot(flatDraftSnapshot);
  const liveThreadRef = readLiveThreadRef(input.target, draftSnapshot);
  const sameEnvThreadRef =
    liveThreadRef !== null && liveThreadRef.environmentId === input.environmentId
      ? liveThreadRef
      : null;
  const threadStatus = useThreadStatus(sameEnvThreadRef);
  const routeThreadKey = readRouteThreadKey(input.target, draftSnapshot, input.environmentId);
  const multipleModelSelections = useAtomValue(
    routeThreadKey === null ? EMPTY_FANOUT_ATOM : draftFanoutSelectionsAtom(routeThreadKey),
  );
  const resolvedTarget = resolveConsoleTarget({
    environmentId: input.environmentId,
    projectIds: input.projectIds,
    target: input.target,
    shell: input.shell,
    projection: input.projection,
    threadDeleted: threadStatus === "deleted",
    draftSession: draftSnapshot.draftSession,
    promotedRedirect: draftSnapshot.promotedRedirect,
    resolve: messages,
  });
  const activeProjectId =
    resolvedTarget.kind === "server" || resolvedTarget.kind === "draft"
      ? resolvedTarget.projectId
      : null;
  const activeProject = useProject(
    activeProjectId === null ? null : scopeProjectRef(input.environmentId, activeProjectId),
  );
  const state = resolveConsoleModelState({
    environmentId: input.environmentId,
    projectIds: input.projectIds,
    target: input.target,
    shell: input.shell,
    projection: input.projection,
    threadDeleted: threadStatus === "deleted",
    entries: input.entries,
    liveProviders: providersByEnvironment.get(input.environmentId),
    settings,
    hasLiveSettings: serverSettings !== null,
    managedPolicy,
    project: activeProject,
    draftSnapshot,
    canOperateThread,
    multipleModelSelections,
    nowMs: Date.parse(`${nowMinute}:00Z`),
    resolve: messages,
  });

  const apply = useStableCallback((nextSelection: ModelSelection) => {
    const store = useComposerDraftStore.getState();
    const liveDraftSnapshot = toDraftSnapshot(readFlatDraftSnapshot(store, input.target));
    const liveServerRef = readLiveThreadRef(input.target, liveDraftSnapshot);
    const sameEnvLiveServerRef =
      liveServerRef !== null && liveServerRef.environmentId === input.environmentId
        ? liveServerRef
        : null;
    const liveShell =
      sameEnvLiveServerRef === null
        ? input.shell
        : appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(sameEnvLiveServerRef));
    const liveProjection =
      sameEnvLiveServerRef === null
        ? input.projection
        : Option.getOrNull(
            appAtomRegistry.get(environmentThreadDetails.stateAtom(sameEnvLiveServerRef)).data,
          );
    const liveThreadDeleted =
      sameEnvLiveServerRef !== null &&
      appAtomRegistry.get(environmentThreadDetails.statusAtom(sameEnvLiveServerRef)) === "deleted";
    const liveRouteThreadKey = readRouteThreadKey(
      input.target,
      liveDraftSnapshot,
      input.environmentId,
    );
    const liveMultipleModelSelections =
      liveRouteThreadKey === null
        ? null
        : appAtomRegistry.get(draftFanoutSelectionsAtom(liveRouteThreadKey));
    const liveServerSettings = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(input.environmentId),
    );
    const liveSettings = mergeEnvironmentSettings(
      liveServerSettings ?? DEFAULT_SERVER_SETTINGS,
      getClientSettings(),
    );
    const liveManagedPolicy = appAtomRegistry
      .get(environmentServerConfigsAtom)
      .get(input.environmentId)?.managedPolicy;
    const liveResolvedTarget = resolveConsoleTarget({
      environmentId: input.environmentId,
      projectIds: input.projectIds,
      target: input.target,
      shell: liveShell,
      projection: liveProjection,
      threadDeleted: liveThreadDeleted,
      draftSession: liveDraftSnapshot.draftSession,
      promotedRedirect: liveDraftSnapshot.promotedRedirect,
      resolve: messages,
    });
    const liveProjectId =
      liveResolvedTarget.kind === "server" || liveResolvedTarget.kind === "draft"
        ? liveResolvedTarget.projectId
        : null;
    const liveProject =
      liveProjectId === null
        ? null
        : readProject(scopeProjectRef(input.environmentId, liveProjectId));
    const result = validateConsoleModelApply({
      environmentId: input.environmentId,
      projectIds: input.projectIds,
      target: input.target,
      shell: liveShell,
      projection: liveProjection,
      threadDeleted: liveThreadDeleted,
      entries: input.entries,
      liveProviders: readEnvironmentProviders(input.environmentId),
      settings: liveSettings,
      hasLiveSettings: liveServerSettings !== null,
      managedPolicy: liveManagedPolicy,
      project: liveProject,
      draftSnapshot: liveDraftSnapshot,
      canOperateThread: readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope),
      multipleModelSelections: liveMultipleModelSelections,
      nowMs: Date.now(),
      resolve: messages,
      selection: nextSelection,
      resolveDraftKey: (draftTarget: ComposerThreadTarget) =>
        resolveComposerDraftKey(useComposerDraftStore.getState(), draftTarget),
    });
    if (!result.ok) {
      throw new Error(result.message);
    }
    store.setModelSelection(result.draftTarget, result.selection, {
      explicit: true,
      replaceOptions: true,
    });
  });

  return {
    resolvedTarget: state.resolvedTarget,
    selection: state.selection,
    draft: state.draft,
    canSelect: state.canSelect,
    blockReason: state.blockReason,
    apply,
  };
}
