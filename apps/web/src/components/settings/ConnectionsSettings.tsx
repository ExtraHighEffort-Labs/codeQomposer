import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { connectionErrorText } from "@t3tools/client-runtime/connection";
import { isCodeQomposerServer } from "@t3tools/client-runtime/environment";
import { isCodeQomposerBuild } from "@t3tools/shared/releaseResource";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import { useConnectionDiagnosis } from "./ConnectionDiagnosisDetails";
import { SessionPermissions } from "./SessionPermissions";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  GlobeIcon,
  MonitorIcon,
  QrCodeIcon,
  RouteIcon,
  ScanLineIcon,
  NetworkIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { lazy, Suspense, useId, useState, Fragment } from "react";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  allowsPreviewTunnel,
  isManagedSettingPath,
  sessionGrantsScope,
  type AuthClientSession,
  type AuthPairingLink,
  type AuthPairingCredentialResult,
  type AdvertisedEndpoint,
  type DesktopServerExposureState,
  type DesktopTailscaleServeProblem,
  type DesktopWslState,
  EnvironmentId,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";

import { isPinnedSectionBoundary, useSetEnvironmentPinned } from "../../hooks/useEnvironmentPin";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import {
  applyWslEnableSelection,
  isWslSettingsRowVisible,
  missingTailscaleEndpointDescription,
  parsePort,
  resolveLocalVersionStatusLabel,
  resolveTailscaleServeBaseUrl,
  sharingSetupState,
  tailscaleServeProblemText,
} from "./ConnectionsSettings.logic";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useAppRouteModalStep } from "../AppRouteModal";
import {
  machineDestination,
  workspaceReturn,
  type MachineSearch,
} from "../machines/machineNavigation";
import { useAccessEnvironment } from "./useAccessEnvironment";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSection,
} from "./settingsLayout";
import { ManagedByOrganization } from "../ManagedPolicy";
import { LocalEnvironmentSetting } from "./LocalEnvironmentSetting";
import { useSearchableSetting } from "./settingsSearch";
import { MachineAccess } from "../machines/MachineAccess";
import { MachineInvite } from "../machines/MachineInvite";
import { remoteBrowserAddress } from "../machines/MachineInvite.logic";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { LinkedEnvironmentsSettings } from "./LinkedEnvironmentsSettings";
import { addEnvironmentPrefillAtom } from "~/state/linkedThreadView";
import { textDirection } from "~/textDirection";
import { usePeerLinkHosts } from "~/state/peerLinks";
import { LoadBalancingSettings } from "./LoadBalancingSettings";
import { PullRequestRoutingSettings } from "./PullRequestRoutingSettings";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Spinner } from "../ui/spinner";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { isSameOriginBrowserPrimary } from "~/environments/primary/httpLayer";
import { privatePairingAddress } from "./PrivatePairing.logic";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { useUiStateStore } from "~/uiStateStore";
import {
  resolveServerConfigVersionMismatch,
  resolveServerSelfUpdateCapability,
  supportsDesktopAppUpdate,
} from "~/versionSkew";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { RemoveT3ConnectEnvironmentDialog } from "../clerk/RemoveT3ConnectEnvironmentDialog";
import { authEnvironment } from "~/state/auth";
import { environmentCatalog } from "~/connection/catalog";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "~/state/session";
import { useEnvironmentQuery } from "~/state/query";
import {
  desktopNetworkAccessStateAtom,
  refreshDesktopNetworkAccessState,
} from "~/state/desktopNetworkAccess";
import { desktopWslAccessStateAtom, refreshDesktopWslState } from "~/state/desktopWslState";
import { useDesktopUpdateState } from "~/state/desktopUpdate";
import {
  type EnvironmentPresentation,
  useEnvironment,
  useEnvironments,
  usePrimaryEnvironment,
} from "~/state/environments";
import "./ConnectionsSettings.css";
import { requestConfirmDialog } from "~/confirmDialog";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { useVersionName } from "~/hooks/useVersionName";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { environmentUpdateStatesAtom, serverEnvironment } from "~/state/server";
import {
  ServerUpdateAction,
  ServerUpdateProgress,
  ServerUpdatesAction,
  type ServerUpdateTarget,
} from "../ServerUpdateAction";
import {
  sortDesktopPairingLinks,
  sortDesktopClientSessions,
  toDesktopPairingLinkRecord,
  toDesktopClientSessionRecord,
  selectPairingEndpoint,
  isServerNetworkAccessible,
  isTailscaleHttpsEndpoint,
  endpointDefaultPreferenceKey,
} from "./ConnectionsSettings.logic";
import {
  AdvertisedEndpointListRow,
  AuthorizedClientsHeaderAction,
  NetworkAccessDescription,
  PairingLinks,
  RevokeOtherClientsAction,
  UseInAnotherAppAction,
} from "./AuthorizedClientsSettings";
import {
  CloudLinkRow,
  CloudRemoteEnvironmentRows,
  LocalMachineRow,
  LocalEnvironmentMcpUrlRow,
  MachineMenu,
  SavedBackendListRow,
} from "./SavedEnvironmentRows";
import { AddEnvironmentDialog } from "./AddEnvironmentDialog";
// Sessions T3 Connect minted for a device signed in to the linked account.
const CLOUD_CONNECT_SESSION_SUBJECT = "cloud-connect";
const DEFAULT_TAILSCALE_SERVE_PORT = 443;
const EMPTY_ADVERTISED_ENDPOINTS: ReadonlyArray<AdvertisedEndpoint> = [];

// Colons are invalid in distro names, keeping picker sentinels collision-free.
const BACKEND_VALUE_DEFAULT_WSL = "backend:default-wsl";
const BACKEND_VALUE_WSL_OFF = "backend:wsl-off";

// Subscribes on its own so desktop download progress does not re-render the page.
function LocalVersionStatusLabel() {
  const m = useMessages();
  const updateState = useDesktopUpdateState();
  return (
    <span className="mh-set-machine-word">{resolveLocalVersionStatusLabel(updateState, m)}</span>
  );
}

const MachineDetails = lazy(async () => ({
  default: (await import("../machines/MachinesPage")).MachinesPage,
}));

function MachineActions({
  environment,
  search,
  local,
}: {
  environment: EnvironmentPresentation;
  search: MachineSearch;
  local: boolean;
}) {
  const gt = useGT();
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const { environmentId, label, connection, entry } = environment;
  const arrivalId = useLocation({ select: (location) => location.state.machineArrivalId });
  const canRetry =
    entry.enabled &&
    entry.target._tag !== "PrimaryConnectionTarget" &&
    !connection.awaitingApproval &&
    (connection.phase === "error" ||
      connection.phase === "offline" ||
      connection.phase === "reconnecting");
  return (
    <div data-host-actions="">
      {!local && (
        <Link
          to="/settings/connections"
          {...machineDestination(search, environmentId, "access", arrivalId)}
          aria-label={gt`Sharing and access for ${{ name: label }}`}
        >
          <ShieldCheckIcon aria-hidden size={14} />
          <T>Sharing and access</T>
        </Link>
      )}
      <Link
        to="/settings/connections"
        {...machineDestination(search, environmentId, "routes", arrivalId)}
        aria-label={gt`Route diagnostics for ${{ name: label }}`}
      >
        <RouteIcon aria-hidden size={14} />
        <T>Route diagnostics</T>
      </Link>
      {canRetry ? (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Reconnect to ${{ name: label }}`}
          onClick={() => void retryNow(environmentId)}
        >
          <T>Reconnect</T>
        </Button>
      ) : null}
    </div>
  );
}

export function ConnectionsSettings({ search }: { readonly search: MachineSearch }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { view } = search;
  const arrivalId = useLocation({ select: (location) => location.state.machineArrivalId });
  const back = () =>
    void navigate({
      to: "/settings/connections",
      ...machineDestination(search, search.machine, undefined, arrivalId),
      replace: true,
    });
  useAppRouteModalStep(view ? gt`Connections` : null, back);
  if (!view) return <EnvironmentsSettings search={search} />;
  return (
    <SettingsPageContainer
      width={view === "access" ? "readable" : "full"}
      eyebrow={
        <Button size="sm" variant="ghost" onClick={back}>
          <ArrowLeftIcon aria-hidden />
          <T>Connections</T>
        </Button>
      }
      title={
        view === "access"
          ? gt`Sharing and access`
          : view === "pair"
            ? gt`Pair a machine`
            : view === "routes"
              ? gt`Route diagnostics`
              : gt`Machine map`
      }
      description={
        view === "access"
          ? gt`Manage browser access and the devices that can use this host.`
          : false
      }
    >
      {view === "access" ? (
        <AccessSettings search={search} />
      ) : (
        <Suspense fallback={<Spinner size="sm" />}>
          <MachineDetails search={search} />
        </Suspense>
      )}
    </SettingsPageContainer>
  );
}

function EnvironmentsSettings({ search }: { search: MachineSearch }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { environments, isReady } = useEnvironments();
  const { environment: host } = useAccessEnvironment(
    search.machine ? EnvironmentId.make(search.machine) : null,
  );
  const hostLabel = host ? settingsScopeEnvironmentLabel(host, environments) : null;
  const arrivalId = useLocation({ select: (location) => location.state.machineArrivalId });
  const hostTarget = (view: "access" | "map" | "pair") =>
    machineDestination(search, host?.environmentId ?? search.machine, view, arrivalId);
  const workspace = workspaceReturn(search, arrivalId);
  const displayHost = (environment: EnvironmentPresentation) => {
    const label = settingsScopeEnvironmentLabel(environment, environments);
    return label === environment.label ? environment : { ...environment, label };
  };
  const primaryEnvironment = usePrimaryEnvironment();
  const primaryEnvironmentId = primaryEnvironment?.environmentId ?? null;
  const peerLinkHosts = usePeerLinkHosts();
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const setEnvironmentEnabled = useAtomCommand(environmentCatalog.setEnabled, {
    reportFailure: false,
  });
  const savedEnvironments = environments.filter(
    (environment) => environment.entry.target._tag !== "PrimaryConnectionTarget",
  );
  const listedEnvironments = savedEnvironments.filter(
    (environment) => !isDesktopLocalConnectionTarget(environment.entry.target),
  );
  const hasPinnedListedEnvironments = listedEnvironments.some((environment) => environment.pinned);
  const savedUpdateStates = useAtomValue(
    environmentUpdateStatesAtom(
      environmentIdsKey(savedEnvironments.map(({ environmentId }) => environmentId)),
    ),
  );
  const savedServerUpdateStates = savedEnvironments.map((environment, index) => ({
    environment,
    updateStatus: savedUpdateStates[index]!.status,
  }));
  const savedServerUpdateTargets = savedServerUpdateStates.flatMap(
    ({ environment, updateStatus }): ServerUpdateTarget[] => {
      const mismatch = resolveServerConfigVersionMismatch(environment.serverConfig, m);
      const selfUpdate = resolveServerSelfUpdateCapability(environment.serverConfig);
      const desktopAppUpdate = supportsDesktopAppUpdate(environment.serverConfig);
      if (
        !mismatch ||
        updateStatus === "running" ||
        !environment.entry.enabled ||
        environment.connection.phase !== "connected" ||
        isDesktopLocalConnectionTarget(environment.entry.target) ||
        selfUpdate === null ||
        (selfUpdate === "desktop-managed" && !desktopAppUpdate)
      ) {
        return [];
      }
      return [
        {
          environmentId: environment.environmentId,
          serverLabel: environment.label,
          selfUpdate,
          installation: environment.serverConfig?.environment.capabilities.serverInstallation,
          desktopAppUpdate,
          targetVersion: mismatch.clientVersion,
        },
      ];
    },
  );
  const loadBalancingEnvironments = orderPinnedEnvironmentsFirst(
    [
      ...(primaryEnvironment ? [primaryEnvironment] : []),
      ...savedEnvironments.filter((environment) => environment.entry.enabled),
    ].filter((environment) => environment.connection.phase !== "unsupported"),
    (environment) => environment.pinned,
  );
  const wslEnvironments = savedEnvironments.filter((environment) =>
    isDesktopLocalConnectionTarget(environment.entry.target),
  );
  const canSetLocalEnvironment = window.desktopBridge?.setLocalEnvironmentEnabled !== undefined;
  const [addBackendDialogOpen, setAddBackendDialogOpen] = useState(false);
  const [routeTarget, setRouteTarget] = useState<EnvironmentPresentation | null>(null);
  const [savedBackendError, setSavedBackendError] = useState<string | null>(null);
  // Set by a read-only linked conversation whose machine this client is about to pair with.
  const [addPrefill, setAddPrefill] = useAtom(addEnvironmentPrefillAtom);
  const handleAddBackendDialogOpenChange = (open: boolean) => {
    setAddBackendDialogOpen(open);
    setSavedBackendError(null);
    if (open) setRouteTarget(null);
    else setAddPrefill(null);
  };
  const [removingSavedEnvironmentId, setRemovingSavedEnvironmentId] =
    useState<EnvironmentId | null>(null);

  const handleSetSavedBackendEnabled = async (environmentId: EnvironmentId, enabled: boolean) => {
    const result = await setEnvironmentEnabled({ environmentId, enabled });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (errorDisplayMessage(error, m) ?? error.message)
          : enabled
            ? gt`It is still off. Try again.`
            : gt`It is still on. Try again.`;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: enabled
            ? gt`Could not switch the environment on`
            : gt`Could not switch the environment off`,
          description: message,
        }),
      );
    }
  };

  const removeSavedBackend = async (environment: EnvironmentPresentation) => {
    const environmentId = environment.environmentId;
    setRemovingSavedEnvironmentId(environmentId);
    const result = await removeEnvironment(environmentId);
    setRemovingSavedEnvironmentId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`It is still saved here. Try again.`;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not remove the environment`,
          description: message,
        }),
      );
    }
  };

  // Removing a T3 Connect route preserves account registration; use a separate dialog pointing to
  // deregistration.
  const [pendingT3ConnectRemoval, setPendingT3ConnectRemoval] =
    useState<EnvironmentPresentation | null>(null);
  const handleRemoveSavedBackend = async (environment: EnvironmentPresentation) => {
    if (environment.relayManaged && hasCloudPublicConfig()) {
      setPendingT3ConnectRemoval(environment);
      return;
    }
    const confirmed = await requestConfirmDialog(
      gt`Remove ${{ environment: environment.label }} from this device?
This forgets its pairing, credentials, and cached conversations here. Switch it off instead to keep it saved.`,
      { variant: "destructive" },
    );
    if (confirmed === true) await removeSavedBackend(environment);
  };

  const renderHost = (environment: EnvironmentPresentation, local: boolean) => {
    const shown = displayHost(environment);
    return (
      <SettingsSearchTarget
        key={environment.environmentId}
        id={environment.environmentId === search.machine ? "selected-host" : undefined}
        data-host-row=""
        data-selected={environment.environmentId === search.machine || undefined}
      >
        {local ? (
          <LocalMachineRow
            environment={shown}
            primary={environment.environmentId === primaryEnvironmentId}
          />
        ) : (
          <SavedBackendListRow
            environment={shown}
            removingEnvironmentId={removingSavedEnvironmentId}
            onSetEnabled={handleSetSavedBackendEnabled}
            onSetPinned={setEnvironmentPinned}
            onRemove={handleRemoveSavedBackend}
            onAddRoute={(target) => {
              setRouteTarget(target);
              setSavedBackendError(null);
              setAddBackendDialogOpen(true);
            }}
          />
        )}
        <MachineActions environment={shown} search={search} local={local} />
      </SettingsSearchTarget>
    );
  };
  return (
    <SettingsPageContainer
      title={gt`Connections`}
      description={gt`Host machines run your projects. Paired clients use those hosts from a phone, browser or another app.`}
      actions={
        savedServerUpdateTargets.length > 0 ? (
          <ServerUpdatesAction targets={savedServerUpdateTargets} variant="ghost-muted" />
        ) : null
      }
    >
      <div data-connection-start="">
        <div data-connection-options="">
          <Link to="/settings/connections" {...hostTarget("access")} hash="browser-access">
            <GlobeIcon aria-hidden size={18} />
            <strong>
              <T>Browser access</T>
            </strong>
            <span>
              {hostLabel
                ? gt`Find the private address for ${{ host: hostLabel }}.`
                : gt`Check private network access.`}
            </span>
          </Link>
          <Link to="/settings/connections" {...hostTarget("access")} hash="authorized-clients">
            <QrCodeIcon aria-hidden size={18} />
            <strong>
              <T>Pair a device</T>
            </strong>
            <span>
              {hostLabel
                ? gt`Review clients or create a one-time link on ${{ host: hostLabel }}.`
                : gt`Review clients and one-time links.`}
            </span>
          </Link>
          <button type="button" onClick={() => handleAddBackendDialogOpenChange(true)}>
            <MonitorIcon aria-hidden size={18} />
            <strong>
              <T>Connect a machine</T>
            </strong>
            <span>
              <T>Add a host to this device with a pairing link or code.</T>
            </span>
          </button>
        </div>
        <AddEnvironmentDialog
          key={addPrefill?.environmentId ?? "any"}
          hideTrigger
          open={addBackendDialogOpen || addPrefill !== null}
          prefill={addPrefill}
          routeTarget={routeTarget}
          error={savedBackendError}
          savedEnvironments={savedEnvironments}
          onOpenChange={handleAddBackendDialogOpenChange}
          onErrorChange={setSavedBackendError}
        />
        <nav data-connection-links="" aria-label={gt`Manage connections`}>
          {workspace && host?.environmentId === workspace.search.machine && (
            <Link to="/machines" {...workspace}>
              <ArrowLeftIcon aria-hidden size={15} />
              <T>Return to workspace</T>
            </Link>
          )}
          <Link to="/settings/connections" {...hostTarget("access")}>
            <ShieldCheckIcon aria-hidden size={15} />
            <T>Paired clients and access</T>
          </Link>
          {environments.length > 0 && (
            <Link to="/settings/connections" {...hostTarget("map")}>
              <NetworkIcon aria-hidden size={15} />
              <T>Machine map</T>
            </Link>
          )}
          <Link to="/settings/connections" {...hostTarget("pair")}>
            <ScanLineIcon aria-hidden size={15} />
            <T>Scan or review a pairing code</T>
          </Link>
        </nav>
        {isReady && search.machine && !host ? <MissingHost /> : null}
      </div>
      {primaryEnvironment !== null || wslEnvironments.length > 0 || canSetLocalEnvironment ? (
        <SettingsSection id="this-app" title={gt`This machine`}>
          {primaryEnvironment ? renderHost(primaryEnvironment, true) : null}
          {wslEnvironments.map((environment) => renderHost(environment, true))}
          <LocalEnvironmentSetting />
        </SettingsSection>
      ) : null}
      <SettingsSection {...searchableSetting("remote-environments")} title={gt`Other machines`}>
        {listedEnvironments.map((environment, index) => (
          <Fragment key={environment.environmentId}>
            {hasPinnedListedEnvironments && index === 0 ? (
              <h3 className="mh-set-hint">
                <T context="section heading for pinned environments">Pinned</T>
              </h3>
            ) : null}
            {isPinnedSectionBoundary(listedEnvironments, index, ({ pinned }) => pinned) ? (
              <h3 className="mh-set-hint">
                <T context="section heading for unpinned environments">Not pinned</T>
              </h3>
            ) : null}
            {renderHost(environment, false)}
          </Fragment>
        ))}
        {isReady && !listedEnvironments.length && !hasCloudPublicConfig() ? (
          <p className="mh-set-hint">
            <T>No other hosts saved on this device.</T>
          </p>
        ) : null}
        <CloudRemoteEnvironmentRows
          primaryEnvironmentId={primaryEnvironmentId}
          savedEnvironments={savedEnvironments}
        />
      </SettingsSection>
      {hasCloudPublicConfig() ? (
        <RemoveT3ConnectEnvironmentDialog
          environmentLabel={pendingT3ConnectRemoval?.label ?? null}
          environmentId={pendingT3ConnectRemoval?.environmentId ?? null}
          onCancel={() => setPendingT3ConnectRemoval(null)}
          onConfirm={() => {
            if (!pendingT3ConnectRemoval) return;
            setPendingT3ConnectRemoval(null);
            void removeSavedBackend(pendingT3ConnectRemoval);
          }}
        />
      ) : null}
      {peerLinkHosts.length > 0 || loadBalancingEnvironments.length > 1 ? (
        <SettingsSection title={gt`Working across machines`}>
          {peerLinkHosts.map((environment, index) => (
            <LinkedEnvironmentsSettings
              key={environment.environmentId}
              environmentId={environment.environmentId}
              environmentLabel={settingsScopeEnvironmentLabel(environment, environments)}
              isSearchTarget={index === 0}
            />
          ))}
          <LoadBalancingSettings environments={loadBalancingEnvironments} />
          <PullRequestRoutingSettings environments={loadBalancingEnvironments} />
        </SettingsSection>
      ) : null}
    </SettingsPageContainer>
  );
}

function MissingHost() {
  return (
    <div className="mh-set-notice">
      <p role="status">
        <T>This machine is no longer available. Choose another host to manage its access.</T>
      </p>
      <Button
        size="sm"
        variant="outline"
        render={
          <Link
            to="/settings/connections"
            search={{ machine: undefined, project: undefined, checkout: undefined }}
            replace
          />
        }
      >
        <T>All machines</T>
      </Button>
    </div>
  );
}

function AccessSettings({ search }: { search: MachineSearch }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isReady } = useEnvironments();
  const selectedEnvironmentId = search.machine ? EnvironmentId.make(search.machine) : null;
  const { candidates, environment: accessEnvironment } =
    useAccessEnvironment(selectedEnvironmentId);
  if (isReady && selectedEnvironmentId && !accessEnvironment) return <MissingHost />;
  const accessEnvironmentId = accessEnvironment?.environmentId ?? null;
  const picker =
    candidates.length > 1 && accessEnvironmentId !== null ? (
      <div className="mh-set-scope mh-set-machine-scope">
        <span>
          <T>Showing access for</T>
        </span>
        <Select
          value={accessEnvironmentId}
          onValueChange={(next) => {
            if (next !== null && next !== accessEnvironmentId)
              void navigate({
                to: "/settings/connections",
                search: { machine: next, view: "access" },
              });
          }}
        >
          <SelectTrigger size="xs" className="w-auto max-w-72" aria-label={gt`Environment`}>
            <SelectValue>
              {(value: EnvironmentId) => {
                const environment = candidates.find(
                  (candidate) => candidate.environmentId === value,
                );
                return environment ? settingsScopeEnvironmentLabel(environment, candidates) : null;
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {candidates.map((environment) => (
              <SelectItem
                hideIndicator
                key={environment.environmentId}
                value={environment.environmentId}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <EnvironmentMachineIcon
                    aria-hidden
                    kind={resolveEnvironmentMachineKind(environment.serverConfig)}
                    className="size-3.5 shrink-0"
                  />
                  <span className="min-w-0 truncate">
                    {settingsScopeEnvironmentLabel(environment, candidates)}
                  </span>
                  {environment.connection.phase !== "connected" ? (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      <T>Offline</T>
                    </span>
                  ) : null}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    ) : null;
  // Keyed so pairing credentials and pending work never carry over to another environment.
  return (
    <>
      {picker}
      {accessEnvironment &&
      (!accessEnvironment.entry.enabled || accessEnvironment.connection.phase !== "connected") ? (
        <UnreachableEnvironment environment={accessEnvironment} />
      ) : (
        <EnvironmentAccess
          key={accessEnvironmentId ?? "none"}
          accessEnvironmentId={accessEnvironmentId}
        />
      )}
    </>
  );
}

function BrowserAccess({
  address,
  primary,
  allowed,
}: {
  address: string | null;
  primary: boolean;
  allowed: boolean;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () =>
      toastManager.add({
        type: "error",
        title: gt`Select the browser address and copy it manually.`,
      }),
  });
  return (
    <SettingsRow
      id="browser-access"
      title={gt`Browser access`}
      description={
        address ? (
          <span className="flex flex-col gap-1">
            <code className="select-text wrap-anywhere">{address}</code>
            <T>Open this address in a paired browser. New devices need a one-time link.</T>
          </span>
        ) : !allowed ? (
          gt`This connection cannot view private browser addresses.`
        ) : !primary ? (
          gt`Check the private address on the host machine.`
        ) : (
          gt`No private address is available. Check network access and Tailscale HTTPS on this host.`
        )
      }
      control={
        address ? (
          <Button size="sm" variant="outline" onClick={() => copyToClipboard(address)}>
            {isCopied ? gt`Copied` : gt`Copy address`}
          </Button>
        ) : undefined
      }
    />
  );
}

/** Why an environment's access cannot be shown, and the way back to it. */
function UnreachableEnvironment({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const gt = useGT();
  const messages = useMessages();
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const { diagnosis } = useConnectionDiagnosis(environment);
  const { connection, entry, environmentId, label } = environment;
  if (!entry.enabled && connection.phase !== "unsupported") {
    return (
      <div className="mh-set-notice">
        <p>{gt`${{ label }} is switched off here. Switch it on to see and change its access.`}</p>
        <div>
          <Button
            size="sm"
            variant="outline"
            render={
              <Link
                to="/settings/connections"
                hash="selected-host"
                search={{ machine: environmentId }}
              />
            }
          >
            <T>Connections</T>
          </Button>
        </div>
      </div>
    );
  }
  if (connection.phase === "connecting" || connection.phase === "available") {
    return (
      <p role="status" className="mh-set-hint">
        {gt`Connecting to ${{ label }}`}
      </p>
    );
  }
  // A failed attempt's own text is for the diagnosis under Environments; these two say what to do.
  const reason =
    connection.phase === "unsupported" || connection.awaitingApproval
      ? connectionErrorText(connection, messages)
      : (diagnosis?.headline ?? null);
  return (
    <div className="mh-set-notice">
      <p role="status">
        {gt`${{ label }} cannot be reached, so its access cannot be shown or changed.`}
        {reason === null ? null : <span className="block">{reason}</span>}
      </p>
      <div>
        {connection.phase === "unsupported" || connection.awaitingApproval ? null : (
          <Button size="sm" variant="outline" onClick={() => void retryNow(environmentId)}>
            <T>Reconnect</T>
          </Button>
        )}
        <Button size="sm" variant="ghost" render={<Link to="/settings/connections" />}>
          <T>Connections</T>
        </Button>
      </div>
    </div>
  );
}

type PendingWslChange =
  | { readonly kind: "disable"; readonly wasWslOnly: boolean }
  | { readonly kind: "distro"; readonly nextDistro: string | null }
  | { readonly kind: "enable"; readonly nextDistro: string | null }
  | { readonly kind: "wsl-only"; readonly nextValue: boolean };

export function PrivatePairing({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return <EnvironmentAccess key={environmentId} accessEnvironmentId={environmentId} pairingOnly />;
}

function TailscaleReclaimButton({
  problem: { port, reclaimablePort },
  disabled,
  onReclaim,
}: {
  readonly problem: DesktopTailscaleServeProblem;
  readonly disabled: boolean;
  readonly onReclaim: (port: number, reclaimPort: number) => void;
}) {
  const gt = useGT();
  if (reclaimablePort === undefined) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={disabled}
      onClick={() => onReclaim(port, reclaimablePort)}
    >
      {gt`Reclaim port ${{ port: String(port) }}`}
    </Button>
  );
}

/** This machine, or the one chosen: its ways in, who uses them, and what this connection may do. */
function EnvironmentAccess({
  accessEnvironmentId,
  pairingOnly = false,
}: {
  readonly accessEnvironmentId: EnvironmentId | null;
  readonly pairingOnly?: boolean;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const versionName = useVersionName();
  const desktopBridge = window.desktopBridge;
  const { environments, isReady } = useEnvironments();
  const primaryEnvironment = usePrimaryEnvironment();
  const primaryEnvironmentId = primaryEnvironment?.environmentId ?? null;
  const accessEnvironment = useEnvironment(accessEnvironmentId);
  // Desktop network, Tailscale, and WSL controls change the backend this app spawned.
  const isPrimaryAccess =
    accessEnvironmentId !== null && accessEnvironmentId === primaryEnvironmentId;
  const accessSessionState = useEnvironmentSessionState(accessEnvironmentId);
  const currentSessionScopes = accessSessionState.data?.authenticated
    ? (accessSessionState.data.permissions ?? accessSessionState.data.scopes ?? null)
    : null;
  const currentAuthPolicy = desktopBridge ? null : (accessSessionState.data?.auth.policy ?? null);
  const [desktopServerExposureMutationError, setDesktopServerExposureMutationError] = useState<
    string | null
  >(null);
  const [desktopAccessManagementMutationError, setDesktopAccessManagementMutationError] = useState<
    string | null
  >(null);
  const [createdPairingCredentials, setCreatedPairingCredentials] = useState<
    ReadonlyMap<string, string>
  >(() => new Map());
  const [newestPairingLinkId, setNewestPairingLinkId] = useState<string | null>(null);
  const handlePairingLinkCreated = (created: AuthPairingCredentialResult) => {
    setCreatedPairingCredentials((current) => new Map(current).set(created.id, created.credential));
    setNewestPairingLinkId(created.id);
  };
  const [revokingDesktopPairingLinkId, setRevokingDesktopPairingLinkId] = useState<string | null>(
    null,
  );
  const [isRevokingOtherDesktopClients, setIsRevokingOtherDesktopClients] = useState(false);
  const [isUpdatingDesktopServerExposure, setIsUpdatingDesktopServerExposure] = useState(false);
  const [isUpdatingTailscaleServe, setIsUpdatingTailscaleServe] = useState(false);
  const [isUpdatingWslBackend, setIsUpdatingWslBackend] = useState(false);
  const [desktopWslMutationError, setDesktopWslMutationError] = useState<string | null>(null);
  const [pendingWslChange, setPendingWslChange] = useState<PendingWslChange | null>(null);
  const isWslConfirmDialogOpen = pendingWslChange !== null;
  const [pendingTailscaleServeEndpoint, setPendingTailscaleServeEndpoint] =
    useState<AdvertisedEndpoint | null>(null);
  const [disableTailscaleServeDialogOpen, setDisableTailscaleServeDialogOpen] = useState(false);
  const [tailscaleServePortInput, setTailscaleServePortInput] = useState(
    String(DEFAULT_TAILSCALE_SERVE_PORT),
  );
  const [tailscalePortProblemShown, setTailscalePortProblemShown] = useState(false);
  const [tailscaleProblem, setTailscaleProblem] = useState<DesktopTailscaleServeProblem | null>(
    null,
  );
  const [reclaimDialogOpen, setReclaimDialogOpen] = useState(false);
  // Kept while the dialog closes, and sent back as the route the user approved replacing.
  const [reclaimRequest, setReclaimRequest] = useState<{
    readonly port: number;
    readonly reclaimPort: number;
  } | null>(null);
  const tailscalePortId = useId();
  const [pendingDesktopServerExposureMode, setPendingDesktopServerExposureMode] = useState<
    DesktopServerExposureState["mode"] | null
  >(null);
  const primaryServerConfig = primaryEnvironment?.serverConfig ?? null;
  // Turning remote access off stays possible; only the way in is managed.
  const remoteClientsDenial = managedCapabilityDenial(
    primaryServerConfig?.managedPolicy,
    "remoteClients",
    m,
  );
  const primaryVersionMismatch = resolveServerConfigVersionMismatch(primaryServerConfig, m);
  const primaryServerUpdateState = useAtomValue(
    serverEnvironment.updateStateAtom(primaryEnvironmentId),
  );
  const [isAdvertisedEndpointListExpanded, setIsAdvertisedEndpointListExpanded] = useState(false);
  const defaultAdvertisedEndpointKey = useUiStateStore(
    (state) => state.defaultAdvertisedEndpointKey,
  );
  const setDefaultAdvertisedEndpointKey = useUiStateStore(
    (state) => state.setDefaultAdvertisedEndpointKey,
  );
  const canReadAccess = useEnvironmentScope(accessEnvironmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(accessEnvironmentId, AuthAccessWriteScope);
  const canReadRelay = useEnvironmentScope(accessEnvironmentId, AuthRelayReadScope);
  const canMaintain = useEnvironmentScope(accessEnvironmentId, AuthEnvironmentMaintainScope);
  const canManageRelay = useEnvironmentScope(accessEnvironmentId, AuthRelayWriteScope);
  const canManageLocalBackend = isPrimaryAccess && !isLocalEnvironmentDisabled() && canMaintain;
  const authAccessChanges = useEnvironmentQuery(
    canReadAccess && accessEnvironmentId !== null
      ? authEnvironment.accessChanges({
          environmentId: accessEnvironmentId,
          input: null,
        })
      : null,
    m,
  );
  const revokePairingLink = useAtomCommand(authEnvironment.revokePairingLink, {
    reportFailure: false,
  });
  const revokeOtherClients = useAtomCommand(authEnvironment.revokeOtherClients, {
    reportFailure: false,
  });
  const desktopNetworkAccess = useEnvironmentQuery(
    canManageLocalBackend && desktopBridge ? desktopNetworkAccessStateAtom : null,
    m,
  );
  const desktopWsl = useEnvironmentQuery(
    !pairingOnly && canManageLocalBackend && desktopBridge ? desktopWslAccessStateAtom : null,
    m,
  );
  const desktopWslState = desktopWsl.data;
  const desktopWslError = desktopWslMutationError ?? desktopWsl.error;
  const isLoadingWslState = desktopWsl.isPending && desktopWsl.data === null;
  const desktopServerExposureState = desktopNetworkAccess.data?.serverExposureState ?? null;
  const desktopAdvertisedEndpoints =
    desktopNetworkAccess.data?.advertisedEndpoints ?? EMPTY_ADVERTISED_ENDPOINTS;
  const desktopServerExposureError =
    desktopServerExposureMutationError ?? desktopNetworkAccess.error;
  const isLoadingDesktopAccessManagement =
    authAccessChanges.isPending && authAccessChanges.data === null;
  const desktopPairingLinks = (() => {
    const event = authAccessChanges.data;
    if (event?.type !== "snapshot") return [];
    return sortDesktopPairingLinks(
      event.payload.pairingLinks.map((pairingLink: AuthPairingLink) =>
        toDesktopPairingLinkRecord(pairingLink),
      ),
    );
  })();
  const desktopClientSessions = (() => {
    const event = authAccessChanges.data;
    if (event?.type !== "snapshot") return [];
    return sortDesktopClientSessions(
      event.payload.clientSessions.map((clientSession: AuthClientSession) =>
        toDesktopClientSessionRecord(clientSession),
      ),
    );
  })();
  const isLocalBackendNetworkAccessible = desktopBridge
    ? desktopServerExposureState?.mode === "network-accessible"
    : isServerNetworkAccessible({
        authPolicy: currentAuthPolicy,
        directEndpoints: accessEnvironment?.serverConfig?.directEndpoints,
      });
  const tailscaleServePort = parsePort(tailscaleServePortInput);
  const tailscalePortTaken =
    tailscaleProblem !== null &&
    tailscaleProblem.reason !== "unreadable" &&
    tailscaleServePort === tailscaleProblem.port;
  const setupTailscaleProblem =
    tailscalePortTaken || tailscaleProblem?.reason === "unreadable" ? tailscaleProblem : null;
  const pendingTailscaleServeBaseUrl = resolveTailscaleServeBaseUrl(
    pendingTailscaleServeEndpoint,
    tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT,
    tailscaleServePort !== null,
  );

  const handleDesktopServerExposureChange = async (checked: boolean) => {
    if (
      !desktopBridge ||
      primaryEnvironmentId === null ||
      !readEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope)
    )
      return;
    setIsUpdatingDesktopServerExposure(true);
    setDesktopServerExposureMutationError(null);
    try {
      await desktopBridge.setServerExposureMode(checked ? "network-accessible" : "local-only");
      refreshDesktopNetworkAccessState();
      setPendingDesktopServerExposureMode(null);
      setIsUpdatingDesktopServerExposure(false);
    } catch (error) {
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`Nothing was changed. Try again.`;
      setPendingDesktopServerExposureMode(null);
      setDesktopServerExposureMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update network access`,
          description: message,
        }),
      );
      setIsUpdatingDesktopServerExposure(false);
    }
  };

  const handleConfirmDesktopServerExposureChange = () => {
    if (pendingDesktopServerExposureMode === null) return;
    const checked = pendingDesktopServerExposureMode === "network-accessible";
    void handleDesktopServerExposureChange(checked);
  };

  const handleConfirmTailscaleServeSetup = async () => {
    if (
      !desktopBridge ||
      primaryEnvironmentId === null ||
      !readEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope)
    )
      return;
    if (tailscaleServePort === null) {
      setTailscalePortProblemShown(true);
      return;
    }
    setIsUpdatingTailscaleServe(true);
    setTailscaleProblem(null);
    setDesktopServerExposureMutationError(null);
    const settled = await settlePromise(async () => {
      const state = await desktopBridge.setTailscaleServeEnabled({
        enabled: true,
        port: tailscaleServePort,
      });
      refreshDesktopNetworkAccessState();
      if (state.tailscaleServeProblem) setTailscaleProblem(state.tailscaleServeProblem);
      else setPendingTailscaleServeEndpoint(null);
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`Check that Tailscale is running on this machine, then try again.`;
      setDesktopServerExposureMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not set up Tailscale HTTPS`,
          description: message,
        }),
      );
    }
    setIsUpdatingTailscaleServe(false);
  };

  const handleStartTailscaleServeSetup = (endpoint: AdvertisedEndpoint) => {
    setTailscaleServePortInput(
      String(desktopServerExposureState?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT),
    );
    setTailscalePortProblemShown(false);
    const saved = desktopServerExposureState?.tailscaleServeProblem;
    setTailscaleProblem(saved && saved.reason !== "unreadable" ? saved : null);
    setPendingTailscaleServeEndpoint(endpoint);
  };

  const handleStartTailscaleReclaim = (port: number, reclaimPort: number) => {
    setPendingTailscaleServeEndpoint(null);
    setReclaimRequest({ port, reclaimPort });
    setReclaimDialogOpen(true);
  };

  const handleConfirmTailscaleReclaim = async () => {
    if (
      !desktopBridge ||
      reclaimRequest === null ||
      primaryEnvironmentId === null ||
      !readEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope)
    )
      return;
    const { port, reclaimPort } = reclaimRequest;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureMutationError(null);
    const settled = await settlePromise(() =>
      desktopBridge.setTailscaleServeEnabled({ enabled: true, port, reclaimPort }),
    );
    refreshDesktopNetworkAccessState();
    setReclaimDialogOpen(false);
    const problem = settled._tag === "Success" ? settled.value.tailscaleServeProblem : undefined;
    if (settled._tag === "Failure" || problem) {
      const error = settled._tag === "Failure" ? Cause.squash(settled.cause) : undefined;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not reclaim port ${{ port: String(port) }}`,
          description: problem
            ? tailscaleServeProblemText(problem, m)
            : (thrownErrorMessage(error, m) ??
              gt`Check that Tailscale is running on this machine, then try again.`),
        }),
      );
    }
    setIsUpdatingTailscaleServe(false);
  };

  const handleConfirmTailscaleServeDisable = async () => {
    if (
      !desktopBridge ||
      primaryEnvironmentId === null ||
      !readEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope)
    )
      return;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureMutationError(null);
    const settled = await settlePromise(async () => {
      await desktopBridge.setTailscaleServeEnabled({
        enabled: false,
        port: desktopServerExposureState?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT,
      });
      refreshDesktopNetworkAccessState();
      setDisableTailscaleServeDialogOpen(false);
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`It is still on. Try again.`;
      setDesktopServerExposureMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not disable Tailscale HTTPS`,
          description: message,
        }),
      );
    }
    setIsUpdatingTailscaleServe(false);
  };

  const handleStartTailscaleServeDisable = () => {
    setDisableTailscaleServeDialogOpen(true);
  };

  const handleRevokeDesktopPairingLink = async (id: string) => {
    if (
      accessEnvironmentId === null ||
      !readEnvironmentScope(accessEnvironmentId, AuthAccessWriteScope)
    )
      return;
    setRevokingDesktopPairingLinkId(id);
    setDesktopAccessManagementMutationError(null);
    const result = await revokePairingLink({ environmentId: accessEnvironmentId, input: { id } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`The link still works. Try again.`;
      setDesktopAccessManagementMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not revoke the pairing link`,
          description: message,
        }),
      );
    }
    setRevokingDesktopPairingLinkId(null);
  };

  const handleRevokeOtherDesktopClients = async () => {
    if (
      accessEnvironmentId === null ||
      !readEnvironmentScope(accessEnvironmentId, AuthAccessWriteScope)
    )
      return;
    setIsRevokingOtherDesktopClients(true);
    setDesktopAccessManagementMutationError(null);
    const result = await revokeOtherClients({ environmentId: accessEnvironmentId, input: null });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title:
          result.value === 1
            ? gt`Revoked 1 other client`
            : gt`${plural(
                { count: result.value },
                {
                  other: part`Revoked ${{ count: result.value }} clients`,
                },
              )}`,
        description: gt`They need a new pairing link to connect again.`,
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`The other clients can still connect. Try again.`;
      setDesktopAccessManagementMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not revoke other clients`,
          description: message,
        }),
      );
    }
    setIsRevokingOtherDesktopClients(false);
  };

  // T3 Connect devices waiting for approval have their own list.
  const visibleDesktopPairingLinks = desktopPairingLinks.filter(
    (pairingLink) => pairingLink.connectDeviceRequest === undefined,
  );
  // Older servers omit the list; they cannot hold devices for approval.
  const connectDevices =
    authAccessChanges.data?.type === "snapshot"
      ? (authAccessChanges.data.payload.connectDevices ?? null)
      : null;
  const updateAccessSettings = useUpdateEnvironmentSettings(accessEnvironmentId);
  // With approval off a revoked T3 Connect device signs straight back in, so offer to turn it
  // on. Older servers have no such setting, and revoking there goes ahead as before.
  const offersConnectApproval =
    canWriteAccess &&
    accessEnvironment?.serverConfig?.settings.requireConnectDeviceApproval === false;
  const requireConnectApproval = () =>
    new Promise<boolean>((resolve) =>
      updateAccessSettings(
        { requireConnectDeviceApproval: true },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
  const othersIncludeConnectDevices =
    (connectDevices?.length ?? 0) > 0 ||
    desktopClientSessions.some(
      (session) => !session.current && session.subject === CLOUD_CONNECT_SESSION_SUBJECT,
    );
  const tailscaleHttpsEndpoint = desktopAdvertisedEndpoints.find(isTailscaleHttpsEndpoint) ?? null;
  const visibleDesktopNetworkAdvertisedEndpoints = isLocalBackendNetworkAccessible
    ? desktopAdvertisedEndpoints.filter((endpoint) => !isTailscaleHttpsEndpoint(endpoint))
    : [];
  const visibleDesktopAdvertisedEndpoints = tailscaleHttpsEndpoint
    ? [...visibleDesktopNetworkAdvertisedEndpoints, tailscaleHttpsEndpoint]
    : visibleDesktopNetworkAdvertisedEndpoints;
  const defaultDesktopNetworkAdvertisedEndpoint = selectPairingEndpoint(
    visibleDesktopNetworkAdvertisedEndpoints,
    defaultAdvertisedEndpointKey,
  );
  const defaultDesktopAdvertisedEndpoint =
    defaultDesktopNetworkAdvertisedEndpoint ??
    selectPairingEndpoint(
      tailscaleHttpsEndpoint ? [tailscaleHttpsEndpoint] : [],
      defaultAdvertisedEndpointKey,
    );
  const defaultDesktopAdvertisedEndpointKey = defaultDesktopAdvertisedEndpoint
    ? endpointDefaultPreferenceKey(defaultDesktopAdvertisedEndpoint)
    : null;
  const handleSetDefaultAdvertisedEndpoint = (endpoint: AdvertisedEndpoint) => {
    setDefaultAdvertisedEndpointKey(endpointDefaultPreferenceKey(endpoint));
  };

  const renderNetworkAccessToggle = () => (
    <Switch
      checked={desktopServerExposureState?.mode === "network-accessible"}
      disabled={!desktopServerExposureState || isUpdatingDesktopServerExposure}
      onCheckedChange={(checked) => {
        setPendingDesktopServerExposureMode(checked ? "network-accessible" : "local-only");
      }}
      aria-label={gt`Enable network access`}
    />
  );
  const renderEndpointRows = () =>
    isAdvertisedEndpointListExpanded ? (
      <ul className="mh-set-indent">
        {visibleDesktopNetworkAdvertisedEndpoints.map((endpoint) => (
          <AdvertisedEndpointListRow
            key={endpoint.id}
            endpoint={endpoint}
            isDefault={
              endpointDefaultPreferenceKey(endpoint) === defaultDesktopAdvertisedEndpointKey
            }
            onSetDefault={handleSetDefaultAdvertisedEndpoint}
            onSetupTailscaleServe={handleStartTailscaleServeSetup}
            onDisableTailscaleServe={handleStartTailscaleServeDisable}
            isUpdatingTailscaleServe={isUpdatingTailscaleServe}
          />
        ))}
      </ul>
    ) : null;
  const applyWslSettingChange = async (apply: () => Promise<DesktopWslState>) => {
    if (
      !desktopBridge ||
      primaryEnvironmentId === null ||
      !readEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope)
    )
      return;
    setIsUpdatingWslBackend(true);
    setDesktopWslMutationError(null);
    const settled = await settlePromise(async () => {
      await apply();
      refreshDesktopWslState();
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`Nothing was changed. Try again.`;
      setDesktopWslMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not change the WSL backend`,
          description: message,
        }),
      );
      refreshDesktopWslState();
    }
    setIsUpdatingWslBackend(false);
  };

  const loadWslState = () => {
    setDesktopWslMutationError(null);
    refreshDesktopWslState();
  };

  const hasWslRegistrationToLose = environments.some((environment) =>
    isDesktopLocalConnectionTarget(environment.entry.target),
  );

  const handleSelectWslMode = (value: string) => {
    if (!desktopBridge || !desktopWslState) return;
    const defaultDistroName =
      desktopWslState.distros.find((distro) => distro.isDefault)?.name ?? null;
    if (value === BACKEND_VALUE_WSL_OFF) {
      // Unavailable WSL can remain wslOnly while disabled; switching to Windows must clear both.
      if (!desktopWslState.enabled && !desktopWslState.wslOnly) return;
      const wasWslOnly = desktopWslState.wslOnly;
      if (hasWslRegistrationToLose || wasWslOnly) {
        setPendingWslChange({ kind: "disable", wasWslOnly });
        return;
      }
      void applyWslSettingChange(() => desktopBridge.setWslBackendEnabled(false));
      return;
    }
    const nextDistro = value === BACKEND_VALUE_DEFAULT_WSL ? null : value;
    const resolvedNext = nextDistro ?? defaultDistroName;
    if (!desktopWslState.enabled) {
      setPendingWslChange({ kind: "enable", nextDistro });
      return;
    }
    const resolvedCurrent = desktopWslState.distro ?? defaultDistroName;
    if (resolvedCurrent === resolvedNext) return;
    if (hasWslRegistrationToLose || desktopWslState.wslOnly) {
      setPendingWslChange({ kind: "distro", nextDistro });
      return;
    }
    void applyWslSettingChange(() => desktopBridge.setWslDistro(nextDistro));
  };

  const handleConfirmEnableWsl = (mode: "both" | "wsl-only") => {
    if (!desktopBridge || !pendingWslChange || pendingWslChange.kind !== "enable") return;
    const nextDistro = pendingWslChange.nextDistro;
    setPendingWslChange(null);
    const persistedDistro = desktopWslState?.distro ?? null;
    void applyWslSettingChange(() =>
      applyWslEnableSelection({
        bridge: desktopBridge,
        mode,
        nextDistro,
        persistedDistro,
      }),
    );
  };

  const handleToggleWslOnly = (enabled: boolean) => {
    if (!desktopBridge || !desktopWslState || desktopWslState.wslOnly === enabled) return;
    setPendingWslChange({ kind: "wsl-only", nextValue: enabled });
  };

  const handleConfirmWslChange = () => {
    if (!desktopBridge || !pendingWslChange) return;
    const change = pendingWslChange;
    if (change.kind === "enable") return;
    setPendingWslChange(null);
    if (change.kind === "disable") {
      void applyWslSettingChange(async () => {
        const next = await desktopBridge.setWslBackendEnabled(false);
        if (change.wasWslOnly) {
          return await desktopBridge.setWslOnly(false);
        }
        return next;
      });
      return;
    }
    if (change.kind === "distro") {
      void applyWslSettingChange(() => desktopBridge.setWslDistro(change.nextDistro));
      return;
    }
    void applyWslSettingChange(() => desktopBridge.setWslOnly(change.nextValue));
  };

  const renderWslRow = () => {
    if (!desktopWslState) {
      if (
        isWslSettingsRowVisible({ state: null, error: desktopWslError }) &&
        canManageLocalBackend
      ) {
        return (
          <SettingsRow
            {...searchableSetting("wsl-backend")}
            description={gt`Could not read how WSL is set up on this machine.`}
            status={
              <span className="mh-set-machine-word" data-tone="bad">
                {desktopWslError}
              </span>
            }
            control={
              <Button
                size="sm"
                variant="outline"
                onClick={loadWslState}
                disabled={isLoadingWslState}
              >
                {isLoadingWslState ? gt`Retrying…` : gt`Retry`}
              </Button>
            }
          />
        );
      }
      return null;
    }
    if (!isWslSettingsRowVisible({ state: desktopWslState, error: desktopWslError })) {
      return null;
    }
    if (!desktopWslState.available) {
      return (
        <SettingsRow
          {...searchableSetting("wsl-backend")}
          description={gt`WSL is not available, so agents run on Windows. Switch to Windows to keep it that way.`}
          status={
            desktopWslError ? (
              <span className="mh-set-machine-word" data-tone="bad">
                {desktopWslError}
              </span>
            ) : null
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={isUpdatingWslBackend}
              onClick={() => handleSelectWslMode(BACKEND_VALUE_WSL_OFF)}
            >
              <T>Switch to Windows</T>
            </Button>
          }
        />
      );
    }
    const defaultDistroName =
      desktopWslState.distros.find((distro) => distro.isDefault)?.name ?? null;
    const selectValue = !desktopWslState.enabled
      ? BACKEND_VALUE_WSL_OFF
      : (desktopWslState.distro ?? defaultDistroName ?? BACKEND_VALUE_DEFAULT_WSL);
    const selectLabel =
      selectValue === BACKEND_VALUE_WSL_OFF
        ? gt({ context: "WSL backend is off" })`Off`
        : selectValue === BACKEND_VALUE_DEFAULT_WSL
          ? gt`Default distro`
          : selectValue;
    return (
      <>
        <SettingsRow
          {...searchableSetting("wsl-backend")}
          description={gt`Run agents in a WSL distro as well as on Windows. Projects stay on the file system they are on.`}
          status={
            desktopWslError ? (
              <span className="mh-set-machine-word" data-tone="bad">
                {desktopWslError}
              </span>
            ) : desktopWslState.preflightError ? (
              <span className="mh-set-machine-word" data-tone="bad">
                <T>
                  WSL could not start: <Var>{desktopWslState.preflightError}</Var>
                </T>
              </span>
            ) : null
          }
          control={
            <Select
              value={selectValue}
              onValueChange={(value) => {
                if (typeof value !== "string") return;
                handleSelectWslMode(value);
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-72"
                aria-label={gt`WSL backend`}
                disabled={isUpdatingWslBackend}
              >
                <SelectValue>{selectLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value={BACKEND_VALUE_WSL_OFF}>
                  {gt({ context: "WSL backend is off" })`Off`}
                </SelectItem>
                {desktopWslState.distros.length === 0 ? (
                  <SelectItem hideIndicator value={BACKEND_VALUE_DEFAULT_WSL}>
                    <T>Default distro</T>
                  </SelectItem>
                ) : (
                  desktopWslState.distros.map((distro) => (
                    <SelectItem hideIndicator key={distro.name} value={distro.name}>
                      {distro.name}
                      {distro.isDefault ? ` ${gt`(default)`}` : ""}
                    </SelectItem>
                  ))
                )}
              </SelectPopup>
            </Select>
          }
        />
        {desktopWslState.enabled ? (
          <SettingsRow
            title={gt`WSL only`}
            description={gt`Run agents only in WSL, not on Windows. codeQomposer restarts when this changes.`}
            className="mh-set-indent"
            control={
              <Switch
                checked={desktopWslState.wslOnly}
                disabled={isUpdatingWslBackend}
                onCheckedChange={(checked) => handleToggleWslOnly(checked)}
                aria-label={gt`Run WSL only`}
              />
            }
          />
        ) : null}
      </>
    );
  };

  const tailscaleEnabled = desktopServerExposureState?.tailscaleServeEnabled === true;
  const savedTailscaleProblem = desktopServerExposureState?.tailscaleServeProblem;
  // A slow or failed route check says nothing once the address itself answers.
  const shownTailscaleProblem =
    savedTailscaleProblem?.reason === "unreadable" && tailscaleHttpsEndpoint?.status === "available"
      ? undefined
      : savedTailscaleProblem;
  const sharingSetup =
    canManageLocalBackend && remoteClientsDenial === undefined
      ? sharingSetupState(desktopServerExposureState, visibleDesktopAdvertisedEndpoints)
      : "ready";
  const renderSharingSetupNotice = () =>
    sharingSetup === "ready" ? null : (
      <div className="mh-set-notice">
        <p>
          {sharingSetup === "off"
            ? gt`Network access and Tailscale HTTPS are off, so Create link gives only a code. Turn on Network access to get a link devices on your network can open. codeQomposer then looks for Tailscale, and you can set up Tailscale HTTPS too.`
            : sharingSetup === "tailscale-unavailable"
              ? gt`Tailscale HTTPS is on, but its address is not answering, so Create link gives only a code. Check Tailscale HTTPS in Sharing and access, or turn on Network access to get a link for devices on your network.`
              : gt`Network access is on, but this machine has no network address to put in a link, so Create link gives only a code. Connect it to a network, then come back here.`}
        </p>
        {sharingSetup === "no-address" ? null : (
          <div>
            <Button
              size="sm"
              variant="outline"
              disabled={isUpdatingDesktopServerExposure}
              onClick={() => setPendingDesktopServerExposureMode("network-accessible")}
            >
              <T>Turn on network access</T>
            </Button>
          </div>
        )}
      </div>
    );
  const renderTailscaleRow = () => (
    <SettingsRow
      {...searchableSetting("tailscale-https")}
      description={
        tailscaleHttpsEndpoint?.status === "available"
          ? gt`Reachable at ${{ url: tailscaleHttpsEndpoint.httpBaseUrl }}`
          : tailscaleEnabled
            ? gt`Not connected`
            : tailscaleHttpsEndpoint
              ? gt`Give this machine an HTTPS address that your Tailscale devices can open.`
              : missingTailscaleEndpointDescription(desktopServerExposureState, m)
      }
      status={
        shownTailscaleProblem ? (
          <>
            <span className="mh-set-machine-word" data-tone="bad">
              {tailscaleServeProblemText(shownTailscaleProblem, m)}
            </span>
            <TailscaleReclaimButton
              problem={shownTailscaleProblem}
              disabled={isUpdatingTailscaleServe}
              onReclaim={handleStartTailscaleReclaim}
            />
            {tailscaleHttpsEndpoint && shownTailscaleProblem.reason !== "unreadable" ? (
              <Button
                size="xs"
                variant="outline"
                disabled={isUpdatingTailscaleServe}
                onClick={() => handleStartTailscaleServeSetup(tailscaleHttpsEndpoint)}
              >
                <T>Choose another port</T>
              </Button>
            ) : null}
          </>
        ) : null
      }
      control={
        <Switch
          checked={tailscaleEnabled}
          disabled={isUpdatingTailscaleServe || (!tailscaleEnabled && !tailscaleHttpsEndpoint)}
          onCheckedChange={(checked) => {
            if (!checked) handleStartTailscaleServeDisable();
            else if (tailscaleHttpsEndpoint) handleStartTailscaleServeSetup(tailscaleHttpsEndpoint);
          }}
          aria-label={gt`Enable Tailscale HTTPS`}
        />
      }
      managed={tailscaleEnabled ? undefined : remoteClientsDenial}
    />
  );
  const renderNetworkAccessRow = () => (
    <SettingsRow
      {...searchableSetting("network-access")}
      description={
        isLocalBackendNetworkAccessible ? (
          <NetworkAccessDescription
            endpoint={defaultDesktopNetworkAdvertisedEndpoint}
            hiddenEndpointCount={
              pairingOnly ? 0 : Math.max(visibleDesktopNetworkAdvertisedEndpoints.length - 1, 0)
            }
            expanded={isAdvertisedEndpointListExpanded}
            onToggleExpanded={() => setIsAdvertisedEndpointListExpanded((expanded) => !expanded)}
            fallback={
              desktopServerExposureState?.endpointUrl
                ? gt`Reachable at ${{ url: desktopServerExposureState.endpointUrl }}`
                : desktopServerExposureState?.advertisedHost
                  ? gt`On for every network. Pairing links use ${{ host: desktopServerExposureState.advertisedHost }}.`
                  : gt`On for every network.`
            }
          />
        ) : desktopServerExposureState ? (
          gt`Local network access is off.`
        ) : desktopServerExposureError ? (
          gt`Could not read whether other devices can connect.`
        ) : (
          gt`Loading…`
        )
      }
      status={
        desktopServerExposureError ? (
          <span className="mh-set-machine-word" data-tone="bad">
            {desktopServerExposureError}
          </span>
        ) : null
      }
      control={renderNetworkAccessToggle()}
      managed={isLocalBackendNetworkAccessible ? undefined : remoteClientsDenial}
    />
  );
  const renderDisabledNetworkAccessRow = () => (
    <SettingsRow
      {...searchableSetting("network-access")}
      description={
        desktopBridge
          ? gt`This connection cannot see or change network access.`
          : isLocalBackendNetworkAccessible
            ? gt`Other devices can connect. This is set where the server starts.`
            : currentAuthPolicy === "loopback-browser"
              ? gt`Local network access is off. To let other devices in, start the server with a host other devices can reach.`
              : gt`It is not known whether other devices can connect.`
      }
      control={
        !desktopBridge &&
        (currentAuthPolicy === "remote-reachable" || currentAuthPolicy === "loopback-browser") ? (
          <Switch
            checked={isLocalBackendNetworkAccessible}
            disabled
            aria-label={gt`Enable network access`}
          />
        ) : undefined
      }
    />
  );

  const accessServerConfig = accessEnvironment?.serverConfig ?? null;
  const accessPolicy = accessServerConfig?.managedPolicy;
  const canCreateLinks =
    canWriteAccess && managedCapabilityDenial(accessPolicy, "remoteClients", m) === undefined;
  const previewTunnelDenial =
    managedCapabilityDenial(accessPolicy, "previewTunnel", m) ??
    (accessPolicy !== undefined && isManagedSettingPath(accessPolicy, "enablePreviewTunnel")
      ? gt`Managed by ${{ organization: accessPolicy.organization }}.`
      : undefined);

  if (!isReady && accessEnvironment === null) {
    return (
      <p role="status" className="mh-set-hint">
        <T>Loading environments</T>
      </p>
    );
  }
  if (accessEnvironmentId === null || accessEnvironment === null) {
    return (
      <SettingsSection {...searchableSetting("connections-environment")} hideTitle>
        <div className="mh-set-empty">
          <h3>
            <T>No environment selected</T>
          </h3>
          <p>
            <T>Connect an environment to see and change who may reach it.</T>
          </p>
          <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
            <T>Connections</T>
          </Button>
        </div>
      </SettingsSection>
    );
  }

  const connected = accessEnvironment.connection.phase === "connected";
  const session = accessSessionState.data;
  const grantedCount =
    connected &&
    !accessSessionState.hasError &&
    !accessSessionState.isPending &&
    session?.authenticated
      ? AUTH_SCOPE_OPTIONS.filter(({ scope }) => sessionGrantsScope(session, scope)).length
      : null;
  const clientsKnown =
    canReadAccess &&
    authAccessChanges.error === null &&
    authAccessChanges.data?.type === "snapshot";
  const revokeOthers = canWriteAccess ? (
    <RevokeOtherClientsAction
      environmentLabel={accessEnvironment.label}
      clientSessions={clientsKnown ? desktopClientSessions : null}
      isRevoking={isRevokingOtherDesktopClients}
      offersApproval={offersConnectApproval && othersIncludeConnectDevices}
      requireApproval={requireConnectApproval}
      onRevoke={handleRevokeOtherDesktopClients}
    />
  ) : null;
  const serverVersion = accessServerConfig?.environment.serverVersion;
  const version =
    serverVersion === undefined
      ? undefined
      : versionName(serverVersion, isCodeQomposerServer(accessServerConfig?.environment));
  const address = isPrimaryAccess ? primaryEnvironment?.displayUrl : accessEnvironment.displayUrl;

  if (
    pairingOnly &&
    (!isPrimaryAccess || !canReadAccess || !canCreateLinks || !accessServerConfig || !connected)
  ) {
    return <p className="mh-set-hint">{gt`Pairing is unavailable on this connection.`}</p>;
  }
  const createLinkAction =
    (!canReadAccess || !isPrimaryAccess) && canCreateLinks ? (
      <div className="mh-set-actions">
        <UseInAnotherAppAction environmentId={accessEnvironmentId} />
        <MachineInvite
          machine={{
            environment: accessEnvironment,
            id: accessEnvironmentId,
            label: accessEnvironment.label,
            connected,
            primary: isPrimaryAccess,
          }}
        />
      </div>
    ) : canWriteAccess ? (
      <AuthorizedClientsHeaderAction
        pairingOnly={pairingOnly}
        codeOnly={sharingSetup !== "ready"}
        environmentId={accessEnvironmentId}
        delegatableScopes={currentSessionScopes ?? []}
        onPairingLinkCreated={handlePairingLinkCreated}
      />
    ) : null;
  const pairingActions = {
    createdPairingCredentials,
    sharedPairingLinkId: newestPairingLinkId,
    revokingPairingLinkId: revokingDesktopPairingLinkId,
    onRevokePairingLink: handleRevokeDesktopPairingLink,
    canRevoke: canWriteAccess,
  };
  const endpointUrl = privatePairingAddress({
    isPrimary: isPrimaryAccess,
    hasDesktopBridge: !!desktopBridge,
    targetTag: accessEnvironment.entry.target._tag,
    displayUrl: accessEnvironment.displayUrl,
    directEndpoints: accessServerConfig?.directEndpoints,
    desktopNetworkAccess: desktopServerExposureState
      ? {
          mode: desktopServerExposureState.mode,
          endpointUrl: desktopServerExposureState.endpointUrl,
          advertisedEndpoints: desktopAdvertisedEndpoints,
        }
      : null,
    currentHref: isSameOriginBrowserPrimary() ? window.location.href : null,
  });
  const renderPairing = () => {
    const links = visibleDesktopPairingLinks.filter((link) =>
      createdPairingCredentials.has(link.id),
    );
    return (
      <div className="mh-set-group wrap-anywhere pb-2">
        {canManageLocalBackend && desktopBridge ? (
          <>
            {isLocalBackendNetworkAccessible || !tailscaleHttpsEndpoint
              ? renderNetworkAccessRow()
              : null}
            {renderTailscaleRow()}
          </>
        ) : (
          <p className="mh-set-hint">
            <T>
              To enable Tailscale HTTPS, open Settings → Connections → Sharing and access in the
              desktop app on the primary computer.
            </T>
          </p>
        )}
        {renderSharingSetupNotice()}
        <SettingsRow
          title={gt`One-time pairing link`}
          description={
            endpointUrl
              ? gt`Create a link, then scan the QR code or open the link on a device that can reach ${{ address: endpointUrl }}.`
              : gt`No private address is available. Use the pairing code with an address the other device can reach.`
          }
          control={
            clientsKnown ? (
              createLinkAction
            ) : authAccessChanges.error !== null ? (
              <Button size="sm" variant="outline" onClick={authAccessChanges.refresh}>
                <T>Try again</T>
              </Button>
            ) : (
              <Spinner size="sm" />
            )
          }
        />
        {authAccessChanges.error !== null || desktopAccessManagementMutationError ? (
          <p role="alert" className="mh-set-hint" data-tone="bad">
            {authAccessChanges.error ?? desktopAccessManagementMutationError}
          </p>
        ) : null}
        {clientsKnown && links.length > 0 ? (
          <PairingLinks
            directOnly
            servedByEnvironment={false}
            endpointUrl={endpointUrl}
            endpoints={EMPTY_ADVERTISED_ENDPOINTS}
            defaultEndpointKey={null}
            pairingLinks={links}
            {...pairingActions}
          />
        ) : null}
        <p className="mh-set-hint">
          <T>
            Paired devices keep access until you revoke it in Settings → Connections → Sharing and
            access.
          </T>
        </p>
      </div>
    );
  };

  const renderSettings = () => (
    <>
      <SettingsSection
        {...searchableSetting("connections-environment")}
        title={isPrimaryAccess ? gt`This machine` : accessEnvironment.label}
        titleAction={
          isPrimaryAccess ? (
            <span
              className="mh-set-quiet mh-set-machine-name"
              dir={textDirection(accessEnvironment.label)}
            >
              {accessEnvironment.label}
            </span>
          ) : null
        }
        headerAction={
          <MachineMenu
            key={accessEnvironmentId}
            environment={accessEnvironment}
            primary={isPrimaryAccess}
          />
        }
      >
        {accessPolicy ? (
          <div className="mh-set-hint">
            <ManagedByOrganization policy={accessPolicy} />
          </div>
        ) : null}
        <BrowserAccess
          address={
            !canReadAccess || !connected
              ? null
              : isPrimaryAccess
                ? endpointUrl
                : remoteBrowserAddress({
                    targetTag: accessEnvironment.entry.target._tag,
                    displayUrl: accessEnvironment.displayUrl,
                    directEndpoints: accessServerConfig?.directEndpoints,
                  })
          }
          primary={isPrimaryAccess}
          allowed={canReadAccess}
        />
        {canManageLocalBackend || version !== undefined ? (
          <SettingsRow
            title={gt`Version`}
            description={
              canManageLocalBackend && primaryServerUpdateState.status !== "idle" ? (
                <ServerUpdateProgress state={primaryServerUpdateState} />
              ) : version === undefined ? (
                (address ?? gt`Loading…`)
              ) : address ? (
                gt`${{ version }}, reached at ${{ address }}`
              ) : (
                version
              )
            }
            control={
              !canManageLocalBackend ? undefined : primaryVersionMismatch &&
                primaryEnvironmentId !== null &&
                primaryServerUpdateState.status !== "running" ? (
                <ServerUpdateAction
                  size="sm"
                  environmentId={primaryEnvironmentId}
                  serverLabel={
                    primaryEnvironment
                      ? gt`${{ environment: primaryEnvironment.label }} server`
                      : gt`server`
                  }
                  selfUpdate={resolveServerSelfUpdateCapability(primaryServerConfig)}
                  installation={primaryServerConfig?.environment.capabilities.serverInstallation}
                  desktopAppUpdate={supportsDesktopAppUpdate(primaryServerConfig)}
                  targetVersion={primaryVersionMismatch.clientVersion}
                  label={
                    primaryServerUpdateState.status === "failed"
                      ? gt`Retry update`
                      : gt`Update to ${{ version: versionName(primaryVersionMismatch.clientVersion, isCodeQomposerBuild) }}`
                  }
                />
              ) : primaryServerUpdateState.status === "idle" && primaryServerConfig ? (
                <LocalVersionStatusLabel />
              ) : undefined
            }
          />
        ) : null}
        {canManageLocalBackend && desktopBridge ? (
          <>
            {renderNetworkAccessRow()}
            {renderEndpointRows()}
            {renderTailscaleRow()}
            {renderWslRow()}
          </>
        ) : canManageLocalBackend ? (
          renderDisabledNetworkAccessRow()
        ) : null}
        {canReadRelay || canManageRelay ? (
          <CloudLinkRow
            environmentId={accessEnvironmentId}
            canReadRelay={canReadRelay}
            canManageRelay={canManageRelay}
            connectDeviceApproval={
              accessServerConfig?.settings.requireConnectDeviceApproval === undefined
                ? null
                : {
                    required: accessServerConfig.settings.requireConnectDeviceApproval,
                    canManage: canWriteAccess,
                  }
            }
          />
        ) : null}
        {isPrimaryAccess ? <LocalEnvironmentMcpUrlRow entry={accessEnvironment.entry} /> : null}
      </SettingsSection>

      {canReadAccess || canWriteAccess ? (
        <SettingsSection
          id="authorized-clients"
          title={gt`Paired clients`}
          description={
            canCreateLinks
              ? gt`Create a one-time link for a phone, browser or app. Review its permissions before sharing.`
              : gt`Review which devices and apps can use this host.`
          }
          headerAction={createLinkAction}
        >
          {renderSharingSetupNotice()}
          {canReadAccess ? (
            <>
              {authAccessChanges.error !== null ? (
                <div className="mh-set-notice">
                  <p role="alert">
                    {gt`Could not read who connects here. ${{ reason: authAccessChanges.error }}`}
                  </p>
                  <div>
                    <Button size="sm" variant="outline" onClick={authAccessChanges.refresh}>
                      <T>Try again</T>
                    </Button>
                  </div>
                </div>
              ) : null}
              {desktopAccessManagementMutationError ? (
                <p className="mh-set-hint" data-tone="bad">
                  {desktopAccessManagementMutationError}
                </p>
              ) : null}
              {authAccessChanges.error !== null && authAccessChanges.data === null ? null : (
                <MachineAccess
                  environment={accessEnvironment}
                  servedByEnvironment={isPrimaryAccess}
                  endpointUrl={desktopServerExposureState?.endpointUrl}
                  endpoints={visibleDesktopAdvertisedEndpoints}
                  defaultEndpointKey={defaultDesktopAdvertisedEndpointKey}
                  createdPairingCredentials={createdPairingCredentials}
                  sharedPairingLinkId={newestPairingLinkId}
                  canCreate={canCreateLinks}
                  foot={clientsKnown ? revokeOthers : null}
                />
              )}
            </>
          ) : (
            <p className="mh-set-hint">
              <T>This connection can create access links but cannot view authorized clients.</T>
            </p>
          )}
          {clientsKnown || isLoadingDesktopAccessManagement || revokeOthers === null ? null : (
            <div className="mh-set-machine-foot">{revokeOthers}</div>
          )}
        </SettingsSection>
      ) : connected && currentSessionScopes !== null ? (
        <SettingsSection id="authorized-clients" title={gt`Paired clients`}>
          <p className="mh-set-hint">
            <T>This connection cannot see or change who connects here.</T>
          </p>
        </SettingsSection>
      ) : null}
      {accessServerConfig?.environment.capabilities.previewTunnelSetting ? (
        <SettingsSection title={searchableSetting("preview-tunnel").title} hideTitle>
          <SettingsRow
            {...searchableSetting("preview-tunnel")}
            description={gt`Lets other devices open this machine's local servers: browser tabs loaded on the device, Open on this device, and port forwarding. Off: browser tabs stream from this machine.`}
            managed={previewTunnelDenial}
            control={
              <Switch
                checked={allowsPreviewTunnel(accessServerConfig)}
                disabled={!canWriteAccess}
                aria-label={gt`Allow the preview tunnel`}
                onCheckedChange={(enabled) =>
                  void updateAccessSettings({ enablePreviewTunnel: enabled })
                }
              />
            }
          />
        </SettingsSection>
      ) : null}
      <FoldedSettingsSection
        {...searchableSetting("connection-permissions")}
        headerPlacement="outside"
        control={
          grantedCount === null ? null : (
            <span className="mh-set-machine-word">
              {gt`${{ granted: grantedCount }} of ${{ total: AUTH_SCOPE_OPTIONS.length }} allowed`}
            </span>
          )
        }
      >
        <SessionPermissions environmentId={accessEnvironmentId} connected={connected} />
      </FoldedSettingsSection>
    </>
  );

  return (
    <>
      {pairingOnly ? renderPairing() : renderSettings()}
      <AlertDialog
        open={pendingDesktopServerExposureMode !== null && canManageLocalBackend}
        onOpenChange={(open) => {
          if (!open && !isUpdatingDesktopServerExposure) setPendingDesktopServerExposureMode(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDesktopServerExposureMode === "network-accessible"
                ? gt`Enable network access?`
                : gt`Disable network access?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDesktopServerExposureMode === "network-accessible"
                ? gt`Let your other devices connect to codeQomposer over the network. Pair devices to give them access. codeQomposer will restart.`
                : gt`Devices connected over your local network will disconnect. Existing tunnels, such as Tailscale HTTPS, keep working. codeQomposer will restart.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingDesktopServerExposure}
              render={<Button variant="outline" disabled={isUpdatingDesktopServerExposure} />}
            >
              <span className="[text-box:trim-both_cap_alphabetic]">
                <T>Cancel</T>
              </span>
            </AlertDialogClose>
            <Button
              variant="default"
              onClick={handleConfirmDesktopServerExposureChange}
              disabled={
                !canManageLocalBackend ||
                pendingDesktopServerExposureMode === null ||
                isUpdatingDesktopServerExposure
              }
            >
              {isUpdatingDesktopServerExposure && <Spinner size="sm" />}
              <span className="[text-box:trim-both_cap_alphabetic]">
                {isUpdatingDesktopServerExposure
                  ? gt`Restarting…`
                  : pendingDesktopServerExposureMode === "network-accessible"
                    ? gt`Restart and enable`
                    : gt`Restart and disable`}
              </span>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <AlertDialog
        open={isWslConfirmDialogOpen && canManageLocalBackend}
        onOpenChange={(open) => {
          if (isUpdatingWslBackend) return;
          if (!open) setPendingWslChange(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingWslChange?.kind === "disable"
                ? pendingWslChange.wasWslOnly
                  ? gt`Turn off WSL and switch back to Windows?`
                  : gt`Disable WSL?`
                : pendingWslChange?.kind === "distro"
                  ? gt`Switch WSL distro?`
                  : pendingWslChange?.kind === "enable"
                    ? gt`Run agents in WSL?`
                    : pendingWslChange?.nextValue
                      ? gt`Run agents only in WSL?`
                      : gt`Run agents on Windows again?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingWslChange?.kind === "disable"
                ? pendingWslChange.wasWslOnly
                  ? gt`codeQomposer will restart on Windows. Conversations and projects in WSL stay safe in the distro, and come back when you turn WSL on again.`
                  : gt`WSL will stop running agents. Conversations and projects in WSL stay safe in the distro, and come back when you turn WSL on again.`
                : pendingWslChange?.kind === "distro"
                  ? gt`codeQomposer will restart in the new distro. Work still running in the current distro will be interrupted.`
                  : pendingWslChange?.kind === "enable"
                    ? gt`Run agents in WSL as well as on Windows, or only in WSL? You can change this here later.`
                    : pendingWslChange?.nextValue
                      ? gt`codeQomposer will restart and run only in WSL. Projects on Windows cannot be reached until you turn this off again.`
                      : gt`codeQomposer will restart and run on Windows as well as in WSL.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingWslBackend}
              render={<Button variant="outline" disabled={isUpdatingWslBackend} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            {pendingWslChange?.kind === "enable" ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => handleConfirmEnableWsl("wsl-only")}
                  disabled={isUpdatingWslBackend || !canManageLocalBackend}
                >
                  {isUpdatingWslBackend ? (
                    <>
                      <Spinner size="sm" />
                      <T>Applying…</T>
                    </>
                  ) : (
                    gt`Use only WSL`
                  )}
                </Button>
                <Button
                  variant="default"
                  onClick={() => handleConfirmEnableWsl("both")}
                  disabled={isUpdatingWslBackend || !canManageLocalBackend}
                >
                  {isUpdatingWslBackend ? (
                    <>
                      <Spinner size="sm" />
                      <T>Applying…</T>
                    </>
                  ) : (
                    gt`Run on both`
                  )}
                </Button>
              </>
            ) : (
              <Button
                variant={
                  pendingWslChange?.kind === "disable" ||
                  (pendingWslChange?.kind === "wsl-only" && pendingWslChange.nextValue)
                    ? "destructive"
                    : "default"
                }
                onClick={handleConfirmWslChange}
                disabled={isUpdatingWslBackend || !canManageLocalBackend}
              >
                {isUpdatingWslBackend ? (
                  <>
                    <Spinner size="sm" />
                    <T>Applying…</T>
                  </>
                ) : pendingWslChange?.kind === "disable" ? (
                  pendingWslChange.wasWslOnly ? (
                    gt`Switch to Windows`
                  ) : (
                    gt`Disable WSL`
                  )
                ) : pendingWslChange?.kind === "distro" ? (
                  gt`Switch distro`
                ) : pendingWslChange?.nextValue ? (
                  gt`Restart and enable`
                ) : (
                  gt`Restart and disable`
                )}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <AlertDialog
        open={disableTailscaleServeDialogOpen && canManageLocalBackend}
        onOpenChange={(open) => {
          if (isUpdatingTailscaleServe) return;
          setDisableTailscaleServeDialogOpen(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Disable Tailscale HTTPS?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                codeQomposer will restart, and devices that use the Tailscale address will
                disconnect.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingTailscaleServe}
              render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => void handleConfirmTailscaleServeDisable()}
              disabled={isUpdatingTailscaleServe || !canManageLocalBackend}
            >
              {isUpdatingTailscaleServe ? (
                <>
                  <Spinner size="sm" />
                  <T>Restarting…</T>
                </>
              ) : (
                gt`Restart and disable`
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <AlertDialog
        open={reclaimDialogOpen && canManageLocalBackend}
        onOpenChange={(open) => {
          if (isUpdatingTailscaleServe) return;
          setReclaimDialogOpen(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt`Reclaim port ${{ port: String(reclaimRequest?.port ?? "") }}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {gt`Tailscale port ${{ port: String(reclaimRequest?.port ?? "") }} points to local port ${{ localPort: String(reclaimRequest?.reclaimPort ?? "") }}, where nothing is running. codeQomposer will point it here instead and restart, so saved links on this port work again. If another app uses that local port, cancel and choose another port.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingTailscaleServe}
              render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              onClick={() => void handleConfirmTailscaleReclaim()}
              disabled={isUpdatingTailscaleServe || !canManageLocalBackend}
            >
              {isUpdatingTailscaleServe ? (
                <>
                  <Spinner size="sm" />
                  <T>Restarting…</T>
                </>
              ) : (
                gt`Restart and reclaim`
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <Dialog
        open={pendingTailscaleServeEndpoint !== null}
        onOpenChange={(open) => {
          if (isUpdatingTailscaleServe) return;
          if (!open) setPendingTailscaleServeEndpoint(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Set up Tailscale HTTPS</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                codeQomposer will restart and ask Tailscale to serve this machine at an HTTPS
                address.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id={`${tailscalePortId}-form`}
              className="mh-set-machine-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleConfirmTailscaleServeSetup();
              }}
            >
              <div className="mh-set-machine-field">
                <label htmlFor={tailscalePortId} className="mh-set-machine-label">
                  <T>HTTPS port</T>
                </label>
                <Input
                  id={tailscalePortId}
                  inputMode="numeric"
                  value={tailscaleServePortInput}
                  onChange={(event) => {
                    setTailscaleServePortInput(event.target.value);
                    if (parsePort(event.target.value) !== null) {
                      setTailscalePortProblemShown(false);
                    }
                  }}
                  onBlur={() => setTailscalePortProblemShown(tailscaleServePort === null)}
                  aria-invalid={tailscalePortProblemShown || tailscalePortTaken || undefined}
                  aria-describedby={
                    tailscalePortProblemShown || setupTailscaleProblem
                      ? `${tailscalePortId}-problem`
                      : undefined
                  }
                  disabled={isUpdatingTailscaleServe}
                />
                {tailscalePortProblemShown ? (
                  <p id={`${tailscalePortId}-problem`} className="mh-set-machine-problem">
                    <T>Enter a port from 1 to 65535.</T>
                  </p>
                ) : setupTailscaleProblem ? (
                  <p
                    id={`${tailscalePortId}-problem`}
                    role="alert"
                    className="mh-set-machine-problem"
                  >
                    {tailscaleServeProblemText(setupTailscaleProblem, m)}{" "}
                    {setupTailscaleProblem.reason === "unreadable"
                      ? gt`Nothing was changed. Try again.`
                      : gt`Choose a different port, such as ${{ suggestion: setupTailscaleProblem.port === 8443 ? "10000" : "8443" }}.`}
                  </p>
                ) : null}
                {!tailscalePortProblemShown &&
                setupTailscaleProblem?.reclaimablePort !== undefined ? (
                  <div>
                    <TailscaleReclaimButton
                      problem={setupTailscaleProblem}
                      disabled={isUpdatingTailscaleServe}
                      onReclaim={handleStartTailscaleReclaim}
                    />
                  </div>
                ) : null}
              </div>
              <dl className="mh-set-facts">
                <dt>
                  <T>Address</T>
                </dt>
                <dd>{pendingTailscaleServeBaseUrl ?? gt`Known once Tailscale has set it up`}</dd>
              </dl>
            </form>
          </DialogPanel>
          <DialogFooter variant="bare">
            <DialogClose
              disabled={isUpdatingTailscaleServe}
              render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
            >
              <T>Cancel</T>
            </DialogClose>
            <Button
              type="submit"
              form={`${tailscalePortId}-form`}
              disabled={isUpdatingTailscaleServe}
            >
              {isUpdatingTailscaleServe ? (
                <>
                  <Spinner size="sm" />
                  <T>Restarting…</T>
                </>
              ) : (
                gt`Restart and enable`
              )}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
