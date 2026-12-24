import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  type LimitPace,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { groupBy } from "effect/Array";
import * as Schema from "effect/Schema";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, RefreshCwIcon, TrendingUpIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens, type ContextMeterSnapshot } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { usageLimitsLink } from "../settings/UsageNavigation";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import { AccountChip, accountInitials } from "../usage/UsageLimitsPooled";
import { ContextWindowDetails, useSpeedReading } from "./ContextWindowDetails";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_METER_ROW_CLASS,
  ThreadDetailsMeter,
  type UsageTone,
} from "./ThreadDetailsMeter";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  isGeneralWeeklyLimit,
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  splitExtraLimits,
} from "./ThreadDetailsUsage.logic";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
};

export interface ThreadDetailsUsageInput {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextMeterSnapshot | null;
}

function limitTone(left: number, ahead: boolean): UsageTone {
  if (left <= 10) return "error";
  if (left <= 20 || ahead) return "warning";
  return null;
}

export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  model,
  sources,
  cwd,
}: Omit<ThreadDetailsUsageInput, "contextWindow"> & {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const limitsRef = useRef<HTMLDivElement>(null);
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);

  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const limits = resolved?.kind === "instance" ? resolved.limits : undefined;
  const notice = limits && limitsNotice(limits, m);
  const windows =
    resolved?.kind === "pool" ? resolved.windows : notice ? [] : (limits?.windows ?? []);
  const rows = [
    ...windows.map((window) => ({
      key: `${window.kind}:${window.id}`,
      window,
      accountLabel: undefined,
      driver: "members" in window ? window.members[0]?.account.driver : provider?.driver,
    })),
    ...quotas.map((quota) => ({ ...quota, driver: provider?.driver })),
  ];
  // One entry per agent and account. Its 5-hour and weekly bars are always listed, with any
  // that need attention; its name reveals the rest.
  const groups = Object.entries(
    groupBy(rows, ({ driver, accountLabel }) => JSON.stringify([driver, accountLabel])),
  ).map(([key, group]) => {
    const { driver, accountLabel } = group[0];
    // One meter per bar on screen: a weekly limit that several accounts report has one each.
    const meters = group.flatMap(({ key, window }) => {
      const reading = limitReading(window, now, showUsed);
      const members: readonly (LimitPoolMember | undefined)[] = reading.weeklyMembers ?? [
        undefined,
      ];
      return members.map((member) => ({
        key: member ? JSON.stringify([key, member.account.key]) : key,
        member,
        reading: member ? limitReading(member.window, now, showUsed) : reading,
      }));
    });
    return {
      key,
      group,
      ...splitExtraLimits(
        meters,
        ({ reading }) =>
          reading.window.kind === "session" ||
          isGeneralWeeklyLimit(reading.window, driver, accountLabel),
        ({ reading }) => reading.tone !== null,
      ),
    };
  });
  const [expanded, setExpanded] = useState<readonly string[]>([]);
  const extrasId = useId();
  if (!resolved && quotas.length === 0) return null;
  const only = groups.length === 1 ? groups[0] : undefined;

  function agentName({ group }: (typeof groups)[number]) {
    const { driver, accountLabel, window: first } = group[0];
    const pool = "members" in first ? first : null;
    const label =
      (driver === provider?.driver && !pool && provider?.displayName?.trim()) ||
      (driver ? (providerClients.get(driver)?.label ?? driver) : gt`Usage limits`);
    const count = pool?.columns.length ?? 1;
    return (
      <>
        {driver ? (
          <ProviderInstanceIcon driverKind={driver} displayName={label} iconClassName="size-3.5" />
        ) : null}
        <span className="truncate">{label}</span>
        {accountLabel ? (
          <span className="truncate font-normal text-muted-foreground">{accountLabel}</span>
        ) : count > 1 ? (
          <span className="truncate font-normal text-muted-foreground">
            {m(
              msg`${plural(
                { count },
                {
                  one: part`${{ count }} account`,
                  other: part`${{ count }} accounts`,
                },
              )}`,
            )}
          </span>
        ) : null}
      </>
    );
  }

  const usageLink = usageLimitsLink(environmentId, providerInstanceId);

  function limitRows(entry: (typeof groups)[number], meters: (typeof groups)[number]["shown"]) {
    const { accountLabel } = entry.group[0];
    return meters.map(({ key, member, reading }) => (
      <LimitRow
        key={key}
        anchor={limitsRef}
        now={now}
        showUsed={showUsed}
        accountLabel={accountLabel}
        usageLink={usageLink}
        reading={reading}
        {...(member ? { member } : {})}
      />
    ));
  }

  function groupHeading(entry: (typeof groups)[number], index: number) {
    if (entry.extra.length === 0) return <span className="td-agent">{agentName(entry)}</span>;
    const open = expanded.includes(entry.key);
    return (
      <ThreadDetailsControl
        part="meta"
        className="min-w-0 shrink"
        aria-expanded={open}
        aria-controls={open ? `${extrasId}${index}` : undefined}
        onClick={() =>
          setExpanded((keys) =>
            keys.includes(entry.key)
              ? keys.filter((key) => key !== entry.key)
              : [...keys, entry.key],
          )
        }
      >
        {agentName(entry)}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
            !open && "-rotate-90 rtl:rotate-90",
          )}
        />
      </ThreadDetailsControl>
    );
  }

  function groupRows(entry: (typeof groups)[number], index: number) {
    return (
      <>
        {limitRows(entry, entry.shown)}
        {expanded.includes(entry.key) && entry.extra.length > 0 ? (
          <div id={`${extrasId}${index}`}>{limitRows(entry, entry.extra)}</div>
        ) : null}
      </>
    );
  }

  const agent = only ? (
    groupHeading(only, 0)
  ) : groups.length === 0 && provider ? (
    <span className="td-agent">
      <ProviderInstanceIcon
        driverKind={provider.driver}
        displayName={provider.displayName ?? provider.driver}
        iconClassName="size-3.5"
      />
      <span className="truncate">
        {provider.displayName?.trim() ||
          (providerClients.get(provider.driver)?.label ?? provider.driver)}
      </span>
    </span>
  ) : null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt`Usage limits`}
      actions={agent}
      // `/usage-limits` moves focus here.
      tabIndex={-1}
      data-thread-details-usage
    >
      <div ref={limitsRef} className="flex flex-col">
        {limits?.needsUsageAccess && providerInstanceId !== null ? (
          <UsageAccessRow
            environmentId={environmentId}
            instanceId={providerInstanceId}
            providers={providers}
          />
        ) : notice && quotas.length === 0 ? (
          <UsageRow
            label={gt({ context: "usage limits row label" })`Limits`}
            fill={null}
            tone={null}
            value={gt`Unavailable`}
            description={[notice]}
            tooltip={<span className="text-foreground">{notice}</span>}
            usageLink={usageLink}
          />
        ) : null}
        {only
          ? groupRows(only, 0)
          : groups.map((entry, index) => (
              <div key={entry.key} className="min-w-0">
                <div className="flex min-h-7 min-w-0 items-center px-1 [&>.td-agent]:px-1.5">
                  {groupHeading(entry, index)}
                </div>
                {groupRows(entry, index)}
              </div>
            ))}
      </div>
    </ThreadDetailsSection>
  );
}

/** Limits that need codeQomposer to read the agent's sign-in, which the user has not allowed yet. */
function UsageAccessRow({
  environmentId,
  instanceId,
  providers,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providers: readonly ServerProvider[];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  if (provider === undefined) return null;
  return (
    <>
      <div className="flex min-h-7 items-center justify-between gap-2 px-2.5 text-xs">
        <span className="text-muted-foreground">
          {gt({ context: "usage limits row label" })`Limits`}
        </span>
        <span className="text-end">
          {canAnswer ? (
            <Button size="micro" variant="outline" onClick={() => setOpen(true)}>
              {gt({ context: "allow reading an agent's usage limits" })`Set up`}
            </Button>
          ) : (
            <span className="text-muted-foreground">{gt`Unavailable`}</span>
          )}
        </span>
      </div>
      {open ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}

/** The thread's context window. The bar fills as context is used; the tick marks auto-compaction. */
export function ThreadDetailsContext({ usage }: { readonly usage: ContextMeterSnapshot }) {
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const used =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const threshold = usage.autoCompactThreshold ?? null;
  const tick =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const usedTokens = formatContextWindowTokens(usage.usedTokens, formattingLocale);
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={gt`Context window`}
      showHeading={false}
    >
      <div className="flex flex-col">
        <UsageRow
          label={gt`Context window`}
          fill={used}
          tone={used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null}
          tick={tick}
          context={usage}
          value={usedTokens}
          total={
            maxTokens !== null ? formatContextWindowTokens(maxTokens, formattingLocale) : undefined
          }
          ariaValue={used !== null ? gt`${{ used }}% used` : gt`${{ usedTokens }} tokens used`}
        />
        <ThreadDetailsSpeed usage={usage} />
      </div>
    </ThreadDetailsSection>
  );
}

/** How fast the last response came, open until the user closes it. */
function ThreadDetailsSpeed({ usage }: { readonly usage: ContextMeterSnapshot }) {
  const gt = useGT();
  const { speed, missing, note, decimal, seconds } = useSpeedReading(usage);
  const [open, setOpen] = useLocalStorage("t3code:thread-details:speed-open", true, Schema.Boolean);
  // A turn with one timed response has no average of its own to show.
  const showTurnAverage = speed?.turnAverage != null || speed?.latest == null;
  const rate = (value: number | null | undefined) =>
    value == null ? (
      missing
    ) : (
      <>
        {decimal.format(value)}
        <span className="td-total"> {gt`t/s`}</span>
      </>
    );
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        render={<ThreadDetailsControl part="meta" />}
        className="group/speed ms-1"
      >
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 shrink-0 -rotate-90 transition-transform group-aria-expanded/speed:rotate-0 motion-reduce:transition-none rtl:group-aria-[expanded=false]/speed:rotate-90"
        />
        {gt`Speed`}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <dl className="td-speed px-2.5 text-xs">
          <div>
            <dt>
              <span aria-hidden>{gt`TTFT`}</span>
              <span className="sr-only">{gt`Time to first token`}</span>
            </dt>
            <dd>
              {speed?.firstOutputMs == null ? missing : seconds.format(speed.firstOutputMs / 1_000)}
            </dd>
          </div>
          <div>
            <dt>{gt`Output speed`}</dt>
            <dd>{rate(speed?.latest)}</dd>
          </div>
          {showTurnAverage ? (
            <div>
              <dt>{gt`Turn avg`}</dt>
              <dd>{rate(speed?.turnAverage)}</dd>
            </div>
          ) : null}
        </dl>
        {speed === null || speed.latest === null ? (
          <p className="px-2.5 pt-1 text-xs text-muted-foreground">{note}</p>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function limitReading(
  window: ServerProviderUsageWindow | LimitPoolWindow,
  now: number,
  showUsed: boolean,
) {
  const pool = "members" in window ? window : null;
  const weeklyMembers =
    pool?.kind === "weekly" && pool.columns.length > 1
      ? pool.columns.filter((column) => column.window !== null)
      : null;
  let left = pool ? pool.remainingPercent : remainingPercent(window);
  if (weeklyMembers) {
    // The Usage page weights some plans by capacity. Here each reporting account counts once.
    const used = weeklyMembers.reduce((sum, member) => sum + member.window.usedPercent, 0);
    left = Math.round(100 - used / weeklyMembers.length);
  }
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const pace = pool ? pool.pace : paceOf(window, now);
  const timeLeft = pool ? pool.paceRemainingPercent : paceRemainingPercent(window, now);
  const next = pool && nextPoolReset(pool, now);
  // A pooled limit can be ahead on average but refill before it runs out.
  const untilReset = pool ? next && paceRemainingPercent(next.member.window, now) : timeLeft;
  const ahead =
    pace === "ahead" && left > 0 && untilReset !== null && left < untilReset && untilReset < 100;
  const tone = limitTone(left, ahead);
  return { window, pool, weeklyMembers, left, displayed, pace, timeLeft, next, ahead, tone };
}

/** How a meter names its account; an email address shows as initials. */
function useMemberNames() {
  const gt = useGT();
  return (member: LimitPoolMember | undefined) => {
    const name = member?.account.displayName ?? member?.account.email;
    const chip = name?.includes("@") ? name : null;
    const identity = chip ? gt`Account ${{ initials: accountInitials(chip) }}` : name;
    return { name, chip, identity };
  };
}

function limitValueColor(tone: UsageTone) {
  return tone === "error"
    ? "text-error-foreground"
    : tone === "warning"
      ? "text-warning-foreground"
      : "text-foreground";
}

function LimitRow({
  anchor,
  reading,
  member,
  now,
  accountLabel,
  showUsed,
  usageLink,
}: {
  readonly usageLink: ReturnType<typeof usageLimitsLink>;
  readonly anchor: RefObject<HTMLDivElement | null>;
  readonly reading: ReturnType<typeof limitReading>;
  readonly member?: LimitPoolMember;
  readonly now: number;
  readonly accountLabel: string | undefined;
  readonly showUsed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { window, pool, left, displayed, pace, timeLeft, next, ahead, tone } = reading;
  const accounts = pool?.members.length ?? 1;
  const from = member ? poolSources({ members: [member] }) : pool && poolSources(pool);
  const memberNames = useMemberNames();
  const { name, chip, identity } = memberNames(member);
  const sourceLabels = from
    ? [...from.hubs, ...(from.signedIn ? [gt`Signed-in accounts`] : [])]
    : [];
  const tick = timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed);
  const resetsAt = "members" in window ? next?.member.window.resetsAt : window.resetsAt;
  const resetAt = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  const reset =
    resetsAt && resetAt > now
      ? {
          duration: formatDuration(resetAt - now, m),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m),
        }
      : null;
  // Also what the bar's marker shows, so it is said even where there is no pace to name.
  const windowLeft = timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`;
  const timing = [
    pace && windowLeft ? `${m(PACE_LABEL[pace])} · ${windowLeft}` : windowLeft,
    reset
      ? accounts > 1 && next
        ? gt`+${{ percent: next.restoresPercent }}% in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
        : gt`Resets in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
      : null,
    sourceLabels.length > 0 ? gt`From ${{ sources: sourceLabels.join(", ") }}` : null,
  ].filter((detail) => detail !== null);
  const account = identity || accountLabel;
  const details = account ? [account, ...timing] : timing;
  const title = showUsed
    ? accounts > 1
      ? gt`${{ label: window.label }}: ${{ used: displayed }}% used across ${{ accounts }} accounts`
      : gt`${{ label: window.label }}: ${{ used: displayed }}% used`
    : accounts > 1
      ? gt`${{ label: window.label }}: ${{ left }}% left across ${{ accounts }} accounts`
      : gt`${{ label: window.label }}: ${{ left }}% left`;
  const ariaValue = showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            {...usageLink}
            // A description is only read on focus, so NVDA browse mode would skip these details.
            aria-label={[
              accounts > 1 ? title : gt`${{ label: window.label }}: ${{ value: ariaValue }}`,
              ...timing,
              ...(account ? [account] : []),
            ].join(". ")}
            className={THREAD_DETAILS_METER_ROW_CLASS}
          />
        }
      >
        <ThreadDetailsMeter
          label={
            <>
              {window.label}
              {chip ? (
                <AccountChip email={chip} />
              ) : name ? (
                <span className="truncate font-normal text-muted-foreground">{name}</span>
              ) : null}
            </>
          }
          name={window.label}
          value={
            <>
              <span
                className={cn(
                  "inline-flex items-center gap-0.5",
                  limitValueColor(tone),
                  tone && "light:brightness-85",
                )}
              >
                {ahead ? <TrendingUpIcon className="size-3" aria-hidden /> : null}
                {displayed}%
              </span>
              {reset ? (
                <span className="td-total inline-flex items-center gap-1">
                  <span aria-hidden>·</span>
                  <RefreshCwIcon className="size-3" aria-hidden />
                  {reset.duration}
                </span>
              ) : null}
            </>
          }
          valueText={ariaValue}
          fill={displayed}
          tone={tone}
          tick={tick}
        />
      </TooltipTrigger>
      <TooltipPopup anchor={anchor} side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5 text-muted-foreground">
          <span className="text-foreground">{title}</span>
          {details.map((detail) => (
            <span key={detail}>{detail}</span>
          ))}
          <span>{gt`Open usage`}</span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/** One meter whose whole row opens the details tooltip. With `usageLink` it links to the usage page. */
export function UsageRow({
  label,
  fill,
  tone,
  tick = null,
  value,
  total,
  ariaValue: spokenValue,
  description = [],
  tooltip,
  context,
  muted,
  usageLink,
}: {
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: string;
  /** What the value is out of, shown quieter after it. */
  readonly total?: string | undefined;
  readonly ariaValue?: string;
  /** Tooltip details a screen reader reads after the value, as part of the row's name. */
  readonly description?: readonly string[];
  readonly muted?: boolean;
  readonly usageLink?: ReturnType<typeof usageLimitsLink>;
} & (
  | { readonly context: ContextMeterSnapshot; readonly tooltip?: never }
  | { readonly context?: never; readonly tooltip: ReactNode }
)) {
  const gt = useGT();
  const ariaValue = spokenValue ?? (total === undefined ? value : `${value} / ${total}`);
  // A description is only read on focus, so NVDA browse mode would skip these details.
  const rowProps = {
    "aria-label": [gt`${{ label }}: ${{ value: ariaValue }}`, ...description].join(". "),
    className: cn(
      THREAD_DETAILS_METER_ROW_CLASS,
      (usageLink || context) && "cursor-pointer active:bg-black/[0.06] dark:active:bg-white/[0.12]",
    ),
  };
  const content = (
    <ThreadDetailsMeter
      label={label}
      name={label}
      value={
        <span
          className={cn(
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : fill === null && "text-muted-foreground",
          )}
        >
          {value}
          {total === undefined ? null : <span className="td-total"> / {total}</span>}
        </span>
      }
      valueText={ariaValue}
      fill={fill}
      tone={tone}
      tick={tick}
      muted={muted}
    />
  );
  if (context) {
    return (
      <Popover>
        <PopoverTrigger openOnHover render={<button type="button" {...rowProps} />}>
          {content}
        </PopoverTrigger>
        <PopoverPopup side="left" sideOffset={16} width="md" touchBackdrop>
          <ContextWindowDetails usage={context} />
        </PopoverPopup>
      </Popover>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          usageLink ? <Link {...usageLink} {...rowProps} /> : <div tabIndex={0} {...rowProps} />
        }
      >
        {content}
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">
          {tooltip}
          {usageLink ? <span className="text-muted-foreground">{gt`Open usage`}</span> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
