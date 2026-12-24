import { AuthDiagnosticsReadScope, AuthProvidersManageScope } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { ArrowRightIcon, GaugeIcon, XIcon } from "lucide-react";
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
import { useEnvironmentScope } from "../../state/session";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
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
  // Only consume pushed snapshots. The full usage page owns history scans and consent prompts.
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
          .filter(isAccountAvailable)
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

export function SidebarAccountUsage({ onOpenUsage }: { onOpenUsage: () => void }) {
  const gt = useGT();
  const { accounts, current, now, machine, environmentId, ...state } = useSidebarAccounts();
  const { connected, canRead, canManage, loading } = state;
  const [prompts, setPrompts] = useState<readonly UsageAccessPrompt[]>([]);
  const primary = current?.windows[0];
  const left = primary ? remainingPercent(primary) : null;
  const status = {
    off: gt`Usage access off`,
    permission: gt`Usage access needed`,
    stale: gt`Out of date`,
    unknown: gt`Not reported`,
    metered: gt`Metered API`,
  };
  const reported = accounts.filter((account) => account.state === "reported");
  // Accounts with nothing to show share one line per reason.
  const quiet = new Map<keyof typeof status, typeof accounts>();
  for (const account of accounts) {
    if (account.state === "reported") continue;
    const reason =
      account.state === "unknown" && account.billing === "metered" ? "metered" : account.state;
    quiet.set(reason, [...(quiet.get(reason) ?? []), account]);
  }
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
              <div data-usage-list="">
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
                {[...quiet].map(([reason, group]) => (
                  <div key={reason} data-allowance-quiet="">
                    <small>
                      {status[reason]}
                      {": "}
                      {group
                        .map((account) =>
                          account.current ? gt`${{ name: account.name }} (in use)` : account.name,
                        )
                        .join(", ")}
                    </small>
                    {(reason === "off" || reason === "permission") &&
                      canManage &&
                      environmentId && (
                        <PopoverClose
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
