import type { ProviderUsageAccess, ServerProviderUsageWindow } from "@t3tools/contracts";
import type { ConsoleAccount } from "../usage/consoleView";

// A cached report can survive a settings update revoking usage access.
export function sidebarAllowance(
  account: Pick<ConsoleAccount, "primary" | "weekly" | "stale">,
  access: ProviderUsageAccess | undefined,
  needsUsageAccess: boolean,
) {
  if (access === "denied") return { state: "off", windows: [] } as const;
  if (access !== "allowed" || needsUsageAccess)
    return { state: "permission", windows: [] } as const;
  if (account.stale) return { state: "stale", windows: [] } as const;
  const windows: ServerProviderUsageWindow[] = [];
  if (account.primary) windows.push(account.primary);
  if (account.weekly && account.weekly.id !== account.primary?.id) windows.push(account.weekly);
  return { state: windows.length ? "reported" : "unknown", windows } as const;
}
