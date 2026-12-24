import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CheckCircle2Icon } from "lucide-react";
import { useId, useLayoutEffect, useRef, type RefObject } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useEnvironmentScopeDenied } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import type { Thread } from "../../types";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { mergedPullRequestNumber } from "./settledComposer.logic";

/** What stands in the composer's place while a thread is settled. */
export function SettledComposerBar({
  thread,
  offline,
  hasDraft,
  composerFormRef,
  onLeave,
}: {
  thread: Thread;
  offline: boolean;
  hasDraft: boolean;
  composerFormRef: RefObject<HTMLFormElement | null>;
  /** Called when the composer returns while the focus is here. */
  onLeave: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const canUnsettle = !useEnvironmentScopeDenied(
    thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  // Unsettling a settle that has not reached its environment only drops it, so it works offline.
  const pendingSync = useAtomValue(
    threadEnvironment.pendingSyncAtom(thread.environmentId),
    (threads) => threads.has(thread.id),
  );
  const { unsettleThread } = useThreadActions();
  const bar = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus between the hidden composer and this bar
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node) return;
    // Hiding the composer would drop the focus on the page, mid-sentence for whoever is typing.
    if (composerFormRef.current?.contains(node.ownerDocument.activeElement)) {
      node.focus({ preventScroll: true });
    }
    return () => {
      if (node.contains(node.ownerDocument.activeElement)) onLeave();
    };
  }, [composerFormRef, onLeave]);

  const unsettle = async () => {
    const result = await unsettleThread(scopeThreadRef(thread.environmentId, thread.id));
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Failed to unsettle thread`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      }),
    );
  };

  const merged = mergedPullRequestNumber(thread);
  return (
    <div
      ref={bar}
      tabIndex={-1}
      role="group"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-note`}
      data-settled-composer=""
      className="relative z-10 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-border bg-card py-2.5 ps-4 pe-2.5 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 basis-48">
        <p id={`${id}-title`} className="font-medium">
          {thread.settledAt
            ? gt`Settled ${{ time: formatRelativeTimeLabel(thread.settledAt, m, nowMs) }}`
            : gt({ context: "thread status" })`Settled`}
          {merged !== null && (
            <span className="font-normal text-muted-foreground">
              {" · "}
              {gt`Pull request #${{ number: merged }} merged`}
            </span>
          )}
        </p>
        <p id={`${id}-note`} className="text-muted-foreground text-xs">
          {pendingSync
            ? gt`Waiting to sync with its environment`
            : !canUnsettle
              ? gt`View only. Unsettle from a session with permission.`
              : offline
                ? gt`Reconnect to unsettle.`
                : hasDraft
                  ? gt`Closed until you unsettle it. Your draft is kept.`
                  : gt`Closed until you unsettle it.`}
        </p>
      </div>
      {canUnsettle && (pendingSync || !offline) && (
        <Button
          size="sm"
          variant="outline"
          onClick={(event) => {
            // Safari leaves a clicked button unfocused; the returning composer takes focus from here.
            event.currentTarget.focus();
            void unsettle();
          }}
        >
          {gt`Unsettle`}
        </Button>
      )}
    </div>
  );
}
