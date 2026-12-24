/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in MachineInvite.css. */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Link } from "@tanstack/react-router";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  type AuthGrantScope,
  AuthOrchestrationReadScope,
  type AuthPairingCredentialResult,
  AuthRelayConfigureScope,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
} from "@t3tools/contracts";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, PlusIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNowSecond } from "../../hooks/useNowSecond";
import { useClientSettings } from "../../hooks/useSettings";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { authEnvironment } from "../../state/auth";
import { desktopNetworkAccessStateAtom } from "../../state/desktopNetworkAccess";
import { useManagedPolicy } from "../../state/managedPolicy";
import { useEnvironmentQuery } from "../../state/query";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatExpiresInLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import {
  endpointShareHint,
  formatAccessTimestamp,
  isHostedAppPairingUrl,
  togglePairingScopeSelection,
} from "../settings/ConnectionsSettings.logic";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogClose, DialogPortal, DialogTrigger } from "../ui/dialog";
import { Input } from "../ui/input";
import { QRCodeSvg } from "../ui/qr-code";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import {
  buildMachineInviteUrl,
  defaultInviteScopes,
  type MachineInviteRoute,
  type MachineInviteRouteKind,
  resolveMachineInviteRoutes,
  selectMachineInviteRoute,
} from "./MachineInvite.logic";
import type { Machine } from "./types";
import "./MachineInvite.css";

function InviteExpiry({ expiresAtIso }: { readonly expiresAtIso: string }) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = useNowSecond();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const expired = new Date(expiresAtIso).getTime() <= nowMs;
  return (
    <div className="mc-inv-meta" data-expired={expired ? "" : undefined}>
      <strong>{formatExpiresInLabel(expiresAtIso, nowMs, m)}</strong>
      <span>{gt`Until ${{ time: formatAccessTimestamp(expiresAtIso, timestampFormat) }}`}</span>
    </div>
  );
}

type InviteHost = Pick<Machine, "id" | "label" | "environment" | "primary" | "connected">;

function MachineInviteInner({ machine }: { readonly machine: InviteHost }) {
  const gt = useGT();
  const m = useMessages();
  const fieldId = useId();
  const canWriteAccess = useEnvironmentScope(machine.id, AuthAccessWriteScope);
  const canMaintain = useEnvironmentScope(machine.id, AuthEnvironmentMaintainScope);
  const pairingDenial = managedCapabilityDenial(useManagedPolicy(machine.id), "remoteClients", m);
  const sessionState = useEnvironmentSessionState(machine.id);
  const delegatableScopes = sessionState.data?.authenticated
    ? (sessionState.data.permissions ?? sessionState.data.scopes ?? [])
    : [];
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const defaultEndpointKey = useUiStateStore((state) => state.defaultAdvertisedEndpointKey);
  const desktopBridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const canManageLocalBackend =
    machine.primary && !isLocalEnvironmentDisabled() && canMaintain && desktopBridge !== undefined;

  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<ReadonlyArray<AuthGrantScope>>(() => [
    ...AuthStandardClientScopes,
  ]);
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<AuthPairingCredentialResult | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [failedCopyValue, setFailedCopyValue] = useState<string | null>(null);
  const [copiedKind, setCopiedKind] = useState<"link" | "code" | null>(null);
  const sessionRef = useRef(0);

  const desktopNetworkAccess = useEnvironmentQuery(
    open && canManageLocalBackend ? desktopNetworkAccessStateAtom : null,
    m,
  );
  const canCopyToClipboard =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    navigator.clipboard?.writeText != null;
  const { copyToClipboard, isCopied } = useCopyToClipboard<{
    readonly value: string;
    readonly kind: "code" | "link";
  }>({
    onCopy: ({ kind }) => {
      setCopiedKind(kind);
    },
    onError: (_error, { value }) => {
      setCopiedKind(null);
      setFailedCopyValue(value);
    },
  });

  if (!machine.connected || !canWriteAccess || pairingDenial !== undefined) {
    return null;
  }

  const routes = resolveMachineInviteRoutes({
    isPrimary: machine.primary,
    hasDesktopBridge: desktopBridge !== undefined,
    targetTag: machine.environment.entry.target._tag,
    displayUrl: machine.environment.displayUrl,
    directEndpoints: machine.environment.serverConfig?.directEndpoints,
    desktopNetworkAccess: desktopNetworkAccess.data
      ? {
          mode: desktopNetworkAccess.data.serverExposureState.mode,
          endpointUrl: desktopNetworkAccess.data.serverExposureState.endpointUrl,
          advertisedEndpoints: desktopNetworkAccess.data.advertisedEndpoints,
        }
      : null,
    currentHref: typeof window === "undefined" ? null : window.location.href,
  });
  const selectedRoute = selectMachineInviteRoute(routes, selectedRouteId, defaultEndpointKey);
  const selectedScopes = scopes.filter((scope) => delegatableScopes.includes(scope));
  const terminalSelected = selectedScopes.includes(AuthTerminalOperateScope);
  const relayAdminSelected = selectedScopes.includes(AuthRelayConfigureScope);

  const resetDialog = () => {
    sessionRef.current += 1;
    setLabel("");
    setScopes(defaultInviteScopes(delegatableScopes));
    setIsCreating(false);
    setCreateError(null);
    setCreated(null);
    setSelectedRouteId(null);
    setFailedCopyValue(null);
    setCopiedKind(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen && created === null) {
      setScopes(defaultInviteScopes(delegatableScopes));
      setCreateError(null);
      setFailedCopyValue(null);
    } else if (!nextOpen) {
      resetDialog();
    }
  };

  const handleCreate = async () => {
    const targetEnvironmentId = machine.id;
    if (
      !open ||
      created !== null ||
      isCreating ||
      selectedScopes.length === 0 ||
      !readEnvironmentScope(targetEnvironmentId, AuthAccessWriteScope) ||
      !selectedScopes.every((scope) => readEnvironmentScope(targetEnvironmentId, scope))
    ) {
      return;
    }
    const currentSession = sessionRef.current;
    setIsCreating(true);
    setCreateError(null);
    const trimmedLabel = label.trim();
    const result = await createPairingCredential({
      environmentId: targetEnvironmentId,
      input: { ...(trimmedLabel ? { label: trimmedLabel } : {}), scopes: selectedScopes },
    });
    if (currentSession !== sessionRef.current) return;
    if (result._tag === "Success") {
      setCreated(result.value);
      setFailedCopyValue(null);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setCreateError(
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`No link was made. Try again.`,
      );
    }
    setIsCreating(false);
  };

  const routeKindLabel = (kind: MachineInviteRouteKind) => {
    switch (kind) {
      case "tailscale":
        return gt`Tailscale`;
      case "lan":
        return gt`LAN`;
      case "private":
        return gt`Private network`;
      case "public":
        return gt`Public`;
    }
  };

  const routeDetail = (route: MachineInviteRoute, url: string | null) => {
    if (route.advertisedEndpoint && url) {
      return endpointShareHint(route.advertisedEndpoint, url, m);
    }
    switch (route.kind) {
      case "tailscale":
        return gt`Devices on your Tailscale network`;
      case "lan":
        return gt`Devices on the same network`;
      case "private":
        return gt`Devices on your private network`;
      case "public":
        return gt`Reachable from anywhere`;
    }
  };

  const inviteUrl =
    created && selectedRoute ? buildMachineInviteUrl(selectedRoute, created.credential) : null;
  const createdExpiresAtIso = created ? DateTime.formatIso(created.expiresAt) : null;
  const isHostedLink = inviteUrl !== null && isHostedAppPairingUrl(inviteUrl);
  const copyTargetValue = failedCopyValue ?? inviteUrl ?? created?.credential ?? "";
  const isFailedCopyUrl =
    failedCopyValue !== null && created !== null && failedCopyValue !== created.credential;
  const showUrlLabel = failedCopyValue !== null ? isFailedCopyUrl : inviteUrl !== null;

  const noRouteGuidance = (
    <div className="mc-inv-callout">
      <p>
        {gt`No reachable Tailscale or LAN address is ready for ${{ machine: machine.label }}. Open Sharing and access to enable network access or Tailscale HTTPS.`}
      </p>
      <Link
        to="/settings/connections"
        search={{ machine: machine.id, view: "access" }}
        hash="browser-access"
        className="mc-inv-callout-link"
        onClick={() => handleOpenChange(false)}
      >
        <T>Open Sharing and access</T>
        <ArrowRightIcon aria-hidden size={14} />
      </Link>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <button type="button" data-mc-button="" className="mc-inv-trigger">
            <PlusIcon aria-hidden size={14} />
            <T>Create link</T>
          </button>
        }
      />
      <DialogPortal>
        <div className="mc-inv-portal" data-mc-invite-portal="">
          <DialogPrimitive.Backdrop className="mc-inv-backdrop" />
          <DialogPrimitive.Viewport className="mc-inv-viewport">
            <DialogPrimitive.Popup className="mc-inv-popup">
              <div className="mc-inv-header">
                <DialogPrimitive.Title className="mc-inv-title">
                  {created
                    ? gt`One-use invite ready`
                    : gt`Create link for ${{ machine: machine.label }}`}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="mc-inv-desc">
                  {created
                    ? gt`Share once. Closing this dialog clears the code from this browser.`
                    : gt`A pairing link lets one device or app connect to this environment. It works once.`}
                </DialogPrimitive.Description>
                <DialogClose
                  aria-label={gt({ context: "button, closes the dialog" })`Close`}
                  render={<button type="button" className="mc-inv-close" />}
                >
                  <XIcon aria-hidden size={16} />
                </DialogClose>
              </div>

              {created === null ? (
                <>
                  <form
                    id={fieldId}
                    className="mc-inv-body"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleCreate();
                    }}
                  >
                    {routes.length === 0 ? noRouteGuidance : null}
                    <div className="mc-inv-field">
                      <label htmlFor={`${fieldId}-name`} className="mc-inv-label">
                        <T>Name (optional)</T>
                      </label>
                      <Input
                        id={`${fieldId}-name`}
                        aria-describedby={`${fieldId}-name-help`}
                        value={label}
                        onChange={(event) => setLabel(event.target.value)}
                        placeholder={gt`e.g. Living room iPad`}
                        disabled={isCreating}
                        autoFocus
                      />
                      <p id={`${fieldId}-name-help`} className="mc-inv-help">
                        <T>What to call it in the list of clients.</T>
                      </p>
                    </div>
                    <fieldset
                      className="mc-inv-field"
                      aria-describedby={`${fieldId}-permissions-help`}
                    >
                      <legend className="mc-inv-label">
                        <T>Permissions</T>
                      </legend>
                      <div className="mc-inv-presets">
                        <p id={`${fieldId}-permissions-help`} className="mc-inv-help">
                          <T>What the paired client may do.</T>
                        </p>
                        <div className="mc-inv-preset-actions">
                          <button
                            type="button"
                            className="mc-inv-btn"
                            data-size="sm"
                            disabled={isCreating}
                            onClick={() =>
                              setScopes(
                                [
                                  AuthOrchestrationReadScope,
                                  AuthFilesystemReadScope,
                                  AuthDiagnosticsReadScope,
                                  AuthTerminalReadScope,
                                ].filter((scope) => delegatableScopes.includes(scope)),
                              )
                            }
                          >
                            <T>Read only</T>
                          </button>
                          <button
                            type="button"
                            className="mc-inv-btn"
                            data-size="sm"
                            disabled={isCreating}
                            onClick={() => setScopes(defaultInviteScopes(delegatableScopes))}
                          >
                            {gt({ context: "standard permission preset" })`Standard`}
                          </button>
                        </div>
                      </div>
                      <div className="mc-inv-choices">
                        {AUTH_SCOPE_OPTIONS.filter(({ scope }) =>
                          delegatableScopes.includes(scope),
                        ).map(({ scope, title, description }) => (
                          <label key={scope} className="mc-inv-choice">
                            <Checkbox
                              checked={scopes.includes(scope)}
                              disabled={isCreating}
                              onCheckedChange={(checked) =>
                                setScopes((current) =>
                                  togglePairingScopeSelection(current, scope, checked === true),
                                )
                              }
                            />
                            <span className="mc-inv-choice-text">
                              <b>{m(title)}</b>
                              <span>{m(description)}</span>
                              {terminalSelected && scope === AuthTerminalOperateScope ? (
                                <span className="mc-inv-caution">
                                  {gt`Terminal commands can read or change files within the server account’s permissions.`}
                                </span>
                              ) : null}
                              {relayAdminSelected && scope === AuthRelayConfigureScope ? (
                                <span className="mc-inv-caution">
                                  {gt`This client can change who can issue pairing credentials.`}
                                </span>
                              ) : null}
                            </span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    {selectedScopes.length === 0 ? (
                      <p role="alert" className="mc-inv-problem">
                        <T>Select at least one permission.</T>
                      </p>
                    ) : selectedScopes.includes(AuthAccessWriteScope) ? (
                      <p className="mc-inv-problem" data-tone="amber">
                        <T>This client can create or revoke access for other devices.</T>
                      </p>
                    ) : null}
                    {createError ? (
                      <p role="alert" className="mc-inv-problem">
                        {createError}
                      </p>
                    ) : null}
                  </form>
                  <div className="mc-inv-footer">
                    <button
                      type="button"
                      className="mc-inv-btn"
                      data-variant="ghost"
                      disabled={isCreating}
                      onClick={() => handleOpenChange(false)}
                    >
                      <T>Cancel</T>
                    </button>
                    <button
                      type="submit"
                      form={fieldId}
                      className="mc-inv-btn"
                      data-variant="primary"
                      disabled={isCreating || selectedScopes.length === 0}
                    >
                      {isCreating ? gt`Creating…` : gt`Create link`}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="mc-inv-body">
                    {createdExpiresAtIso ? (
                      <InviteExpiry expiresAtIso={createdExpiresAtIso} />
                    ) : null}
                    {routes.length === 0 ? noRouteGuidance : null}
                    {routes.length > 1 ? (
                      <div className="mc-inv-field">
                        <p id={`${fieldId}-reach`} className="mc-inv-label">
                          <T>Reach this machine via</T>
                        </p>
                        <RadioGroup
                          aria-labelledby={`${fieldId}-reach`}
                          value={selectedRoute?.id ?? ""}
                          onValueChange={(next) => {
                            setSelectedRouteId(String(next));
                            setFailedCopyValue(null);
                            setCopiedKind(null);
                          }}
                        >
                          {routes.map((route) => {
                            const optionUrl = buildMachineInviteUrl(route, created.credential);
                            return (
                              <label key={route.id} className="mc-inv-choice">
                                <Radio value={route.id} />
                                <span className="mc-inv-choice-text">
                                  <b>
                                    <span className="mc-inv-route-badge" data-kind={route.kind}>
                                      {routeKindLabel(route.kind)}
                                    </span>
                                    <span>{route.label ?? route.hostLabel}</span>
                                  </b>
                                  <span className="mc-inv-host">{route.hostLabel}</span>
                                  <span>{routeDetail(route, optionUrl)}</span>
                                </span>
                              </label>
                            );
                          })}
                        </RadioGroup>
                      </div>
                    ) : selectedRoute ? (
                      <div className="mc-inv-meta">
                        <span className="mc-inv-route-badge" data-kind={selectedRoute.kind}>
                          {routeKindLabel(selectedRoute.kind)}
                        </span>
                        <span className="mc-inv-host">{selectedRoute.hostLabel}</span>
                        {isHostedLink ? <span>{routeDetail(selectedRoute, inviteUrl)}</span> : null}
                      </div>
                    ) : null}

                    <div className="mc-inv-share">
                      <div className="mc-inv-share-main">
                        <code data-broadcast-private className="mc-inv-code">
                          {inviteUrl ?? created.credential}
                        </code>
                        {!canCopyToClipboard || failedCopyValue !== null ? (
                          <div className="mc-inv-field">
                            <p role="alert" className="mc-inv-help">
                              {failedCopyValue !== null
                                ? isFailedCopyUrl
                                  ? gt`Could not copy the pairing link. Select and copy it below.`
                                  : gt`Could not copy the pairing code. Select and copy it below.`
                                : gt`This browser cannot copy for you. Select and copy the value below.`}
                            </p>
                            <Textarea
                              readOnly
                              data-broadcast-field
                              value={copyTargetValue}
                              aria-label={showUrlLabel ? gt`Pairing link` : gt`Pairing code`}
                              rows={showUrlLabel ? 3 : 2}
                              onFocus={(event) => event.currentTarget.select()}
                              onClick={(event) => event.currentTarget.select()}
                            />
                          </div>
                        ) : null}
                        <div className="mc-inv-actions">
                          {inviteUrl && canCopyToClipboard ? (
                            <button
                              type="button"
                              className="mc-inv-btn"
                              data-variant="primary"
                              autoFocus
                              onClick={() =>
                                copyToClipboard(inviteUrl, { value: inviteUrl, kind: "link" })
                              }
                            >
                              {isCopied && copiedKind === "link" ? gt`Copied` : gt`Copy link`}
                            </button>
                          ) : null}
                          {canCopyToClipboard ? (
                            <button
                              type="button"
                              className="mc-inv-btn"
                              data-variant={inviteUrl ? undefined : "primary"}
                              autoFocus={inviteUrl === null}
                              onClick={() =>
                                copyToClipboard(created.credential, {
                                  value: created.credential,
                                  kind: "code",
                                })
                              }
                            >
                              {isCopied && copiedKind === "code"
                                ? gt`Copied`
                                : inviteUrl
                                  ? gt`Copy code only`
                                  : gt`Copy code`}
                            </button>
                          ) : null}
                        </div>
                      </div>
                      {inviteUrl ? (
                        <div className="mc-inv-qr">
                          <QRCodeSvg
                            value={inviteUrl}
                            size={148}
                            level="M"
                            marginSize={1}
                            title={gt`Pairing link. Scan to open on another device`}
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <div className="mc-inv-footer" key="created">
                    <button
                      type="button"
                      className="mc-inv-btn"
                      data-variant="ghost"
                      onClick={resetDialog}
                    >
                      <T>Create another</T>
                    </button>
                    <button
                      type="button"
                      className="mc-inv-btn"
                      data-variant="primary"
                      autoFocus={!canCopyToClipboard}
                      onClick={() => handleOpenChange(false)}
                    >
                      <T>Done</T>
                    </button>
                  </div>
                </>
              )}
            </DialogPrimitive.Popup>
          </DialogPrimitive.Viewport>
        </div>
      </DialogPortal>
    </Dialog>
  );
}

export function MachineInvite({ machine }: { readonly machine: InviteHost }) {
  return <MachineInviteInner key={machine.id} machine={machine} />;
}
