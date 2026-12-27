import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_QUESTION,
  requestConnectionNotice,
} from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { Check, Copy, CornerDownRight, File, ShieldCheck, Terminal } from "lucide-react";
import { memo, use, useRef, useState, type ReactNode } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import type { PendingApproval } from "../../session-logic";
import { useEnvironmentConnection } from "../../state/presentation";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { ApprovalFeedback } from "./ApprovalFeedback";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";
import { RequestCollapsed, RequestHeader } from "./RequestFrame";
import { TimelineRowCtx, type TimelineRowSharedState } from "./timelineRowContext";

const APPROVAL_PRESENTATION = {
  command: {
    label: msg("Command approval"),
    title: msg("Run this command?"),
    detailLabel: msg({ context: "noun, shell command awaiting approval" })`Command`,
    Icon: Terminal,
  },
  "file-change": {
    label: msg("File change approval"),
    title: msg("Allow these file changes?"),
    detailLabel: msg("File change"),
    Icon: File,
  },
  "file-read": {
    label: msg("File read approval"),
    title: msg("Allow file access?"),
    detailLabel: msg("File to read"),
    Icon: File,
  },
  permission: {
    label: msg("App permission approval"),
    title: msg("Grant this permission?"),
    detailLabel: msg("Permission request"),
    Icon: ShieldCheck,
  },
  "mcp-elicitation": {
    label: msg("App access approval"),
    title: msg("Allow this app access?"),
    detailLabel: msg("App access request"),
    Icon: ShieldCheck,
  },
} satisfies Record<
  PendingApproval["requestKind"],
  { label: string; title: string; detailLabel: string | Msg; Icon: typeof Terminal }
>;

function ApprovalDetail({
  approval,
  workspace,
}: {
  approval: PendingApproval;
  workspace?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => showAnchoredCopyErrorToast(ref, error, m),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
  });
  const { label, detailLabel, Icon } = APPROVAL_PRESENTATION[approval.requestKind];
  const command = approval.requestKind === "command";
  const copyLabel = command ? gt`Copy command` : gt`Copy`;
  const text = approval.detail;
  return (
    <div className="cq-rq-command" data-command={command && !!text}>
      <div>
        <Icon size={15} aria-hidden />
        <span>{approval.appName || (command && workspace) || m(detailLabel)}</span>
        {text && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  ref={ref}
                  type="button"
                  disabled={isCopied}
                  aria-label={copyLabel}
                  onClick={() => copyToClipboard(text)}
                />
              }
            >
              {isCopied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
            </TooltipTrigger>
            <TooltipPopup>{copyLabel}</TooltipPopup>
          </Tooltip>
        )}
      </div>
      <ApprovalText
        text={text || m(label)}
        label={m(detailLabel)}
        {...(command ? {} : { className: "font-sans text-muted-foreground" })}
      />
    </div>
  );
}

export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
}: {
  approval: PendingApproval;
}) {
  const {
    pendingApprovals,
    respondingRequestIds,
    canOperateThread,
    onRespondToApproval,
    threadRef,
    workspaceRoot,
    routeThreadKey,
    activeThreadEnvironmentId,
  } = use(TimelineRowCtx);
  return (
    <ApprovalRequest
      key={JSON.stringify([routeThreadKey, approval.requestId])}
      approval={approval}
      threadRef={threadRef}
      environmentId={activeThreadEnvironmentId}
      workspace={workspaceRoot}
      respondingRequestIds={respondingRequestIds}
      canOperateThread={canOperateThread}
      onRespondToApproval={onRespondToApproval}
      primary={pendingApprovals.keys().next().value === approval.requestId}
    />
  );
});

export function ApprovalRequest({
  approval,
  environmentId,
  workspace,
  respondingRequestIds,
  canOperateThread,
  onRespondToApproval,
  primary,
  child,
}: {
  approval: PendingApproval;
  environmentId: EnvironmentId;
  workspace?: string | undefined;
  primary?: boolean;
  child?: { title: string; trail: ReactNode; error: string | null; sent: boolean };
} & Pick<
  TimelineRowSharedState,
  "threadRef" | "respondingRequestIds" | "canOperateThread" | "onRespondToApproval"
>) {
  const gt = useGT();
  const m = useMessages();
  const [collapsed, setCollapsed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const restoreFocus = useRef(false);
  // The timeline checks its own connection. A child can belong to a different host.
  const checkConnection = !!child || !canOperateThread;
  const { connection } = useEnvironmentConnection(checkConnection ? environmentId : null);
  const notice = checkConnection ? requestConnectionNotice(connection, m) : null;
  const canDecide = notice === null && canOperateThread;
  const { pushHooks } = approval;
  const presentation = pushHooks
    ? { label: PUSH_HOOKS_APPROVAL_LABEL, title: PUSH_HOOKS_APPROVAL_QUESTION }
    : APPROVAL_PRESENTATION[approval.requestKind];
  const canRespond = approval.responseCapability === "live";
  const pending = respondingRequestIds.includes(approval.requestId);
  const kind = child ? "child" : "approval";
  const heading = !canRespond && child ? gt`The child agent stopped.` : m(presentation.title);
  const redirect = primary && approval.supportsFeedback && canRespond && !!onRespondToApproval;
  const active = redirect && editing;
  const canCollapse = !pending && !active;
  if (collapsed) {
    return (
      <div data-v2-item-type={child ? undefined : "approval_request"}>
        <RequestCollapsed
          kind={kind}
          title={child?.title || approval.reason || heading}
          onExpand={() => setCollapsed(false)}
        />
      </div>
    );
  }
  return (
    <section
      role={child ? undefined : "group"}
      aria-label={child ? gt`Approval from ${{ title: child.title }}` : m(presentation.label)}
      data-v2-item-type={child ? undefined : "approval_request"}
      className="cq-rq-card cq-rq-approval"
      aria-busy={pending}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          !canCollapse ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        setCollapsed(true);
      }}
    >
      <RequestHeader kind={kind} onCollapse={canCollapse ? () => setCollapsed(true) : undefined} />
      <div className="cq-rq-page">
        {child?.trail}
        <h2 className="cq-rq-title">{active ? gt`What should I do instead?` : heading}</h2>
        {active && (
          <p className="cq-rq-copy">
            {approval.requestKind === "command"
              ? gt`Sending feedback declines this command and redirects the agent. Only text can be sent here.`
              : gt`Send a message to decline and redirect the agent`}
          </p>
        )}
        {child && canRespond && (
          <p className="cq-rq-copy">{gt`This decision goes only to ${{ title: child.title }}.`}</p>
        )}
        {!active && approval.reason && <p className="cq-rq-copy select-text!">{approval.reason}</p>}
        {pushHooks ? (
          <PushHooksApprovalDetails pushHooks={pushHooks} />
        ) : (
          <ApprovalDetail approval={approval} workspace={workspace} />
        )}
        {approval.fullAccessOverride && (
          <Popover>
            <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
              {m(FULL_ACCESS_OVERRIDE_QUESTION)}
            </PopoverTrigger>
            <PopoverPopup
              aria-label={m(FULL_ACCESS_OVERRIDE_QUESTION)}
              tooltipStyle
              side="top"
              className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
            >
              {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
            </PopoverPopup>
          </Popover>
        )}
        {notice && canRespond && !child?.sent && (
          <p className="cq-rq-copy" role="status">
            {notice}
          </p>
        )}
        {!canRespond ? (
          <p className="cq-rq-copy" role="status">
            {child
              ? gt`Provider process is gone. Interrupt or restart the child thread to respond.`
              : gt`Provider process is gone. Interrupt or restart the run to respond.`}
          </p>
        ) : active && onRespondToApproval ? (
          <ApprovalFeedback
            approval={approval}
            respond={onRespondToApproval}
            pending={pending}
            canOperate={canDecide}
            draft={draft}
            onDraft={setDraft}
            onBack={() => {
              restoreFocus.current = true;
              setEditing(false);
            }}
          />
        ) : (
          onRespondToApproval && (
            <footer className="cq-rq-actions">
              {redirect && (
                <button
                  type="button"
                  className="cq-rq-secondary cq-rq-redirect"
                  disabled={pending || !canDecide}
                  ref={(button) => {
                    if (button && restoreFocus.current) {
                      restoreFocus.current = false;
                      button.focus();
                    }
                  }}
                  onClick={() => setEditing(true)}
                >
                  <CornerDownRight size={16} aria-hidden />
                  {gt`Redirect`}
                </button>
              )}
              <ComposerPendingApprovalActions
                environmentId={environmentId}
                requestId={approval.requestId}
                detail={approval.detail}
                reason={approval.reason}
                disabled={!canDecide}
                isResponding={pending}
                canRespond={canRespond}
                options={approval.options}
                onRespondToApproval={onRespondToApproval}
              />
            </footer>
          )
        )}
        {child?.error && (
          <p role="alert" className="cq-rq-approval-error">
            {child.error}
          </p>
        )}
        {child?.sent && (
          <p className="cq-rq-copy" role="status">
            {gt`Decision sent`}
          </p>
        )}
      </div>
    </section>
  );
}
