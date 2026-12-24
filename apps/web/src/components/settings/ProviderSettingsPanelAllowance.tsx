import { useAtomValue } from "@effect/atom-react";
import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { UsageWindowMeters } from "../usage/UsageWindowMeters";
import { useNowMinute } from "../../hooks/useNowMinute";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { sidebarAllowance } from "../sidebar/SidebarAccountUsage.logic";
import { consoleAccounts } from "../usage/consoleAccounts.logic";
import { isAccountAvailable } from "../usage/UsageAccounts.logic";

export function useProviderAllowances(
  environmentId: EnvironmentId,
  providers: readonly ServerProvider[],
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
) {
  const canRead = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const sources = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.usageLimitSources,
  );
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const result = new Map<ProviderInstanceId, ReturnType<typeof sidebarAllowance>>();
  if (canRead) {
    const entries = providerInstanceEntriesFor(providers, settings, projectId);
    for (const account of consoleAccounts({
      entries,
      sources: sources ?? [],
      selection: null,
      summary: null,
      now,
    })) {
      if (!isAccountAvailable(account)) continue;
      const { instanceId, snapshot } = account.entry;
      result.set(
        instanceId,
        sidebarAllowance(
          account,
          settings.providerInstances[instanceId]?.usageAccess,
          snapshot.usageLimits?.needsUsageAccess === true,
        ),
      );
    }
  }
  return { result, now };
}

export function ProviderAllowance({
  allowance,
  now,
}: {
  allowance: ReturnType<typeof sidebarAllowance> | undefined;
  now: number;
}) {
  const gt = useGT();
  if (!allowance) return null;
  if (allowance.state !== "reported") {
    const messages = {
      off: gt`Usage access off`,
      permission: gt`Usage access needed`,
      stale: gt`Out of date`,
      unknown: gt`Not reported`,
    };
    return <span data-cq-allowance-note="">{messages[allowance.state]}</span>;
  }
  return <UsageWindowMeters windows={allowance.windows} now={now} />;
}
