import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationV2ThreadProjection,
  ProviderInstanceId,
  ProviderUsageAccess,
  ScopedThreadRef,
  ServerProviderUsageWindow,
  UsageSummary,
} from "@t3tools/contracts";
import { createContext, useContext } from "react";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ThreadRouteTarget } from "../../threadRoutes";
import type { RunItem, RetryChoice } from "../runs/types";

export type ConsoleTab = "accounts" | "models" | "limits" | "context" | "fallback";
export type LimitsScope = "account" | "all";
export interface ConsoleAccount {
  readonly entry: ProviderInstanceEntry;
  readonly plan: string | null;
  readonly billing: "subscription" | "metered" | "unknown";
  readonly auth: string;
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly primary: ServerProviderUsageWindow | null;
  readonly weekly: ServerProviderUsageWindow | null;
  readonly usedPercent: number | null;
  readonly checkedAt: string | null;
  readonly stale: boolean;
  readonly costUsd: number | null;
}
export interface ConsoleView {
  readonly tab: ConsoleTab;
  readonly limitsScope: LimitsScope;
  readonly onLimitsScope: (scope: LimitsScope) => void;
  /** The machines the report and All accounts show; null is every machine. */
  readonly environmentSelection: ReadonlySet<EnvironmentId> | null;
  readonly onSelectEnvironments: (ids: ReadonlySet<EnvironmentId> | null) => void;
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  readonly target: ThreadRouteTarget | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly shell: EnvironmentThreadShell | null;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly project: string | null;
  readonly title: string | null;
  readonly branch: string | null;
  readonly draft: string;
  readonly selection: ModelSelection | null;
  readonly accounts: readonly ConsoleAccount[];
  /** Every account is in one of these: listed by default, or behind "without usage". */
  readonly withUsage: readonly ConsoleAccount[];
  readonly withoutUsage: readonly ConsoleAccount[];
  readonly usageAccess: (id: ProviderInstanceId) => ProviderUsageAccess | undefined;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly active: ConsoleAccount | null;
  /** The account being inspected: the one picked, else the chat's, else the first with usage. */
  readonly selected: ConsoleAccount | null;
  readonly stopped: RunItem | null;
  readonly summary: UsageSummary | null;
  readonly now: number;
  readonly refreshing: boolean;
  readonly canSelect: boolean;
  readonly modelBlockReason: string | null;
  readonly canAdd: boolean;
  readonly canScopeRun: boolean;
  readonly canResume: boolean;
  readonly onResume: (choice: RetryChoice, scope: "run" | "chat") => Promise<void>;
  readonly onSelectAccount: (id: ProviderInstanceId | null) => void;
  readonly onTab: (tab: ConsoleTab) => void;
  /** "providers" opens the selected account unless given another one, or null for the whole list. */
  readonly onSettings: (
    page: "add" | "providers" | "limits" | "projects",
    instanceId?: ProviderInstanceId | null,
  ) => void;
  readonly onReport: () => void;
  readonly onRefresh: () => void;
  readonly onRefreshLimits: () => void;
  readonly onClose: () => void;
  readonly onApplyModel: (selection: ModelSelection) => void;
}
export const UsageConsoleContext = createContext<ConsoleView | null>(null);
export function useUsageConsole(): ConsoleView {
  const view = useContext(UsageConsoleContext);
  if (!view) throw new Error("Missing usage console");
  return view;
}
