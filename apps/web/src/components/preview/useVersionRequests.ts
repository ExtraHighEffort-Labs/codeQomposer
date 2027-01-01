import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { PreviewVersion, RunId, ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { useThreadHistory } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { historyPrompt } from "./PreviewVersionHistory.logic";

export type RequestForVersion = (version: PreviewVersion) => {
  text: string;
  at: string | null;
} | null;

export interface EarlierRequests {
  readonly loading: boolean;
  readonly failed: boolean;
  readonly load: () => void;
}

/** What was asked for each version. Only the part of the chat loaded here can be read. */
export function useVersionRequests(
  threadRef: ScopedThreadRef,
  projection: ThreadStructure | null,
): { readonly promptFor: RequestForVersion; readonly earlier: EarlierRequests | null } {
  const history = useThreadHistory(threadRef);
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier version requests",
    reportFailure: false,
  });
  const requests = new Map<RunId, Extract<ThreadStructureTurnItem, { type: "user_message" }>>();
  for (const { item } of projection?.visibleTurnItems ?? []) {
    if (
      item.type === "user_message" &&
      item.threadId === threadRef.threadId &&
      item.runId &&
      !requests.has(item.runId)
    ) {
      requests.set(item.runId, item);
    }
  }
  const gap = history.gaps?.at(-1);
  return {
    promptFor: (version) => {
      const user = requests.get(version.runId);
      return user?.text.trim()
        ? {
            text: historyPrompt(user.text, (id) => {
              const record = user.context?.records.find((entry) => entry.contextId === id);
              return record && !("payload" in record) && record.kind === "preview-annotation"
                ? record.comment
                : undefined;
            }),
            at: user.startedAt ? DateTime.formatIso(user.startedAt) : null,
          }
        : null;
    },
    earlier:
      history.hasMoreHistory || gap
        ? {
            loading: history.loading,
            failed: history.error !== null,
            load: () =>
              void loadEarlier({
                environmentId: threadRef.environmentId,
                input: {
                  threadId: threadRef.threadId,
                  ...(gap ? { gapSeamItemId: gap.seamItemId } : {}),
                },
              }),
          }
        : null,
  };
}
