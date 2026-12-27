import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { SessionPermissions } from "./SessionPermissions";
import {
  ChevronRightIcon,
  EllipsisIcon,
  PencilIcon,
  RouteIcon,
  PinIcon,
  PinOffIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import {
  AuthRelayWriteScope,
  type EnvironmentId,
  connectReachabilityHelpUrl,
  formatConnectReachable,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import {
  connectionRoutes,
  hasSavedBearerRoute,
  connectionErrorText,
  environmentMcpUrl,
  localEnvironmentMcpUrl,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { isCodeQomposerServer } from "@t3tools/client-runtime/environment";
import { isCodeQomposerBuild } from "@t3tools/shared/releaseResource";
import * as Option from "effect/Option";
import { mSource, msg, T, useGT, useMessages, plural, part } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSetEnvironmentPinned } from "../../hooks/useEnvironmentPin";
import { EnvironmentIconMenu } from "./EnvironmentIconPicker";
import { EnvironmentRoutesList } from "./EnvironmentRoutesList";
import { RenameEnvironmentDialog } from "./RenameEnvironmentDialog";
import {
  ConnectionDiagnosisPanel,
  ConnectionDiagnosisSummary,
  useConnectionDiagnosis,
} from "./ConnectionDiagnosisDetails";
import { usePreparedConnection } from "~/state/session";
import { EnvironmentRow, environmentTransportLabel } from "./EnvironmentRow";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button, InlineButton } from "../ui/button";
import {
  resolveServerConfigVersionMismatch,
  resolveServerSelfUpdateCapability,
  supportsDesktopAppUpdate,
} from "~/versionSkew";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useRetainedCloudLink } from "~/cloud/cloudLinkState";
import { unlinkEnvironment } from "~/cloud/linkEnvironmentAtoms";
import { requestConfirmDialog } from "../../confirmDialog";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useT3ConnectTurnOn } from "~/cloud/useT3ConnectTurnOn";
import { useCloudLinkController } from "~/cloud/useCloudLinkController";
import { usePrimaryCloudLinkState } from "~/cloud/cloudLinkState";
import { t3ConnectMcpUrl } from "~/cloud/t3ConnectState";
import { useManagedTunnelUsage } from "~/cloud/managedRelayState";
import { useT3ConnectAccountPage } from "../clerk/T3ConnectAccountPages";
import { TunnelLimitAlert, TunnelUsageMeter, TunnelUsageMeterSkeleton } from "../cloud/TunnelUsage";
import { environmentCatalog } from "~/connection/catalog";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { isLoopbackHostname } from "~/environments/primary/target";
import { readEnvironmentScope } from "~/state/session";
import { type EnvironmentPresentation, useRelayEnvironmentDiscovery } from "~/state/environments";
import { APP_VERSION } from "~/branding";
import { useVersionName } from "~/hooks/useVersionName";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { serverEnvironment } from "~/state/server";
import {
  OutdatedServerUpdateAction,
  ServerUpdateAction,
  ServerUpdateProgress,
} from "../ServerUpdateAction";
import { CloudEnvironmentConnectRows } from "../cloud/CloudEnvironmentConnectList";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";

type SavedBackendListRowProps = {
  environment: EnvironmentPresentation;
  removingEnvironmentId: EnvironmentId | null;
  onSetEnabled: (environmentId: EnvironmentId, enabled: boolean) => void;
  onSetPinned: (environmentId: EnvironmentId, pinned: boolean) => void;
  onRemove: (environment: EnvironmentPresentation) => void;
  onAddRoute: (environment: EnvironmentPresentation) => void;
  /** The map's details open on a machine's routes; the list keeps them folded. */
};

function savedBackendStatus(
  environment: EnvironmentPresentation,
  resolve: MessageResolver = mSource,
): {
  readonly text: string;
  readonly reason: string | null;
  readonly tone: "muted" | "error";
} {
  if (!environment.entry.enabled && environment.connection.phase !== "unsupported")
    return {
      text: resolve(msg({ context: "environment switched off" })`Off`),
      reason: null,
      tone: "muted",
    };
  const { connection } = environment;
  const reason = connectionErrorText(connection, resolve);
  switch (connection.phase) {
    case "connected":
      return { text: resolve(msg("Connected")), reason: null, tone: "muted" };
    case "connecting":
      return { text: resolve(msg("Connecting")), reason: null, tone: "muted" };
    case "reconnecting":
      return connection.awaitingApproval
        ? { text: resolve(msg("Waiting for approval")), reason, tone: "muted" }
        : { text: resolve(msg("Reconnecting")), reason, tone: "error" };
    case "unsupported":
      return { text: resolve(msg("Client not supported")), reason, tone: "muted" };
    case "error":
      return { text: resolve(msg("Connection failed")), reason, tone: "error" };
    case "offline":
      return { text: resolve(msg("Offline")), reason: null, tone: "muted" };
    case "available":
      return { text: resolve(msg("Not connected")), reason: null, tone: "muted" };
  }
}

/** Opens a part of the row it stands in. */
function RowDisclosure({
  open,
  controls,
  onToggle,
  children,
}: {
  readonly open: boolean;
  readonly controls: string;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="mh-set-machine-more"
    >
      {children}
      <ChevronRightIcon aria-hidden />
    </button>
  );
}

/** The machine this app runs on, or the WSL server beside it: always here, so only named. */
export function LocalMachineRow({
  environment,
  primary,
}: {
  readonly environment: EnvironmentPresentation;
  readonly primary: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const versionName = useVersionName();
  const serverVersion = environment.serverConfig?.environment.serverVersion;
  const version =
    serverVersion === undefined
      ? undefined
      : versionName(serverVersion, isCodeQomposerServer(environment.serverConfig?.environment));
  const reached = primary
    ? environment.displayUrl
    : environmentTransportLabel(environment, null, messages);
  const status = savedBackendStatus(environment, messages);
  return (
    <EnvironmentRow
      kind={resolveEnvironmentMachineKind(environment.serverConfig)}
      label={environment.label}
      subtitle={
        version === undefined
          ? reached
          : reached === null
            ? gt`Version ${{ version }}`
            : primary
              ? gt`Version ${{ version }} at ${{ address: reached }}`
              : gt`${{ reached }}, version ${{ version }}`
      }
      below={
        <>
          {status.reason === null ? null : (
            <p className="mh-set-item-note" data-tone={status.tone === "error" ? "bad" : undefined}>
              {status.reason}
            </p>
          )}
          <div className="mh-set-machine-links">
            <Link
              to="/settings/access"
              replace
              // Named for this machine too, or the machine another page was set to would open.
              search={{ machine: environment.environmentId }}
              className="mh-set-machine-more"
            >
              <T>Sharing and access</T>
            </Link>
          </div>
        </>
      }
    >
      <span className="mh-set-machine-word" data-tone={status.tone === "error" ? "bad" : undefined}>
        {status.text}
      </span>
      <MachineMenu environment={environment} primary={primary} />
    </EnvironmentRow>
  );
}

/** Pins, renames and picks the icon of a machine that cannot be removed from here. */
export function MachineMenu({
  environment,
  primary,
}: {
  readonly environment: EnvironmentPresentation;
  readonly primary: boolean;
}) {
  const gt = useGT();
  const setPinned = useSetEnvironmentPinned();
  const [renameOpen, setRenameOpen] = useState(false);
  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={
                primary
                  ? gt`More actions for this machine`
                  : gt`More actions for ${{ label: environment.label }}`
              }
            />
          }
        >
          <EllipsisIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          <PinMenuItem environment={environment} onSetPinned={setPinned} />
          <EnvironmentIconMenu
            environmentId={environment.environmentId}
            serverConfig={environment.serverConfig}
          />
          <MenuItem onClick={() => setRenameOpen(true)}>
            <PencilIcon />
            <T>Rename…</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
      <RenameEnvironmentDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        target={renameTarget(environment)}
      />
    </>
  );
}

function PinMenuItem({
  environment,
  onSetPinned,
}: Pick<SavedBackendListRowProps, "environment" | "onSetPinned">) {
  const gt = useGT();
  return (
    <MenuItem onClick={() => onSetPinned(environment.environmentId, !environment.pinned)}>
      {environment.pinned ? <PinOffIcon /> : <PinIcon />}
      {environment.pinned
        ? gt({ context: "verb, unpin an environment" })`Unpin`
        : gt({ context: "verb, pin an environment" })`Pin`}
    </MenuItem>
  );
}

// Rows may show an address after a repeated name, so the name comes from the server.
function renameTarget(environment: EnvironmentPresentation) {
  const serverConfig =
    environment.connection.phase === "connected" ? environment.serverConfig : null;
  return {
    environmentId: environment.environmentId,
    label: serverConfig?.environment.label ?? environment.label,
    serverConfig,
  };
}

function useCopyMcpUrl() {
  const messages = useMessages();
  const gt = useGT();
  return useCopyToClipboard<{ url: string }>({
    target: {
      target: "MCP URL",
      unavailableMessage: msg("Clipboard API is unavailable while copying MCP URL."),
      failureMessage: msg("Failed to copy MCP URL to the clipboard."),
    },
    onCopy: ({ url }) => {
      toastManager.add({
        type: "success",
        title: gt`MCP URL copied`,
        description: gt`Add it to an agent, e.g. claude mcp add --transport http t3 ${{ url }}`,
      });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy MCP URL`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });
}

export function SavedBackendListRow({
  environment,
  removingEnvironmentId,
  onSetEnabled,
  onSetPinned,
  onRemove,
  onAddRoute,
}: SavedBackendListRowProps) {
  const messages = useMessages();
  const gt = useGT();
  const versionName = useVersionName();
  const [routesOpen, setRoutesOpen] = useState(false);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [diagnosisOpen, setDiagnosisOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const environmentId = environment.environmentId;
  const unsupported = environment.connection.phase === "unsupported";
  const blocked = unsupported && !hasSavedBearerRoute(environment.entry);
  const enabled = environment.entry.enabled && !unsupported;
  const isConnected = environment.connection.phase === "connected";
  const isRemoving = removingEnvironmentId === environmentId;
  const errorTraceId = environment.connection.traceId;
  const { copyToClipboard: copyTraceIdToClipboard } = useCopyToClipboard<{ traceId: string }>({
    target: {
      target: "trace ID",
      unavailableMessage: msg("Clipboard API is unavailable while copying trace ID."),
      failureMessage: msg("Failed to copy trace ID to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy trace ID`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });
  const copyTraceId = (traceId: string) => {
    copyTraceIdToClipboard(traceId, { traceId });
  };
  const { copyToClipboard: copyMcpUrl } = useCopyMcpUrl();
  const versionMismatch = resolveServerConfigVersionMismatch(environment.serverConfig, messages);
  const serverUpdateState = useAtomValue(serverEnvironment.updateStateAtom(environmentId));
  const resumingServerUpdate =
    serverUpdateState.status === "running" && serverUpdateState.stage === "resuming";
  const status = savedBackendStatus(environment, messages);
  // Discovery empties its map on every refresh, so hold the last descriptor
  // seen or the glyph would blink back to the generic one each time.
  const relayDiscovery = useRelayEnvironmentDiscovery();
  const discoveredDescriptor = Option.getOrNull(
    relayDiscovery.environments.get(environmentId)?.status ?? Option.none(),
  )?.descriptor;
  const [lastDescriptor, setLastDescriptor] = useState(discoveredDescriptor);
  if (discoveredDescriptor !== undefined && discoveredDescriptor !== lastDescriptor) {
    setLastDescriptor(discoveredDescriptor);
  }
  const discoveredRelayHttpBaseUrl =
    relayDiscovery.environments.get(environmentId)?.environment.endpoint.httpBaseUrl;
  const [lastRelayHttpBaseUrl, setLastRelayHttpBaseUrl] = useState(discoveredRelayHttpBaseUrl);
  if (
    discoveredRelayHttpBaseUrl !== undefined &&
    discoveredRelayHttpBaseUrl !== lastRelayHttpBaseUrl
  ) {
    setLastRelayHttpBaseUrl(discoveredRelayHttpBaseUrl);
  }
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const {
    diagnosis: currentDiagnosis,
    state: connectionState,
    relayOnly,
  } = useConnectionDiagnosis(environment);
  const diagnosis = resumingServerUpdate ? null : currentDiagnosis;
  const prepared = usePreparedConnection(environmentId);
  const connectedTarget = isConnected && prepared._tag === "Some" ? prepared.value.target : null;
  const mcpUrl = environmentMcpUrl({
    entry: environment.entry,
    relayHttpBaseUrl: discoveredRelayHttpBaseUrl ?? lastRelayHttpBaseUrl,
    connectedTarget,
  });
  const machineKind = resolveEnvironmentMachineKind(
    environment.serverConfig ??
      (lastDescriptor === undefined ? null : { environment: lastDescriptor }),
  );
  const routeCount = connectionRoutes(environment.entry).length;
  const reached = environmentTransportLabel(environment, connectedTarget, messages);
  const routesId = `remote-routes-${environmentId}`;
  const permissionsId = `remote-permissions-${environmentId}`;

  const showUpdateAction =
    enabled &&
    isConnected &&
    versionMismatch !== null &&
    (serverUpdateState.status === "idle" || serverUpdateState.status === "failed");

  return (
    <EnvironmentRow
      kind={machineKind}
      label={environment.label}
      dimmed={!enabled}
      subtitle={reached}
      below={
        <>
          {versionMismatch ? (
            <p className="mh-set-item-note">
              {gt`Version ${{ serverVersion: versionName(versionMismatch.serverVersion, isCodeQomposerServer(environment.serverConfig?.environment)) }}, update to ${{ clientVersion: versionName(versionMismatch.clientVersion, isCodeQomposerBuild) }} available`}
            </p>
          ) : null}
          {/* A diagnosis names the failure in full. */}
          {status.reason !== null && !diagnosis && !resumingServerUpdate ? (
            <p
              className="mh-set-item-note"
              data-tone={enabled && status.tone === "error" ? "bad" : undefined}
            >
              {status.reason}
            </p>
          ) : null}
          {diagnosis ? (
            <ConnectionDiagnosisSummary
              diagnosis={diagnosis}
              retryAt={connectionState.phase === "backoff" ? connectionState.retryAt : null}
              attempt={connectionState.attempt}
              expanded={diagnosisOpen}
              onToggle={() => setDiagnosisOpen((open) => !open)}
            />
          ) : null}
          {serverUpdateState.status !== "idle" ? (
            <ServerUpdateProgress state={serverUpdateState} />
          ) : null}
          <div className="mh-set-machine-links">
            <RowDisclosure
              open={routesOpen}
              controls={routesId}
              onToggle={() => setRoutesOpen((open) => !open)}
            >
              {routeCount === 1
                ? gt`Routes`
                : gt`${plural(
                    { count: routeCount },
                    {
                      one: part`${{ count: routeCount }} route`,
                      other: part`${{ count: routeCount }} routes`,
                    },
                  )}`}
            </RowDisclosure>
            <RowDisclosure
              open={permissionsOpen}
              controls={permissionsId}
              onToggle={() => setPermissionsOpen((open) => !open)}
            >
              <T>Permissions</T>
            </RowDisclosure>
          </div>
        </>
      }
      detail={
        (diagnosis && diagnosisOpen) || routesOpen || permissionsOpen ? (
          <>
            {diagnosis && diagnosisOpen ? (
              <ConnectionDiagnosisPanel
                hostLabel={environment.label}
                diagnosis={diagnosis}
                onRetry={() => void retryNow(environmentId)}
                onAddRoute={relayOnly ? () => onAddRoute(environment) : null}
              />
            ) : null}
            {routesOpen && (
              <div id={routesId}>
                <EnvironmentRoutesList
                  environment={environment}
                  onAddRoute={() => onAddRoute(environment)}
                />
              </div>
            )}
            {permissionsOpen && (
              <div id={permissionsId}>
                <SessionPermissions
                  environmentId={environmentId}
                  connected={isConnected}
                  routeContext
                />
              </div>
            )}
          </>
        ) : null
      }
    >
      <span
        className="mh-set-machine-word"
        data-tone={enabled && status.tone === "error" && !resumingServerUpdate ? "bad" : undefined}
      >
        {resumingServerUpdate ? gt`Restarting` : status.text}
      </span>
      {unsupported &&
      environment.entry.serverUpdateRequired === true &&
      serverUpdateState.status !== "running" ? (
        <OutdatedServerUpdateAction
          environmentId={environmentId}
          serverLabel={gt({
            context: "names a codeQomposer server inside sentences such as {serverLabel} updated",
          })`${{ label: environment.label }} server`}
          fromVersion={lastDescriptor?.serverVersion}
          targetVersion={APP_VERSION}
          switchedOn={environment.entry.enabled}
          label={serverUpdateState.status === "failed" ? gt`Retry update` : gt`Update`}
        />
      ) : null}
      {showUpdateAction ? (
        <ServerUpdateAction
          environmentId={environmentId}
          serverLabel={gt({
            context: "names a codeQomposer server inside sentences such as {serverLabel} updated",
          })`${{ label: environment.label }} server`}
          selfUpdate={resolveServerSelfUpdateCapability(environment.serverConfig)}
          installation={environment.serverConfig?.environment.capabilities.serverInstallation}
          desktopAppUpdate={supportsDesktopAppUpdate(environment.serverConfig)}
          targetVersion={versionMismatch.clientVersion}
          label={serverUpdateState.status === "failed" ? gt`Retry update` : gt`Update`}
          appearance="icon"
        />
      ) : null}
      <span className="group/pin inline-flex">
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              disabled={isRemoving}
              aria-pressed={environment.pinned}
              aria-label={
                environment.pinned
                  ? gt`Unpin ${{ label: environment.label }}`
                  : gt`Pin ${{ label: environment.label }}`
              }
              onClick={() => onSetPinned(environmentId, !environment.pinned)}
            />
          }
          label={
            environment.pinned
              ? gt({ context: "verb, unpin an environment" })`Unpin`
              : gt({ context: "verb, pin an environment" })`Pin`
          }
        >
          {environment.pinned ? (
            <>
              <PinIcon className="size-3.5 fill-current text-foreground group-hover/pin:hidden" />
              <PinOffIcon className="hidden size-3.5 group-hover/pin:block" />
            </>
          ) : (
            <PinIcon className="size-3.5 text-muted-foreground/55 group-hover/env-row:text-muted-foreground group-hover/pin:text-foreground" />
          )}
        </SharedTooltipTrigger>
      </span>
      <SharedTooltipTrigger
        render={
          <Switch
            size="sm"
            checked={enabled}
            disabled={isRemoving || blocked}
            aria-label={
              enabled
                ? gt`Switch off ${{ label: environment.label }}`
                : gt`Switch on ${{ label: environment.label }}`
            }
            onCheckedChange={(checked) => onSetEnabled(environmentId, checked)}
          />
        }
        label={blocked ? gt`Client not supported` : enabled ? gt`Switch off` : gt`Switch on`}
      />
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              disabled={isRemoving}
              aria-label={gt`More actions for ${{ label: environment.label }}`}
            />
          }
        >
          <EllipsisIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          <PinMenuItem environment={environment} onSetPinned={onSetPinned} />
          <EnvironmentIconMenu
            environmentId={environmentId}
            serverConfig={environment.serverConfig}
          />
          <MenuItem onClick={() => setRenameOpen(true)}>
            <PencilIcon />
            <T>Rename…</T>
          </MenuItem>
          <MenuItem onClick={() => setRoutesOpen((open) => !open)}>
            <RouteIcon />
            {routesOpen ? gt`Hide routes` : gt`Routes`}
          </MenuItem>
          {mcpUrl ? (
            <MenuItem onClick={() => copyMcpUrl(mcpUrl, { url: mcpUrl })}>
              <T>Copy MCP URL</T>
            </MenuItem>
          ) : null}
          {errorTraceId ? (
            <MenuItem onClick={() => copyTraceId(errorTraceId)}>
              <T>Copy trace ID</T>
            </MenuItem>
          ) : null}
          <MenuSeparator />
          <MenuItem variant="destructive" onClick={() => onRemove(environment)}>
            {isRemoving ? gt`Removing…` : gt`Remove from this device…`}
          </MenuItem>
        </MenuPopup>
      </Menu>
      <RenameEnvironmentDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        target={renameTarget(environment)}
      />
    </EnvironmentRow>
  );
}

/** Copying the host's own MCP address, for hosted agents or agents on this machine. */
export function LocalEnvironmentMcpUrlRow({ entry }: { readonly entry: ConnectionCatalogEntry }) {
  const cloudLink = usePrimaryCloudLinkState();
  const setting = useSearchableSetting();
  const gt = useGT();
  const { copyToClipboard: copyMcpUrl } = useCopyMcpUrl();
  const tunnelMcpUrl = t3ConnectMcpUrl({
    thisMachine: true,
    tunnelHostname: cloudLink.data?.tunnelHostname,
    relayEndpoint: undefined,
  });
  const mcpUrl = tunnelMcpUrl ?? localEnvironmentMcpUrl({ entry });
  if (mcpUrl === null) return null;
  const tunnelAvailable = tunnelMcpUrl !== null;
  const tunnelReachability = tunnelAvailable ? cloudLink.data?.reachability : undefined;
  const loopback = isLoopbackHostname(new URL(mcpUrl).hostname);
  return (
    <SettingsRow
      {...setting("mcp-url")}
      description={
        tunnelReachability?.status === "reachable"
          ? gt`Tunnel connected. Give this URL to a hosted agent, such as ChatGPT: ${{ url: mcpUrl }}`
          : tunnelReachability?.status === "unreachable"
            ? gt`T3 Connect is unreachable right now, so a hosted agent can use this URL after the tunnel recovers: ${{ url: mcpUrl }}`
            : tunnelAvailable
              ? gt`Give this URL to a hosted agent, such as ChatGPT: ${{ url: mcpUrl }}`
              : loopback
                ? gt`Give this URL to an agent running on this machine: ${{ url: mcpUrl }}`
                : gt`Give this URL to an agent that can reach this environment: ${{ url: mcpUrl }}`
      }
      control={
        <Button size="sm" variant="outline" onClick={() => copyMcpUrl(mcpUrl, { url: mcpUrl })}>
          <T>Copy</T>
        </Button>
      }
    />
  );
}

function CloudLinkSwitch({
  checked,
  disabled,
  disabledReason,
  onCheckedChange,
  ariaLabel,
}: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
  readonly onCheckedChange?: (enabled: boolean) => void;
  readonly ariaLabel?: string;
}) {
  const gt = useGT();
  const control = (
    <Switch
      aria-label={ariaLabel ?? gt`Enable T3 Connect`}
      checked={checked}
      disabled={disabled}
      {...(onCheckedChange ? { onCheckedChange } : {})}
    />
  );
  return disabledReason ? (
    <SharedTooltipTrigger
      render={<span className="inline-flex">{control}</span>}
      label={disabledReason}
    />
  ) : (
    control
  );
}

/** Tunnel meter, plus the upgrade prompt after the relay refuses a tunnel at the cap. */
function T3ConnectTunnelUsage({ tunnelLimit }: { readonly tunnelLimit: number | null }) {
  const usage = useManagedTunnelUsage();
  const accountPage = useT3ConnectAccountPage();
  const openAccountPage = accountPage.open;
  // Usage when the relay refused. The relay also counts tunnels still being set up, so only
  // a freed tunnel or a higher cap clears the alert, not a meter that merely shows room.
  const [usedAtRefusal, setUsedAtRefusal] = useState<number | null>(null);
  if (tunnelLimit === null) {
    if (usedAtRefusal !== null) setUsedAtRefusal(null);
  } else if (usedAtRefusal === null && usage.used !== null) {
    setUsedAtRefusal(usage.used);
  }
  const showLimitAlert =
    tunnelLimit !== null &&
    !(usedAtRefusal !== null && usage.used !== null && usage.used < usedAtRefusal) &&
    !(usage.limit !== null && usage.limit > tunnelLimit);
  const meter =
    usage.used !== null && usage.limit !== null ? (
      <TunnelUsageMeter
        used={usage.used}
        limit={usage.limit}
        action={
          // At the cap the alert below carries the same actions.
          !openAccountPage || showLimitAlert ? null : usage.upgrade ? (
            <InlineButton onClick={() => openAccountPage("t3-chat")}>
              <T>Get more tunnels</T>
            </InlineButton>
          ) : usage.used >= usage.limit ? (
            <InlineButton onClick={() => openAccountPage("t3-connect")}>
              <T>Manage tunnels</T>
            </InlineButton>
          ) : null
        }
      />
    ) : usage.loading ? (
      <TunnelUsageMeterSkeleton />
    ) : null;
  return (
    <>
      {meter || showLimitAlert ? (
        <div className="grid gap-3 pt-1 pb-3">
          {meter}
          {showLimitAlert ? (
            <TunnelLimitAlert
              upgrade={usage.upgrade}
              onLinkT3Chat={openAccountPage ? () => openAccountPage("t3-chat") : null}
              onManageTunnels={openAccountPage ? () => openAccountPage("t3-connect") : null}
            />
          ) : null}
        </div>
      ) : null}
      {/* Kept outside the conditional so an open account page does not remount. */}
      {accountPage.portals}
    </>
  );
}

function ConfiguredCloudLinkRow({
  environmentId,
  canManageRelay,
  connectDeviceApproval,
}: {
  readonly environmentId: EnvironmentId;
  readonly canManageRelay: boolean;
  readonly connectDeviceApproval: ConnectDeviceApprovalControl | null;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);
  const {
    isSignedIn,
    linkState: cloudLinkState,
    linkRevoked,
    managedTunnelActive,
    managedTunnelOutOfSync,
    publishAgentActivity,
    holdWebhooksWhileOffline,
    operationError,
    tunnelLimit,
    needsRelayConfiguration,
    reconcileCloudState,
  } = useCloudLinkController(environmentId);
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  // The server unlinks and refuses relay changes under such a policy; unlinking stays possible.
  const messages = useMessages();
  const connectDenial = managedCapabilityDenial(
    useManagedPolicy(environmentId),
    "connect",
    messages,
  );
  const turnOn = useT3ConnectTurnOn(environmentId);
  // Turning on needs relay configuration permission; turning off works from anywhere.
  const showSwitch = turnOn.kind !== "on-host" || managedTunnelActive;
  const [isUpdating, setIsUpdating] = useState(false);
  const [isUpdatingPreference, setIsUpdatingPreference] = useState(false);

  const disabledReason = canManageRelay
    ? null
    : gt`Your session does not have permission to manage T3 Connect access.`;
  const isBusy = isUpdating || isUpdatingPreference;
  const switchDisabled =
    !canManageRelay ||
    !isSignedIn ||
    cloudLinkState.data === null ||
    cloudLinkState.isPending ||
    isBusy;
  const configureReason = gt`This connection needs the relay configuration permission to configure T3 Connect.`;
  const tunnelNeedsConfigure = needsRelayConfiguration({
    managedTunnel: !managedTunnelActive,
    publish: publishAgentActivity,
  });
  const publishNeedsConfigure = needsRelayConfiguration({
    managedTunnel: managedTunnelActive,
    publish: !publishAgentActivity,
  });
  // `isSignedIn` is undefined until Clerk loads. Signed out, one row shows a
  // sign-in button instead of its switch; the onboarding dialog that opens after
  // a fresh sign-in offers both linking and publishing.
  const signedOut = isSignedIn === false;
  const signInButton = (
    <Button size="sm" variant="outline" onClick={openAuthPrompt}>
      <T>Sign in</T>
    </Button>
  );
  const refreshLinkState = useEffectEvent(cloudLinkState.refresh);
  // The onboarding dialog keeps this atom mounted from app start, so its revalidate-on-mount never
  // fires for this row. Refresh on open, but leave a read that is still running to answer.
  const refreshOnOpen = useEffectEvent(() => {
    if (!cloudLinkState.isPending) cloudLinkState.refresh();
  });
  // The server rechecks reachability when the tunnel's 30 s readiness poll changes.
  // Poll while mounted, so a failed read does not stop later ones.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the cloud link state on open and every 30 s while mounted
  useEffect(() => {
    refreshOnOpen();
    const interval = window.setInterval(() => refreshLinkState(), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  const reachability = managedTunnelActive ? cloudLinkState.data?.reachability : undefined;
  const reachabilityStatus =
    reachability?.status === "reachable" ? (
      formatConnectReachable(reachability)
    ) : reachability?.status === "unreachable" ? (
      <span className="mh-set-machine-word" data-tone="bad">
        {[reachability.reason, reachability.hint, gt`Fix: ${{ fix: reachability.fix }}`]
          .filter(Boolean)
          .join(" ")}{" "}
        <a
          href={connectReachabilityHelpUrl(reachability.cause)}
          target="_blank"
          rel="noreferrer"
          className="mh-set-machine-link"
        >
          <T>More info</T>
        </a>
      </span>
    ) : null;

  const updateManagedTunnel = async (enabled: boolean) => {
    if (!readEnvironmentScope(environmentId, AuthRelayWriteScope)) return;
    setIsUpdating(true);
    const ok = await reconcileCloudState({ managedTunnel: enabled, publish: publishAgentActivity });
    if (ok) {
      toastManager.add({
        type: "success",
        title: enabled
          ? gt`T3 Connect linked`
          : publishAgentActivity
            ? gt`T3 Connect tunnel disabled`
            : gt`T3 Connect unlinked`,
        description: enabled
          ? gt`This environment is available through T3 Connect.`
          : publishAgentActivity
            ? gt`The managed tunnel was removed. Agent activity publishing stays on.`
            : gt`This environment is no longer available through T3 Connect.`,
      });
    }
    setIsUpdating(false);
  };

  const updatePublishAgentActivity = async (enabled: boolean) => {
    if (!readEnvironmentScope(environmentId, AuthRelayWriteScope)) return;
    setIsUpdatingPreference(true);
    const ok = await reconcileCloudState({ managedTunnel: managedTunnelActive, publish: enabled });
    if (ok) {
      toastManager.add({
        type: "success",
        title: enabled ? gt`Agent activity enabled` : gt`Agent activity disabled`,
        description: enabled
          ? gt`This environment publishes agent activity to your mobile clients.`
          : gt`This environment will stop publishing agent activity.`,
      });
    }
    setIsUpdatingPreference(false);
  };

  const updateHoldWebhooks = async (enabled: boolean) => {
    setIsUpdatingPreference(true);
    const ok = await reconcileCloudState({
      managedTunnel: managedTunnelActive,
      publish: publishAgentActivity,
      holdWebhooksWhileOffline: enabled,
    });
    if (ok) {
      toastManager.add({
        type: "success",
        title: enabled ? gt`Webhooks held while offline` : gt`Webhooks no longer held`,
        description: enabled
          ? gt`T3 Connect keeps webhook requests for up to 24 hours while this environment is offline.`
          : gt`Requests to an offline environment now fail. Anything already held is still delivered.`,
      });
    }
    setIsUpdatingPreference(false);
  };

  return (
    <>
      {showSwitch ? (
        <SettingsRow
          title={setting("t3-connect").title}
          description={
            connectDenial !== undefined && !managedTunnelActive
              ? connectDenial
              : signedOut
                ? gt`Sign in to make this environment available to your other devices through T3 Connect.`
                : linkRevoked
                  ? gt`This environment was removed from T3 Connect. Turn it on to link it again.`
                  : managedTunnelActive
                    ? reachability?.status === "unreachable"
                      ? gt`T3 Connect is on, but other devices cannot reach this environment.`
                      : reachability?.status === "reachable"
                        ? gt`This environment is available to your other devices through T3 Connect.`
                        : gt`T3 Connect is on. Reachability has not been checked yet.`
                    : managedTunnelOutOfSync
                      ? gt`T3 Connect is out of sync. This environment is linked only to publish agent activity, so other devices cannot connect. Turn T3 Connect on to repair it.`
                      : gt`Make this environment available to your other devices through T3 Connect.`
          }
          status={
            (operationError ?? cloudLinkState.error) !== null ? (
              <span role="alert" className="mh-set-machine-word" data-tone="bad">
                {operationError ?? cloudLinkState.error}
              </span>
            ) : (
              reachabilityStatus
            )
          }
          managed={managedTunnelActive ? undefined : connectDenial}
          control={
            signedOut ? (
              signInButton
            ) : (
              <CloudLinkSwitch
                checked={managedTunnelActive}
                disabled={switchDisabled || tunnelNeedsConfigure}
                disabledReason={disabledReason ?? (tunnelNeedsConfigure ? configureReason : null)}
                onCheckedChange={(enabled) => void updateManagedTunnel(enabled)}
              />
            )
          }
        >
          {signedOut || connectDenial !== undefined ? null : (
            <T3ConnectTunnelUsage tunnelLimit={tunnelLimit} />
          )}
        </SettingsRow>
      ) : linkRevoked ? (
        <SettingsRow
          title={setting("t3-connect").title}
          description={gt`This environment was removed from T3 Connect. Run \`t3 connect link\` on the host to link it again.`}
        />
      ) : (
        <SettingsRow
          title={setting("t3-connect").title}
          description={gt`Run \`t3 connect link\` on the host, then restart codeQomposer there.`}
        />
      )}
      {signedOut && showSwitch ? null : (
        <SettingsRow
          title={setting("publish-agent-activity").title}
          description={
            signedOut
              ? gt`Sign in to send activity to mobile notifications and Live Activities.`
              : gt`Send activity to mobile notifications and Live Activities without T3 Connect.`
          }
          managed={connectDenial}
          control={
            signedOut ? (
              signInButton
            ) : (
              <CloudLinkSwitch
                ariaLabel={gt`Publish agent activity to mobile clients`}
                checked={publishAgentActivity}
                disabled={switchDisabled || publishNeedsConfigure}
                disabledReason={disabledReason ?? (publishNeedsConfigure ? configureReason : null)}
                onCheckedChange={(enabled) => void updatePublishAgentActivity(enabled)}
              />
            )
          }
        />
      )}
      {managedTunnelActive && !signedOut ? (
        <SettingsRow
          title={setting("hold-webhooks-while-offline").title}
          description={gt`Keep webhook requests for up to 24 hours while this environment is offline, then deliver them. Off: T3 Connect only forwards requests and stores nothing.`}
          managed={connectDenial}
          control={
            <CloudLinkSwitch
              ariaLabel={gt`Hold webhook requests while this environment is offline`}
              checked={holdWebhooksWhileOffline}
              disabled={switchDisabled}
              disabledReason={disabledReason}
              onCheckedChange={(enabled) => void updateHoldWebhooks(enabled)}
            />
          }
        />
      ) : null}
      {managedTunnelActive && connectDeviceApproval ? (
        <SettingsRow
          title={setting("connect-device-approval").title}
          description={gt`Devices that sign in to your T3 Connect account wait until someone already connected here approves them.`}
          managed={connectDenial}
          control={
            <CloudLinkSwitch
              ariaLabel={gt`Require approval for new T3 Connect devices`}
              checked={connectDeviceApproval.required}
              disabled={!connectDeviceApproval.canManage}
              disabledReason={
                connectDeviceApproval.canManage
                  ? null
                  : gt`Your session does not have permission to manage access.`
              }
              onCheckedChange={(enabled) =>
                updateEnvironmentSettings({ requireConnectDeviceApproval: enabled })
              }
            />
          }
        />
      ) : null}
    </>
  );
}

/** Older servers have no device approval, so callers pass null and the row stays hidden. */
export interface ConnectDeviceApprovalControl {
  readonly required: boolean;
  readonly canManage: boolean;
}

export function CloudLinkRow({
  environmentId,
  canReadRelay,
  canManageRelay,
  connectDeviceApproval,
}: {
  readonly environmentId: EnvironmentId;
  readonly canReadRelay: boolean;
  readonly canManageRelay: boolean;
  readonly connectDeviceApproval: ConnectDeviceApprovalControl | null;
}) {
  const gt = useGT();
  const serverLink = useRetainedCloudLink(environmentId);
  // A server built without hosted services cannot use a link, whichever client asks.
  if (!hasCloudPublicConfig() || serverLink.data?.connectAvailable === false) {
    return canReadRelay ? (
      <RetainedCloudLinkRow environmentId={environmentId} canManageRelay={canManageRelay} />
    ) : null;
  }
  if (!canReadRelay) {
    return (
      <SettingsRow
        title={gt`T3 Connect`}
        description={gt`To edit these settings, pair this connection with both View relay and Manage relay permissions.`}
      />
    );
  }
  return (
    <ConfiguredCloudLinkRow
      environmentId={environmentId}
      canManageRelay={canManageRelay}
      connectDeviceApproval={connectDeviceApproval}
    />
  );
}

/**
 * A hosted link this client cannot manage. What it says comes from the selected server: a server
 * with hosted services keeps using its link, one without them has it paused, and an older server
 * that does not say is described without guessing. Unlinking only clears what the server saved.
 */
function RetainedCloudLinkRow({
  environmentId,
  canManageRelay,
}: {
  readonly environmentId: EnvironmentId;
  readonly canManageRelay: boolean;
}) {
  const gt = useGT();
  const link = useRetainedCloudLink(environmentId);
  const unlink = useAtomCommand(unlinkEnvironment, { reportFailure: false });
  const [unlinking, setUnlinking] = useState(false);
  if (link.failed) {
    return (
      <SettingsRow
        title={gt`Saved hosted link`}
        description={gt`Could not check whether an earlier build linked this environment.`}
        control={
          <Button size="xs" variant="outline" onClick={link.refresh}>
            <T>Check again</T>
          </Button>
        }
      />
    );
  }
  if (!link.data?.linked) return null;
  const serverOffersConnect = link.data.connectAvailable;
  const remove = async () => {
    const question = gt`Unlink this environment?`;
    const detail =
      serverOffersConnect === true
        ? gt`The server stops using its hosted relay: no remote access, relay webhooks or activity publishing through it. Its saved link and credentials are removed. Local pairing, saved environments and integrations stay as they are.`
        : gt`This removes the saved hosted link and its credentials from this environment. Local pairing, saved environments and integrations stay as they are.`;
    const confirmed =
      (await requestConfirmDialog(`${question}\n${detail}`, { variant: "destructive" })) ??
      window.confirm(`${question} ${detail}`);
    if (!confirmed) return;
    setUnlinking(true);
    // No hosted session exists in this build, so only the environment's saved link is removed.
    const result = await unlink({ target: { environmentId }, clerkToken: null });
    setUnlinking(false);
    link.refresh();
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not unlink this environment`,
            description: String(squashAtomCommandFailure(result)),
          }),
        );
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Unlinked`,
      description: gt`The saved hosted link and its credentials were removed.`,
    });
  };
  return (
    <SettingsRow
      title={gt`Saved hosted link`}
      description={
        link.data.linkRevoked
          ? gt`This environment was linked to a hosted relay, and the relay has since revoked it. Unlink to remove the saved credentials.`
          : serverOffersConnect === true
            ? gt`This server is linked to a hosted relay and keeps using it. This app has no hosted services, so it cannot change the link here, only remove it.`
            : serverOffersConnect === false
              ? gt`An earlier build linked this server to a hosted relay. The server's current build has no hosted services, so the link is paused: no remote access, relay webhooks or activity publishing. Its saved credentials stay until you unlink.`
              : gt`This server has a saved hosted link. It does not say whether its build can use it, so this app cannot tell if the link is active. Its saved credentials stay until you unlink.`
      }
      status={
        link.data.linkRevoked
          ? gt`Revoked`
          : serverOffersConnect === true
            ? gt`Linked on this server`
            : serverOffersConnect === false
              ? gt`Paused on this server`
              : gt`Saved on this server`
      }
      control={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="xs"
                variant="outline"
                disabled={!canManageRelay || unlinking}
                onClick={() => void remove()}
              />
            }
          >
            {unlinking ? gt`Unlinking…` : gt`Unlink`}
          </TooltipTrigger>
          {canManageRelay ? null : (
            <TooltipPopup side="top">
              {gt`Unlinking needs a connection paired with the Manage relay permission.`}
            </TooltipPopup>
          )}
        </Tooltip>
      }
    />
  );
}

function EmptyRemoteEnvironments({ cloudEnabled = true }: { readonly cloudEnabled?: boolean }) {
  return (
    <div className="mh-set-empty">
      <h3>
        <T>No other machines yet</T>
      </h3>
      <p>
        <T>
          Add another computer, a server or a cloud machine that runs codeQomposer. Its projects and
          conversations then appear here beside this machine's, and its agents keep working when
          this one is off.
        </T>
      </p>
      <p>
        {cloudEnabled ? (
          <T>
            On that machine, create a link under Sharing and access or run <code>t3 pair</code>,
            then add it here. A machine on your T3 Connect account appears here by itself.
          </T>
        ) : (
          <T>
            On that machine, create a link under Sharing and access or run <code>t3 pair</code>,
            then add it here.
          </T>
        )}
      </p>
    </div>
  );
}

export function CloudRemoteEnvironmentRows({
  primaryEnvironmentId,
  savedEnvironments,
  only,
}: {
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly savedEnvironments: ReadonlyArray<EnvironmentPresentation>;
  readonly only?: EnvironmentId;
}) {
  if (only !== undefined) {
    return (
      <CloudEnvironmentConnectRows
        only={only}
        primaryEnvironmentId={primaryEnvironmentId}
        savedEnvironments={savedEnvironments}
      />
    );
  }
  return hasCloudPublicConfig() ? (
    <CloudEnvironmentConnectRows
      primaryEnvironmentId={primaryEnvironmentId}
      savedEnvironments={savedEnvironments}
      empty={<EmptyRemoteEnvironments />}
    />
  ) : savedEnvironments.every(({ entry }) => isDesktopLocalConnectionTarget(entry.target)) ? (
    <EmptyRemoteEnvironments cloudEnabled={false} />
  ) : null;
}
