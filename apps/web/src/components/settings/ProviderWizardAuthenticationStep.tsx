import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { lazy, Suspense, useRef } from "react";

import { getOnboardingProviderState } from "../../onboarding/providerReadiness.logic";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { WizardFooter, WizardPanel } from "../ui/wizard";
import { createCodexDeviceSession } from "./agentTerminalSession";
import { SignInStage } from "./AddProviderWizard";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { ProviderSetupSection } from "./ProviderSetupSection";
import { describeSignIn } from "./ProviderSetupSection.logic";
import { SettingsGroup } from "./SettingsGroup";

const AgentSetupTerminal = lazy(() => import("./AgentSetupTerminal"));

export function CodexDeviceSignInStep({
  environmentId,
  environmentLabel,
  instanceId,
  expectedConfig,
  onFinish,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly expectedConfig: Record<string, unknown>;
  readonly onFinish: () => void;
}) {
  const gt = useGT();
  const setupQueueRef = useRef(Promise.resolve());
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const provider = useAtomValue(providersIgnoringCheckedAtAtom(environmentId), (providers) =>
    providers.find(
      (candidate) => candidate.instanceId === instanceId && candidate.driver === "codex",
    ),
  );
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const refresh = useAtomCommand(serverEnvironment.refreshProviders);
  const check = () => {
    if (canRefresh) void refresh({ environmentId, input: { instanceId } });
  };
  const state = getOnboardingProviderState(provider);
  const signedIn = provider?.auth.status === "authenticated";
  const session =
    provider && canManage && canOperate
      ? createCodexDeviceSession(environmentId, provider, config, expectedConfig)
      : null;
  // A server that installs and signs in to the CLI itself needs no terminal.
  if (canManage && provider?.setup?.canAuthenticate) {
    return (
      <ProviderWizardAuthenticationStep
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={instanceId}
        onFinish={onFinish}
      />
    );
  }
  const checkAgain = canRefresh ? (
    <Button type="button" size="sm" variant="outline" onClick={check}>
      <T>Check again</T>
    </Button>
  ) : null;
  const status: { tone: "busy" | "good" | "bad" | null; text: string } = signedIn
    ? { tone: "good", text: gt`Signed in to Codex.` }
    : !canManage || !canOperate
      ? { tone: "bad", text: gt`This connection cannot set up the Codex CLI.` }
      : state === "checking" || !config?.settings.providerInstances[instanceId]
        ? { tone: "busy", text: gt`Checking your Codex CLI...` }
        : state === "install"
          ? { tone: "bad", text: gt`Install the Codex CLI on this machine, then check again.` }
          : session
            ? {
                tone: null,
                text: gt`Use a device code to sign in to ${{ name: provider?.displayName || instanceId }}.`,
              }
            : {
                tone: "bad",
                text: gt`Check this provider’s profile and binary path in Settings before signing in.`,
              };
  return (
    <>
      <WizardPanel>
        <div className="s2-b02">
          {session ? (
            <>
              <p role="status" className="text-sm">
                {status.text}
              </p>
              <Suspense
                fallback={
                  <p role="status" className="flex items-center gap-2 text-sm">
                    <Spinner size="sm" aria-hidden />
                    <T>Preparing command...</T>
                  </p>
                }
              >
                <AgentSetupTerminal
                  session={session}
                  setupQueueRef={setupQueueRef}
                  onCommandFinished={check}
                  onClose={() => {
                    check();
                    onFinish();
                  }}
                />
              </Suspense>
              {!signedIn && checkAgain ? <div>{checkAgain}</div> : null}
            </>
          ) : (
            <SignInStage tone={status.tone ?? "bad"} title={status.text}>
              {status.tone === "bad" && canManage && canOperate ? checkAgain : null}
            </SignInStage>
          )}
        </div>
      </WizardPanel>
      <WizardFooter
        leading={
          signedIn ? undefined : (
            <Button type="button" size="sm" variant="ghost-muted" onClick={onFinish}>
              <T>Skip for now</T>
            </Button>
          )
        }
      >
        {signedIn ? (
          <Button type="button" size="sm" variant="you" onClick={onFinish}>
            <T>Done</T>
          </Button>
        ) : null}
      </WizardFooter>
    </>
  );
}

export function ProviderWizardAuthenticationStep({
  environmentId,
  environmentLabel,
  instanceId,
  onFinish,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly onFinish: () => void;
}) {
  const gt = useGT();
  const provider = useAtomValue(providersIgnoringCheckedAtAtom(environmentId), (providers) =>
    providers.find((candidate) => candidate.instanceId === instanceId),
  );
  const query = useEnvironmentQuery(
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } }),
    useMessages(),
  );
  const { active, signedIn } = describeSignIn(provider, query.data);

  return (
    <>
      <WizardPanel>
        <div className="mh-set-agent-form s2-b02">
          {!provider ? (
            query.error ? (
              <SignInStage tone="bad" title={gt`Couldn’t check sign-in`}>
                <p className="[overflow-wrap:anywhere]">{query.error}</p>
                <Button type="button" size="sm" variant="outline" onClick={query.refresh}>
                  <T>Try again</T>
                </Button>
              </SignInStage>
            ) : (
              <SignInStage tone="busy" title={gt`Looking for ways to sign in…`} />
            )
          ) : provider.setup?.canInstall ? (
            // Installs the provider's CLI first when it is missing, then signs in.
            <div className="s2-b02-card" data-tone={signedIn ? "good" : undefined}>
              <SettingsGroup variant="plain">
                <ProviderSetupSection
                  environmentId={environmentId}
                  environmentLabel={environmentLabel}
                  instanceId={instanceId}
                  provider={provider}
                  enabled={provider.enabled}
                  readOnly={false}
                  displayName={provider.displayName ?? provider.driver}
                />
              </SettingsGroup>
            </div>
          ) : (
            <ProviderAuthenticationSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={provider}
              readOnly={false}
              presentation="wizard"
            />
          )}
        </div>
      </WizardPanel>
      <WizardFooter
        leading={
          signedIn ? undefined : (
            <Button size="sm" variant="ghost-muted" disabled={active} onClick={onFinish}>
              <T>Skip for now</T>
            </Button>
          )
        }
      >
        {signedIn ? (
          <Button size="sm" variant="you" disabled={active} onClick={onFinish}>
            <T>Done</T>
          </Button>
        ) : null}
      </WizardFooter>
    </>
  );
}
