import { createContext, useContext } from "react";
import type { MessageId, RunId, ScopedThreadRef } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { useGT } from "gt-react";
import { ChevronLeft, ChevronRight, Undo2, CornerUpLeft } from "lucide-react";
import { PreviewVersionsContext } from "../preview/PreviewVersionsContext";
import { deriveRevertTurnCountByUserMessageId } from "~/session-logic";
import { formatShortTimestamp } from "~/timestampFormat";
import { useDiffPanelStore } from "../../diffPanelStore";
import { Tool } from "./ChangesShared";
import "./workspaceMessages.css";

type RewindInput = Parameters<typeof deriveRevertTurnCountByUserMessageId>[0];

export const WorkspaceMessagesContext = createContext<{
  timelineEntries: RewindInput["timelineEntries"];
  /** Where unloaded history sits, so a message after a gap never reverts to the wrong turn. */
  historyGaps: RewindInput["historyGaps"];
  threadStartCheckpointAvailable: boolean;
  availableRevertTurnCounts: RewindInput["availableRevertTurnCounts"];
  onRevert: ((count: number, id: MessageId) => void) | null;
} | null>(null);

export function ReturnToReply({
  runId,
  assistantMessageId,
  onChat,
}: {
  runId: RunId;
  assistantMessageId: MessageId | null;
  onChat: () => void;
}) {
  const gt = useGT();
  const versions = useContext(PreviewVersionsContext);
  return (
    <button
      type="button"
      className="cr-btn"
      onClick={() => {
        onChat();
        versions?.setJump({ id: "reply:" + runId, runId, assistantMessageId });
      }}
    >
      <CornerUpLeft size={14} />
      {versions ? gt`Return to reply` : gt`Back to chat`}
    </button>
  );
}

export function WorkspaceMessages({
  threadRef,
  turns,
  selected,
  timestampFormat,
  onChat,
}: {
  threadRef: ScopedThreadRef;
  turns: readonly ThreadCheckpointSummary[];
  selected: ThreadCheckpointSummary;
  onChat: (() => void) | undefined;
  timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const chat = useContext(WorkspaceMessagesContext);
  const index = turns.indexOf(selected);
  const older = turns[index + 1];
  const newer = turns[index - 1];
  const select = (turn: ThreadCheckpointSummary) =>
    useDiffPanelStore.getState().selectTurn(threadRef, turn.runId);
  const entry = chat?.timelineEntries.find(
    (item) =>
      item.kind === "message" &&
      item.projectedItem?.visibility !== "inherited" &&
      item.message.role === "user" &&
      item.message.runId === selected.runId &&
      (item.message.inputIntent === "turn_start" || item.message.inputIntent === "queued_turn"),
  );
  const message = entry?.kind === "message" ? entry.message : null;
  const target =
    selected.status === "ready" && message && chat?.onRevert
      ? deriveRevertTurnCountByUserMessageId({
          timelineEntries: chat.timelineEntries,
          historyGaps: chat.historyGaps,
          availableRevertTurnCounts: chat.availableRevertTurnCounts,
          threadStartCheckpointAvailable: chat.threadStartCheckpointAvailable,
          checkpoints: turns,
        }).get(message.id)
      : undefined;
  return (
    <nav data-workspace-messages aria-label={gt`Changes by message`}>
      <div className="cr-row">
        <Tool
          icon={ChevronLeft}
          label={gt`Older message`}
          disabled={!older}
          onClick={() => older && select(older)}
        />
        <Tool
          icon={ChevronRight}
          label={gt`Newer message`}
          disabled={!newer}
          onClick={() => newer && select(newer)}
        />
        <time dateTime={selected.completedAt}>
          {formatShortTimestamp(selected.completedAt, timestampFormat)}
        </time>
        <span dir="auto">
          {message?.text.trim() || gt`Turn ${{ count: selected.checkpointTurnCount }}`}
        </span>
        {onChat && (
          <ReturnToReply
            runId={selected.runId}
            assistantMessageId={selected.assistantMessageId}
            onChat={onChat}
          />
        )}
        {message && target !== undefined && (
          <button
            className="cr-btn"
            type="button"
            onClick={() => chat?.onRevert?.(target, message.id)}
          >
            <Undo2 size={14} />
            {gt`Revert to message…`}
          </button>
        )}
      </div>
      {message && target !== undefined && (
        <p>
          {gt`Revert rewinds chat to before this message. Restoring files also undoes later edits, including yours.`}
        </p>
      )}
    </nav>
  );
}
