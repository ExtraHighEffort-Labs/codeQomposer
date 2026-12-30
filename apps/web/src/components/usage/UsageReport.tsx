import type {
  EnvironmentId,
  PlanDeliveryRecord,
  UsageCount,
  UsageRequestRecord,
  UsageScope,
  UsageTotals,
  WorkflowUsage,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon, Download, RefreshCw } from "lucide-react";
import { Suspense, use, useId, useState, useTransition, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { readUsage, type UsageRead } from "../../state/usageReport";
import { AgentChip, type AgentRole } from "../chat/AgentChip";
import { PlanStateGlyph, type PlanState } from "../chat/PlanStateGlyph";
import { useTaskTitle } from "../chat/useTaskTitle";
import { Button } from "../ui/button";
import { useAgentNames } from "./agentNames";
import { threadTokenSummary } from "./usageBreakdown";

const numbers = new Intl.NumberFormat();
/** Requests listed before "Show all"; the export always carries every one. */
const REQUESTS_SHOWN = 40;

type Gt = ReturnType<typeof useGT>;

/** Says "Not reported" rather than showing a zero the provider never sent. */
function CountCell({ value, lowerBound }: { value: UsageCount; lowerBound?: boolean }) {
  const gt = useGT();
  if (value.total === null) return <span className="mh-unreported">{gt`Not reported`}</span>;
  const partial = value.missing > 0 || lowerBound === true;
  return (
    <span {...(partial ? { "data-mh-partial": "" } : {})}>
      {numbers.format(value.total)}
      {partial ? "+" : ""}
    </span>
  );
}

export function ThreadUsageSummary({
  read,
  context,
  environmentId,
}: {
  read: Promise<UsageRead>;
  context: string;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const names = useAgentNames();
  const result = use(read);
  if (!result.ok) return <p role="alert">{gt`Usage could not be read. Try again.`}</p>;
  const totals = result.usage.workflow;
  const { inputTokens: input, outputTokens: output, status } = totals;
  const tokens = threadTokenSummary(totals);
  const models = totals.models.flatMap((entry) => {
    const name = names(environmentId, entry);
    return name ? [[name.agent, name.model].filter(Boolean).join(" · ")] : [];
  });
  return (
    <div className="cq-thread-usage">
      {!tokens ? (
        <p>{gt`Not reported`}</p>
      ) : (
        <div className="cq-usage-number">
          {numbers.format(tokens.total)}
          {tokens.lowerBound && "+"} <small>{gt`Tokens`}</small>
        </div>
      )}
      {tokens && tokens.inputShare !== null && (
        <div aria-hidden className="cq-usage-bar">
          <div style={{ width: `${tokens.inputShare}%` }} />
        </div>
      )}
      <dl>
        <div>
          <dt>{gt`Input`}</dt>
          <dd>
            <CountCell value={input} lowerBound={status.partial > 0} />
          </dd>
        </div>
        <div>
          <dt>{gt`Output`}</dt>
          <dd>
            <CountCell value={output} />
          </dd>
        </div>
        <div>
          <dt>{gt`Requests`}</dt>
          <dd>{numbers.format(totals.requests)}</dd>
        </div>
      </dl>
      <p>
        {context}
        {models.length > 0 && (
          <>
            <br />
            {models.join(", ")}
          </>
        )}
      </p>
      {(!tokens || tokens.lowerBound) && <Coverage totals={totals} />}
    </div>
  );
}

const singleCount = (value: number | null): UsageCount =>
  value === null
    ? { total: null, reported: 0, missing: 1 }
    : { total: value, reported: 1, missing: 0 };

function Duration({ ms }: { ms: number | null }) {
  const gt = useGT();
  if (ms === null) return <span className="mh-unreported">{gt`Not recorded`}</span>;
  if (ms < 60_000) return <>{gt`${{ seconds: (ms / 1000).toFixed(1) }} s`}</>;
  return (
    <>
      {gt`${{ minutes: Math.floor(ms / 60_000) }} min ${{ seconds: Math.round((ms % 60_000) / 1000) }} s`}
    </>
  );
}

/** Requests codeQomposer sent, and how many of them did not succeed. */
function RequestCount({ totals }: { totals: UsageTotals }) {
  const gt = useGT();
  const { failed, interrupted, pending } = totals.results;
  const notes = [
    failed ? gt`${{ count: failed }} failed` : null,
    interrupted ? gt`${{ count: interrupted }} interrupted` : null,
    pending ? gt`${{ count: pending }} running` : null,
  ].filter((note): note is string => note !== null);
  return (
    <>
      {numbers.format(totals.requests)}
      {notes.length > 0 ? ` (${notes.join(", ")})` : ""}
    </>
  );
}

function ReportStatus({ totals }: { totals: UsageTotals }) {
  const gt = useGT();
  const { complete, partial, unavailable, pending } = totals.status;
  const parts = [
    complete ? gt`${{ count: complete }} complete` : null,
    partial ? gt`${{ count: partial }} partial` : null,
    unavailable ? gt`${{ count: unavailable }} not reported` : null,
    pending ? gt`${{ count: pending }} running` : null,
  ].filter((part): part is string => part !== null);
  return <span>{parts.join(" · ")}</span>;
}

function kindLabel(gt: Gt, kind: UsageRequestRecord["kind"]) {
  switch (kind) {
    case "planning":
      return gt`Planning`;
    case "implementation":
      return gt`Implementation`;
    case "review":
      return gt`Reviews`;
    case "helper":
      return gt`Helper requests`;
    case "conversation":
      return gt`Other conversation turns`;
  }
}

function originLabel(gt: Gt, origin: UsageRequestRecord["origin"]) {
  switch (origin) {
    case "application":
      return gt`Sent by codeQomposer`;
    case "providerNative":
      return gt`Continued by the provider`;
    case "localControl":
      return gt`Local command`;
  }
}

function operationLabel(gt: Gt, operation: string) {
  switch (operation) {
    case "native_turn":
      return gt`Agent turn`;
    case "reviewTaskResult":
      return gt`Task review`;
    case "generateThreadTitle":
      return gt`Conversation title`;
    case "generateBranchName":
      return gt`Branch name`;
    case "generateCommitMessage":
      return gt`Commit message`;
    case "generatePrContent":
      return gt`Pull request description`;
    case "generateReviewGuide":
      return gt`Review guide`;
    case "generateTranscriptionPostProcessing":
      return gt`Dictation cleanup`;
    case "generatePromptSuggestion":
      return gt`Next prompt suggestion`;
    case "generateRoleMemory":
      return gt`Role memory`;
    default:
      return operation;
  }
}

function resultLabel(gt: Gt, result: UsageRequestRecord["result"]) {
  switch (result) {
    case "succeeded":
      return gt`Succeeded`;
    case "failed":
      return gt`Failed`;
    case "interrupted":
      return gt`Interrupted`;
    case "pending":
      return gt`Running`;
  }
}

/** What the task was sent, and whether a full plan resent after a compaction was confirmed. */
function deliveryLabel(gt: Gt, delivery: PlanDeliveryRecord) {
  const chars = numbers.format(delivery.chars);
  const sent =
    delivery.form === "reference"
      ? gt`Reference · ${{ chars }} chars`
      : delivery.reason.startsWith("at_start_")
        ? gt`Full plan at start · ${{ chars }} chars`
        : gt`Full plan · ${{ chars }} chars`;
  const restoreChars = numbers.format(delivery.restoreChars ?? 0);
  switch (delivery.restore) {
    case null:
      return sent;
    case "acknowledged":
      return `${sent}, ${gt`then full plan after compaction · ${{ chars: restoreChars }} chars`}`;
    case "queued":
      return `${sent}, ${gt`full plan after compaction sent, not yet confirmed`}`;
    case "rejected":
      return `${sent}, ${gt`full plan after compaction not delivered`}`;
    case "uncertain":
      return `${sent}, ${gt`full plan after compaction unconfirmed, not counted as delivered`}`;
  }
}

const sum = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

function RequestDetail(props: {
  request: UsageRequestRecord;
  threadTitle: string | null;
  onOpenResult?: ((target: OpenResultTarget) => void) | undefined;
}) {
  const gt = useGT();
  const { fromId } = useTaskTitle();
  const { request } = props;
  const agent = [request.provider, request.model].filter(Boolean).join(" · ");
  const canOpen =
    props.onOpenResult !== undefined &&
    request.threadId !== null &&
    request.approvalId !== null &&
    request.revision !== null;
  return (
    <dl className="mh-usage-detail">
      <dt>{gt`Started by`}</dt>
      <dd>
        {originLabel(gt, request.origin)} · {operationLabel(gt, request.operation)}
      </dd>
      <dt>{gt`Agent and model`}</dt>
      <dd>{agent || <span className="mh-unreported">{gt`Not recorded`}</span>}</dd>
      <dt>{gt`For`}</dt>
      <dd>
        {request.taskId !== null && request.revision !== null
          ? gt`Task ${{ task: fromId(request.taskId) }} · Revision ${{ revision: request.revision }}`
          : (props.threadTitle ??
            (request.threadId === null ? gt`No conversation` : gt`Conversation`))}
        {canOpen ? (
          <>
            {" "}
            <Button
              size="xs"
              variant="link"
              onClick={() =>
                props.onOpenResult?.({
                  threadId: request.threadId!,
                  approvalId: request.approvalId!,
                  revision: request.revision!,
                })
              }
            >
              {gt`Open result`}
            </Button>
          </>
        ) : null}
      </dd>
      <dt>{gt`Result`}</dt>
      <dd>
        {resultLabel(gt, request.result)}
        {request.outcome !== request.result ? ` · ${request.outcome}` : ""}
      </dd>
      <dt>{gt`Waiting`}</dt>
      <dd>
        <Duration ms={request.queueMs} />
      </dd>
      <dt>{gt`Running`}</dt>
      <dd>
        <Duration ms={request.executionMs} />
      </dd>
      <dt>{gt`Overall`}</dt>
      <dd>
        <Duration ms={sum(request.queueMs, request.executionMs)} />
      </dd>
      {request.delivery ? (
        <>
          <dt>{gt`Plan sent`}</dt>
          <dd>{deliveryLabel(gt, request.delivery)}</dd>
        </>
      ) : null}
      {request.serverSteers > 0 ? (
        <>
          <dt>{gt`Sent into the running turn`}</dt>
          <dd>{gt`${{ count: request.serverSteers }} message from codeQomposer`}</dd>
        </>
      ) : null}
      <dt>{gt`Provider report`}</dt>
      <dd>
        {request.usageStatus === "complete"
          ? gt`Complete`
          : request.usageStatus === "partial"
            ? gt`Partial`
            : request.usageStatus === "pending"
              ? gt`Not final while running`
              : gt`Not reported`}
      </dd>
      <dt>{gt`Input`}</dt>
      <dd>
        <CountCell
          value={singleCount(request.inputTokens)}
          lowerBound={request.usageStatus === "partial"}
        />
      </dd>
      <dt>{gt`Cache read`}</dt>
      <dd>
        <CountCell value={singleCount(request.cachedInputTokens)} />
      </dd>
      <dt>{gt`Cache write`}</dt>
      <dd>
        <CountCell value={singleCount(request.cacheWriteTokens)} />
      </dd>
      <dt>{gt`Output`}</dt>
      <dd>
        <CountCell value={singleCount(request.outputTokens)} />
      </dd>
    </dl>
  );
}

export interface OpenResultTarget {
  readonly threadId: string;
  readonly approvalId: string;
  readonly revision: number;
}

function Section(props: {
  title: string;
  count?: number;
  /** The section's own name where its heading says more than that. */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      className={cn("mh-page-section", props.className)}
      aria-label={props.label}
      aria-labelledby={props.label === undefined ? headingId : undefined}
    >
      <h3 id={headingId} className="mh-lane-head">
        <span>{props.title}</span>
        {props.count !== undefined ? (
          <span className="mh-lane-count">{numbers.format(props.count)}</span>
        ) : null}
      </h3>
      {props.children}
    </section>
  );
}

function TableSection(props: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <div className="mh-page-section">
      <h3 id={headingId} className="mh-lane-head">
        {props.title}
      </h3>
      <div className="mh-usage-table">
        <table aria-labelledby={headingId}>{props.children}</table>
      </div>
    </div>
  );
}

/** One figure under its label; a space keeps them apart when read or copied as text. */
function Stat(props: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{props.label}</dt> <dd>{props.children}</dd>
    </div>
  );
}

function TotalsSection(props: {
  usage: WorkflowUsage;
  totals: UsageTotals;
  label: string;
  children?: ReactNode;
}) {
  const gt = useGT();
  const { totals } = props;
  return (
    <Section title={props.label}>
      <dl className="mh-stats">
        <Stat label={gt`Requests`}>
          <RequestCount totals={totals} />
        </Stat>
        {totals.providerNativeTurns > 0 && (
          <Stat label={gt`Provider turns`}>{numbers.format(totals.providerNativeTurns)}</Stat>
        )}
        {totals.localControlCommands > 0 && (
          <Stat label={gt`Local commands`}>{numbers.format(totals.localControlCommands)}</Stat>
        )}
        {totals.serverSteers > 0 && (
          <Stat label={gt`Plan restores`}>{numbers.format(totals.serverSteers)}</Stat>
        )}
        <Stat label={gt`Input`}>
          <CountCell value={totals.inputTokens} lowerBound={totals.status.partial > 0} />
        </Stat>
        <Stat label={gt`Cache read`}>
          <CountCell value={totals.cachedInputTokens} />
        </Stat>
        <Stat label={gt`Cache write`}>
          <CountCell value={totals.cacheWriteTokens} />
        </Stat>
        <Stat label={gt`Output`}>
          <CountCell value={totals.outputTokens} />
        </Stat>
        <Stat label={gt`Waiting`}>
          <Duration ms={totals.queueMs.total} />
        </Stat>
        <Stat label={gt`Request time`}>
          <Duration ms={totals.executionMs.total} />
        </Stat>
        <Stat label={gt`Start to finish`}>
          <Duration ms={props.usage.wallClockMs} />
        </Stat>
      </dl>
      {props.children}
    </Section>
  );
}

/** How much of the report the providers covered, so a partial total never reads as whole. */
function Coverage({ totals }: { totals: UsageTotals }) {
  const gt = useGT();
  const records = totals.status.complete + totals.status.partial + totals.status.unavailable;
  const all = records + totals.status.pending;
  if (all === 0) return null;
  return (
    <p className="mh-usage-note">
      {gt`Provider usage covers ${{ reported: totals.status.complete + totals.status.partial }} of ${{ total: all }} records.`}{" "}
      {totals.status.pending > 0
        ? gt`${{ count: totals.status.pending }} still running; their numbers are not final.`
        : null}
    </p>
  );
}

const recorded = (totals: UsageTotals) =>
  totals.requests + totals.providerNativeTurns + totals.localControlCommands > 0;

/** Two whole percentages that add up to 100, without rounding a part that is there down to none. */
function percentages(part: number, rest: number): readonly [string, string] {
  const share = (part / (part + rest)) * 100;
  if (share > 0 && share < 1) return ["<1", ">99"];
  if (share > 99 && share < 100) return [">99", "<1"];
  const whole = Math.round(share);
  return [String(whole), String(100 - whole)];
}

function SplitSide(props: {
  environmentId: EnvironmentId;
  title: string;
  role: AgentRole;
  totals: UsageTotals;
}) {
  const gt = useGT();
  const names = useAgentNames();
  const { totals } = props;
  const agents = totals.models.flatMap((entry) => names(props.environmentId, entry) ?? []);
  return (
    <div className="mh-usage-side">
      <h4>{props.title}</h4>
      {agents.length > 0 ? (
        <div className="mh-usage-agents">
          {agents.map(({ agent, model }) => (
            <AgentChip key={`${agent}:${model}`} role={props.role} agent={agent} model={model} />
          ))}
        </div>
      ) : null}
      <dl className="mh-stats" data-size="tight">
        <Stat label={gt`Requests`}>
          <RequestCount totals={totals} />
        </Stat>
        {recorded(totals) ? (
          <>
            <Stat label={gt`Input`}>
              <CountCell value={totals.inputTokens} lowerBound={totals.status.partial > 0} />
            </Stat>
            <Stat label={gt`Cache read`}>
              <CountCell value={totals.cachedInputTokens} />
            </Stat>
            <Stat label={gt`Cache write`}>
              <CountCell value={totals.cacheWriteTokens} />
            </Stat>
            <Stat label={gt`Output`}>
              <CountCell value={totals.outputTokens} />
            </Stat>
            <Stat label={gt`Internal turns`}>
              <CountCell value={totals.internalTurns} />
            </Stat>
            <Stat label={gt`Request time`}>
              <Duration ms={totals.executionMs.total} />
            </Stat>
          </>
        ) : null}
      </dl>
    </div>
  );
}

/**
 * What implementing cost beside what reviewing cost, as reported. The share compares only input
 * tokens both sides reported, and says nothing of what either would have cost another way.
 */
function ImplementationAndReview(props: { environmentId: EnvironmentId; usage: WorkflowUsage }) {
  const gt = useGT();
  const { implementation, review } = props.usage.byKind;
  if (!recorded(implementation) && !recorded(review)) return null;
  const input = implementation.inputTokens.total;
  const reviewInput = review.inputTokens.total;
  const comparable = input !== null && reviewInput !== null && input + reviewInput > 0;
  const [implementationShare, reviewShare] = comparable
    ? percentages(input, reviewInput)
    : ["", ""];
  return (
    <Section title={gt`Implementation and review`}>
      <div className="mh-usage-sides">
        <SplitSide
          environmentId={props.environmentId}
          title={gt`Implementation`}
          role="implementer"
          totals={implementation}
        />
        <SplitSide
          environmentId={props.environmentId}
          title={gt`Reviews`}
          role="reviewer"
          totals={review}
        />
      </div>
      {comparable ? (
        <div className="mh-usage-split" aria-hidden>
          <span style={{ flexGrow: input }} />
          <span style={{ flexGrow: reviewInput }} />
        </div>
      ) : null}
      {comparable || recorded(review) ? (
        <p className="mh-usage-note">
          {comparable
            ? gt`Of the input tokens reported so far: implementation ${{ implementation: implementationShare }}%, reviews ${{ reviews: reviewShare }}%.`
            : null}{" "}
          {recorded(review)
            ? gt`Reviews run in their own isolated session, so they share no cache with the implementer.`
            : null}
        </p>
      ) : null}
    </Section>
  );
}

const RESULT_STATE: Record<UsageRequestRecord["result"], PlanState> = {
  succeeded: "done",
  failed: "failed",
  interrupted: "needsAttention",
  pending: "inProgress",
};

function RequestRow(props: {
  request: UsageRequestRecord;
  focused: boolean;
  threadTitle: string | null;
  onOpenResult?: ((target: OpenResultTarget) => void) | undefined;
}) {
  const gt = useGT();
  const { fromId } = useTaskTitle();
  const { request } = props;
  return (
    <li {...(props.focused ? { "data-mh-focus": "" } : {})}>
      <details>
        <summary>
          <PlanStateGlyph state={RESULT_STATE[request.result]} />
          <span className="mh-usage-request-text">
            <b>{operationLabel(gt, request.operation)}</b>{" "}
            <span className="mh-usage-meta">
              {kindLabel(gt, request.kind)}
              {request.taskId !== null ? ` · ${fromId(request.taskId)}` : ""}
              {request.model ? (
                <>
                  {" · "}
                  <code>{request.model}</code>
                </>
              ) : null}
            </span>
          </span>
          <span className="mh-usage-request-fact">
            {request.result === "pending" ? (
              gt`Not final while running`
            ) : (
              <>
                {resultLabel(gt, request.result)}
                {" · "}
                <Duration ms={request.executionMs} />
              </>
            )}
          </span>
          <ChevronRightIcon className="mh-usage-chevron" aria-hidden />
        </summary>
        <RequestDetail
          request={request}
          threadTitle={props.threadTitle}
          onOpenResult={props.onOpenResult}
        />
      </details>
    </li>
  );
}

const scopeKeyOf = (scope: UsageScope) =>
  scope.kind === "thread"
    ? `thread:${scope.threadId}`
    : scope.kind === "project"
      ? `project:${scope.projectId}`
      : "unattributed";

interface UsageReportProps {
  readonly environmentId: EnvironmentId;
  readonly scope: UsageScope;
  /** The read the opening action started. */
  readonly read: Promise<UsageRead>;
  /** Puts one task attempt's own requests first: a result's usage. */
  readonly focusApprovalId?: string | undefined;
  readonly onOpenResult?: ((target: OpenResultTarget) => void) | undefined;
}

/**
 * One usage report: a conversation, a project or the helper requests nothing could be tied to.
 * It shows exactly what Export JSON and `t3 workflow usage` write: requests by kind of work and by
 * task, every request with what started it, its agent and model, its timing and what plan it got.
 * It reads when shown and on Refresh, never in the background.
 */
export function UsageReport(props: UsageReportProps) {
  const gt = useGT();
  const [read, setRead] = useState(props.read);
  const [refreshing, startRefresh] = useTransition();
  // The previous report stays on screen while a refresh reads.
  const refresh = () => startRefresh(() => setRead(readUsage(props.environmentId, props.scope)));
  return (
    <div className="mh-usage-body" data-usage-scope={props.scope.kind}>
      <Suspense
        fallback={
          <>
            <ReportHead />
            <p className="mh-usage-note">{gt`Reading usage…`}</p>
          </>
        }
      >
        <UsageBody {...props} read={read} refreshing={refreshing} onRefresh={refresh} />
      </Suspense>
    </div>
  );
}

function ReportHead(props: { children?: ReactNode }) {
  const gt = useGT();
  return (
    <div className="mh-usage-head">
      <p className="mh-usage-lede">
        {gt`What the providers reported for these requests. It is not a bill and not your plan's quota. Not reported means the provider did not send that number; + means some requests in the total did not.`}
      </p>
      {props.children}
    </div>
  );
}

function UsageBody(
  props: UsageReportProps & { readonly refreshing: boolean; readonly onRefresh: () => void },
) {
  const gt = useGT();
  const { fromId } = useTaskTitle();
  const { scope, focusApprovalId } = props;
  const result = use(props.read);
  const usage = result.ok ? result.usage : null;
  const [showAll, setShowAll] = useState(false);
  const scopeKey = scopeKeyOf(scope);
  const exportJson = () => {
    if (!usage) return;
    const blob = new Blob([`${JSON.stringify(usage, null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `codeqomposer-usage-${scopeKey.replace(/[^\w.-]+/g, "_")}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const kinds = usage
    ? (["planning", "implementation", "review", "helper", "conversation"] as const).filter((kind) =>
        recorded(usage.byKind[kind]),
      )
    : [];
  const titles = new Map(usage?.threads.map((thread) => [thread.threadId, thread.title]) ?? []);
  const focus =
    usage && focusApprovalId
      ? usage.tasks.find((task) => task.approvalIds.includes(focusApprovalId))
      : undefined;
  // Newest first; a result's own requests lead when it asked for them.
  const ordered = usage
    ? [...usage.requests].reverse().sort((a, b) => {
        if (!focusApprovalId) return 0;
        return Number(b.approvalId === focusApprovalId) - Number(a.approvalId === focusApprovalId);
      })
    : [];
  const shown = showAll ? ordered : ordered.slice(0, REQUESTS_SHOWN);
  const perThread =
    usage && scope.kind === "project"
      ? usage.threads.map((thread) => ({
          ...thread,
          records: usage.requests.filter((r) => r.threadId === thread.threadId),
        }))
      : [];
  const projectOnly = usage?.requests.filter(
    (r) => scope.kind === "project" && r.threadId === null,
  );
  return (
    <>
      <ReportHead>
        <div className="mh-usage-actions">
          <Button size="sm" variant="ghost" disabled={props.refreshing} onClick={props.onRefresh}>
            <RefreshCw aria-hidden />
            {gt`Refresh usage`}
          </Button>
          <Button size="sm" variant="outline" disabled={!usage} onClick={exportJson}>
            <Download aria-hidden />
            {gt`Export JSON`}
          </Button>
        </div>
      </ReportHead>
      {!result.ok && (
        <p role="alert" className="mh-notice" data-tone="warning">
          {gt`Usage could not be read. Try again.`}
        </p>
      )}
      {usage && (
        <div className="mh-usage-sections">
          <TotalsSection usage={usage} totals={usage.workflow} label={gt`Workflow totals`}>
            <Coverage totals={usage.workflow} />
          </TotalsSection>
          {focus ? (
            <TotalsSection
              usage={usage}
              totals={focus.total}
              label={gt`Task ${{ task: fromId(focus.taskId) }} totals`}
            />
          ) : null}
          {usage.requests.length === 0 ? (
            <p className="mh-usage-note">{gt`No requests are recorded here yet.`}</p>
          ) : null}
          <ImplementationAndReview environmentId={props.environmentId} usage={usage} />
          {kinds.length > 0 && (
            <TableSection title={gt`By kind of work`}>
              <thead>
                <tr>
                  <th scope="col">{gt`Work`}</th>
                  <th scope="col">{gt`Requests`}</th>
                  <th scope="col">{gt`Internal turns`}</th>
                  <th scope="col">{gt`Input`}</th>
                  <th scope="col">{gt`Output`}</th>
                  <th scope="col">{gt`Time`}</th>
                  <th scope="col">{gt`Reports`}</th>
                </tr>
              </thead>
              <tbody>
                {kinds.map((kind) => {
                  const totals = usage.byKind[kind];
                  return (
                    <tr key={kind}>
                      <th scope="row">{kindLabel(gt, kind)}</th>
                      <td>
                        <RequestCount totals={totals} />
                      </td>
                      <td>
                        <CountCell value={totals.internalTurns} />
                      </td>
                      <td>
                        <CountCell
                          value={totals.inputTokens}
                          lowerBound={totals.status.partial > 0}
                        />
                      </td>
                      <td>
                        <CountCell value={totals.outputTokens} />
                      </td>
                      <td>
                        <Duration ms={totals.executionMs.total} />
                      </td>
                      <td>
                        <ReportStatus totals={totals} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </TableSection>
          )}
          {usage.tasks.length > 0 && (
            <TableSection title={gt`By task`}>
              <thead>
                <tr>
                  <th scope="col">{gt`Task`}</th>
                  <th scope="col">{gt`Plan sent`}</th>
                  <th scope="col">{gt`Requests`}</th>
                  <th scope="col">{gt`Input`}</th>
                  <th scope="col">{gt`Output`}</th>
                  <th scope="col">{gt`Time`}</th>
                </tr>
              </thead>
              <tbody>
                {usage.tasks.map((task) => (
                  <tr
                    key={`${task.revision}-${task.taskId}`}
                    {...(focus === task ? { "data-mh-focus": "" } : {})}
                  >
                    <th scope="row">
                      {gt`Task ${{ task: fromId(task.taskId) }} · Revision ${{ revision: task.revision }}`}
                    </th>
                    <td className="mh-usage-plan">
                      {task.delivery.length === 0
                        ? gt`Not sent`
                        : task.delivery.map((delivery) => deliveryLabel(gt, delivery)).join(", ")}
                    </td>
                    <td>
                      <RequestCount totals={task.total} />
                    </td>
                    <td>
                      <CountCell
                        value={task.total.inputTokens}
                        lowerBound={task.total.status.partial > 0}
                      />
                    </td>
                    <td>
                      <CountCell value={task.total.outputTokens} />
                    </td>
                    <td>
                      <Duration ms={task.total.executionMs.total} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableSection>
          )}
          {perThread.length > 0 && (
            <TableSection title={gt`By conversation`}>
              <thead>
                <tr>
                  <th scope="col">{gt`Conversation`}</th>
                  <th scope="col">{gt`Records`}</th>
                </tr>
              </thead>
              <tbody>
                {perThread.map((thread) => (
                  <tr key={thread.threadId}>
                    <th scope="row" className="mh-usage-plan">
                      {thread.title ?? thread.threadId}
                    </th>
                    <td>{numbers.format(thread.records.length)}</td>
                  </tr>
                ))}
                {projectOnly && projectOnly.length > 0 ? (
                  <tr>
                    <th scope="row" className="mh-usage-plan">
                      {gt`Project helpers without a conversation`}
                    </th>
                    <td>{numbers.format(projectOnly.length)}</td>
                  </tr>
                ) : null}
              </tbody>
            </TableSection>
          )}
          {ordered.length > 0 && (
            <Section
              title={gt`Requests, newest first`}
              count={ordered.length}
              label={gt`Requests`}
              className="mh-usage-requests"
            >
              <ul>
                {shown.map((request) => (
                  <RequestRow
                    key={request.id}
                    request={request}
                    focused={
                      focusApprovalId !== undefined && request.approvalId === focusApprovalId
                    }
                    threadTitle={
                      request.threadId === null ? null : (titles.get(request.threadId) ?? null)
                    }
                    onOpenResult={props.onOpenResult}
                  />
                ))}
              </ul>
              {ordered.length > shown.length && (
                <div className="mh-usage-more">
                  <Button size="xs" variant="ghost" onClick={() => setShowAll(true)}>
                    {gt`Show all ${{ count: ordered.length }} requests`}
                  </Button>
                </div>
              )}
            </Section>
          )}
          {usage.workflow.models.length > 0 && (
            <p className="mh-usage-note">
              {gt`Agents and models: ${{
                models: usage.workflow.models
                  .map((entry) => [entry.provider, entry.model].filter(Boolean).join(" · "))
                  .join(", "),
              }}`}
            </p>
          )}
        </div>
      )}
    </>
  );
}
