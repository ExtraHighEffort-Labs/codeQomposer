import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  isProviderAvailable,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  CircleArrowUpIcon,
  DownloadIcon,
  HardDriveIcon,
  PackageIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";

import { ensureLocalApi } from "../../localApi";
import { installSummary, providerSetupGuide } from "../../onboarding/providerSetupGuide";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { describeRuntime, runtimeSnapshot, type RuntimeAction } from "./ProviderSetupSection.logic";
import { useFormattingLocale } from "~/i18n/I18nProvider";

interface ProviderSetupSectionProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider | undefined;
  readonly binaryPath?: string | undefined;
  readonly enabled: boolean;
  readonly readOnly: boolean;
  /** The name the user sees, such as "Antigravity" or "Claude Code". */
  readonly displayName: string;
  /** Runs a copy codeQomposer downloads, or one that is already on the computer. */
  readonly managedRuntime?: boolean;
}

/** Install and sign-in for a provider that reports it can install itself, as Antigravity does. */
export function ProviderSetupSection(props: ProviderSetupSectionProps) {
  const gt = useGT();
  const name = props.displayName;
  const unsupported =
    props.provider &&
    !isProviderAvailable(props.provider) &&
    providerSetupGuide(props.provider.driver)
      ? (props.provider.unavailableReason ?? null)
      : null;
  return (
    <section aria-label={gt`${{ name }} setup`} className="s2-b03" data-stage2="B03">
      {props.readOnly ? (
        <SettingsRow
          title={gt`Sign-in`}
          description={gt`You can look at this provider here but not set it up.`}
        />
      ) : unsupported !== null ? (
        <SettingsRow title={gt`Not supported here`} description={unsupported} />
      ) : props.provider?.setup === undefined ? (
        <SettingsRow
          title={gt`Sign-in`}
          description={gt`Update codeQomposer on ${{ environment: props.environmentLabel }} to install and sign in to ${{ name }} here.`}
        />
      ) : (
        <ProviderSetupActions
          key={`${props.environmentId}:${props.instanceId}`}
          environmentId={props.environmentId}
          environmentLabel={props.environmentLabel}
          instanceId={props.instanceId}
          provider={props.provider}
          binaryPath={props.binaryPath}
          enabled={props.enabled}
          name={name}
          managedRuntime={props.managedRuntime ?? false}
        />
      )}
    </section>
  );
}

function ProviderSetupActions({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  enabled,
  binaryPath,
  name,
  managedRuntime,
}: Pick<
  ProviderSetupSectionProps,
  "environmentId" | "environmentLabel" | "instanceId" | "enabled" | "binaryPath"
> & {
  readonly provider: ServerProvider;
  readonly name: string;
  readonly managedRuntime: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const uid = useId();
  const guide = providerSetupGuide(provider.driver);
  const megabytes = new Intl.NumberFormat(useFormattingLocale(), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const target = { environmentId, input: { instanceId } };
  const authQuery = useEnvironmentQuery(serverEnvironment.providerAuthState(target), useMessages());
  const installQuery = useEnvironmentQuery(
    serverEnvironment.providerInstallState(target),
    useMessages(),
  );
  const auth = authQuery.data;
  const installation = installQuery.data;
  const commandOptions = { reportFailure: false, reportDefect: false };
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, commandOptions);
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, commandOptions);
  const removeInstall = useAtomCommand(
    serverEnvironment.removeProviderInstallation,
    commandOptions,
  );
  const [pendingLabel, setPendingLabel] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const authActive =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const installActive =
    installation?.phase === "downloading" ||
    installation?.phase === "extracting" ||
    installation?.phase === "verifying";
  const usesCustomBinary = Boolean(binaryPath?.trim());
  const installed =
    provider.installed || (!usesCustomBinary && installation?.installedVersion != null);
  const runtime = describeRuntime({
    installation,
    providerInstalled: provider.installed,
    providerVersion: provider.installedVersion ?? provider.version,
    canInstall: provider.setup?.canInstall === true,
    binaryPath,
    managedRuntime,
  });
  const snapshot = runtimeSnapshot(installation, runtime);
  // A confirmation resolves later; it compares against the runtime as it is then, not as it was.
  const latestSnapshot = useRef(snapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a confirmation that resolves later reads the newest runtime state
  useLayoutEffect(() => {
    latestSnapshot.current = snapshot;
  });
  // The path below can be fine while other parts are missing, which this install adds.
  const offersInstall =
    !usesCustomBinary ||
    runtime.actions.some(({ id, unavailable }) => id !== "remove" && unavailable === null);
  const queryError = authQuery.error ?? installQuery.error;
  const actionsDisabled = pendingLabel !== null || confirming || queryError !== null;
  // A setup of several parts names the one it is on.
  const installPart = guide !== null && installActive ? installation.message : null;
  const installationStatusMessage =
    installation === null
      ? gt`Checking ${{ name }}.`
      : installPart !== null &&
          (installation.phase !== "downloading" || installation.totalBytes === null)
        ? installPart
        : installation?.phase === "downloading"
          ? installation.totalBytes === null
            ? gt`Downloading ${{ downloaded: megabytes.format(installation.downloadedBytes / 1_000_000) }} MB.`
            : gt`Downloading ${{ downloaded: megabytes.format(installation.downloadedBytes / 1_000_000) }} MB of ${{ total: megabytes.format(installation.totalBytes / 1_000_000) }} MB.`
          : installation?.phase === "extracting"
            ? gt`Unpacking ${{ name }}.`
            : installation?.phase === "verifying"
              ? gt`Checking ${{ name }}.`
              : installed
                ? gt`Installed.`
                : guide !== null && offersInstall
                  ? m(installSummary(guide, installation))
                  : usesCustomBinary
                    ? enabled
                      ? gt`Nothing to run at the binary path below.`
                      : gt`Turn the provider on to check its binary path.`
                    : installation?.totalBytes
                      ? gt`${{ size: Math.ceil(installation.totalBytes / 1_000_000) }} MB download.`
                      : gt`Not installed.`;
  const sizeText = installation?.totalBytes
    ? gt`About ${{ size: Math.ceil(installation.totalBytes / 1_000_000) }} MB.`
    : "";
  const keeps = gt`Your sign-in, settings and conversations are kept.`;

  async function runCommand<A, E>(
    label: string,
    request: () => Promise<AtomCommandResult<A, E>>,
  ): Promise<boolean> {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPendingLabel(label);
    setError(null);
    const settled = await settlePromise(request);
    pendingRef.current = false;
    setPendingLabel(null);
    if (settled._tag === "Failure") {
      setError(gt`Setup did not finish. Try again.`);
      return false;
    }
    const result = settled.value;
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt`Setup did not finish. Try again.`,
        );
      }
      return false;
    }
    return true;
  }

  /** Every download, update, repair or removal asks first, and a stale answer changes nothing. */
  async function confirmThen(question: string, destructive: boolean, run: () => Promise<void>) {
    if (pendingRef.current || confirming) return;
    const asked = snapshot;
    setConfirming(true);
    setError(null);
    const confirmed = await ensureLocalApi().dialogs.confirm(question, {
      variant: destructive ? "destructive" : "default",
    });
    setConfirming(false);
    if (!confirmed) return;
    if (latestSnapshot.current !== asked) {
      setError(gt`This runtime changed while the question was open. Review it and try again.`);
      return;
    }
    await run();
  }

  const actionLabel = (action: RuntimeAction) =>
    action === "update"
      ? gt`Update ${{ name }}`
      : action === "repair"
        ? gt`Reinstall ${{ name }}`
        : action === "retry"
          ? gt`Retry installation`
          : action === "remove"
            ? gt`Remove downloaded runtime`
            : installed
              ? gt`Install managed runtime`
              : gt`Install ${{ name }}`;
  const actionIcon = (action: RuntimeAction) =>
    action === "update" ? (
      <CircleArrowUpIcon aria-hidden />
    ) : action === "repair" ? (
      <WrenchIcon aria-hidden />
    ) : action === "remove" ? (
      <Trash2Icon aria-hidden />
    ) : (
      <DownloadIcon aria-hidden />
    );
  const question = (action: RuntimeAction) =>
    action === "update"
      ? gt`Update the ${{ name }} runtime on ${{ environment: environmentLabel }} from ${{ from: runtime.version ?? gt`the current version` }} to ${{ to: runtime.latest ?? gt`the latest version` }}? Only this runtime changes. The codeQomposer app and your other providers stay as they are. ${{ keeps }}`
      : action === "repair"
        ? gt`Download a fresh copy of ${{ name }} ${{ version: runtime.version ?? "" }} to ${{ environment: environmentLabel }} and replace the current files? ${{ keeps }}`
        : action === "remove"
          ? gt`Remove the downloaded ${{ name }} runtime from ${{ environment: environmentLabel }}? Your sign-in and conversations are kept.`
          : managedRuntime
            ? guide !== null
              ? gt`Install ${{ name }} on ${{ environment: environmentLabel }}? ${{ installs: m(installSummary(guide, installation)) }} ${{ keeps }}`
              : gt`Download ${{ name }} to ${{ environment: environmentLabel }}? ${{ size: sizeText }} Nothing changes until it finishes. ${{ keeps }}`
            : gt`Install ${{ name }} on ${{ environment: environmentLabel }}? codeQomposer runs the official installer there. ${{ keeps }}`;
  const runAction = (action: RuntimeAction) =>
    void confirmThen(question(action), action === "remove", async () => {
      if (action === "remove") {
        await runCommand(gt`Removing runtime`, () => removeInstall(target));
        return;
      }
      await runCommand(gt`Starting installation`, () => startInstall(target));
    });
  const unavailableText = (reason: "separate" | "cannot-install") =>
    reason === "separate"
      ? gt`codeQomposer did not install this copy, so it cannot remove it. Uninstall it the way it was installed.`
      : gt`It cannot be installed from here. Set a binary path below, or use another environment.`;

  return (
    <SettingsGroup>
      <div>
        <p className="sr-only" role="status">
          {pendingLabel ? `${pendingLabel}.` : null}
        </p>
        <SettingsRow
          title={managedRuntime ? gt`${{ name }} runtime` : gt`${{ name }} CLI`}
          description={
            usesCustomBinary
              ? gt`This provider runs the binary path below.`
              : managedRuntime
                ? gt`The program codeQomposer downloads and runs for this provider.`
                : gt`The program codeQomposer runs for this provider.`
          }
          status={
            <>
              <p className="s2-b03-source">
                {managedRuntime &&
                (runtime.source === "managed" || runtime.source === "separate") ? (
                  <span className="s2-b03-pill">
                    {runtime.source === "managed" ? (
                      <PackageIcon aria-hidden />
                    ) : (
                      <HardDriveIcon aria-hidden />
                    )}
                    {runtime.source === "managed"
                      ? gt`Downloaded by codeQomposer`
                      : gt`Installed separately`}
                  </span>
                ) : null}
                {runtime.version ? (
                  <span>
                    <T>
                      Version <Var>{runtime.version}</Var>
                    </T>
                    {runtime.latest ? (
                      <span className="s2-b03-quiet">
                        {" · "}
                        {gt`${{ version: runtime.latest }} available`}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </p>
              {runtime.path ? <code className="s2-b03-path">{runtime.path}</code> : null}
              <p role="status" className="tabular-nums">
                {installationStatusMessage}
              </p>
              {installation?.phase === "downloading" &&
              installation.totalBytes !== null &&
              installation.totalBytes > 0 ? (
                <progress
                  aria-label={gt`${{ name }} download`}
                  className="mh-set-agent-progress"
                  value={installation.downloadedBytes}
                  max={installation.totalBytes}
                />
              ) : null}
              {(!installActive || installPart !== null) &&
              installation?.message &&
              installation.message !== installationStatusMessage ? (
                <p className="[overflow-wrap:anywhere]">{installation.message}</p>
              ) : null}
            </>
          }
          control={
            <div className="s2-b03-actions">
              {installActive && installation.operationId ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={actionsDisabled}
                  onClick={() => {
                    const operationId = installation.operationId;
                    if (!operationId) return;
                    void runCommand(gt`Cancelling installation`, () =>
                      cancelInstall({ environmentId, input: { instanceId, operationId } }),
                    );
                  }}
                >
                  <T>Cancel installation</T>
                </Button>
              ) : null}
              {runtime.actions.map(({ id, unavailable }) => {
                const reasonId = `${uid}-${id}-why`;
                return (
                  <div key={id} className="s2-b03-action">
                    <Button
                      size="sm"
                      variant={id === "remove" ? "ghost-destructive" : "outline"}
                      aria-haspopup="dialog"
                      aria-describedby={unavailable ? reasonId : undefined}
                      disabled={unavailable !== null || actionsDisabled || authActive}
                      onClick={() => runAction(id)}
                    >
                      {actionIcon(id)}
                      {actionLabel(id)}
                    </Button>
                    {unavailable ? (
                      <p id={reasonId} className="s2-b03-why">
                        {unavailableText(unavailable)}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          }
        />
      </div>

      <ProviderAuthenticationSection
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={instanceId}
        provider={provider}
        readOnly={false}
      />

      {error || queryError ? (
        <div className="mh-set-agent-signin">
          <p role="alert" className="mh-set-agent-problem [overflow-wrap:anywhere]">
            {error ?? queryError}
          </p>
          {queryError ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                authQuery.refresh();
                installQuery.refresh();
              }}
            >
              <T>Retry setup status</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </SettingsGroup>
  );
}
