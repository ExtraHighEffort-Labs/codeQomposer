import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { selectLatestSubagentsByChildThread } from "@t3tools/client-runtime/state/thread-relationships";
import {
  normalizeSubagentStatus,
  reconcileProjectedSubagentWithShell,
} from "@t3tools/client-runtime/state/thread-subagents";
import { resolveActiveThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import {
  AuthOrchestrationOperateScope,
  isOrchestrationV2WorkActive,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, ArrowUpRightIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { ComposerHandleContext } from "../../composerHandleContext";
import { useRenderedAppearance } from "../../hooks/useTheme";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { hostRightPanel, rightPanelHostRef, type ThreadSurface } from "../../rightPanelStore";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentShellStatus } from "../../state/shell";
import { threadEnvironment, useEnvironmentThread, useThreadLoadFailure } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadPopout } from "../../threadPopoutStore";
import {
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
} from "../../threadRoutes";
import { textDirection } from "../../textDirection";
import ChatView from "../ChatView";
import { PoppedOutThreadState } from "../ThreadPopoutHost";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { AgentElapsed } from "./AgentElapsed";
import { BackgroundThreadContext } from "./backgroundThread";
import { SideChatPane } from "./SideChatPane";
import { closeThreadFindIn } from "./threadFindStore";
import { ThreadRelationshipIcon, threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import {
  projectionToTimingSource,
  resolvePanelSubagentStopTarget,
  toSubagentElapsedInput,
} from "./threadSubagentsPanel.logic";

export function SubagentPaneHeader(props: {
  readonly title: string;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly onBackToSubagents?: (() => void) | undefined;
  readonly onOpenInMainView?: (() => void) | undefined;
  readonly onClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div data-side-chat-heading="">
      {props.onBackToSubagents ? (
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Back to subagents`}
              onClick={props.onBackToSubagents}
            >
              <ArrowLeftIcon />
            </Button>
          }
          label={gt`Back to subagents`}
          side="bottom"
        />
      ) : null}
      {props.leading}
      <h2
        className="min-w-0 flex-1 truncate text-sm font-semibold"
        dir={textDirection(props.title)}
      >
        {props.title}
      </h2>
      {props.trailing}
      {props.onOpenInMainView ? (
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Open in main view`}
              onClick={props.onOpenInMainView}
            >
              <ArrowUpRightIcon />
            </Button>
          }
          label={gt`Open in main view`}
          side="bottom"
        />
      ) : null}
      {props.onClose ? (
        <Button variant="ghost" size="icon-sm" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      ) : null}
    </div>
  );
}

/** Names a subagent's pane, with how its work stands and the way to stop it. */
function SubagentHeading(props: {
  readonly parentRef: ScopedThreadRef;
  readonly threadId: ThreadId;
  readonly onBackToSubagents: (() => void) | undefined;
  readonly onOpenInMainView: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const { parentRef, threadId } = props;
  const { environmentId } = parentRef;
  const gt = useGT();
  const m = useMessages();
  const threadRef = scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const thread = shell ?? projection?.thread ?? null;
  // `EnvironmentThreadShell` omits `creationSource`; read the underlying wire shell or projection thread.
  const threadMeta =
    shell?.source ??
    (projection
      ? {
          lineage: projection.thread.lineage,
          creationSource: projection.thread.creationSource,
          activeRunId: resolveActiveThreadRun(projection)?.id ?? null,
          latestRunId: latestExecutedRun(projection.runs)?.id ?? null,
        }
      : null);
  const ownerParentId = thread?.lineage.parentThreadId ?? null;
  const ownerParentRef =
    ownerParentId !== null && ownerParentId !== threadId
      ? scopeThreadRef(environmentId, ownerParentId)
      : parentRef;
  const ownerParentProjection = useQuietThreadProjection(ownerParentRef)?.projection;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(environmentId),
  );
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const stopWorkflowCommand = useAtomCommand(orchestrationEnvironment.stopWorkflow, {
    reportFailure: false,
  });
  const [stopping, setStopping] = useState(false);

  const matchedSubagent = selectLatestSubagentsByChildThread(
    ownerParentProjection?.subagents ?? [],
  ).get(threadId);
  const timingSource = shell?.source ?? projectionToTimingSource(projection);
  const reconciledSubagent =
    matchedSubagent === undefined
      ? null
      : reconcileProjectedSubagentWithShell(matchedSubagent, timingSource);
  const status =
    reconciledSubagent !== null
      ? normalizeSubagentStatus(reconciledSubagent.status)
      : timingSource !== null
        ? normalizeSubagentStatus(
            timingSource.activityRunStatus ??
              (timingSource.status === "queued" ? "pending" : timingSource.status),
          )
        : null;
  const running = status !== null && isOrchestrationV2WorkActive(status);
  const providerInstanceId =
    thread?.modelSelection.instanceId ?? matchedSubagent?.providerInstanceId;
  const provider = providers?.find((entry) => entry.instanceId === providerInstanceId);
  const stopTarget = resolvePanelSubagentStopTarget({
    subagent: matchedSubagent,
    childThreadId: threadId,
    childThread: threadMeta,
    active: running,
    canOperate,
    canOperateWorkflow,
  });

  const stopSubagent = async () => {
    if (stopTarget === null || stopping) return;
    setStopping(true);
    const result =
      stopTarget.kind === "workflow"
        ? await stopWorkflowCommand({ environmentId, input: stopTarget.input })
        : await interruptTurn({ environmentId, input: stopTarget.input });
    setStopping(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title:
          stopTarget.kind === "workflow"
            ? gt`Could not stop workflow`
            : gt`Could not stop subagent`,
      });
    }
  };

  const timing =
    status === null
      ? null
      : toSubagentElapsedInput({
          status,
          startedAt:
            reconciledSubagent !== null
              ? reconciledSubagent.startedAt
              : (timingSource?.activityRunStartedAt ?? timingSource?.latestRunStartedAt ?? null),
          completedAt: running
            ? null
            : reconciledSubagent !== null
              ? reconciledSubagent.completedAt
              : (timingSource?.latestRunCompletedAt ?? null),
        });
  const showElapsed = timing !== null && deriveSubagentElapsedMs(timing, 0) !== null;

  return (
    <SubagentPaneHeader
      title={thread === null ? gt`Subagent` : formatSubagentDisplayTitle(thread.title)}
      onBackToSubagents={props.onBackToSubagents}
      onOpenInMainView={thread !== null ? props.onOpenInMainView : undefined}
      onClose={props.onClose}
      leading={
        <ThreadRelationshipIcon
          driver={provider?.driver ?? matchedSubagent?.driver}
          provider={provider}
          status={status}
        />
      }
      trailing={
        <>
          {status !== null ? (
            <span className="flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground">
              <span
                className={
                  running ? "text-info" : status === "failed" ? "text-destructive" : undefined
                }
              >
                {threadRelationshipStatusLabel(status, m)}
              </span>
              {showElapsed && timing !== null ? (
                <>
                  <span aria-hidden>·</span>
                  <AgentElapsed agent={timing} compact />
                </>
              ) : null}
            </span>
          ) : null}
          {stopTarget !== null ? (
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={
                    stopTarget.kind === "workflow" ? gt`Stop entire workflow` : gt`Stop subagent`
                  }
                  disabled={stopping}
                  onClick={() => void stopSubagent()}
                >
                  {stopping ? (
                    <Spinner size="xs" />
                  ) : (
                    <SquareIcon className="size-3 fill-current text-destructive" />
                  )}
                </Button>
              }
              label={
                stopTarget.kind === "workflow" ? <T>Stop entire workflow</T> : <T>Stop subagent</T>
              }
              side="bottom"
            />
          ) : null}
        </>
      }
    />
  );
}

/**
 * A side chat or a subagent beside its parent: the thread's own chat, which decides its bottom,
 * the composer or the read-only bar, as it does on the main screen.
 */
export default function SideThreadPane(props: {
  /** The thread whose panel shows the tab. */
  readonly parentRef: ScopedThreadRef;
  readonly surface: ThreadSurface;
  readonly parentPanel: SideChatParentPanel;
  readonly onClose: () => void;
  readonly onBackToSubagents?: (() => void) | undefined;
  readonly onOpenInMainView?: (() => void) | undefined;
}) {
  const { parentRef, surface } = props;
  const { threadId } = surface;
  const colorScheme = useRenderedAppearance();
  const threadRef = scopeThreadRef(parentRef.environmentId, threadId);
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the parent panel as host in the panel store, and closes this side chat's find with its pane
  useEffect(() => {
    // A popped-out thread is not shown here, so its panel actions stay its own.
    if (poppedOut) return;
    const ref = scopeThreadRef(parentRef.environmentId, threadId);
    const unhost = hostRightPanel(ref, parentRef);
    return () => {
      unhost();
      // Crossing the sheet breakpoint remounts the pane in the same commit, which re-hosts it.
      queueMicrotask(() => {
        if (rightPanelHostRef(ref) === ref) closeThreadFindIn(scopedThreadKey(ref));
      });
    };
  }, [parentRef, poppedOut, threadId]);
  const shell = useQuietThreadShell(threadRef);
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(
    useEnvironmentShellStatus(parentRef.environmentId),
  );
  // The shell can leave an idle subagent out, so its own detail says whether it still exists.
  const unlistedRef = shell === null ? threadRef : null;
  const unlistedDetail = useEnvironmentThread(
    unlistedRef?.environmentId ?? null,
    unlistedRef?.threadId ?? null,
  );
  useOpenThreadFamily(threadRef, bootstrapComplete && shell === null);
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: shell !== null,
    serverThreadDeleted: shell?.deletedAt != null,
    unlistedThreadDetail: unlistedDetail,
    draftThreadExists: false,
  });
  const load = useThreadLoadFailure(
    unlistedRef?.environmentId ?? null,
    unlistedRef?.threadId ?? null,
  );
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const thread = shell ?? projection?.thread ?? null;
  if (sideThreadKindOf(shell?.source ?? projection?.thread ?? null) === "side-chat") {
    return (
      <SideChatPane
        parentRef={parentRef}
        surface={surface}
        parentPanel={props.parentPanel}
        poppedOut={poppedOut}
        onClose={props.onClose}
      />
    );
  }

  return (
    <div
      data-side-chat-pane={threadId}
      data-testid="side-thread-pane"
      style={{ colorScheme }}
      className="@container/side-chat h-full min-h-0 min-w-0"
    >
      <div
        data-side-chat-body=""
        className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
      >
        <SubagentHeading
          parentRef={parentRef}
          threadId={threadId}
          onBackToSubagents={props.onBackToSubagents}
          onOpenInMainView={props.onOpenInMainView}
          onClose={() => {
            props.onClose();
            requestWorkspaceFocus({ area: "composer", selector: '[contenteditable="true"]' });
          }}
        />
        {renderState === "missing" ? (
          <p className="p-3 text-xs text-muted-foreground">
            <T>This thread is no longer available.</T>
          </p>
        ) : load.failed && bootstrapComplete && thread === null ? (
          <div className="flex flex-col items-start gap-2 p-3 text-xs text-muted-foreground">
            <p>
              <T>Could not load this thread</T>
            </p>
            <Button size="xs" variant="outline" onClick={load.retry}>
              <T>Try again</T>
            </Button>
          </div>
        ) : (renderState === "loading" || renderState === "failed") &&
          thread === null ? null : poppedOut ? (
          <PoppedOutThreadState threadRef={threadRef} />
        ) : (
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                environmentId={parentRef.environmentId}
                threadId={threadId}
                routeKind="server"
                embedded={props.parentPanel}
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        )}
      </div>
    </div>
  );
}
