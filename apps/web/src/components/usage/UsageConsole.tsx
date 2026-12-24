import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { instanceHttpQuotas } from "@t3tools/shared/usageLimits";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  BookOpenIcon,
  ChartNoAxesColumnIcon,
  GitBranchIcon,
  MonitorIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProject, useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useThreadForPlan } from "../../state/threads";
import { useUsage } from "../../state/usage";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAppRouteModalStep } from "../AppRouteModal";
import { ProviderMark } from "../runs/RunArt";
import { runAttempts } from "../runs/runAttempts.logic";
import type { RunItem } from "../runs/types";
import { useRunResume } from "../runs/useRunResume";
import { AddProviderInstanceDialog } from "../settings/AddProviderInstanceDialog";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { providerViewSearch } from "../settings/UsageNavigation";
import { useCloseAppModal } from "../sidebar/mainAppLocation";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { UsageAccounts } from "./UsageAccounts";
import { isAccountAvailable, splitAccountsByUsage } from "./UsageAccounts.logic";
import { UsageAllowances } from "./UsageAllowances";
import { UsageContext } from "./UsageContext";
import { UsageFallback } from "./UsageFallback";
import { resolveEffortDisplayLabel, resolveModelDisplayName } from "./UsageFallback.logic";
import { UsageModels } from "./UsageModels";
import { UsagePage } from "./UsagePage";
import { UsageAccessQuestion, type UsageAccessPrompt } from "./UsageAccessDialog";
import { consoleAccounts } from "./consoleAccounts.logic";
import {
  UsageConsoleContext,
  type ConsoleTab,
  type ConsoleView,
  type LimitsScope,
  useUsageConsole,
} from "./consoleView";
import { readUsagePagePreferences, updateUsagePagePreferences } from "./usagePagePreferences";
import { METRIC_OPTIONS, resolveUsageShortcut, WINDOW_OPTIONS } from "./usageShortcuts";
import { useConsoleModel } from "./useConsoleModel";
import { useTodayWindow } from "./useTodayWindow";
import "./UsageConsole.css";

function UsageHeader({ id }: { id: string }) {
  const view = useUsageConsole();
  const gt = useGT();
  const locale = useLocale();
  const labels = {
    accounts: gt`Accounts`,
    models: gt`Models`,
    limits: gt`Limits`,
    context: gt`Context & cost`,
    fallback: gt`Stopped run`,
  };
  const tabs: ConsoleTab[] = ["accounts", "models", "limits", "context"];
  if (view.stopped || view.tab === "fallback") tabs.push("fallback");
  const onKey = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : event.key === "ArrowRight"
            ? (index + 1) % tabs.length
            : event.key === "ArrowLeft"
              ? (index + tabs.length - 1) % tabs.length
              : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const tab = tabs[next];
    if (tab) {
      document.getElementById(id + tab)?.focus();
      view.onTab(tab);
    }
  };
  const entry = view.active?.entry;
  const selection = view.selection;
  const limited = view.stopped?.limited && view.stopped.entry?.instanceId === entry?.instanceId;
  const model =
    selection && entry
      ? [
          resolveModelDisplayName(entry, selection),
          resolveEffortDisplayLabel(entry, selection.model, selection.options),
        ]
          .filter(Boolean)
          .join(" · ")
      : null;
  return (
    <header data-uc-bar="">
      <div data-uc-brand="">
        <BookOpenIcon size={17} aria-hidden />
        {gt`Usage`}
      </div>
      <div role="tablist" data-uc-tabs="" aria-label={gt`Usage`}>
        {tabs.map((tab, index) => (
          <button
            type="button"
            key={tab}
            id={id + tab}
            role="tab"
            data-uc-tab={tab}
            aria-selected={tab === view.tab}
            aria-controls={id + "panel-" + tab}
            tabIndex={tab === view.tab ? 0 : -1}
            onKeyDown={(event) => onKey(event, index)}
            onClick={() => view.onTab(tab)}
          >
            {labels[tab]}
          </button>
        ))}
      </div>
      <div data-uc-meta="">
        {view.project && (
          <SharedTooltipTrigger
            render={<div data-uc-breadcrumb="" tabIndex={0} />}
            label={[view.project, view.title].filter(Boolean).join(" / ")}
            side="bottom"
          >
            <span dir="auto">{view.project}</span>
            {view.title && <b dir="auto">{view.title}</b>}
          </SharedTooltipTrigger>
        )}
        <div>
          <MonitorIcon size={13} aria-hidden />
          <span>{view.machine}</span>
        </div>
        {view.branch && (
          <div data-uc-branch="">
            <GitBranchIcon size={12} aria-hidden />
            <span>{view.branch}</span>
          </div>
        )}
        {entry && (
          <button
            type="button"
            data-uc-model=""
            onClick={() => view.onTab(limited ? "fallback" : "models")}
          >
            <ProviderMark entry={entry} size={14} />
            <b>{entry.displayName}</b>
            {limited ? <span data-uc-limited="">{gt`Limit reached`}</span> : <span>{model}</span>}
          </button>
        )}
        <time>
          {new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(view.now)}
        </time>
      </div>
      <div data-uc-utilities="">
        <button type="button" aria-label={gt`Detailed usage report`} onClick={view.onReport}>
          <ChartNoAxesColumnIcon size={16} aria-hidden />
        </button>
        <button type="button" aria-label={gt`Close usage`} onClick={view.onClose}>
          <XIcon size={17} aria-hidden />
        </button>
      </div>
    </header>
  );
}

function useUsageScope(environmentId: EnvironmentId) {
  const router = useRouter();
  const href = useLocation({ select: (location) => location.href });
  const { scope, search } = useSettingsScope();
  const projectIds =
    scope.kind === "project" || scope.kind === "checkout"
      ? scope.members
          .filter((member) => member.environmentId === environmentId)
          .map((member) => member.id)
      : null;
  const isCurrent = useStableCallback(
    (projectId: ProjectId) =>
      router.latestLocation.href === href &&
      router.state.resolvedLocation?.href === href &&
      scope.environmentIds.includes(environmentId) &&
      (projectIds === null || projectIds.includes(projectId)),
  );
  return { search, projectIds, isCurrent };
}

function Recovery({ item }: { item: RunItem }) {
  const gt = useGT();
  const view = useUsageConsole();
  const { isCurrent } = useUsageScope(item.shell.environmentId);
  const { allowed, resume } = useRunResume(item, view.entries);
  const runId = item.current?.row.result?.runId;
  return (
    <UsageConsoleContext
      value={{
        ...view,
        // A compatible retry can cross accounts even when the normal model picker is locked.
        canSelect: allowed && !!runId,
        canResume: allowed && !!runId,
        onResume: async (choice, scope) => {
          if (!runId || !allowed || !isCurrent(item.shell.projectId))
            throw new Error(gt`This run can no longer be resumed here.`);
          await resume(choice, runId, scope === "run");
          view.onClose();
        },
      }}
    >
      <UsageFallback />
    </UsageConsoleContext>
  );
}

function ConsolePanels({
  prompts,
  status,
}: {
  readonly prompts: readonly UsageAccessPrompt[];
  /** Why this machine's usage cannot be read, or null when it can. */
  readonly status: string | null;
}) {
  const view = useUsageConsole();
  const id = useId();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      isCommandPaletteOpen() ||
      isModelPickerOpen()
    )
      return;
    const command = resolveUsageShortcut(event, keybindings);
    if (command === "usage.open") {
      event.preventDefault();
      event.stopPropagation();
      view.onClose();
      return;
    }
    const metric = METRIC_OPTIONS.find((item) => item.command === command);
    const period = WINDOW_OPTIONS.find((item) => item.command === command);
    if (!metric && !period) return;
    event.preventDefault();
    event.stopPropagation();
    if (metric?.value === "limits") {
      view.onTab("limits");
      return;
    }
    updateUsagePagePreferences({
      ...(metric ? { metric: metric.value } : {}),
      ...(period ? { windowDays: period.days } : {}),
    });
    view.onReport();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The existing usage shortcuts listen in the window capture phase.
  useEffect(() => {
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, []);
  const blocked = (tab: ConsoleTab): ReactNode => {
    if (status !== null)
      return (
        <div data-uc-disconnected="" role="status">
          {status}
        </div>
      );
    if (prompts.length === 0 || (tab !== "accounts" && tab !== "limits")) return null;
    return (
      <div className="h-full overflow-y-auto px-4">
        <UsageAccessQuestion prompts={prompts} />
      </div>
    );
  };
  return (
    <div data-uc-workspace="">
      <UsageHeader id={id} />
      {(["accounts", "models", "limits", "context", "fallback"] as const).map(
        (tab) =>
          (tab !== "fallback" || view.stopped || view.tab === "fallback") && (
            <div
              key={tab}
              data-uc-panel=""
              role="tabpanel"
              id={id + "panel-" + tab}
              aria-labelledby={id + tab}
              tabIndex={0}
              hidden={view.tab !== tab}
            >
              {view.tab === tab &&
                (tab === "limits" ? (
                  <UsageAllowances blocked={blocked(tab)} />
                ) : (
                  (blocked(tab) ??
                  (tab === "accounts" ? (
                    <UsageAccounts />
                  ) : tab === "models" ? (
                    <UsageModels />
                  ) : tab === "context" ? (
                    <UsageContext />
                  ) : view.stopped ? (
                    <Recovery item={view.stopped} />
                  ) : (
                    <UsageFallback />
                  )))
                ))}
            </div>
          ),
      )}
    </div>
  );
}

function ConsoleScope({
  initialInstanceId,
  environmentId,
  machine,
  target,
  tab,
  limitsChoice,
  onLimitsScope,
  environmentSelection,
  onSelectEnvironments,
  onTab,
  onReport,
  onClose,
}: Pick<
  ConsoleView,
  | "environmentId"
  | "machine"
  | "target"
  | "tab"
  | "onLimitsScope"
  | "environmentSelection"
  | "onSelectEnvironments"
  | "onTab"
  | "onReport"
  | "onClose"
> & {
  initialInstanceId: ProviderInstanceId | undefined;
  limitsChoice: LimitsScope | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [showAdd, setShowAdd] = useState(false);
  const [inspected, setInspected] = useState<ProviderInstanceId | null>(initialInstanceId ?? null);
  const [refreshing, setRefreshing] = useState(false);
  const [scope] = useState(() => new Set([environmentId]));
  const config = useServerConfigs().get(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId);
  const canAdd = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const { search, projectIds, isCurrent } = useUsageScope(environmentId);
  const originSession = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getDraftSession(target.draftId) : null,
  );
  const originRef = target?.kind === "server" ? target.threadRef : originSession?.promotedTo;
  const sameHost = originRef?.environmentId === environmentId ? originRef : null;
  const originShell = useQuietThreadShell(sameHost);
  const originProjection = useThreadForPlan(sameHost, (p) => p);
  const originProjectId =
    originShell?.projectId ??
    originProjection?.thread.projectId ??
    originSession?.projectId ??
    null;
  const accountProjectId =
    projectIds === null || (originProjectId && projectIds.includes(originProjectId))
      ? originProjectId
      : projectIds.length === 1
        ? projectIds[0]!
        : null;
  const entries = providerInstanceEntriesFor(providers ?? [], settings, accountProjectId);
  const model = useConsoleModel({
    environmentId,
    projectIds,
    target,
    shell: originShell,
    projection: originProjection,
    entries,
  });
  const resolved = model.resolvedTarget;
  const threadRef = resolved.kind === "server" ? resolved.threadRef : null;
  const shell = resolved.kind === "server" ? originShell : null;
  const projection = resolved.kind === "server" ? resolved.projection : null;
  const session = resolved.kind === "draft" ? resolved.draftSession : null;
  const projectId =
    resolved.kind === "server" || resolved.kind === "draft" ? resolved.projectId : null;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const now = Date.parse(useNowMinute() + ":00Z");
  const usage = useUsage(useTodayWindow(), scope);
  const environmentUsage = usage.selectedEnvironments[0];
  const summary = environmentUsage?.summary ?? null;
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const usageAccess = (id: ProviderInstanceId) => settings.providerInstances[id]?.usageAccess;
  const sources = config?.usageLimitSources ?? [];
  const accounts = consoleAccounts({
    entries,
    selection: model.selection,
    sources,
    summary,
    now,
    resolve: m,
    usageAccess,
  });
  const active =
    accounts.find((account) => account.entry.instanceId === model.selection?.instanceId) ?? null;
  const { withUsage, without: withoutUsage } = splitAccountsByUsage({
    accounts,
    summary,
    usageAccess,
    activeId: active?.entry.instanceId ?? null,
  });
  const selected =
    inspected === null
      ? (active ?? withUsage[0] ?? accounts[0] ?? null)
      : (accounts.find((account) => account.entry.instanceId === inspected) ?? null);
  const attempts =
    shell && projection && !shell.deletedAt && !shell.archivedAt
      ? runAttempts(shell, projection, null, entries, [])
      : [];
  const current = attempts.at(-1);
  const stopped =
    threadRef && shell && current && (current.limited || current.canResume)
      ? {
          key: scopedThreadKey(threadRef),
          shell,
          attempts,
          current,
          agent: current.row.agent,
          entry: current.row.entry,
          model: current.row.model,
          status: current.status,
          limited: current.limited,
          resetAt: current.resetAt,
          picked: false,
        }
      : null;
  const providerScope = { ...providerViewSearch(search), machine: environmentId };
  const openProviders = (instanceId?: ProviderInstanceId) =>
    void navigate({
      to: "/settings/providers",
      search: { ...providerScope, ...(instanceId ? { instanceId } : {}) },
    });
  const onSettings: ConsoleView["onSettings"] = (page, instanceId) => {
    if (page === "add") {
      if (canAdd) setShowAdd(true);
      return;
    }
    if (page === "providers") {
      openProviders(
        instanceId === undefined ? selected?.entry.instanceId : (instanceId ?? undefined),
      );
      return;
    }
    if (page === "projects") {
      void navigate({
        to: "/settings/projects",
        search: {
          ...providerScope,
          project:
            search.project ??
            (project
              ? deriveLogicalProjectKeyFromSettings(
                  project,
                  selectProjectGroupingSettings(settings),
                )
              : session?.logicalProjectKey),
        },
      });
      return;
    }
    void navigate({
      to: "/settings/providers",
      search: { ...providerScope, view: "limits" },
    });
  };
  const onRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void Promise.all([
      refreshUsageLimits(
        environmentId,
        () => refreshProviders({ environmentId, input: {} }),
        false,
      ),
      usage.refresh(),
    ])
      .catch(() => toastManager.add({ type: "error", title: gt`Could not refresh usage.` }))
      .finally(() => setRefreshing(false));
  };
  const readLimits = async (automatic: boolean) => {
    if (refreshing) return;
    const result = await refreshUsageLimits(
      environmentId,
      () => {
        setRefreshing(true);
        return refreshProviders({
          environmentId,
          input: { limitsOnly: true, fresh: !automatic },
        }).finally(() => setRefreshing(false));
      },
      automatic,
    );
    if (!automatic && result?._tag === "Failure" && !isAtomCommandInterrupted(result))
      toastManager.add({ type: "error", title: gt`Could not refresh usage.` });
  };
  const oldReadings = environmentUsage?.canReadDiagnostics
    ? accounts.filter((account) => account.stale && isAccountAvailable(account)).length
    : null;
  const readLimitsAgain = useEffectEvent(() => void readLimits(true));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server leaves healthy agents alone, so the open page asks for current limits, and again when readings get old
  useEffect(() => {
    if (oldReadings !== null) readLimitsAgain();
  }, [oldReadings]);
  const status = environmentUsage?.canReadDiagnostics
    ? null
    : (environmentUsage?.error ?? gt`Checking usage access`);
  if (status === null && inspected && !selected && providers !== undefined) {
    return (
      <div data-uc-disconnected="">
        <p>{gt`This account is no longer available on ${{ machine }}.`}</p>
        <button
          type="button"
          data-uc-style="secondary"
          onClick={() => {
            setInspected(null);
            onTab("accounts");
          }}
        >
          {gt`All accounts`}
        </button>
      </div>
    );
  }
  // HTTP quotas show only with all accounts, so a link to an account with nothing else opens those.
  const linkedToQuotasOnly =
    initialInstanceId !== undefined &&
    instanceHttpQuotas(initialInstanceId, sources).length > 0 &&
    accounts.find((account) => account.entry.instanceId === initialInstanceId)?.windows.length ===
      0;
  const value: ConsoleView = {
    tab,
    limitsScope: limitsChoice ?? (linkedToQuotasOnly ? "all" : "account"),
    onLimitsScope,
    environmentSelection,
    onSelectEnvironments,
    environmentId,
    machine,
    target: threadRef || session ? target : null,
    threadRef,
    shell,
    projection,
    project: project?.title ?? null,
    title: shell?.title ?? null,
    branch: shell?.branch ?? session?.branch ?? null,
    draft: model.draft,
    selection: model.selection,
    accounts,
    withUsage,
    withoutUsage,
    usageAccess,
    entries,
    active,
    selected,
    stopped,
    summary,
    now,
    refreshing: refreshing || (providers === undefined && config !== undefined),
    canAdd,
    canSelect: model.canSelect,
    modelBlockReason: model.blockReason,
    canResume: false,
    canScopeRun: config?.environment.capabilities.runScopedModel === true,
    onResume: async () => {
      throw new Error(gt`No stopped run`);
    },
    onSelectAccount: setInspected,
    onTab,
    onSettings,
    onReport,
    onRefresh,
    onRefreshLimits: () => void readLimits(false),
    onClose,
    onApplyModel: (selection) => {
      if (!projectId || !isCurrent(projectId))
        throw new Error(gt`The active chat changed. Reopen the console and try again.`);
      model.apply(selection);
      onClose();
    },
  };
  return (
    <UsageConsoleContext value={value}>
      <ConsolePanels
        status={status}
        prompts={(environmentUsage?.accessRequests ?? []).map(({ instanceId, driver }) => ({
          environmentId,
          environmentLabel: machine,
          instanceId,
          driver,
        }))}
      />
      {showAdd && (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={machine}
          onOpenChange={setShowAdd}
          onCreated={(instanceId) => {
            setShowAdd(false);
            setInspected(instanceId);
            openProviders(instanceId);
          }}
        />
      )}
    </UsageConsoleContext>
  );
}

export function UsageConsole({ instanceId }: { instanceId: ProviderInstanceId | undefined }) {
  const gt = useGT();
  const close = useCloseAppModal();
  const hash = useLocation({ select: (location) => location.hash });
  const [tab, setTab] = useState<ConsoleTab>(
    hash === "models" || hash === "context" || hash === "limits" || hash === "fallback"
      ? hash
      : "accounts",
  );
  const [report, setReport] = useState(hash === "report");
  // A link that names an account opens on that account, whatever was chosen last.
  const [limitsChoice, setLimitsChoice] = useState<LimitsScope | null>(() =>
    instanceId === undefined ? (readUsagePagePreferences().limitsScope ?? null) : null,
  );
  const chooseLimitsScope = (limitsScope: LimitsScope) => {
    setLimitsChoice(limitsScope);
    updateUsagePagePreferences({ limitsScope });
  };
  const { shownTarget } = useShownThreadRouteTarget();
  const draftEnvironment = useComposerDraftStore((store) =>
    shownTarget?.kind === "draft"
      ? store.getDraftSession(shownTarget.draftId)?.environmentId
      : null,
  );
  const { environment, connectedEnvironments, scope, search } = useSettingsScope();
  // The machines picked for the report and All accounts, until the settings scope itself changes.
  const scopeKey = JSON.stringify([search.machine, search.project, search.checkout]);
  const [picked, setPicked] = useState<{
    readonly scopeKey: string;
    readonly ids: ReadonlySet<EnvironmentId> | null;
  } | null>(null);
  if (picked && picked.scopeKey !== scopeKey) setPicked(null);
  const environmentSelection = picked
    ? picked.ids
    : scope.kind === "all"
      ? null
      : new Set(scope.environmentIds);
  const onSelectEnvironments = (ids: ReadonlySet<EnvironmentId> | null) =>
    setPicked({ scopeKey, ids });
  const shownId =
    shownTarget?.kind === "server" ? shownTarget.threadRef.environmentId : draftEnvironment;
  const selected =
    connectedEnvironments.find((env) => env.environmentId === shownId) ?? environment;
  const environmentId = selected?.environmentId;
  const back = () => setReport(false);
  useAppRouteModalStep(report ? gt`Usage` : null, back);
  if (report)
    return (
      <UsagePage
        onBack={back}
        onLimits={() => {
          setLimitsChoice("all");
          setTab("limits");
          back();
        }}
        selectedEnvironmentIds={environmentSelection}
        onSelectEnvironments={onSelectEnvironments}
      />
    );
  return (
    <div data-usage-console="">
      {environmentId && selected ? (
        <ConsoleScope
          key={environmentId}
          initialInstanceId={instanceId}
          environmentId={environmentId}
          machine={selected.label}
          target={shownId === environmentId ? shownTarget : null}
          tab={tab}
          limitsChoice={limitsChoice}
          onLimitsScope={chooseLimitsScope}
          environmentSelection={environmentSelection}
          onSelectEnvironments={onSelectEnvironments}
          onTab={setTab}
          onReport={() => setReport(true)}
          onClose={() => void close()}
        />
      ) : (
        <div data-uc-disconnected="">
          <p>{gt`Connect an environment to see usage.`}</p>
          <button type="button" data-uc-style="secondary" onClick={() => void close()}>
            {gt`Close`}
          </button>
        </div>
      )}
    </div>
  );
}
