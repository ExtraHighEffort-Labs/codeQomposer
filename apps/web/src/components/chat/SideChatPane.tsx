import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { T, useGT, useMessages } from "gt-react";
import { Link2Icon, MessageCircleQuestionMarkIcon, Trash2Icon, XIcon } from "lucide-react";
import { useContext, useState } from "react";

import { useClosedViewStore } from "../../closedViewStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { ComposerHandleContext } from "../../composerHandleContext";
import { useClientSettings } from "../../hooks/useSettings";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { releaseComposerDraftUploads } from "../../lib/composerDraftUploads";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { readLocalApi } from "../../localApi";
import { type ThreadSurface, useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatView from "../ChatView";
import { PoppedOutThreadState } from "../ThreadPopoutHost";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BackgroundThreadContext } from "./backgroundThread";
import { SideAnswerAction } from "./SideAnswer";
import { isSideChatOf } from "./SideAnswer.logic";
import { AgentRunsContext } from "./AgentRuns";
import "./SideChatPane.css";

/** The side chat half of `SideThreadPane`, which hosts its panel actions in the parent's panel. */
export function SideChatPane(props: {
  readonly parentRef: ScopedThreadRef;
  readonly surface: ThreadSurface;
  readonly parentPanel: SideChatParentPanel;
  readonly poppedOut: boolean;
  readonly onClose: () => void;
}) {
  const { parentRef, surface } = props;
  const { threadId } = surface;
  const gt = useGT();
  const m = useMessages();
  const colorScheme = useRenderedAppearance();
  const threadRef = scopeThreadRef(parentRef.environmentId, threadId);
  const shell = useQuietThreadShell(threadRef);
  const agents = useContext(AgentRunsContext);
  const main = agents?.main ?? parentRef;
  const snapshotLoaded = useEnvironmentShellHasSnapshot(parentRef.environmentId);
  const canOperate = useEnvironmentScope(parentRef.environmentId, AuthOrchestrationOperateScope);
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const confirmThreadDelete = useClientSettings((settings) => settings.confirmThreadDelete);
  const [deleting, setDeleting] = useState(false);
  // Closing an unused side chat deletes it, which would leave the link unreadable.
  const canAddToChat =
    canOperate &&
    shell !== null &&
    shell.environmentId === threadRef.environmentId &&
    shell.latestUserMessageAt !== null &&
    isSideChatOf(main, threadRef, shell);
  const addToChat = () => {
    if (!canAddToChat || !readEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope))
      return;
    useComposerDraftStore
      .getState()
      .addThreadContexts(main, [threadContextRecord(threadRef, shell.title)], {
        insertAtCaret: false,
      });
  };

  const deleteSideChat = async () => {
    if (!canOperate || shell === null || deleting) return;
    if (confirmThreadDelete) {
      const api = readLocalApi();
      if (!api) return;
      const confirmed = await settlePromise(() =>
        api.dialogs.confirm(
          [
            gt`Delete side chat "${{ title: shell.title }}"?`,
            gt`This permanently clears its conversation history.`,
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    if (!readEnvironmentScope(parentRef.environmentId, AuthOrchestrationOperateScope)) return;
    setDeleting(true);
    const result = await deleteThread({
      environmentId: parentRef.environmentId,
      input: { threadId },
    });
    setDeleting(false);
    if (result._tag === "Success") {
      releaseComposerDraftUploads(threadRef);
      useComposerDraftStore.getState().clearDraftThread(threadRef);
      useRightPanelStore.getState().closeSurface(parentRef, surface.id);
      useClosedViewStore.getState().forget({ kind: "panel-tab", threadRef: parentRef, surface });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not delete the side chat`,
        description: thrownErrorMessage(error, m),
      });
    }
  };

  return (
    <div
      data-side-chat-pane={threadId}
      data-testid="side-thread-pane"
      data-empty={shell?.latestUserMessageAt === null || undefined}
      style={{ colorScheme }}
      className="@container/side-chat h-full min-h-0 min-w-0"
    >
      <div
        data-side-chat-body=""
        className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
      >
        <div data-side-chat-heading="">
          <MessageCircleQuestionMarkIcon size={16} aria-hidden />
          <h2 className="min-w-0 flex-1 text-sm font-semibold">
            <T>Side question</T>
          </h2>
          {shell && shell.latestUserMessageAt !== null && (
            <span className="truncate text-xs text-muted-foreground">{shell.title}</span>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={gt`Link side chat in main draft`}
                  aria-disabled={!canAddToChat || undefined}
                  onClick={addToChat}
                >
                  <Link2Icon aria-hidden />
                </Button>
              }
            />
            <TooltipPopup side="bottom">
              {canAddToChat
                ? gt`Add a link to the main draft`
                : gt`Available after the first message.`}
            </TooltipPopup>
          </Tooltip>
          <Button
            variant="ghost-destructive"
            size="icon-sm"
            aria-label={gt`Delete side chat`}
            disabled={!canOperate || shell === null || deleting}
            onClick={() => void deleteSideChat()}
          >
            <Trash2Icon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Close side chat`}
            onClick={() => {
              props.onClose();
              requestWorkspaceFocus({ area: "composer", selector: '[contenteditable="true"]' });
            }}
          >
            <XIcon />
          </Button>
        </div>
        {shell && canOperate && (
          <SideAnswerAction
            main={main}
            side={threadRef}
            onBrought={() => {
              props.onClose();
              if (agents) agents.onMain();
              else
                requestWorkspaceFocus({ area: "composer", selector: '[contenteditable="true"]' });
            }}
          />
        )}
        {shell === null ? (
          snapshotLoaded ? (
            <p className="p-3 text-xs text-muted-foreground">
              <T>This side chat was deleted.</T>
            </p>
          ) : null
        ) : props.poppedOut ? (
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
