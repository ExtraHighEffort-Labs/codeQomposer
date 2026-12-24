import type { ServerProvider } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { LogInIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { CommandBlock } from "../CommandBlock";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { hintParts } from "./SourceControlSettings.logic";

type ProviderAuthTarget = Parameters<typeof serverEnvironment.providerAuthState>[0];

/** A server message, with what it puts in backticks shown as code. */
export function ProviderMessage({ message }: { readonly message: string }) {
  return hintParts(message).map((part) =>
    part.kind === "command" ? <code key={part.at}>{part.value}</code> : part.value,
  );
}

/** The command a server message asks the reader to run, ready to copy. */
export function ProviderMessageCommand({ message }: { readonly message: string }) {
  const command = /\brun `([^`\n]+)`/iu.exec(message)?.[1];
  return command === undefined ? null : <CommandBlock command={command} />;
}

/** Why a provider is not ready, with what can be done about it from here. */
export function ProviderStatusNotice({
  provider,
  detail,
  needsAttention,
  authTarget,
  isChecking,
  onCheckAgain,
  onSignIn,
}: {
  readonly provider: ServerProvider | undefined;
  readonly detail: string | null;
  readonly needsAttention: boolean;
  readonly authTarget: ProviderAuthTarget | null;
  readonly isChecking: boolean;
  readonly onCheckAgain: (() => Promise<boolean>) | undefined;
  /** Left out when this page has no way to sign the provider in. */
  readonly onSignIn: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [checked, setChecked] = useState<{ message: string; finished: boolean } | null>(null);
  const isAgent = provider?.driver === "acpRegistry";
  const auth = useEnvironmentQuery(
    onSignIn && isAgent && authTarget ? serverEnvironment.providerAuthState(authTarget) : null,
    m,
  );
  // An agent that could not start has named no way to sign in, so there is nothing to go to.
  const canSignIn = onSignIn !== undefined && (!isAgent || (auth.data?.methods?.length ?? 0) > 0);
  const message = detail ?? (canSignIn ? gt`Sign in to use it here.` : null);
  if (message === null) return null;
  const showsActions = needsAttention || canSignIn;

  const tryAgain = async () => {
    if (!onCheckAgain || isChecking) return;
    setChecked(null);
    const finished = await onCheckAgain();
    setChecked({ message, finished });
  };

  return (
    <div
      className="s2-b01-message"
      data-cq-provider-notice=""
      data-tone={showsActions ? "warn" : "muted"}
    >
      <div>
        <p aria-live="polite">
          <ProviderMessage message={message} />
        </p>
        {showsActions ? <ProviderMessageCommand message={message} /> : null}
        <p role="status">
          {checked === null || isChecking || checked.message !== message
            ? null
            : checked.finished
              ? gt`Checked again. The problem is still there.`
              : gt`The check did not finish. Try again.`}
        </p>
      </div>
      {showsActions ? (
        <div className="mh-set-agent-actions">
          {canSignIn ? (
            <Button size="sm" variant="outline" onClick={onSignIn}>
              <LogInIcon aria-hidden />
              <T>Sign in</T>
            </Button>
          ) : null}
          {onCheckAgain ? (
            <Button
              size="sm"
              variant="outline"
              aria-busy={isChecking}
              aria-disabled={isChecking}
              onClick={() => void tryAgain()}
            >
              <RefreshIcon refreshing={isChecking} />
              {isChecking ? gt`Checking` : gt`Try again`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
