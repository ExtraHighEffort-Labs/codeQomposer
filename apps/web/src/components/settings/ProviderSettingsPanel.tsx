import { RefreshIcon } from "~/components/ui/refresh-icon";
import "./ProviderSettingsPanel.css";
import {
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts";
import { useEnvironmentScope, readEnvironmentScope } from "../../state/session";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { connectionErrorText, connectionStatusTitle } from "@t3tools/client-runtime/connection";
import {
  errorDisplayMessage,
  safeErrorLogAttributes,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type AcpRegistryUrlAuthAction,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type ProjectId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  isProviderAvailable,
  resolveEnvironmentMachineKind,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Result from "effect/Result";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode, useContext } from "react";
import { flushSync } from "react-dom";
import { msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { type MessageResolver } from "../../i18n/messages";

import { environmentCatalog } from "../../connection/catalog";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
  useUpdateEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { ensureLocalApi } from "../../localApi";
import { useAppRouteModalStep } from "../AppRouteModal";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { cn } from "../../lib/utils";
import { resolveAppModelSelectionState } from "../../modelSelection";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../state/environments";
import {
  EMPTY_SERVER_PROVIDERS,
  latestProviderCheckedAt,
  providerLastCheckedAtAtom,
  providerManualRefreshStampAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { useEnvironmentSessionState } from "../../state/session";
import { useProjects } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import {
  isProviderSettingsUpdateCandidate,
  isProviderUpdateActive,
  type ProviderSettingsUpdateCandidate,
} from "../ProviderUpdateLaunchNotification.logic";
import { ProviderUpdatesAction } from "../ProviderUpdatesAction";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../ui/menu";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { AdvancedSettings } from "./AdvancedSettings";
import { useManagedPolicy } from "~/state/managedPolicy";
import { ExpandableText } from "./ExpandableText";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { ProviderInstanceCard, type ProviderAgentTab } from "./ProviderInstanceCard";
import { ProviderAllowance, useProviderAllowances } from "./ProviderSettingsPanelAllowance";
import { useSecretSources } from "./SecretSourceInput";
import { TextGeneratorsSettings } from "./TextGeneratorsSettings";
import { ProviderSetupSection } from "./ProviderSetupSection";
import { ProviderCliSignIn } from "./ProviderCliSignIn";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { CodexSetupSection, CodexManagedRuntimeFields } from "./CodexSetupSection";
import { withHostSupport } from "../../onboarding/providerSetupGuide";
import { managesAcpSessions } from "./AcpSessionManagementSection.logic";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { getProviderReinstallCommand } from "./providerStatus";
import { providerClients } from "./providerDriverMeta";
import { providerAuthLabel } from "./providerStatus";
import { providerViewSearch } from "./UsageNavigation";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { selectEnvironmentAxis } from "./settingsScopeAxis";
import { useSearchableSetting } from "./settingsSearch";
import {
  backgroundActivityOverrideSettings,
  buildProviderInstanceUpdatePatch,
  durationToSeconds,
  PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
} from "./SettingsPanels.logic";
import {
  PolicyTooltip,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import {
  buildProviderEnvironmentOptions,
  buildProviderInstanceOverridePatch,
  classifyProviderEnvironmentAccess,
  compareProviderEnvironmentBaseOrder,
  isProviderSettingsEnvironmentAvailable,
  matchesProviderQuery,
  type InstanceRow,
  providerInstanceRows,
  providerInstanceFieldsDropped,
  type ProviderEnvironmentAccess,
  type ProviderListFilter,
  providerListStanding,
  type ProviderOperateAccess,
  resolveRemoteOperateAccess,
  resolveSelectedProviderEnvironmentId,
  snapshotProviderList,
  splitProviderList,
} from "./ProviderSettingsPanel.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function providerInstanceName(instance: ProviderInstanceConfig): string {
  return (
    instance.displayName?.trim() ||
    providerClients.get(instance.driver)?.label ||
    String(instance.driver)
  );
}

async function confirmProviderInstanceRemoval(message: string): Promise<boolean> {
  const confirmed = await settlePromise(() =>
    ensureLocalApi().dialogs.confirm(message, { variant: "destructive" }),
  );
  return confirmed._tag === "Success" && confirmed.value;
}

function modelListChanges(current: ReadonlyArray<string>, next: ReadonlyArray<string>) {
  const currentSet = new Set(current);
  const nextSet = new Set(next.map((model) => model.trim()).filter(Boolean));
  return [...new Set([...currentSet, ...nextSet])]
    .filter((model) => currentSet.has(model) !== nextSet.has(model))
    .map((model) => ({ model, selected: nextSet.has(model) }));
}

function providerConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

const PROVIDER_SETTINGS = providerClients.definitions.map((definition) => ({
  provider: definition.driverKind,
  hasDefaultInstance: definition.hasDefaultInstance !== false,
}));

function configuredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

// Subscribe only in the label so checkedAt updates and manual refreshes do not rerender the panel.
function ProviderLastChecked({ environmentId }: { environmentId: EnvironmentId }) {
  const lastCheckedAt = useAtomValue(providerLastCheckedAtAtom(environmentId));
  const lastCheckedRelative = useRelativeTimeState(lastCheckedAt);
  const gt = useGT();

  if (lastCheckedRelative.status === "missing") {
    return null;
  }

  if (lastCheckedRelative.status === "invalid") {
    return (
      <span>
        <T>Last check unknown</T>
      </span>
    );
  }

  return (
    <span>
      {lastCheckedRelative.suffix ? (
        <T context="the time is an elapsed time such as 5m">
          Checked{" "}
          <span className="tabular-nums">
            <Var>{lastCheckedRelative.value}</Var>
          </span>{" "}
          ago
        </T>
      ) : (
        gt`Checked ${{ time: lastCheckedRelative.value }}`
      )}
    </span>
  );
}

function providerEnvironmentDetail(
  environment: EnvironmentPresentation,
  resolve: MessageResolver,
): string {
  if (environment.entry.target._tag === "PrimaryConnectionTarget")
    return resolve(msg("Primary device"));
  if (environment.relayManaged) return resolve(msg("Hosted relay"));
  if (environment.entry.target._tag === "SshConnectionTarget") return "SSH";
  if (isDesktopLocalConnectionTarget(environment.entry.target)) return resolve(msg("Local device"));
  return environment.displayUrl ?? resolve(msg("Remote device"));
}

/** Which machine's providers the page shows; a menu once there is more than one to choose. */
function ProviderMachinePicker({
  options,
  selectedId,
  onSelect,
}: {
  readonly options: readonly EnvironmentPresentation[];
  readonly selectedId: EnvironmentId | null | undefined;
  readonly onSelect: ((environmentId: EnvironmentId) => void) | undefined;
}) {
  const m = useMessages();
  const selected = options.find((environment) => environment.environmentId === selectedId);
  if (!selected) return null;
  const machineLabel = (environment: EnvironmentPresentation) => (
    <>
      <EnvironmentMachineIcon
        kind={resolveEnvironmentMachineKind(environment.serverConfig)}
        className="size-3.5 shrink-0"
        aria-hidden
      />
      <span className="s2-b01-elide">{environment.label}</span>
      {environment.connection.phase !== "connected" ? (
        <ConnectionStatusDot
          dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
          pingClassName={connectionPhasePingClassName(environment.connection.phase)}
        />
      ) : null}
    </>
  );
  if (onSelect === undefined || options.length < 2) {
    return (
      <span className="s2-b01-machine" data-machine-picker="">
        {machineLabel(selected)}
        <span className="sr-only">{connectionStatusTitle(selected.connection, m)}</span>
      </span>
    );
  }
  return (
    <Menu>
      <MenuTrigger render={<Button size="sm" variant="outline" data-machine-picker="" />}>
        <span className="sr-only">
          <T>Machine</T>{" "}
        </span>
        {machineLabel(selected)}
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={selected.environmentId}
          onValueChange={(next) => {
            const environment = options.find((option) => option.environmentId === next);
            if (environment) onSelect(environment.environmentId);
          }}
        >
          {options.map((environment) => (
            <MenuRadioItem key={environment.environmentId} value={environment.environmentId}>
              {machineLabel(environment)}
              <MenuItemDetail>
                {environment.connection.phase === "connected"
                  ? providerEnvironmentDetail(environment, m)
                  : connectionStatusTitle(environment.connection, m)}
              </MenuItemDetail>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** The page without a list of providers: what is missing, and the way to get it. */
function ProviderSettingsPlaceholder({
  machinePicker,
  title,
  description,
  loading = false,
  children,
}: {
  readonly machinePicker?: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly loading?: boolean;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsSection
      {...searchableSetting("providers")}
      title={gt({ context: "section of one environment's providers" })`Providers`}
      hideTitle
      variant="plain"
    >
      {machinePicker ? <div className="s2-b01-head">{machinePicker}</div> : null}
      <div className="mh-set-empty" role={loading ? "status" : undefined}>
        <h3>{title}</h3>
        <p>{description}</p>
        {children}
        {loading ? null : (
          <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
            <T>Open Connections</T>
          </Button>
        )}
      </div>
    </SettingsSection>
  );
}

function EnvironmentUnavailablePlaceholder({
  environment,
  access,
  machinePicker,
}: {
  readonly environment: EnvironmentPresentation;
  readonly access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>;
  readonly machinePicker?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const isLoading = access.kind === "loading";
  const title = isLoading
    ? gt`Loading provider settings`
    : access.kind === "error"
      ? gt`Could not connect to ${{ environment: environment.label }}`
      : gt`Reconnect ${{ environment: environment.label }} to set up its providers`;
  const description = isLoading
    ? access.reason === "permissions"
      ? gt`Checking what this session is allowed to change.`
      : gt`Waiting for ${{ environment: environment.label }}'s configuration.`
    : connectionStatusTitle(environment.connection, m);
  const error = isLoading ? null : connectionErrorText(environment.connection, m);
  // Wedged devices can remain here indefinitely; a spinner would continuously repaint.
  return (
    <ProviderSettingsPlaceholder
      machinePicker={machinePicker}
      title={title}
      description={description}
      loading={isLoading}
    >
      {!isLoading && environment.connection.phase !== "unsupported" ? (
        <Button
          size="sm"
          disabled={environment.connection.phase === "connecting"}
          onClick={() => void retryNow(environment.environmentId)}
        >
          <T>Reconnect</T>
        </Button>
      ) : null}
      {error ? (
        <ExpandableText
          key={environment.environmentId}
          text={error}
          className="w-full text-left font-mono text-xs leading-relaxed text-muted-foreground"
        />
      ) : null}
    </ProviderSettingsPlaceholder>
  );
}

interface ProviderSettingsTarget {
  readonly actions?: ReactNode;
  readonly environmentId?: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly scoped?: boolean;
  readonly environmentIds?: readonly EnvironmentId[];
  readonly projectIds?: readonly ProjectId[];
}

export function ProviderSettingsPanel({ actions, ...target }: ProviderSettingsTarget) {
  return (
    <SettingsPageContainer width="wide" actions={actions}>
      <ProviderSettingsPanelContent
        key={`${target.environmentId ?? ""}:${target.instanceId ?? ""}`}
        {...target}
      />
    </SettingsPageContainer>
  );
}

function ProviderSettingsPanelContent(target: ProviderSettingsTarget) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const searchTargetId = useSettingsSearchTargetId();
  const options = buildProviderEnvironmentOptions(
    environments,
    primaryEnvironmentId,
    target.environmentIds,
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    target.environmentId ?? primaryEnvironmentId,
  );
  const targetEnvironmentMissing =
    target.environmentId !== undefined &&
    selectedEnvironmentId === target.environmentId &&
    !options.some((environment) => environment.environmentId === target.environmentId);
  const effectiveEnvironmentId =
    target.scoped || targetEnvironmentMissing
      ? target.environmentId
      : resolveSelectedProviderEnvironmentId(options, selectedEnvironmentId, primaryEnvironmentId);
  const selectedEnvironment =
    options.find((environment) => environment.environmentId === effectiveEnvironmentId) ?? null;
  const selectedEnvironmentCanRenderSettings =
    selectedEnvironment !== null &&
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: selectedEnvironment.connection.phase,
      hasServerConfig: selectedEnvironment.serverConfig !== null,
    });
  const searchableEnvironmentId = options
    .filter((environment) =>
      isProviderSettingsEnvironmentAvailable({
        connectionPhase: environment.connection.phase,
        hasServerConfig: environment.serverConfig !== null,
      }),
    )
    .toSorted((left, right) =>
      compareProviderEnvironmentBaseOrder(left, right, primaryEnvironmentId),
    )[0]?.environmentId;
  let searchRedirectEnvironmentId: EnvironmentId | undefined;
  {
    if (
      !target.scoped &&
      (searchTargetId === searchableSetting("provider-health-check-interval").id ||
        searchTargetId === searchableSetting("provider-auto-update").id) &&
      !selectedEnvironmentCanRenderSettings &&
      searchableEnvironmentId !== undefined
    ) {
      searchRedirectEnvironmentId = searchableEnvironmentId;
    }
  }
  if (
    searchRedirectEnvironmentId !== undefined &&
    searchRedirectEnvironmentId !== selectedEnvironmentId
  ) {
    setSelectedEnvironmentId(searchRedirectEnvironmentId);
  }
  const scopeContext = useOptionalSettingsScope();
  const chooseMachine = target.scoped
    ? scopeContext &&
      ((environmentId: EnvironmentId) =>
        scopeContext.selectScope(selectEnvironmentAxis(scopeContext.search, environmentId)))
    : (environmentId: EnvironmentId) => setSelectedEnvironmentId(environmentId);
  const machinePicker =
    options.length > 0 ? (
      <ProviderMachinePicker
        options={options}
        selectedId={effectiveEnvironmentId}
        onSelect={chooseMachine ?? undefined}
      />
    ) : null;

  return (
    <>
      {targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          machinePicker={machinePicker}
          title={gt`This environment is not connected`}
          description={gt`Reconnect it to set up its providers, or choose another environment.`}
        />
      ) : null}
      {options.length === 0 && !targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          title={isReady ? gt`No environment is connected` : gt`Loading environments`}
          description={
            isReady
              ? gt`Connect one, then set up the providers it runs.`
              : gt`Looking for the machines this app can work on.`
          }
          loading={!isReady}
        />
      ) : null}

      {selectedEnvironment ? (
        <RemoteSessionGatedProviderSettings
          key={selectedEnvironment.environmentId}
          environment={selectedEnvironment}
          machinePicker={machinePicker}
          targetInstanceId={
            target.environmentId === undefined ||
            selectedEnvironment.environmentId === target.environmentId
              ? target.instanceId
              : undefined
          }
          projectIds={target.projectIds ?? []}
        />
      ) : null}
    </>
  );
}

function RemoteSessionGatedProviderSettings({
  environment,
  machinePicker,
  targetInstanceId,
  projectIds,
}: {
  readonly environment: EnvironmentPresentation;
  readonly machinePicker?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const sessionState = useEnvironmentSessionState(environment.environmentId);
  const operateAccess = resolveRemoteOperateAccess({
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });
  return (
    <AccessGatedProviderSettings
      environment={environment}
      operateAccess={operateAccess}
      machinePicker={machinePicker}
      targetInstanceId={targetInstanceId}
      projectIds={projectIds}
    />
  );
}

function AccessGatedProviderSettings({
  environment,
  operateAccess,
  machinePicker,
  targetInstanceId,
  projectIds,
}: {
  readonly environment: EnvironmentPresentation;
  readonly operateAccess: ProviderOperateAccess;
  readonly machinePicker?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess,
  });
  if (access.kind !== "editable" && access.kind !== "read-only") {
    return (
      <EnvironmentUnavailablePlaceholder
        environment={environment}
        access={access}
        machinePicker={machinePicker}
      />
    );
  }
  return (
    <EnvironmentProviderSettings
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      readOnly={access.kind === "read-only"}
      machinePicker={machinePicker}
      targetInstanceId={targetInstanceId}
      projectIds={projectIds}
    />
  );
}

const NO_PROJECT_IDS: readonly ProjectId[] = [];
const NO_FAVORITES: UnifiedSettings["favorites"] = [];

export function EnvironmentProviderSettings({
  environmentId,
  environmentLabel,
  readOnly = false,
  machinePicker,
  targetInstanceId,
  projectIds = NO_PROJECT_IDS,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly machinePicker?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds?: readonly ProjectId[];
  readonly readOnly?: boolean;
}) {
  const resolveNow = useMessages();
  const searchableSetting = useSearchableSetting();
  const searchTargetId = useSettingsSearchTargetId();
  const gt = useGT();
  const scope = useOptionalSettingsScope();
  const registry = useContext(RegistryContext);
  const settings = useEnvironmentSettings(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  // A policy that allows no provider leaves nothing to add.
  const canAddProvider =
    !readOnly && managedPolicy?.limits?.providers?.allowedDrivers?.length !== 0;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canRefreshProviders = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const updateModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);
  const toggleModelFavorite = useToggleEnvironmentModelFavorite(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const reportedProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const hostPlatform = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.platform,
  );
  const serverProviders = reportedProviders.map((provider) =>
    withHostSupport(provider, hostPlatform, resolveNow),
  );
  // Hide overrides on older servers that silently ignore providerInstances patches.
  const supportsProjectProviderOverrides = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.projectProviderInstanceOverrides === true,
  );
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const uninstallAcpRegistryManagedBinary = useAtomCommand(
    serverEnvironment.uninstallAcpRegistryManagedBinary,
    { reportFailure: false },
  );
  const acceptAcpRegistryUrlAuth = useAtomCommand(serverEnvironment.acceptAcpRegistryUrlAuth, {
    reportFailure: false,
  });
  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const [isAddInstanceDialogOpen, setIsAddInstanceDialogOpen] = useState(false);
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | null>(
    targetInstanceId ?? null,
  );
  const [updatingProviderInstanceIds, setUpdatingProviderInstanceIds] = useState<
    ReadonlySet<ProviderInstanceId>
  >(() => new Set());
  // The cards give way to the provider that was picked, or to the provider preferences.
  const [detailOpen, setDetailOpen] = useState(targetInstanceId !== undefined);
  const [selectedTab, setSelectedTab] = useState<ProviderAgentTab>("overview");
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ProviderListFilter>("all");
  const [seenSearchTargetId, setSeenSearchTargetId] = useState<string | null>(null);
  if (seenSearchTargetId !== searchTargetId) {
    setSeenSearchTargetId(searchTargetId);
    // The sections below are out of the way while a provider is open, so a search jump closes it.
    if (searchTargetId !== null && searchTargetId !== searchableSetting("providers").id) {
      setDetailOpen(false);
      setPreferencesOpen(searchTargetId === searchableSetting("provider-auto-update").id);
    }
  }
  const navRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const preferencesButtonRef = useRef<HTMLButtonElement>(null);
  const refreshingRef = useRef(false);
  const updatingInstanceIdsRef = useRef<Set<ProviderInstanceId>>(new Set());

  const acceptUrlAuthentication = useStableCallback(
    (instanceId: ProviderInstanceId, action: AcpRegistryUrlAuthAction) => {
      void acceptAcpRegistryUrlAuth({
        environmentId,
        input: { instanceId, elicitationId: action.elicitationId },
      }).then((result) => {
        if (result._tag === "Success" && !result.value.accepted) {
          toastManager.add({
            type: "warning",
            title: gt`Authentication request expired`,
            description: gt`Refresh the provider and start the authentication flow again.`,
          });
          return;
        }
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: gt`Could not continue authentication`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, resolveNow) ?? error.message)
                : gt`The authentication request expired.`,
          });
        }
      });
    },
  );

  const visibleProviderSettings = PROVIDER_SETTINGS.filter(
    (providerSettings) =>
      providerSettings.provider !== "cursor" ||
      serverProviders.some(
        (provider) =>
          provider.instanceId === defaultInstanceIdForDriver(ProviderDriverKind.make("cursor")),
      ),
  );
  const resolvedBackgroundActivity = resolveServerBackgroundActivitySettings(settings);
  const providerHealthPreset = getBackgroundActivityPresetSettings(
    resolvedBackgroundActivity.profile,
  ).providerHealthRefreshInterval;
  const providerHealthRefreshIntervalSeconds = durationToSeconds(
    resolvedBackgroundActivity.providerHealthRefreshInterval,
  );
  const defaultProviderHealthRefreshIntervalSeconds = durationToSeconds(providerHealthPreset);

  /** Checks every provider, or only one. Resolves to whether the check finished. */
  const refreshProviders = useStableCallback(async (instanceId?: ProviderInstanceId) => {
    if (refreshingRef.current || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
      return false;
    refreshingRef.current = true;
    setIsRefreshingProviders(true);
    const refreshedEnvironmentId = environmentId;
    const result = await refreshServerProviders({
      environmentId: refreshedEnvironmentId,
      input: { ...(instanceId && { instanceId }), refreshModels: true, reloadSecrets: true },
    });
    refreshingRef.current = false;
    setIsRefreshingProviders(false);
    if (result._tag === "Success") {
      if (instanceId === undefined) {
        const serverCheckedAt = latestProviderCheckedAt(
          registry.get(serverEnvironment.providersValueAtom(refreshedEnvironmentId)) ??
            EMPTY_SERVER_PROVIDERS,
        );
        registry.set(providerManualRefreshStampAtom(refreshedEnvironmentId), {
          refreshedAt: new Date().toISOString(),
          serverCheckedAt,
        });
      }
    } else if (!isAtomCommandInterrupted(result)) {
      console.warn("Failed to refresh providers", {
        operation: "refresh-providers",
        environmentId: refreshedEnvironmentId,
        ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
      });
    }
    return result._tag === "Success";
  });

  const runProviderUpdate = useStableCallback(
    async (
      candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
      targetVersion?: string,
    ) => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      // Guard re-entry with a ref; deferred state updates cannot gate dispatch.
      if (updatingInstanceIdsRef.current.has(candidate.instanceId)) {
        return;
      }
      updatingInstanceIdsRef.current.add(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => new Set(previous).add(candidate.instanceId));

      const result = await updateProvider({
        environmentId,
        input: {
          provider: candidate.driver,
          instanceId: candidate.instanceId,
          ...(targetVersion ? { targetVersion } : {}),
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update ${{ provider: PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver }}`,
            description:
              error instanceof Error
                ? (errorDisplayMessage(error, resolveNow) ?? error.message)
                : gt`The provider update command could not be started.`,
          }),
        );
      }
      updatingInstanceIdsRef.current.delete(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => {
        if (!previous.has(candidate.instanceId)) {
          return previous;
        }
        const next = new Set(previous);
        next.delete(candidate.instanceId);
        return next;
      });
    },
  );

  const rows = providerInstanceRows(
    visibleProviderSettings,
    settings.providerInstances,
    detailOpen && selectedInstanceId === targetInstanceId ? targetInstanceId : undefined,
  );

  const targetInstanceMissing =
    targetInstanceId !== undefined &&
    selectedInstanceId === targetInstanceId &&
    !rows.some((row) => row.instanceId === targetInstanceId);
  const representativeProjectId = projectIds[0];
  const allowances = useProviderAllowances(
    environmentId,
    serverProviders,
    settings,
    representativeProjectId ?? null,
  );
  const allowanceFor = (row: InstanceRow) => (
    <ProviderAllowance allowance={allowances.result.get(row.instanceId)} now={allowances.now} />
  );
  const showProjectOverride =
    representativeProjectId !== undefined && supportsProjectProviderOverrides;
  const isOn = (row: InstanceRow) =>
    showProjectOverride
      ? resolveProjectProviderInstanceEnabled(settings, representativeProjectId, row.instanceId)
      : resolveProviderInstanceEnabled(row.explicitInstance ?? { driver: row.driver });
  const listScope = projectIds.join(" ");
  const readList = () =>
    snapshotProviderList(
      listScope,
      rows.map((row) => ({ instanceId: row.instanceId, on: isOn(row) })),
    );
  const [storedList, setStoredList] = useState(readList);
  const list = storedList.scope === listScope ? storedList : readList();
  if (list !== storedList) setStoredList(list);
  const { main, more } = splitProviderList(rows, list);
  const selectedRow =
    rows.find((row) => row.instanceId === selectedInstanceId) ??
    (targetInstanceMissing ? null : (main[0] ?? null));
  const selectInstance = useStableCallback(
    (instanceId: ProviderInstanceId, tab: ProviderAgentTab = "overview", focus?: "name") => {
      flushSync(() => {
        setSelectedInstanceId(instanceId);
        setSelectedTab(tab);
        setDetailOpen(true);
        setPreferencesOpen(false);
      });
      const field =
        focus === "name"
          ? detailRef.current?.querySelector<HTMLElement>(
              `#${CSS.escape(`provider-instance-${instanceId}-display-name`)}`,
            )
          : null;
      (field ?? detailRef.current?.querySelector<HTMLElement>("h2[tabindex]"))?.focus();
    },
  );
  const closeDetail = () => {
    const returning = preferencesOpen ? null : selectedRow?.instanceId;
    flushSync(() => {
      setDetailOpen(false);
      setPreferencesOpen(false);
    });
    const card =
      returning === undefined || returning === null
        ? null
        : navRef.current?.querySelector<HTMLElement>(
            `[data-instance="${CSS.escape(String(returning))}"] .s2-b01-cardname`,
          );
    (card ?? (returning === null ? preferencesButtonRef.current : searchRef.current))?.focus();
  };
  const openPreferences = () => {
    flushSync(() => setPreferencesOpen(true));
    detailRef.current?.querySelector<HTMLElement>("h2[tabindex]")?.focus();
  };

  const persistInstance = async (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
    textGenerationModelSelection?: Parameters<
      typeof buildProviderInstanceUpdatePatch
    >[0]["textGenerationModelSelection"],
  ) => {
    const { providerInstances: _providerInstances, ...patch } = buildProviderInstanceUpdatePatch({
      settings,
      instanceId,
      instance: next,
      textGenerationModelSelection,
    });
    const result = await persistProviderInstance(
      { operation: "upsert", instanceId, instance: next },
      patch,
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update provider instance`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
      return false;
    }
    if (
      result._tag === "Success" &&
      providerInstanceFieldsDropped(next, result.value.providerInstances?.[instanceId])
    ) {
      toastManager.add({
        type: "error",
        title: gt`Could not update provider instance`,
        description: gt`This environment does not support this setting. Update codeQomposer on it.`,
      });
      return false;
    }
    return result._tag !== "Failure";
  };

  const updateInstance = useStableCallback(
    (
      instanceId: ProviderInstanceId,
      previous: ProviderInstanceConfig,
      next: ProviderInstanceConfig,
    ) => {
      const isDisabling = next.enabled === false && resolveProviderInstanceEnabled(previous);
      const shouldClearTextGen =
        isDisabling &&
        resolveAppModelSelectionState(settings, serverProviders).instanceId === instanceId &&
        readEnvironmentScope(environmentId, AuthSettingsWriteScope);
      return persistInstance(
        instanceId,
        next,
        shouldClearTextGen ? DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection : undefined,
      );
    },
  );

  const enableInstance = useStableCallback(
    (instanceId: ProviderInstanceId, next: ProviderInstanceConfig) =>
      persistInstance(instanceId, next),
  );

  const finishRemoval = useStableCallback((instanceId: ProviderInstanceId) => {
    if (preferencesOpen || (detailOpen && selectedInstanceId !== instanceId)) return;
    flushSync(() => {
      setDetailOpen(false);
      setSelectedInstanceId(null);
    });
    searchRef.current?.focus();
  });

  const deleteInstance = useStableCallback(
    async (
      instanceId: ProviderInstanceId,
      instance: ProviderInstanceConfig,
      isBuiltIn: boolean,
    ) => {
      if (readOnly) return;
      const agentId =
        instance.driver === "acpRegistry" &&
        providerConfigString(instance.config, "source") !== "local"
          ? providerConfigString(instance.config, "agentId")
          : null;
      const provider = providerInstanceName(instance);
      const question = isBuiltIn
        ? gt`Remove the setup for ${{ provider }} on ${{ environment: environmentLabel }}?`
        : gt`Remove ${{ provider }} from ${{ environment: environmentLabel }}?`;
      const confirmed = await confirmProviderInstanceRemoval(
        [
          question,
          isBuiltIn
            ? gt`This clears the saved settings and turns off the built-in provider by default. You can turn it back on in Providers & models.`
            : gt`This removes the provider and its saved settings for all projects on this device. You can add it again in Providers & models.`,
          gt`Your chats and external accounts are kept.`,
          agentId
            ? gt`Downloaded agent files will be removed if no other provider uses them.`
            : null,
        ]
          .filter(Boolean)
          .join("\n"),
      );
      if (!confirmed || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      // Removing a built-in entry would turn its default account back on.
      const updateResult = await persistProviderInstance(
        isBuiltIn
          ? {
              operation: "upsert",
              instanceId,
              instance: { driver: instance.driver, enabled: false },
            }
          : { operation: "remove", instanceId },
      );
      if (updateResult._tag === "Failure") {
        if (isAtomCommandInterrupted(updateResult)) return;
        const error = squashAtomCommandFailure(updateResult);
        toastManager.add({
          type: "error",
          title: gt`Could not delete provider instance`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt`The settings update failed.`,
        });
        return;
      }

      finishRemoval(instanceId);
      if (agentId === null) return;

      // Concurrent removals race client snapshots; let the server decide whether the agent remains in use.
      const uninstallResult = await uninstallAcpRegistryManagedBinary({
        environmentId,
        input: { agentId },
      });
      if (uninstallResult._tag === "Failure" && !isAtomCommandInterrupted(uninstallResult)) {
        const error = squashAtomCommandFailure(uninstallResult);
        toastManager.add({
          type: "warning",
          title: gt`Provider deleted, but managed files remain`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt`Managed binary cleanup failed.`,
        });
      }
    },
  );

  const resetDefaultInstance = useStableCallback(async (driverKind: ProviderDriverKind) => {
    const instanceId = defaultInstanceIdForDriver(driverKind);
    const instance = settings.providerInstances?.[instanceId] ?? { driver: driverKind };
    const confirmed = await confirmProviderInstanceRemoval(
      gt`Reset ${{ provider: providerInstanceName(instance) }} on ${{ environment: environmentLabel }}? This clears the saved settings and turns on the built-in provider. Your chats and external accounts are kept.`,
    );
    if (!confirmed || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    const result = await persistProviderInstance({ operation: "remove", instanceId });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not reset provider instance`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
    }
  });

  const writeProjectOverride = useStableCallback(
    (instanceId: ProviderInstanceId, next: boolean | undefined) => {
      updateSettings(buildProviderInstanceOverridePatch(settings, projectIds, instanceId, next));
    },
  );

  const stableUpdateModelPreferences = useStableCallback(updateModelPreferences);
  const stableToggleModelFavorite = useStableCallback(toggleModelFavorite);
  const actions: ProviderInstanceRowActions = {
    acceptUrlAuthentication,
    runProviderUpdate,
    updateInstance,
    enableInstance,
    deleteInstance,
    resetDefaultInstance,
    writeProjectOverride,
    updateModelPreferences: stableUpdateModelPreferences,
    toggleModelFavorite: stableToggleModelFavorite,
    selectInstance,
    checkAgain: refreshProviders,
  };
  // resolveModelPreferences falls back to a fresh `[]`; keep it stable for the rows.
  const favorites = settings.favorites.length > 0 ? settings.favorites : NO_FAVORITES;

  const renderProviderInstance = (
    row: InstanceRow,
    mode: "list" | "editor",
    compact: boolean = false,
  ) => {
    return (
      <ProviderInstanceRow
        key={row.instanceId}
        allowance={mode === "list" ? allowanceFor(row) : null}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={row.instanceId}
        driver={row.driver}
        explicitInstance={row.explicitInstance}
        isBuiltIn={row.isBuiltIn}
        mode={mode}
        compact={compact}
        selected={mode === "list" && selectedRow?.instanceId === row.instanceId}
        readOnly={readOnly}
        canWriteSettings={canWriteSettings}
        canCheck={canRefreshProviders}
        isChecking={isRefreshingProviders}
        liveProvider={serverProviders.find((candidate) => candidate.instanceId === row.instanceId)}
        isUpdateDispatching={updatingProviderInstanceIds.has(row.instanceId)}
        showProjectOverride={showProjectOverride}
        projectOverrideValue={
          showProjectOverride
            ? settings.projectSettingsOverrides[representativeProjectId]?.providerInstances?.[
                row.instanceId
              ]?.enabled
            : undefined
        }
        projectOverrideEffectiveEnabled={
          showProjectOverride
            ? resolveProjectProviderInstanceEnabled(
                settings,
                representativeProjectId,
                row.instanceId,
              )
            : false
        }
        modelPreferences={settings.providerModelPreferences?.[row.instanceId]}
        favorites={favorites}
        actions={actions}
        tab={selectedTab}
        onTabChange={setSelectedTab}
      />
    );
  };

  const addProvider = canAddProvider ? (
    <Button size="sm" variant="you" onClick={() => setIsAddInstanceDialogOpen(true)}>
      <PlusIcon />
      <T>Add provider</T>
    </Button>
  ) : null;

  const liveProviderFor = (row: InstanceRow) =>
    serverProviders.find((candidate) => candidate.instanceId === row.instanceId);
  const standingFor = (row: InstanceRow) =>
    providerListStanding({ enabled: isOn(row), provider: liveProviderFor(row) });
  const ordered = [...main, ...more];
  const attentionCount = ordered.filter((row) => standingFor(row) === "attention").length;
  const shown = ordered.filter((row) => {
    if (filter !== "all" && standingFor(row) !== filter) return false;
    const live = liveProviderFor(row);
    return matchesProviderQuery(query, [
      row.explicitInstance?.displayName,
      providerClients.get(row.driver)?.label,
      String(row.driver),
      String(row.instanceId),
      live ? providerAuthLabel(live.auth) : null,
      live?.auth.email,
      ...(live?.models.flatMap((model) => [model.name, model.slug]) ?? []),
    ]);
  });
  const groups = new Map<ProviderDriverKind, InstanceRow[]>();
  for (const row of shown) {
    const accounts = groups.get(row.driver);
    if (accounts) accounts.push(row);
    else groups.set(row.driver, [row]);
  }
  const view = preferencesOpen ? "preferences" : detailOpen ? "detail" : "list";
  useAppRouteModalStep(view === "list" ? null : gt`All providers`, closeDetail);
  const filters: ReadonlyArray<readonly [ProviderListFilter, string]> = [
    ["all", gt({ context: "provider status filter" })`All`],
    ["ready", gt({ context: "provider status filter" })`Ready`],
    ["attention", gt({ context: "provider status filter" })`Needs attention`],
  ];
  const clearListFilters = () => {
    setQuery("");
    setFilter("all");
    searchRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement;
    // Portaled popups still bubble through React; they handle their own keys.
    if (
      target.closest(
        "[role=dialog]:not([data-app-modal]),[role=alertdialog],[role=menu],[role=listbox],[data-slot=popover-popup]",
      )
    )
      return;
    if (event.key === "Escape" && target === searchRef.current && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      return;
    }
    const typing = target.closest("input,textarea,select,[contenteditable=true]");
    if (
      event.key === "Escape" &&
      view !== "list" &&
      !typing &&
      !target.closest("[data-app-modal]")
    ) {
      event.preventDefault();
      closeDetail();
      return;
    }
    if (event.key === "/" && view === "list" && !typing && searchRef.current) {
      event.preventDefault();
      searchRef.current.focus();
    }
  };
  const machineName = (
    <span className="s2-b01-machine">{gt`On ${{ environment: environmentLabel }}`}</span>
  );

  return (
    <>
      <SettingsSection
        {...searchableSetting("providers")}
        title={gt`Providers on ${{ environment: environmentLabel }}`}
        hideTitle
        variant="plain"
      >
        <div className="s2-b01" data-stage2="B01" data-view={view} onKeyDown={onKeyDown}>
          {view === "list" ? (
            <>
              <div className="s2-b01-head">
                {machinePicker}
                <span className="s2-b01-grow" />
                {addProvider}
              </div>
              <div className="s2-b01-toolbar">
                <div className="s2-b01-search">
                  <SearchIcon aria-hidden className="size-3.5 shrink-0" />
                  <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    aria-label={gt`Find provider or account`}
                    placeholder={gt`Find provider or account`}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {query ? (
                    <button
                      type="button"
                      className="s2-b01-clear"
                      aria-label={gt`Clear search`}
                      onClick={() => {
                        setQuery("");
                        searchRef.current?.focus();
                      }}
                    >
                      <XIcon aria-hidden className="size-3.5" />
                    </button>
                  ) : (
                    <kbd aria-hidden>/</kbd>
                  )}
                </div>
                <div className="s2-b01-filters" role="group" aria-label={gt`Provider status`}>
                  {filters.map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={filter === key}
                      onClick={() => setFilter(key)}
                    >
                      {label}
                      {key === "attention" && attentionCount > 0 ? (
                        <span className="s2-b01-count">{attentionCount}</span>
                      ) : null}
                    </button>
                  ))}
                </div>
                <div className="s2-b01-tools">
                  <ProviderUpdatesAction />
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="sm"
                        variant="ghost-muted"
                        disabled={isRefreshingProviders || !canRefreshProviders}
                        aria-busy={isRefreshingProviders}
                        onClick={() => void refreshProviders()}
                      >
                        <RefreshIcon refreshing={isRefreshingProviders} />
                        <span className="sr-only">
                          <T>Refresh provider status</T>
                        </span>
                        <span className="mh-set-agent-checked">
                          {isRefreshingProviders ? (
                            gt`Checking providers`
                          ) : (
                            <ProviderLastChecked environmentId={environmentId} />
                          )}
                        </span>
                      </Button>
                    }
                    label={<T>Refresh provider status</T>}
                  />
                  <SharedTooltipTrigger
                    render={
                      <Button
                        ref={preferencesButtonRef}
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt`Provider preferences`}
                        onClick={openPreferences}
                      >
                        <SlidersHorizontalIcon aria-hidden />
                      </Button>
                    }
                    label={<T>Provider preferences</T>}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="s2-b01-line">
              <button type="button" className="s2-b01-back" onClick={closeDetail}>
                <ArrowLeftIcon aria-hidden className="size-3.5" />
                <T>All providers</T>
              </button>
              <span className="s2-b01-grow" />
              {machineName}
            </div>
          )}

          {readOnly ? (
            <p className="s2-b01-message" data-tone="warn" role="status">
              <LockIcon aria-hidden className="size-3.5 shrink-0" />
              {gt`This session can look at ${{ environment: environmentLabel }}'s providers but not change their settings.`}
            </p>
          ) : null}
          {isRefreshingProviders && view === "list" ? (
            <p className="sr-only" role="status">
              {gt`Checking providers`}
            </p>
          ) : null}

          {view === "preferences" ? (
            <div ref={detailRef} className="s2-b01-page">
              <ProviderPreferences
                environmentId={environmentId}
                environmentLabel={environmentLabel}
                disabled={readOnly || !canWriteSettings}
                canManageProviders={!readOnly && canManageProviders}
                settings={settings}
                updateSettings={updateSettings}
              />
            </div>
          ) : view === "detail" ? (
            <div data-provider-detail ref={detailRef}>
              {selectedRow ? (
                <div data-cq-account-detail="">
                  <aside data-cq-account-summary="">
                    <h3>
                      {providerInstanceName(
                        selectedRow.explicitInstance ?? { driver: selectedRow.driver },
                      )}
                    </h3>
                    {allowanceFor(selectedRow)}
                    <Link
                      to="/settings/providers"
                      search={{
                        ...providerViewSearch(scope?.search ?? {}, "usage"),
                        machine: environmentId,
                        instanceId: selectedRow.instanceId,
                      }}
                      hash="limits"
                    >
                      <T>Usage &amp; limits</T>
                    </Link>
                  </aside>
                  {renderProviderInstance(selectedRow, "editor")}
                </div>
              ) : (
                <div className="mh-set-empty">
                  <h3>
                    <T>Provider not found</T>
                  </h3>
                  <p>
                    <T>This provider instance is no longer available on this device.</T>
                  </p>
                  <Button size="sm" variant="outline" onClick={closeDetail}>
                    <T>All providers</T>
                  </Button>
                </div>
              )}
            </div>
          ) : rows.length === 0 ? (
            <div className="mh-set-empty">
              <h3>
                <T>No providers yet</T>
              </h3>
              <p>
                {canAddProvider
                  ? gt`Add the agent you want to work with, such as Codex or Claude.`
                  : gt`This environment does not offer any provider to this session.`}
              </p>
              {addProvider}
            </div>
          ) : shown.length === 0 ? (
            <div className="mh-set-empty">
              <h3>
                {query
                  ? gt`No matching providers`
                  : filter === "attention"
                    ? gt`Nothing needs attention`
                    : gt`No ready providers`}
              </h3>
              <p>
                {query
                  ? gt`Try a provider name, account or model.`
                  : gt`Change the filter to see all providers.`}
              </p>
              <Button size="sm" variant="outline" onClick={clearListFilters}>
                <T>Show all</T>
              </Button>
            </div>
          ) : (
            <div ref={navRef}>
              <ul
                data-cq-provider-groups=""
                aria-label={gt`Providers on ${{ environment: environmentLabel }}`}
              >
                {Array.from(groups, ([driver, accounts]) => (
                  <li key={driver}>
                    <header>
                      <h2>{providerClients.get(driver)?.label ?? driver}</h2>
                      <span>
                        {gt`${plural(
                          { count: accounts.length },
                          {
                            one: part`${{ count: accounts.length }} account`,
                            other: part`${{ count: accounts.length }} accounts`,
                          },
                        )}`}
                      </span>
                    </header>
                    <ul>
                      {accounts.map((row) =>
                        renderProviderInstance(row, "list", more.includes(row)),
                      )}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </SettingsSection>

      {/* The server drops text generators under a provider allow-list. */}
      {view === "list" && managedPolicy?.limits?.providers?.allowedDrivers === undefined ? (
        <TextGeneratorsSettings
          key={`text-generators:${environmentId}`}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          providers={serverProviders}
          readOnly={readOnly}
        />
      ) : null}

      <SettingsSection title={gt`Status checks`} hideTitle hidden={view !== "list"}>
        <AdvancedSettings targetIds={[searchableSetting("provider-health-check-interval").id]}>
          <SettingsRow
            id={searchableSetting("provider-health-check-interval").id}
            title={
              <span className="inline-flex items-center gap-1.5">
                {searchableSetting("provider-health-check-interval").title}
                <PolicyTooltip>
                  {gt`Background activity, in Advanced, decides whether a check may run when its time comes. A custom interval shows there as Custom.`}
                </PolicyTooltip>
              </span>
            }
            description={gt`How often to check provider status, versions and models in the background. Set to 0 to stop.`}
            resetAction={
              providerHealthRefreshIntervalSeconds !==
              defaultProviderHealthRefreshIntervalSeconds ? (
                <span
                  inert={!canWriteSettings}
                  className={!canWriteSettings ? "opacity-50" : undefined}
                >
                  <SettingResetButton
                    ariaLabel={gt`Reset provider health check interval to default`}
                    onClick={() =>
                      updateSettings(
                        backgroundActivityOverrideSettings(
                          settings.backgroundActivity,
                          resolvedBackgroundActivity,
                          { providerHealthRefreshInterval: undefined },
                        ),
                      )
                    }
                  />
                </span>
              ) : null
            }
            control={
              <div
                inert={!canWriteSettings}
                aria-disabled={!canWriteSettings || undefined}
                className={cn(
                  "flex shrink-0 items-center gap-2",
                  !canWriteSettings && "opacity-50 select-none",
                )}
              >
                <IntervalSecondsField
                  labels={{
                    decrease: gt`Decrease provider health check interval`,
                    input: gt`Provider health check interval in seconds`,
                    increase: gt`Increase provider health check interval`,
                  }}
                  value={providerHealthRefreshIntervalSeconds}
                  min={0}
                  step={PROVIDER_HEALTH_INTERVAL_STEP_SECONDS}
                  onCommit={(seconds, options) =>
                    updateSettings(
                      backgroundActivityOverrideSettings(
                        settings.backgroundActivity,
                        resolvedBackgroundActivity,
                        { providerHealthRefreshInterval: Duration.seconds(seconds) },
                      ),
                      options,
                    )
                  }
                />
                <span className="text-xs text-muted-foreground">
                  <T>seconds</T>
                </span>
              </div>
            }
          />
        </AdvancedSettings>
      </SettingsSection>

      {isAddInstanceDialogOpen && !readOnly ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          onOpenChange={setIsAddInstanceDialogOpen}
          onOpenAccountSettings={(instanceId) => selectInstance(instanceId, "overview")}
          onCreated={(instanceId) => {
            setSelectedInstanceId(instanceId);
            setSelectedTab("overview");
            setPreferencesOpen(false);
            setDetailOpen(true);
          }}
        />
      ) : null}
    </>
  );
}

/** The machine-wide choices behind the list: agent updates and resuming conversations. */
function ProviderPreferences({
  environmentId,
  environmentLabel,
  disabled,
  canManageProviders,
  settings,
  updateSettings,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly disabled: boolean;
  readonly canManageProviders: boolean;
  readonly settings: UnifiedSettings;
  readonly updateSettings: ReturnType<typeof useUpdateEnvironmentSettings>;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const rows = [
    {
      key: "enableProviderUpdateChecks",
      disabled,
      title: gt`Check for provider updates`,
      description: gt`Looks for newer versions of the agent CLIs you have, and for new models. When off, new models may not appear.`,
      value: settings.enableProviderUpdateChecks,
      save: (next: boolean) => updateSettings({ enableProviderUpdateChecks: next }),
    },
    {
      ...searchableSetting("provider-auto-update"),
      key: "autoUpdateProviders",
      disabled: !canManageProviders,
      description: gt`Installs newer agent CLIs when no agent is working. Needs the update check above. Pinned or manually installed CLIs are left alone.`,
      value: settings.autoUpdateProviders,
      save: (next: boolean) => updateSettings({ autoUpdateProviders: next }),
    },
    {
      key: "continueThreadsAfterServerUpdate",
      disabled,
      title: gt`Resume interrupted conversations`,
      description: gt`Resumes interrupted conversations by itself after an update, a crash or a restart.`,
      value: settings.continueThreadsAfterServerUpdate,
      save: (next: boolean) => updateSettings({ continueThreadsAfterServerUpdate: next }),
    },
  ] as const;
  return (
    <>
      <header className="s2-b01-detailhead">
        <div className="s2-b01-grow">
          <h2 tabIndex={-1}>
            <T>Provider preferences</T>
          </h2>
          <p className="s2-b01-facts">
            {gt`Saved on ${{ environment: environmentLabel }}. None of these installs an app update.`}
          </p>
        </div>
      </header>
      <div className="s2-b01-box" data-environment={environmentId}>
        {rows.map((row) => (
          <SettingsRow
            key={row.key}
            id={"id" in row ? row.id : undefined}
            title={row.title}
            description={row.description}
            control={
              <Switch
                checked={row.value}
                disabled={row.disabled}
                onCheckedChange={(checked) => row.save(Boolean(checked))}
                aria-label={row.title}
              />
            }
          />
        ))}
      </div>
    </>
  );
}

interface ProviderInstanceRowActions {
  readonly acceptUrlAuthentication: (
    instanceId: ProviderInstanceId,
    action: AcpRegistryUrlAuthAction,
  ) => void;
  readonly runProviderUpdate: (
    candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
    targetVersion?: string,
  ) => Promise<void>;
  readonly updateInstance: (
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly enableInstance: (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly deleteInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
    isBuiltIn: boolean,
  ) => Promise<void>;
  readonly resetDefaultInstance: (driverKind: ProviderDriverKind) => Promise<void>;
  readonly writeProjectOverride: (
    instanceId: ProviderInstanceId,
    next: boolean | undefined,
  ) => void;
  readonly updateModelPreferences: ReturnType<typeof useUpdateEnvironmentModelPreferences>;
  readonly toggleModelFavorite: ReturnType<typeof useToggleEnvironmentModelFavorite>;
  readonly selectInstance: (
    instanceId: ProviderInstanceId,
    tab?: ProviderAgentTab,
    focus?: "name",
  ) => void;
  readonly checkAgain: (instanceId: ProviderInstanceId) => Promise<boolean>;
}

const NO_MODELS: ReadonlyArray<string> = [];

/** Stable props let this boundary return cached cards even when settings rebuild parent row elements. */
function ProviderInstanceRow({
  allowance,
  environmentId,
  environmentLabel,
  instanceId,
  driver,
  explicitInstance,
  isBuiltIn,
  mode,
  compact,
  selected,
  readOnly,
  canWriteSettings,
  canCheck,
  isChecking,
  liveProvider,
  isUpdateDispatching,
  showProjectOverride,
  projectOverrideValue,
  projectOverrideEffectiveEnabled,
  modelPreferences,
  favorites,
  actions,
  tab,
  onTabChange,
}: {
  readonly allowance: ReactNode;
  readonly tab: ProviderAgentTab;
  readonly onTabChange: (tab: ProviderAgentTab) => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly isBuiltIn: boolean;
  readonly mode: "list" | "editor";
  readonly compact: boolean;
  readonly selected: boolean;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly canCheck: boolean;
  readonly isChecking: boolean;
  readonly liveProvider: ServerProvider | undefined;
  readonly isUpdateDispatching: boolean;
  readonly showProjectOverride: boolean;
  readonly projectOverrideValue: boolean | undefined;
  readonly projectOverrideEffectiveEnabled: boolean;
  readonly modelPreferences:
    | { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
    | undefined;
  readonly favorites: UnifiedSettings["favorites"];
  readonly actions: ProviderInstanceRowActions;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const allProjects = useProjects();
  const secretSources = useSecretSources(environmentId);
  const acpProjects =
    mode === "editor" && managesAcpSessions(liveProvider)
      ? allProjects.filter((project) => project.environmentId === environmentId)
      : undefined;
  const instance = explicitInstance ?? { driver };
  const canRemove = isBuiltIn
    ? instance.enabled !== false ||
      Object.keys(instance).some((key) => key !== "driver" && key !== "enabled")
    : explicitInstance !== undefined;
  const driverOption = providerClients.get(driver);
  const updateCandidate =
    liveProvider !== undefined &&
    (isProviderSettingsUpdateCandidate(liveProvider) ||
      getProviderReinstallCommand(liveProvider) !== null)
      ? liveProvider
      : undefined;
  const isInstanceUpdateRunning =
    isUpdateDispatching || (liveProvider !== undefined && isProviderUpdateActive(liveProvider));
  const hiddenModels = modelPreferences?.hiddenModels ?? NO_MODELS;
  const modelOrder = modelPreferences?.modelOrder ?? NO_MODELS;
  const favoriteModels = Arr.filterMap(favorites, (favorite) =>
    favorite.provider === instanceId ? Result.succeed(favorite.model) : Result.failVoid,
  );
  const projectOverride = showProjectOverride
    ? {
        value: projectOverrideValue,
        effectiveEnabled: projectOverrideEffectiveEnabled,
        onChange: (next: boolean) => actions.writeProjectOverride(instanceId, next),
        onReset: () => actions.writeProjectOverride(instanceId, undefined),
      }
    : undefined;
  const checkAgain = canCheck ? () => actions.checkAgain(instanceId) : undefined;
  const codexSetupMode = driver === "codex" ? readCodexSetupMode(instance.config) : null;
  const cliSignIn =
    liveProvider &&
    liveProvider.driver === driver &&
    (projectOverride?.effectiveEnabled ?? resolveProviderInstanceEnabled(instance)) &&
    liveProvider.enabled &&
    liveProvider.installed &&
    liveProvider.status !== "disabled" &&
    isProviderAvailable(liveProvider) &&
    (readOnly || !liveProvider.setup?.canAuthenticate) &&
    !liveProvider.auth.action &&
    liveProvider.auth.status !== "authenticated";
  // Install and sign-in for a CLI this server can set up, when nothing more specific applies.
  const cliSetup =
    mode !== "editor" || readOnly || liveProvider?.driver !== driver ? null : liveProvider.setup
        ?.canInstall ? (
      // A provider that installs around a custom path is `managedRuntime`, which `setup` below shows.
      <ProviderSetupSection
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={instanceId}
        provider={liveProvider}
        enabled={resolveProviderInstanceEnabled(instance)}
        readOnly={readOnly}
        displayName={driverOption?.label ?? liveProvider.displayName ?? String(driver)}
      />
    ) : liveProvider.setup?.canAuthenticate ||
      (liveProvider.driver === "acpRegistry" && liveProvider.installed) ? (
      <ProviderAuthenticationSection
        key={`${environmentId}:${instanceId}`}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={instanceId}
        provider={liveProvider}
        readOnly={readOnly}
        problemShownAbove={
          (projectOverride?.effectiveEnabled ?? resolveProviderInstanceEnabled(instance)) &&
          Boolean(liveProvider.message) &&
          (liveProvider.status === "warning" || liveProvider.status === "error")
        }
      />
    ) : null;
  const recommendedVersion = liveProvider?.compatibilityAdvisory?.recommendedVersion;
  const canInstallRecommended =
    !readOnly &&
    liveProvider !== undefined &&
    Boolean(liveProvider.compatibilityAdvisory?.message) &&
    Boolean(recommendedVersion) &&
    liveProvider.versionAdvisory?.canInstallVersion === true;

  return (
    <ProviderInstanceCard
      allowance={allowance}
      environmentId={environmentId}
      secretSources={secretSources}
      acpProjects={acpProjects}
      projectOverride={projectOverride}
      onAcceptUrlAuth={
        readOnly ? undefined : (action) => actions.acceptUrlAuthentication(instanceId, action)
      }
      instanceId={instanceId}
      instance={instance}
      driverOption={driverOption}
      liveProvider={liveProvider}
      mode={mode}
      compact={compact}
      selected={selected}
      onCheckAgain={checkAgain}
      isChecking={isChecking}
      onSelect={
        mode === "list" ? (tab, focus) => actions.selectInstance(instanceId, tab, focus) : undefined
      }
      environmentLabel={environmentLabel}
      tab={mode === "editor" ? tab : undefined}
      onTabChange={mode === "editor" ? onTabChange : undefined}
      readOnly={readOnly}
      runtime={
        mode === "editor" && codexSetupMode === "managed" ? (
          <CodexManagedRuntimeFields
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
          />
        ) : undefined
      }
      canWriteSettings={canWriteSettings}
      setup={
        mode === "editor" && driverOption?.managedRuntime ? (
          <ProviderSetupSection
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={instanceId}
            provider={liveProvider}
            binaryPath={configuredBinaryPath(instance.config)}
            enabled={resolveProviderInstanceEnabled(instance)}
            readOnly={readOnly}
            displayName={driverOption.label}
            managedRuntime
          />
        ) : mode === "editor" && driver === "muse" && cliSignIn ? (
          <ProviderCliSignIn
            key={JSON.stringify([environmentId, instanceId])}
            environmentId={environmentId}
            provider={liveProvider}
            readOnly={readOnly}
            onCheckAgain={checkAgain}
          />
        ) : mode === "editor" &&
          (codexSetupMode === "managed" ||
            (codexSetupMode === "existing" &&
              (cliSetup !== null ||
                (cliSignIn && liveProvider.auth.status === "unauthenticated")))) ? (
          <CodexSetupSection
            key={JSON.stringify([environmentId, instanceId])}
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
            mode={codexSetupMode}
            enabled={resolveProviderInstanceEnabled(instance)}
            readOnly={readOnly}
            cliSetup={cliSetup}
            onCheckAgain={checkAgain}
            onModeChange={async (setupMode) => {
              const saved = await actions.enableInstance(instanceId, {
                ...instance,
                enabled: true,
                config: {
                  ...(instance.config !== null && typeof instance.config === "object"
                    ? instance.config
                    : {}),
                  enabled: true,
                  setupMode,
                },
              });
              // The server picks the CLI's or ChatGPT's installer when the stream is subscribed.
              if (saved)
                registry.refresh(
                  serverEnvironment.providerInstallState({ environmentId, input: { instanceId } }),
                );
              return saved;
            }}
          />
        ) : cliSetup !== null ? (
          cliSetup
        ) : mode === "editor" &&
          !readOnly &&
          driver === "cursor" &&
          liveProvider?.setup?.canAuthenticate === false ? (
          <SettingsRow
            title={gt`Sign-in`}
            description={gt`Signed in with CURSOR_API_KEY. Clear that key to sign in with a browser.`}
          />
        ) : null
      }
      onUpdate={(next) => actions.updateInstance(instanceId, instance, next)}
      isBuiltIn={isBuiltIn}
      onDelete={
        canRemove ? () => void actions.deleteInstance(instanceId, instance, isBuiltIn) : undefined
      }
      onReset={
        isBuiltIn && explicitInstance ? () => void actions.resetDefaultInstance(driver) : undefined
      }
      hiddenModels={hiddenModels}
      favoriteModels={favoriteModels}
      modelOrder={modelOrder}
      onHiddenModelsChange={(next, affectedModels) => {
        const hidden = new Set(next);
        void actions.updateModelPreferences({
          setModelsHidden: affectedModels.map((model) => ({
            provider: instanceId,
            model,
            hidden: hidden.has(model),
          })),
        });
      }}
      onToggleFavorite={(model) => {
        void actions.toggleModelFavorite(instanceId, model);
      }}
      onFavoriteModelsChange={(next) => {
        void actions.updateModelPreferences({
          setModelFavorites: modelListChanges(favoriteModels, next).map(({ model, selected }) => ({
            provider: instanceId,
            model,
            favorite: selected,
          })),
        });
      }}
      onModelOrderChange={(nextOrder) => {
        void actions.updateModelPreferences({
          setProviderModelOrder: { provider: instanceId, modelOrder: nextOrder },
        });
      }}
      onInstallRecommended={
        canInstallRecommended
          ? () => {
              void actions.runProviderUpdate(liveProvider, recommendedVersion ?? undefined);
            }
          : undefined
      }
      onRunUpdate={
        !readOnly && updateCandidate
          ? () => {
              if (!isInstanceUpdateRunning) void actions.runProviderUpdate(updateCandidate);
            }
          : undefined
      }
      isUpdating={isInstanceUpdateRunning}
    />
  );
}
