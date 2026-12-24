import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { useGT, useLocale, useMessages, plural, part } from "gt-react";
import {
  ChevronRightIcon,
  DownloadIcon,
  FileTextIcon,
  InfoIcon,
  LayersIcon,
  MessagesSquareIcon,
  MessageSquareIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { newMessageId } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatShortTimestamp } from "../../timestampFormat";
import { hasCompactableConversation } from "../ChatView.logic";
import { hasAvailableCompactionProvider } from "../chat/compaction.logic";
import { isClosedBySettling, UNSETTLE_FIRST } from "../chat/settledComposer.logic";
import { settledThreadRefusal } from "../chat/settledThread";
import { ProviderMark } from "../runs/RunArt";
import { useUsageConsole } from "./consoleView";
import { UsageStage } from "./UsageStage";
import {
  type CompactionBlockReason,
  type ContextCategoryKind,
  type ContextToolKind,
  type CostAccountActivity,
  type TodayCostUnattributedRow,
  buildSafeUsageExport,
  deriveCompactionAvailability,
  deriveContextBreakdown,
  deriveTodayCostBreakdown,
} from "./UsageContext.logic";
import "./UsageContext.css";

type ReviewTab = "files" | "tools";

function categoryColor(kind: ContextCategoryKind): string {
  switch (kind) {
    case "conversation":
      return "var(--uc-mint)";
    case "files":
      return "var(--uc-peri)";
    case "tools":
      return "var(--uc-coral)";
    case "instructions":
      return "var(--uc-gold)";
    case "unattributed":
      return "repeating-linear-gradient(135deg, color-mix(in srgb, var(--uc-dim) 42%, var(--uc-panel)) 0 3px, var(--uc-raised) 3px 6px)";
    case "reported":
      return "color-mix(in srgb, var(--uc-mint) 55%, var(--uc-peri) 45%)";
    case "free":
      return "transparent";
  }
}

export function UsageContext() {
  const view = useUsageConsole();
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const canOperate = useEnvironmentScope(view.environmentId, AuthOrchestrationOperateScope);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);

  const reviewDialogRef = useRef<HTMLDialogElement>(null);
  const manageDialogRef = useRef<HTMLDialogElement>(null);
  const reviewTabFilesRef = useRef<HTMLButtonElement>(null);
  const reviewTabToolsRef = useRef<HTMLButtonElement>(null);
  const reviewTitleId = useId();
  const manageTitleId = useId();
  const reviewTabFilesId = useId();
  const reviewTabToolsId = useId();
  const reviewPanelId = useId();
  const tableRegionId = useId();

  const threadKey = view.threadRef?.threadId ?? "";
  const [reviewTab, setReviewTab] = useState<ReviewTab>("files");
  const [transient, setTransient] = useState<{
    readonly threadKey: string;
    readonly confirmCompact: boolean;
    readonly compactState: "idle" | "submitting" | "sent" | "error";
    readonly compactError: string | null;
    readonly exportStatus: string | null;
  }>({
    threadKey,
    confirmCompact: false,
    compactState: "idle",
    compactError: null,
    exportStatus: null,
  });
  const current =
    transient.threadKey === threadKey
      ? transient
      : {
          threadKey,
          confirmCompact: false,
          compactState: "idle" as const,
          compactError: null,
          exportStatus: null,
        };
  const { confirmCompact, compactState, compactError, exportStatus } = current;
  const updateTransient = (patch: Partial<Omit<typeof transient, "threadKey">>) =>
    setTransient({ ...current, ...patch });

  const projection = view.projection;
  const activeProviderThread = projection
    ? (projection.providerThreads.find(
        (thread) => thread.id === projection.thread.activeProviderThreadId,
      ) ?? null)
    : null;
  const liveUsage = projection
    ? latestProviderTurnTokenUsage(projection.providerTurns, projection, activeProviderThread)
    : null;
  const reported = projection
    ? deriveLatestContextWindowSnapshot(
        projection.visibleTurnItems,
        liveUsage,
        activeProviderThread,
      )
    : null;
  const breakdown = deriveContextBreakdown(projection, reported);
  const cost = deriveTodayCostBreakdown({
    accounts: view.accounts,
    summary: view.summary,
    activeInstanceId: view.active?.entry.instanceId ?? null,
    activeTitle: view.title,
    now: view.now,
  });

  const selection = view.selection ?? projection?.thread.modelSelection ?? null;
  const chipAccount = view.active ?? view.selected;
  const modelLabel = selection?.model ? formatModelSlugName(selection.model) : null;
  const selectedEntry = selection
    ? (view.entries.find((entry) => entry.instanceId === selection.instanceId) ?? null)
    : null;
  const providerSupportsCompact = selectedEntry
    ? hasAvailableCompactionProvider({
        providers: view.entries,
        driverKind: selectedEntry.driverKind,
        instanceId: selectedEntry.instanceId,
        lockedInstanceId: projection?.thread.modelSelection.instanceId ?? null,
      })
    : false;
  const compactableConversation = projection
    ? hasCompactableConversation({
        visibleTurnItems: projection.visibleTurnItems,
        hasMoreHistory: false,
        latestUserMessageAt: view.shell?.latestUserMessageAt ?? null,
      })
    : false;
  const compaction = deriveCompactionAvailability({
    hasThread: view.threadRef !== null,
    canOperate,
    settled: isClosedBySettling(view.shell),
    hasAccount: selectedEntry !== null,
    accountUsable: selectedEntry !== null && selectedEntry.enabled && selectedEntry.isAvailable,
    providerSupportsCompact,
    hasCompactableConversation: compactableConversation,
    projection,
    shellStatus: view.shell?.latestRun?.status ?? view.shell?.runtime?.status ?? null,
  });

  const maxTokens =
    reported?.maxTokens != null && reported.maxTokens > 0 ? reported.maxTokens : null;
  const usedPct =
    reported !== null && maxTokens !== null
      ? Math.round(Math.max(0, Math.min(100, (reported.usedTokens / maxTokens) * 100)))
      : null;
  const rawMarkerPct =
    reported !== null && maxTokens !== null
      ? Math.max(0, Math.min(100, (reported.usedTokens / maxTokens) * 100))
      : null;
  const thresholdPct =
    reported?.autoCompactThreshold != null &&
    maxTokens !== null &&
    reported.autoCompactThreshold > 0 &&
    reported.autoCompactThreshold < maxTokens
      ? (reported.autoCompactThreshold / maxTokens) * 100
      : null;

  const clockLabel = formatShortTimestamp(new Date(view.now).toISOString(), timestampFormat);
  const canExport =
    reported !== null || projection !== null || view.summary !== null || view.accounts.length > 0;

  const compactBlockMessage = (reason: CompactionBlockReason | null): string => {
    switch (reason) {
      case "no_thread":
        return gt`Open a chat to compact its context.`;
      case "no_permission":
        return gt`This connection cannot modify chats.`;
      case "settled":
        return m(UNSETTLE_FIRST);
      case "no_account":
        return gt`The active account is unavailable.`;
      case "unsupported":
        return gt`The active account does not advertise /compact.`;
      case "compacting":
        return gt`Compaction is already running.`;
      case "pending_requests":
        return gt`Answer pending requests in chat first.`;
      case "busy":
        return gt`Wait for active or queued runs to finish.`;
      case "no_messages":
        return gt`No messages are ready to compact yet.`;
      case null:
        return "";
    }
  };

  const toolKindLabel = (kind: ContextToolKind): string => {
    switch (kind) {
      case "command":
        return gt`Commands`;
      case "file_search":
        return gt`File searches`;
      case "web_search":
        return gt`Web searches`;
      case "dynamic_tool":
        return gt`Other tools`;
    }
  };

  const activityLabel = (activity: CostAccountActivity): string => {
    switch (activity.kind) {
      case "active_chat":
        return activity.title ?? gt`This chat`;
      case "records_today":
        return activity.count === 1
          ? gt`1 record today`
          : gt`${{ count: activity.count }} records today`;
      case "shared_profiles":
        return gt`Shared profiles`;
      case "not_reported":
        return gt`Not reported`;
    }
  };

  const unattributedReasonLabel = (reason: TodayCostUnattributedRow["reason"]): string => {
    switch (reason) {
      case "multiple_profiles":
        return gt`Multiple profiles`;
      case "multiple_sources":
        return gt`Multiple sources`;
      case "unmatched_provider":
        return gt`Not connected`;
    }
  };

  const billingLabel = (billing: "subscription" | "metered" | "unknown"): string => {
    switch (billing) {
      case "subscription":
        return gt`Included in plan`;
      case "metered":
        return gt`Metered API`;
      case "unknown":
        return gt`Not reported`;
    }
  };

  const openReview = (tab: ReviewTab) => {
    setReviewTab(tab);
    reviewDialogRef.current?.showModal();
  };

  const openManage = () => {
    updateTransient({
      confirmCompact: false,
      compactError: null,
      ...(compactState === "error" ? { compactState: "idle" as const } : {}),
    });
    manageDialogRef.current?.showModal();
  };

  const handleConfirmCompact = async () => {
    if (
      !compaction.allowed ||
      !view.threadRef ||
      !projection ||
      !selection ||
      compactState === "submitting"
    ) {
      return;
    }
    const refusal = settledThreadRefusal(view.threadRef, m);
    if (refusal !== null) {
      updateTransient({ compactState: "error", compactError: refusal });
      return;
    }
    updateTransient({ compactState: "submitting", compactError: null });
    const result = await startTurn({
      environmentId: view.environmentId,
      input: {
        threadId: view.threadRef.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: "/compact",
          attachments: [],
        },
        modelSelection: selection,
        runtimeMode: projection.thread.runtimeMode,
        interactionMode: projection.thread.interactionMode,
        createdAt: new Date(view.now).toISOString(),
      },
    });
    if (result._tag === "Failure") {
      updateTransient({
        compactState: "error",
        compactError: gt`Could not start compaction. Try again from chat.`,
      });
      return;
    }
    updateTransient({ compactState: "sent", confirmCompact: false });
  };

  const handleExport = () => {
    if (!canExport) return;
    const payload = buildSafeUsageExport({
      now: view.now,
      summary: view.summary,
      active: view.active,
      model: selection?.model ?? null,
      breakdown,
      cost,
      accountFallback: gt`Account`,
    });
    const dayStamp = new Date(view.now).toISOString().slice(0, 10);
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `codeqomposer-context-usage-${dayStamp}.json`;
    link.click();
    URL.revokeObjectURL(url);
    updateTransient({ exportStatus: gt`Exported safe summary (no paths or chat content).` });
  };

  const maxBarTokens = Math.max(
    1,
    breakdown.categories.conversationTokens,
    breakdown.categories.filesTokens,
    breakdown.categories.toolsTokens,
    breakdown.categories.instructionsTokens,
    breakdown.unattributedTokens ?? 0,
    reported?.usedTokens ?? 0,
  );

  const segmentLabel = (kind: ContextCategoryKind): string => {
    switch (kind) {
      case "conversation":
        return gt`Conversation`;
      case "files":
        return gt`Files`;
      case "tools":
        return gt`Tools`;
      case "instructions":
        return gt`Instructions`;
      case "unattributed":
        return gt`Unattributed`;
      case "reported":
        return gt`Reported used`;
      case "free":
        return gt`Free`;
    }
  };

  const waffleSummary = (() => {
    if (reported === null) return gt`No context window report available yet.`;
    const usedText = formatContextWindowTokens(reported.usedTokens);
    if (maxTokens === null)
      return gt`${{ used: usedText }} tokens reported without window capacity.`;
    const maxText = formatContextWindowTokens(maxTokens);
    const freeText = formatContextWindowTokens(
      reported.remainingTokens ?? Math.max(0, maxTokens - reported.usedTokens),
    );
    if (breakdown.breakdownState === "estimated") {
      return gt`${{ used: usedText }} of ${{ max: maxText }} tokens reported used, ${{ free: freeText }} free. Category breakdown is estimated from loaded projection text.`;
    }
    return gt`${{ used: usedText }} of ${{ max: maxText }} tokens reported used, ${{ free: freeText }} free.`;
  })();

  const costNoteText = (() => {
    if (!cost.hasSummary) return gt`Today’s usage scan is not loaded yet.`;
    if (cost.hasAmbiguousProvider) {
      return gt`Shared provider totals are not assigned to one profile.`;
    }
    if (cost.singleReportingAccountName) {
      return gt`Only ${{ account: cost.singleReportingAccountName }} reported a charge.`;
    }
    if (!cost.hasProviderReported && cost.hasModelPriced) {
      return gt`No provider-reported charges today; estimates use model rates.`;
    }
    if (!cost.hasProviderReported) {
      return gt`No provider-reported charges today.`;
    }
    return gt`Provider-reported charges today. Plan fees are excluded.`;
  })();

  const totalToolCount = breakdown.toolGroups.reduce((sum, group) => sum + group.count, 0);
  const totalFileCount = breakdown.fileItems.length;
  const estTokenText = (tokens: number | null) =>
    tokens === null || tokens <= 0 ? null : `~${formatContextWindowTokens(tokens)}`;

  const tools = (
    <span data-uc-ctx-tools="">
      <LayersIcon size={15} aria-hidden />
      <span>{view.threadRef ? gt`Current chat` : gt`No chat selected`}</span>
      {view.projection ? (
        <>
          <b aria-hidden>·</b>
          <MessagesSquareIcon size={14} aria-hidden />
          <span>
            {breakdown.allMessageCount === 1
              ? gt`1 message`
              : gt`${{ count: breakdown.allMessageCount }} messages`}
          </span>
        </>
      ) : null}
    </span>
  );

  const main = (
    <div data-uc-ctx-main="">
      <section data-uc-ctx-panel="" aria-label={gt`Context window map`}>
        <div data-uc-ctx-head="">
          <span data-uc-ctx-big="" data-empty={reported === null ? "true" : undefined}>
            {reported !== null ? formatContextWindowTokens(reported.usedTokens) : "-"}
          </span>
          <div data-uc-ctx-meta="">
            <b>
              {reported === null
                ? gt`Not reported`
                : maxTokens !== null
                  ? gt`of ${{ max: formatContextWindowTokens(maxTokens) }} tokens`
                  : gt`tokens reported`}
            </b>
            <span>
              {reported === null ? (
                gt`Waiting for provider report`
              ) : maxTokens !== null && usedPct !== null ? (
                <>
                  {gt`${{ pct: usedPct }}% used`} ·{" "}
                  <em data-tone={usedPct >= 90 ? "warn" : undefined}>
                    {gt`${{
                      free: formatContextWindowTokens(
                        reported.remainingTokens ?? Math.max(0, maxTokens - reported.usedTokens),
                      ),
                    }} free`}
                  </em>
                </>
              ) : (
                gt`Window capacity not reported`
              )}
            </span>
          </div>
          <div data-uc-ctx-chips="">
            {view.title ? (
              <span data-uc-ctx-chip="">
                <MessageSquareIcon size={13} aria-hidden />
                <span>{view.title}</span>
              </span>
            ) : null}
            {chipAccount ? (
              <span data-uc-ctx-chip="">
                <ProviderMark entry={chipAccount.entry} size={15} />
                <span>
                  {modelLabel
                    ? `${chipAccount.entry.displayName} · ${modelLabel}`
                    : chipAccount.entry.displayName}
                </span>
              </span>
            ) : null}
          </div>
        </div>

        {reported !== null && maxTokens !== null ? (
          <>
            <div data-uc-ctx-ruler="" aria-hidden="true">
              {[0, 0.2, 0.4, 0.6, 0.8, 1].map((fraction, idx) => (
                <span
                  key={fraction}
                  data-uc-ctx-tick=""
                  data-edge={idx === 0 ? "start" : idx === 5 ? "end" : undefined}
                  style={{ insetInlineStart: `${fraction * 100}%` }}
                >
                  {formatContextWindowTokens(Math.round(maxTokens * fraction))}
                </span>
              ))}
              {thresholdPct !== null ? (
                <i data-uc-ctx-threshold="" style={{ insetInlineStart: `${thresholdPct}%` }} />
              ) : null}
              {rawMarkerPct !== null ? (
                <b
                  data-uc-ctx-marker=""
                  data-flip={rawMarkerPct > 76 ? "true" : undefined}
                  style={{ insetInlineStart: `${rawMarkerPct}%` }}
                >
                  {gt`${{ used: formatContextWindowTokens(reported.usedTokens) }} used`}
                </b>
              ) : null}
            </div>

            <div data-uc-ctx-waffle="" role="img" aria-label={waffleSummary}>
              {breakdown.waffleCells.map((cell) => (
                <i
                  key={cell.id}
                  data-uc-ctx-cell={cell.kind}
                  data-alt={cell.alt ? "true" : undefined}
                />
              ))}
            </div>

            <div
              data-uc-ctx-brk-bar=""
              aria-hidden="true"
              style={{
                gridTemplateColumns: breakdown.waffleSegments
                  .filter((seg) => seg.cells > 0)
                  .map((seg) => `${seg.cells}fr`)
                  .join(" "),
              }}
            >
              {breakdown.waffleSegments
                .filter((seg) => seg.cells > 0)
                .map((seg) => (
                  <span key={seg.kind} data-uc-ctx-brk-seg={seg.kind} />
                ))}
            </div>

            <div data-uc-ctx-legend="">
              {breakdown.waffleSegments.map((seg) => (
                <span key={seg.kind} data-uc-ctx-legend-item="" data-kind={seg.kind}>
                  <b>{segmentLabel(seg.kind)}</b>
                  <em>
                    {seg.estimated
                      ? `~${formatContextWindowTokens(seg.tokens)}`
                      : formatContextWindowTokens(seg.tokens)}
                  </em>
                </span>
              ))}
            </div>
          </>
        ) : reported !== null ? (
          <div data-uc-ctx-no-max="">
            <div data-uc-ctx-stacked="" role="img" aria-label={waffleSummary}>
              {breakdown.breakdownState === "estimated" ? (
                <>
                  {breakdown.categories.conversationTokens > 0 ? (
                    <span
                      style={{
                        flexGrow: breakdown.categories.conversationTokens,
                        background: categoryColor("conversation"),
                      }}
                    />
                  ) : null}
                  {breakdown.categories.filesTokens > 0 ? (
                    <span
                      style={{
                        flexGrow: breakdown.categories.filesTokens,
                        background: categoryColor("files"),
                      }}
                    />
                  ) : null}
                  {breakdown.categories.toolsTokens > 0 ? (
                    <span
                      style={{
                        flexGrow: breakdown.categories.toolsTokens,
                        background: categoryColor("tools"),
                      }}
                    />
                  ) : null}
                  {breakdown.categories.instructionsTokens > 0 ? (
                    <span
                      style={{
                        flexGrow: breakdown.categories.instructionsTokens,
                        background: categoryColor("instructions"),
                      }}
                    />
                  ) : null}
                  {(breakdown.unattributedTokens ?? 0) > 0 ? (
                    <span
                      style={{
                        flexGrow: breakdown.unattributedTokens ?? 0,
                        background: categoryColor("unattributed"),
                      }}
                    />
                  ) : null}
                </>
              ) : (
                <span style={{ flexGrow: 1, background: categoryColor("reported") }} />
              )}
            </div>
            <p data-uc-style="note">
              {gt`This provider reported used tokens without reporting the window limit.`}
            </p>
          </div>
        ) : (
          <div data-uc-ctx-empty="">
            <strong>{gt`No context report yet`}</strong>
            <span>
              {view.threadRef
                ? gt`This chat has not received a provider context window reading yet.`
                : gt`Select a chat to inspect its context window usage.`}
            </span>
          </div>
        )}
      </section>

      <aside data-uc-ctx-side="" aria-label={gt`Token breakdown`}>
        <div data-uc-ctx-side-head="">
          <b>{gt`Token breakdown`}</b>
          <span>
            {breakdown.tokensPerSquare !== null
              ? gt`1 square = ${{ count: Math.round(breakdown.tokensPerSquare).toLocaleString(locale) }} tokens`
              : gt`Reported vs estimate`}
          </span>
        </div>

        <p data-uc-ctx-basis="">
          {breakdown.breakdownState === "estimated"
            ? gt`Category figures are estimates (~4 chars/token). Only the window total is reported by the provider.`
            : breakdown.breakdownState === "exceeds_reported"
              ? gt`Loaded text estimate exceeds the reported window (often after compaction or caching); showing total only.`
              : breakdown.breakdownState === "stale_after_compaction"
                ? gt`Older messages were compacted; only the post-compaction total is reliable.`
                : gt`Providers report total context tokens, not exact per-file usage.`}
        </p>

        {breakdown.breakdownState === "estimated" ? (
          <>
            <div data-uc-ctx-row="">
              <i data-uc-ctx-sw="" style={{ background: categoryColor("conversation") }} />
              <b>{gt`Conversation`}</b>
              <span data-uc-ctx-bar="">
                <i
                  style={{
                    inlineSize: `${Math.max(2, (breakdown.categories.conversationTokens / maxBarTokens) * 100)}%`,
                    background: categoryColor("conversation"),
                  }}
                />
              </span>
              <em>~{formatContextWindowTokens(breakdown.categories.conversationTokens)}</em>
            </div>
            <div data-uc-ctx-sub-text="">
              {breakdown.imageAttachmentCount > 0
                ? gt`${{ messages: breakdown.messageCount }} messages · ${{ images: breakdown.imageAttachmentCount }} images (size unknown)`
                : breakdown.attachmentCount > 0
                  ? gt`${{ messages: breakdown.messageCount }} messages · ${{ files: breakdown.attachmentCount }} attachments (size unknown)`
                  : breakdown.messageCount === 1
                    ? gt`1 active message`
                    : gt`${{ messages: breakdown.messageCount }} active messages`}
            </div>

            {breakdown.fileItems.length > 0 || breakdown.categories.filesTokens > 0 ? (
              <>
                <div data-uc-ctx-row="">
                  <i data-uc-ctx-sw="" style={{ background: categoryColor("files") }} />
                  <b>{gt`Files (est.)`}</b>
                  <span data-uc-ctx-bar="">
                    <i
                      style={{
                        inlineSize: `${Math.min(100, (breakdown.categories.filesTokens / maxBarTokens) * 100)}%`,
                        background: categoryColor("files"),
                      }}
                    />
                  </span>
                  <em>
                    {breakdown.categories.filesTokens > 0
                      ? `~${formatContextWindowTokens(breakdown.categories.filesTokens)}`
                      : "-"}
                  </em>
                </div>
                {breakdown.fileItems.slice(0, 5).map((file) => (
                  <div key={file.key} data-uc-ctx-sub="">
                    <span>{file.label}</span>
                    <span data-uc-ctx-bar="" data-slim="true">
                      <i
                        style={{
                          inlineSize:
                            file.estTokens !== null && file.estTokens > 0
                              ? `${Math.max(2, (file.estTokens / maxBarTokens) * 100)}%`
                              : "0%",
                          background: categoryColor("files"),
                        }}
                      />
                    </span>
                    <em>{estTokenText(file.estTokens) ?? gt`est. n/a`}</em>
                  </div>
                ))}
                {breakdown.fileItems.length > 5 ? (
                  <div data-uc-ctx-sub-text="">
                    <button
                      type="button"
                      data-uc-ctx-review-link=""
                      onClick={() => openReview("files")}
                    >
                      {gt`Review all ${{ count: breakdown.fileItems.length }} files`}
                    </button>
                  </div>
                ) : null}
              </>
            ) : null}

            {breakdown.toolGroups.length > 0 ? (
              <>
                <div data-uc-ctx-row="">
                  <i data-uc-ctx-sw="" style={{ background: categoryColor("tools") }} />
                  <b>{gt`Tool output`}</b>
                  <span data-uc-ctx-bar="">
                    <i
                      style={{
                        inlineSize: `${Math.min(100, (breakdown.categories.toolsTokens / maxBarTokens) * 100)}%`,
                        background: categoryColor("tools"),
                      }}
                    />
                  </span>
                  <em>
                    {breakdown.categories.toolsTokens > 0
                      ? `~${formatContextWindowTokens(breakdown.categories.toolsTokens)}`
                      : "-"}
                  </em>
                </div>
                {breakdown.toolGroups.map((group) => (
                  <div key={group.kind} data-uc-ctx-sub="">
                    <span>
                      {group.omittedCount > 0
                        ? gt`${{ label: toolKindLabel(group.kind) }} (${{ omitted: group.omittedCount }} omitted)`
                        : toolKindLabel(group.kind)}
                    </span>
                    <span data-uc-ctx-bar="" data-slim="true">
                      <i
                        style={{
                          inlineSize:
                            group.estTokens !== null && group.estTokens > 0
                              ? `${Math.max(2, (group.estTokens / maxBarTokens) * 100)}%`
                              : "0%",
                          background: categoryColor("tools"),
                        }}
                      />
                    </span>
                    <em>{estTokenText(group.estTokens) ?? "-"}</em>
                  </div>
                ))}
              </>
            ) : null}

            {breakdown.categories.hasInstructions ? (
              <>
                <div data-uc-ctx-row="">
                  <i data-uc-ctx-sw="" style={{ background: categoryColor("instructions") }} />
                  <b>{gt`Instructions`}</b>
                  <span data-uc-ctx-bar="">
                    <i
                      style={{
                        inlineSize: `${Math.max(2, (breakdown.categories.instructionsTokens / maxBarTokens) * 100)}%`,
                        background: categoryColor("instructions"),
                      }}
                    />
                  </span>
                  <em>~{formatContextWindowTokens(breakdown.categories.instructionsTokens)}</em>
                </div>
                <div data-uc-ctx-sub-text="">
                  {gt`System notes, plan basis, or summaries visible in chat.`}
                </div>
              </>
            ) : null}

            {breakdown.unattributedTokens !== null && breakdown.unattributedTokens > 0 ? (
              <>
                <div data-uc-ctx-row="">
                  <i data-uc-ctx-sw="" style={{ background: categoryColor("unattributed") }} />
                  <b>{gt`Unattributed`}</b>
                  <span data-uc-ctx-bar="">
                    <i
                      style={{
                        inlineSize: `${Math.max(2, (breakdown.unattributedTokens / maxBarTokens) * 100)}%`,
                        background: categoryColor("unattributed"),
                      }}
                    />
                  </span>
                  <em>~{formatContextWindowTokens(breakdown.unattributedTokens)}</em>
                </div>
                <div data-uc-ctx-sub-text="">
                  {breakdown.omittedToolOutputCount > 0
                    ? gt`System prompt, ${{ omitted: breakdown.omittedToolOutputCount }} omitted tool output(s), attachments, or provider overhead.`
                    : gt`System prompt, attachments, or provider overhead not in this view.`}
                </div>
              </>
            ) : null}
          </>
        ) : reported !== null ? (
          <>
            <div data-uc-ctx-row="">
              <i data-uc-ctx-sw="" style={{ background: categoryColor("reported") }} />
              <b>{gt`Reported used`}</b>
              <span data-uc-ctx-bar="">
                <i
                  style={{
                    inlineSize: `${maxTokens !== null && usedPct !== null ? Math.max(2, usedPct) : 100}%`,
                    background: categoryColor("reported"),
                  }}
                />
              </span>
              <em>{formatContextWindowTokens(reported.usedTokens)}</em>
            </div>
            {breakdown.fileItems.length > 0 || totalToolCount > 0 ? (
              <div data-uc-ctx-side-note="">
                {gt`${plural(
                  { files: totalFileCount },
                  {
                    one: "1 file",
                    other: part`${{ files: totalFileCount }} files`,
                  },
                )} · ${plural(
                  { tools: totalToolCount },
                  {
                    one: "1 tool result",
                    other: part`${{ tools: totalToolCount }} tool results`,
                  },
                )}`}
              </div>
            ) : null}
          </>
        ) : (
          <div data-uc-ctx-side-note="">
            {view.projection
              ? gt`${plural(
                  { messages: breakdown.allMessageCount },
                  {
                    one: "1 message",
                    other: part`${{ messages: breakdown.allMessageCount }} messages`,
                  },
                )} · ${plural(
                  { files: totalFileCount },
                  {
                    one: "1 file",
                    other: part`${{ files: totalFileCount }} files`,
                  },
                )} · ${plural(
                  { tools: totalToolCount },
                  {
                    one: "1 tool result",
                    other: part`${{ tools: totalToolCount }} tool results`,
                  },
                )}`
              : gt`Open a chat to see its context.`}
          </div>
        )}

        {reported !== null && maxTokens !== null ? (
          <div data-uc-ctx-row="free">
            <i
              data-uc-ctx-sw=""
              style={{
                background: "transparent",
                boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--uc-dim) 45%, transparent)",
              }}
            />
            <b>{gt`Free`}</b>
            <span data-uc-ctx-bar="" />
            <em>
              {formatContextWindowTokens(
                reported.remainingTokens ?? Math.max(0, maxTokens - reported.usedTokens),
              )}
            </em>
          </div>
        ) : null}
      </aside>
    </div>
  );

  const detail = (
    <div data-uc-ctx-detail="">
      <div data-uc-ctx-table-wrap="" role="region" tabIndex={0} aria-labelledby={tableRegionId}>
        <table data-uc-ctx-table="">
          <caption id={tableRegionId}>{gt`Cost today by account`}</caption>
          <thead>
            <tr>
              <th scope="col">{gt`Account`}</th>
              <th scope="col">{gt`Activity`}</th>
              <th scope="col">{gt`Billing`}</th>
              <th scope="col" data-uc-ctx-amt="">
                {gt`Cost`}
              </th>
            </tr>
          </thead>
          <tbody>
            {cost.rows.map((row) => (
              <tr
                key={row.account.entry.instanceId}
                data-active={row.isActive ? "true" : undefined}
              >
                <th scope="row">
                  <span data-uc-ctx-acct-cell="">
                    <ProviderMark entry={row.account.entry} size={13} />
                    <span>{row.account.entry.displayName}</span>
                  </span>
                </th>
                <td>{activityLabel(row.activity)}</td>
                <td>{billingLabel(row.account.billing)}</td>
                <td data-uc-ctx-amt="">
                  {row.reportedCostUsd !== null ? (
                    <b>{formatUsd(row.reportedCostUsd, locale)}</b>
                  ) : row.modelPricedEstimateUsd !== null ? (
                    <span data-uc-ctx-amt-est="">
                      {gt`est. ${{ usd: formatUsd(row.modelPricedEstimateUsd, locale) }}`}
                    </span>
                  ) : row.ambiguous ? (
                    <span data-uc-ctx-amt-dim="">{gt`Shared`}</span>
                  ) : row.unpricedRecords > 0 ? (
                    <span data-uc-ctx-amt-dim="">{gt`Unpriced`}</span>
                  ) : (
                    <span data-uc-ctx-amt-dim="">{gt`Not reported`}</span>
                  )}
                </td>
              </tr>
            ))}
            {cost.unattributedRows.map((row) => (
              <tr key={row.key} data-unattributed="true">
                <th scope="row">
                  {row.reason === "multiple_profiles"
                    ? gt`${{ provider: row.providerLabel }} (shared)`
                    : gt`${{ provider: row.providerLabel }} (other)`}
                </th>
                <td>{unattributedReasonLabel(row.reason)}</td>
                <td>
                  {row.providerReportedUsd !== null
                    ? gt`Reported`
                    : row.modelPricedEstimateUsd !== null
                      ? gt`Model-priced`
                      : gt`Unpriced`}
                </td>
                <td data-uc-ctx-amt="">
                  {row.providerReportedUsd !== null ? (
                    <b>{formatUsd(row.providerReportedUsd, locale)}</b>
                  ) : row.modelPricedEstimateUsd !== null ? (
                    <span data-uc-ctx-amt-est="">
                      {gt`est. ${{ usd: formatUsd(row.modelPricedEstimateUsd, locale) }}`}
                    </span>
                  ) : (
                    <span data-uc-ctx-amt-dim="">{gt`Unpriced`}</span>
                  )}
                </td>
              </tr>
            ))}
            {cost.rows.length === 0 && cost.unattributedRows.length === 0 ? (
              <tr>
                <td colSpan={4} data-uc-ctx-amt-dim="">
                  {gt`No connected accounts found.`}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div data-uc-ctx-cost-foot="">
        <div data-uc-ctx-cost-total="">
          <span>{gt`Provider-reported today`}</span>
          <b data-empty={!cost.hasProviderReported ? "true" : undefined}>
            {cost.providerReportedUsd !== null
              ? formatUsd(cost.providerReportedUsd, locale)
              : gt`Not reported`}
          </b>
        </div>
        {cost.hasModelPriced || cost.unpricedRecords > 0 ? (
          <div data-uc-ctx-cost-extras="">
            {cost.modelPricedUsd !== null ? (
              <span data-est="true">
                {gt`Model-priced est. ${{ usd: formatUsd(cost.modelPricedUsd, locale) }}`}
              </span>
            ) : null}
            {cost.unpricedRecords > 0 ? (
              <span data-unpriced="true">
                {cost.unpricedRecords === 1
                  ? gt`1 unpriced record`
                  : gt`${{ count: cost.unpricedRecords }} unpriced records`}
              </span>
            ) : null}
          </div>
        ) : null}
        <p data-uc-ctx-fine="">
          <InfoIcon size={12} aria-hidden />
          <span>{costNoteText}</span>
        </p>
      </div>
    </div>
  );

  const actions = (
    <div data-uc-ctx-actions="">
      <div data-uc-ctx-links="">
        <button type="button" data-uc-ctx-action-row="" onClick={() => openReview("files")}>
          <FileTextIcon size={14} aria-hidden />
          <b>{gt`Files`}</b>
          <span data-uc-ctx-action-num="">
            {estTokenText(breakdown.categories.filesTokens) ??
              gt`${{ count: totalFileCount }} items`}
          </span>
          <span data-uc-ctx-action-end="">
            {totalFileCount > 0 ? gt`Review ${{ count: totalFileCount }}` : gt`Review`}
          </span>
        </button>
        <button type="button" data-uc-ctx-action-row="" onClick={() => openReview("tools")}>
          <TerminalIcon size={14} aria-hidden />
          <b>{gt`Tool output`}</b>
          <span data-uc-ctx-action-num="">
            {estTokenText(breakdown.categories.toolsTokens) ??
              gt`${{ count: totalToolCount }} items`}
          </span>
          <span data-uc-ctx-action-end="">
            {totalToolCount > 0 ? gt`Review ${{ count: totalToolCount }}` : gt`Review`}
          </span>
        </button>
      </div>

      <button type="button" data-uc-style="primary" data-uc-ctx-manage="" onClick={openManage}>
        <LayersIcon size={15} aria-hidden />
        <span>{gt`Manage context`}</span>
        <ChevronRightIcon size={15} data-uc-ctx-manage-end="" aria-hidden />
      </button>

      <button
        type="button"
        data-uc-style="link"
        data-uc-ctx-export=""
        disabled={!canExport}
        onClick={handleExport}
      >
        <DownloadIcon size={14} aria-hidden />
        <span>{gt`Export usage`}</span>
      </button>

      {exportStatus ? (
        <p data-uc-ctx-status="" role="status">
          {exportStatus}
        </p>
      ) : null}
    </div>
  );

  return (
    <>
      <UsageStage
        title={gt`Context and cost`}
        subtitle={gt`Tokens in this chat and charges across your accounts`}
        tools={tools}
        main={main}
        detailTitle={gt`Cost today`}
        detailEnd={clockLabel || undefined}
        detail={detail}
        actionTitle={gt`Context tools`}
        actionEnd={
          reported !== null && maxTokens !== null
            ? gt`${{
                free: formatContextWindowTokens(
                  reported.remainingTokens ?? Math.max(0, maxTokens - reported.usedTokens),
                ),
              }} free`
            : gt`No report`
        }
        actions={actions}
      />

      <dialog
        ref={reviewDialogRef}
        data-uc-ctx-dialog=""
        aria-labelledby={reviewTitleId}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div data-uc-ctx-dialog-head="">
          <h2 id={reviewTitleId}>{gt`Context review`}</h2>
          <button
            type="button"
            data-uc-ctx-dialog-close=""
            aria-label={gt`Close`}
            onClick={() => reviewDialogRef.current?.close()}
          >
            <XIcon size={16} aria-hidden />
          </button>
        </div>
        <div data-uc-ctx-dialog-body="">
          <div
            data-uc-ctx-tablist=""
            role="tablist"
            aria-label={gt`Review categories`}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                const next: ReviewTab = reviewTab === "files" ? "tools" : "files";
                setReviewTab(next);
                (next === "files" ? reviewTabFilesRef : reviewTabToolsRef).current?.focus();
              }
            }}
          >
            <button
              ref={reviewTabFilesRef}
              id={reviewTabFilesId}
              type="button"
              role="tab"
              tabIndex={reviewTab === "files" ? 0 : -1}
              aria-selected={reviewTab === "files"}
              aria-controls={reviewPanelId}
              data-uc-ctx-tab=""
              onClick={() => setReviewTab("files")}
            >
              {gt`Files (${{ count: totalFileCount }})`}
            </button>
            <button
              ref={reviewTabToolsRef}
              id={reviewTabToolsId}
              type="button"
              role="tab"
              tabIndex={reviewTab === "tools" ? 0 : -1}
              aria-selected={reviewTab === "tools"}
              aria-controls={reviewPanelId}
              data-uc-ctx-tab=""
              onClick={() => setReviewTab("tools")}
            >
              {gt`Tool output (${{ count: totalToolCount }})`}
            </button>
          </div>

          <p data-uc-style="note">
            {gt`Rough estimates come from loaded text only (~4 chars/token). Paths, raw commands, and exact per-file token counts are omitted.`}
          </p>

          {reviewTab === "files" ? (
            <div id={reviewPanelId} role="tabpanel" aria-labelledby={reviewTabFilesId}>
              {breakdown.fileItems.length === 0 ? (
                <p data-uc-style="note">{gt`No file changes recorded in the active window.`}</p>
              ) : (
                <ul data-uc-ctx-list="">
                  {breakdown.fileItems.map((file) => (
                    <li key={file.key}>
                      <div data-uc-ctx-list-main="">
                        <b>{file.label}</b>
                        <span>
                          {file.changeCount === 1
                            ? gt`${{ op: file.operation }} · 1 change`
                            : gt`${{ op: file.operation }} · ${{ count: file.changeCount }} changes`}
                        </span>
                      </div>
                      <span data-uc-ctx-diff="">
                        {file.additions !== null ? <em>+{file.additions}</em> : null}
                        {file.deletions !== null ? <s>−{file.deletions}</s> : null}
                      </span>
                      <span data-uc-ctx-mono-val="">
                        {estTokenText(file.estTokens) ?? gt`not loaded`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div id={reviewPanelId} role="tabpanel" aria-labelledby={reviewTabToolsId}>
              {breakdown.toolDetails.length === 0 ? (
                <p data-uc-style="note">{gt`No tool outputs recorded in the active window.`}</p>
              ) : (
                <ul data-uc-ctx-list="">
                  {breakdown.toolDetails.map((item) => (
                    <li key={item.key}>
                      <div data-uc-ctx-list-main="">
                        <b>{item.summary}</b>
                        <span>
                          {item.outputOmitted
                            ? gt`${{ kind: toolKindLabel(item.kind) }} · ${{ status: item.status }} · output withheld`
                            : gt`${{ kind: toolKindLabel(item.kind) }} · ${{ status: item.status }}`}
                        </span>
                      </div>
                      <span />
                      <span data-uc-ctx-mono-val="">
                        {item.outputOmitted ? gt`withheld` : (estTokenText(item.estTokens) ?? "-")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </dialog>

      <dialog
        ref={manageDialogRef}
        data-uc-ctx-dialog=""
        aria-labelledby={manageTitleId}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div data-uc-ctx-dialog-head="">
          <h2 id={manageTitleId}>{gt`Manage context`}</h2>
          <button
            type="button"
            data-uc-ctx-dialog-close=""
            aria-label={gt`Close`}
            onClick={() => manageDialogRef.current?.close()}
          >
            <XIcon size={16} aria-hidden />
          </button>
        </div>
        <div data-uc-ctx-dialog-body="">
          <dl data-uc-ctx-facts="">
            <div>
              <dt>{gt`Reported used`}</dt>
              <dd>
                {reported !== null
                  ? formatContextWindowTokens(reported.usedTokens)
                  : gt`Not reported`}
              </dd>
            </div>
            <div>
              <dt>{gt`Window limit`}</dt>
              <dd>
                {maxTokens !== null ? formatContextWindowTokens(maxTokens) : gt`Not reported`}
              </dd>
            </div>
            <div>
              <dt>{gt`Auto-compact`}</dt>
              <dd>
                {reported?.autoCompactThreshold != null && reported.autoCompactThreshold > 0
                  ? formatContextWindowTokens(reported.autoCompactThreshold)
                  : gt`Not reported`}
              </dd>
            </div>
          </dl>

          {compactState === "sent" ? (
            <div data-uc-ctx-confirm="" role="status">
              <p>{gt`Compaction requested. The /compact turn is queued on this chat.`}</p>
              <div data-uc-ctx-dialog-actions="">
                <button
                  type="button"
                  data-uc-style="primary"
                  onClick={() => {
                    manageDialogRef.current?.close();
                    view.onClose();
                  }}
                >
                  {gt`Return to chat`}
                </button>
              </div>
            </div>
          ) : compaction.allowed ? (
            confirmCompact ? (
              <div data-uc-ctx-confirm="">
                <p>
                  {gt`Send /compact to this chat using ${{ account: selectedEntry?.displayName ?? gt`the active account` }}? Compaction runs a provider turn and replaces older context with a summary.`}
                </p>
                {compactError ? (
                  <p data-uc-ctx-error="" role="alert">
                    {compactError}
                  </p>
                ) : null}
                <div data-uc-ctx-dialog-actions="">
                  <button
                    type="button"
                    data-uc-style="primary"
                    disabled={compactState === "submitting"}
                    onClick={() => void handleConfirmCompact()}
                  >
                    {compactState === "submitting" ? gt`Sending…` : gt`Confirm compaction`}
                  </button>
                  <button
                    type="button"
                    data-uc-style="secondary"
                    disabled={compactState === "submitting"}
                    onClick={() => updateTransient({ confirmCompact: false })}
                  >
                    {gt`Cancel`}
                  </button>
                </div>
              </div>
            ) : (
              <div data-uc-ctx-dialog-actions="">
                <button
                  type="button"
                  data-uc-style="primary"
                  onClick={() => updateTransient({ confirmCompact: true })}
                >
                  {gt`Compact this chat`}
                </button>
              </div>
            )
          ) : (
            <p data-uc-style="note">{compactBlockMessage(compaction.reason)}</p>
          )}

          <div data-uc-ctx-dialog-actions="">
            <button
              type="button"
              data-uc-style="secondary"
              onClick={() => {
                manageDialogRef.current?.close();
                view.onReport();
              }}
            >
              {gt`Open detailed usage report`}
            </button>
            <button type="button" data-uc-style="link" disabled={!canExport} onClick={handleExport}>
              {gt`Export safe summary`}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
