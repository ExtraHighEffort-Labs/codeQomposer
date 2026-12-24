import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { RuntimeRequestId, ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { useClientSettings } from "../../hooks/useSettings";
import { formatChatTimestampTooltip } from "../../timestampFormat";
import { settledAnswers } from "./InboxConversation.logic";
import { Check, CircleCheck, Copy, X } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import { useThreadForPlan } from "../../state/threads";
import { InboxButton } from "./InboxControls";
import { decisionKey } from "./InboxHistory.logic";
import type { useInboxList } from "./InboxList";

export interface WatchedRequest {
  key: string;
  title: string;
  thread: ScopedThreadRef;
  requestId: RuntimeRequestId;
  question: boolean;
  privateInput: boolean;
  draft: string;
}

export function useDepartedRequest({
  active,
  pending,
  threads,
  decisions,
}: ReturnType<typeof useInboxList>) {
  const [closed, setClosed] = useState<WatchedRequest | null>(null);
  const watch = useRef<WatchedRequest | null>(null);
  const key = active?.key;
  const draftKey = active?.reel.draftKey;
  const switchRequest = useEffectEvent((next: string | undefined) => {
    const previous = watch.current;
    if (
      previous &&
      previous.key !== next &&
      !pending.some((p) => p.key === previous.key) &&
      (previous.draft ||
        threads.some(
          (t) =>
            t.environmentId === previous.thread.environmentId && t.id === previous.thread.threadId,
        ))
    ) {
      const decision = decisions.get(decisionKey(previous.thread, previous.requestId));
      if (decision !== "sent" && decision !== "sending") setClosed(previous);
    }
    watch.current = active?.requestId
      ? {
          key: active.key,
          title: active.item.thread.title,
          thread: scopeThreadRef(active.item.thread.environmentId, active.item.thread.id),
          question: active.item.kind === "question",
          privateInput: !!active.item.thread.source.pendingRuntimeRequest?.userOnly,
          requestId: active.requestId,
          draft: "",
        }
      : null;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the last local text before resolution prunes the external draft, without rendering the list on every key.
  useLayoutEffect(() => {
    switchRequest(key);
    if (!draftKey) return;
    const capture = () => {
      const answers = usePendingUserInputAnswers.getState()[draftKey];
      if (watch.current && answers) {
        watch.current.draft = Object.values(answers)
          .flatMap((a) => [...(a.selectedOptionValues ?? []), a.customAnswer?.trim()])
          .filter(Boolean)
          .join("\n");
      }
    };
    capture();
    return usePendingUserInputAnswers.subscribe(capture);
  }, [key, draftKey]);
  return {
    closed: closed && !pending.some((p) => p.key === closed.key) ? closed : null,
    dismiss: () => setClosed(null),
  };
}

export function InboxReceipt({
  request,
  dismiss,
  openChat,
}: {
  request: WatchedRequest;
  dismiss: () => void;
  openChat: () => void;
}) {
  const gt = useGT();
  const [copy, setCopy] = useState<"copied" | "failed" | null>(null);
  const format = useClientSettings((s) => s.timestampFormat);
  const m = useMessages();
  const thread = request.privateInput ? null : request.thread;
  const resolved = useThreadForPlan(thread, (projection) =>
    projection?.runtimeRequests.find((one) => one.id === request.requestId),
  );
  const status = resolved?.status;
  const question = useThreadForPlan(
    status === "resolved" && request.question ? thread : null,
    (projection) =>
      projection?.visibleTurnItems.findLast(
        ({ item }) => item.type === "user_input_request" && item.requestId === request.requestId,
      )?.item,
  );
  const answers =
    question?.type === "user_input_request"
      ? settledAnswers({
          ...question,
          questionAnswer:
            question.questionAnswer ??
            (resolved?.answers
              ? {
                  requestId: request.requestId,
                  answers: resolved.answers,
                  attachmentsByQuestionId: {},
                }
              : undefined),
        })
      : [];
  const result =
    status === "resolved"
      ? request.question
        ? gt`Already answered`
        : gt`Already reviewed`
      : status === "expired"
        ? gt`Request expired`
        : status === "cancelled"
          ? gt`Request withdrawn`
          : gt`This request is no longer in your Inbox.`;
  return (
    <aside className="fi-receipt">
      <div>
        <CircleCheck size={17} aria-hidden />
        <span>{request.title}</span>
        {resolved?.resolvedAt && (
          <time dateTime={DateTime.formatIso(resolved.resolvedAt)}>
            {formatChatTimestampTooltip(DateTime.formatIso(resolved.resolvedAt), format, m)}
          </time>
        )}
        <InboxButton icon={X} label={gt`Dismiss notification`} onClick={dismiss} />
      </div>
      <strong role="status">{result}</strong>
      {answers.length > 0 && (
        <dl>
          {answers.map(({ id, question, answer, files }) => (
            <div key={id}>
              <dt dir="auto">{question}</dt>
              <dd dir="auto">{[answer, ...files].filter(Boolean).join(" · ")}</dd>
            </div>
          ))}
        </dl>
      )}
      {request.draft && (
        <details>
          <summary>{gt`Your unsent draft`}</summary>
          <p dir="auto">{request.draft}</p>
        </details>
      )}
      <div>
        {request.draft && (
          <button
            type="button"
            className="fi-secondary"
            onClick={() =>
              void writeTextToClipboard(request.draft).then(
                () => setCopy("copied"),
                () => setCopy("failed"),
              )
            }
          >
            {copy === "copied" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            {copy === "copied" ? gt`Copied` : gt`Copy draft`}
          </button>
        )}
        <button type="button" className="fi-secondary" onClick={openChat}>
          {gt`Open original chat`}
        </button>
      </div>
      {copy === "failed" && (
        <span role="alert">{gt`Could not copy your draft. Select the text to copy it.`}</span>
      )}
    </aside>
  );
}
