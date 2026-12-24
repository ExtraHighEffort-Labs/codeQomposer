import {
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Check, ZoomIn } from "lucide-react";
import { useRef, useState } from "react";
import ChatMarkdown from "../ChatMarkdown";
import { InboxOverlay } from "../sidebar/InboxOverlay";

type QuestionOption = ThreadUserInputQuestion["options"][number];
const optionValue = (option: QuestionOption) => option.value ?? option.label;

export function useQuestionOptionPreview({
  question,
  answer,
  threadRef,
  cwd,
  disabled,
  onSelect,
  inChat,
}: {
  question: ThreadUserInputQuestion;
  answer: PendingUserInputDraftAnswer | undefined;
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
  disabled: boolean;
  onSelect: (value: string) => void;
  inChat?: boolean;
}) {
  const gt = useGT();
  const opener = useRef<HTMLButtonElement>(null);
  const [previewValue, setPreviewValue] = useState<string | null>(null);
  const previews = question.options.filter((option) => option.preview?.trim());
  const current = previews.find((option) => optionValue(option) === previewValue);
  const selected = (value: string) => isPendingUserInputOptionSelected(question, answer, value);
  return {
    visual: previews.length > 1 && previews.length === question.options.length,
    open: !!current,
    thumbnail: (option: QuestionOption) =>
      option.preview?.trim() && (
        <div className="cq-ib-thumb" inert aria-hidden>
          <ChatMarkdown text={option.preview} cwd={cwd} threadRef={threadRef} lineBreaks />
        </div>
      ),
    zoom: (option: QuestionOption) =>
      option.preview?.trim() && (
        <button
          type="button"
          className="cq-ib-zoom"
          aria-haspopup="dialog"
          aria-label={gt`Try it` + " · " + option.label}
          onClick={(event) => {
            opener.current = event.currentTarget;
            setPreviewValue(optionValue(option));
          }}
        >
          <ZoomIn size={14} aria-hidden />
          <span>{gt`Try it`}</span>
        </button>
      ),
    dialog: previews.length > 0 && (
      <InboxOverlay
        open={!!current}
        close={() => setPreviewValue(null)}
        opener={opener}
        title={current?.label ?? ""}
        description={current?.description}
        actions={
          <>
            <button type="button" className="cq-letter-chat" onClick={() => setPreviewValue(null)}>
              {gt`Back`}
            </button>
            {!disabled && current && (
              <button
                type="button"
                className="cq-letter-primary"
                onClick={() => {
                  const value = optionValue(current);
                  if (!selected(value)) onSelect(value);
                  setPreviewValue(null);
                }}
              >
                {gt`Use this option`}
                <Check aria-hidden />
              </button>
            )}
          </>
        }
      >
        {current?.preview && (
          <>
            {previews.length > 1 && (
              <div className="cq-ib-preview-switch" data-chat={inChat}>
                {previews.map((option) => (
                  <button
                    type="button"
                    key={optionValue(option)}
                    aria-pressed={current === option}
                    onClick={() => setPreviewValue(optionValue(option))}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            )}
            <div className="cq-ib-preview-content" key={optionValue(current)}>
              <ChatMarkdown text={current.preview} cwd={cwd} threadRef={threadRef} lineBreaks />
            </div>
          </>
        )}
      </InboxOverlay>
    ),
  };
}
