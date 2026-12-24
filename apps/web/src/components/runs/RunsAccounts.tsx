import { useGT } from "gt-react";
import {
  ArrowRightIcon,
  BanIcon,
  BookmarkIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  GaugeIcon,
  HourglassIcon,
} from "lucide-react";
import { type KeyboardEvent, useId, useRef } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderMark } from "./RunArt";
import {
  buildRetryChoice,
  resolveAccountOptions,
  retryChoiceAvailable,
  type RetryAccountOption,
  type RetryModelOption,
} from "./runsAccounts.logic";
import type { RunsView } from "./types";
import "./RunsAccounts.css";

type FobTone = "selected" | "available" | "limited" | "disabled";

function KeyFob({ letter, tone }: { readonly letter: string; readonly tone: FobTone }) {
  const fill =
    tone === "limited"
      ? "var(--ra-fob-limited)"
      : tone === "disabled"
        ? "var(--ra-fob-disabled)"
        : "var(--ra-fob-avail)";
  const stroke =
    tone === "limited"
      ? "var(--ra-fob-limited-ink)"
      : tone === "disabled"
        ? "var(--ra-muted)"
        : "var(--ra-fob-avail-ink)";
  const dim = tone === "limited" || tone === "disabled";

  return (
    <svg
      data-runs-accounts-fob=""
      data-dim={dim ? "" : undefined}
      width="40"
      height="58"
      viewBox="0 0 40 58"
      aria-hidden="true"
    >
      <circle cx="20" cy="8" r="5.5" fill="none" stroke="var(--ra-fob-ring)" strokeWidth="1.8" />
      <path d="M20 13.5v4" stroke="var(--ra-fob-ring)" strokeWidth="1.8" />
      <path d="M8 18h24a4 4 0 0 1 4 4v20l-16 13L4 42V22a4 4 0 0 1 4-4Z" fill={fill} />
      <path
        d="M8 18h24a4 4 0 0 1 4 4v20l-16 13L4 42V22a4 4 0 0 1 4-4Z"
        fill="none"
        stroke={stroke}
        strokeOpacity="0.25"
      />
      <circle cx="20" cy="24" r="2" fill="var(--ra-fob-ink)" opacity="0.85" />
      <path
        d="M9 44l11 9 11-9"
        fill="none"
        stroke="var(--ra-fob-ink)"
        strokeOpacity="0.45"
        strokeWidth="1"
      />
      <text
        x="20"
        y="41"
        textAnchor="middle"
        fontFamily="var(--ra-serif)"
        fontSize="14"
        fontWeight="600"
        fill="var(--ra-fob-ink)"
      >
        {letter}
      </text>
    </svg>
  );
}

function formatIsoTime(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const formatted = formatUpcomingTimestamp(iso, "locale", nowMs);
  return formatted || null;
}

function isHistoricalAttempt(view: RunsView): boolean {
  const viewed = view.attempt;
  const latest = view.item.current;
  if (!viewed || !latest) return false;
  if (viewed.row.result?.runId && latest.row.result?.runId) {
    return viewed.row.result.runId !== latest.row.result.runId;
  }
  return viewed.row.run.messageId !== latest.row.run.messageId;
}

function moveRovingFocus(
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
  count: number,
  refs: readonly (HTMLButtonElement | null)[],
): boolean {
  if (count === 0) return false;
  let targetIndex = -1;
  switch (event.key) {
    case "ArrowDown":
    case "ArrowRight":
      targetIndex = (index + 1) % count;
      break;
    case "ArrowUp":
    case "ArrowLeft":
      targetIndex = (index - 1 + count) % count;
      break;
    case "Home":
      targetIndex = 0;
      break;
    case "End":
      targetIndex = count - 1;
      break;
    default:
      return false;
  }
  event.preventDefault();
  refs[targetIndex]?.focus();
  return true;
}

export function RunsAccounts({ view }: { view: RunsView }) {
  const gt = useGT();
  const baseId = useId();
  const accountLabelId = `${baseId}-accounts-label`;
  const modelLabelId = `${baseId}-models-label`;
  const accountRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const modelRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const nowMs = Date.parse(useNowMinute());
  const { item, group, choice } = view;
  const historical = isHistoricalAttempt(view);
  const accountsModel = resolveAccountOptions(item, view.entries, nowMs);
  const isStagedChoiceValid =
    choice !== null &&
    view.canRetry &&
    !historical &&
    retryChoiceAvailable(item, view.entries, choice, nowMs);
  const selectedAccount = choice
    ? (accountsModel.accounts.find(
        (account) => account.entry.instanceId === choice.entry.instanceId,
      ) ?? null)
    : null;
  const activeModels = selectedAccount?.models ?? [];

  const canConfirm = isStagedChoiceValid && !view.busy;
  const checkpointLabel = formatIsoTime(item.current?.checkpointAt ?? null, nowMs);
  const contextParts = [
    item.current?.lastFile ? gt`Saved after ${{ file: item.current.lastFile }}` : null,
    item.shell.branch ? gt`on ${{ branch: item.shell.branch }}` : null,
    checkpointLabel,
  ].filter((part): part is string => part !== null);
  const contextSubline =
    contextParts.length > 0
      ? contextParts.join(" · ")
      : (item.current?.reason ?? gt`Ready to choose an account for the next attempt.`);

  const isRunLimited = item.limited || item.current?.limited === true;
  const originalAccount = accountsModel.originalEntry ?? item.entry ?? item.current?.row.entry;

  const focusedAccountIndex = (() => {
    if (accountsModel.accounts.length === 0) return -1;
    const selectedIdx = choice
      ? accountsModel.accounts.findIndex(
          (account) => account.entry.instanceId === choice.entry.instanceId,
        )
      : -1;
    if (selectedIdx >= 0) return selectedIdx;
    const firstSelectable = accountsModel.accounts.findIndex((account) => account.selectable);
    return firstSelectable >= 0 ? firstSelectable : 0;
  })();

  const focusedModelIndex = (() => {
    if (activeModels.length === 0) return -1;
    const selectedIdx = choice
      ? activeModels.findIndex((model) => model.model.slug === choice.selection.model)
      : -1;
    if (selectedIdx >= 0) return selectedIdx;
    const firstAvailable = activeModels.findIndex((model) => model.available);
    return firstAvailable >= 0 ? firstAvailable : 0;
  })();

  const stageAccount = (account: RetryAccountOption) => {
    if (!account.selectable || view.busy || historical) return;
    const next = buildRetryChoice(item, view.entries, account.entry, undefined, choice);
    if (next) view.onChoice(next);
  };

  const stageModel = (account: RetryAccountOption, modelOption: RetryModelOption) => {
    if (!modelOption.available || view.busy || historical) return;
    const next = buildRetryChoice(
      item,
      view.entries,
      account.entry,
      modelOption.model.slug,
      choice,
    );
    if (next) view.onChoice(next);
  };

  const handleContainerKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || view.busy) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable]")) return;
    event.preventDefault();
    view.onFollow(item);
  };

  const accountSubtitle = (account: RetryAccountOption): string | null => {
    const parts: string[] = [];
    if (account.planLabel) parts.push(account.planLabel);
    if (account.isOriginal) parts.push(gt`Used by the first attempt`);
    else if (!account.planLabel && account.email) parts.push(account.email);
    return parts.length > 0 ? parts.join(" · ") : null;
  };

  const contextTitle = historical
    ? gt`Open the latest attempt to retry`
    : accountsModel.retryBlockedReason === "not_resumable" && item.current === null
      ? gt`Loading latest attempt…`
      : accountsModel.retryBlockedReason === "not_resumable"
        ? gt`${{ agent: item.agent }}’s attempt can’t be resumed`
        : accountsModel.retryBlockedReason === "unknown_driver"
          ? gt`${{ agent: item.agent }}’s provider isn’t available`
          : gt`${{ agent: item.agent }}’s attempt is paused`;

  const renderAccountStatus = (account: RetryAccountOption, statusId: string) => {
    const resetLabel = formatIsoTime(account.resetAt, nowMs);
    if (account.reasonCode === "limited") {
      return (
        <>
          {account.usedPercent !== null ? (
            <span data-runs-accounts-meter="" aria-hidden="true">
              <i style={{ width: `${account.usedPercent}%` }} />
            </span>
          ) : null}
          <span id={statusId} data-runs-accounts-meta="" data-tone="amber">
            {resetLabel
              ? gt`Plan limit reached · resets ${{ reset: resetLabel }}`
              : gt`Plan limit reached · reset time unknown`}
          </span>
        </>
      );
    }
    if (account.reasonCode === "spend_cap") {
      return (
        <span id={statusId} data-runs-accounts-meta="" data-tone="amber">
          {gt`Monthly spend cap is $0`}
        </span>
      );
    }
    if (account.reasonCode === "disabled") {
      return (
        <span id={statusId} data-runs-accounts-meta="">
          {gt`Disabled for this project or environment`}
        </span>
      );
    }
    if (account.reasonCode === "not_installed") {
      return (
        <span id={statusId} data-runs-accounts-meta="">
          {gt`Provider CLI is not installed`}
        </span>
      );
    }
    if (account.reasonCode === "unauthenticated") {
      return (
        <span id={statusId} data-runs-accounts-meta="">
          {gt`Sign in required before retrying`}
        </span>
      );
    }
    if (account.reasonCode === "unavailable") {
      return (
        <span id={statusId} data-runs-accounts-meta="">
          {account.entry.snapshot.unavailableReason ?? gt`Unavailable right now`}
        </span>
      );
    }
    if (account.reasonCode === "unhealthy") {
      return (
        <span id={statusId} data-runs-accounts-meta="">
          {account.entry.snapshot.message ?? gt`Provider health check failed`}
        </span>
      );
    }
    if (account.reasonCode === "no_models") {
      return (
        <span id={statusId} data-runs-accounts-meta="">
          {gt`No models reported by this account`}
        </span>
      );
    }
    if (account.reasonCode === "not_resumable") {
      return (
        <span id={statusId} data-runs-accounts-meta="">
          {gt`Latest attempt is not resumable yet`}
        </span>
      );
    }
    if (account.hasKnownRoom) {
      return (
        <span id={statusId} data-runs-accounts-meta="" data-tone="ok">
          <CheckIcon size={12} strokeWidth={2.4} aria-hidden="true" />
          {account.remainingPercent !== null
            ? gt`Has room for this run · ${{ percent: account.remainingPercent }}% left`
            : gt`Has room for this run`}
        </span>
      );
    }
    return (
      <span id={statusId} data-runs-accounts-meta="">
        {gt`Ready · usage limits not reported`}
      </span>
    );
  };

  const renderAccountPill = (account: RetryAccountOption) => {
    const resetLabel = formatIsoTime(account.resetAt, nowMs);
    if (account.status === "available") {
      return (
        <span data-runs-accounts-pill="ok">
          <CircleCheckIcon size={12} aria-hidden="true" />
          {gt`Available`}
        </span>
      );
    }
    if (account.reasonCode === "spend_cap") {
      return (
        <span data-runs-accounts-pill="amber">
          <BanIcon size={12} aria-hidden="true" />
          {gt`Spend cap`}
        </span>
      );
    }
    if (account.status === "limited") {
      return (
        <span data-runs-accounts-pill="amber">
          <HourglassIcon size={12} aria-hidden="true" />
          {resetLabel ? gt`Until ${{ reset: resetLabel }}` : gt`Plan limit`}
        </span>
      );
    }
    if (account.status === "disabled") {
      return <span data-runs-accounts-pill="muted">{gt`Disabled`}</span>;
    }
    return <span data-runs-accounts-pill="muted">{gt`Unavailable`}</span>;
  };

  const renderModelDescription = (modelOption: RetryModelOption): string | null => {
    if (!modelOption.available && modelOption.reasonCode === "limited") {
      const resetLabel = formatIsoTime(modelOption.resetAt, nowMs);
      return resetLabel ? gt`Limit reached · resets ${{ reset: resetLabel }}` : gt`Limit reached`;
    }
    if (!modelOption.available && modelOption.reasonCode === "spend_cap") {
      return gt`Monthly spend cap is $0`;
    }
    if (!modelOption.available && modelOption.reasonCode === "subprovider_unavailable") {
      return modelOption.subProviderError ?? gt`Backend unavailable`;
    }
    if (modelOption.isOriginalModel) return gt`Same as the first attempt`;
    if (modelOption.model.isDefault) return gt`Account default`;
    if (modelOption.model.isCustom) return gt`Custom model`;
    if (modelOption.model.subProvider) return modelOption.model.subProvider;
    return null;
  };

  const countsTarget =
    selectedAccount && isStagedChoiceValid
      ? selectedAccount.planLabel
        ? `${selectedAccount.entry.displayName} · ${selectedAccount.planLabel}`
        : selectedAccount.entry.displayName
      : gt`No account selected yet`;

  return (
    <section
      data-runs-accounts=""
      aria-label={gt`Choose retry account and model`}
      onKeyDown={handleContainerKeyDown}
    >
      <div data-runs-accounts-body="">
        <div data-runs-accounts-ctx="">
          <span data-runs-accounts-av="" data-limited={isRunLimited ? "" : undefined}>
            <ProviderMark entry={originalAccount} size={17} />
          </span>
          <div data-runs-accounts-ctx-copy="">
            <strong>{contextTitle}</strong>
            <span>{contextSubline}</span>
          </div>
          {isRunLimited ? (
            <span data-runs-accounts-pill="amber">
              <HourglassIcon size={12} aria-hidden="true" />
              {gt`Plan limit`}
            </span>
          ) : item.status === "needs" ? (
            <span data-runs-accounts-pill="amber">{gt`Needs you`}</span>
          ) : item.status === "stopped" ? (
            <span data-runs-accounts-pill="muted">{gt`Stopped`}</span>
          ) : null}
        </div>

        <h2 data-runs-accounts-title="">{gt`Which account runs the retry?`}</h2>
        <p data-runs-accounts-subtitle="">
          {gt`This choice affects only ${{ agent: item.agent }}’s next attempt in ${{ project: group.project }}. Other runs and projects keep their current accounts.`}
        </p>

        <div id={accountLabelId} data-runs-accounts-label="">
          {gt`Account`}
        </div>

        {accountsModel.accounts.length === 0 ? (
          <div data-runs-accounts-hint="">
            {accountsModel.retryBlockedReason === "unknown_driver"
              ? gt`No matching provider driver was found for this run.`
              : gt`No accounts for this provider are connected on this environment.`}
          </div>
        ) : (
          <div role="radiogroup" aria-labelledby={accountLabelId} data-runs-accounts-list="">
            {accountsModel.accounts.map((account, index) => {
              const isSelected =
                choice !== null &&
                choice.entry.instanceId === account.entry.instanceId &&
                account.selectable;
              const disabled = !account.selectable || historical || !view.canRetry;
              const statusId = `${baseId}-acct-status-${index}`;
              const subtitle = accountSubtitle(account);
              const fobTone: FobTone = isSelected
                ? "selected"
                : account.status === "available"
                  ? "available"
                  : account.status === "limited"
                    ? "limited"
                    : "disabled";

              return (
                <button
                  key={account.entry.instanceId}
                  ref={(node) => {
                    accountRefs.current[index] = node;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  aria-disabled={disabled}
                  aria-describedby={statusId}
                  tabIndex={index === focusedAccountIndex ? 0 : -1}
                  data-runs-accounts-card=""
                  data-state={account.status}
                  data-selected={isSelected ? "" : undefined}
                  onClick={() => {
                    if (!disabled) stageAccount(account);
                  }}
                  onKeyDown={(event) => {
                    moveRovingFocus(
                      event,
                      index,
                      accountsModel.accounts.length,
                      accountRefs.current,
                    );
                  }}
                >
                  <span data-runs-accounts-rad="" aria-hidden="true">
                    {isSelected ? <i /> : null}
                  </span>
                  <KeyFob letter={account.keyTagLetter} tone={fobTone} />
                  <div data-runs-accounts-info="">
                    <strong data-runs-accounts-name="">
                      <ProviderMark entry={account.entry} size={14} />
                      <span>{account.entry.displayName}</span>
                    </strong>
                    {subtitle ? <span data-runs-accounts-sub="">{subtitle}</span> : null}
                    {renderAccountStatus(account, statusId)}
                  </div>
                  {renderAccountPill(account)}
                </button>
              );
            })}
          </div>
        )}

        <div id={modelLabelId} data-runs-accounts-label="">
          {selectedAccount
            ? gt`Model on ${{ account: selectedAccount.entry.displayName }}`
            : gt`Model`}
        </div>

        {!selectedAccount ? (
          <div data-runs-accounts-hint="">
            {gt`Select an available account above to choose a model for this retry.`}
          </div>
        ) : activeModels.length === 0 ? (
          <div data-runs-accounts-hint="">
            {gt`No models reported by ${{ account: selectedAccount.entry.displayName }}.`}
          </div>
        ) : (
          <div role="radiogroup" aria-labelledby={modelLabelId} data-runs-accounts-models="">
            {activeModels.map((modelOption, index) => {
              const isModelSelected =
                choice !== null &&
                choice.entry.instanceId === selectedAccount.entry.instanceId &&
                choice.selection.model === modelOption.model.slug &&
                modelOption.available;
              const disabled = !modelOption.available || historical || !view.canRetry;
              const desc = renderModelDescription(modelOption);
              const descId = desc ? `${baseId}-model-desc-${index}` : undefined;

              return (
                <button
                  key={modelOption.model.slug}
                  ref={(node) => {
                    modelRefs.current[index] = node;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={isModelSelected}
                  aria-disabled={disabled}
                  aria-describedby={descId}
                  tabIndex={index === focusedModelIndex ? 0 : -1}
                  data-runs-accounts-model=""
                  data-selected={isModelSelected ? "" : undefined}
                  onClick={() => {
                    if (!disabled) stageModel(selectedAccount, modelOption);
                  }}
                  onKeyDown={(event) => {
                    moveRovingFocus(event, index, activeModels.length, modelRefs.current);
                  }}
                >
                  <strong>{modelOption.model.name}</strong>
                  {desc ? <small id={descId}>{desc}</small> : null}
                  {isModelSelected ? (
                    <CheckIcon size={13} strokeWidth={2.4} aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>
        )}

        {choice !== null && !isStagedChoiceValid ? (
          <div role="status" data-runs-accounts-stale="">
            <CircleAlertIcon size={14} aria-hidden="true" />
            <span>
              {historical
                ? gt`Switch back to the latest attempt before staging a retry.`
                : gt`The selected account or model is no longer eligible for this retry. Choose another option.`}
            </span>
          </div>
        ) : null}

        <div data-runs-accounts-counts="">
          <div data-runs-accounts-cnt="">
            <GaugeIcon size={16} aria-hidden="true" />
            <div>
              <small>{gt`This retry counts toward`}</small>
              <strong>{countsTarget}</strong>
            </div>
          </div>
          <div data-runs-accounts-rules="">
            <span>
              <BanIcon size={13} aria-hidden="true" />
              {gt`Nothing switches automatically. Your default account stays unchanged.`}
            </span>
            <span>
              <BookmarkIcon size={13} aria-hidden="true" />
              {gt`Saved work and the first attempt stay as they are until you resume.`}
            </span>
          </div>
        </div>
      </div>

      <footer data-runs-accounts-foot="">
        <button
          type="button"
          data-runs-accounts-btn="primary"
          disabled={!canConfirm}
          onClick={() => {
            if (canConfirm && choice !== null && retryChoiceAvailable(item, view.entries, choice)) {
              view.onConfirm();
            }
          }}
        >
          {gt`Continue to recovery`}
          <ArrowRightIcon size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          data-runs-accounts-btn="ghost"
          disabled={view.busy}
          onClick={() => view.onFollow(item)}
        >
          {gt`Cancel`}
        </button>
        <span data-runs-accounts-grow="" />
        {view.error ? (
          <span role="alert" data-runs-accounts-error="">
            {view.error}
          </span>
        ) : (
          <span data-runs-accounts-ft="">{gt`Nothing starts yet`}</span>
        )}
      </footer>
    </section>
  );
}
