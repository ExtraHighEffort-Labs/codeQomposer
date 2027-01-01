import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  deriveThreadPendingBackgroundTasks,
  deriveThreadStructureRuntime,
  presentRunStop,
} from "@t3tools/client-runtime/state/thread-execution";
import type {
  OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ScopedThreadRef,
  ServerProvider,
  ThreadDesign,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  type ComposerThreadTarget,
  composerTargetKey,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { useRightPanelStore } from "~/rightPanelStore";
import { designEnvironment } from "~/state/design";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { cancelHeldComposerSend } from "../chat/preparingComposerImages";
import { designRetryMessage } from "../chat/implementDesignSend";
import { useTickets } from "../tickets/useTickets";
import { toastManager } from "../ui/toast";
import { designActivity, designAvailable, designBuildState } from "./designDraft.logic";
import {
  type DesignMode,
  type DesignStudio,
  useDesignViewRequest,
  useMainDesignStudio,
} from "./designStudio";

/** Mirrors the server, which refuses a Design turn on any other provider. */
const canDesign = ({
  design,
  supportedRuntimeModes,
}: Pick<ServerProvider, "design" | "supportedRuntimeModes">) =>
  design?.available === true &&
  (design.protection === "checked" ||
    supportedRuntimeModes?.includes("approval-required") !== false);

export function useDesignStudio(input: {
  /** The server has Design Mode and this chat can use it. Nothing shows otherwise. */
  readonly offered: boolean;
  /** The user's Design feature switch. */
  readonly enabled: boolean;
  readonly threadRef: ScopedThreadRef | null;
  readonly started: boolean;
  /** Not a pop-out or a background chat: the one the command palette acts on. */
  readonly main: boolean;
  readonly canOperate: boolean;
  readonly draftTarget: ComposerThreadTarget;
  readonly stored: ThreadDesign | undefined;
  readonly runs: readonly OrchestrationV2Run[] | undefined;
  readonly activeRunId: RunId | null;
  readonly provider: ProviderInstanceEntry | null;
  /** The agent the server has for this conversation; a new pick reaches it with the next message. */
  readonly storedInstanceId: ProviderInstanceId | null;
  readonly providers: readonly ProviderInstanceEntry[];
  readonly severalModels: boolean;
  readonly offline: boolean;
  /** Some folder here has Git, or none is known to lack it yet. */
  readonly hasGit: boolean;
  readonly editingQueued: boolean;
  readonly tabOpen: boolean;
  /** The panel is a sheet over the chat. */
  readonly sheet: boolean;
}) {
  const { threadRef, started, draftTarget, provider, sheet } = input;
  const gt = useGT();
  const m = useMessages();
  const touch = useMediaQuery({ pointer: "coarse" });
  const setDesign = useOrchestrationCommand(threadEnvironment.setDesign, { reportFailure: false });
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);
  const [pending, setPending] = useState<{ key: string; mode: DesignMode } | null>(null);
  const [codeStart, setCodeStart] = useState<{ key: string; accepted: boolean } | null>(null);
  const starting = useRef(new Set<string>());
  const startingCode = codeStart !== null && codeStart.key === threadKey;
  if (codeStart?.accepted && (!startingCode || input.stored?.mode === "code")) setCodeStart(null);
  // By chat: this component stays mounted while the user moves between chats.
  const [viewed, setViewed] = useState<
    Readonly<Record<string, { readonly id: string; readonly draftRevision: number | null } | null>>
  >({});
  const changes = useRef(new Map<string, Promise<AtomCommandResult<void, unknown>>>());

  const offered = input.offered && threadRef !== null;
  const query = useEnvironmentQuery(
    offered && started && (input.stored !== undefined || input.tabOpen)
      ? designEnvironment.state({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const state = query.data;
  const draftRevision = state?.draftRevision ?? state?.revision ?? 0;
  const available = designAvailable({
    enabled: input.enabled,
    stored: input.stored,
    runs: input.runs,
    state,
  });

  // Several models start several ordinary conversations, so none of them would be a Design one.
  const mode: DesignMode =
    input.severalModels || startingCode
      ? "code"
      : pending !== null && pending.key === threadKey
        ? pending.mode
        : (input.stored?.mode ?? "code");
  const viewOnly = !input.canOperate ? "access" : sheet || touch ? "device" : null;
  const unsupported = (entry: ProviderInstanceEntry) =>
    canDesign(entry.snapshot)
      ? null
      : (entry.snapshot.design?.detail ??
        gt`${{ agent: entry.displayName }} can't be used for Design here. Choose another agent.`);
  const storedProvider =
    started && provider !== null && input.storedInstanceId !== provider.instanceId
      ? input.providers.find(({ instanceId }) => instanceId === input.storedInstanceId)
      : undefined;
  const blocked = input.severalModels
    ? gt`Design works with one model at a time.`
    : viewOnly === "device"
      ? gt`You can only look at designs on this screen size. Open this chat on a computer to change one.`
      : provider === null
        ? gt`Add a provider to use Design.`
        : (unsupported(provider) ??
          (storedProvider === undefined || canDesign(storedProvider.snapshot)
            ? null
            : gt`Send a message with ${{ agent: provider.displayName }} first. Then you can switch to Design.`));
  const locked = startingCode
    ? gt`Switching to Code…`
    : started && input.offline
      ? gt`Reconnect to switch between Design and Code.`
      : input.editingQueued
        ? gt`A queued message keeps the mode it was sent in.`
        : null;

  const send = async (ref: ScopedThreadRef, next: DesignMode) => {
    const result = await setDesign({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, design: { mode: next } },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const detail = thrownErrorMessage(squashAtomCommandFailure(result), m);
      toastManager.add({
        type: "error",
        title: next === "design" ? gt`Could not switch to Design` : gt`Could not switch to Code`,
        ...(detail ? { description: detail } : {}),
      });
    }
    return mapAtomCommandResult(result, () => undefined);
  };
  const setMode = useStableCallback((next: DesignMode) => {
    if (threadRef === null || threadKey === null || !input.canOperate || next === mode) return;
    const refusal = locked ?? (next === "design" ? blocked : null);
    if (refusal !== null) {
      toastManager.add({ type: "info", title: refusal });
      return;
    }
    // A send waiting for its pictures was pressed under the other mode.
    cancelHeldComposerSend(composerTargetKey(draftTarget));
    if (!started) {
      useComposerDraftStore.getState().setDraftThreadContext(draftTarget, {
        design: { mode: next },
      });
      return;
    }
    setPending({ key: threadKey, mode: next });
    const sent = send(threadRef, next);
    changes.current.set(threadKey, sent);
    void sent.then(() => {
      if (changes.current.get(threadKey) !== sent) return;
      changes.current.delete(threadKey);
      setPending((current) => (current?.key === threadKey ? null : current));
    });
  });
  /** A design annotation must never be sent as a project edit. */
  const requireDesign = useStableCallback(() => {
    if (mode === "design") return null;
    return locked ?? blocked ?? gt`Switch to Design first.`;
  });
  // Implement sets the mode atomically with dispatch. Until it succeeds, never unlock the thread
  // with a separate command: even saving the draft can fail.
  const beginCode = useStableCallback(() => {
    if (
      !offered ||
      !started ||
      !input.canOperate ||
      locked ||
      threadKey === null ||
      starting.current.has(threadKey)
    )
      return null;
    const key = threadKey;
    starting.current.add(key);
    cancelHeldComposerSend(composerTargetKey(draftTarget));
    setCodeStart({ key, accepted: false });
    return {
      switchToCode: async () => (await send(threadRef, "code"))._tag === "Success",
      finish: (accepted: boolean) => {
        starting.current.delete(key);
        if (accepted) useComposerDraftStore.getState().setTickets(draftTarget, undefined);
        setCodeStart((current) =>
          current?.key === key ? (accepted ? { key, accepted } : null) : current,
        );
      },
    };
  });
  const open = useStableCallback(() => {
    if (threadRef !== null) useRightPanelStore.getState().open(threadRef, "design");
  });
  // A toast's action can come after the draft moved on, or from a chat no longer shown.
  const readDraftRevision = useStableCallback((key: string) =>
    key === threadKey ? draftRevision : null,
  );
  // Bound to its chat, so an answer that arrives after the user moved on changes only that one.
  const view = (id: string | null) => {
    if (threadKey === null) return;
    const next = id === null ? null : { id, draftRevision: readDraftRevision(threadKey) };
    setViewed((current) => ({ ...current, [threadKey]: next }));
  };
  const requested = useDesignViewRequest(({ request }) =>
    request?.threadKey === threadKey ? request.snapshotId : null,
  );
  const loaded = state && state.threadId === threadRef?.threadId ? state.snapshots : null;
  const showRequested = useStableCallback((id: string, found: boolean) => {
    useDesignViewRequest.setState({ request: null });
    if (found) view(id);
    else toastManager.add({ type: "info", title: gt`That design version was deleted.` });
  });
  const requestedFound = loaded?.some((snapshot) => snapshot.id === requested) ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes a request made outside this chat, which has to wait for the server's design
  useEffect(() => {
    if (requested !== null && requestedFound !== null) showRequested(requested, requestedFound);
  }, [requested, requestedFound, showRequested]);
  const backToDesign = useStableCallback(() => {
    if (threadRef === null) return;
    // Going on designing means the draft: a version left on screen would hide the agent's work.
    view(null);
    open();
    setMode("design");
  });
  const toggle = useStableCallback(() => {
    if (!offered || !available || !input.canOperate) return false;
    if (mode === "design") setMode("code");
    else if (locked === null && blocked === null) backToDesign();
    else setMode("design");
    return true;
  });

  const activeRun =
    input.activeRunId === null
      ? undefined
      : input.runs?.findLast((run) => run.id === input.activeRunId);
  const running = offered && started && !input.offline && activeRun?.status === "running";
  const hasBuild = offered && started && input.runs?.some((run) => run.design?.mode === "code");
  const last = input.runs?.at(-1);
  const retry = offered && input.canOperate && last?.design?.mode === "design" ? last.id : null;
  const projection = useQuietThreadProjection(
    running || hasBuild || retry ? threadRef : null,
  )?.projection;
  const shell = useQuietThreadShell(hasBuild ? threadRef : null);
  const activity = designActivity(
    activeRun,
    running &&
      projection &&
      deriveThreadStructureRuntime(projection)?.status === "running" &&
      presentRunStop(projection) === null
      ? projection
      : undefined,
  );
  const hasSwarmBuild =
    hasBuild && input.runs?.some((run) => run.design?.mode === "code" && run.design.swarm);
  const { board } = useTickets(
    hasSwarmBuild && threadRef && projection
      ? { threadRef, projectId: projection.thread.projectId }
      : null,
  );
  const implementation =
    hasBuild && projection
      ? designBuildState(
          projection,
          [
            ...deriveThreadPendingBackgroundTasks(projection),
            ...(shell?.pendingBackgroundTasks ?? []),
          ],
          activity.running === "code" ? input.activeRunId : null,
          board,
        )
      : null;

  const shown = threadKey === null ? null : (viewed[threadKey] ?? null);
  const openRequestId = state?.openRequestId ?? null;
  const canOpenItself = offered && started && !sheet;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an agent's request to show the design arrives from the server and opens the panel, which is an external store
  useEffect(() => {
    if (threadRef !== null && canOpenItself && openRequestId !== null)
      useRightPanelStore.getState().openRequestedDesign(threadRef, openRequestId);
  }, [threadRef, canOpenItself, openRequestId]);

  const studio: DesignStudio | null = offered
    ? {
        threadRef,
        started,
        available,
        mode,
        blocked,
        locked,
        protection:
          provider === null || !canDesign(provider.snapshot)
            ? null
            : (provider.snapshot.design?.protection ?? "enforced"),
        comparable: input.hasGit,
        protectionDetail: provider?.snapshot.design?.detail ?? null,
        viewOnly,
        ...activity,
        turnPending:
          implementation?.pending === true ||
          (activeRun !== undefined &&
            ["preparing", "starting", "running", "waiting"].includes(activeRun.status)),
        builtSnapshotId: implementation?.builtSnapshotId ?? null,
        build: implementation?.build ?? null,
        setMode,
        backToDesign,
        beginCode,
        startingCode,
        retryRunId:
          retry && designRetryMessage(projection, threadRef.threadId, retry) ? retry : null,
        open,
        state,
        error: query.isPending ? null : query.error,
        refresh: query.refresh,
        viewing: state?.snapshots.find(({ id }) => id === shown?.id) ?? null,
        draftChanged:
          shown !== null && shown.draftRevision !== null && draftRevision !== shown.draftRevision,
        view,
      }
    : null;
  const mainStudio = input.main && available ? studio : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this chat's design actions to the command palette, which is mounted outside the chat
  useEffect(() => {
    if (mainStudio === null) return;
    useMainDesignStudio.setState({ studio: mainStudio });
    return () => {
      if (useMainDesignStudio.getState().studio === mainStudio)
        useMainDesignStudio.setState({ studio: null });
    };
  }, [mainStudio]);

  return {
    studio,
    entered: () => {
      if (offered && started && query.error) query.refresh();
    },
    requireDesign,
    toggle,
    /** Waits for a mode change on its way to the server, so a message sent right after runs in it. */
    settled: async (): Promise<AtomCommandResult<void, unknown>> =>
      (threadKey === null ? undefined : await changes.current.get(threadKey)) ??
      AsyncResult.success(undefined),
    /** A provider that can't design would fail the next message while Design is on. */
    modelDisabledReason:
      offered && mode === "design"
        ? (instanceId: ProviderInstanceId) => {
            const entry = input.providers.find((candidate) => candidate.instanceId === instanceId);
            return entry ? unsupported(entry) : null;
          }
        : null,
  };
}
