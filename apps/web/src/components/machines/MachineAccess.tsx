/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in MachineAccess.css. */
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { connectionErrorText } from "@t3tools/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthConnectDevice,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import {
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleSlashIcon,
  EyeIcon,
  InfoIcon,
  Link2Icon,
  LogOutIcon,
  MonitorIcon,
  MonitorSmartphoneIcon,
  RotateCwIcon,
  ScissorsIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
  Unlink2Icon,
} from "lucide-react";
import { type ComponentProps, useState } from "react";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";

import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import type { ServerClientSessionRecord, ServerPairingLinkRecord } from "~/environments/primary";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { authEnvironment } from "~/state/auth";
import { readEnvironment, type EnvironmentPresentation } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useConnectionDiagnosis } from "../settings/ConnectionDiagnosisDetails";
import { formatAccessTimestamp } from "../settings/ConnectionsSettings.logic";
import { Checkbox } from "../ui/checkbox";
import { Button } from "../ui/button";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { MachineArt } from "./MachineArt";
import {
  type AccessTargetSelection,
  CLOUD_CONNECT_SESSION_SUBJECT,
  type PendingAccessAction,
  accessGuardFailureMessage,
  clientDeviceArtKind,
  describeSafeConnectEntry,
  isDestructiveAccessAction,
  partitionAccessSnapshot,
  resolveAccessViewState,
  resolvePairingLinkDisplayName,
  resolveSessionDisplayName,
  resolveSessionMetaParts,
  resolveStageNodes,
  safeConnectEntryName,
  sessionDeviceType,
  validatePendingAccessActionExecution,
} from "./MachineAccess.logic";
import { resolveMachinePlatform, resolveMachineKind } from "./machines.logic";
import { PairingClientsList } from "../settings/AuthorizedClientsSettings";
import { SettingsSearchTarget } from "../settings/settingsLayout";
import "./MachineAccess.css";

function EyeTick() {
  return (
    <svg className="ma-eye-tick" viewBox="0 0 10 10" aria-hidden="true">
      <path
        d="M1 1h3M1 1v3M9 9H6M9 9V6"
        stroke="currentColor"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="5" cy="5" r="1.2" fill="currentColor" />
    </svg>
  );
}

function DeviceGlyph({
  deviceType,
  size = 15,
}: {
  readonly deviceType: ServerClientSessionRecord["client"]["deviceType"];
  readonly size?: number;
}) {
  switch (deviceType) {
    case "desktop":
      return <MonitorIcon size={size} aria-hidden="true" />;
    case "mobile":
      return <SmartphoneIcon size={size} aria-hidden="true" />;
    case "tablet":
      return <TabletIcon size={size} aria-hidden="true" />;
    case "bot":
      return <BotIcon size={size} aria-hidden="true" />;
    case "unknown":
      return <MonitorSmartphoneIcon size={size} aria-hidden="true" />;
  }
}

function ScopeChips({ scopes }: { readonly scopes: ReadonlyArray<AuthEnvironmentScope> }) {
  const m = useMessages();
  if (scopes.length === 0) return null;
  return (
    <ul className="ma-scope-list">
      {scopes.map((scope) => {
        const option = AUTH_SCOPE_OPTIONS.find((candidate) => candidate.scope === scope);
        return (
          <li key={scope} className="ma-scope-chip">
            {option ? m(option.title) : scope}
          </li>
        );
      })}
    </ul>
  );
}

type ClientListOptions = Pick<
  ComponentProps<typeof PairingClientsList>,
  | "createdPairingCredentials"
  | "sharedPairingLinkId"
  | "endpointUrl"
  | "endpoints"
  | "defaultEndpointKey"
  | "servedByEnvironment"
  | "foot"
  | "canCreate"
>;

export function MachineAccess({
  environment,
  ...options
}: ClientListOptions & { environment: EnvironmentPresentation }) {
  const m = useMessages();
  const gt = useGT();
  const isWsl = isDesktopLocalConnectionTarget(environment.entry.target);
  const machine = {
    id: environment.environmentId,
    label: environment.label,
    environment,
    kind: resolveMachineKind({ environment, isWsl, descriptor: null }),
    platform: resolveMachinePlatform(
      { environment, isWsl, descriptor: null, wslDistribution: null },
      m,
    ),
  };
  const environmentId = machine.id;
  const connected = machine.environment.connection.phase === "connected";
  const { diagnosis } = useConnectionDiagnosis(machine.environment);
  const sessionState = useEnvironmentSessionState(environmentId);
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const accessChangesAtom =
    connected && canReadAccess
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null;
  const authAccessChanges = useEnvironmentQuery(accessChangesAtom, m);
  const revokePairingLink = useAtomCommand(authEnvironment.revokePairingLink, {
    reportFailure: false,
  });
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });
  const approveConnectDevice = useAtomCommand(authEnvironment.approveConnectDevice, {
    reportFailure: false,
  });
  const revokeConnectDevice = useAtomCommand(authEnvironment.revokeConnectDevice, {
    reportFailure: false,
  });
  const updateAccessSettings = useUpdateEnvironmentSettings(environmentId);

  const [selected, setSelected] = useState<AccessTargetSelection | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAccessAction | null>(null);
  const [turnOnApproval, setTurnOnApproval] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const nowMinuteMs = Date.parse(`${useNowMinute()}:00Z`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const viewState = resolveAccessViewState({
    enabled: machine.environment.entry.enabled,
    connectionPhase: machine.environment.connection.phase,
    sessionPending: sessionState.isPending,
    sessionError: sessionState.hasError,
    authenticated: sessionState.data?.authenticated === true,
    canReadAccess,
    canWriteAccess,
    queryPending: authAccessChanges.isPending,
    queryError: authAccessChanges.error,
    hasSnapshot: authAccessChanges.data?.type === "snapshot",
  });

  const snapshot =
    authAccessChanges.data?.type === "snapshot" ? authAccessChanges.data.payload : null;
  const partitioned = partitionAccessSnapshot(snapshot, nowMinuteMs);

  const offersConnectApproval =
    canWriteAccess &&
    machine.environment.serverConfig?.settings.requireConnectDeviceApproval === false;

  const stage = resolveStageNodes({
    clientSessions: partitioned.clientSessions,
    unusedPairingLinks: partitioned.unusedPairingLinks,
    selected,
    pendingAction,
  });

  const formatLastSeen = (session: ServerClientSessionRecord): string => {
    if (session.current || session.connected) {
      return gt`Now`;
    }
    if (session.lastConnectedAt !== null) {
      return formatAccessTimestamp(session.lastConnectedAt, timestampFormat);
    }
    return gt`Not connected yet`;
  };

  const sessionDetail = (session: ServerClientSessionRecord): string => {
    const meta = resolveSessionMetaParts(session, m);
    const seen = formatLastSeen(session);
    return [...meta, seen].join(" · ");
  };

  const stageRevokeClient = (session: ServerClientSessionRecord) => {
    if (session.current || !canWriteAccess || !connected || busyKey !== null) return;
    setActionError(null);
    setTurnOnApproval(true);
    setSelected({ kind: "session", sessionId: session.sessionId });
    setPendingAction({
      kind: "revoke-client",
      environmentId,
      sessionId: session.sessionId,
      targetLabel: resolveSessionDisplayName(session, m),
      targetDetail: sessionDetail(session),
      isConnectDevice: session.subject === CLOUD_CONNECT_SESSION_SUBJECT,
    });
  };

  const stageDeleteLink = (link: ServerPairingLinkRecord, detail: string) => {
    if (!canWriteAccess || !connected || busyKey !== null) return;
    setActionError(null);
    setSelected({ kind: "link", linkId: link.id });
    setPendingAction({
      kind: "delete-link",
      environmentId,
      linkId: link.id,
      targetLabel: resolvePairingLinkDisplayName(link, m),
      targetDetail: detail,
    });
  };

  const stageRevokeConnectDevice = (device: AuthConnectDevice) => {
    if (!canWriteAccess || !connected || busyKey !== null) return;
    setActionError(null);
    setTurnOnApproval(true);
    setSelected({ kind: "connect-device", proofKeyThumbprint: device.proofKeyThumbprint });
    setPendingAction({
      kind: "revoke-connect-device",
      environmentId,
      proofKeyThumbprint: device.proofKeyThumbprint,
      verificationCode: device.verificationCode,
      targetLabel: safeConnectEntryName(device, m),
      targetDetail: describeSafeConnectEntry(device, m),
    });
  };

  const stageApproveConnectRequest = (request: ServerPairingLinkRecord) => {
    const info = request.connectDeviceRequest;
    if (!info || !canWriteAccess || !connected || busyKey !== null) return;
    setActionError(null);
    setSelected({ kind: "connect-request", linkId: request.id });
    setPendingAction({
      kind: "approve-connect-request",
      environmentId,
      linkId: request.id,
      verificationCode: info.verificationCode,
      targetLabel: safeConnectEntryName(info, m),
      targetDetail: describeSafeConnectEntry(info, m),
    });
  };

  const stageDenyConnectRequest = (request: ServerPairingLinkRecord) => {
    const info = request.connectDeviceRequest;
    if (!info || !canWriteAccess || !connected || busyKey !== null) return;
    setActionError(null);
    setSelected({ kind: "connect-request", linkId: request.id });
    setPendingAction({
      kind: "deny-connect-request",
      environmentId,
      linkId: request.id,
      targetLabel: safeConnectEntryName(info, m),
      targetDetail: describeSafeConnectEntry(info, m),
    });
  };

  const requireConnectApproval = () =>
    new Promise<boolean>((resolve) =>
      updateAccessSettings(
        { requireConnectDeviceApproval: true },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );

  const reportFailure = (title: string, fallback: string, error: unknown) => {
    const message =
      error instanceof Error
        ? (errorDisplayMessage(error, m) ?? thrownErrorMessage(error, m) ?? error.message)
        : fallback;
    setActionError(message);
    toastManager.add(stackedThreadToast({ type: "error", title, description: message }));
  };

  const readLiveAccessState = (nowMs: number) => {
    const liveEnv = readEnvironment(environmentId);
    const liveConnected = liveEnv?.connection.phase === "connected";
    const liveQuery = accessChangesAtom ? appAtomRegistry.get(accessChangesAtom) : null;
    const liveEvent = liveQuery?._tag === "Success" ? liveQuery.value : null;
    const liveSnapshot = liveEvent?.type === "snapshot" ? liveEvent.payload : null;
    const liveClientsKnown =
      liveConnected &&
      readEnvironmentScope(environmentId, AuthAccessReadScope) &&
      liveQuery !== null &&
      liveQuery._tag !== "Failure" &&
      liveSnapshot !== null;
    return {
      connected: liveConnected,
      canWriteNow: readEnvironmentScope(environmentId, AuthAccessWriteScope),
      clientsKnown: liveClientsKnown,
      partitioned: partitionAccessSnapshot(liveSnapshot, nowMs),
    };
  };

  const executePendingAction = async () => {
    if (busyKey !== null) return;
    const initialNowMs = Date.now();
    const initialLive = readLiveAccessState(initialNowMs);
    const validation = validatePendingAccessActionExecution({
      pending: pendingAction,
      currentEnvironmentId: environmentId,
      connected: initialLive.connected,
      canWriteNow: initialLive.canWriteNow,
      clientsKnown: initialLive.clientsKnown,
      nowMs: initialNowMs,
      clientSessions: initialLive.partitioned.clientSessions,
      unusedPairingLinks: initialLive.partitioned.unusedPairingLinks,
      connectDeviceRequests: initialLive.partitioned.connectDeviceRequests,
      connectDevices: initialLive.partitioned.connectDevices,
    });
    if (!validation.ok) {
      setActionError(accessGuardFailureMessage(validation.reason, m));
      if (validation.reason !== "offline") setPendingAction(null);
      return;
    }

    const { action } = validation;
    const needsApprovalSave =
      offersConnectApproval &&
      turnOnApproval &&
      ((action.kind === "revoke-client" && action.isConnectDevice) ||
        action.kind === "revoke-connect-device");

    setBusyKey(action.kind);
    setActionError(null);

    if (needsApprovalSave) {
      const saved = await requireConnectApproval();
      if (!saved) {
        setBusyKey(null);
        return;
      }
      // Re-read live host, permission, and snapshot state after awaiting the settings write.
      const recheckNowMs = Date.now();
      const recheckLive = readLiveAccessState(recheckNowMs);
      const recheck = validatePendingAccessActionExecution({
        pending: action,
        currentEnvironmentId: environmentId,
        connected: recheckLive.connected,
        canWriteNow: recheckLive.canWriteNow,
        clientsKnown: recheckLive.clientsKnown,
        nowMs: recheckNowMs,
        clientSessions: recheckLive.partitioned.clientSessions,
        unusedPairingLinks: recheckLive.partitioned.unusedPairingLinks,
        connectDeviceRequests: recheckLive.partitioned.connectDeviceRequests,
        connectDevices: recheckLive.partitioned.connectDevices,
      });
      if (!recheck.ok) {
        setActionError(accessGuardFailureMessage(recheck.reason, m));
        setPendingAction(null);
        setBusyKey(null);
        return;
      }
    }

    if (action.kind === "revoke-client") {
      const result = await revokeClient({
        environmentId: action.environmentId,
        input: { sessionId: action.sessionId },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        reportFailure(
          gt`Could not revoke the client`,
          gt`The client can still connect. Try again.`,
          squashAtomCommandFailure(result),
        );
      } else if (result._tag === "Success") {
        setPendingAction(null);
      }
    } else if (action.kind === "delete-link") {
      const result = await revokePairingLink({
        environmentId: action.environmentId,
        input: { id: action.linkId },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        reportFailure(
          gt`Could not delete the link`,
          gt`The link still works. Try again.`,
          squashAtomCommandFailure(result),
        );
      } else if (result._tag === "Success") {
        setPendingAction(null);
      }
    } else if (action.kind === "revoke-connect-device") {
      const result = await revokeConnectDevice({
        environmentId: action.environmentId,
        input: { proofKeyThumbprint: action.proofKeyThumbprint },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        reportFailure(
          gt`Could not revoke the device`,
          gt`Nothing was changed. Try again.`,
          squashAtomCommandFailure(result),
        );
      } else if (result._tag === "Success") {
        setPendingAction(null);
      }
    } else if (action.kind === "approve-connect-request") {
      const result = await approveConnectDevice({
        environmentId: action.environmentId,
        input: { pairingLinkId: action.linkId },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        reportFailure(
          gt`Could not approve the device`,
          gt`Nothing was changed. Try again.`,
          squashAtomCommandFailure(result),
        );
      } else if (result._tag === "Success") {
        setPendingAction(null);
      }
    } else {
      const result = await revokePairingLink({
        environmentId: action.environmentId,
        input: { id: action.linkId },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        reportFailure(
          gt`Could not deny the device`,
          gt`Nothing was changed. Try again.`,
          squashAtomCommandFailure(result),
        );
      } else if (result._tag === "Success") {
        setPendingAction(null);
      }
    }

    setBusyKey(null);
  };

  const selectedSession =
    selected?.kind === "session"
      ? (partitioned.clientSessions.find((session) => session.sessionId === selected.sessionId) ??
        null)
      : null;
  const selectedLink =
    selected?.kind === "link"
      ? (partitioned.unusedPairingLinks.find((link) => link.id === selected.linkId) ?? null)
      : null;

  const isReviewingPeer =
    pendingAction?.kind === "revoke-client" &&
    stage.peerSession?.sessionId === pendingAction.sessionId;
  const isReviewingLink =
    pendingAction?.kind === "delete-link" && stage.featuredLink?.id === pendingAction.linkId;

  const unreachableReason =
    machine.environment.connection.phase === "unsupported" ||
    machine.environment.connection.awaitingApproval
      ? connectionErrorText(machine.environment.connection, m)
      : (diagnosis?.headline ?? null);

  const hostRoleLabel =
    viewState === "ready"
      ? canWriteAccess
        ? gt`You manage access`
        : gt`Read only`
      : viewState === "write-only"
        ? gt`Can create links`
        : viewState === "unauthorized"
          ? gt`Access restricted`
          : viewState === "disabled"
            ? gt`Switched off`
            : viewState === "connecting"
              ? gt`Connecting`
              : viewState === "offline"
                ? gt`Offline`
                : gt`Checking access`;

  const hostTone =
    viewState === "ready" || viewState === "write-only"
      ? "active"
      : viewState === "offline" || viewState === "disabled"
        ? "offline"
        : "muted";

  const stageSubtitle = pendingAction
    ? gt`Reviewing · nothing changes until you confirm`
    : viewState === "ready"
      ? gt`${plural(
          { clients: partitioned.clientSessions.length },
          {
            one: part`${{ clients: partitioned.clientSessions.length }} client`,
            other: part`${{ clients: partitioned.clientSessions.length }} clients`,
          },
        )} · ${plural(
          { links: partitioned.unusedPairingLinks.length },
          {
            one: part`${{ links: partitioned.unusedPairingLinks.length }} unused link`,
            other: part`${{ links: partitioned.unusedPairingLinks.length }} unused links`,
          },
        )}`
      : hostRoleLabel;

  const currentLabel = stage.currentSession
    ? resolveSessionDisplayName(stage.currentSession, m)
    : null;
  const peerLabel = stage.peerSession ? resolveSessionDisplayName(stage.peerSession, m) : null;
  const featuredLinkLabel = stage.featuredLink
    ? resolvePairingLinkDisplayName(stage.featuredLink, m)
    : null;

  const renderDeviceArt = (
    { client: info }: ServerClientSessionRecord,
    tone: "active" | "offline" | "invite",
  ) => {
    const kind = clientDeviceArtKind(info.deviceType);
    if (kind === null) {
      return (
        <div className="ma-art-frame ma-art-unknown">
          <MonitorSmartphoneIcon size={34} aria-hidden="true" />
        </div>
      );
    }
    return (
      <div className="ma-art-frame ma-art-device">
        <MachineArt kind={kind} tone={tone} />
      </div>
    );
  };

  const currentDeviceType = stage.currentSession
    ? sessionDeviceType(stage.currentSession)
    : "unknown";
  const peerDeviceType = stage.peerSession ? sessionDeviceType(stage.peerSession) : "unknown";

  return (
    <div data-client-manager="">
      <details>
        <summary>
          {gt`Access diagram`} · {stageSubtitle}
        </summary>
        <section data-mc-stage className="ma-stage" aria-label={gt`Access diagram`}>
          <div className="ma-canvas">
            <div className="ma-grid-bg" aria-hidden="true" />
            <div className="ma-over">
              <span className="ma-over-kicker">{gt`Access to ${{ machine: machine.label }}`}</span>
              <span className="ma-over-sub">{stageSubtitle}</span>
            </div>

            {viewState === "ready" ? (
              <svg
                className="ma-cables"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {stage.featuredLink ? (
                  <>
                    <path
                      className="ma-cable-shadow"
                      d="M21 25 L41 54 Q42 55 43 54 L55 36"
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      className="ma-cable"
                      data-tone={isReviewingLink ? "review" : "link"}
                      d="M21 25 L41 54 Q42 55 43 54 L55 36"
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                ) : null}
                {stage.currentSession ? (
                  <>
                    <path
                      className="ma-cable-shadow"
                      d="M22 70 L55 36"
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      className="ma-cable"
                      data-tone="active"
                      d="M22 70 L55 36"
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                ) : null}
                {stage.peerSession ? (
                  <>
                    <path
                      className="ma-cable-shadow"
                      d="M74 64 L55 36"
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      className="ma-cable"
                      data-tone={
                        isReviewingPeer ? "review" : stage.peerSession.connected ? "active" : "past"
                      }
                      d="M74 64 L55 36"
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                ) : null}
              </svg>
            ) : null}

            <div className="ma-node ma-node-host">
              <div className="ma-art-frame ma-art-host">
                <MachineArt kind={machine.kind} tone={connected ? "active" : "offline"} />
              </div>
            </div>

            <div className="ma-tag ma-tag-host" data-tone={hostTone}>
              <div className="ma-tag-kicker">
                {gt`Host · ${{ platform: machine.platform || gt`Machine` }}`}
              </div>
              <div className="ma-tag-title">
                <MonitorIcon size={15} aria-hidden="true" />
                <span>{machine.label}</span>
              </div>
              {viewState === "ready" ? (
                <div className="ma-tag-sub">
                  {gt`${plural(
                    { clients: partitioned.clientSessions.length },
                    {
                      one: part`${{ clients: partitioned.clientSessions.length }} client`,
                      other: part`${{ clients: partitioned.clientSessions.length }} clients`,
                    },
                  )} · ${plural(
                    { links: partitioned.unusedPairingLinks.length },
                    {
                      one: part`${{ links: partitioned.unusedPairingLinks.length }} unused link`,
                      other: part`${{ links: partitioned.unusedPairingLinks.length }} unused links`,
                    },
                  )}`}
                  {stage.hiddenSessionCount > 0
                    ? ` · ${gt`+${{ count: stage.hiddenSessionCount }} more`}`
                    : ""}
                </div>
              ) : null}
              <div
                className="ma-tag-state"
                data-tone={
                  viewState === "ready" && canWriteAccess
                    ? "active"
                    : viewState === "unauthorized" || viewState === "session-error"
                      ? "review"
                      : "muted"
                }
              >
                {viewState === "ready" && canWriteAccess ? (
                  <ShieldCheckIcon size={13} aria-hidden="true" />
                ) : viewState === "unauthorized" ? (
                  <ShieldAlertIcon size={13} aria-hidden="true" />
                ) : viewState === "offline" || viewState === "disabled" ? (
                  <CircleSlashIcon size={13} aria-hidden="true" />
                ) : (
                  <EyeIcon size={13} aria-hidden="true" />
                )}
                <span>{hostRoleLabel}</span>
              </div>
            </div>

            {viewState === "ready" && stage.featuredLink && featuredLinkLabel ? (
              <>
                <div className="ma-node ma-node-link">
                  <div className={isReviewingLink ? "ma-brackets" : undefined}>
                    <div className="ma-art-frame ma-art-ticket">
                      <MachineArt kind="ticket" tone="invite" />
                    </div>
                  </div>
                </div>
                <div
                  className="ma-tag ma-tag-link"
                  data-tone={isReviewingLink ? "review" : "muted"}
                >
                  <button
                    type="button"
                    className="ma-tag-btn"
                    onClick={() => setSelected({ kind: "link", linkId: stage.featuredLink!.id })}
                  >
                    <div className="ma-tag-kicker">
                      <T>Unused link</T>
                      {stage.extraLinkCount > 0
                        ? ` · ${gt`+${{ count: stage.extraLinkCount }} more`}`
                        : ""}
                    </div>
                    <div className="ma-tag-title">
                      <Link2Icon size={14} aria-hidden="true" />
                      <span data-broadcast-private>{featuredLinkLabel}</span>
                    </div>
                    <div className="ma-tag-sub">
                      {gt`Created ${{ time: formatAccessTimestamp(stage.featuredLink.createdAt, timestampFormat) }}`}
                    </div>
                    {isReviewingLink ? (
                      <div className="ma-tag-state" data-tone="review">
                        <Trash2Icon size={12} aria-hidden="true" />
                        <span>
                          <T>Review deleting link</T>
                        </span>
                      </div>
                    ) : null}
                  </button>
                </div>
                {isReviewingLink ? (
                  <>
                    <span className="ma-cut-badge ma-cut-badge-link" aria-hidden="true">
                      <Unlink2Icon size={14} />
                    </span>
                    <span className="ma-cut-pill ma-cut-pill-link">
                      <Unlink2Icon size={12} aria-hidden="true" />
                      <T>Link would stop working</T>
                    </span>
                  </>
                ) : null}
              </>
            ) : null}

            {viewState === "ready" && stage.currentSession && currentLabel ? (
              <>
                <div className="ma-node ma-node-current">
                  {renderDeviceArt(stage.currentSession, "active")}
                </div>
                <div className="ma-tag ma-tag-current" data-tone="active">
                  <button
                    type="button"
                    className="ma-tag-btn"
                    onClick={() =>
                      setSelected({
                        kind: "session",
                        sessionId: stage.currentSession!.sessionId,
                      })
                    }
                  >
                    <div className="ma-tag-kicker">
                      <T>This device</T>
                    </div>
                    <div className="ma-tag-title">
                      <DeviceGlyph deviceType={currentDeviceType} />
                      <span>{currentLabel}</span>
                    </div>
                    <div className="ma-tag-sub">
                      {resolveSessionMetaParts(stage.currentSession, m).join(" · ") ||
                        gt`Active session`}
                    </div>
                    <div className="ma-tag-state" data-tone="active">
                      <CheckCircle2Icon size={13} aria-hidden="true" />
                      <span>
                        <T>Stays connected</T>
                      </span>
                    </div>
                  </button>
                </div>
              </>
            ) : null}

            {viewState === "ready" ? (
              stage.peerSession && peerLabel ? (
                <>
                  <div className="ma-node ma-node-peer">
                    <div
                      className={
                        isReviewingPeer
                          ? "ma-brackets"
                          : selected?.kind === "session" &&
                              selected.sessionId === stage.peerSession.sessionId
                            ? "ma-brackets"
                            : undefined
                      }
                      data-tone={isReviewingPeer ? "amber" : "accent"}
                    >
                      {renderDeviceArt(
                        stage.peerSession,
                        isReviewingPeer
                          ? "invite"
                          : stage.peerSession.connected
                            ? "active"
                            : "offline",
                      )}
                    </div>
                  </div>
                  <div
                    className="ma-tag ma-tag-peer"
                    data-tone={
                      isReviewingPeer ? "review" : stage.peerSession.connected ? "active" : "muted"
                    }
                  >
                    <button
                      type="button"
                      className="ma-tag-btn"
                      onClick={() =>
                        setSelected({
                          kind: "session",
                          sessionId: stage.peerSession!.sessionId,
                        })
                      }
                    >
                      <div className="ma-tag-kicker">
                        {isReviewingPeer
                          ? gt`Under review`
                          : stage.peerSession.connected
                            ? gt`Connected`
                            : gt`Past session`}
                      </div>
                      <div className="ma-tag-title">
                        <DeviceGlyph deviceType={peerDeviceType} />
                        <span data-broadcast-private>{peerLabel}</span>
                      </div>
                      <div data-broadcast-private className="ma-tag-sub">
                        {sessionDetail(stage.peerSession)}
                      </div>
                      <div
                        className="ma-tag-state"
                        data-tone={
                          isReviewingPeer
                            ? "review"
                            : stage.peerSession.connected
                              ? "active"
                              : "muted"
                        }
                      >
                        {isReviewingPeer ? (
                          <>
                            <ScissorsIcon size={12} aria-hidden="true" />
                            <span>
                              <T>Review revoking access</T>
                            </span>
                          </>
                        ) : stage.peerSession.connected ? (
                          <>
                            <CheckCircle2Icon size={12} aria-hidden="true" />
                            <span>
                              <T>Connected</T>
                            </span>
                          </>
                        ) : (
                          <>
                            <CircleSlashIcon size={12} aria-hidden="true" />
                            <span>
                              <T>Disconnected</T>
                            </span>
                          </>
                        )}
                      </div>
                    </button>
                  </div>
                  {isReviewingPeer ? (
                    <>
                      <span className="ma-cut-badge" aria-hidden="true">
                        <ScissorsIcon size={14} />
                      </span>
                      <span className="ma-cut-pill">
                        <Unlink2Icon size={12} aria-hidden="true" />
                        {gt`${{ name: peerLabel }} would need to pair again`}
                      </span>
                    </>
                  ) : null}
                </>
              ) : (
                <div className="ma-node ma-node-peer">
                  <div className="ma-node-empty">
                    <strong>
                      <T>No other clients</T>
                    </strong>
                    <span>
                      <T>Only this connection is listed right now.</T>
                    </span>
                  </div>
                </div>
              )
            ) : null}
          </div>
        </section>
        {selectedSession || selectedLink ? (
          <div className="ma-zone">
            <strong data-broadcast-private>
              {selectedSession
                ? resolveSessionDisplayName(selectedSession, m)
                : selectedLink
                  ? resolvePairingLinkDisplayName(selectedLink, m)
                  : null}
            </strong>
            <ScopeChips scopes={selectedSession?.scopes ?? selectedLink?.scopes ?? []} />
          </div>
        ) : null}
      </details>
      <div className="ma-zone">
        {viewState === "ready" ? (
          <>
            <PairingClientsList
              {...options}
              isLoading={false}
              pairingLinks={partitioned.unusedPairingLinks}
              clientSessions={partitioned.clientSessions}
              canRevoke={canWriteAccess && !authAccessChanges.error}
              revokingPairingLinkId={
                pendingAction?.kind === "delete-link" && busyKey ? pendingAction.linkId : null
              }
              revokingClientSessionId={
                pendingAction?.kind === "revoke-client" && busyKey ? pendingAction.sessionId : null
              }
              onRevokeClientSession={(id) => {
                const session = partitioned.clientSessions.find(
                  (client) => client.sessionId === id,
                );
                if (session) stageRevokeClient(session);
              }}
              onRevokePairingLink={(id) => {
                const link = partitioned.unusedPairingLinks.find(
                  (candidate) => candidate.id === id,
                );
                if (link)
                  stageDeleteLink(
                    link,
                    gt`Created ${{ time: formatAccessTimestamp(link.createdAt, timestampFormat) }}`,
                  );
              }}
            />
            {partitioned.connectDeviceRequests.length > 0 ||
            (partitioned.connectDevices !== null && partitioned.connectDevices.length > 0) ? (
              <SettingsSearchTarget className="ma-connect-band" id="connect-devices">
                <div className="ma-eye">
                  <EyeTick />
                  <span>
                    <T>T3 Connect devices</T>
                  </span>
                  <span className="ma-eye-rule" />
                  <span className="ma-eye-end">
                    {partitioned.connectDeviceRequests.length > 0
                      ? gt`${plural(
                          { count: partitioned.connectDeviceRequests.length },
                          {
                            one: part`${{ count: partitioned.connectDeviceRequests.length }} waiting`,
                            other: part`${{ count: partitioned.connectDeviceRequests.length }} waiting`,
                          },
                        )}`
                      : gt`${plural(
                          { count: partitioned.connectDevices?.length ?? 0 },
                          {
                            one: part`${{ count: partitioned.connectDevices?.length ?? 0 }} trusted`,
                            other: part`${{ count: partitioned.connectDevices?.length ?? 0 }} trusted`,
                          },
                        )}`}
                  </span>
                </div>
                <ul className="ma-connect-list">
                  {partitioned.connectDeviceRequests.map((request) => {
                    const info = request.connectDeviceRequest;
                    if (!info) return null;
                    const label = describeSafeConnectEntry(info, m);
                    return (
                      <li key={request.id} className="ma-connect-card" data-state="pending">
                        <span className="ma-link-meta ma-connect-meta">
                          <strong>{label}</strong>
                          <span>
                            <T>
                              Waiting for approval · code{" "}
                              <code className="ma-code">
                                <Var>{info.verificationCode}</Var>
                              </code>
                            </T>
                          </span>
                        </span>
                        {canWriteAccess ? (
                          <span className="ma-connect-actions">
                            <button
                              type="button"
                              className="ma-row-action"
                              disabled={busyKey !== null}
                              aria-label={gt`Deny ${{ name: label }}`}
                              onClick={() => stageDenyConnectRequest(request)}
                            >
                              <T>Deny</T>
                            </button>
                            <button
                              type="button"
                              className="ma-row-action ma-row-action-approve"
                              disabled={busyKey !== null}
                              aria-label={gt`Approve ${{ name: label }}`}
                              onClick={() => stageApproveConnectRequest(request)}
                            >
                              <T>Approve</T>
                            </button>
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                  {(partitioned.connectDevices ?? []).map((device) => {
                    const label = describeSafeConnectEntry(device, m);
                    return (
                      <li key={device.proofKeyThumbprint} className="ma-connect-card">
                        <span className="ma-link-meta ma-connect-meta">
                          <strong>{label}</strong>
                          <span>
                            <T>
                              Trusted · code{" "}
                              <code className="ma-code">
                                <Var>{device.verificationCode}</Var>
                              </code>
                            </T>
                          </span>
                        </span>
                        {canWriteAccess ? (
                          <button
                            type="button"
                            className="ma-row-action"
                            disabled={busyKey !== null}
                            aria-label={gt`Revoke trusted device ${{ name: label }}`}
                            onClick={() => stageRevokeConnectDevice(device)}
                          >
                            <T>Revoke</T>
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </SettingsSearchTarget>
            ) : null}

            {!canWriteAccess ? (
              <p className="ma-empty-line">
                <T>This connection can see who connects here but cannot change it.</T>
              </p>
            ) : null}
          </>
        ) : viewState === "error" ? (
          <div role="alert">
            <p className="ma-error-line">
              {gt`Could not read who connects here. ${{ reason: authAccessChanges.error ?? "" }}`}
            </p>
            <div className="ma-actions-row ma-retry-row">
              <button type="button" data-mc-button="" onClick={authAccessChanges.refresh}>
                <RotateCwIcon size={14} aria-hidden="true" />
                <T>Try again</T>
              </button>
            </div>
          </div>
        ) : (
          <p className="ma-detail-sub" role="status">
            {viewState === "disabled"
              ? gt`${{ label: machine.label }} is switched off here. Switch it on to see and change its access.`
              : viewState === "connecting"
                ? gt`Connecting to ${{ label: machine.label }}`
                : viewState === "offline"
                  ? (unreachableReason ??
                    gt`${{ label: machine.label }} cannot be reached, so its access cannot be shown or changed.`)
                  : viewState === "unauthorized"
                    ? gt`This connection cannot see or change who connects here.`
                    : gt`Loading clients…`}
          </p>
        )}

        {actionError ? (
          <p className="ma-error-line" role="alert">
            {actionError}
          </p>
        ) : null}
      </div>

      {pendingAction ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !busyKey) {
              setPendingAction(null);
              setActionError(null);
            }
          }}
        >
          <AlertDialogPopup data-client-manager="">
            <AlertDialogHeader>
              <AlertDialogTitle>{machine.label}</AlertDialogTitle>
              <AlertDialogDescription>
                {pendingAction.targetLabel} · {pendingAction.targetDetail}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="ma-zone" data-review="">
              {pendingAction.kind === "revoke-client" ? (
                <>
                  <h3 className="ma-detail-title">
                    {gt`${{ name: pendingAction.targetLabel }} loses access`}
                  </h3>
                  <ul className="ma-cons">
                    <li data-lead="true">
                      <LogOutIcon size={14} aria-hidden="true" />
                      <span>{gt`It must pair again to reach ${{ machine: machine.label }}`}</span>
                    </li>
                    {currentLabel ? (
                      <li>
                        <CheckIcon size={14} aria-hidden="true" />
                        <span>{gt`${{ name: currentLabel }} stays connected`}</span>
                      </li>
                    ) : null}
                    <li>
                      <CheckIcon size={14} aria-hidden="true" />
                      <span>
                        <T>Other sessions keep running</T>
                      </span>
                    </li>
                    <li>
                      <CheckIcon size={14} aria-hidden="true" />
                      <span>
                        {gt`Files and running work stay on ${{ machine: machine.label }}`}
                      </span>
                    </li>
                    {pendingAction.isConnectDevice && offersConnectApproval ? (
                      <li>
                        <InfoIcon size={14} aria-hidden="true" />
                        <span>
                          <T>
                            Approval for new devices is off. Keep the option enabled to prevent this
                            device from signing right back in.
                          </T>
                        </span>
                      </li>
                    ) : null}
                  </ul>
                </>
              ) : pendingAction.kind === "delete-link" ? (
                <>
                  <h3 className="ma-detail-title">
                    {gt`${{ name: pendingAction.targetLabel }} stops working`}
                  </h3>
                  <ul className="ma-cons">
                    <li data-lead="true">
                      <Unlink2Icon size={14} aria-hidden="true" />
                      <span>
                        <T>Nobody can pair using this link</T>
                      </span>
                    </li>
                    <li>
                      <CheckIcon size={14} aria-hidden="true" />
                      <span>
                        <T>Already paired devices stay connected</T>
                      </span>
                    </li>
                    <li>
                      <CheckIcon size={14} aria-hidden="true" />
                      <span>
                        {gt`Files and running work stay on ${{ machine: machine.label }}`}
                      </span>
                    </li>
                  </ul>
                </>
              ) : pendingAction.kind === "revoke-connect-device" ? (
                <>
                  <h3 className="ma-detail-title">
                    {gt`${{ name: pendingAction.targetLabel }} loses trusted access`}
                  </h3>
                  <ul className="ma-cons">
                    <li data-lead="true">
                      <LogOutIcon size={14} aria-hidden="true" />
                      <span>
                        <T>
                          Trusted code{" "}
                          <code className="ma-code">
                            <Var>{pendingAction.verificationCode}</Var>
                          </code>{" "}
                          will be removed
                        </T>
                      </span>
                    </li>
                    <li>
                      <CheckIcon size={14} aria-hidden="true" />
                      <span>
                        {gt`Files and running work stay on ${{ machine: machine.label }}`}
                      </span>
                    </li>
                    {offersConnectApproval ? (
                      <li>
                        <InfoIcon size={14} aria-hidden="true" />
                        <span>
                          <T>
                            Approval for new devices is off. Keep the option enabled to prevent this
                            device from signing right back in.
                          </T>
                        </span>
                      </li>
                    ) : null}
                  </ul>
                </>
              ) : pendingAction.kind === "approve-connect-request" ? (
                <>
                  <h3 className="ma-detail-title">
                    {gt`Check code ${{ code: pendingAction.verificationCode }}`}
                  </h3>
                  <p className="ma-detail-sub">
                    <T>
                      Approve only if the device in front of you shows{" "}
                      <code className="ma-code">
                        <Var>{pendingAction.verificationCode}</Var>
                      </code>
                      .
                    </T>
                  </p>
                </>
              ) : (
                <>
                  <h3 className="ma-detail-title">
                    {gt`Deny ${{ name: pendingAction.targetLabel }}`}
                  </h3>
                  <p className="ma-detail-sub">
                    <T>This request is removed and the device will not connect.</T>
                  </p>
                </>
              )}
            </div>
            {offersConnectApproval &&
            ((pendingAction.kind === "revoke-client" && pendingAction.isConnectDevice) ||
              pendingAction.kind === "revoke-connect-device") ? (
              <label className="ma-approval-check">
                <Checkbox
                  checked={turnOnApproval}
                  disabled={busyKey !== null}
                  onCheckedChange={(checked) => setTurnOnApproval(checked === true)}
                />
                <span>
                  <T>Require approval for new devices</T>
                  <small>
                    <T>Without it, a revoked T3 Connect device can sign back in on its own.</T>
                  </small>
                </span>
              </label>
            ) : null}

            {actionError ? <p role="alert">{actionError}</p> : null}
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" disabled={busyKey !== null} />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button
                variant={isDestructiveAccessAction(pendingAction) ? "destructive" : "default"}
                disabled={busyKey !== null}
                onClick={() => void executePendingAction()}
              >
                <span>
                  {busyKey !== null
                    ? gt`Saving…`
                    : pendingAction.kind === "revoke-client"
                      ? gt`Revoke access`
                      : pendingAction.kind === "delete-link"
                        ? gt`Delete link`
                        : pendingAction.kind === "revoke-connect-device"
                          ? gt`Revoke device`
                          : pendingAction.kind === "approve-connect-request"
                            ? gt`Approve device`
                            : gt`Deny device`}
                </span>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </div>
  );
}
