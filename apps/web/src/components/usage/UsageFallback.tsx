import "./UsageFallback.css";

import { useGT, plural, part as gtPart } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  Clock3Icon,
  FileCode2Icon,
  GitCommitHorizontalIcon,
  OctagonPauseIcon,
  PencilLineIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  ShuffleIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp, formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderMark } from "../runs/RunArt";
import type { RetryChoice, RunItem } from "../runs/types";
import { AccountStamp } from "./AccountStamp";
import { useUsageConsole } from "./consoleView";
import {
  buildFallbackChoice,
  buildCountdownParts,
  collectAlternativePairings,
  createStoppedRunAnchor,
  fileBaseName,
  findConsoleAccount,
  isFallbackChoiceValid,
  pairingKey,
  pickRecommendedChoice,
  resolveAccountPrimaryWindow,
  resolveEffectiveSelection,
  resolveEffortDisplayLabel,
  resolveFallbackAccounts,
  resolveFileDiff,
  resolveModelDisplayName,
  resolveSavedFileCount,
  resolveStoppedWindowInfo,
  sameStoppedAnchor,
  stoppedAnchorKey,
  type CountdownParts,
  type FallbackAccountOption,
  type FallbackMode,
  type FallbackModelOption,
  type FallbackScope,
  type StoppedRunAnchor,
} from "./UsageFallback.logic";
import { UsageStage } from "./UsageStage";

interface UserSelectionState {
  readonly anchor: StoppedRunAnchor;
  readonly mode: FallbackMode;
  readonly choice: RetryChoice | null;
  readonly scope: FallbackScope;
}

interface ErrorState {
  readonly anchorKey: string;
  readonly message: string;
}

function formatCountdown(
  gt: ReturnType<typeof useGT>,
  parts: CountdownParts | null,
): string | null {
  if (!parts) return null;
  switch (parts.kind) {
    case "passed":
      return gt`reset passed`;
    case "soon":
      return gt`in under 1 min`;
    case "minutes":
      return gt`in ${{ minutes: parts.minutes }} min`;
    case "hours":
      return parts.minutes > 0
        ? gt`in ${{ hours: parts.hours }} h ${{ minutes: parts.minutes }} min`
        : gt`in ${{ hours: parts.hours }} h`;
    case "days":
      return parts.hours > 0
        ? gt`in ${{ days: parts.days }} d ${{ hours: parts.hours }} h`
        : gt`in ${{ days: parts.days }} d`;
  }
}

function accountReasonText(
  gt: ReturnType<typeof useGT>,
  account: FallbackAccountOption,
  resetText: string | null,
): { readonly text: string; readonly tone?: "coral" | "mint" } {
  switch (account.reasonCode) {
    case "limited":
      return {
        text: resetText
          ? gt`Limit reached · resets ${{ reset: resetText }}`
          : gt`Limit reached · reset unknown`,
        tone: "coral",
      };
    case "spend_cap":
      return { text: gt`Monthly spend cap is $0`, tone: "coral" };
    case "handoff_unsupported":
      return { text: gt`Cannot switch this chat to this account` };
    case "disabled":
      return { text: gt`Disabled for this project or environment` };
    case "not_installed":
      return { text: gt`Provider CLI is not installed` };
    case "unauthenticated":
      return { text: gt`Sign in required before resuming` };
    case "unavailable":
      return { text: account.entry.snapshot.unavailableReason ?? gt`Unavailable right now` };
    case "unhealthy":
      return { text: account.entry.snapshot.message ?? gt`Provider health check failed` };
    case "no_models":
      return { text: gt`No models reported by this account` };
    case "not_resumable":
      return { text: gt`Run cannot be resumed right now` };
    case null:
      if (account.hasKnownRoom && account.remainingPercent !== null) {
        return {
          text: gt`${{ percent: account.remainingPercent }}% left`,
          tone: "mint",
        };
      }
      return { text: gt`Available · usage not reported` };
  }
}

function modelReasonText(
  gt: ReturnType<typeof useGT>,
  option: FallbackModelOption,
  timestampFormat: ReturnType<typeof useClientSettings<"12-hour" | "24-hour" | "locale">>,
  nowMs: number,
): { readonly text: string | null; readonly tone?: "coral" | "mint" } {
  if (!option.available) {
    switch (option.reasonCode) {
      case "limited": {
        const reset = option.resetAt
          ? formatUpcomingTimestamp(option.resetAt, timestampFormat, nowMs)
          : "";
        return {
          text: reset ? gt`Limit reached · resets ${{ reset }}` : gt`Limit reached`,
          tone: "coral",
        };
      }
      case "spend_cap":
        return { text: gt`Monthly spend cap is $0`, tone: "coral" };
      case "subprovider_unavailable":
        return { text: option.subProviderError ?? gt`Backend unavailable` };
      case "handoff_unsupported":
        return { text: gt`Cannot switch this chat to this account` };
      case "antigravity_blocked":
        return { text: option.blockReason ?? gt`Model unavailable` };
      case "account_unavailable":
        return { text: gt`Unavailable on this account` };
      case null:
        return { text: gt`Unavailable` };
    }
  }
  if (option.isOriginalModel) return { text: gt`Same model as stopped run`, tone: "mint" };
  if (option.model.isDefault) return { text: gt`Account default` };
  if (option.model.isCustom) return { text: gt`Custom model` };
  return { text: null };
}

function WaitRing({ elapsed }: { readonly elapsed: number | null }) {
  const radius = 12;
  const circumference = 2 * Math.PI * radius;
  const clamped = elapsed !== null ? Math.max(0.04, Math.min(1, elapsed)) : 0;
  return (
    <span data-uc-fallback-clock="" aria-hidden="true">
      <svg width="30" height="30" viewBox="0 0 30 30">
        <circle cx="15" cy="15" r={radius} fill="none" stroke="var(--uc-rule)" strokeWidth="3.5" />
        {elapsed !== null ? (
          <circle
            cx="15"
            cy="15"
            r={radius}
            fill="none"
            stroke="var(--uc-mint)"
            strokeWidth="3.5"
            strokeDasharray={`${circumference * clamped} ${circumference}`}
            strokeLinecap="round"
            transform="rotate(-90 15 15)"
          />
        ) : (
          <circle cx="15" cy="15" r="2.2" fill="var(--uc-sub)" />
        )}
      </svg>
    </span>
  );
}

function BranchConnector({
  activeMode,
  branchLabel,
  hubLabel,
}: {
  readonly activeMode: FallbackMode | null;
  readonly branchLabel: string | null;
  readonly hubLabel: string;
}) {
  const pathFor = (mode: FallbackMode) => {
    if (mode === "resume") return "M86 213C200 213 200 65 320 65";
    if (mode === "wait") return "M86 213H320";
    return "M86 213C200 213 200 361 320 361";
  };
  const modes: readonly FallbackMode[] = ["resume", "wait", "change"];
  return (
    <div data-uc-fallback-tree="" aria-hidden="true">
      <div data-uc-fallback-map="" />
      <svg data-uc-fallback-tree-svg="" viewBox="0 0 320 426" preserveAspectRatio="none">
        <path
          d="M0 213H86"
          stroke={activeMode ? "var(--uc-mint)" : "var(--uc-rule)"}
          strokeWidth={activeMode ? "2.6" : "2"}
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
        {modes.map((mode) =>
          mode === activeMode ? null : (
            <path
              key={mode}
              d={pathFor(mode)}
              stroke="var(--uc-rule)"
              strokeWidth="1.8"
              strokeDasharray="4 5"
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
          ),
        )}
        {activeMode ? (
          <path
            d={pathFor(activeMode)}
            stroke="var(--uc-mint)"
            strokeWidth="2.8"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>
      <span data-uc-fallback-hub="" data-active={activeMode !== null} />
      {modes.map((mode) => (
        <span key={mode} data-uc-fallback-dot={mode} data-active={activeMode === mode} />
      ))}
      <span data-uc-fallback-hub-label="">{hubLabel}</span>
      {activeMode && branchLabel ? (
        <span data-uc-fallback-branch-pill={activeMode}>{branchLabel}</span>
      ) : null}
    </div>
  );
}

function EmptyFallback() {
  const gt = useGT();
  const view = useUsageConsole();
  return (
    <UsageStage
      title={gt`No stopped run`}
      subtitle={gt`Active chat has no paused or limit-reached run.`}
      main={
        <div data-uc-fallback-empty="">
          <div data-uc-fallback-empty-inner="">
            <ShieldCheckIcon size={28} aria-hidden="true" />
            <h2>{gt`Nothing waiting to resume`}</h2>
            <p>
              {gt`When a run stops or reaches its plan limit, safe ways to continue or stay paused appear here.`}
            </p>
          </div>
        </div>
      }
      detailTitle={gt`Status`}
      detail={
        <div data-uc-fallback-detail="">
          <dl data-uc-fallback-rows="">
            <div data-uc-fallback-row="">
              <dt>{gt`Run`}</dt>
              <dd>{gt`No paused or limit-reached run in this chat`}</dd>
            </div>
            <div data-uc-fallback-row="">
              <dt>{gt`Switching`}</dt>
              <dd>{gt`Manual only · nothing switches automatically`}</dd>
            </div>
          </dl>
        </div>
      }
      actionTitle={gt`Next steps`}
      actions={
        <div data-uc-fallback-actions="">
          <button
            type="button"
            data-uc-style="secondary"
            data-uc-fallback-secondary=""
            onClick={() => view.onTab("accounts")}
          >
            {gt`View accounts`}
          </button>
          <button
            type="button"
            data-uc-style="secondary"
            data-uc-fallback-secondary=""
            onClick={view.onClose}
          >
            {gt`Back to chat`}
          </button>
          <p data-uc-style="note" data-uc-fallback-foot-note="">
            <ShieldCheckIcon size={13} aria-hidden="true" />
            {gt`You choose when to switch. Your draft stays here.`}
          </p>
        </div>
      }
    />
  );
}

/** H5 stopped run recovery view inside the Usage Console. */
export function UsageFallback() {
  const view = useUsageConsole();
  if (!view.stopped) return <EmptyFallback />;
  return <StoppedRunFallback item={view.stopped} />;
}

function StoppedRunFallback({ item }: { readonly item: RunItem }) {
  const gt = useGT();
  const view = useUsageConsole();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const scopeId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inFlightRef = useRef(false);

  const [userChoice, setUserChoice] = useState<UserSelectionState | null>(null);
  const [pending, setPending] = useState(false);
  const [errorState, setErrorState] = useState<ErrorState | null>(null);
  const [pickerAccountId, setPickerAccountId] = useState<string | null>(null);

  const currentAnchor = createStoppedRunAnchor(item);
  const anchorKey = stoppedAnchorKey(currentAnchor);
  const isRunLimited = item.limited || item.current?.limited === true;
  const sourceLoading = item.current === null;
  const accountsModel = resolveFallbackAccounts(
    item,
    view.entries,
    view.projection,
    view.now,
    view.canResume,
  );
  const originalEntry = accountsModel.originalEntry ?? item.entry ?? item.current?.row.entry;
  const sourceAgent = originalEntry?.displayName ?? item.agent;
  const sourceModelName = resolveModelDisplayName(
    originalEntry,
    item.shell.modelSelection,
    item.model,
  );
  const sourceEffort = resolveEffortDisplayLabel(
    originalEntry,
    item.shell.modelSelection.model,
    item.shell.modelSelection.options,
  );
  const sourceModelLine = sourceEffort ? `${sourceModelName} · ${sourceEffort}` : sourceModelName;

  const recommended = pickRecommendedChoice({
    item,
    entries: view.entries,
    projection: view.projection,
    model: accountsModel,
    canResume: view.canResume,
    nowMs: view.now,
  });

  const effective = resolveEffectiveSelection({
    item,
    entries: view.entries,
    projection: view.projection,
    accountsModel,
    recommended,
    userChoice,
    canResume: view.canResume,
    canSelect: view.canSelect,
    nowMs: view.now,
  });

  const stoppedWindow = resolveStoppedWindowInfo({
    item,
    originalEntry,
    accounts: view.accounts,
    nowMs: view.now,
  });
  const checkpointTime = item.current?.checkpointAt
    ? formatShortTimestamp(item.current.checkpointAt, timestampFormat)
    : "";
  const lastFileName = item.current?.lastFile ? fileBaseName(item.current.lastFile) : null;
  const fileDiff = resolveFileDiff(item, item.current?.lastFile ?? null);
  const savedFileCount = resolveSavedFileCount(item);
  const branchName = item.shell.branch?.trim() || view.branch?.trim() || null;
  const checkpointSubtitle = [
    branchName,
    savedFileCount !== null
      ? gt`${plural(
          { count: savedFileCount },
          {
            one: gtPart`${{ count: savedFileCount }} file saved`,
            other: gtPart`${{ count: savedFileCount }} files saved`,
          },
        )}`
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");

  const resetTimeLabel = stoppedWindow.resetAt
    ? formatUpcomingTimestamp(stoppedWindow.resetAt, timestampFormat, view.now)
    : null;
  const resetCountdown = formatCountdown(gt, buildCountdownParts(stoppedWindow.resetAt, view.now));
  const sourceConsoleAccount = findConsoleAccount(view.accounts, originalEntry?.instanceId);

  const alternatives = collectAlternativePairings({
    item,
    entries: view.entries,
    projection: view.projection,
    model: accountsModel,
    excluded: recommended?.choice ?? null,
    activeChoice: effective.mode === "change" ? effective.choice : null,
    canResume: view.canResume,
    nowMs: view.now,
    maxChips: 2,
  });

  const activeChoice = effective.choice;
  const activeAccount = effective.activeAccount;
  const activeModelName = activeChoice
    ? resolveModelDisplayName(activeChoice.entry, activeChoice.selection)
    : null;
  const activeEffort = activeChoice
    ? resolveEffortDisplayLabel(
        activeChoice.entry,
        activeChoice.selection.model,
        activeChoice.selection.options,
      )
    : null;
  const activeModelLine = activeModelName
    ? activeEffort
      ? `${activeModelName} · ${activeEffort}`
      : activeModelName
    : null;
  const activeWindow = activeChoice
    ? resolveAccountPrimaryWindow(activeChoice.entry, view.accounts)
    : null;
  const activeResetLabel = activeWindow?.resetsAt
    ? formatUpcomingTimestamp(activeWindow.resetsAt, timestampFormat, view.now)
    : null;
  const activeConsoleAccount = findConsoleAccount(view.accounts, activeChoice?.entry.instanceId);
  const activePlan = activeAccount?.planLabel ?? activeConsoleAccount?.plan ?? null;
  const isSwitchingAccount =
    activeChoice !== null && activeChoice.entry.instanceId !== currentAnchor.sourceInstanceId;

  const canConfirmChoice =
    (effective.mode === "resume" || effective.mode === "change") &&
    activeChoice !== null &&
    !effective.stale &&
    !effective.choiceIneligible &&
    view.canResume &&
    (effective.scope === "chat" || view.canScopeRun) &&
    !sourceLoading &&
    accountsModel.retryBlockedReason === null;

  const visibleError = errorState?.anchorKey === anchorKey ? errorState.message : null;

  const draftText = view.draft.trim();
  const title = sourceLoading
    ? gt`Loading stopped run…`
    : isRunLimited
      ? gt`${{ agent: sourceAgent }} reached its limit`
      : gt`${{ agent: sourceAgent }} paused this run`;
  const subtitle = sourceLoading
    ? gt`Checking saved work and eligible accounts.`
    : lastFileName
      ? gt`${{ file: lastFileName }} is saved. Choose how to continue this run.`
      : (item.current?.reason ?? gt`Choose how to continue this run.`);

  const tools = (
    <span data-uc-fallback-guide="">
      <OctagonPauseIcon size={14} data-uc-fallback-pause-icon="" aria-hidden="true" />
      <span>{checkpointTime ? gt`Paused at ${{ time: checkpointTime }}` : gt`Paused`}</span>
      <span data-uc-fallback-sep="" aria-hidden="true">
        ·
      </span>
      <ShieldCheckIcon size={14} data-uc-fallback-shield-icon="" aria-hidden="true" />
      <span>{gt`No automatic switch`}</span>
    </span>
  );

  const stageChoice = (mode: FallbackMode, choice: RetryChoice | null, scope?: FallbackScope) => {
    if (pending) return;
    setErrorState(null);
    setUserChoice({
      anchor: currentAnchor,
      mode,
      choice,
      scope:
        scope ??
        (userChoice && sameStoppedAnchor(userChoice.anchor, currentAnchor)
          ? userChoice.scope
          : "run"),
    });
  };

  const resetToLatestRun = () => {
    if (pending) return;
    setUserChoice(null);
    setErrorState(null);
  };

  const openPicker = () => {
    if (pending) return;
    const defaultAccountId =
      activeChoice?.entry.instanceId ??
      recommended?.account.entry.instanceId ??
      accountsModel.accounts.find((account) => account.selectable)?.entry.instanceId ??
      accountsModel.accounts[0]?.entry.instanceId ??
      null;
    setPickerAccountId(defaultAccountId);
    dialogRef.current?.showModal();
  };

  const closePicker = () => {
    dialogRef.current?.close();
  };

  const handleResume = async () => {
    if (inFlightRef.current || pending) return;
    if (!activeChoice || effective.stale || effective.choiceIneligible) {
      setErrorState({
        anchorKey,
        message: effective.stale
          ? gt`This run changed. Review the latest run before resuming.`
          : gt`That account or model is no longer eligible. Choose another option.`,
      });
      return;
    }
    const targetScope: FallbackScope =
      effective.scope === "chat" && view.canSelect ? "chat" : "run";
    const stillValid = isFallbackChoiceValid({
      item,
      entries: view.entries,
      projection: view.projection,
      choice: activeChoice,
      scope: targetScope,
      canResume: view.canResume,
      canSelect: view.canSelect,
      nowMs: view.now,
      anchor: currentAnchor,
    });
    if (!stillValid) {
      setErrorState({
        anchorKey,
        message: gt`That account or model is no longer eligible. Choose another option.`,
      });
      return;
    }

    inFlightRef.current = true;
    setPending(true);
    setErrorState(null);
    try {
      await view.onResume(activeChoice, targetScope);
    } catch (error) {
      setErrorState({
        anchorKey,
        message:
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : gt`Could not resume this run.`,
      });
    }
    inFlightRef.current = false;
    setPending(false);
  };

  const recommendedAccount = recommended?.account ?? null;
  const recommendedChoice = recommended?.choice ?? null;
  const recommendedStampEntry = recommendedAccount?.entry ?? originalEntry;
  const recommendedModelLine = recommendedChoice
    ? (() => {
        const name = resolveModelDisplayName(recommendedChoice.entry, recommendedChoice.selection);
        const effort = resolveEffortDisplayLabel(
          recommendedChoice.entry,
          recommendedChoice.selection.model,
          recommendedChoice.selection.options,
        );
        return effort ? `${name} · ${effort}` : name;
      })()
    : null;
  const recommendedWindow = recommendedChoice
    ? resolveAccountPrimaryWindow(recommendedChoice.entry, view.accounts)
    : null;
  const recommendedUsed = recommendedWindow
    ? Math.round(Math.min(100, Math.max(0, recommendedWindow.usedPercent)))
    : null;
  const recommendedReset = recommendedWindow?.resetsAt
    ? formatUpcomingTimestamp(recommendedWindow.resetsAt, timestampFormat, view.now)
    : null;
  const recommendedPlan =
    recommendedAccount?.planLabel ??
    findConsoleAccount(view.accounts, recommendedAccount?.entry.instanceId)?.plan ??
    null;
  const isRecommendedSelected =
    effective.mode === "resume" && !effective.stale && recommendedChoice !== null;
  const isWaitSelected = effective.mode === "wait";
  const isChangeSelected = effective.mode === "change" && !effective.stale;

  const branchLabel = pending
    ? gt`Resuming…`
    : effective.mode === "wait"
      ? gt`Stay paused`
      : effective.mode === "change"
        ? activeChoice
          ? effective.scope === "chat"
            ? gt`This chat`
            : gt`This run only`
          : gt`Pick pairing`
        : recommendedChoice
          ? effective.scope === "chat"
            ? gt`This chat`
            : gt`This run only`
          : null;
  const hubLabel = pending
    ? gt`Resuming…`
    : effective.mode === "wait"
      ? gt`Paused`
      : gt`Choose one option`;

  const pickerAccount =
    accountsModel.accounts.find((account) => account.entry.instanceId === pickerAccountId) ??
    accountsModel.accounts[0] ??
    null;

  const allowanceSummary = (() => {
    if (!activeChoice) return null;
    const parts: string[] = [];
    if (activePlan) parts.push(activePlan);
    if (activeWindow) {
      parts.push(gt`${{ percent: Math.round(activeWindow.usedPercent) }}% used`);
    } else {
      parts.push(gt`Usage not reported`);
    }
    if (activeResetLabel) {
      parts.push(gt`resets ${{ reset: activeResetLabel }}`);
    }
    return parts.join(" · ");
  })();

  const confirmQuestion = (() => {
    if (!activeChoice) return gt`Keep this run paused`;
    if (isSwitchingAccount) {
      return activePlan
        ? gt`Use ${{ plan: activePlan }}?`
        : gt`Switch to ${{ account: activeChoice.entry.displayName }}?`;
    }
    return gt`Resume on ${{ account: activeChoice.entry.displayName }}?`;
  })();

  const detailTitle =
    (effective.mode === "resume" || effective.mode === "change") && activeChoice
      ? gt`Apply this choice to`
      : gt`While paused`;
  const detailEnd = pending
    ? gt`Resuming…`
    : effective.stale
      ? gt`Run changed`
      : visibleError
        ? gt`Not resumed`
        : gt`No changes yet`;

  const main = (
    <div data-uc-fallback-main="">
      <section
        data-uc-fallback-stop=""
        data-tone={isRunLimited ? "coral" : "neutral"}
        aria-label={gt`Stopped run summary`}
      >
        <div data-uc-fallback-stop-head="">
          {originalEntry ? (
            <AccountStamp entry={originalEntry} width={36} />
          ) : (
            <span data-uc-fallback-glyph="" aria-hidden="true">
              <ProviderMark entry={undefined} size={18} />
            </span>
          )}
          <div data-uc-fallback-stop-title="">
            <strong>{sourceAgent}</strong>
            <span>{sourceModelLine}</span>
          </div>
          <span data-uc-fallback-pill={isRunLimited ? "coral" : "muted"}>
            <OctagonPauseIcon size={12} aria-hidden="true" />
            {gt`Paused`}
          </span>
        </div>

        {stoppedWindow.usedPercent !== null ? (
          <div data-uc-fallback-gauge="">
            <div data-uc-fallback-track="" aria-hidden="true">
              <i data-uc-fallback-fill="" style={{ width: `${stoppedWindow.usedPercent}%` }} />
            </div>
            <span data-uc-fallback-gauge-text="">
              <strong>{stoppedWindow.usedPercent}%</strong>{" "}
              {stoppedWindow.windowLabel
                ? gt`of ${{ window: stoppedWindow.windowLabel }} limit`
                : gt`of plan limit`}
            </span>
          </div>
        ) : isRunLimited ? (
          <div data-uc-fallback-reason="">{gt`Usage limit reached · percentage not reported`}</div>
        ) : (
          <div data-uc-fallback-reason="" data-tone="neutral">
            {sourceLoading
              ? gt`Loading latest attempt…`
              : (item.current?.reason ?? gt`Run is paused`)}
          </div>
        )}

        {lastFileName ? (
          <div data-uc-fallback-file="">
            <FileCode2Icon size={15} aria-hidden="true" />
            <div data-uc-fallback-file-copy="">
              <strong dir="ltr">{lastFileName}</strong>
              <span>{gt`Last file edited`}</span>
            </div>
            {fileDiff ? (
              <span data-uc-fallback-diff="">
                <span data-uc-fallback-diff-add="">+{fileDiff.additions}</span>
                <span data-uc-fallback-diff-del="">
                  {"\u2212"}
                  {fileDiff.deletions}
                </span>
              </span>
            ) : null}
          </div>
        ) : null}

        <div data-uc-fallback-file="">
          <GitCommitHorizontalIcon size={15} aria-hidden="true" />
          <div data-uc-fallback-file-copy="" data-kind="checkpoint">
            <strong>
              {checkpointTime
                ? gt`Checkpoint ${{ time: checkpointTime }}`
                : gt`No checkpoint saved`}
            </strong>
            <span>
              {checkpointSubtitle ||
                (checkpointTime ? gt`Changes kept` : gt`Continues from current files`)}
            </span>
          </div>
        </div>

        {draftText ? (
          <div data-uc-fallback-draft="">
            <span data-uc-fallback-draft-label="">
              <PencilLineIcon size={12} aria-hidden="true" />
              {gt`Draft saved`}
            </span>
            <p dir="auto">{draftText}</p>
          </div>
        ) : null}
      </section>

      <BranchConnector
        activeMode={effective.stale || effective.choiceIneligible ? null : effective.mode}
        branchLabel={branchLabel}
        hubLabel={hubLabel}
      />

      <div data-uc-fallback-opts="">
        {/* Option 1: recommended eligible account */}
        <section
          data-uc-fallback-card=""
          data-selected={isRecommendedSelected}
          data-unavailable={recommendedChoice === null}
        >
          <button
            type="button"
            data-uc-fallback-card-btn=""
            aria-pressed={isRecommendedSelected}
            disabled={recommendedChoice === null || pending}
            onClick={() => {
              if (recommendedChoice) stageChoice("resume", recommendedChoice);
            }}
          >
            <span data-uc-fallback-icon="">
              {recommendedStampEntry ? (
                <AccountStamp entry={recommendedStampEntry} width={34} />
              ) : (
                <span data-uc-fallback-glyph="" aria-hidden="true">
                  <ProviderMark entry={undefined} size={18} />
                </span>
              )}
            </span>
            <div data-uc-fallback-card-body="">
              <div data-uc-fallback-card-top="">
                <strong>
                  {recommendedAccount
                    ? recommendedAccount.entry.displayName
                    : gt`No eligible account`}
                </strong>
                {isRecommendedSelected ? (
                  <span data-uc-fallback-pill="mint">
                    <CheckIcon size={12} strokeWidth={2.5} aria-hidden="true" />
                    {gt`Selected`}
                  </span>
                ) : recommendedChoice === null ? (
                  <span data-uc-fallback-pill="muted">{gt`Unavailable`}</span>
                ) : null}
              </div>

              {recommendedChoice && recommendedAccount ? (
                <>
                  <span data-uc-fallback-card-sub="">
                    {recommendedModelLine} ·{" "}
                    {effective.scope === "chat" && isRecommendedSelected
                      ? gt`this chat`
                      : gt`this run only`}
                  </span>
                  <div data-uc-fallback-card-facts="">
                    {recommendedAccount.isOriginal ? (
                      <span>{gt`Same account as the stopped run`}</span>
                    ) : recommendedPlan ? (
                      <span>{gt`Uses ${{ plan: recommendedPlan }}`}</span>
                    ) : (
                      <span>{gt`Uses ${{ account: recommendedAccount.entry.displayName }}`}</span>
                    )}
                    {recommendedUsed !== null ? (
                      <>
                        <div data-uc-fallback-track="" aria-hidden="true">
                          <i
                            data-uc-fallback-fill="peri"
                            style={{ width: `${recommendedUsed}%` }}
                          />
                        </div>
                        <span data-uc-fallback-card-fact="">
                          <strong>{recommendedUsed}%</strong>{" "}
                          {gt`used · ${{ left: 100 - recommendedUsed }}% left`}
                          {recommendedReset
                            ? ` · ${gt`resets ${{ reset: recommendedReset }}`}`
                            : null}
                        </span>
                      </>
                    ) : (
                      <span>{gt`Ready · usage not reported`}</span>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <span data-uc-fallback-card-sub="">
                    {!view.canResume
                      ? gt`This connection cannot resume stopped runs.`
                      : sourceLoading
                        ? gt`Checking available accounts…`
                        : accountsModel.retryBlockedReason === "unknown_driver"
                          ? gt`No matching provider driver is available.`
                          : accountsModel.retryBlockedReason === "not_resumable"
                            ? gt`This stopped run cannot be resumed here.`
                            : gt`No compatible account has room right now.`}
                  </span>
                  <div data-uc-fallback-card-facts="">
                    <span>{gt`Wait paused or refresh status below.`}</span>
                  </div>
                </>
              )}
            </div>
          </button>
        </section>

        {/* Option 2: stay paused */}
        <section data-uc-fallback-card="" data-selected={isWaitSelected}>
          <button
            type="button"
            data-uc-fallback-card-btn=""
            aria-pressed={isWaitSelected}
            disabled={pending}
            onClick={() => stageChoice("wait", null)}
          >
            <span data-uc-fallback-icon="">
              <WaitRing elapsed={stoppedWindow.elapsed} />
            </span>
            <div data-uc-fallback-card-body="">
              <div data-uc-fallback-card-top="">
                <strong>
                  {isRunLimited ? gt`Wait for ${{ agent: sourceAgent }}` : gt`Stay paused`}
                </strong>
                {isWaitSelected ? (
                  <span data-uc-fallback-pill="mint">
                    <CheckIcon size={12} strokeWidth={2.5} aria-hidden="true" />
                    {gt`Selected`}
                  </span>
                ) : null}
              </div>
              <span data-uc-fallback-card-sub="">
                {resetTimeLabel
                  ? resetCountdown
                    ? gt`Resets ${{ time: resetTimeLabel }} · ${{ countdown: resetCountdown }}`
                    : gt`Resets ${{ time: resetTimeLabel }}`
                  : gt`Reset time not reported`}
              </span>
              <div data-uc-fallback-card-facts="">
                <span data-uc-fallback-card-fact="">
                  <Clock3Icon size={13} aria-hidden="true" />
                  <span>
                    {isRunLimited && sourceConsoleAccount?.plan
                      ? gt`Stay paused until your ${{ plan: sourceConsoleAccount.plan }} allowance resets.`
                      : gt`Stay paused until you choose to resume.`}
                  </span>
                </span>
              </div>
            </div>
          </button>
        </section>

        {/* Option 3: change model or account */}
        <section data-uc-fallback-card="" data-selected={isChangeSelected}>
          <button
            type="button"
            data-uc-fallback-card-btn=""
            data-compact="true"
            aria-pressed={isChangeSelected}
            disabled={pending}
            onClick={openPicker}
          >
            <span data-uc-fallback-icon="">
              <span data-uc-fallback-glyph="" aria-hidden="true">
                <ShuffleIcon size={17} />
              </span>
            </span>
            <div data-uc-fallback-card-body="">
              <div data-uc-fallback-card-top="">
                <strong>{gt`Change model or account`}</strong>
                {isChangeSelected ? (
                  <span data-uc-fallback-pill="mint">
                    <CheckIcon size={12} strokeWidth={2.5} aria-hidden="true" />
                    {gt`Selected`}
                  </span>
                ) : null}
              </div>
              <span data-uc-fallback-card-sub="">
                {alternatives.all.length > 0
                  ? gt`Choose a different eligible pairing for this run`
                  : gt`Inspect all accounts and eligibility reasons`}
              </span>
            </div>
          </button>
          <div data-uc-fallback-chips="">
            {alternatives.chips.map((pairing) => {
              const selected =
                isChangeSelected &&
                activeChoice !== null &&
                pairingKey(activeChoice.entry.instanceId, activeChoice.selection.model) ===
                  pairing.key;
              const chipModel = resolveModelDisplayName(
                pairing.choice.entry,
                pairing.choice.selection,
              );
              return (
                <button
                  key={pairing.key}
                  type="button"
                  data-uc-fallback-chip=""
                  aria-pressed={selected}
                  disabled={pending}
                  onClick={() => stageChoice("change", pairing.choice)}
                >
                  <ProviderMark entry={pairing.choice.entry} size={14} />
                  <span data-uc-fallback-chip-text="">
                    {pairing.choice.entry.displayName} · {chipModel}
                  </span>
                </button>
              );
            })}
            {alternatives.hasMore ||
            (alternatives.chips.length === 0 && accountsModel.accounts.length > 0) ? (
              <button
                type="button"
                data-uc-fallback-chip=""
                data-kind="more"
                disabled={pending}
                onClick={openPicker}
              >
                {alternatives.hasMore
                  ? gt`All options (${{ count: alternatives.all.length + (recommendedChoice ? 1 : 0) }})`
                  : gt`View accounts`}
              </button>
            ) : alternatives.chips.length === 0 ? (
              <span data-uc-fallback-empty-chips="">
                {gt`No other eligible pairings on this environment.`}
              </span>
            ) : null}
          </div>
        </section>
      </div>

      <dialog
        ref={dialogRef}
        data-uc-fallback-dialog=""
        aria-labelledby={`${scopeId}-picker-title`}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <div data-uc-fallback-dialog-head="">
          <div>
            <h2 id={`${scopeId}-picker-title`}>{gt`Change model or account`}</h2>
            <p>
              {gt`Pick an eligible pairing for this stopped run. Nothing resumes until you confirm.`}
            </p>
          </div>
          <button
            type="button"
            data-uc-fallback-dialog-close=""
            aria-label={gt`Close pairing picker`}
            onClick={closePicker}
          >
            <XIcon size={16} aria-hidden="true" />
          </button>
        </div>

        <div data-uc-fallback-dialog-body="">
          <div data-uc-fallback-dialog-col="">
            <div data-uc-fallback-dialog-label="">
              {gt`Accounts (${{ count: accountsModel.accounts.length }})`}
            </div>
            {accountsModel.accounts.map((account) => {
              const resetText = account.resetAt
                ? formatUpcomingTimestamp(account.resetAt, timestampFormat, view.now)
                : null;
              const info = accountReasonText(gt, account, resetText);
              const isSelected = pickerAccount?.entry.instanceId === account.entry.instanceId;
              return (
                <button
                  key={account.entry.instanceId}
                  type="button"
                  data-uc-fallback-dialog-item=""
                  data-selected={isSelected}
                  aria-disabled={!account.selectable}
                  onClick={() => setPickerAccountId(account.entry.instanceId)}
                >
                  <div data-uc-fallback-dialog-item-copy="">
                    <strong>
                      <ProviderMark entry={account.entry} size={14} />
                      <span>{account.entry.displayName}</span>
                    </strong>
                    <span data-tone={info.tone}>
                      {account.planLabel ? `${account.planLabel} · ${info.text}` : info.text}
                    </span>
                  </div>
                  {account.selectable ? (
                    <span data-uc-fallback-pill="mint">{gt`Eligible`}</span>
                  ) : (
                    <span data-uc-fallback-pill="muted">{gt`Blocked`}</span>
                  )}
                </button>
              );
            })}
          </div>

          <div data-uc-fallback-dialog-col="">
            <div data-uc-fallback-dialog-label="">
              {pickerAccount
                ? gt`Models on ${{ account: pickerAccount.entry.displayName }}`
                : gt`Models`}
            </div>
            {!pickerAccount || pickerAccount.models.length === 0 ? (
              <p data-uc-style="note">{gt`No models reported for this account.`}</p>
            ) : (
              pickerAccount.models.map((option) => {
                const desc = modelReasonText(gt, option, timestampFormat, view.now);
                const selected =
                  activeChoice !== null &&
                  activeChoice.entry.instanceId === pickerAccount.entry.instanceId &&
                  activeChoice.selection.model === option.model.slug &&
                  option.available;
                return (
                  <button
                    key={option.model.slug}
                    type="button"
                    data-uc-fallback-dialog-item=""
                    data-selected={selected}
                    aria-disabled={!option.available || pending}
                    onClick={() => {
                      if (!option.available || pending) return;
                      const next = buildFallbackChoice({
                        item,
                        entries: view.entries,
                        projection: view.projection,
                        entry: pickerAccount.entry,
                        modelSlug: option.model.slug,
                        currentChoice: activeChoice,
                        canResume: view.canResume,
                        nowMs: view.now,
                      });
                      if (!next) return;
                      stageChoice("change", next);
                      closePicker();
                    }}
                  >
                    <div data-uc-fallback-dialog-item-copy="">
                      <strong>
                        {resolveModelDisplayName(pickerAccount.entry, { model: option.model.slug })}
                      </strong>
                      {desc.text ? <span data-tone={desc.tone}>{desc.text}</span> : null}
                    </div>
                    {selected ? <CheckIcon size={14} aria-hidden="true" /> : null}
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div data-uc-fallback-dialog-foot="">
          <span data-uc-style="note">
            {accountsModel.otherDriverCount > 0
              ? gt`Only matching provider accounts can continue this stopped run.`
              : gt`Nothing starts until you click Resume.`}
          </span>
          <button type="button" data-uc-style="secondary" onClick={closePicker}>
            {gt`Done`}
          </button>
        </div>
      </dialog>
    </div>
  );

  const detail = (
    <div data-uc-fallback-detail="">
      {(effective.mode === "resume" || effective.mode === "change") && activeChoice ? (
        <>
          <div data-uc-fallback-scope="" role="radiogroup" aria-label={gt`Apply this choice to`}>
            <label
              data-uc-fallback-radio=""
              data-checked={effective.scope === "run"}
              data-disabled={pending || !view.canScopeRun}
            >
              <input
                type="radio"
                name={`${scopeId}-scope`}
                checked={effective.scope === "run"}
                disabled={pending || !view.canScopeRun}
                onChange={() => stageChoice(effective.mode, activeChoice, "run")}
              />
              <span data-uc-fallback-radio-dot="" aria-hidden="true" />
              <span data-uc-fallback-radio-copy="">
                <strong>{gt`This run only`}</strong>
                <span>
                  {view.canScopeRun
                    ? gt`Keep ${{ agent: sourceAgent }} as default`
                    : gt`Requires an environment update`}
                </span>
              </span>
            </label>
            <label
              data-uc-fallback-radio=""
              data-checked={effective.scope === "chat"}
              data-disabled={pending || !view.canSelect}
            >
              <input
                type="radio"
                name={`${scopeId}-scope`}
                checked={effective.scope === "chat"}
                disabled={pending || !view.canSelect}
                onChange={() => {
                  if (view.canSelect) stageChoice(effective.mode, activeChoice, "chat");
                }}
              />
              <span data-uc-fallback-radio-dot="" aria-hidden="true" />
              <span data-uc-fallback-radio-copy="">
                <strong>{gt`This chat`}</strong>
                <span>
                  {view.canSelect ? gt`Until you change it` : gt`Connection cannot change default`}
                </span>
              </span>
            </label>
          </div>
          <dl data-uc-fallback-rows="">
            <div data-uc-fallback-row="">
              <dt>{gt`Account`}</dt>
              <dd>
                <span data-uc-fallback-inline-acct="">
                  <ProviderMark entry={activeChoice.entry} size={13} />
                  <strong>{activeChoice.entry.displayName}</strong>
                  <span>· {activeModelLine}</span>
                </span>
              </dd>
            </div>
            <div data-uc-fallback-row="">
              <dt>{gt`Allowance`}</dt>
              <dd>{allowanceSummary}</dd>
            </div>
            <div data-uc-fallback-row="">
              <dt>{gt`Or`}</dt>
              <dd>
                <button
                  type="button"
                  data-uc-style="link"
                  data-uc-fallback-inline-link=""
                  disabled={pending}
                  onClick={() => stageChoice("wait", null)}
                >
                  {resetTimeLabel
                    ? gt`Wait for ${{ agent: sourceAgent }} · ${{ time: resetTimeLabel }}`
                    : gt`Stay paused`}
                </button>
                <button
                  type="button"
                  data-uc-style="link"
                  data-uc-fallback-inline-link=""
                  disabled={pending}
                  onClick={openPicker}
                >
                  {gt`Change model or account`}
                </button>
              </dd>
            </div>
          </dl>
        </>
      ) : (
        <dl data-uc-fallback-rows="">
          <div data-uc-fallback-row="">
            <dt>{gt`Status`}</dt>
            <dd>{gt`Paused · no automatic switch or retry`}</dd>
          </div>
          <div data-uc-fallback-row="">
            <dt>{gt`Reset`}</dt>
            <dd>
              {resetTimeLabel
                ? resetCountdown
                  ? `${resetTimeLabel} · ${resetCountdown}`
                  : resetTimeLabel
                : gt`Not reported`}
            </dd>
          </div>
          <div data-uc-fallback-row="">
            <dt>{gt`Or`}</dt>
            <dd>
              <button
                type="button"
                data-uc-style="link"
                data-uc-fallback-inline-link=""
                disabled={pending || view.refreshing}
                onClick={view.onRefresh}
              >
                {view.refreshing ? gt`Refreshing…` : gt`Refresh status`}
              </button>
              {accountsModel.accounts.length > 0 ? (
                <button
                  type="button"
                  data-uc-style="link"
                  data-uc-fallback-inline-link=""
                  disabled={pending}
                  onClick={openPicker}
                >
                  {gt`Inspect accounts`}
                </button>
              ) : null}
            </dd>
          </div>
        </dl>
      )}
    </div>
  );

  const actions = (
    <div data-uc-fallback-actions="">
      {effective.stale ? (
        <div role="status" data-uc-fallback-alert="" data-tone="status">
          <CircleAlertIcon size={14} aria-hidden="true" />
          <span>{gt`This run changed. Review the latest run before resuming.`}</span>
        </div>
      ) : effective.choiceIneligible ? (
        <div role="status" data-uc-fallback-alert="" data-tone="status">
          <CircleAlertIcon size={14} aria-hidden="true" />
          <span>{gt`That account or model is no longer eligible. Choose another option.`}</span>
        </div>
      ) : visibleError ? (
        <div role="alert" data-uc-fallback-alert="">
          <CircleAlertIcon size={14} aria-hidden="true" />
          <span>{visibleError}</span>
        </div>
      ) : null}

      {effective.stale ? (
        <>
          <p data-uc-fallback-question="">{gt`Review the latest run?`}</p>
          <button
            type="button"
            data-uc-style="primary"
            data-uc-fallback-primary=""
            disabled={pending}
            onClick={resetToLatestRun}
          >
            {gt`Review latest run`}
          </button>
          <button
            type="button"
            data-uc-style="secondary"
            data-uc-fallback-secondary=""
            disabled={pending}
            onClick={view.onClose}
          >
            <XIcon size={14} aria-hidden="true" />
            {gt`Not now`}
          </button>
        </>
      ) : effective.mode === "wait" || !activeChoice ? (
        <>
          <p data-uc-fallback-question="">{gt`Keep this run paused?`}</p>
          <button
            type="button"
            data-uc-style="primary"
            data-uc-fallback-primary=""
            disabled={pending}
            onClick={view.onClose}
          >
            {gt`Stay paused`}
          </button>
          <button
            type="button"
            data-uc-style="secondary"
            data-uc-fallback-secondary=""
            disabled={pending || view.refreshing}
            onClick={view.onRefresh}
          >
            <RefreshCwIcon size={14} aria-hidden="true" />
            {view.refreshing ? gt`Refreshing…` : gt`Refresh status`}
          </button>
        </>
      ) : (
        <>
          <p data-uc-fallback-question="">{confirmQuestion}</p>
          <button
            type="button"
            data-uc-style="primary"
            data-uc-fallback-primary=""
            aria-busy={pending}
            disabled={pending || !canConfirmChoice}
            onClick={() => void handleResume()}
          >
            <span>
              {pending
                ? gt`Resuming…`
                : gt`Resume on ${{ account: activeChoice.entry.displayName }}`}
            </span>
            {!pending ? <ProviderMark entry={activeChoice.entry} size={15} /> : null}
          </button>
          <button
            type="button"
            data-uc-style="secondary"
            data-uc-fallback-secondary=""
            disabled={pending}
            onClick={view.onClose}
          >
            <XIcon size={14} aria-hidden="true" />
            {gt`Not now`}
          </button>
        </>
      )}

      <p data-uc-style="note" data-uc-fallback-foot-note="">
        <ShieldCheckIcon size={13} aria-hidden="true" />
        {gt`You choose when to switch. Your draft stays here.`}
      </p>
    </div>
  );

  return (
    <UsageStage
      title={title}
      subtitle={subtitle}
      tools={tools}
      main={main}
      detailTitle={detailTitle}
      detailEnd={detailEnd}
      detail={detail}
      actionTitle={effective.mode === "wait" && !effective.stale ? gt`Paused` : gt`Confirm`}
      actions={actions}
    />
  );
}
