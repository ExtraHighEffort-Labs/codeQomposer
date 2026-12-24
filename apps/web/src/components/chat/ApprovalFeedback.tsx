import {
  sendApprovalFeedback,
  type ApprovalResponder,
  type ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import { useGT } from "gt-react";
import { ArrowLeft, Send } from "lucide-react";
import { useRef, useState } from "react";

function focusFeedback(field: HTMLTextAreaElement | null) {
  field?.focus();
}

export function ApprovalFeedback({
  approval,
  respond,
  canOperate,
  pending,
  draft,
  onDraft,
  onBack,
}: {
  approval: ThreadPendingApproval;
  respond: ApprovalResponder;
  canOperate: boolean;
  pending: boolean;
  draft: string;
  onDraft: (text: string) => void;
  onBack: () => void;
}) {
  const gt = useGT();
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const locked = pending || status !== "idle";
  const disabled = locked || !canOperate || !draft.trim();
  async function send() {
    if (disabled || busy.current) return;
    busy.current = true;
    setStatus("sending");
    setError(null);
    const sent = await sendApprovalFeedback(approval, draft, respond).catch(() => false);
    if (sent) {
      onDraft("");
      setStatus("sent");
    } else {
      setError(gt`Failed to submit approval decision.`);
      busy.current = false;
      setStatus("idle");
    }
  }
  if (status === "sent")
    return (
      <p className="cq-rq-copy" role="status">
        {gt`Decision sent`}
      </p>
    );
  return (
    <form
      className="cq-rq-feedback"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void send();
      }}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229
        )
          return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!locked) onBack();
        }
        if (
          event.key === "Enter" &&
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat && !disabled) event.currentTarget.requestSubmit();
        }
      }}
      onDragEnter={(event) => event.stopPropagation()}
      onDragOver={(event) => {
        event.stopPropagation();
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        event.stopPropagation();
        if (event.dataTransfer.files.length || event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setError(gt`Feedback can only contain text.`);
        }
      }}
    >
      <textarea
        ref={focusFeedback}
        aria-label={gt`Redirect feedback`}
        placeholder={gt`Describe a different approach…`}
        rows={3}
        maxLength={3000}
        dir="auto"
        value={draft}
        disabled={locked || !canOperate}
        onPaste={(event) => {
          event.stopPropagation();
          if (event.clipboardData.files.length || event.clipboardData.types.includes("Files")) {
            event.preventDefault();
            setError(gt`Feedback can only contain text.`);
          }
        }}
        onChange={(event) => {
          onDraft(event.currentTarget.value);
          setError(null);
        }}
      />
      <footer className="cq-rq-actions">
        <button type="button" className="cq-rq-secondary" disabled={locked} onClick={onBack}>
          <ArrowLeft size={15} aria-hidden />
          {gt`Back`}
        </button>
        <button
          type="submit"
          className="cq-rq-primary"
          disabled={disabled}
          aria-keyshortcuts="Control+Enter Meta+Enter"
        >
          {locked ? gt`Sending…` : gt`Decline & send`}
          <Send size={15} aria-hidden />
        </button>
      </footer>
      {error && (
        <p role="alert" className="cq-rq-approval-error">
          {error}
        </p>
      )}
    </form>
  );
}
