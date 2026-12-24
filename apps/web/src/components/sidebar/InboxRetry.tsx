import { workspacePreparationRetryRunIds } from "@t3tools/client-runtime/state/turn-item-presentation";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type RunId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { MessageSquare, RotateCcw, RotateCw } from "lucide-react";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentThread } from "../../state/threads";
import { useRetryWorkspacePreparation } from "../chat/useWorktreeSetup";
import { InboxOverlay } from "./InboxOverlay";

/** The way on from a stopped run. Only a failed workspace setup can run again from here. */
export function InboxRetry({
  threadRef,
  runId,
  openChat,
  reconnect,
}: {
  threadRef: ScopedThreadRef;
  /** Null when there is no run to offer again. */
  runId: RunId | null;
  openChat: () => void;
  /** Set while the machine is out of reach, when no other way on can work yet. */
  reconnect?: { readonly busy: boolean; readonly run: () => void } | undefined;
}) {
  const gt = useGT();
  const thread = useEnvironmentThread(threadRef.environmentId, threadRef.threadId);
  const projection = Option.getOrNull(thread.data);
  const canEdit = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const retry = useRetryWorkspacePreparation(threadRef);
  const [step, setStep] = useState<"idle" | "confirm" | "pending" | "done" | "failed">("idle");
  const pending = step === "pending";
  const retryable =
    runId !== null &&
    canEdit &&
    thread.status === "live" &&
    projection?.thread.id === threadRef.threadId &&
    workspacePreparationRetryRunIds(projection.runs, projection.turnItems).has(runId);
  // Left as it was, the dialog would open by itself once the run can be retried again.
  if (!retryable && !pending && step !== "idle") setStep("idle");
  const next = reconnect ? "reconnect" : retryable && step !== "done" ? "retry" : "chat";
  const close = () => setStep("idle");
  async function submit() {
    if (pending || !retryable) return;
    setStep("pending");
    setStep((await retry(runId)) ? "done" : "failed");
  }
  return (
    <>
      {/* One button for every next step, so the keyboard keeps its place when the step changes. */}
      <button
        type="button"
        className="fi-primary"
        aria-keyshortcuts={next === "chat" ? "C" : "R"}
        aria-haspopup={next === "retry" ? "dialog" : undefined}
        aria-disabled={reconnect?.busy || undefined}
        onClick={() => {
          if (next === "chat") openChat();
          else if (next === "retry") setStep("confirm");
          else if (!reconnect?.busy) reconnect?.run();
        }}
      >
        {next === "reconnect" ? (
          <RotateCw size={16} aria-hidden />
        ) : next === "retry" ? (
          <RotateCcw size={16} aria-hidden />
        ) : (
          <MessageSquare size={16} aria-hidden />
        )}
        {next === "chat"
          ? gt`Open chat`
          : next === "retry"
            ? gt`Retry step`
            : reconnect?.busy
              ? gt`Connecting…`
              : gt`Reconnect`}
        <kbd aria-hidden>{next === "chat" ? "C" : "R"}</kbd>
      </button>
      {next !== "chat" && (
        <button type="button" className="fi-secondary" aria-keyshortcuts="C" onClick={openChat}>
          {gt`Open chat`}
          <kbd aria-hidden>C</kbd>
        </button>
      )}
      <InboxOverlay
        title={gt`Retry this step?`}
        open={retryable && step !== "idle" && step !== "done"}
        close={close}
        busy={pending}
        actions={
          <>
            <button type="button" className="cq-letter-chat" disabled={pending} onClick={close}>
              {gt`Cancel`}
            </button>
            <button
              type="button"
              className="cq-letter-primary"
              disabled={pending}
              onClick={() => void submit()}
            >
              {pending ? gt`Sending…` : gt`Retry step`}
              <RotateCcw aria-hidden />
            </button>
          </>
        }
      >
        <p>{gt`Retry workspace setup and resume this run.`}</p>
        {step === "failed" && <p role="alert">{gt`Try again`}</p>}
      </InboxOverlay>
    </>
  );
}
