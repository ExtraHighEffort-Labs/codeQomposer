import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { createContext, use, type ReactNode } from "react";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { readThreadPreviewState } from "~/previewStateStore";
import { useAssistantMessageText } from "~/state/entities";
import { useFeedbackReceipts } from "./FeedbackReceipts";
import { FeedbackResults } from "./FeedbackResults";
import { feedbackRunForReceipt, receiptInThread } from "./FeedbackResults.logic";
import { usePreviewFeedback } from "./FeedbackWorkspace";
import type { FeedbackReceipt } from "./feedbackTypes";
import type { FeedbackSource } from "./feedbackSession";

interface FeedbackTurn {
  receipt: FeedbackReceipt;
  assistantId: string | undefined;
  numbered: boolean;
}

const Turns = createContext<ReadonlyMap<string, readonly FeedbackTurn[]> | null>(null);

export function FeedbackTurns({
  projection,
  children,
}: {
  projection: ThreadStructure | null;
  children: ReactNode;
}) {
  const receipts = useFeedbackReceipts();
  if (!receipts.length) return <Turns value={null}>{children}</Turns>;
  const byRun = new Map<string, FeedbackTurn[]>();
  for (const stored of receipts) {
    const receipt = receiptInThread(stored, projection);
    if (!receipt) continue;
    const run = feedbackRunForReceipt(receipt, projection);
    if (!run) continue;
    const assistantId = projection?.turnItems.findLast(
      (item) => item.runId === run && item.type === "assistant_message",
    )?.id;
    const entries = byRun.get(run) ?? [];
    const numbered = !projection?.turnItems.some(
      (item) =>
        item.runId === run &&
        item.type === "user_message" &&
        item.context?.records.some(
          (record) =>
            record.kind === "preview-annotation" &&
            !("payload" in record) &&
            record.annotationId !== receipt.id,
        ),
    );
    entries.push({ receipt, assistantId, numbered });
    byRun.set(run, entries);
  }
  return <Turns value={byRun}>{children}</Turns>;
}

export function useFeedbackTurn(runId: string) {
  return use(Turns)?.get(runId);
}

export function savedFeedbackSource(
  ref: ScopedThreadRef,
  version: PreviewVersion,
  src: string,
): FeedbackSource {
  const { tabId, width, height, port, route } = version;
  return {
    tabId,
    version,
    frame: {
      runtimeTabId: previewRuntimeTabId(ref, readThreadPreviewState(ref).serverEpoch, tabId),
      url: port === null ? "about:blank" : `http://localhost:${port}${route}`,
      title: null,
      src,
      width,
      height,
    },
  };
}

export function VersionFeedback({
  entry,
  threadRef,
  version,
  before,
  show,
  compare,
}: {
  entry: FeedbackTurn;
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
  before: PreviewVersion | null;
  show: (version: PreviewVersion) => void;
  compare: (before: PreviewVersion, after: PreviewVersion) => void;
}) {
  const workspace = usePreviewFeedback();
  const response = useAssistantMessageText(threadRef, entry.assistantId);
  if (!workspace) return null;
  const { receipt } = entry;
  const accept = (accepted: readonly string[]) =>
    void workspace.session.keepReceipt({ ...receipt, accepted });
  return (
    <FeedbackResults
      receipt={receipt}
      threadRef={threadRef}
      version={version}
      before={before}
      response={response ?? ""}
      numbered={entry.numbered}
      onAccept={accept}
      onViewBefore={() => before && show(before)}
      onKeep={() => {
        accept(receipt.pins.map((pin) => pin.id));
        show(version);
      }}
      onCompare={() => before && compare(before, version)}
      onPin={
        workspace.submit && workspace.state.ready && !receipt.design
          ? (src) => {
              if (workspace.state.draft) {
                workspace.resume();
                return;
              }
              show(version);
              workspace.start(savedFeedbackSource(threadRef, version, src));
            }
          : null
      }
    />
  );
}
