import { useGT } from "gt-react";
import { ArrowLeft, ArrowRight, MessageSquare, Send } from "lucide-react";
import type { ReactNode } from "react";

export function RequestQuestionFooter({
  index,
  count,
  reviewing,
  sending,
  disabled,
  complete,
  onBack,
  onChat,
  onDismiss,
  onPreview,
  startTurn,
  children,
}: {
  index: number;
  count: number;
  reviewing: boolean;
  sending: boolean;
  disabled: boolean;
  /** Every answer is filled in and has somewhere to go, which only sending needs. */
  complete: boolean;
  onBack: () => void;
  onChat: () => void;
  onDismiss: (() => void) | undefined;
  onPreview: (() => void) | undefined;
  startTurn: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const submitting = reviewing || count === 1;
  const last = index + 1 === count;
  return (
    <div className="cq-rq-actions cq-rq-answer-actions relative" data-chat-composer-footer="true">
      {reviewing || index > 0 ? (
        <button type="button" className="cq-rq-secondary" disabled={sending} onClick={onBack}>
          <ArrowLeft size={15} aria-hidden />
          {gt`Back`}
        </button>
      ) : onDismiss ? (
        <button
          type="button"
          className="cq-rq-secondary"
          disabled={sending}
          onClick={onDismiss}
          aria-label={gt`Dismiss question without answering`}
          data-pending-user-input-dismiss
        >
          {gt`Dismiss`}
        </button>
      ) : (
        <button type="button" className="cq-rq-secondary" disabled={sending} onClick={onChat}>
          <MessageSquare size={15} aria-hidden />
          {gt`Chat instead`}
        </button>
      )}
      {onPreview && (
        <button
          type="button"
          className="cq-rq-secondary cq-rq-pin"
          disabled={sending}
          onClick={onPreview}
        >
          {gt`Pin feedback in Preview`}
        </button>
      )}
      <div className="cq-rq-send">
        {children}
        <button
          type="submit"
          className="cq-rq-primary"
          disabled={disabled || sending || (submitting && !complete)}
        >
          {sending
            ? gt`Sending…`
            : submitting
              ? startTurn
                ? gt`Start new turn`
                : reviewing
                  ? gt`Send answers`
                  : gt`Send answer`
              : last
                ? gt`Review answers`
                : gt`Next`}
          {submitting ? <Send size={15} aria-hidden /> : <ArrowRight size={16} aria-hidden />}
        </button>
      </div>
    </div>
  );
}
