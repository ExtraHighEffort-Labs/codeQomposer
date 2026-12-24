import {
  formatRelativeTimeSentence,
  type RelativeTimeSentence,
} from "@t3tools/client-runtime/relative-time";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { msg, part, plural, select, useGT, useLocale, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  PinIcon,
  ReceiptIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  UserPlusIcon,
} from "lucide-react";
import { useState } from "react";
import { usePrimarySettings } from "../../hooks/useSettings";
import {
  formatDayAwareTimestamp,
  formatShortTimestamp,
  formatUpcomingTimestamp,
} from "../../timestampFormat";
import { ProviderMark } from "../runs/RunArt";
import { AccountStamp } from "./AccountStamp";
import { useUsageConsole, type ConsoleAccount, type ConsoleView } from "./consoleView";
import {
  accountCardWindows,
  accountNote,
  countAccountBilling,
  deriveAccountComparison,
  deriveAccountHistory,
  deriveMeteredReceipt,
  filterAccountsByBilling,
  isAccountAvailable,
  resolveAccountFilter,
  safeDisplayText,
  type AccountBillingFilter,
  type AccountNote,
  type HistoryEvent,
} from "./UsageAccounts.logic";
import { readUsagePagePreferences, updateUsagePagePreferences } from "./usagePagePreferences";
import { UsageStage } from "./UsageStage";
import { UsageWindowMeters } from "./UsageWindowMeters";
import "./UsageAccounts.css";

function formatUsdParts(value: number, locale: string): { prefix: string | null; amount: string } {
  const formatted = formatUsd(value, locale);
  if (formatted.startsWith("$")) {
    return { prefix: "$", amount: formatted.slice(1) };
  }
  return { prefix: null, amount: formatted };
}

function formatAccountPlan(account: ConsoleAccount, gt: ReturnType<typeof useGT>): string | null {
  const safePlan = safeDisplayText(account.plan);
  if (safePlan) return safePlan;
  if (account.billing === "metered") return gt`Metered API`;
  if (account.billing === "subscription") return gt`Subscription`;
  return null;
}

const checkedAgo: RelativeTimeSentence = ({ unit, count }) =>
  msg`Checked ${select(
    { unit },
    {
      now: "just now",
      minutes: part`${{ count }}m ago`,
      hours: part`${{ count }}h ago`,
      other: part`${{ count }}d ago`,
    },
  )}`;

function AccountReceipt({
  account,
  view,
}: {
  readonly account: ConsoleAccount;
  readonly view: ConsoleView;
}) {
  const gt = useGT();
  const locale = useLocale();
  const usdParts = account.costUsd === null ? null : formatUsdParts(account.costUsd, locale);
  const receipt = deriveMeteredReceipt(account, view.accounts, view.summary);
  return (
    <div data-uc-ac-receipt="">
      {usdParts ? (
        <>
          <span data-uc-ac-big="">
            {usdParts.prefix ? <small>{usdParts.prefix}</small> : null}
            {usdParts.amount}
          </span>
          <span data-uc-ac-cap="">{gt`reported today`}</span>
        </>
      ) : null}
      {receipt.kind === "models" ? (
        <div data-uc-ac-lines="">
          {receipt.lines.map((line) => (
            <div
              key={line.model}
              data-uc-ac-line=""
              data-muted={line.costUsd === null ? "" : undefined}
            >
              <span data-uc-ac-line-label="">
                <ReceiptIcon size={13} aria-hidden="true" />
                {line.model}
              </span>
              <i aria-hidden="true" />
              {line.costUsd !== null ? (
                <b>
                  {formatUsd(line.costUsd, locale)}
                  {line.partial ? "+" : ""}
                </b>
              ) : (
                <em>{gt`unpriced`}</em>
              )}
            </div>
          ))}
          {receipt.remainingModels > 0 ? (
            <div data-uc-ac-line="" data-muted="">
              <span data-uc-ac-line-label="">
                {gt`${plural(
                  { count: receipt.remainingModels },
                  {
                    one: part`${{ count: receipt.remainingModels }} more model`,
                    other: part`${{ count: receipt.remainingModels }} more models`,
                  },
                )}`}
              </span>
              <i aria-hidden="true" />
              <em>{gt`today`}</em>
            </div>
          ) : null}
        </div>
      ) : receipt.kind === "sharedDriver" ? (
        <div data-uc-ac-lines="">
          <div data-uc-ac-line="" data-muted="">
            <span data-uc-ac-line-label="">
              <ReceiptIcon size={13} aria-hidden="true" />
              {gt`Shared across ${{ count: receipt.accountCount }} accounts`}
            </span>
            <i aria-hidden="true" />
            {receipt.totalCostUsd !== null ? (
              <b>{formatUsd(receipt.totalCostUsd, locale)}</b>
            ) : (
              <em>{gt`unpriced`}</em>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AccountState({
  account,
  note,
  view,
}: {
  readonly account: ConsoleAccount;
  readonly note: AccountNote | null;
  readonly view: ConsoleView;
}) {
  const gt = useGT();
  const m = useMessages();
  if (note === null && !account.stale) return null;
  const { displayName, instanceId } = account.entry;
  const notes: Record<AccountNote, string> = {
    off: gt`Turned off in Settings`,
    notInstalled: gt`Not installed`,
    signIn: gt`Sign in needed`,
    unavailable: gt`Unavailable right now`,
    accessOff: gt`Usage access is off`,
    readFailed: gt`Could not read usage`,
    spendCap: gt`$0 spend cap`,
    notReported:
      account.billing === "metered" ? gt`No cost reported today` : gt`Usage not reported`,
  };
  const canReread = note === null || note === "readFailed";
  const checking = canReread && view.refreshing;
  const tone = note === "signIn" ? "problem" : canReread && !checking ? "warn" : undefined;
  return (
    <p data-uc-ac-state="" data-tone={tone}>
      {tone ? <CircleAlertIcon size={13} aria-hidden="true" /> : null}
      <span>
        {checking
          ? gt`Checking usage…`
          : note === null
            ? formatRelativeTimeSentence(account.checkedAt ?? "", checkedAgo, m, view.now) ||
              gt`Out of date`
            : notes[note]}
      </span>
      {canReread ? (
        <button
          type="button"
          data-uc-style="link"
          disabled={view.refreshing}
          onClick={view.onRefreshLimits}
        >
          {gt`Refresh`}
        </button>
      ) : note === "signIn" ? (
        <button
          type="button"
          data-uc-style="link"
          aria-label={gt`Sign in to ${{ name: displayName }}`}
          onClick={() => view.onSettings("providers", instanceId)}
        >
          {gt`Sign in`}
        </button>
      ) : null}
    </p>
  );
}

function AccountCard({
  account,
  view,
  isActive,
  isSelected,
  timestampFormat,
}: {
  readonly account: ConsoleAccount;
  readonly view: ConsoleView;
  readonly isActive: boolean;
  readonly isSelected: boolean;
  readonly timestampFormat: "locale" | "12-hour" | "24-hour";
}) {
  const gt = useGT();
  const { displayName, instanceId } = account.entry;
  const note = accountNote(account, view);
  const windows = note === null ? accountCardWindows(account) : [];
  const plan = formatAccountPlan(account, gt);

  return (
    <article
      data-uc-ac-plate=""
      data-active={isActive ? "" : undefined}
      data-selected={isSelected ? "" : undefined}
      aria-current={isActive ? "true" : undefined}
    >
      <header data-uc-ac-head="">
        <AccountStamp entry={account.entry} width={39} />
        <div data-uc-ac-id="">
          <h3>
            <button
              type="button"
              data-uc-ac-hit=""
              aria-pressed={isSelected}
              aria-label={
                isActive ? gt`${{ name: displayName }}, active in this chat` : displayName
              }
              onClick={() => view.onSelectAccount(instanceId)}
            >
              {displayName}
            </button>
          </h3>
          <div data-uc-ac-sub="">
            {plan ? <span data-uc-ac-plan="">{plan}</span> : null}
            {isActive ? (
              <span data-uc-ac-active="" aria-hidden="true">
                <MessageSquareIcon size={12} />
                {gt`In this chat`}
              </span>
            ) : null}
          </div>
        </div>
      </header>
      {windows.length > 0 ? (
        <UsageWindowMeters windows={windows} now={view.now} timestampFormat={timestampFormat} />
      ) : null}
      {note === null && account.billing === "metered" ? (
        <AccountReceipt account={account} view={view} />
      ) : null}
      <AccountState account={account} note={note} view={view} />
    </article>
  );
}

function HistoryEventText({ event }: { readonly event: HistoryEvent }) {
  const gt = useGT();
  const mark = event.account ? <ProviderMark entry={event.account.entry} size={13} /> : null;
  const name = event.accountName ?? gt`Account`;

  switch (event.kind) {
    case "runStarted":
      return (
        <span>
          {event.ordinal === 1 ? gt`Started with` : gt`Run ${{ ordinal: event.ordinal ?? 1 }} with`}
          {mark}
          <b>{name}</b>
        </span>
      );
    case "threadStarted":
      return (
        <span>
          {gt`Chat started`}
          {mark ? (
            <>
              {mark}
              <b>{name}</b>
            </>
          ) : null}
        </span>
      );
    case "runLimited":
      return (
        <span>
          <b>{name}</b>
          {gt`reached limit`}
        </span>
      );
    case "runFailed":
      return (
        <span>
          <b>{name}</b>
          {gt`run failed`}
        </span>
      );
    case "highUsage":
      return (
        <span>
          <b>{name}</b>
          {gt`at ${{ percent: event.usedPercent ?? 0 }}% used`}
        </span>
      );
    case "staleReading":
      return (
        <span>
          <b>{name}</b>
          {gt`last checked`}
        </span>
      );
    case "usageChecked":
      return (
        <span>
          {mark}
          <b>{name}</b>
          {gt`usage checked`}
        </span>
      );
    case "usageReset":
      return (
        <span>
          <b>{name}</b>
          {gt`limit resets`}
        </span>
      );
    case "summaryRead":
      return <span>{gt`Usage summary read`}</span>;
  }
}

function SkeletonPlates() {
  return (
    <div data-uc-ac-grid="" aria-hidden="true">
      {[0, 1, 2, 3].map((index) => (
        <div key={index} data-uc-ac-skel="">
          <div data-uc-ac-skel-row="">
            <span data-uc-ac-skel-bar="" style={{ width: 39, height: 46 }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
              <span data-uc-ac-skel-bar="" style={{ width: "68%", height: 18 }} />
              <span data-uc-ac-skel-bar="" style={{ width: "48%", height: 12 }} />
            </div>
          </div>
          <span data-uc-ac-skel-bar="" style={{ width: "62%", height: 12 }} />
          <span data-uc-ac-skel-bar="" style={{ width: "100%", height: 6 }} />
          <span data-uc-ac-skel-bar="" style={{ width: "46%", height: 12 }} />
        </div>
      ))}
    </div>
  );
}

export function UsageAccounts() {
  const view = useUsageConsole();
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const [requestedFilter, setRequestedFilter] = useState<AccountBillingFilter>("all");
  const [showAll, setShowAll] = useState(
    () => readUsagePagePreferences().showAccountsWithoutUsage === true,
  );

  const activeId = view.active?.entry.instanceId ?? null;
  const { selected: inspected, withUsage, withoutUsage } = view;
  const inspectedId = inspected?.entry.instanceId ?? null;
  // An account picked on another tab or by a link joins the list, so the panel never describes a missing card.
  const kept = withUsage.length > 0 ? withoutUsage.filter((account) => account === inspected) : [];
  const listed = [...withUsage, ...(showAll ? withoutUsage : kept)];
  const toggled = showAll ? withoutUsage.length : withoutUsage.length - kept.length;
  const counts = countAccountBilling(listed);
  const filter = resolveAccountFilter(requestedFilter, counts);
  const filteredAccounts = filterAccountsByBilling(listed, filter);

  const otherAvailable = view.accounts.filter(
    (account) => account.entry.instanceId !== inspectedId && isAccountAvailable(account),
  );

  const history = deriveAccountHistory(view, inspected);
  const comparison = deriveAccountComparison(listed, inspected);

  const subtitle =
    view.accounts.length === 0
      ? view.refreshing
        ? gt`Checking connected accounts…`
        : gt`No accounts connected yet`
      : listed.length === 0
        ? gt`No account active in this chat`
        : [
            filteredAccounts.length < listed.length
              ? gt`${{ shown: filteredAccounts.length }} of ${{ total: listed.length }} accounts`
              : gt`${plural(
                  { count: listed.length },
                  {
                    one: part`${{ count: listed.length }} account`,
                    other: part`${{ count: listed.length }} accounts`,
                  },
                )}`,
            view.active
              ? gt`${{ name: view.active.entry.displayName }} is active in this chat`
              : gt`No account active in this chat`,
          ].join(" · ");

  const toggleShowAll = () => {
    if (showAll && inspected && withoutUsage.includes(inspected)) view.onSelectAccount(null);
    setShowAll(!showAll);
    updateUsagePagePreferences({ showAccountsWithoutUsage: !showAll });
  };

  const billingFilters: readonly {
    readonly id: AccountBillingFilter;
    readonly label: string;
    readonly count: number;
  }[] = [
    { id: "subscription" as const, label: gt`Subscriptions`, count: counts.subscription },
    { id: "metered" as const, label: gt`Metered`, count: counts.metered },
    { id: "unknown" as const, label: gt`Unknown`, count: counts.unknown },
  ].filter((option) => option.count > 0);
  // One kind of billing leaves nothing to filter.
  const filterButtons =
    billingFilters.length > 1
      ? [{ id: "all" as const, label: gt`All`, count: counts.all }, ...billingFilters]
      : [];

  const tools = filterButtons.length > 0 && (
    <div data-uc-ac-seg="" role="group" aria-label={gt`Filter accounts by billing`}>
      {filterButtons.map((option) => (
        <button
          key={option.id}
          type="button"
          data-uc-ac-seg-btn=""
          aria-pressed={filter === option.id}
          onClick={() => setRequestedFilter(option.id)}
        >
          <span>{option.label}</span>
          <b>{option.count}</b>
        </button>
      ))}
    </div>
  );

  const main = (
    <div data-uc-ac-main="">
      {view.accounts.length === 0 ? (
        view.refreshing ? (
          <SkeletonPlates />
        ) : (
          <div data-uc-ac-empty="">
            <h3>{gt`No accounts connected`}</h3>
            <p>
              {gt`Add a provider account in Settings to compare plan limits, models, and spend here.`}
            </p>
            <div data-uc-ac-empty-actions="">
              <button
                type="button"
                data-uc-style="primary"
                disabled={!view.canAdd}
                onClick={() => view.onSettings("add")}
              >
                <UserPlusIcon size={15} aria-hidden="true" />
                {gt`Add account`}
              </button>
              <button
                type="button"
                data-uc-style="secondary"
                disabled={view.refreshing}
                onClick={view.onRefresh}
              >
                <RefreshCwIcon size={15} aria-hidden="true" />
                {gt`Refresh`}
              </button>
            </div>
          </div>
        )
      ) : listed.length === 0 ? (
        <div data-uc-ac-empty="">
          <h3>{gt`No account reports usage yet`}</h3>
          <p>{gt`Turn an account's usage on in Settings, or show every account here.`}</p>
        </div>
      ) : (
        <div data-uc-ac-grid="">
          {filteredAccounts.map((account) => {
            const id = account.entry.instanceId;
            return (
              <AccountCard
                key={id}
                account={account}
                view={view}
                isActive={id === activeId}
                isSelected={id === inspectedId}
                timestampFormat={timestampFormat}
              />
            );
          })}
        </div>
      )}
      {withoutUsage.length > 0 ? (
        <div data-uc-ac-more="">
          {toggled > 0 ? (
            <button type="button" data-uc-style="link" onClick={toggleShowAll}>
              {showAll
                ? gt`Hide ${{ count: toggled }} without usage`
                : gt`Show ${{ count: toggled }} without usage`}
            </button>
          ) : null}
          <button
            type="button"
            data-uc-style="link"
            onClick={() => view.onSettings("providers", null)}
          >
            {gt`Turn on in Settings`}
          </button>
        </div>
      ) : null}
    </div>
  );

  const formatEventTime = (event: HistoryEvent) =>
    event.tone === "next"
      ? formatUpcomingTimestamp(event.iso, timestampFormat, view.now)
      : Math.abs(view.now - event.timestampMs) < 12 * 3_600_000
        ? formatShortTimestamp(event.iso, timestampFormat)
        : formatDayAwareTimestamp(event.iso, timestampFormat, view.now);

  const detail = (
    <div data-uc-ac-detail="">
      <div data-uc-ac-split="">
        {history.length > 0 ? (
          <ol data-uc-ac-log="">
            {history.map((event) => (
              <li key={event.id} data-tone={event.tone === "default" ? undefined : event.tone}>
                <time dateTime={event.iso}>{formatEventTime(event)}</time>
                <HistoryEventText event={event} />
              </li>
            ))}
          </ol>
        ) : (
          <p data-uc-ac-log-empty="">{gt`No account events recorded yet.`}</p>
        )}

        <dl data-uc-ac-rules="">
          <div data-uc-ac-rule-row="">
            <dt>{gt`Account`}</dt>
            <dd>
              {inspected ? (
                <>
                  <ProviderMark entry={inspected.entry} size={13} />
                  <b>{inspected.entry.displayName}</b>
                </>
              ) : (
                gt`None`
              )}
            </dd>
          </div>
          <div data-uc-ac-rule-row="">
            <dt>{gt`Switching`}</dt>
            <dd>
              <b>{gt`Manual`}</b>
            </dd>
          </div>
          <div data-uc-ac-rule-row="">
            <dt>{gt`Available`}</dt>
            <dd>
              {otherAvailable.length > 0 ? (
                <>
                  <span data-uc-ac-marks="">
                    {otherAvailable.slice(0, 3).map((account) => (
                      <ProviderMark
                        key={account.entry.instanceId}
                        entry={account.entry}
                        size={13}
                      />
                    ))}
                  </span>
                  <span>
                    {otherAvailable.length === 1
                      ? gt`1 other`
                      : gt`${{ count: otherAvailable.length }} others`}
                  </span>
                </>
              ) : (
                gt`None`
              )}
            </dd>
          </div>
        </dl>
      </div>

      <p data-uc-ac-say="">
        {comparison.kind === "usageWithAlt" ? (
          <>
            <span data-fig={comparison.leftPercent <= 25 ? "coral" : "peri"}>
              {comparison.leftPercent}%
            </span>{" "}
            {gt`left on ${{ name: comparison.inspectedName }}.`}{" "}
            {gt`${{ alt: comparison.altName }} has`}{" "}
            <span data-fig="mint">{gt`${{ percent: comparison.altLeftPercent }}% left`}</span>.
          </>
        ) : comparison.kind === "usageSolo" ? (
          <>
            <span data-fig={comparison.leftPercent <= 25 ? "coral" : "mint"}>
              {comparison.leftPercent}%
            </span>{" "}
            {comparison.stale
              ? gt`left on ${{ name: comparison.inspectedName }} when last checked.`
              : gt`left on ${{ name: comparison.inspectedName }}.`}
          </>
        ) : comparison.kind === "metered" ? (
          comparison.costUsd !== null && Number.isFinite(comparison.costUsd) ? (
            <>
              <span data-fig="gold">{formatUsd(comparison.costUsd, locale)}</span>{" "}
              {gt`reported today on ${{ name: comparison.inspectedName }}.`}
            </>
          ) : (
            gt`No cost reported today on ${{ name: comparison.inspectedName }}.`
          )
        ) : comparison.kind === "unknownWithAlt" ? (
          <>
            {gt`No plan usage to show for ${{ name: comparison.inspectedName }}.`}{" "}
            {gt`${{ alt: comparison.altName }} has`}{" "}
            <span data-fig="mint">{gt`${{ percent: comparison.altLeftPercent }}% left`}</span>.
          </>
        ) : comparison.kind === "unknownSolo" ? (
          gt`No plan usage to show for ${{ name: comparison.inspectedName }}.`
        ) : view.accounts.length > 0 ? (
          gt`No account reports usage to compare.`
        ) : (
          gt`Add an account to compare limits and availability.`
        )}
      </p>
    </div>
  );

  const actions = (
    <div data-uc-ac-actions="">
      <button
        type="button"
        data-uc-style="primary"
        disabled={!view.canAdd}
        onClick={() => view.onSettings("add")}
      >
        <UserPlusIcon size={15} aria-hidden="true" />
        <span>{gt`Add account`}</span>
      </button>
      <button type="button" data-uc-style="secondary" onClick={() => view.onSettings("providers")}>
        <SlidersHorizontalIcon size={15} aria-hidden="true" />
        <span>{gt`Manage accounts`}</span>
        <span data-grow="" />
        <ChevronRightIcon size={15} aria-hidden="true" />
      </button>
      <div data-uc-ac-sub-actions="">
        <button type="button" data-uc-style="link" onClick={() => view.onSettings("projects")}>
          <PinIcon size={14} aria-hidden="true" />
          <span>{gt`Project default`}</span>
        </button>
        <button type="button" data-uc-style="link" onClick={() => view.onSettings("providers")}>
          <ShieldCheckIcon size={14} aria-hidden="true" />
          <span>{gt`Sign-in status`}</span>
        </button>
      </div>
      <p data-uc-style="note" data-uc-ac-note="">
        <KeyRoundIcon size={12} aria-hidden="true" />
        <span>{gt`Only you can switch accounts.`}</span>
      </p>
    </div>
  );

  return (
    <UsageStage
      title={gt`Accounts`}
      subtitle={subtitle}
      tools={tools}
      main={main}
      detail={detail}
      actions={actions}
      detailTitle={gt`History`}
      detailEnd={
        view.refreshing ? gt`Refreshing…` : view.title || view.project || view.machine || undefined
      }
      actionTitle={gt`Account settings`}
    />
  );
}
