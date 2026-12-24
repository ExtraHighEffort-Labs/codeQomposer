import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  derivePendingThreadRequests,
  userInputDraftKey,
  type ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { CircleAlert, MessageCircleQuestion, Monitor, ShieldCheck, Terminal } from "lucide-react";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import type { AttentionItem } from "../../state/attention";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment, useEnvironmentThread } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  DEFAULT_APPROVAL_OPTIONS,
  type ApprovalOption,
  useApprovalOptionLabel,
} from "../chat/ComposerPendingApprovalActions";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { useInboxAgent } from "./InboxList";
import { approvalBackground } from "./InboxApproval.logic";
import { useInboxDecision } from "./InboxDecisions";

function AllowOnce({
  approval,
  threadRef,
  live,
}: {
  approval: ThreadPendingApproval;
  threadRef: ScopedThreadRef;
  live: boolean;
}) {
  const gt = useGT();
  const decision = useInboxDecision(threadRef, approval.requestId);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const target = userInputDraftKey(threadRef.environmentId, threadRef.threadId, approval.requestId);
  const drafting = usePendingUserInputAnswers((drafts) =>
    Object.values(drafts[target] ?? {}).some((answer) => answer.customAnswer?.trim()),
  );
  const label = useApprovalOptionLabel();
  const options: readonly ApprovalOption[] = approval.options ?? DEFAULT_APPROVAL_OPTIONS;
  const option = options.find((o) => o.decision === "accept");
  if (
    drafting ||
    !option ||
    option.warning ||
    approval.responseCapability !== "live" ||
    !canOperate ||
    !live
  )
    return null;
  const disabled = decision.state === "sending" || decision.state === "sent";
  async function approve() {
    if (disabled || !decision.record("sending")) return;
    try {
      const result = await respond({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, requestId: approval.requestId, decision: "accept" },
      });
      if (result._tag === "Success") decision.record("sent", "allowed");
      else decision.record("failed");
    } catch {
      decision.record("failed");
    }
  }
  return (
    <>
      <button
        type="button"
        className="fi-secondary"
        disabled={disabled}
        onClick={() => void approve()}
      >
        {decision.state === "sent"
          ? gt`Allowed once`
          : decision.state === "sending"
            ? gt`Sending…`
            : label(option, gt`Approve once`)}
      </button>
      {decision.state === "failed" && (
        <span role="alert">{gt`Could not approve. Open the request to try again.`}</span>
      )}
    </>
  );
}

export function InboxSpotlight({
  item,
  reason,
  machine,
  timestamp,
  project,
  onOpen,
  onChat,
}: {
  item: AttentionItem;
  reason: string;
  machine: string;
  timestamp: string;
  project: string;
  onOpen: () => void;
  onChat: () => void;
}) {
  const gt = useGT();
  const { thread, kind } = item;
  const request = thread.source.pendingRuntimeRequest;
  const eligible = (kind === "approval" || kind === "question") && request && !request.userOnly;
  const detail = useEnvironmentThread(
    eligible ? thread.environmentId : null,
    eligible ? thread.id : null,
  );
  const projection = Option.getOrNull(detail.data);
  const requests =
    eligible && projection?.thread.id === thread.id
      ? derivePendingThreadRequests(projection)
      : null;
  const approval =
    kind === "approval"
      ? requests?.approvals.find(
          (a) => a.requestId === request?.id && a.requestKind === request.kind,
        )
      : undefined;
  const question =
    kind === "question"
      ? requests?.userInputs.find((q) => q.requestId === request?.id)?.questions[0]
      : undefined;
  const { agent, entry } = useInboxAgent(item);
  const time = useRelativeTimeState(timestamp);
  const stopped = kind === "limited" || kind === "failed";
  const Icon = stopped ? CircleAlert : kind === "approval" ? ShieldCheck : MessageCircleQuestion;
  const type = stopped
    ? gt`Stopped`
    : kind === "approval"
      ? gt`Approval`
      : kind === "question"
        ? gt`Question`
        : gt`Guest message`;
  const command =
    approval?.requestKind === "command" && projection
      ? approvalBackground(projection, approval.requestId).command
      : null;
  const short = command && command.length <= 56 && /^[ -~]+$/.test(command);
  const headline = command
    ? gt`Let ${{ agent }} run this command?`
    : kind === "approval"
      ? gt`${{ agent }} needs your approval`
      : question && question.question.length <= 86
        ? question.question
        : kind === "question"
          ? gt`${{ agent }} has a question`
          : thread.title;
  const summary =
    approval?.reason ||
    (approval?.detail && approval.detail.trim() !== command?.trim() ? approval.detail : null) ||
    (question && headline !== question.question
      ? question.question
      : command
        ? gt`Check the command and where it will run before you approve.`
        : reason);
  return (
    <div className="fi-intro">
      <div className="fi-meta">
        <strong data-kind={kind}>
          <Icon size={15} aria-hidden />
          {type}
        </strong>
        <span>
          {entry && (
            <ProviderInstanceIcon
              driverKind={entry.driverKind}
              displayName={agent}
              showBadge={false}
              iconClassName="size-4"
            />
          )}
          {agent}
        </span>
        <span>{thread.title}</span>
        {time.status === "relative" && <time dateTime={timestamp}>{time.label}</time>}
      </div>
      <h2 dir="auto">{headline}</h2>
      <p dir="auto">{summary}</p>
      <div className="fi-location">
        {short ? (
          <>
            <Terminal size={15} aria-hidden />
            <code dir="ltr">{command}</code>
          </>
        ) : (
          <span>{project}</span>
        )}
        <span>
          <Monitor size={14} aria-hidden />
          {machine}
        </span>
      </div>
      <div className="fi-buttons">
        <button type="button" className="fi-primary" onClick={onOpen}>
          {stopped
            ? gt`Review run`
            : kind === "question"
              ? gt`Answer question`
              : gt`Review request`}
          <kbd aria-hidden>Enter</kbd>
        </button>
        {short && approval && !approval.fullAccessOverride ? (
          <AllowOnce
            approval={approval}
            threadRef={scopeThreadRef(thread.environmentId, thread.id)}
            live={detail.status === "live"}
          />
        ) : (
          <button type="button" className="fi-secondary" onClick={onChat}>
            {gt`Open chat`}
          </button>
        )}
      </div>
    </div>
  );
}
