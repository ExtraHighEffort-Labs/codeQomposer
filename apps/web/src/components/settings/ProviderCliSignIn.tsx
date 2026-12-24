import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  isManagedDriverAllowed,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { createAgentTerminalSession, type AgentTerminalSession } from "./agentTerminalSession";
import { SettingsRow } from "./settingsLayout";

const AgentSetupTerminal = lazy(() => import("./AgentSetupTerminal"));

export function ProviderCliSignIn({
  environmentId,
  provider,
  readOnly,
  chatGptAction,
  switching = false,
  onCheckAgain,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
  readonly chatGptAction?: ReactNode;
  readonly switching?: boolean;
  readonly onCheckAgain: (() => void) | undefined;
}) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [session, setSession] = useState<AgentTerminalSession | null>(null);
  const setupQueueRef = useRef(Promise.resolve());
  const [failed, setFailed] = useState(false);
  if (readOnly || !canManage || !isManagedDriverAllowed(config?.managedPolicy, provider.driver)) {
    if (session) setSession(null);
    return (
      <SettingsRow
        title={gt`Sign-in`}
        description={gt`You can look at this provider here but not set it up.`}
      />
    );
  }
  const openTerminal = () => {
    const next = createAgentTerminalSession(environmentId, provider, config, "settings");
    setFailed(!next);
    setSession(next);
  };
  return (
    <>
      <SettingsRow
        title={gt`Sign-in`}
        description={
          !canOperate
            ? gt`This connection cannot control terminals.`
            : provider.driver === "muse"
              ? gt`Muse Code reports available models, but cannot confirm sign-in. Use the terminal to sign in on this environment.`
              : gt`Use ChatGPT or sign in to the Codex CLI with a device code.`
        }
        control={
          session === null ? (
            <div className="mh-set-agent-actions">
              {chatGptAction}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={switching || !canOperate || !config}
                onClick={openTerminal}
              >
                {provider.driver === "muse" ? gt`Sign in to Muse Code` : gt`Sign in with Codex CLI`}
              </Button>
            </div>
          ) : null
        }
      />
      {failed ? (
        <p role="alert">{gt`Check terminal access and the provider’s binary path.`}</p>
      ) : null}
      {session ? (
        <Suspense
          fallback={
            <p role="status" className="flex items-center gap-2">
              <Spinner size="sm" aria-hidden />
              <T>Preparing command...</T>
            </p>
          }
        >
          <AgentSetupTerminal
            session={session}
            setupQueueRef={setupQueueRef}
            onCommandFinished={() => onCheckAgain?.()}
            onClose={() => {
              setSession(null);
              onCheckAgain?.();
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
