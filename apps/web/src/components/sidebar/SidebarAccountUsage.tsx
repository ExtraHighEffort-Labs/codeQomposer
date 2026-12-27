import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthDiagnosticsReadScope, AuthProvidersManageScope } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { part, plural, useGT } from "gt-react";
import { ArrowRightIcon, ChevronDownIcon, GaugeIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { draftModelSelectionApplies, threadHasStarted } from "../../lib/chatThreadActions";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useQuietThreadShell } from "../../state/entities";
import {
  useEnvironment,
  useEnvironmentProviders,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { UsageAccessDialog, type UsageAccessPrompt } from "../usage/UsageAccessDialog";
import { consoleAccounts } from "../usage/consoleAccounts.logic";
import { LimitRow } from "../usage/UsageLimits";
import { isAccountAvailable, safeDisplayText } from "../usage/UsageAccounts.logic";
import { sidebarAllowance } from "./SidebarAccountUsage.logic";

function useSidebarAccounts() {
  const { shownTarget } = useShownThreadRouteTarget();
  const session = useComposerDraftStore((store) =>
    shownTarget?.kind === "draft" ? store.getDraftSession(shownTarget.draftId) : null,
  );
  const ref =
    shownTarget?.kind === "server" ? shownTarget.threadRef : (session?.promotedTo ?? null);
  const shell = useQuietThreadShell(ref);
  const draftSelection = useComposerDraftStore((store) => {
    const target = ref ?? (shownTarget?.kind === "draft" ? shownTarget.draftId : null);
    if (!target) return null;
    const draft = store.getComposerDraft(target);
    return draft?.activeProvider && draftModelSelectionApplies(draft, threadHasStarted(shell))
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
  });
  const primary = usePrimaryEnvironmentId();
  const environmentId = ref?.environmentId ?? session?.environmentId ?? primary;
  const environment = useEnvironment(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const providers = useEnvironmentProviders();
  const config = environment?.serverConfig;
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const selection =
    draftSelection ?? shell?.modelSelection ?? config?.settings.defaultModelSelection ?? null;
  const connected = environment?.connection.phase === "connected";
  // Opening the popover only consumes pushed snapshots. History scans stay on the usage page.
  const accounts =
    environmentId && connected && canRead && config
      ? consoleAccounts({
          entries: providerInstanceEntriesFor(
            providers.get(environmentId) ?? [],
            config.settings,
            shell?.projectId ?? session?.projectId ?? null,
          ),
          selection,
          sources: config.usageLimitSources ?? [],
          summary: null,
          now,
        })
          .filter(
            (account) => account.entry.instanceId !== "devReplay" && isAccountAvailable(account),
          )
          .map((account) => {
            const { instanceId, displayName, driverKind, snapshot } = account.entry;
            const allowance = sidebarAllowance(
              account,
              config.settings.providerInstances[instanceId]?.usageAccess,
              snapshot.usageLimits?.needsUsageAccess === true,
            );
            return {
              instanceId,
              driver: driverKind,
              name: safeDisplayText(displayName) ?? driverKind,
              current: instanceId === selection?.instanceId,
              billing: account.billing,
              ...allowance,
            };
          })
      : [];
  const current =
    accounts.find((account) => account.current) ??
    (!selection && accounts.length === 1 ? accounts[0] : null);
  return {
    accounts,
    current,
    now,
    environmentId,
    machine: environment?.label,
    connected,
    canRead,
    canManage,
    loading: connected && canRead && !config,
  };
}

type SidebarAccount = ReturnType<typeof useSidebarAccounts>["accounts"][number];
type AccountLabel = SidebarAccount & { note?: string };

function AccountNames({
  accounts,
  label,
  passive = false,
}: {
  accounts: readonly AccountLabel[];
  label: string;
  passive?: boolean;
}) {
  const gt = useGT();
  const name = (account: AccountLabel) =>
    account.current ? gt`${{ name: account.name }} (in use)` : account.name;
  if (!passive && accounts.length === 1) {
    return (
      <span>
        <strong dir="auto">{name(accounts[0]!)}</strong> · <small>{label}</small>
      </span>
    );
  }
  return (
    <details>
      <summary>
        {label}
        <ChevronDownIcon size={14} aria-hidden />
      </summary>
      <ul>
        {accounts.map((account) => (
          <li key={account.instanceId}>
            <bdi>{name(account)}</bdi>
            {account.note && <small>{account.note}</small>}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function SidebarAccountUsage({ onOpenUsage }: { onOpenUsage: () => void }) {
  const gt = useGT();
  const { accounts, current, now, machine, environmentId, ...state } = useSidebarAccounts();
  const { connected, canRead, canManage, loading } = state;
  const [prompts, setPrompts] = useState<readonly UsageAccessPrompt[]>([]);
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const refreshStale = async (group: SidebarAccount[]) => {
    if (!environmentId || !canRead || !canRefresh || refreshing) return;
    setRefreshing(true);
    const refresh = async () => {
      const results = await Promise.all(
        group.map(({ instanceId }) =>
          refreshProviders({ environmentId, input: { instanceId, limitsOnly: true, fresh: true } }),
        ),
      );
      const failed = results.some(
        (result) => result._tag === "Failure" && !isAtomCommandInterrupted(result),
      );
      if (failed) {
        toastManager.add({ type: "error", title: gt`Could not refresh usage.` });
      }
    };
    await refresh().finally(() => {
      setRefreshing(false);
    });
  };
  const primary = current?.windows[0];
  const left = primary ? remainingPercent(primary) : null;
  const status = {
    off: gt`Usage access off`,
    permission: gt`Needs setup`,
    stale: gt`Out of date`,
  };
  const reported = accounts.filter((account) => account.state === "reported");
  const actions = new Map<"off" | "permission" | "stale", SidebarAccount[]>();
  const passive: AccountLabel[] = [];
  for (const account of accounts) {
    const reason = account.state;
    if (reason === "reported") continue;
    if (reason === "unknown") {
      passive.push(account.billing === "metered" ? { ...account, note: gt`Metered API` } : account);
    } else if (reason === "stale" ? !canRefresh : !canManage) {
      passive.push({ ...account, note: status[reason] });
    } else {
      const group = actions.get(reason);
      if (group) group.push(account);
      else actions.set(reason, [account]);
    }
  }
  const count = passive.length;
  const passiveLabel = passive.every((account) => account.state === "unknown")
    ? gt`${plural(
        { count },
        {
          one: part`${{ count }} account doesn’t report limits`,
          other: part`${{ count }} accounts don’t report limits`,
        },
      )}`
    : gt`${plural(
        { count },
        {
          one: part`${{ count }} account without a reading`,
          other: part`${{ count }} accounts without a reading`,
        },
      )}`;
  return (
    <>
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              data-chrome-action="usage"
              data-low={(left !== null && left <= 20) || undefined}
            />
          }
          aria-label={
            current && left !== null
              ? gt`Account usage, ${{ name: current.name }}, ${{ percent: left }}% left`
              : gt`Account usage`
          }
        >
          {left === null ? (
            <GaugeIcon aria-hidden />
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden>
              <circle cx="12" cy="12" r="9" opacity=".2" />
              <circle
                cx="12"
                cy="12"
                r="9"
                pathLength="100"
                strokeDasharray={`${left} 100`}
                transform="rotate(-90 12 12)"
              />
            </svg>
          )}
          {left === null ? gt`Usage` : gt`${{ percent: left }}%`}
        </PopoverTrigger>
        <PopoverPopup
          align="start"
          side="top"
          width="md"
          padding="compact"
          className="max-h-(--available-height)"
          touchBackdrop
        >
          <div data-account-usage="">
            <div data-usage-head="">
              <PopoverTitle>{gt`Account usage`}</PopoverTitle>
              {machine && <small>{machine}</small>}
              <PopoverClose aria-label={gt`Close`}>
                <XIcon size={16} aria-hidden />
              </PopoverClose>
            </div>
            {!accounts.length && (
              <p>
                {!connected
                  ? gt`Connect to see usage.`
                  : !canRead
                    ? gt`Usage is unavailable for this connection.`
                    : loading
                      ? gt`Loading usage…`
                      : gt`No available accounts.`}
              </p>
            )}
            {accounts.length > 0 && (
              <div data-usage-list="" key={environmentId}>
                {reported.map((account) => (
                  <div key={account.instanceId} data-allowance-account="">
                    <div>
                      <strong>{account.name}</strong>
                      {account.current && <small>{gt`In use`}</small>}
                    </div>
                    {account.windows.map((window) => (
                      <LimitRow key={window.id} window={window} now={now} />
                    ))}
                  </div>
                ))}
                {environmentId &&
                  [...actions].map(([reason, group]) => (
                    <div key={reason} data-allowance-quiet="">
                      <AccountNames
                        accounts={group}
                        label={
                          group.length === 1
                            ? status[reason]
                            : gt`${{ status: status[reason] }} (${{ count: group.length }})`
                        }
                      />
                      {reason === "stale" ? (
                        <button
                          type="button"
                          disabled={refreshing}
                          onClick={() => void refreshStale(group)}
                        >
                          {refreshing ? gt`Refreshing…` : gt`Refresh`}
                        </button>
                      ) : (
                        <PopoverClose
                          aria-label={gt`Set up usage for ${{
                            names: group.map((account) => account.name).join(", "),
                          }}`}
                          onClick={() =>
                            setPrompts(
                              group.map((account) => ({
                                environmentId,
                                environmentLabel: "",
                                instanceId: account.instanceId,
                                driver: account.driver,
                              })),
                            )
                          }
                        >
                          {gt({ context: "allow reading an agent's usage limits" })`Set up`}
                        </PopoverClose>
                      )}
                    </div>
                  ))}
                {count > 0 && (
                  <div data-allowance-quiet="">
                    <AccountNames accounts={passive} label={passiveLabel} passive />
                  </div>
                )}
              </div>
            )}
            <PopoverClose data-usage-full="" onClick={onOpenUsage}>
              {gt`View full usage`} <ArrowRightIcon size={15} aria-hidden />
            </PopoverClose>
          </div>
        </PopoverPopup>
      </Popover>
      {/* Outside the popover, which stacks above dialogs and unmounts on close. */}
      {prompts.length > 0 && (
        <UsageAccessDialog prompts={prompts} onOpenChange={() => setPrompts([])} />
      )}
    </>
  );
}
