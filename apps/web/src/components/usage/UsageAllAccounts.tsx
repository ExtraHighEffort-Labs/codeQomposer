import { useGT } from "gt-react";

import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useUsageConsole } from "./consoleView";
import { UsagePage } from "./UsagePage";
import "./UsageAllAccounts.css";

export function UsageLimitsScopeToggle() {
  const view = useUsageConsole();
  const gt = useGT();
  return (
    <ToggleGroup
      data-uc-scope=""
      aria-label={gt`Accounts shown`}
      value={[view.limitsScope]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "account" || value === "all") view.onLimitsScope(value);
      }}
    >
      <Toggle value="account">{gt`This account`}</Toggle>
      <Toggle value="all">{gt`All accounts`}</Toggle>
    </ToggleGroup>
  );
}

/** Every provider on the selected machines, as the report's own limits read and refresh them. */
export function UsageAllAccounts() {
  const view = useUsageConsole();
  return (
    <UsagePage
      selectedEnvironmentIds={view.environmentSelection}
      onSelectEnvironments={view.onSelectEnvironments}
    />
  );
}
