import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import {
  BotIcon,
  ChevronRightIcon,
  LinkIcon,
  type LucideIcon,
  MonitorIcon,
  MonitorSmartphoneIcon,
  PlugIcon,
  PlusIcon,
  QrCodeIcon,
  SmartphoneIcon,
  TabletIcon,
  CheckIcon,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { T, useGT, useMessages, plural, part } from "gt-react";
import {
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthOrchestrationReadScope,
  AuthFilesystemReadScope,
  AuthRelayConfigureScope,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type AuthClientMetadataDeviceType,
  type AuthEnvironmentScope,
  type AuthGrantScope,
  type AuthPairingCredentialResult,
  type AdvertisedEndpoint,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import {
  resolvePairingLinkDisplayName,
  resolveSessionDisplayName,
  resolveSessionMetaParts,
} from "../machines/MachineAccess.logic";
import { useBroadcastModeEnabled } from "../../hooks/useBroadcastMode";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { formatElapsedDurationLabel, formatExpiresInLabel } from "../../timestampFormat";
import { resolveDesktopPairingUrl, resolveHostedPairingUrl } from "./pairingUrls";
import {
  canRevokeOtherClients,
  isQrShareableEndpoint,
  selectQrEndpointOption,
  togglePairingScopeSelection,
} from "./ConnectionsSettings.logic";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useNowSecond } from "../../hooks/useNowSecond";
import { Input } from "../ui/input";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { Radio, RadioGroup } from "../ui/radio-group";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import {
  type ServerClientSessionRecord,
  type ServerPairingLinkRecord,
} from "~/environments/primary";
import { authEnvironment } from "~/state/auth";
import { readEnvironmentScope } from "~/state/session";
import { useManagedPolicy, usePrimaryManagedPolicy } from "~/state/managedPolicy";
import { useAtomCommand } from "~/state/use-atom-command";
import { ManagedControl } from "../ManagedPolicy";
import {
  type ConnectDeviceRevokeRequest,
  RevokeConnectDeviceDialog,
} from "./RevokeConnectDeviceDialog";
import { openUseInAnotherApp } from "../mcp/useInAnotherAppDialogStore";
import {
  formatAccessTimestamp,
  selectPairingEndpoint,
  isTailscaleHttpsEndpoint,
  endpointDefaultPreferenceKey,
  resolveAdvertisedEndpointPairingUrl,
  resolveCurrentOriginPairingUrl,
  isHostedAppPairingUrl,
  endpointShareHint,
} from "./ConnectionsSettings.logic";

/** Clients listed before the rest are folded away. The ones connected now come first. */
const CLIENTS_SHOWN = 6;

const DEVICE_TYPES: Readonly<Record<AuthClientMetadataDeviceType, LucideIcon>> = {
  desktop: MonitorIcon,
  mobile: SmartphoneIcon,
  tablet: TabletIcon,
  bot: BotIcon,
  unknown: MonitorSmartphoneIcon,
};

/** How many permissions, and which ones when asked. */
function GrantedPermissions({
  scopes,
  holder,
}: {
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly holder: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const count = gt`${plural(
    { count: scopes.length },
    {
      one: part`${{ count: scopes.length }} permission`,
      other: part`${{ count: scopes.length }} permissions`,
    },
  )}`;

  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={250}
        closeDelay={100}
        render={
          <button
            type="button"
            aria-label={gt`${{ holder }}: ${{ count }}`}
            className="mh-set-machine-more"
          />
        }
      >
        {count}
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="start"
        tooltipStyle
        className="w-max max-w-80 whitespace-normal"
      >
        <p className="mb-1 font-medium">
          <T>What it may do</T>
        </p>
        <ul>
          {scopes.map((scope) => {
            const option = AUTH_SCOPE_OPTIONS.find((candidate) => candidate.scope === scope);
            return <li key={scope}>{option ? m(option.title) : <code>{scope}</code>}</li>;
          })}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}

/** Dark on white in every theme, so a camera can read it. */
function PairingQrCode({ value, size }: { readonly value: string; readonly size: number }) {
  const gt = useGT();
  return (
    <div className="mh-set-machine-qr">
      <QRCodeSvg
        value={value}
        size={size}
        level="M"
        marginSize={1}
        title={gt`Pairing link. Scan to open on another device`}
      />
    </div>
  );
}

type PairingLinkSharing = {
  directOnly?: boolean;
  /** Whether this page is served by the environment the link pairs with. */
  servedByEnvironment: boolean;
  endpointUrl: string | null | undefined;
  endpoints: ReadonlyArray<AdvertisedEndpoint>;
  defaultEndpointKey: string | null;
};

type PairingLinkRowProps = PairingLinkSharing & {
  pairingLink: ServerPairingLinkRecord;
  credential: string | undefined;
  defaultShareOpen: boolean;
  nowMs: number;
  revoking: boolean;
  onRevoke: (id: string) => void;
  canRevoke: boolean;
};

function PairingLinkRow({
  pairingLink,
  credential,
  defaultShareOpen,
  nowMs,
  servedByEnvironment,
  directOnly,
  endpointUrl,
  endpoints,
  defaultEndpointKey,
  revoking,
  onRevoke,
  canRevoke,
}: PairingLinkRowProps) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [isRevealDialogOpen, setIsRevealDialogOpen] = useState(false);
  const [isQrPanelOpen, setIsQrPanelOpen] = useState(defaultShareOpen);
  // The new link's row can mount before it is marked as the one just created.
  const [prevDefaultShareOpen, setPrevDefaultShareOpen] = useState(defaultShareOpen);
  if (defaultShareOpen !== prevDefaultShareOpen) {
    setPrevDefaultShareOpen(defaultShareOpen);
    if (defaultShareOpen) setIsQrPanelOpen(true);
  }
  const [qrEndpointId, setQrEndpointId] = useState<string | null>(null);
  const qrPanelId = useId();
  const reachLabelId = useId();

  const currentOriginPairingUrl = credential ? resolveCurrentOriginPairingUrl(credential) : null;
  const hostedPairingUrl =
    !directOnly && credential && endpointUrl != null && endpointUrl !== ""
      ? resolveHostedPairingUrl(endpointUrl, credential)
      : null;
  const endpointPairingUrl = (() => {
    const endpoint = selectPairingEndpoint(endpoints, defaultEndpointKey);
    return endpoint && credential
      ? resolveAdvertisedEndpointPairingUrl(endpoint, credential)
      : null;
  })();
  const endpointCopyOptions = (() => {
    const options: Array<{
      readonly id: string;
      readonly preferenceKey: string;
      readonly label: string;
      readonly url: string;
      readonly detail: string;
      readonly qrShareable: boolean;
    }> = [];
    if (!credential) return options;
    for (const endpoint of endpoints) {
      if (endpoint.status === "unavailable") {
        continue;
      }
      const url = resolveAdvertisedEndpointPairingUrl(endpoint, credential);
      options.push({
        id: endpoint.id,
        preferenceKey: endpointDefaultPreferenceKey(endpoint),
        label: endpoint.label,
        url,
        detail: endpointShareHint(endpoint, url, m),
        qrShareable: isQrShareableEndpoint(endpoint),
      });
    }
    return options;
  })();
  const shareablePairingUrl =
    endpointPairingUrl ??
    (credential && endpointUrl != null && endpointUrl !== ""
      ? (hostedPairingUrl ?? resolveDesktopPairingUrl(endpointUrl, credential))
      : servedByEnvironment
        ? currentOriginPairingUrl
        : null);
  const [failedCopyValue, setFailedCopyValue] = useState<string | null>(null);
  const revealValue = failedCopyValue ?? shareablePairingUrl ?? credential ?? "";
  const isRevealValueUrl = revealValue !== credential;
  const isRevealValueHostedAppPairingUrl = isRevealValueUrl && isHostedAppPairingUrl(revealValue);
  const isRevealValueQrShareable =
    endpointCopyOptions.find((option) => option.url === revealValue)?.qrShareable ?? true;
  const canCopyToClipboard =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    navigator.clipboard?.writeText != null;

  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<{
    value: string;
    kind: "code" | "hosted-link" | "link";
  }>({
    onCopy: ({ value }) => setCopiedValue(value),
    onError: (error, { value, kind }) => {
      // Captured per attempt so concurrent copies cannot make the dialog
      // reveal a different value than the one that failed.
      setFailedCopyValue(value);
      setIsRevealDialogOpen(true);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: canCopyToClipboard
            ? kind === "hosted-link"
              ? gt`Could not copy hosted app link`
              : kind === "link"
                ? gt`Could not copy pairing link`
                : gt`Could not copy pairing code`
            : gt`This browser cannot copy for you`,
          description: canCopyToClipboard
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`Showing the full value instead.`,
        }),
      );
    },
  });

  const copyPairingValue = (value: string, kind: "code" | "hosted-link" | "link") => {
    copyToClipboard(value, { value, kind });
  };

  const copyKindForUrl = (url: string): "hosted-link" | "link" =>
    isHostedAppPairingUrl(url) ? "hosted-link" : "link";

  const handleCopyCode = () => {
    if (credential) copyPairingValue(credential, "code");
  };
  const isCodeCopied = isCopied && copiedValue === credential;

  const name = resolvePairingLinkDisplayName(pairingLink, m);
  const selectedQrOption = selectQrEndpointOption(
    endpointCopyOptions,
    qrEndpointId,
    defaultEndpointKey,
  );
  const qrPairingUrl = selectedQrOption?.url ?? shareablePairingUrl;
  const isLinkCopied = isCopied && copiedValue === qrPairingUrl;
  const canRenderQrForSelection = selectedQrOption?.qrShareable ?? true;

  return (
    <li className="mh-set-machine">
      <div className="mh-set-item">
        <LinkIcon aria-hidden className="size-4 text-icon-muted" />
        <div className="mh-set-item-body">
          <p data-broadcast-private className="mh-set-item-title">
            {name}
          </p>
          <div className="mh-set-machine-links">
            <span>{formatExpiresInLabel(pairingLink.expiresAt, nowMs, m)}</span>
            <span>
              {gt`Made ${{ time: formatAccessTimestamp(pairingLink.createdAt, timestampFormat) }}`}
            </span>
            <GrantedPermissions scopes={pairingLink.scopes} holder={name} />
          </div>
          {!credential ? (
            <p className="mh-set-item-note">
              <T>
                Only the device that made it can share it. Create a new link to share from here.
              </T>
            </p>
          ) : shareablePairingUrl === null ? (
            <p className="mh-set-item-note">
              <T>
                This is a code, not a link. On another computer, open Settings → Connections →
                Connect a machine. On a phone, open Settings → Environments → Add environment. Enter
                the code with an address that reaches this machine.
              </T>
            </p>
          ) : null}
        </div>
        <div className="mh-set-item-end">
          {shareablePairingUrl && canCopyToClipboard ? (
            <Button
              size="xs"
              variant="outline"
              aria-expanded={isQrPanelOpen}
              aria-controls={qrPanelId}
              onClick={() => setIsQrPanelOpen((open) => !open)}
            >
              <QrCodeIcon aria-hidden />
              <T>Share</T>
            </Button>
          ) : null}
          <Dialog
            open={credential !== undefined && isRevealDialogOpen}
            onOpenChange={(open) => {
              setIsRevealDialogOpen(open);
              if (!open) setFailedCopyValue(null);
            }}
          >
            {!credential ? null : canCopyToClipboard ? (
              shareablePairingUrl ? null : (
                <Button size="xs" variant="outline" onClick={handleCopyCode}>
                  {isCodeCopied ? <CheckIcon aria-hidden /> : null}
                  {isCodeCopied ? gt`Copied` : gt`Copy code`}
                </Button>
              )
            ) : (
              <DialogTrigger render={<Button size="xs" variant="outline" />}>
                {shareablePairingUrl ? gt`Show link` : gt`Show code`}
              </DialogTrigger>
            )}
            <DialogPopup className="max-w-md">
              <DialogHeader>
                <DialogTitle>
                  {isRevealValueUrl
                    ? isRevealValueHostedAppPairingUrl
                      ? gt`Hosted app pairing link`
                      : gt`Pairing link`
                    : gt`Pairing code`}
                </DialogTitle>
                <DialogDescription>
                  {isRevealValueUrl
                    ? isRevealValueHostedAppPairingUrl
                      ? gt`This browser cannot copy for you. Copy this hosted app link and open it on the device you want to connect.`
                      : gt`This browser cannot copy for you. Copy this link and open it on the device you want to connect.`
                    : gt`This browser cannot copy for you. Copy this code into the app you want to connect.`}
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <Textarea
                  data-broadcast-field
                  readOnly
                  value={revealValue}
                  aria-label={isRevealValueUrl ? gt`Pairing link` : gt`Pairing code`}
                  rows={isRevealValueUrl ? 4 : 3}
                  onFocus={(event) => event.currentTarget.select()}
                  onClick={(event) => event.currentTarget.select()}
                />
                {isRevealValueUrl && isRevealValueQrShareable ? (
                  <PairingQrCode value={revealValue} size={132} />
                ) : null}
              </DialogPanel>
              <DialogFooter variant="bare">
                {canCopyToClipboard ? (
                  <Button variant="outline" onClick={handleCopyCode}>
                    {isCodeCopied ? <CheckIcon aria-hidden /> : null}
                    {isCodeCopied ? gt`Copied` : gt`Copy code`}
                  </Button>
                ) : null}
                <Button onClick={() => setIsRevealDialogOpen(false)}>
                  <T>Done</T>
                </Button>
              </DialogFooter>
            </DialogPopup>
          </Dialog>
          <Button
            size="xs"
            variant="ghost-destructive"
            aria-label={gt`Revoke ${{ name }}`}
            disabled={!canRevoke || revoking}
            onClick={() => onRevoke(pairingLink.id)}
          >
            {revoking ? gt`Revoking…` : gt`Revoke`}
          </Button>
        </div>
      </div>
      {isQrPanelOpen && qrPairingUrl !== null ? (
        <div id={qrPanelId} className="mh-set-machine-detail mh-set-machine-share">
          <div>
            {endpointCopyOptions.length > 1 ? (
              <>
                <p id={reachLabelId} className="mh-set-machine-label">
                  <T>Reach this machine via</T>
                </p>
                <RadioGroup
                  aria-labelledby={reachLabelId}
                  value={selectedQrOption?.id ?? ""}
                  onValueChange={(next) => setQrEndpointId(String(next))}
                >
                  {endpointCopyOptions.map((option) => (
                    <label key={option.id} className="mh-set-machine-choice">
                      <Radio value={option.id} />
                      <span>
                        <b>{option.label}</b>
                        <span>{option.detail}</span>
                      </span>
                    </label>
                  ))}
                </RadioGroup>
              </>
            ) : null}
            <code data-broadcast-private className="mh-set-machine-code">
              {qrPairingUrl}
            </code>
            <div className="mh-set-actions">
              <Button
                size="xs"
                variant="outline"
                onClick={() => copyPairingValue(qrPairingUrl, copyKindForUrl(qrPairingUrl))}
              >
                {isLinkCopied ? <CheckIcon aria-hidden /> : null}
                {isLinkCopied ? gt`Copied` : gt`Copy link`}
              </Button>
              <Button size="xs" variant="ghost-muted" onClick={handleCopyCode}>
                {isCodeCopied ? <CheckIcon aria-hidden /> : null}
                {isCodeCopied ? gt`Copied` : gt`Copy code only`}
              </Button>
            </div>
          </div>
          {canRenderQrForSelection ? (
            <PairingQrCode value={qrPairingUrl} size={168} />
          ) : (
            <p className="mh-set-item-note">
              <T>
                No QR code for this address, because it only works on this machine. Copy the link to
                use it here.
              </T>
            </p>
          )}
        </div>
      ) : null}
    </li>
  );
}

/** Mounted only while there are links, because it counts down to when they expire. */
export function PairingLinks({
  pairingLinks,
  createdPairingCredentials,
  sharedPairingLinkId,
  revokingPairingLinkId,
  onRevokePairingLink,
  canRevoke,
  ...sharing
}: PairingLinkSharing & {
  pairingLinks: ReadonlyArray<ServerPairingLinkRecord>;
  createdPairingCredentials: ReadonlyMap<string, string>;
  sharedPairingLinkId: string | null;
  revokingPairingLinkId: string | null;
  onRevokePairingLink: (id: string) => void;
  canRevoke: boolean;
}) {
  const nowMs = useNowSecond();
  const current = pairingLinks.filter(
    (pairingLink) => new Date(pairingLink.expiresAt).getTime() > nowMs,
  );
  if (current.length === 0) return null;
  return (
    <div className="mh-set-machine-part">
      <h3>
        <T>Pairing links</T>
      </h3>
      <ul>
        {current.map((pairingLink) => (
          <PairingLinkRow
            key={pairingLink.id}
            {...sharing}
            pairingLink={pairingLink}
            credential={createdPairingCredentials.get(pairingLink.id)}
            defaultShareOpen={pairingLink.id === sharedPairingLinkId}
            nowMs={nowMs}
            revoking={revokingPairingLinkId === pairingLink.id}
            onRevoke={onRevokePairingLink}
            canRevoke={canRevoke}
          />
        ))}
      </ul>
    </div>
  );
}

function ClientRow({
  clientSession,
  revoking,
  onRevokeSession,
  canRevoke,
}: {
  clientSession: ServerClientSessionRecord;
  revoking: boolean;
  onRevokeSession: (sessionId: ServerClientSessionRecord["sessionId"]) => void;
  canRevoke: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { client, current, lastConnectedAt } = clientSession;
  const Icon = DEVICE_TYPES[client.deviceType];
  const name = resolveSessionDisplayName(clientSession, m);
  const facts = resolveSessionMetaParts(clientSession, m);
  const lastSeen =
    current || clientSession.connected
      ? lastConnectedAt !== null && nowMs - Date.parse(lastConnectedAt) >= 60_000
        ? gt`Connected for ${{ duration: formatElapsedDurationLabel(lastConnectedAt, nowMs, m) }}`
        : gt`Connected`
      : lastConnectedAt !== null
        ? gt`Last connected at ${{ time: formatAccessTimestamp(lastConnectedAt, timestampFormat) }}`
        : gt`Not connected yet`;

  return (
    <li className="mh-set-machine" data-client-online={current || clientSession.connected}>
      <div className="mh-set-item">
        <Icon aria-hidden className="size-4 text-icon-muted" />
        <div data-broadcast-private className="mh-set-item-body">
          <p className="mh-set-item-title">{name}</p>
          <div className="mh-set-machine-links">
            {facts.length > 0 ? <span>{facts.join(", ")}</span> : null}
            <span>{lastSeen}</span>
            <GrantedPermissions scopes={clientSession.scopes} holder={name} />
          </div>
        </div>
        <div className="mh-set-item-end">
          {current ? (
            <T>This device</T>
          ) : (
            <Button
              size="xs"
              variant="ghost-destructive"
              aria-label={gt`Revoke ${{ name }}`}
              disabled={!canRevoke || revoking}
              onClick={() => onRevokeSession(clientSession.sessionId)}
            >
              {revoking ? gt`Revoking…` : gt`Revoke`}
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

function Clients({
  clientSessions,
  revokingClientSessionId,
  onRevokeClientSession,
  canRevoke,
  foot,
}: {
  clientSessions: ReadonlyArray<ServerClientSessionRecord>;
  revokingClientSessionId: string | null;
  onRevokeClientSession: (sessionId: ServerClientSessionRecord["sessionId"]) => void;
  canRevoke: boolean;
  foot: ReactNode;
}) {
  const gt = useGT();
  const listId = useId();
  const [showAll, setShowAll] = useState(false);
  const hidden = clientSessions.length - CLIENTS_SHOWN;
  const folds = hidden > 1;
  const shown = folds && !showAll ? clientSessions.slice(0, CLIENTS_SHOWN) : clientSessions;
  return (
    <div className="mh-set-machine-part">
      <h3>
        <T>Authorized clients</T>
      </h3>
      <ul id={listId}>
        {shown.map((clientSession) => (
          <ClientRow
            key={clientSession.sessionId}
            clientSession={clientSession}
            revoking={revokingClientSessionId === clientSession.sessionId}
            onRevokeSession={onRevokeClientSession}
            canRevoke={canRevoke}
          />
        ))}
      </ul>
      {folds || foot ? (
        <div className="mh-set-machine-foot">
          {folds ? (
            <button
              type="button"
              className="mh-set-fold"
              aria-expanded={showAll}
              aria-controls={listId}
              data-panel-open={showAll ? "" : undefined}
              onClick={() => setShowAll((current) => !current)}
            >
              <ChevronRightIcon aria-hidden />
              {showAll
                ? gt`Show fewer clients`
                : gt`${plural(
                    { count: hidden },
                    {
                      one: part`Show ${{ count: hidden }} more client`,
                      other: part`Show ${{ count: hidden }} more clients`,
                    },
                  )}`}
            </button>
          ) : null}
          {foot}
        </div>
      ) : null}
    </div>
  );
}

type PairingClientsListProps = PairingLinkSharing & {
  isLoading: boolean;
  pairingLinks: ReadonlyArray<ServerPairingLinkRecord>;
  createdPairingCredentials: ReadonlyMap<string, string>;
  sharedPairingLinkId: string | null;
  clientSessions: ReadonlyArray<ServerClientSessionRecord>;
  revokingPairingLinkId: string | null;
  revokingClientSessionId: string | null;
  onRevokePairingLink: (id: string) => void;
  onRevokeClientSession: (sessionId: ServerClientSessionRecord["sessionId"]) => void;
  canRevoke: boolean;
  /** Whether this connection may create a pairing link here. */
  canCreate: boolean;
  /** Under the clients, such as what acts on all of them. */
  foot?: ReactNode;
};

export function PairingClientsList({
  isLoading,
  pairingLinks,
  clientSessions,
  revokingClientSessionId,
  onRevokeClientSession,
  canRevoke,
  canCreate,
  foot = null,
  ...links
}: PairingClientsListProps) {
  // Broadcast mode hides the names, so nobody can tell which one they would revoke.
  const canRevokeRow = !useBroadcastModeEnabled() && canRevoke;
  if (isLoading) {
    return (
      <p role="status" className="mh-set-hint">
        <T>Loading clients</T>
      </p>
    );
  }
  return (
    <>
      {pairingLinks.length > 0 ? (
        <PairingLinks {...links} pairingLinks={pairingLinks} canRevoke={canRevokeRow} />
      ) : null}
      {clientSessions.length > 0 ? (
        <Clients
          clientSessions={clientSessions}
          revokingClientSessionId={revokingClientSessionId}
          onRevokeClientSession={onRevokeClientSession}
          canRevoke={canRevokeRow}
          foot={foot}
        />
      ) : null}
      {pairingLinks.length === 0 && clientSessions.every((session) => session.current) ? (
        <div className="mh-set-empty">
          <b>
            <T>Nothing else connects here yet</T>
          </b>
          {canCreate ? (
            <p>
              <T>Create a link to let a phone, a browser or another app in.</T>
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** Takes access away from everything but this device. Always asks first. */
export function RevokeOtherClientsAction({
  environmentLabel,
  clientSessions,
  isRevoking,
  offersApproval,
  requireApproval,
  onRevoke,
}: {
  environmentLabel: string;
  /** Null while who connects is not known. */
  clientSessions: ReadonlyArray<ServerClientSessionRecord> | null;
  isRevoking: boolean;
  offersApproval: boolean;
  requireApproval: () => Promise<boolean>;
  onRevoke: () => Promise<void>;
}) {
  const gt = useGT();
  const [request, setRequest] = useState<ConnectDeviceRevokeRequest | null>(null);
  return (
    <>
      {canRevokeOtherClients(clientSessions) ? (
        <Button
          size="xs"
          variant="ghost-destructive"
          disabled={isRevoking}
          onClick={() =>
            setRequest({
              title: gt`Revoke all other clients?`,
              description: gt`Every device and app except this one is signed out of ${{ environment: environmentLabel }}, and needs a new pairing link to connect again.`,
              action: gt`Revoke others`,
              offersApproval,
              revoke: onRevoke,
            })
          }
        >
          {isRevoking ? gt`Revoking…` : gt`Revoke others`}
        </Button>
      ) : null}
      <RevokeConnectDeviceDialog
        request={request}
        onClose={() => setRequest(null)}
        requireApproval={requireApproval}
      />
    </>
  );
}

type AuthorizedClientsHeaderActionProps = {
  pairingOnly?: boolean;
  /** There is no address to put in a link, so what gets made is a bare code. */
  codeOnly?: boolean;
  environmentId: EnvironmentId;
  onPairingLinkCreated: (result: AuthPairingCredentialResult) => void;
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>;
};

export function UseInAnotherAppAction({ environmentId }: { environmentId: EnvironmentId }) {
  if (!hasCloudPublicConfig()) return null;
  return (
    <Button size="xs" variant="outline" onClick={() => openUseInAnotherApp(environmentId)}>
      <PlugIcon aria-hidden />
      <T>Use in another app (MCP)</T>
    </Button>
  );
}

export function AuthorizedClientsHeaderAction({
  pairingOnly,
  codeOnly = false,
  environmentId,
  onPairingLinkCreated,
  delegatableScopes,
}: AuthorizedClientsHeaderActionProps) {
  const gt = useGT();
  const m = useMessages();
  const fieldId = useId();
  const pairingDenial = managedCapabilityDenial(
    useManagedPolicy(environmentId),
    "remoteClients",
    m,
  );
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const [dialogOpen, setDialogOpen] = useState(false);
  const pairingDialogSessionRef = useRef(0);
  const [pairingLabel, setPairingLabel] = useState("");
  const [pairingScopes, setPairingScopes] = useState<ReadonlyArray<AuthGrantScope>>([
    ...AuthStandardClientScopes,
  ]);
  const selectedScopes = pairingScopes.filter((scope) => delegatableScopes.includes(scope));
  const terminalSelected = selectedScopes.includes(AuthTerminalOperateScope);
  const relayAdminSelected = selectedScopes.includes(AuthRelayConfigureScope);
  const [isCreatingPairingLink, setIsCreatingPairingLink] = useState(false);

  const handlePairingDialogOpenChange = (open: boolean) => {
    setDialogOpen(open);
    if (!open) {
      pairingDialogSessionRef.current += 1;
      setPairingLabel("");
      setPairingScopes(
        AuthStandardClientScopes.filter((scope) => delegatableScopes.includes(scope)),
      );
    }
  };

  const handleCreatePairingLink = async () => {
    if (
      isCreatingPairingLink ||
      selectedScopes.length === 0 ||
      !readEnvironmentScope(environmentId, AuthAccessWriteScope) ||
      !selectedScopes.every((scope) => readEnvironmentScope(environmentId, scope))
    )
      return;
    const dialogSession = pairingDialogSessionRef.current;
    setIsCreatingPairingLink(true);
    const trimmedLabel = pairingLabel.trim();
    const result = await createPairingCredential({
      environmentId,
      input: { ...(trimmedLabel ? { label: trimmedLabel } : {}), scopes: selectedScopes },
    });
    if (result._tag === "Success") {
      onPairingLinkCreated(result.value);
      if (dialogSession === pairingDialogSessionRef.current) {
        handlePairingDialogOpenChange(false);
      }
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`No link was made. Try again.`;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not create the link`,
          description: message,
        }),
      );
    }
    setIsCreatingPairingLink(false);
  };

  const togglePairingScope = (scope: AuthGrantScope, checked: boolean) => {
    setPairingScopes((current) => togglePairingScopeSelection(current, scope, checked));
  };
  const selectPreset = (scopes: ReadonlyArray<AuthGrantScope>) =>
    setPairingScopes(scopes.filter((scope) => delegatableScopes.includes(scope)));

  return (
    <div className="mh-set-actions">
      {!pairingOnly && <UseInAnotherAppAction environmentId={environmentId} />}
      {pairingDenial !== undefined ? (
        <ManagedControl reason={pairingDenial}>
          <Button size="xs-multiline" className="max-w-full" variant="default" disabled>
            <PlusIcon aria-hidden />
            <T>Create link</T>
          </Button>
        </ManagedControl>
      ) : null}
      <Dialog
        open={dialogOpen && pairingDenial === undefined}
        onOpenChange={handlePairingDialogOpenChange}
      >
        {pairingDenial === undefined ? (
          <DialogTrigger
            render={
              <Button size="xs-multiline" className="max-w-full" variant="default">
                <PlusIcon aria-hidden />
                <T>Create link</T>
              </Button>
            }
          />
        ) : null}
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Create link</T>
            </DialogTitle>
            <DialogDescription>
              {codeOnly ? (
                <T>
                  There is no address to put in a link, so this makes a one-time code. The other
                  device also needs an address that reaches this machine.
                </T>
              ) : (
                <T>
                  A pairing link lets one device or app connect to this environment. It works once.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id={fieldId}
              className="mh-set-machine-form"
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreatePairingLink();
              }}
            >
              <div className="mh-set-machine-field">
                <label htmlFor={`${fieldId}-name`} className="mh-set-machine-label">
                  <T>Name (optional)</T>
                </label>
                <Input
                  data-broadcast-field
                  id={`${fieldId}-name`}
                  aria-describedby={`${fieldId}-name-help`}
                  value={pairingLabel}
                  onChange={(event) => setPairingLabel(event.target.value)}
                  placeholder={gt`e.g. Living room iPad`}
                  disabled={isCreatingPairingLink}
                  autoFocus
                />
                <p id={`${fieldId}-name-help`} className="mh-set-machine-help">
                  <T>What to call it in the list of clients.</T>
                </p>
              </div>
              <fieldset
                className="mh-set-machine-field"
                aria-describedby={`${fieldId}-permissions-help`}
              >
                <legend className="mh-set-machine-label">
                  <T>Permissions</T>
                </legend>
                <div className="mh-set-machine-presets">
                  <p id={`${fieldId}-permissions-help`} className="mh-set-machine-help">
                    <T>What the paired client may do.</T>
                  </p>
                  <div className="mh-set-actions">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={isCreatingPairingLink}
                      onClick={() =>
                        selectPreset([
                          AuthOrchestrationReadScope,
                          AuthFilesystemReadScope,
                          AuthDiagnosticsReadScope,
                          AuthTerminalReadScope,
                        ])
                      }
                    >
                      <T>Read only</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={isCreatingPairingLink}
                      onClick={() => selectPreset(AuthStandardClientScopes)}
                    >
                      {gt({ context: "standard permission preset" })`Standard`}
                    </Button>
                  </div>
                </div>
                <div className="mh-set-machine-choices">
                  {AUTH_SCOPE_OPTIONS.filter(({ scope }) => delegatableScopes.includes(scope)).map(
                    ({ scope, title, description }) => (
                      <label key={scope} className="mh-set-machine-choice">
                        <Checkbox
                          checked={pairingScopes.includes(scope)}
                          disabled={isCreatingPairingLink}
                          onCheckedChange={(checked) => togglePairingScope(scope, checked === true)}
                        />
                        <span>
                          <b>{m(title)}</b>
                          <span>{m(description)}</span>
                          {terminalSelected && scope === AuthTerminalOperateScope ? (
                            <span data-tone="you">
                              {gt`Terminal commands can read or change files within the server account’s permissions.`}
                            </span>
                          ) : null}
                          {relayAdminSelected && scope === AuthRelayConfigureScope ? (
                            <span data-tone="you">
                              {gt`This client can change who can issue pairing credentials.`}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    ),
                  )}
                </div>
              </fieldset>
              {selectedScopes.length === 0 ? (
                <p role="alert" className="mh-set-machine-problem">
                  <T>Select at least one permission.</T>
                </p>
              ) : selectedScopes.includes(AuthAccessWriteScope) ? (
                <p className="mh-set-machine-problem" data-tone="you">
                  <T>This client can create or revoke access for other devices.</T>
                </p>
              ) : null}
            </form>
          </DialogPanel>
          <DialogFooter variant="bare">
            <Button
              variant="outline"
              disabled={isCreatingPairingLink}
              onClick={() => handlePairingDialogOpenChange(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              form={fieldId}
              disabled={isCreatingPairingLink || selectedScopes.length === 0}
            >
              {isCreatingPairingLink ? gt`Creating…` : gt`Create link`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

type AdvertisedEndpointListRowProps = {
  endpoint: AdvertisedEndpoint;
  isDefault: boolean;
  onSetDefault: (endpoint: AdvertisedEndpoint) => void;
  onSetupTailscaleServe: (endpoint: AdvertisedEndpoint) => void;
  onDisableTailscaleServe: (endpoint: AdvertisedEndpoint) => void;
  isUpdatingTailscaleServe: boolean;
};

export function AdvertisedEndpointListRow({
  endpoint,
  isDefault,
  onSetDefault,
  onSetupTailscaleServe,
  onDisableTailscaleServe,
  isUpdatingTailscaleServe,
}: AdvertisedEndpointListRowProps) {
  const gt = useGT();
  const isAvailable = endpoint.status === "available";
  const needsTailscaleSetup = isTailscaleHttpsEndpoint(endpoint) && !isAvailable;
  const canDisableTailscaleServe = isTailscaleHttpsEndpoint(endpoint) && isAvailable;
  const m = useMessages();
  const remoteDenial = managedCapabilityDenial(usePrimaryManagedPolicy(), "remoteClients", m);
  return (
    <li className="mh-set-machine">
      <div className="mh-set-item">
        <div className="mh-set-item-body">
          <p className="mh-set-item-title">{endpoint.label}</p>
          {needsTailscaleSetup ? null : <p className="mh-set-item-note">{endpoint.httpBaseUrl}</p>}
          {isAvailable ? null : (
            <p className="mh-set-item-note">
              <T>Setup required</T>
            </p>
          )}
        </div>
        <div className="mh-set-item-end">
          {isDefault ? <span>{gt({ context: "default endpoint badge" })`Default`}</span> : null}
          {needsTailscaleSetup ? (
            <ManagedControl reason={remoteDenial}>
              <Button
                size="xs"
                variant="outline"
                onClick={() => onSetupTailscaleServe(endpoint)}
                disabled={isUpdatingTailscaleServe || remoteDenial !== undefined}
              >
                {isUpdatingTailscaleServe ? gt`Restarting…` : gt({ context: "verb" })`Setup`}
              </Button>
            </ManagedControl>
          ) : null}
          {canDisableTailscaleServe ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => onDisableTailscaleServe(endpoint)}
              disabled={isUpdatingTailscaleServe}
            >
              {isUpdatingTailscaleServe ? gt`Restarting…` : gt`Disable`}
            </Button>
          ) : null}
          {!needsTailscaleSetup && !isDefault ? (
            <Button size="xs" variant="outline" onClick={() => onSetDefault(endpoint)}>
              <T>Set as default</T>
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export function NetworkAccessDescription({
  endpoint,
  hiddenEndpointCount,
  expanded,
  onToggleExpanded,
  fallback,
}: {
  endpoint: AdvertisedEndpoint | null;
  hiddenEndpointCount: number;
  expanded: boolean;
  onToggleExpanded: () => void;
  fallback: ReactNode;
}) {
  const gt = useGT();
  if (!endpoint) {
    return fallback;
  }

  return (
    <>
      {gt`Reachable at ${{ url: endpoint.httpBaseUrl }}`}
      {hiddenEndpointCount > 0 ? (
        <>
          {" "}
          <button
            type="button"
            className="mh-set-machine-more"
            onClick={onToggleExpanded}
            aria-expanded={expanded}
          >
            {expanded
              ? gt`Hide addresses`
              : gt`${plural(
                  { count: hiddenEndpointCount },
                  {
                    one: part`${{ count: hiddenEndpointCount }} more address`,
                    other: part`${{ count: hiddenEndpointCount }} more addresses`,
                  },
                )}`}
            <ChevronRightIcon aria-hidden />
          </button>
        </>
      ) : null}
    </>
  );
}
