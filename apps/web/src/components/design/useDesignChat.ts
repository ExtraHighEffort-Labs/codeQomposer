import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { DesignSnapshot, RunId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import type { ComposerHandleRef } from "~/composerHandleContext";
import { useStableCallback } from "~/hooks/useStableCallback";
import { announce } from "~/lib/announce";
import type { DesignTurnRequest } from "../chat/implementDesignSend";
import { useMessageDeliveryStore } from "../chat/messageDelivery";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { DesignChat, DesignStudio } from "./designStudio";

/** Sends the Design tab's requests through the chat's own composer. */
export function useDesignChat(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly draftTarget: ComposerThreadTarget;
  readonly composerRef: ComposerHandleRef;
  readonly send: () => Promise<unknown>;
  readonly focusComposer: () => void;
  readonly returnToChat: () => void;
  readonly maximized: boolean;
  readonly waiting: boolean;
  readonly needsChat: string | null;
  /** Why the composer's send is off for now. */
  readonly notReady: string | null;
  /** A message of this chat is on its way, or its turn has not shown up yet. */
  readonly sending: boolean;
  readonly implement: (request: DesignTurnRequest) => Promise<string | null>;
  readonly review: (() => void) | null;
}) {
  const { composerRef, draftTarget, maximized, waiting, needsChat, returnToChat } = input;
  const gt = useGT();
  const threadKey = input.threadRef === null ? null : scopedThreadKey(input.threadRef);
  const readCovered = useStableCallback(() => (maximized ? threadKey : null));

  /** A maximized tab covers the composer and its error banner, where a failed send returns to. */
  const reportUnsent = (text: string) => {
    if (threadKey === null || readCovered() !== threadKey) return;
    const inDraft = useComposerDraftStore
      .getState()
      .getComposerDraft(draftTarget)
      ?.prompt.includes(text);
    const held = useMessageDeliveryStore
      .getState()
      .held.find(
        ({ threadRef, snapshot, status }) =>
          scopedThreadKey(threadRef) === threadKey &&
          status !== "sending" &&
          snapshot.messageText.includes(text),
      );
    if (!inDraft && held === undefined) return;
    const uncertain = held !== undefined && held.status !== "refused";
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "error",
        title: uncertain ? gt`Message may not have been sent` : gt`Your message was not sent`,
        description: uncertain
          ? gt`Check its delivery before you send it again.`
          : gt`It is waiting in the chat.`,
        actionProps: {
          children: gt`Return to chat`,
          onClick: () => {
            if (readCovered() !== threadKey) return;
            toastManager.close(toastId);
            returnToChat();
          },
        },
      }),
    );
  };

  const ask = useStableCallback((text: string, send: boolean) => {
    const refusal = needsChat ?? (send ? input.notReady : null);
    if (refusal !== null) {
      toastManager.add({ type: "info", title: refusal });
      return false;
    }
    if (
      !composerRef.current?.insertTextAtEnd(text, { ensureLeadingBoundary: true, focus: !send })
    ) {
      toastManager.add({
        type: "error",
        title: gt`The composer is busy; try again once it is ready.`,
      });
      return false;
    }
    if (send) void input.send().finally(() => reportUnsent(text));
    else input.focusComposer();
    return true;
  });

  const buildBlock = waiting
    ? gt`Answer the agent's request in the chat first.`
    : (needsChat ??
      input.notReady ??
      (input.sending ? gt`A message is on its way to the agent.` : null));
  const dispatch = useStableCallback((key: string | null, snapshot: DesignSnapshot) =>
    key === threadKey
      ? buildBlock === null
        ? input.implement({ kind: "implement", snapshot })
        : Promise.resolve(buildBlock)
      : Promise.resolve(gt`You opened another chat before it was sent. The version is saved.`),
  );
  const startCode = useStableCallback(
    async (
      key: string | null,
      beginCode: DesignStudio["beginCode"],
      action: { source: Parameters<DesignChat["implement"]>[0] } | { runId: RunId },
    ) => {
      if (key === null || key !== threadKey || buildBlock !== null) return;
      const start = beginCode();
      if (!start) return;
      let accepted = false;
      const implement = async () => {
        if ("runId" in action) {
          const refusal = await input.implement({
            kind: "retry",
            runId: action.runId,
            switchToCode: async () => {
              accepted = await start.switchToCode();
              return accepted;
            },
          });
          if (refusal !== null) toastManager.add({ type: "error", title: refusal });
          return;
        }
        const snapshot =
          typeof action.source === "function" ? await action.source() : action.source;
        if (!snapshot) return;
        const refusal = await dispatch(key, snapshot);
        const { number } = snapshot;
        if (refusal !== null) {
          toastManager.add({
            type: "error",
            title: gt`Could not start implementing Design D${{ number }}`,
            description: refusal,
          });
          return;
        }
        accepted = true;
        announce(gt`The agent is implementing Design D${{ number }}`);
        if (readCovered() === key) returnToChat();
      };
      await implement()
        .catch(() => {
          toastManager.add({
            type: "error",
            title: gt`Could not send the request. Check the chat before trying again.`,
          });
        })
        .finally(() => {
          start.finish(accepted);
        });
    },
  );
  return {
    maximized,
    waiting,
    needsChat,
    ask,
    returnToChat,
    buildBlock,
    // Bound to its chat: saving the draft first takes a while, and the user may have moved on.
    startCode: startCode.bind(null, threadKey),
    review: input.review,
  };
}
