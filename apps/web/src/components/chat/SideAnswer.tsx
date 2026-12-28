import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  CornerUpLeftIcon,
  MessageCircleQuestionMarkIcon,
  MessagesSquareIcon,
  PencilIcon,
} from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import {
  readComposerDraftPrompt,
  useComposerDraftStore,
  useThreadHasUnsentDraft,
} from "../../composerDraftStore";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { useRightPanelStore } from "../../rightPanelStore";
import { readEnvironmentScope } from "../../state/session";
import {
  readThreadShell,
  useQuietThreadShell,
  useThreadHistory,
  useThreadProjection,
} from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  appendSideAnswer,
  appendSideConversation,
  isSideChatOf,
  latestSideAnswer,
  sideChatAnswers,
  sideQuestionTitle,
} from "./SideAnswer.logic";
import "./SideAnswer.css";

export function SideAnswer({
  main,
  host,
  activeSideId,
  strip,
}: {
  readonly main: ScopedThreadRef;
  readonly host: ScopedThreadRef;
  readonly activeSideId: ThreadId | null;
  /** Where the list goes while the live strip shows. */
  readonly strip: HTMLElement | null;
}) {
  const [lastSideId, setLastSideId] = useState(activeSideId);
  if (activeSideId && activeSideId !== lastSideId) setLastSideId(activeSideId);
  const parent = useQuietThreadShell(main);
  const chats = useAtomValue(environmentThreadShells.sideChatsAtom(main));
  if (
    activeSideId ||
    !parent ||
    parent.lineage.sideChat ||
    parent.deletedAt ||
    host.environmentId !== main.environmentId
  )
    return null;
  // A worker may host a question about itself, but must not pick up unrelated main-chat tabs.
  const ids = new Set<ThreadId>();
  if (lastSideId) ids.add(lastSideId);
  if (host.threadId === main.threadId) {
    for (const chat of chats) ids.add(chat.id);
  }
  if (!ids.size) return null;
  const list = (
    <div data-side-history="">
      {Array.from(ids, (id) => (
        <SideQuestionPill key={id} main={main} host={host} id={id} recent={id === lastSideId} />
      ))}
    </div>
  );
  return strip ? createPortal(list, strip) : list;
}

function SideQuestionPill({
  main,
  host,
  id,
  recent,
}: {
  readonly main: ScopedThreadRef;
  readonly host: ScopedThreadRef;
  readonly id: ThreadId;
  readonly recent: boolean;
}) {
  const gt = useGT();
  const side = scopeThreadRef(host.environmentId, id);
  const shell = useQuietThreadShell(side);
  const detail = useThreadProjection(recent ? side : null);
  const hasDraft = useThreadHasUnsentDraft(side);
  if (!shell || shell.environmentId !== side.environmentId || !isSideChatOf(main, side, shell))
    return null;
  if (detail && detail.environmentId !== side.environmentId) return null;
  const title =
    sideQuestionTitle(main, side, shell, detail?.projection ?? null) ??
    (hasDraft ? gt`Side draft` : null);
  if (!title) return null;
  const open = () => {
    if (!readEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope)) return;
    useRightPanelStore.getState().openThread(host, side.threadId);
    requestWorkspaceFocus({
      area: "panel",
      selector: `[data-side-chat-pane="${CSS.escape(side.threadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
    });
  };
  return (
    <Button
      type="button"
      data-side-answer=""
      size="sm-pill"
      variant="outline"
      onClick={open}
      aria-label={gt`Reopen side question · ${{ title }}`}
    >
      {hasDraft ? <PencilIcon aria-hidden /> : <MessageCircleQuestionMarkIcon aria-hidden />}
      <span className="truncate text-xs font-normal">{title}</span>
      <ChevronRightIcon aria-hidden />
    </Button>
  );
}

export function SideAnswerAction({
  main,
  side,
  onBrought,
}: {
  readonly main: ScopedThreadRef;
  readonly side: ScopedThreadRef;
  readonly onBrought: () => void;
}) {
  const gt = useGT();
  const parent = useQuietThreadShell(main);
  const shell = useQuietThreadShell(side);
  const detail = useThreadProjection(side);
  const history = useThreadHistory(side);
  if (
    !parent ||
    parent.deletedAt ||
    parent.id !== main.threadId ||
    parent.environmentId !== main.environmentId ||
    parent.lineage.sideChat ||
    !shell ||
    shell.environmentId !== side.environmentId ||
    !isSideChatOf(main, side, shell) ||
    shell.latestRun?.status !== "completed" ||
    detail?.environmentId !== side.environmentId
  )
    return null;
  const latestRunId = shell.latestRun.runId;
  const answer = latestSideAnswer(main, side, detail.projection, latestRunId);
  if (!answer) return null;
  const bring = (whole: boolean) => {
    if (!readEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope)) return;
    const current = readThreadShell(side);
    if (
      !current ||
      current.latestRun?.status !== "completed" ||
      current.latestRun.runId !== latestRunId ||
      !isSideChatOf(main, side, current)
    )
      return;
    const prompt = readComposerDraftPrompt(main);
    const next =
      prompt === null
        ? null
        : whole
          ? appendSideConversation(
              prompt,
              sideChatAnswers(main, side, detail.projection, latestRunId),
            )
          : appendSideAnswer(prompt, answer);
    if (next !== null && next !== prompt) useComposerDraftStore.getState().setPrompt(main, next);
    if (next === null || readComposerDraftPrompt(main) !== next) {
      toastManager.add({
        type: "error",
        title: gt`Could not add these quotes. Try linking the side chat instead.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title:
        next === prompt
          ? gt`Already in the main draft`
          : gt`Added to the main draft. Nothing sent.`,
    });
    onBrought();
  };
  const incomplete = history.hasMoreHistory || history.loading || history.error !== null;
  return (
    <div data-side-answer-action="">
      <Button
        type="button"
        variant="outline"
        size="compact"
        onClick={() => bring(false)}
        aria-label={gt`Add to main draft · Latest answer`}
      >
        <CornerUpLeftIcon aria-hidden />
        <T>Add to main draft</T>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="compact"
        disabled={incomplete}
        onClick={() => bring(true)}
        aria-label={gt`Add whole chat to main draft`}
      >
        <MessagesSquareIcon aria-hidden />
        <T>Add whole chat</T>
      </Button>
      {incomplete && (
        <span>
          <T>Load earlier messages to add the whole chat.</T>
        </span>
      )}
    </div>
  );
}
